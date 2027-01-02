//! Code for interacting with the chain fusion signer.
use std::{
    cell::{Cell, RefCell},
    collections::BTreeSet,
    future::Future,
};

use bitcoin::{Address, CompressedPublicKey, Network};
use candid::{Nat, Principal};
use ic_cdk::{
    api::{msg_caller, time},
    call::Call,
};
use ic_cdk_bitcoin_canister::Network as BitcoinNetwork;
use ic_cdk_management_canister::{
    canister_status, ecdsa_public_key, schnorr_public_key, CanisterStatusArgs, EcdsaCurve,
    EcdsaKeyId, EcdsaPublicKeyArgs, SchnorrAlgorithm, SchnorrKeyId, SchnorrPublicKeyArgs,
};
use ic_cycles_ledger_client::{
    Account, Allowance, AllowanceArgs, ApproveArgs, CyclesLedgerService, DepositArgs,
    DepositResult, TransferArgs,
};
use ic_ledger_types::Subaccount;
use serde_bytes::ByteBuf;
use shared::types::signer::{
    topup::{
        TopUpCyclesLedgerError, TopUpCyclesLedgerRequest, TopUpCyclesLedgerResponse,
        TopUpCyclesLedgerResult,
    },
    AllowSigningError, GetAllowedCyclesError, SIGNER_PAYMENT_SUBACCOUNT,
};
use tiny_keccak::{Hasher, Keccak};

use super::canister_ids::{CYCLES_LEDGER, SIGNER};
use crate::state::read_config;

/// Current ledger fee in cycles.  Historically stable.
///
/// <https://github.com/dfinity/cycles-ledger/blob/1de0e55c6d4fba4bde3e81547e5726df92b881dc/cycles-ledger/src/config.rs#L6>
const LEDGER_FEE: u64 = 1_000_000_000u64;
/// Cycles the signer may spend on one user's behalf per approval: 1T.
///
/// At the chain fusion signer's price of 37B per signature
/// (<https://github.com/dfinity/chain-fusion-signer/blob/main/src/signer/api/src/methods.rs>) this
/// covers about 26 signatures, more than a typical day of wallet use. `allow_signing` grants at
/// most `ALLOW_SIGNING_RATE_LIMITER`'s number of approvals per user and day, bounding the
/// newly granted allowance. Unused allowance expires 25 hours after it is granted
/// ([`ALLOWANCE_VALIDITY_NS`]), so it carries over into the next day at most.
const PER_USER_CYCLES_ALLOWANCE: u64 = 1_000_000_000_000;

/// Minimum cycles allowance below which a new approve is warranted: half of
/// [`PER_USER_CYCLES_ALLOWANCE`].
///
/// If the caller already has at least this many cycles, the `allow_signing`
/// endpoint skips the `icrc_2_approve` call.  This avoids:
/// - Unnecessary inter-canister calls when the user still has plenty of cycles.
/// - Accidentally **reducing** an existing higher allowance, since `icrc_2_approve` *sets* (not
///   adds) the value.
/// - Spending one of the user's daily approvals on every sign-in.
///
/// What a sign-in leaves covers the largest BTC send the wallet makes, 10 inputs
/// (`BTC_SEND_MAX_INPUTS` in the frontend): the signer charges `btc_caller_send` 95B, plus 37B per
/// input and 1B per output, from the same allowance.
const SUFFICIENT_CYCLES_THRESHOLD: u64 = PER_USER_CYCLES_ALLOWANCE / 2;

/// How long an allowance granted by `allow_signing` stays valid: the 24 hours over which
/// `ALLOW_SIGNING_RATE_LIMITER` counts approvals, plus [`ALLOWANCE_MIN_REMAINING_VALIDITY_NS`].
/// Expiry then makes a renewal due only once the latest approval has left the limiter's window,
/// so the limit cannot refuse that renewal.
const ALLOWANCE_VALIDITY_NS: u64 =
    24 * 60 * 60 * 1_000_000_000 + ALLOWANCE_MIN_REMAINING_VALIDITY_NS;

/// The validity an allowance must have left for `allow_signing` to keep it instead of granting a
/// new one. One hour is the longest frontend session (`AUTH_MAX_TIME_TO_LIVE`), and the frontend
/// calls `allow_signing` when a session starts, so a kept allowance outlasts that session.
const ALLOWANCE_MIN_REMAINING_VALIDITY_NS: u64 = 60 * 60 * 1_000_000_000;

/// Retrieves the amount of cycles that the signer canister is allowed to spend
/// on behalf of the current canister.
///
/// This function calls `icrc_2_allowance` on the cycles ledger to get the
/// current allowance. The allowance is queried using the backend's
/// [`signer_payment_account`] as the account, and the signer canister as the
/// spender, with the caller's principal encoded as the subaccount.
///
/// # Returns
/// - On success: `Ok(Nat)` containing the number of cycles that are allowed to be spent
/// - On failure: `Err(GetAllowedCyclesError)` indicating what went wrong
///
/// # Errors
/// - `FailedToContactCyclesLedger`: If the call to the cycles ledger canister failed
pub async fn get_allowed_cycles() -> Result<Nat, GetAllowedCyclesError> {
    get_allowance().await.map(|allowance| allowance.allowance)
}

/// What [`move_default_account_balance`] leaves on the backend's default cycles-ledger account:
/// nothing. The frontend has paid from the [`signer_payment_account`] for a release, so only
/// allowances granted from the default account before could still spend there.
const DEFAULT_ACCOUNT_KEPT_CYCLES: u64 = 0;

/// The backend's cycles-ledger account that pays for signer calls: it is funded by
/// [`top_up_cycles_ledger`], and the signer's allowances are granted from it.
fn signer_payment_account() -> Account {
    Account {
        owner: ic_cdk::api::canister_self(),
        subaccount: Some(ByteBuf::from(SIGNER_PAYMENT_SUBACCOUNT.to_vec())),
    }
}

/// Moves what the backend's default cycles-ledger account holds above
/// [`DEFAULT_ACCOUNT_KEPT_CYCLES`], less the ledger fee, to `to`.
///
/// The default account paid for signer calls before [`signer_payment_account`], and allowances
/// granted from it have no expiry, so moving its balance leaves them only what is kept there.
///
/// Returns the amount moved, or `None` when there was nothing to move, a call failed, or another
/// top-up holds the [`DefaultAccountMove`]: the next top-up moves what is left.
async fn move_default_account_balance(
    cycles_ledger: &CyclesLedgerService,
    to: &Account,
) -> Option<Nat> {
    let _move = DefaultAccountMove::take()?;
    let default_account = Account {
        owner: ic_cdk::api::canister_self(),
        subaccount: None,
    };
    let (balance,) = cycles_ledger
        .icrc_1_balance_of(&default_account)
        .await
        .ok()?;
    let kept = Nat::from(DEFAULT_ACCOUNT_KEPT_CYCLES);
    if balance <= kept {
        return None;
    }
    let (fee,) = cycles_ledger.icrc_1_fee().await.ok()?;
    let amount = amount_movable(&balance, &kept, &fee)?;
    cycles_ledger
        .icrc_1_transfer(&TransferArgs {
            to: to.clone(),
            fee: Some(fee),
            memo: None,
            from_subaccount: None,
            created_at_time: Some(time()),
            amount: amount.clone(),
        })
        .await
        .ok()?
        .0
        .ok()?;
    Some(amount)
}

thread_local! {
    /// Whether a top-up holds the [`DefaultAccountMove`]. Heap only: an upgrade starts it clear.
    static DEFAULT_ACCOUNT_MOVE_IN_FLIGHT: Cell<bool> = const { Cell::new(false) };
}

/// Lets one top-up at a time move the default account's balance, from reading it until the
/// transfer ends, so two top-ups that overlap (the timer's and a controller's) cannot both read
/// the same balance and both move what is above [`DEFAULT_ACCOUNT_KEPT_CYCLES`].
///
/// Dropping it frees the move on every path, as for [`AllowSigningSlot`].
struct DefaultAccountMove;

impl DefaultAccountMove {
    /// Takes the move, or returns `None` while another top-up holds it.
    fn take() -> Option<Self> {
        DEFAULT_ACCOUNT_MOVE_IN_FLIGHT
            .with(|in_flight| !in_flight.replace(true))
            .then(|| Self)
    }
}

impl Drop for DefaultAccountMove {
    fn drop(&mut self) {
        DEFAULT_ACCOUNT_MOVE_IN_FLIGHT.with(|in_flight| in_flight.set(false));
    }
}

/// What a transfer can move out of an account holding `balance` while `kept` stays on it: the
/// balance above `kept` less the ledger `fee`, or nothing when that is not positive.
fn amount_movable(balance: &Nat, kept: &Nat, fee: &Nat) -> Option<Nat> {
    let floor = kept.clone() + fee.clone();
    (*balance > floor).then(|| balance.clone() - floor)
}

/// Retrieves the caller's allowance (amount and expiry) from the cycles ledger.
///
/// # Errors
/// - `FailedToContactCyclesLedger`: If the call to the cycles ledger canister failed
async fn get_allowance() -> Result<Allowance, GetAllowedCyclesError> {
    let cycles_ledger: Principal = *CYCLES_LEDGER;
    let signer: Principal = *SIGNER;
    let caller = msg_caller();

    // Create the AllowanceArgs structure as specified in the JSON
    let allowance_args = AllowanceArgs {
        account: signer_payment_account(),
        spender: Account {
            owner: signer,
            subaccount: Some(principal2account(&caller)),
        },
    };

    // Call icrc_2_allowance on the CyclesLedgerService
    let (allowance,) = CyclesLedgerService(cycles_ledger)
        .icrc_2_allowance(&allowance_args)
        .await
        .map_err(|_| GetAllowedCyclesError::FailedToContactCyclesLedger)?;

    Ok(allowance)
}

/// Returns `Some(allowance)` when the caller's current cycles allowance is
/// at or above [`SUFFICIENT_CYCLES_THRESHOLD`] and stays valid for at least
/// [`ALLOWANCE_MIN_REMAINING_VALIDITY_NS`], meaning a new `icrc_2_approve`
/// is unnecessary.
///
/// Returns `None` when the allowance is below threshold, has no expiry, expires
/// sooner, **or** when the cycles ledger cannot be contacted (conservative fallback).
pub async fn has_sufficient_allowance() -> Option<Nat> {
    match get_allowance().await {
        Ok(allowance) if is_sufficient_allowance(&allowance, time()) => Some(allowance.allowance),
        _ => None,
    }
}

/// An allowance without an expiry dates from before `approve_signing` set one, so it is replaced
/// too.
fn is_sufficient_allowance(allowance: &Allowance, now_ns: u64) -> bool {
    allowance.allowance >= SUFFICIENT_CYCLES_THRESHOLD
        && allowance.expires_at.is_some_and(|expires_at| {
            expires_at >= now_ns.saturating_add(ALLOWANCE_MIN_REMAINING_VALIDITY_NS)
        })
}

/// Unconditionally creates a new `icrc_2_approve` for signing operations,
/// **without** checking the current allowance first.
///
/// Callers that want the "check first, approve only if needed" behaviour
/// should call [`has_sufficient_allowance`] beforehand, or use
/// [`crate::api::signer::allow_signing`], which does both.
///
/// # Errors
/// Errors are enumerated by: `AllowSigningError`
pub async fn approve_signing() -> Result<(), AllowSigningError> {
    let cycles_ledger: Principal = *CYCLES_LEDGER;
    let signer: Principal = *SIGNER;
    let caller = msg_caller();

    let amount = Nat::from(PER_USER_CYCLES_ALLOWANCE);

    CyclesLedgerService(cycles_ledger)
        .icrc_2_approve(&ApproveArgs {
            spender: Account {
                owner: signer,
                subaccount: Some(principal2account(&caller)),
            },
            amount,
            created_at_time: None,
            expected_allowance: None,
            expires_at: Some(time().saturating_add(ALLOWANCE_VALIDITY_NS)),
            fee: None,
            from_subaccount: signer_payment_account().subaccount,
            memo: None,
        })
        .await
        .map_err(|_| AllowSigningError::FailedToContactCyclesLedger)?
        .0
        .map_err(AllowSigningError::ApproveError)?;

    Ok(())
}

/// Most allowance reads an `allow_signing` call makes while it waits for another call of the
/// same caller to finish.
///
/// The call it waits for makes at most two more cycles-ledger calls after its first read, and
/// the ledger answers the backend's calls in the order they were sent. So by its second read,
/// the waiting call sees either the new allowance or a free [`AllowSigningSlot`]. The third read
/// is a margin for answers that come back out of order, such as a bounded wait that times out.
pub const MAX_ALLOW_SIGNING_WAITING_READS: u32 = 3;

thread_local! {
    /// Callers that have an `allow_signing` call reading or setting their allowance. Each
    /// entry belongs to one [`AllowSigningSlot`], which removes it when dropped.
    /// Heap only, like the rate limiters: an upgrade starts it empty.
    static ALLOW_SIGNING_IN_FLIGHT: RefCell<BTreeSet<Principal>> =
        const { RefCell::new(BTreeSet::new()) };
}

/// Lets one `allow_signing` call per caller read the allowance and set it, so two calls that
/// arrive together (two browser tabs) cannot both find it low and both use a daily approval.
///
/// Dropping the slot frees it on every path: a return, an error after an `.await`, and a trap
/// in a later callback, since the call's future is dropped in the cleanup. Freeing it never
/// repeats an approval that took effect: the next call reads the allowance again first.
pub struct AllowSigningSlot {
    caller: Principal,
}

impl AllowSigningSlot {
    /// Takes the slot for `caller`, or returns `None` while another call of `caller` holds it.
    pub fn take(caller: Principal) -> Option<Self> {
        ALLOW_SIGNING_IN_FLIGHT
            .with(|in_flight| in_flight.borrow_mut().insert(caller))
            .then(|| Self { caller })
    }
}

impl Drop for AllowSigningSlot {
    fn drop(&mut self) {
        ALLOW_SIGNING_IN_FLIGHT.with(|in_flight| in_flight.borrow_mut().remove(&self.caller));
    }
}

/// How waiting for another call's [`AllowSigningSlot`] ends when this call does not take it.
pub enum AllowSigningWaitEnd {
    /// The other call set an allowance that is high enough: this one.
    AllowanceSet(Nat),
    /// The other call still holds the slot after the last waiting read.
    StillRunning,
}

/// Takes `caller`'s [`AllowSigningSlot`]. While another call of `caller` holds it, waits for that
/// call by reading the allowance with `read_allowance`, at most
/// [`MAX_ALLOW_SIGNING_WAITING_READS`] times: that call either sets a new allowance, which
/// `read_allowance` returns, or finishes without one and frees the slot.
///
/// # Errors
/// Returns how the wait ended when this call does not take the slot: see [`AllowSigningWaitEnd`].
pub async fn wait_for_allow_signing_slot<Fut>(
    caller: Principal,
    mut read_allowance: impl FnMut() -> Fut,
) -> Result<AllowSigningSlot, AllowSigningWaitEnd>
where
    Fut: Future<Output = Option<Nat>>,
{
    let mut waiting_reads = 0;
    loop {
        if let Some(slot) = AllowSigningSlot::take(caller) {
            return Ok(slot);
        }
        if waiting_reads == MAX_ALLOW_SIGNING_WAITING_READS {
            return Err(AllowSigningWaitEnd::StillRunning);
        }
        waiting_reads += 1;
        if let Some(current) = read_allowance().await {
            return Err(AllowSigningWaitEnd::AllowanceSet(current));
        }
    }
}

const SUB_ACCOUNT_ZERO: Subaccount = Subaccount([0; 32]);
#[must_use]
pub fn principal2account(principal: &Principal) -> ByteBuf {
    // Note: The AccountIdentifier type contains bytes but has no API to access them.
    // There is a ticket to address this here: https://github.com/dfinity/cdk-rs/issues/519
    // TODO: Simplify this when an API that provides bytes is available.
    let hex_str = ic_ledger_types::AccountIdentifier::new(principal, &SUB_ACCOUNT_ZERO).to_hex();
    hex::decode(&hex_str)
        .unwrap_or_else(|_| {
            unreachable!(
                "Failed to decode hex account identifier we just created: {}",
                hex_str
            )
        })
        .into()
}

/// The caller's default-subaccount ICP account identifier as a lowercase hex string — the form
/// `OnRamper` expects and the one the frontend shows as `$icpAccountIdentifierText`. Returns the
/// hex directly, avoiding the hex → bytes → hex round-trip (and its panic surface) of
/// [`principal2account`].
pub fn principal_to_account_identifier_hex(principal: &Principal) -> String {
    ic_ledger_types::AccountIdentifier::new(principal, &SUB_ACCOUNT_ZERO).to_hex()
}

// Chain-fusion-signer derivation-path schema bytes — the first path element that namespaces a
// principal's key per chain, mirrored so deriving the path from the signer's root key yields the
// same key the signer derives.
// ECDSA schemas: see <https://github.com/dfinity/chain-fusion-signer/blob/26b683c6de9971fdbf7bd4cebc04d427d1753289/src/signer/canister/src/derivation_path.rs#L6>.
const SCHEMA_BTC: u8 = 0x00;
const SCHEMA_ETH: u8 = 0x01;
// Schnorr (Ed25519) schema used for Solana, mirrored from the frontend's offline derivation
// (`src/frontend/src/lib/ic-pub-key/src/cli.ts`, `deriveSolAddress`).
const SCHEMA_SOL: u8 = 0xfe;

/// The chain-fusion signer's root public key and chain code: what the management canister returns
/// for `canister_id = cfs_canister_id` and an empty derivation path. Every per-user key of the
/// signer is a subkey of it, derived offline with the same derivation the management canister
/// applies, as the ckBTC minter does for its own addresses.
type CfsRootKey<K> = (K, [u8; 32]);

thread_local! {
    /// The signer's secp256k1 root key (BTC, ETH), once fetched.
    ///
    /// It depends only on the configured key name and CFS canister id, which change only at
    /// install or upgrade, when the heap is reset anyway. Heap rather than stable memory on
    /// purpose: re-fetching it once after an upgrade costs one call and needs no migration.
    static CFS_ECDSA_ROOT_KEY: RefCell<Option<CfsRootKey<ic_secp256k1::PublicKey>>> =
        const { RefCell::new(None) };

    /// The signer's Ed25519 root key (SOL), once fetched. Cached like [`CFS_ECDSA_ROOT_KEY`].
    static CFS_ED25519_ROOT_KEY: RefCell<Option<CfsRootKey<ic_ed25519::PublicKey>>> =
        const { RefCell::new(None) };
}

/// The signer's secp256k1 root key, fetched from the management canister on first use — a
/// public-key read, not a signing call, so it does not consume the signer's signing allowance.
async fn cfs_ecdsa_root_key() -> Result<CfsRootKey<ic_secp256k1::PublicKey>, String> {
    if let Some(root_key) = CFS_ECDSA_ROOT_KEY.with_borrow(Clone::clone) {
        return Ok(root_key);
    }

    let (ecdsa_key_name, maybe_cfs_canister_id) =
        read_config(|s| (s.ecdsa_key_name.clone(), s.cfs_canister_id));
    let cfs_canister_id = maybe_cfs_canister_id.ok_or("Missing CFS canister id")?;
    let key = ecdsa_public_key(&EcdsaPublicKeyArgs {
        canister_id: Some(cfs_canister_id),
        derivation_path: vec![],
        key_id: EcdsaKeyId {
            curve: EcdsaCurve::Secp256k1,
            name: ecdsa_key_name,
        },
    })
    .await
    .map_err(|_| "Failed to get ecdsa public key".to_string())?;
    let root_key = (
        ic_secp256k1::PublicKey::deserialize_sec1(&key.public_key)
            .map_err(|e| format!("Invalid ecdsa public key: {e}"))?,
        <[u8; 32]>::try_from(key.chain_code).map_err(|_| "Invalid ecdsa chain code".to_string())?,
    );

    // Two callers racing the first fetch both write the same key, so last write wins is not a
    // race worth guarding.
    CFS_ECDSA_ROOT_KEY.set(Some(root_key.clone()));

    Ok(root_key)
}

/// The signer's Ed25519 root key, fetched from the management canister `schnorr_public_key` on
/// first use (a public-key read, not a signing call).
async fn cfs_ed25519_root_key() -> Result<CfsRootKey<ic_ed25519::PublicKey>, String> {
    if let Some(root_key) = CFS_ED25519_ROOT_KEY.with_borrow(Clone::clone) {
        return Ok(root_key);
    }

    let (key_name, maybe_cfs_canister_id) =
        read_config(|s| (s.ecdsa_key_name.clone(), s.cfs_canister_id));
    let cfs_canister_id = maybe_cfs_canister_id.ok_or("Missing CFS canister id")?;
    let key = schnorr_public_key(&SchnorrPublicKeyArgs {
        canister_id: Some(cfs_canister_id),
        derivation_path: vec![],
        key_id: SchnorrKeyId {
            algorithm: SchnorrAlgorithm::Ed25519,
            name: key_name,
        },
    })
    .await
    .map_err(|_| "Failed to get schnorr public key".to_string())?;
    let root_key = (
        ic_ed25519::PublicKey::deserialize_raw(&key.public_key)
            .map_err(|e| format!("Invalid schnorr public key: {e}"))?,
        <[u8; 32]>::try_from(key.chain_code)
            .map_err(|_| "Invalid schnorr chain code".to_string())?,
    );

    // Same benign race as in `cfs_ecdsa_root_key`.
    CFS_ED25519_ROOT_KEY.set(Some(root_key));

    Ok(root_key)
}

/// Derives the compressed SEC1 secp256k1 public key the chain-fusion signer holds for `principal`
/// under the given `schema` (`SCHEMA_BTC` / `SCHEMA_ETH`), from the signer's root key.
fn derive_cfs_ecdsa_pubkey(
    (root_key, chain_code): &CfsRootKey<ic_secp256k1::PublicKey>,
    principal: &Principal,
    schema: u8,
) -> Vec<u8> {
    let derivation_path = ic_secp256k1::DerivationPath::new(vec![
        ic_secp256k1::DerivationIndex(vec![schema]),
        ic_secp256k1::DerivationIndex(principal.as_slice().to_vec()),
    ]);
    root_key
        .derive_subkey_with_chain_code(&derivation_path, chain_code)
        .0
        .serialize_sec1(true)
}

/// Derives the raw Ed25519 public key the chain-fusion signer holds for `principal` on the Solana
/// mainnet path `[SCHEMA_SOL, principal, "SOL", "mainnet"]`, from the signer's root key.
fn derive_cfs_ed25519_pubkey(
    (root_key, chain_code): &CfsRootKey<ic_ed25519::PublicKey>,
    principal: &Principal,
) -> Vec<u8> {
    let derivation_path = ic_ed25519::DerivationPath::new(vec![
        ic_ed25519::DerivationIndex(vec![SCHEMA_SOL]),
        ic_ed25519::DerivationIndex(principal.as_slice().to_vec()),
        ic_ed25519::DerivationIndex(b"SOL".to_vec()),
        ic_ed25519::DerivationIndex(b"mainnet".to_vec()),
    ]);
    root_key
        .derive_subkey_with_chain_code(&derivation_path, chain_code)
        .0
        .serialize_raw()
        .to_vec()
}

/// Computes the secp256k1 public key the chain-fusion signer holds for `principal` under the given
/// `schema` (`SCHEMA_BTC` / `SCHEMA_ETH`).
async fn cfs_ecdsa_pubkey_of(principal: &Principal, schema: u8) -> Result<Vec<u8>, String> {
    Ok(derive_cfs_ecdsa_pubkey(
        &cfs_ecdsa_root_key().await?,
        principal,
        schema,
    ))
}

/// Computes the Ed25519 public key the chain-fusion signer holds for `principal` on the Solana
/// mainnet path.
async fn cfs_ed25519_pubkey_of(principal: &Principal) -> Result<Vec<u8>, String> {
    Ok(derive_cfs_ed25519_pubkey(
        &cfs_ed25519_root_key().await?,
        principal,
    ))
}

fn transform_network(network: BitcoinNetwork) -> Network {
    match network {
        BitcoinNetwork::Mainnet => Network::Bitcoin,
        BitcoinNetwork::Testnet => Network::Testnet,
        BitcoinNetwork::Regtest => Network::Regtest,
    }
}

/// Computes the chain-fusion signer's Bitcoin public key for `principal`, the key its P2WPKH
/// address on every network is derived from.
///
/// # Errors
/// - The signer public key could not be retrieved, or it is not a compressed secp256k1 key.
pub async fn btc_principal_to_public_key(
    principal: &Principal,
) -> Result<CompressedPublicKey, String> {
    let ecdsa_pubkey = cfs_ecdsa_pubkey_of(principal, SCHEMA_BTC).await?;
    CompressedPublicKey::from_slice(&ecdsa_pubkey)
        .map_err(|_| "Error getting P2WPKH from public key".to_string())
}

/// Returns the P2WPKH address of `public_key` on `network`.
#[must_use]
pub fn btc_p2wpkh_address(public_key: &CompressedPublicKey, network: BitcoinNetwork) -> String {
    Address::p2wpkh(public_key, transform_network(network)).to_string()
}

/// Converts a public key to a P2PKH address.
///
/// # Errors
/// - It was not possible to get the P2WPKH from the public key.
pub async fn btc_principal_to_p2wpkh_address(
    network: BitcoinNetwork,
    principal: &Principal,
) -> Result<String, String> {
    let public_key = btc_principal_to_public_key(principal).await?;
    Ok(btc_p2wpkh_address(&public_key, network))
}

/// Derives the caller's Ethereum address from their principal, reproducing the chain-fusion
/// signer's key from its root key (no signer call).
///
/// # Errors
/// - The signer public key could not be retrieved, or the bytes are not a valid secp256k1 key.
pub async fn eth_principal_to_address(principal: &Principal) -> Result<String, String> {
    let ecdsa_pubkey = cfs_ecdsa_pubkey_of(principal, SCHEMA_ETH).await?;
    eth_address_from_ecdsa_pubkey(&ecdsa_pubkey)
}

/// Derives the caller's Solana (mainnet) address from their principal, reproducing the chain-fusion
/// signer's Ed25519 key from its root key (no signer call).
///
/// # Errors
/// - The signer public key could not be retrieved, or it is not a 32-byte Ed25519 key.
pub async fn sol_principal_to_address(principal: &Principal) -> Result<String, String> {
    let ed25519_pubkey = cfs_ed25519_pubkey_of(principal).await?;
    sol_address_from_ed25519_pubkey(&ed25519_pubkey)
}

/// Keccak-256 of `data`. This is Ethereum's hash function — the original Keccak, **not** the
/// NIST-standardized SHA-3 (they differ in padding). Used for both the address derivation and the
/// EIP-55 checksum below.
fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut hasher = Keccak::v256();
    let mut output = [0u8; 32];
    hasher.update(data);
    hasher.finalize(&mut output);
    output
}

/// Encodes a 20-byte address as an EIP-55 mixed-case checksum string (with `0x` prefix): a hex
/// letter is uppercased when the corresponding nibble of the Keccak-256 of the lowercase hex is `>=
/// 8`. See <https://eips.ethereum.org/EIPS/eip-55>. Takes a fixed `[u8; 20]` so the `hash[i / 2]`
/// indexing below can never run past the 32-byte Keccak output (40 hex chars → max index 19).
fn to_eip55_checksum(address: &[u8; 20]) -> String {
    let hex_addr = hex::encode(address);
    let hash = keccak256(hex_addr.as_bytes());
    let mut out = String::with_capacity(2 + hex_addr.len());
    out.push_str("0x");
    for (i, c) in hex_addr.char_indices() {
        let nibble = if i % 2 == 0 {
            hash[i / 2] >> 4
        } else {
            hash[i / 2] & 0x0f
        };
        if c.is_ascii_alphabetic() && nibble >= 8 {
            out.push(c.to_ascii_uppercase());
        } else {
            out.push(c);
        }
    }
    out
}

/// Derives the EIP-55-checksummed Ethereum address from a SEC1 secp256k1 public key (compressed or
/// uncompressed). The address is the last 20 bytes of the Keccak-256 of the 64-byte uncompressed
/// public key, excluding the leading `0x04` SEC1 tag.
///
/// # Errors
/// - The bytes are not a valid secp256k1 public key.
pub(crate) fn eth_address_from_ecdsa_pubkey(pubkey: &[u8]) -> Result<String, String> {
    let public_key = bitcoin::secp256k1::PublicKey::from_slice(pubkey)
        .map_err(|e| format!("Invalid secp256k1 public key: {e}"))?;
    let uncompressed = public_key.serialize_uncompressed();
    let hash = keccak256(&uncompressed[1..]);
    let mut address = [0u8; 20];
    address.copy_from_slice(&hash[12..]);
    Ok(to_eip55_checksum(&address))
}

/// Derives the Solana address — base58 of the 32-byte Ed25519 public key — from a raw Ed25519
/// public key.
///
/// # Errors
/// - The public key is not exactly 32 bytes.
pub(crate) fn sol_address_from_ed25519_pubkey(pubkey: &[u8]) -> Result<String, String> {
    if pubkey.len() != 32 {
        return Err(format!(
            "Invalid Ed25519 public key length: expected 32, got {}",
            pubkey.len()
        ));
    }
    Ok(bs58::encode(pubkey).into_string())
}

/// Seconds in a day, used to convert the freezing threshold (a duration) and the idle burn rate
/// (per day) into a cycle amount.
const SECONDS_PER_DAY: u32 = 86_400;

/// The canister's frozen reserve, in cycles.
///
/// The management canister reports `freezing_threshold` as a duration in seconds, not a cycle
/// amount.  The reserve in cycles is what the canister would burn while idle over that duration:
/// `freezing_threshold_secs * idle_cycles_burned_per_day / 86_400` — the same computation the IC
/// uses to decide when a canister is frozen.
fn frozen_reserve_cycles(freezing_threshold_secs: &Nat, idle_cycles_burned_per_day: &Nat) -> Nat {
    freezing_threshold_secs.clone() * idle_cycles_burned_per_day.clone()
        / Nat::from(SECONDS_PER_DAY)
}

/// The margin over the frozen reserve that the top-up never sends to the cycles ledger, in percent
/// of the reserve; at least [`TOP_UP_MIN_RESERVE_MARGIN`].
///
/// The margin keeps the canister clear of its freeze line, where its own calls already fail, and
/// lets controllers add cycles that the hourly top-up does not move to the cycles ledger: cycles up
/// to the reserve plus the margin stay in the canister.
const TOP_UP_RESERVE_MARGIN_PERCENT: u32 = 20;

/// The smallest margin the top-up keeps over the frozen reserve: 5T. A canister with a short
/// freezing threshold has a small reserve, of which 20% would leave almost nothing to work with.
const TOP_UP_MIN_RESERVE_MARGIN: u64 = 5_000_000_000_000;

/// The cycles the top-up leaves in the canister: its frozen reserve plus a margin of
/// [`TOP_UP_RESERVE_MARGIN_PERCENT`] of it, at least [`TOP_UP_MIN_RESERVE_MARGIN`].
fn kept_reserve_cycles(frozen_reserve: &Nat) -> Nat {
    let margin = (frozen_reserve.clone() * Nat::from(TOP_UP_RESERVE_MARGIN_PERCENT)
        / Nat::from(100u32))
    .max(Nat::from(TOP_UP_MIN_RESERVE_MARGIN));
    frozen_reserve.clone() + margin
}

/// How many cycles to send to the cycles ledger: what brings `ledger_balance` up to `target` once
/// the ledger has taken its deposit fee, but at most `percentage`% of the backend's balance
/// available *above* the reserve it keeps (`kept_reserve`, see [`kept_reserve_cycles`]).
///
/// Filling only the gap keeps each deposit small however many cycles the backend holds; the
/// percentage only limits what a backend low on cycles gives away.
///
/// Returns zero when the ledger balance is already at or above `target`, when the canister is at or
/// below the reserve it keeps — a canister must never spend into it, so in that case it sends
/// nothing at all — or when the amount would not exceed the fee, a deposit the ledger rejects.
/// Because the result is at most `backend_cycles - kept_reserve`, the canister always retains at
/// least `kept_reserve`.
fn cycles_to_send(
    ledger_balance: &Nat,
    target: &Nat,
    backend_cycles: &Nat,
    kept_reserve: &Nat,
    percentage: u8,
) -> Nat {
    if ledger_balance >= target || backend_cycles <= kept_reserve {
        return Nat::from(0u32);
    }
    let fee = Nat::from(LEDGER_FEE);
    let gap_to_target = target.clone() + fee.clone() - ledger_balance.clone();
    let available_above_reserve = backend_cycles.clone() - kept_reserve.clone();
    let limit = available_above_reserve * Nat::from(percentage) / Nat::from(100u32);
    let to_send = gap_to_target.min(limit);
    if to_send <= fee {
        return Nat::from(0u32);
    }
    to_send
}

/// Tops up the backend canister account on the cycles ledger.
///
/// # Context
/// The backend canister owns two sets of cycles:
///
/// - Cycles in the backend's cycle ledger account.
///   - Cycles in the ledger are like money held in a bank.  You can perform fancy protocols with
///     these funds.
///   - These cycles are used to pay external running costs.  Specifically, the chain fusion signer
///     is paid from the backend's [`signer_payment_account`] via ICRC approvals.
/// - Cycles attached to the canister itself.
///   - Cycles attached to the canister itself are like cash in your pocket.  You can use it to pay
///     for a coffee but a typical canister cannot do anything complicated with it.
///   - Canister cycles are topped up by a service such as cycleops.
///   - Canister cycles are consumed to pay for operations:
///     - Storage and execution costs for the canister, paid to the Internet Computer.
///     - Funds sent to the cycles ledger account to pay for external costs.
///
/// This function first moves what the backend's default cycles-ledger account holds above
/// [`DEFAULT_ACCOUNT_KEPT_CYCLES`] to the [`signer_payment_account`]
/// ([`move_default_account_balance`]). It then checks the balance of the [`signer_payment_account`]
/// on the cycles ledger and, if it is below the threshold, tops it up to the target with cycles
/// taken from the backend canister itself.
///
/// # Errors
/// Errors are enumerated by: `TopUpCyclesLedgerError`
pub async fn top_up_cycles_ledger(request: TopUpCyclesLedgerRequest) -> TopUpCyclesLedgerResult {
    match request.check() {
        Ok(()) => {}
        Err(err) => return TopUpCyclesLedgerResult::Err(err),
    }

    // Cycles ledger account details:
    let cycles_ledger = CyclesLedgerService(*CYCLES_LEDGER);
    let account = signer_payment_account();

    // A failed or skipped move leaves the balance on the default account for the next top-up to
    // move.
    let _ = move_default_account_balance(&cycles_ledger, &account).await;

    // Backend balance on the cycles ledger:
    let (ledger_balance,): (Nat,) = match cycles_ledger
        .icrc_1_balance_of(&account)
        .await
        .map_err(|_| TopUpCyclesLedgerError::CouldNotGetBalanceFromCyclesLedger)
    {
        Ok(res) => res,
        Err(err) => return TopUpCyclesLedgerResult::Err(err),
    };

    // Cycles directly attached to the backend:
    let backend_cycles = Nat::from(ic_cdk::api::canister_cycle_balance());

    // If the ledger balance is low, send cycles:
    if ledger_balance < request.threshold() {
        // The canister must never spend into its frozen reserve: sending a fraction of the *total*
        // balance can push a canister with a large freezing threshold (some run at ~40T) to or
        // below its freeze line.  Base the send on the balance available *above* the
        // reserve instead.
        //
        // `freezing_threshold` from the management canister is a duration in seconds, not a cycle
        // amount, so the reserve in cycles is derived from the idle burn rate — the same way the IC
        // itself computes it.
        let status = match canister_status(&CanisterStatusArgs {
            canister_id: ic_cdk::api::canister_self(),
        })
        .await
        .map_err(|_| TopUpCyclesLedgerError::CouldNotTopUpCyclesLedger {
            available: backend_cycles.clone(),
            tried_to_send: Nat::from(0u32),
        }) {
            Ok(status) => status,
            Err(err) => return TopUpCyclesLedgerResult::Err(err),
        };
        let kept_reserve = kept_reserve_cycles(&frozen_reserve_cycles(
            &status.settings.freezing_threshold,
            &status.idle_cycles_burned_per_day,
        ));

        // Decide how many cycles to keep and how many to send to the cycles ledger.
        let to_send = cycles_to_send(
            &ledger_balance,
            &request.target(),
            &backend_cycles,
            &kept_reserve,
            request.percentage(),
        );

        // Nothing safe to send (at or below the kept reserve), or too little to cover the ledger
        // fee: skip the deposit entirely rather than making a call the ledger would reject.
        let zero = Nat::from(0u32);
        if to_send == zero {
            return Ok(TopUpCyclesLedgerResponse {
                ledger_balance,
                backend_cycles,
                topped_up: zero,
            })
            .into();
        }

        let to_retain = backend_cycles.clone() - to_send.clone();

        // Top up the cycles ledger.
        let arg = DepositArgs {
            to: account,
            memo: None,
        };
        let to_send_128: u128 =
            to_send.clone().0.try_into().unwrap_or_else(|err| {
                unreachable!("Failed to convert cycle amount to u128: {}", err)
            });
        let result: DepositResult = match Call::unbounded_wait(*CYCLES_LEDGER, "deposit")
            .with_args(&(arg,))
            .with_cycles(to_send_128)
            .await
            .map_err(|_| TopUpCyclesLedgerError::CouldNotTopUpCyclesLedger {
                available: backend_cycles.clone(),
                tried_to_send: to_send.clone(),
            })
            .and_then(|r| {
                r.candid()
                    .map_err(|_| TopUpCyclesLedgerError::CouldNotTopUpCyclesLedger {
                        available: backend_cycles,
                        tried_to_send: to_send.clone(),
                    })
            }) {
            Ok(res) => res,
            Err(err) => return TopUpCyclesLedgerResult::Err(err),
        };
        let new_ledger_balance = result.balance;

        Ok(TopUpCyclesLedgerResponse {
            ledger_balance: new_ledger_balance,
            backend_cycles: to_retain,
            topped_up: to_send,
        })
        .into()
    } else {
        Ok(TopUpCyclesLedgerResponse {
            ledger_balance,
            backend_cycles,
            topped_up: Nat::from(0u32),
        })
        .into()
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use bitcoin::{Address, CompressedPublicKey, Network};
    use candid::{Nat, Principal};
    use futures::executor::block_on;
    use ic_ledger_types::{AccountIdentifier, DEFAULT_SUBACCOUNT};
    use pretty_assertions::assert_eq;

    use super::{
        amount_movable, cycles_to_send, derive_cfs_ecdsa_pubkey, derive_cfs_ed25519_pubkey,
        eth_address_from_ecdsa_pubkey, frozen_reserve_cycles, is_sufficient_allowance,
        kept_reserve_cycles, principal_to_account_identifier_hex, sol_address_from_ed25519_pubkey,
        wait_for_allow_signing_slot, AllowSigningSlot, AllowSigningWaitEnd, Allowance,
        DefaultAccountMove, ALLOWANCE_MIN_REMAINING_VALIDITY_NS, ALLOWANCE_VALIDITY_NS, LEDGER_FEE,
        MAX_ALLOW_SIGNING_WAITING_READS, PER_USER_CYCLES_ALLOWANCE, SCHEMA_BTC, SCHEMA_ETH,
        SUFFICIENT_CYCLES_THRESHOLD,
    };

    /// 1 trillion cycles (1T), the unit the examples are written in.
    const T: u128 = 1_000_000_000_000;

    // secp256k1 private key `1` — a canonical known-answer vector. Its public key derives the
    // Ethereum address 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf (widely published).
    const PRIV_KEY_ONE_COMPRESSED_PUBKEY: &str =
        "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const PRIV_KEY_ONE_UNCOMPRESSED_PUBKEY: &str = "0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8";
    const PRIV_KEY_ONE_ETH_ADDRESS: &str = "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf";

    fn hex_to_bytes(s: &str) -> Vec<u8> {
        hex::decode(s).expect("valid hex test vector")
    }

    #[test]
    fn eth_address_from_compressed_pubkey_matches_known_vector() {
        let address =
            eth_address_from_ecdsa_pubkey(&hex_to_bytes(PRIV_KEY_ONE_COMPRESSED_PUBKEY)).unwrap();

        // The address is correctly derived AND EIP-55 checksummed (mixed case).
        assert_eq!(address, PRIV_KEY_ONE_ETH_ADDRESS);
    }

    #[test]
    fn eth_address_is_independent_of_pubkey_sec1_encoding() {
        let from_compressed =
            eth_address_from_ecdsa_pubkey(&hex_to_bytes(PRIV_KEY_ONE_COMPRESSED_PUBKEY)).unwrap();
        let from_uncompressed =
            eth_address_from_ecdsa_pubkey(&hex_to_bytes(PRIV_KEY_ONE_UNCOMPRESSED_PUBKEY)).unwrap();

        assert_eq!(from_compressed, from_uncompressed);
    }

    #[test]
    fn eth_address_rejects_invalid_pubkey() {
        assert!(eth_address_from_ecdsa_pubkey(&[0x00, 0x01, 0x02]).is_err());
    }

    #[test]
    fn principal_to_account_identifier_hex_uses_the_default_subaccount() {
        let principal =
            Principal::from_text("xzg7k-thc6c-idntg-knmtz-2fbhh-utt3e-snqw6-5xph3-54pbp-7axl5-tae")
                .expect("valid principal");

        let account_id = principal_to_account_identifier_hex(&principal);

        assert_eq!(
            account_id,
            AccountIdentifier::new(&principal, &DEFAULT_SUBACCOUNT).to_hex()
        );
    }

    #[test]
    fn sol_address_of_zero_pubkey_is_the_known_base58_string() {
        // base58 of 32 zero bytes is 32 '1's — the Solana System Program id.
        let address = sol_address_from_ed25519_pubkey(&[0u8; 32]).unwrap();

        assert_eq!(address, "1".repeat(32));
    }

    #[test]
    fn sol_address_base58_round_trips_to_the_pubkey() {
        let pubkey: [u8; 32] = core::array::from_fn(|i| u8::try_from(i).unwrap());

        let address = sol_address_from_ed25519_pubkey(&pubkey).unwrap();
        let decoded = bs58::decode(&address).into_vec().unwrap();

        assert_eq!(decoded, pubkey);
    }

    #[test]
    fn sol_address_rejects_wrong_length_pubkey() {
        assert!(sol_address_from_ed25519_pubkey(&[0u8; 31]).is_err());
        assert!(sol_address_from_ed25519_pubkey(&[0u8; 33]).is_err());
    }

    /// The production chain-fusion signer.
    const PROD_CFS_CANISTER_ID: &str = "grghe-syaaa-aaaar-qabyq-cai";
    // A user's addresses under the production signer and `key_1`, as OISY's frontend derives them
    // (`src/frontend/src/lib/ic-pub-key/src/cli.ts`). The backend accepts only addresses that match
    // its own derivation, so it must derive exactly these.
    const USER: &str = "xzg7k-thc6c-idntg-knmtz-2fbhh-utt3e-snqw6-5xph3-54pbp-7axl5-tae";
    const USER_BTC_ADDRESS: &str = "bc1qatl8dhjt6gsev0un7566yud2r2zf8wlrzcdq59";
    const USER_ETH_ADDRESS: &str = "0xC323B334EC9c9f114E254118c34690512e9107D2";
    const USER_SOL_ADDRESS: &str = "Cu11Pg5fFAwbFEvcxELFVk95wrvcWUH29q9iSbDyYyvn";

    fn prod_cfs_canister_id() -> Principal {
        Principal::from_text(PROD_CFS_CANISTER_ID).expect("valid canister id")
    }

    fn user() -> Principal {
        Principal::from_text(USER).expect("valid principal")
    }

    #[test]
    fn derives_the_frontend_btc_and_eth_addresses_from_the_signer_root_key() {
        // What the management canister returns for the signer and an empty derivation path.
        let root_key = ic_secp256k1::PublicKey::derive_mainnet_key(
            ic_secp256k1::MasterPublicKeyId::EcdsaKey1,
            &prod_cfs_canister_id(),
            &[],
        );

        let btc_pubkey = derive_cfs_ecdsa_pubkey(&root_key, &user(), SCHEMA_BTC);
        let btc_address = Address::p2wpkh(
            &CompressedPublicKey::from_slice(&btc_pubkey).unwrap(),
            Network::Bitcoin,
        )
        .to_string();
        let eth_address =
            eth_address_from_ecdsa_pubkey(&derive_cfs_ecdsa_pubkey(&root_key, &user(), SCHEMA_ETH))
                .unwrap();

        assert_eq!(btc_address, USER_BTC_ADDRESS);
        assert_eq!(eth_address, USER_ETH_ADDRESS);
    }

    #[test]
    fn derives_the_frontend_sol_address_from_the_signer_root_key() {
        // What the management canister returns for the signer and an empty derivation path.
        let root_key = ic_ed25519::PublicKey::derive_mainnet_key(
            ic_ed25519::MasterPublicKeyId::Key1,
            &prod_cfs_canister_id(),
            &[],
        );

        let sol_address =
            sol_address_from_ed25519_pubkey(&derive_cfs_ed25519_pubkey(&root_key, &user()))
                .unwrap();

        assert_eq!(sol_address, USER_SOL_ADDRESS);
    }

    #[test]
    fn frozen_reserve_is_burn_rate_scaled_by_threshold_days() {
        // 30-day threshold at a burn rate of 2T/day → 60T reserve.
        let reserve = frozen_reserve_cycles(&Nat::from(30u32 * 86_400), &Nat::from(2u128 * T));
        assert_eq!(reserve, Nat::from(60u128 * T));
    }

    #[test]
    fn amount_movable_is_the_balance_above_what_is_kept_less_the_fee() {
        const T: u64 = 1_000_000_000_000;
        let fee = Nat::from(100_000_000u64);
        let kept = Nat::from(5 * T);
        assert_eq!(
            amount_movable(&Nat::from(60 * T), &kept, &fee),
            Some(Nat::from(55 * T - 100_000_000))
        );
        assert_eq!(
            amount_movable(&Nat::from(5 * T + 100_000_001), &kept, &fee),
            Some(Nat::from(1u64))
        );
        assert_eq!(
            amount_movable(&Nat::from(5 * T + 100_000_000), &kept, &fee),
            None
        );
        assert_eq!(amount_movable(&Nat::from(T), &kept, &fee), None);
        assert_eq!(
            amount_movable(&Nat::from(T), &Nat::from(0u64), &fee),
            Some(Nat::from(T - 100_000_000))
        );
    }

    #[test]
    fn default_account_move_admits_one_top_up_at_a_time() {
        let first = DefaultAccountMove::take().expect("a free move is taken");
        assert!(
            DefaultAccountMove::take().is_none(),
            "an overlapping top-up skips the move"
        );
        assert!(
            DefaultAccountMove::take().is_none(),
            "a refused take leaves the held move in place"
        );

        drop(first);
        assert!(
            DefaultAccountMove::take().is_some(),
            "dropping frees the move"
        );
    }

    #[test]
    fn kept_reserve_adds_the_larger_of_20_percent_and_5t() {
        // A 60T frozen reserve: 20% (12T) is the larger margin → 72T kept.
        assert_eq!(
            kept_reserve_cycles(&Nat::from(60u128 * T)),
            Nat::from(72u128 * T)
        );
        // A 10T frozen reserve: 5T is the larger margin → 15T kept.
        assert_eq!(
            kept_reserve_cycles(&Nat::from(10u128 * T)),
            Nat::from(15u128 * T)
        );
        // No frozen reserve: the 5T margin alone.
        assert_eq!(kept_reserve_cycles(&Nat::from(0u32)), Nat::from(5u128 * T));
    }

    #[test]
    fn frozen_reserve_is_zero_when_threshold_or_burn_rate_is_zero() {
        assert_eq!(
            frozen_reserve_cycles(&Nat::from(0u32), &Nat::from(2u128 * T)),
            Nat::from(0u32)
        );
        assert_eq!(
            frozen_reserve_cycles(&Nat::from(30u32 * 86_400), &Nat::from(0u32)),
            Nat::from(0u32)
        );
    }

    /// `cycles_to_send` with an empty ledger and a 120T target, so that only the percentage limit
    /// decides how much is sent.
    fn to_send_with_empty_ledger(
        backend_cycles: u128,
        frozen_reserve: u128,
        percentage: u8,
    ) -> Nat {
        cycles_to_send(
            &Nat::from(0u32),
            &Nat::from(120u128 * T),
            &Nat::from(backend_cycles),
            &Nat::from(frozen_reserve),
            percentage,
        )
    }

    #[test]
    fn to_send_fills_the_gap_to_the_target_however_many_cycles_the_backend_holds() {
        // Ledger at 99T, target 120T: the 21T gap plus the fee, not 50% of the backend.
        for backend_cycles in [300u128 * T, 3_000u128 * T] {
            let to_send = cycles_to_send(
                &Nat::from(99u128 * T),
                &Nat::from(120u128 * T),
                &Nat::from(backend_cycles),
                &Nat::from(10u128 * T),
                50,
            );
            assert_eq!(to_send, Nat::from(21u128 * T + u128::from(LEDGER_FEE)));
        }
    }

    #[test]
    fn to_send_covers_the_fee_for_an_account_one_fee_below_the_target() {
        // A deposit of just the fee would mint nothing and be rejected by the ledger.
        let fee = u128::from(LEDGER_FEE);
        let to_send = cycles_to_send(
            &Nat::from(120u128 * T - fee),
            &Nat::from(120u128 * T),
            &Nat::from(300u128 * T),
            &Nat::from(10u128 * T),
            50,
        );
        assert_eq!(to_send, Nat::from(2 * fee));
    }

    #[test]
    fn to_send_is_zero_when_the_limit_cannot_cover_the_fee() {
        // 50% of two fees above the reserve is exactly one fee: the deposit would mint nothing.
        let fee = u128::from(LEDGER_FEE);
        assert_eq!(
            to_send_with_empty_ledger(40 * T + 2 * fee, 40 * T, 50),
            Nat::from(0u32)
        );
    }

    #[test]
    fn to_send_is_limited_by_the_percentage_when_the_gap_is_larger() {
        // Ledger at 45T, target 120T: the 75T gap is more than 50% of the 90T above the reserve.
        let to_send = cycles_to_send(
            &Nat::from(45u128 * T),
            &Nat::from(120u128 * T),
            &Nat::from(100u128 * T),
            &Nat::from(10u128 * T),
            50,
        );
        assert_eq!(to_send, Nat::from(45u128 * T));
    }

    #[test]
    fn to_send_is_zero_when_the_ledger_is_at_or_above_the_target() {
        for ledger_balance in [120u128 * T, 130u128 * T] {
            let to_send = cycles_to_send(
                &Nat::from(ledger_balance),
                &Nat::from(120u128 * T),
                &Nat::from(300u128 * T),
                &Nat::from(10u128 * T),
                50,
            );
            assert_eq!(to_send, Nat::from(0u32));
        }
    }

    #[test]
    fn to_send_uses_only_the_balance_above_the_reserve() {
        // The motivating example: 80T balance, 40T reserve, default 50%.
        // Old behaviour sent 40T (50% of total); now it sends 20T (50% of the 40T surplus).
        let to_send = to_send_with_empty_ledger(80 * T, 40 * T, 50);
        assert_eq!(to_send, Nat::from(20u128 * T));
    }

    #[test]
    fn to_send_always_leaves_at_least_the_reserve() {
        let backend_cycles = Nat::from(80u128 * T);
        let reserve = Nat::from(40u128 * T);
        let to_send = to_send_with_empty_ledger(80 * T, 40 * T, 50);
        let retained = backend_cycles - to_send;
        assert!(retained >= reserve);
    }

    #[test]
    fn to_send_is_zero_at_or_below_the_reserve() {
        // Exactly at the reserve.
        assert_eq!(
            to_send_with_empty_ledger(40 * T, 40 * T, 50),
            Nat::from(0u32)
        );
        // Below the reserve.
        assert_eq!(
            to_send_with_empty_ledger(30 * T, 40 * T, 50),
            Nat::from(0u32)
        );
    }

    #[test]
    fn to_send_just_above_the_reserve_sends_a_fraction_of_the_small_surplus() {
        // 40T + 10T surplus, 50% → 5T sent, reserve fully retained.
        let to_send = to_send_with_empty_ledger(50 * T, 40 * T, 50);
        assert_eq!(to_send, Nat::from(5u128 * T));
    }

    const NOW_NS: u64 = 1_000 * 24 * 60 * 60 * 1_000_000_000;

    fn allowance(amount: u64, expires_at: Option<u64>) -> Allowance {
        Allowance {
            allowance: Nat::from(amount),
            expires_at,
        }
    }

    #[test]
    fn allowance_is_kept_when_enough_and_valid_for_the_minimum_time() {
        let fresh = allowance(
            PER_USER_CYCLES_ALLOWANCE,
            Some(NOW_NS + ALLOWANCE_VALIDITY_NS),
        );
        let at_the_minimum = allowance(
            SUFFICIENT_CYCLES_THRESHOLD,
            Some(NOW_NS + ALLOWANCE_MIN_REMAINING_VALIDITY_NS),
        );

        assert!(is_sufficient_allowance(&fresh, NOW_NS));
        assert!(is_sufficient_allowance(&at_the_minimum, NOW_NS));
    }

    #[test]
    fn allowance_is_renewed_when_below_the_threshold() {
        let low = allowance(
            SUFFICIENT_CYCLES_THRESHOLD - 1,
            Some(NOW_NS + ALLOWANCE_VALIDITY_NS),
        );

        assert!(!is_sufficient_allowance(&low, NOW_NS));
    }

    #[test]
    fn allowance_is_renewed_when_it_expires_within_the_minimum_time() {
        let expiring = allowance(
            PER_USER_CYCLES_ALLOWANCE,
            Some(NOW_NS + ALLOWANCE_MIN_REMAINING_VALIDITY_NS - 1),
        );

        assert!(!is_sufficient_allowance(&expiring, NOW_NS));
    }

    #[test]
    fn allowance_without_expiry_is_renewed() {
        let without_expiry = allowance(PER_USER_CYCLES_ALLOWANCE, None);

        assert!(!is_sufficient_allowance(&without_expiry, NOW_NS));
    }

    #[test]
    fn allow_signing_slot_admits_one_call_per_caller() {
        let alice = Principal::from_slice(&[1]);
        let bob = Principal::from_slice(&[2]);

        let alice_slot = AllowSigningSlot::take(alice).expect("a free slot is taken");
        assert!(
            AllowSigningSlot::take(alice).is_none(),
            "a second call of the same caller waits"
        );
        assert!(
            AllowSigningSlot::take(alice).is_none(),
            "a refused take leaves the held slot in place"
        );
        let bob_slot = AllowSigningSlot::take(bob).expect("another caller has its own slot");

        drop(alice_slot);
        let alice_again = AllowSigningSlot::take(alice).expect("dropping frees the slot");
        assert!(
            AllowSigningSlot::take(bob).is_none(),
            "freeing one caller's slot leaves the others held"
        );

        drop(alice_again);
        drop(bob_slot);
        assert!(AllowSigningSlot::take(alice).is_some());
        assert!(AllowSigningSlot::take(bob).is_some());
    }

    #[test]
    fn waiting_for_a_held_allow_signing_slot_stops_after_the_last_read() {
        let caller = Principal::from_slice(&[3]);
        let _held = AllowSigningSlot::take(caller).expect("a free slot is taken");
        let reads = Cell::new(0);

        let waited = block_on(wait_for_allow_signing_slot(caller, || {
            reads.set(reads.get() + 1);
            async { None }
        }));

        assert!(matches!(waited, Err(AllowSigningWaitEnd::StillRunning)));
        assert_eq!(reads.get(), MAX_ALLOW_SIGNING_WAITING_READS);
    }
}
