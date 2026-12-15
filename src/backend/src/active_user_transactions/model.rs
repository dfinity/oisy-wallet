use std::collections::HashSet;

use candid::{Nat, Principal};
use shared::types::{
    active_user_transaction::{
        ActiveUserTransaction, ActiveUserTransactionData, ActiveUserTransactionError,
        ActiveUserTransactionRef, ActiveUserTransactionStatus, ChainFusionData,
        ChainFusionDirection, CreateActiveUserTransactionRequest, CyclesMintData, CyclesTopUpData,
        LifiData, NearIntentsData, OisyTradeData, UpdateActiveUserTransactionRequest, XrpData,
        LIFI_REF_BLOCKHASH, LIFI_REF_NONCE, LIFI_REF_TX_HASH,
        MAX_ACTIVE_USER_TRANSACTIONS_PER_USER, MAX_ACTIVE_USER_TRANSACTION_AMOUNT_BITS,
        MAX_ACTIVE_USER_TRANSACTION_ERROR_LEN, MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REFS,
        MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REF_KEY_LEN,
        MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REF_VALUE_LEN, MAX_ACTIVE_USER_TRANSACTION_ID_LEN,
        MAX_ACTIVE_USER_TRANSACTION_PROGRESS_STEP_LEN, MAX_EVM_ADDRESS_LEN,
        MAX_LIQUIDIUM_POOL_ID_LEN, MAX_XRP_ADDRESS_LEN, MIN_XRP_ADDRESS_LEN, RIFT_REF_ORDER_ID,
        XRP_LEDGER_RESULT_EXPIRED, XRP_LEDGER_RESULT_SUCCESS, XRP_REF_LAST_LEDGER_SEQUENCE,
        XRP_REF_LEDGER_RESULT, XRP_REF_TX_HASH, XRP_TX_HASH_LEN,
    },
    token_id::TokenId,
};

use crate::{
    signer::{CYCLES_LEDGER, ICP_LEDGER},
    types::{
        ActiveUserTransactionKey, ActiveUserTransactionsMap, ActiveUserTransactionsSeenMap, Candid,
        StoredPrincipal,
    },
};

/// Create a new active transaction. Checks are ordered so callers always see
/// the most informative error: `InvalidId` → `AlreadyExists` (idempotent
/// retries land here even at the cap) → `InvalidData` → `AlreadyInFlight` →
/// `TooManyActiveTransactions`. `AlreadyInFlight` precedes the cap because it
/// names the specific reason this create is refused and tells the caller what to
/// wait for, where the cap only says the store is full. The cap comes last for a
/// second reason: at the cap, `make_room` deletes finished rows, and a create
/// refused for any other reason must delete nothing.
pub fn create(
    map: &mut ActiveUserTransactionsMap,
    principal: Principal,
    request: CreateActiveUserTransactionRequest,
    now_ns: u64,
) -> Result<ActiveUserTransaction, ActiveUserTransactionError> {
    validate_id(&request.id)?;

    let key = key(principal, &request.id);
    if map.contains_key(&key) {
        return Err(ActiveUserTransactionError::AlreadyExists);
    }

    validate_data(&request.data)?;
    validate_progress_step(request.progress_step.as_deref())?;
    validate_external_refs(&request.external_refs)?;

    if let Some(source_address) = xrp_payment_source(&request.data) {
        // Required here and not only in `validate_data`, which cannot see the
        // refs: both values are derived from the signed blob before this call, so
        // a row arriving without them describes a payment nothing could ever poll.
        require_xrp_refs(&request.external_refs)?;

        // An XRPL `Sequence` is a nonce, so at most one unresolved payment may
        // exist per source address — whether a send or a swap's deposit makes it.
        // The frontend refuses early too, but that check cannot be atomic with this
        // create — between the two it reads the account, derives a signing key and
        // takes a threshold signature, and a second tab can pass its own check
        // inside that window. This call is the only place that sees the check and
        // the write at once, so this is what actually holds the invariant.
        if has_xrp_payment_in_flight(map, principal, source_address) {
            return Err(ActiveUserTransactionError::AlreadyInFlight);
        }
    }

    // The ckSOL minter takes one deposit per account at a time, and a SOL → ckSOL row takes the
    // first deposit above the latest one before its transfer, so two open rows would both take the
    // same deposit. As for XRP, the frontend refuses early too, but a second tab can pass its own
    // check before the first row exists, and only this call sees the check and the write at once.
    if is_sol_mint(&request.data) && has_sol_mint_in_flight(map, principal) {
        return Err(ActiveUserTransactionError::AlreadyInFlight);
    }

    if let ActiveUserTransactionData::Lifi(data) = &request.data {
        // Required here and not only in `validate_data`, which cannot see the
        // refs: the row is opened after the source transaction is broadcast, so
        // a row arriving without its poll keys describes a swap nothing could
        // ever drive to a terminal status.
        require_lifi_refs(data, &request.external_refs)?;
    }

    if let ActiveUserTransactionData::Rift(_) = &request.data {
        // Required for the same reason as LI.FI's poll keys: the order id is the
        // only thing the poller reads.
        let order_id = require_rift_order_id(&request.external_refs)?;

        // Rift answers a repeated `POST /order` with the same order, and until it
        // sees the first deposit that order still reads `awaiting_deposit`. So a
        // retry after an unclear broadcast, or a second tab on the same quote,
        // would pass every frontend check and send a second deposit to the same
        // address. As for XRP, only this call sees the check and the write at
        // once, so this is what actually holds the invariant.
        if has_rift_order(map, principal, order_id) {
            return Err(ActiveUserTransactionError::AlreadyInFlight);
        }
    }

    make_room(map, principal)?;

    let tx = ActiveUserTransaction {
        id: request.id,
        status: ActiveUserTransactionStatus::Pending,
        data: request.data,
        progress_step: request.progress_step,
        external_refs: request.external_refs,
        created_at_ns: now_ns,
        updated_at_ns: now_ns,
        error: None,
    };

    map.insert(key, Candid(tx.clone()));
    Ok(tx)
}

/// Apply a partial update to an existing active transaction. Status transitions
/// are validated; updates against missing or other-user records are rejected.
pub fn update(
    map: &mut ActiveUserTransactionsMap,
    principal: Principal,
    request: UpdateActiveUserTransactionRequest,
    now_ns: u64,
) -> Result<ActiveUserTransaction, ActiveUserTransactionError> {
    validate_id(&request.id)?;

    let entry_key = key(principal, &request.id);
    let mut current = map
        .get(&entry_key)
        .map(|c| c.0)
        .ok_or(ActiveUserTransactionError::NotFound)?;

    if let Some(step) = request.progress_step.as_deref() {
        validate_progress_step(Some(step))?;
    }
    if let Some(refs) = request.external_refs.as_ref() {
        validate_external_refs(refs)?;

        // `external_refs` is replaced wholesale, so without this an update could
        // strip the poll keys off a row that is already refusing payments — the
        // same unresolvable state `create` now rejects, reached one call later.
        // Held for terminal rows too: the invariant is the record's, not a phase's.
        if xrp_payment_source(&current.data).is_some() {
            require_xrp_refs(refs)?;
        }
        // Same reasoning for a LI.FI row, whose poll keys an update could strip
        // just as well.
        if let ActiveUserTransactionData::Lifi(data) = &current.data {
            require_lifi_refs(data, refs)?;
        }
        // And for a Rift row, whose order id is also what the one-row-per-order
        // guard is keyed by: swapping it for another order's would let that order
        // be paid twice, so it can be neither stripped nor changed. Compared
        // without case, as `has_rift_order` does: a UUID is hex, so a change of
        // case alone still names the same order.
        if let ActiveUserTransactionData::Rift(_) = &current.data {
            let order_id = require_rift_order_id(refs)?;
            if !rift_order_id(&current.external_refs)
                .is_some_and(|id| id.eq_ignore_ascii_case(order_id))
            {
                return Err(ActiveUserTransactionError::InvalidData(format!(
                    "{RIFT_REF_ORDER_ID} cannot change"
                )));
            }
        }
    }
    if let Some(err) = request.error.as_deref() {
        validate_error(err)?;
    }

    if let Some(new_status) = request.status.as_ref() {
        validate_transition(&current.status, new_status)?;

        if leaves_pending_xrp_deposit(&current, new_status) {
            require_ledger_resolution(
                new_status,
                request
                    .external_refs
                    .as_deref()
                    .unwrap_or(&current.external_refs),
            )?;
        }

        current.status = new_status.clone();
    }
    if let Some(step) = request.progress_step {
        current.progress_step = Some(step);
    }
    if let Some(refs) = request.external_refs {
        current.external_refs = refs;
    }
    if let Some(err) = request.error {
        current.error = Some(err);
    }
    current.updated_at_ns = now_ns;

    map.insert(entry_key, Candid(current.clone()));
    Ok(current)
}

/// Delete an active transaction. Idempotent — returns `Ok(())` whether or not
/// the record existed (the FE only cares that it is gone).
pub fn delete(
    map: &mut ActiveUserTransactionsMap,
    principal: Principal,
    id: String,
) -> Result<(), ActiveUserTransactionError> {
    validate_id(&id)?;
    map.remove(&ActiveUserTransactionKey(StoredPrincipal(principal), id));
    Ok(())
}

/// The active transactions visible to the caller. Records stay until the FE
/// deletes them on user acknowledgement, or until `create` needs the room and
/// they are the oldest finished ones.
pub fn list(map: &ActiveUserTransactionsMap, principal: Principal) -> Vec<ActiveUserTransaction> {
    scan_principal(map, principal).map(|(_, c)| c.0).collect()
}

/// The time up to which the caller has seen their records. Zero until they
/// first mark them seen.
pub fn seen_up_to(seen: &ActiveUserTransactionsSeenMap, principal: Principal) -> u64 {
    seen.get(&StoredPrincipal(principal)).unwrap_or(0)
}

/// Moves the caller's seen mark up to `up_to_ns` and returns the mark stored
/// afterwards.
///
/// Never backwards: two devices can mark out of order, and the later call must
/// not turn records the earlier one marked unread again. Never past `now_ns`: a
/// mark in the future would hide records that are yet to change.
pub fn mark_seen(
    seen: &mut ActiveUserTransactionsSeenMap,
    principal: Principal,
    up_to_ns: u64,
    now_ns: u64,
) -> u64 {
    let current = seen_up_to(seen, principal);
    let next = current.max(up_to_ns.min(now_ns));

    if next > current {
        seen.insert(StoredPrincipal(principal), next);
    }

    next
}

/// Whether an XRP payment from this source address can still apply.
///
/// Per **address**, not per user: a record for a different address says nothing
/// about this one's sequence, and refusing on it would block an unrelated payment.
/// Compared raw, like everywhere else this address travels — a classic address is
/// base58 over a checksummed payload, so case is significant.
fn has_xrp_payment_in_flight(
    map: &ActiveUserTransactionsMap,
    principal: Principal,
    source_address: &str,
) -> bool {
    scan_principal(map, principal).any(|(_, Candid(tx))| {
        xrp_payment_source(&tx.data) == Some(source_address) && holds_xrp_address(&tx)
    })
}

/// The XRP address a row's payment is sent from, for the rows that make one: an
/// XRP send, and a swap whose deposit is an XRP payment. With
/// `holds_xrp_address`, the one place that knows which rows those are — a new
/// kind of row that makes an XRP payment is added here and nowhere else.
fn xrp_payment_source(data: &ActiveUserTransactionData) -> Option<&str> {
    match data {
        ActiveUserTransactionData::Xrp(d) => Some(&d.source_address),
        ActiveUserTransactionData::NearIntents(d) => d.source_address.as_deref(),
        _ => None,
    }
}

/// Whether a row's XRP payment can still apply. A send's can until the row is
/// terminal. A swap's deposit can only while the row is `Pending`: once the
/// deposit validates, the frontend moves the row to `Executing`, and the swap
/// goes on at 1Click without holding the address.
fn holds_xrp_address(tx: &ActiveUserTransaction) -> bool {
    match tx.data {
        ActiveUserTransactionData::Xrp(_) => matches!(
            tx.status,
            ActiveUserTransactionStatus::Pending | ActiveUserTransactionStatus::Executing
        ),
        ActiveUserTransactionData::NearIntents(_) => {
            matches!(tx.status, ActiveUserTransactionStatus::Pending)
        }
        _ => false,
    }
}

/// Whether the caller has a SOL → ckSOL conversion that is not terminal yet.
///
/// Per user rather than per minter: OISY converts through one ckSOL minter.
fn has_sol_mint_in_flight(map: &ActiveUserTransactionsMap, principal: Principal) -> bool {
    scan_principal(map, principal)
        .any(|(_, Candid(tx))| is_sol_mint(&tx.data) && !tx.status.is_terminal())
}

/// Whether any of the caller's Rift rows, **in any status**, already tracks
/// `order_id`. A finished one counts too: a delivered or refunded order's deposit
/// address must not be paid again either. A row the frontend deleted after a
/// definitive broadcast refusal no longer counts, rightly, since nothing was sent.
///
/// Nor does a finished row the user dismissed, or `make_room` evicted at the cap.
/// Both happen only once the first deposit has settled, so a tab that stalled
/// before broadcasting could then pass this check. The frontend covers that gap
/// by re-reading the order right before it broadcasts, and sends nothing unless
/// the order still awaits its first deposit. Keeping used order ids here past
/// their row would need state of its own, which the spec chose not to add.
///
/// Per user, like every other check here: rows are principal-scoped, and an order
/// is created for one user's addresses. Compared without case, since a UUID is hex.
fn has_rift_order(map: &ActiveUserTransactionsMap, principal: Principal, order_id: &str) -> bool {
    scan_principal(map, principal).any(|(_, Candid(tx))| {
        matches!(tx.data, ActiveUserTransactionData::Rift(_))
            && rift_order_id(&tx.external_refs).is_some_and(|id| id.eq_ignore_ascii_case(order_id))
    })
}

fn is_sol_mint(data: &ActiveUserTransactionData) -> bool {
    matches!(
        data,
        ActiveUserTransactionData::ChainFusion(ChainFusionData {
            direction: ChainFusionDirection::SolToCkSol,
            ..
        })
    )
}

/// Make room for one more of the caller's records. Below the cap this does
/// nothing. At the cap it deletes as many of the caller's finished rows —
/// `Succeeded` or `Failed` — as the new record needs, least recently updated
/// first, and refuses with `TooManyActiveTransactions`, deleting nothing, when
/// there are not enough of them.
///
/// Finished rows otherwise stay until the user dismisses them, so without this a
/// user who never does is locked out of every flow that needs a record.
/// `Pending` and `Executing` rows are never deleted: they are still settling, and
/// an open XRP row is what refuses a second payment from its address. Among
/// finished rows, the one updated longest ago is the outcome the user is least
/// likely still to look at.
fn make_room(
    map: &mut ActiveUserTransactionsMap,
    principal: Principal,
) -> Result<(), ActiveUserTransactionError> {
    let count = count_records(map, principal);
    if count < MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
        return Ok(());
    }

    // One past the cap's excess, so the new record fits. More than one only if
    // the cap was ever lowered below what users already hold.
    let needed = count + 1 - MAX_ACTIVE_USER_TRANSACTIONS_PER_USER;

    let mut finished: Vec<(u64, ActiveUserTransactionKey)> = scan_principal(map, principal)
        .filter(|(_, Candid(tx))| tx.status.is_terminal())
        .map(|(key, Candid(tx))| (tx.updated_at_ns, key))
        .collect();

    if finished.len() < needed {
        return Err(ActiveUserTransactionError::TooManyActiveTransactions);
    }

    // Stable, so rows updated at the same instant keep key order and the choice
    // is deterministic.
    finished.sort_by_key(|(updated_at_ns, _)| *updated_at_ns);

    for (_, key) in finished.into_iter().take(needed) {
        map.remove(&key);
    }

    Ok(())
}

fn count_records(map: &ActiveUserTransactionsMap, principal: Principal) -> usize {
    let lower = key(principal, "");
    map.range(lower..)
        .take_while(|entry| entry.key().0 .0 == principal)
        .count()
}

fn scan_principal(
    map: &ActiveUserTransactionsMap,
    principal: Principal,
) -> impl Iterator<Item = (ActiveUserTransactionKey, Candid<ActiveUserTransaction>)> + '_ {
    let lower = key(principal, "");
    // `LazyEntry::into_pair` would let us replace the closure with a method
    // reference, but `ic_stable_structures::btreemap::iter` is a private module
    // so the type cannot be named outside the crate.
    #[expect(
        clippy::redundant_closure_for_method_calls,
        reason = "LazyEntry type path is not publicly exported by ic-stable-structures"
    )]
    map.range(lower..)
        .take_while(move |entry| entry.key().0 .0 == principal)
        .map(|entry| entry.into_pair())
}

fn key(principal: Principal, id: &str) -> ActiveUserTransactionKey {
    ActiveUserTransactionKey(StoredPrincipal(principal), id.to_string())
}

fn validate_id(id: &str) -> Result<(), ActiveUserTransactionError> {
    if id.is_empty() || id.len() > MAX_ACTIVE_USER_TRANSACTION_ID_LEN {
        return Err(ActiveUserTransactionError::InvalidId);
    }
    if !id.chars().all(|c| c.is_ascii_graphic()) {
        return Err(ActiveUserTransactionError::InvalidId);
    }
    Ok(())
}

fn validate_progress_step(step: Option<&str>) -> Result<(), ActiveUserTransactionError> {
    if let Some(s) = step {
        if s.len() > MAX_ACTIVE_USER_TRANSACTION_PROGRESS_STEP_LEN {
            return Err(ActiveUserTransactionError::InvalidData(
                "progress_step too long".to_string(),
            ));
        }
    }
    Ok(())
}

fn validate_error(error: &str) -> Result<(), ActiveUserTransactionError> {
    if error.len() > MAX_ACTIVE_USER_TRANSACTION_ERROR_LEN {
        return Err(ActiveUserTransactionError::InvalidData(
            "error message too long".to_string(),
        ));
    }
    Ok(())
}

fn validate_external_refs(
    refs: &[ActiveUserTransactionRef],
) -> Result<(), ActiveUserTransactionError> {
    if refs.len() > MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REFS {
        return Err(ActiveUserTransactionError::InvalidData(
            "too many external_refs".to_string(),
        ));
    }
    let mut seen = HashSet::with_capacity(refs.len());
    for ActiveUserTransactionRef { key, value } in refs {
        if key.is_empty() || key.len() > MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REF_KEY_LEN {
            return Err(ActiveUserTransactionError::InvalidData(
                "external_refs key invalid length".to_string(),
            ));
        }
        if value.len() > MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REF_VALUE_LEN {
            return Err(ActiveUserTransactionError::InvalidData(
                "external_refs value too long".to_string(),
            ));
        }
        if !seen.insert(key.as_str()) {
            return Err(ActiveUserTransactionError::InvalidData(
                "duplicate external_refs key".to_string(),
            ));
        }
    }
    Ok(())
}

fn validate_data(data: &ActiveUserTransactionData) -> Result<(), ActiveUserTransactionError> {
    match data {
        ActiveUserTransactionData::OneSecIcpToEvm(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_evm_address(&d.recipient_evm_address)?;
        }
        ActiveUserTransactionData::OneSecEvmToIcp(d) => {
            require_valid_amount(&d.amount, "amount")?;
            if d.recipient_principal == Principal::anonymous() {
                return Err(ActiveUserTransactionError::InvalidData(
                    "recipient_principal must not be anonymous".to_string(),
                ));
            }
        }
        ActiveUserTransactionData::Liquidium(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_pool_id(&d.pool_id)?;
        }
        ActiveUserTransactionData::NearIntents(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_near_intents_source_address(d)?;
        }
        ActiveUserTransactionData::Velora(d) => {
            require_valid_amount(&d.amount, "amount")?;
        }
        ActiveUserTransactionData::ChainFusion(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_chain_fusion_pair(d)?;
        }
        ActiveUserTransactionData::CyclesMint(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_cycles_mint_pair(d)?;
        }
        ActiveUserTransactionData::OisyTrade(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_oisy_trade_pair(d)?;
        }
        ActiveUserTransactionData::Xrp(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_valid_amount(&d.fee, "fee")?;
            require_xrp_token(&d.token)?;
            require_xrp_address(&d.source_address, "source_address")?;
            require_xrp_address(&d.destination_address, "destination_address")?;
            require_distinct_xrp_accounts(d)?;
        }
        ActiveUserTransactionData::Lifi(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_lifi_pair(d)?;
        }
        ActiveUserTransactionData::CyclesTopUp(d) => {
            require_valid_amount(&d.amount, "amount")?;
            require_cycles_top_up(d)?;
        }
        ActiveUserTransactionData::Rift(d) => {
            require_valid_amount(&d.amount, "amount")?;
        }
    }
    Ok(())
}

/// An amount is a base-unit balance, so it is positive and fits the widest
/// integer any supported chain uses. The upper bound is what makes the encoded
/// size of a record provable: `Nat` is variable-length, so an unbounded amount
/// would let a single record carry megabytes into permanent stable memory.
///
/// `field` is named rather than assumed because a payload can carry more than
/// one such value — an XRP row validates its transaction cost here too, and
/// reporting that as an `amount` problem sends the reader to the wrong field.
fn require_valid_amount(amount: &Nat, field: &str) -> Result<(), ActiveUserTransactionError> {
    if amount.0 == 0u32.into() {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{field} must be greater than zero"
        )));
    }
    if amount.0.bits() > MAX_ACTIVE_USER_TRANSACTION_AMOUNT_BITS {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{field} is too large"
        )));
    }
    Ok(())
}

fn require_pool_id(pool_id: &str) -> Result<(), ActiveUserTransactionError> {
    if pool_id.is_empty() || pool_id.len() > MAX_LIQUIDIUM_POOL_ID_LEN {
        return Err(ActiveUserTransactionError::InvalidData(
            "pool_id invalid length".to_string(),
        ));
    }
    Ok(())
}

/// Each direction fixes which side of the conversion is the ck (ICRC) token and
/// what kind the other side must be. `data` is immutable after creation and the
/// FE poller picks its settlement oracle from `direction`, so a pair that
/// contradicts the direction could never settle and would occupy one of the
/// user's slots forever — reject it up front. Kinds only, deliberately: any
/// EVM chain id and any ICRC ledger stay valid so testnets need no special
/// casing here.
fn require_chain_fusion_pair(data: &ChainFusionData) -> Result<(), ActiveUserTransactionError> {
    let is_btc = |t: &TokenId| matches!(t, TokenId::BtcNativeMainnet | TokenId::BtcNativeTestnet);
    let is_eth = |t: &TokenId| matches!(t, TokenId::EvmNative(_));
    let is_erc20 = |t: &TokenId| matches!(t, TokenId::Erc20(..));
    let is_sol = |t: &TokenId| matches!(t, TokenId::SolNativeMainnet | TokenId::SolNativeDevnet);
    let is_ck = |t: &TokenId| matches!(t, TokenId::Icrc(_));

    let ok = match data.direction {
        ChainFusionDirection::BtcToCkBtc => is_btc(&data.source_token) && is_ck(&data.dest_token),
        ChainFusionDirection::CkBtcToBtc => is_ck(&data.source_token) && is_btc(&data.dest_token),
        ChainFusionDirection::EthToCkEth => is_eth(&data.source_token) && is_ck(&data.dest_token),
        ChainFusionDirection::CkEthToEth => is_ck(&data.source_token) && is_eth(&data.dest_token),
        ChainFusionDirection::Erc20ToCkErc20 => {
            is_erc20(&data.source_token) && is_ck(&data.dest_token)
        }
        ChainFusionDirection::CkErc20ToErc20 => {
            is_ck(&data.source_token) && is_erc20(&data.dest_token)
        }
        ChainFusionDirection::SolToCkSol => is_sol(&data.source_token) && is_ck(&data.dest_token),
        ChainFusionDirection::CkSolToSol => is_ck(&data.source_token) && is_sol(&data.dest_token),
    };

    if ok {
        Ok(())
    } else {
        Err(ActiveUserTransactionError::InvalidData(
            "token pair does not match chain-fusion direction".to_string(),
        ))
    }
}

/// ICP in either of its spellings: the wallet sends it as `Icrc` of its ledger,
/// while `IcpNative` exists for the exchange-rate path.
fn is_icp_token(token: &TokenId) -> bool {
    match token {
        TokenId::IcpNative => true,
        TokenId::Icrc(ledger) => *ledger == *ICP_LEDGER,
        _ => false,
    }
}

/// A mint spends ICP, in either of its spellings, and deposits into the cycles
/// ledger. Unlike the other variants, which check kinds only so that testnets
/// and new pairs need no change here, a mint has exactly one pair, and both
/// ledgers have the same id on every network (`icp_ledger` and `cycles_ledger`
/// in `dfx.json`), so both legs are pinned. `data` is immutable after creation,
/// so a row naming any other token would describe a mint that cannot exist.
fn require_cycles_mint_pair(data: &CyclesMintData) -> Result<(), ActiveUserTransactionError> {
    let is_cycles_ledger =
        |t: &TokenId| matches!(t, TokenId::Icrc(ledger) if *ledger == *CYCLES_LEDGER);

    if is_icp_token(&data.source_token) && is_cycles_ledger(&data.dest_token) {
        Ok(())
    } else {
        Err(ActiveUserTransactionError::InvalidData(
            "cycles-mint tokens must be ICP as the source and the cycles ledger as the destination"
                .to_string(),
        ))
    }
}

/// The class byte that ends an opaque principal, the kind the Internet Computer
/// assigns to canisters. A user's principal is self-authenticating (`0x02`), and
/// the anonymous principal is `0x04`.
const OPAQUE_PRINCIPAL_CLASS: u8 = 0x01;

/// A top-up spends ICP, in either of its spellings, and pays the cycles into a
/// canister. `data` is immutable after creation, so a row naming another token,
/// or a principal that is not a canister's, describes a top-up that cannot exist.
/// The canister is checked by kind only: whether it exists is for the CMC to
/// find out, and it refunds a deposit it cannot make.
fn require_cycles_top_up(data: &CyclesTopUpData) -> Result<(), ActiveUserTransactionError> {
    if !is_icp_token(&data.source_token) {
        return Err(ActiveUserTransactionError::InvalidData(
            "cycles-top-up source must be ICP".to_string(),
        ));
    }
    if data.canister_id.as_slice().last() != Some(&OPAQUE_PRINCIPAL_CLASS) {
        return Err(ActiveUserTransactionError::InvalidData(
            "canister_id must be a canister id".to_string(),
        ));
    }
    Ok(())
}

/// An OISY Trade pair is two ledger principals on the Internet Computer, so a
/// row naming an EVM or Solana token is unsatisfiable by construction. `data` is
/// immutable after creation, so such a row could never settle and would occupy
/// one of the user's slots forever — reject it up front. Kinds only,
/// deliberately: any ICRC ledger stays valid, so a newly listed pair needs no
/// change here.
fn require_oisy_trade_pair(data: &OisyTradeData) -> Result<(), ActiveUserTransactionError> {
    let is_ic = |t: &TokenId| matches!(t, TokenId::Icrc(_) | TokenId::IcpNative);

    if is_ic(&data.source_token) && is_ic(&data.dest_token) {
        Ok(())
    } else {
        Err(ActiveUserTransactionError::InvalidData(
            "oisy-trade tokens must both be Internet Computer ledgers".to_string(),
        ))
    }
}

/// The EVM chains a LI.FI row may name: the mainnets whose LI.FI Diamond the
/// frontend pins (`LIFI_DIAMOND_ADDRESSES`). A chain without a pinned Diamond
/// cannot be swapped through, so adding one here goes together with pinning its
/// Diamond in the frontend.
const LIFI_EVM_CHAIN_IDS: [u64; 6] = [
    1,     // Ethereum
    42161, // Arbitrum One
    56,    // BNB Smart Chain
    137,   // Polygon
    8453,  // Base
    4663,  // Robinhood Chain
];

/// The LI.FI poller derives both chains from the token ids, then asks the source
/// chain and LI.FI's status endpoint about them. A pair LI.FI cannot swap for the
/// wallet — an EVM chain without a pinned Diamond, a devnet, an NFT, a chain
/// LI.FI does not serve, Solana → EVM, which is not executed yet, or anything
/// into BTC or from BTC testnet — could never reach a terminal status, and
/// `data` is immutable after creation, so the row would occupy one of the user's
/// slots forever. Reject it up front. Unlike the kind-only checks above, the EVM
/// chains are pinned: they are exactly the chains LI.FI can be called on. Native
/// BTC on mainnet is a source only, toward the same destinations as an EVM one.
fn require_lifi_pair(data: &LifiData) -> Result<(), ActiveUserTransactionError> {
    let supported =
        if is_lifi_evm_token(&data.source_token) || is_lifi_btc_token(&data.source_token) {
            is_lifi_evm_token(&data.dest_token) || is_lifi_solana_token(&data.dest_token)
        } else {
            is_lifi_solana_token(&data.source_token) && is_lifi_solana_token(&data.dest_token)
        };

    if !supported {
        return Err(ActiveUserTransactionError::InvalidData(
            "token pair is outside the LI.FI v1 matrix".to_string(),
        ));
    }

    if is_same_lifi_token(&data.source_token, &data.dest_token) {
        return Err(ActiveUserTransactionError::InvalidData(
            "dest_token must differ from source_token".to_string(),
        ));
    }

    Ok(())
}

/// `TokenId` compares its ERC address as a raw string, so a checksummed and a
/// lower-case spelling of one contract would count as two tokens. Hex is
/// case-insensitive, so ERC addresses are compared without case; SPL mints are
/// base58, where case is significant, so everything else compares as is.
fn is_same_lifi_token(a: &TokenId, b: &TokenId) -> bool {
    match (a, b) {
        (
            TokenId::Erc20(a_address, a_chain_id) | TokenId::Erc4626(a_address, a_chain_id),
            TokenId::Erc20(b_address, b_chain_id) | TokenId::Erc4626(b_address, b_chain_id),
        ) => a_chain_id == b_chain_id && a_address.0.eq_ignore_ascii_case(&b_address.0),
        _ => a == b,
    }
}

fn is_lifi_evm_token(token: &TokenId) -> bool {
    match token {
        // An ERC-4626 vault share is an ERC-20 to LI.FI.
        TokenId::EvmNative(chain_id)
        | TokenId::Erc20(_, chain_id)
        | TokenId::Erc4626(_, chain_id) => LIFI_EVM_CHAIN_IDS.contains(chain_id),
        _ => false,
    }
}

fn is_lifi_solana_token(token: &TokenId) -> bool {
    matches!(token, TokenId::SplMainnet(_) | TokenId::SolNativeMainnet)
}

fn is_lifi_btc_token(token: &TokenId) -> bool {
    matches!(token, TokenId::BtcNativeMainnet)
}

/// The poll keys a LI.FI row needs (see `LIFI_REF_TX_HASH`), required because a
/// row without them could never reach a terminal status and would occupy one of
/// the user's slots forever. Which keys apply follows from the source chain,
/// which `require_lifi_pair` has already confined to a pinned EVM chain, Solana
/// mainnet or Bitcoin mainnet. Shape checks only: the frontend reads every value
/// from the transaction it just signed.
fn require_lifi_refs(
    data: &LifiData,
    refs: &[ActiveUserTransactionRef],
) -> Result<(), ActiveUserTransactionError> {
    let value = |key: &str| {
        refs.iter()
            .find(|ActiveUserTransactionRef { key: k, .. }| k == key)
            .map(|ActiveUserTransactionRef { value, .. }| value.as_str())
    };
    let invalid = |message: String| Err(ActiveUserTransactionError::InvalidData(message));

    let Some(tx_hash) = value(LIFI_REF_TX_HASH) else {
        return invalid(format!("{LIFI_REF_TX_HASH} is required"));
    };

    if is_lifi_solana_token(&data.source_token) {
        if !is_base58_of_len(tx_hash, SOLANA_SIGNATURE_LEN) {
            return invalid(format!("{LIFI_REF_TX_HASH} must be a Solana signature"));
        }

        let Some(blockhash) = value(LIFI_REF_BLOCKHASH) else {
            return invalid(format!(
                "{LIFI_REF_BLOCKHASH} is required for a Solana source"
            ));
        };
        if !is_base58_of_len(blockhash, SOLANA_BLOCKHASH_LEN) {
            return invalid(format!("{LIFI_REF_BLOCKHASH} must be a Solana blockhash"));
        }
    } else if is_lifi_btc_token(&data.source_token) {
        // A BTC txid as block explorers and LI.FI write it, without `0x`. There is
        // no nonce: a BTC transaction that never lands is told apart by its txid.
        if tx_hash.len() != BTC_TXID_LEN || !tx_hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return invalid(format!(
                "{LIFI_REF_TX_HASH} must be {BTC_TXID_LEN} hex characters for a BTC source"
            ));
        }
    } else {
        let is_evm_tx_hash = tx_hash.len() == EVM_TX_HASH_LEN
            && tx_hash
                .strip_prefix("0x")
                .is_some_and(|hex| hex.chars().all(|c| c.is_ascii_hexdigit()));
        if !is_evm_tx_hash {
            return invalid(format!(
                "{LIFI_REF_TX_HASH} must be 0x followed by 64 hex characters"
            ));
        }

        let Some(nonce) = value(LIFI_REF_NONCE) else {
            return invalid(format!("{LIFI_REF_NONCE} is required for an EVM source"));
        };
        // Digits only, then a `u64` parse: an EVM account nonce is a `u64`
        // (EIP-2681), and `parse` alone would accept a leading `+`.
        if !nonce.chars().all(|c| c.is_ascii_digit()) || nonce.parse::<u64>().is_err() {
            return invalid(format!("{LIFI_REF_NONCE} must be a u64"));
        }
    }

    Ok(())
}

fn rift_order_id(refs: &[ActiveUserTransactionRef]) -> Option<&str> {
    refs.iter()
        .find(|ActiveUserTransactionRef { key, .. }| key == RIFT_REF_ORDER_ID)
        .map(|ActiveUserTransactionRef { value, .. }| value.as_str())
}

/// The order id a Rift row needs (see `RIFT_REF_ORDER_ID`), in the shape Rift's
/// API gives it: a UUID. Shape only: the frontend reads it from the order it has
/// just checked against the reviewed quote.
fn require_rift_order_id(
    refs: &[ActiveUserTransactionRef],
) -> Result<&str, ActiveUserTransactionError> {
    let Some(order_id) = rift_order_id(refs) else {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{RIFT_REF_ORDER_ID} is required"
        )));
    };
    if !is_uuid(order_id) {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{RIFT_REF_ORDER_ID} must be a UUID"
        )));
    }
    Ok(order_id)
}

/// The textual form of a UUID: 32 hex digits in groups of 8, 4, 4, 4 and 12,
/// joined by hyphens.
fn is_uuid(value: &str) -> bool {
    const GROUP_LENS: [usize; 5] = [8, 4, 4, 4, 12];

    let mut groups = value.split('-');
    let groups_match = GROUP_LENS.iter().all(|len| {
        groups.next().is_some_and(|group| {
            group.len() == *len && group.chars().all(|c| c.is_ascii_hexdigit())
        })
    });
    groups_match && groups.next().is_none()
}

/// `0x` plus the 32-byte hash in hex.
const EVM_TX_HASH_LEN: usize = 66;
/// A 32-byte BTC txid in hex.
const BTC_TXID_LEN: usize = 64;
/// An Ed25519 signature.
const SOLANA_SIGNATURE_LEN: usize = 64;
/// A SHA-256 hash.
const SOLANA_BLOCKHASH_LEN: usize = 32;

/// Whether `value` is the base58 encoding of exactly `len` bytes, which is how
/// Solana writes signatures and blockhashes.
fn is_base58_of_len(value: &str, len: usize) -> bool {
    bs58::decode(value)
        .into_vec()
        .is_ok_and(|bytes| bytes.len() == len)
}

fn require_evm_address(addr: &str) -> Result<(), ActiveUserTransactionError> {
    if addr.is_empty() || addr.len() > MAX_EVM_ADDRESS_LEN {
        return Err(ActiveUserTransactionError::InvalidData(
            "recipient_evm_address invalid length".to_string(),
        ));
    }
    if !addr.starts_with("0x") {
        return Err(ActiveUserTransactionError::InvalidData(
            "recipient_evm_address must start with 0x".to_string(),
        ));
    }
    if !addr[2..].chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ActiveUserTransactionError::InvalidData(
            "recipient_evm_address must be hex".to_string(),
        ));
    }
    Ok(())
}

/// The row tracks a *native XRP* payment, so a token from any other chain is
/// unsatisfiable by construction — the FE poller would have no ledger to ask.
/// `data` is immutable after creation, so such a row could never resolve and
/// would occupy one of the user's slots forever. Kinds only, deliberately: an
/// XRPL testnet token would be a new `TokenId` variant and belongs in this list
/// when it arrives, not a reason to loosen the check now.
fn require_xrp_token(token: &TokenId) -> Result<(), ActiveUserTransactionError> {
    if matches!(token, TokenId::XrpNativeMainnet) {
        Ok(())
    } else {
        Err(ActiveUserTransactionError::InvalidData(
            "token must be a native XRP token".to_string(),
        ))
    }
}

/// A bound and a shape check, not a re-validation: the FE derives
/// `source_address` from the caller's own key and checks `destination_address`
/// against a full base58check validator before signing. What matters here is
/// that a row cannot carry an arbitrary string into permanent stable memory, and
/// that a value which could never name an XRPL account is refused rather than
/// stored. Mirrors `require_evm_address` — length, prefix, charset, no checksum.
fn require_xrp_address(addr: &str, field: &str) -> Result<(), ActiveUserTransactionError> {
    // Both ends, and the lower one matters as much: a string like `"r"` clears
    // the prefix and charset checks below while being far too short for
    // base58check to have produced it.
    if addr.len() < MIN_XRP_ADDRESS_LEN || addr.len() > MAX_XRP_ADDRESS_LEN {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{field} invalid length"
        )));
    }
    // Classic addresses carry the 0x00 version byte, which base58check always
    // renders as a leading `r`.
    if !addr.starts_with('r') {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{field} must start with r"
        )));
    }
    // XRPL orders the base58 alphabet differently from Bitcoin but uses the same
    // 58 characters: alphanumerics without `0`, `O`, `I` and `l`.
    if !addr
        .chars()
        .all(|c| c.is_ascii_alphanumeric() && !matches!(c, '0' | 'O' | 'I' | 'l'))
    {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{field} must be base58"
        )));
    }
    Ok(())
}

/// A swap from native XRP pays its deposit from the user's XRP address, and the
/// one-payment-in-flight check can only count that payment if the row names the
/// address — without it, a second payment from the same address would pass.
/// Any other source makes no XRP payment, so an address there has no meaning and
/// is refused rather than stored.
fn require_near_intents_source_address(
    data: &NearIntentsData,
) -> Result<(), ActiveUserTransactionError> {
    match (&data.source_token, data.source_address.as_deref()) {
        (TokenId::XrpNativeMainnet, Some(address)) => {
            require_xrp_address(address, "source_address")
        }
        (TokenId::XrpNativeMainnet, None) => Err(ActiveUserTransactionError::InvalidData(
            "source_address is required for a native XRP source".to_string(),
        )),
        (_, Some(_)) => Err(ActiveUserTransactionError::InvalidData(
            "source_address is only allowed for a native XRP source".to_string(),
        )),
        (_, None) => Ok(()),
    }
}

/// XRPL answers a payment whose destination is its sender `temREDUNDANT`, which
/// is never applied — so such a row describes a payment that cannot exist, and
/// the FE refuses it from the arguments alone before signing. Same reasoning as
/// the pair checks above: immutable data that could never resolve.
fn require_distinct_xrp_accounts(data: &XrpData) -> Result<(), ActiveUserTransactionError> {
    // Compared raw, like everywhere else this address travels: a classic address
    // is base58 over a checksummed payload, so case is significant and two forms
    // differing in it are not one address.
    if data.source_address == data.destination_address {
        return Err(ActiveUserTransactionError::InvalidData(
            "destination_address must differ from source_address".to_string(),
        ));
    }
    Ok(())
}

/// The two refs an XRP row is polled with, required because a row without them
/// can never resolve.
///
/// The resolver refuses to guess: given no usable poll keys it returns without
/// touching the node, which is correct — a row that cannot name what to poll must
/// not be closed on an assumption. But an open row also refuses every later send
/// from its address, and the frontend offers no way to dismiss one that is not
/// terminal, so such a row would deny that address permanently.
///
/// Bounded tighter than the resolver parses: a ledger index is a `UInt32`, so a
/// value accepted here is always one the resolver can use.
fn require_xrp_refs(refs: &[ActiveUserTransactionRef]) -> Result<(), ActiveUserTransactionError> {
    let value = |key: &str| {
        refs.iter()
            .find(|ActiveUserTransactionRef { key: k, .. }| k == key)
            .map(|ActiveUserTransactionRef { value, .. }| value.as_str())
    };

    let Some(tx_hash) = value(XRP_REF_TX_HASH) else {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{XRP_REF_TX_HASH} is required"
        )));
    };

    if tx_hash.len() != XRP_TX_HASH_LEN || !tx_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{XRP_REF_TX_HASH} must be {XRP_TX_HASH_LEN} hex characters"
        )));
    }

    let Some(last_ledger_sequence) = value(XRP_REF_LAST_LEDGER_SEQUENCE) else {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{XRP_REF_LAST_LEDGER_SEQUENCE} is required"
        )));
    };

    // Digits only, then a `u32` parse: the resolver rejects anything `Number()`
    // would coerce, and a ledger index the transaction was signed against is
    // always a positive `UInt32`.
    if !last_ledger_sequence.chars().all(|c| c.is_ascii_digit())
        || last_ledger_sequence.parse::<u32>().is_ok_and(|n| n == 0)
        || last_ledger_sequence.parse::<u32>().is_err()
    {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{XRP_REF_LAST_LEDGER_SEQUENCE} must be a positive UInt32"
        )));
    }

    Ok(())
}

/// Whether an update moves a swap from XRP out of `Pending` — the one status in
/// which `holds_xrp_address` holds its address.
fn leaves_pending_xrp_deposit(
    current: &ActiveUserTransaction,
    to: &ActiveUserTransactionStatus,
) -> bool {
    matches!(current.data, ActiveUserTransactionData::NearIntents(_))
        && xrp_payment_source(&current.data).is_some()
        && current.status == ActiveUserTransactionStatus::Pending
        && *to != ActiveUserTransactionStatus::Pending
}

/// A swap from XRP leaves `Pending` only on its deposit's resolution on the
/// ledger, recorded in `ledger_result`: `tesSUCCESS` moves it to `Executing`, a
/// `tec` code or `expired` to `Failed`. Leaving `Pending` releases the address,
/// and a client that follows 1Click instead — a frontend from before the swap
/// UI maps 1Click's `PENDING_DEPOSIT` to `Executing` — would release it while
/// the deposit can still apply.
fn require_ledger_resolution(
    to: &ActiveUserTransactionStatus,
    refs: &[ActiveUserTransactionRef],
) -> Result<(), ActiveUserTransactionError> {
    let Some(result) = refs
        .iter()
        .find(|ActiveUserTransactionRef { key, .. }| key == XRP_REF_LEDGER_RESULT)
        .map(|ActiveUserTransactionRef { value, .. }| value.as_str())
    else {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{XRP_REF_LEDGER_RESULT} is required to leave Pending"
        )));
    };

    let resolves_to = if result == XRP_LEDGER_RESULT_SUCCESS {
        ActiveUserTransactionStatus::Executing
    } else if result == XRP_LEDGER_RESULT_EXPIRED || is_tec_code(result) {
        ActiveUserTransactionStatus::Failed
    } else {
        return Err(ActiveUserTransactionError::InvalidData(format!(
            "{XRP_REF_LEDGER_RESULT} must be {XRP_LEDGER_RESULT_SUCCESS}, a tec code or {XRP_LEDGER_RESULT_EXPIRED}"
        )));
    };

    if *to == resolves_to {
        Ok(())
    } else {
        Err(ActiveUserTransactionError::IllegalStatusTransition)
    }
}

/// An XRPL `tec` result: applied, failed, fee claimed.
fn is_tec_code(value: &str) -> bool {
    value.strip_prefix("tec").is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
    })
}

fn validate_transition(
    from: &ActiveUserTransactionStatus,
    to: &ActiveUserTransactionStatus,
) -> Result<(), ActiveUserTransactionError> {
    use ActiveUserTransactionStatus::{Executing, Failed, Pending, Succeeded};

    let ok = matches!(
        (from, to),
        (Pending, Pending | Executing | Succeeded | Failed)
            | (Executing, Executing | Succeeded | Failed)
            | (Succeeded, Succeeded)
            | (Failed, Failed)
    );

    if ok {
        Ok(())
    } else {
        Err(ActiveUserTransactionError::IllegalStatusTransition)
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, collections::BTreeSet};

    use candid::{Nat, Principal};
    use ic_stable_structures::{
        memory_manager::{MemoryId, MemoryManager},
        DefaultMemoryImpl,
    };
    use pretty_assertions::assert_eq;
    use shared::types::{
        active_user_transaction::{
            ActiveUserTransaction, ActiveUserTransactionData, ActiveUserTransactionError,
            ActiveUserTransactionRef, ActiveUserTransactionStatus, ChainFusionData,
            ChainFusionDirection, CreateActiveUserTransactionRequest, CyclesMintData,
            CyclesTopUpData, LifiData, LiquidiumAction, LiquidiumData, NearIntentsData,
            OisyTradeData, OisyTradeSide, OneSecEvmToIcpData, OneSecIcpToEvmData, RiftData,
            UpdateActiveUserTransactionRequest, VeloraData, VeloraSwapMode, XrpData,
            LIFI_REF_BLOCKHASH, LIFI_REF_NONCE, LIFI_REF_TX_HASH,
            MAX_ACTIVE_USER_TRANSACTIONS_PER_USER, MAX_LIQUIDIUM_POOL_ID_LEN, RIFT_REF_ORDER_ID,
            XRP_REF_LAST_LEDGER_SEQUENCE, XRP_REF_LEDGER_RESULT, XRP_REF_TX_HASH, XRP_TX_HASH_LEN,
        },
        custom_token::{ErcTokenId, SplTokenId},
        token_id::TokenId,
    };

    use super::{create, delete, list, mark_seen, seen_up_to, update};
    use crate::types::maps::{ActiveUserTransactionsMap, ActiveUserTransactionsSeenMap};

    const PRINCIPAL_TEXT: &str = "7blps-itamd-lzszp-7lbda-4nngn-fev5u-2jvpn-6y3ap-eunp7-kz57e-fqe";
    const OTHER_PRINCIPAL_TEXT: &str =
        "535yc-uxytb-gfk7h-tny7p-vjkoe-i4krp-3qmcl-uqfgr-cpgej-yqtjq-rqe";

    fn setup() -> (
        ActiveUserTransactionsMap,
        RefCell<MemoryManager<DefaultMemoryImpl>>,
    ) {
        let mm = RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
        let map = ActiveUserTransactionsMap::init(mm.borrow().get(MemoryId::new(0)));
        (map, mm)
    }

    fn seen_setup() -> (
        ActiveUserTransactionsSeenMap,
        RefCell<MemoryManager<DefaultMemoryImpl>>,
    ) {
        let mm = RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
        let seen = ActiveUserTransactionsSeenMap::init(mm.borrow().get(MemoryId::new(0)));
        (seen, mm)
    }

    fn principal() -> Principal {
        Principal::from_text(PRINCIPAL_TEXT).unwrap()
    }

    fn other_principal() -> Principal {
        Principal::from_text(OTHER_PRINCIPAL_TEXT).unwrap()
    }

    fn sample_data() -> ActiveUserTransactionData {
        ActiveUserTransactionData::OneSecIcpToEvm(OneSecIcpToEvmData {
            source_token: TokenId::IcpNative,
            dest_token: TokenId::EvmNative(1),
            amount: Nat::from(1_000_000u64),
            recipient_evm_address: "0x0000000000000000000000000000000000000001".to_string(),
        })
    }

    fn create_req(id: &str) -> CreateActiveUserTransactionRequest {
        CreateActiveUserTransactionRequest {
            id: id.to_string(),
            data: sample_data(),
            progress_step: None,
            external_refs: vec![],
        }
    }

    #[test]
    fn create_and_get_roundtrip() {
        let (mut map, _mm) = setup();
        let tx = create(&mut map, principal(), create_req("id-1"), 1).expect("create");
        assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);
        assert_eq!(tx.created_at_ns, 1);
        assert_eq!(tx.updated_at_ns, 1);

        let res = list(&map, principal());
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].id, "id-1");
    }

    #[test]
    fn duplicate_id_rejected() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("id-1"), 1).expect("first");
        let err = create(&mut map, principal(), create_req("id-1"), 2).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::AlreadyExists);
    }

    #[test]
    fn empty_id_rejected() {
        let (mut map, _mm) = setup();
        let err = create(&mut map, principal(), create_req(""), 1).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::InvalidId);
    }

    #[test]
    fn id_with_non_ascii_rejected() {
        let (mut map, _mm) = setup();
        let err = create(&mut map, principal(), create_req("naïve-id"), 1).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::InvalidId);
    }

    #[test]
    fn zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.data = ActiveUserTransactionData::OneSecIcpToEvm(OneSecIcpToEvmData {
            source_token: TokenId::IcpNative,
            dest_token: TokenId::EvmNative(1),
            amount: Nat::from(0u32),
            recipient_evm_address: "0x0000000000000000000000000000000000000001".to_string(),
        });
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    /// 2^256 - 1, the widest base-unit amount any supported chain can express.
    const MAX_WIDTH_AMOUNT: &[u8] =
        b"115792089237316195423570985008687907853269984665640564039457584007913129639935";
    /// 2^256, one bit too wide.
    const OVER_WIDTH_AMOUNT: &[u8] =
        b"115792089237316195423570985008687907853269984665640564039457584007913129639936";

    fn data_with_amount(amount: Nat) -> ActiveUserTransactionData {
        ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::IcpNative,
            dest_token: TokenId::EvmNative(1),
            amount,
            source_address: None,
        })
    }

    #[test]
    fn max_width_amount_accepted() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.data = data_with_amount(Nat::parse(MAX_WIDTH_AMOUNT).unwrap());
        create(&mut map, principal(), req, 1).expect("create");
    }

    #[test]
    fn oversized_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.data = data_with_amount(Nat::parse(OVER_WIDTH_AMOUNT).unwrap());
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        assert_eq!(list(&map, principal()).len(), 0);
    }

    /// A `Nat` is variable-length on the wire, so the payload an attacker can
    /// attach is bounded only by the ingress message limit, not by 256 bits.
    #[test]
    fn far_oversized_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.data = data_with_amount(Nat::parse(&b"9".repeat(10_000)).unwrap());
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        assert_eq!(list(&map, principal()).len(), 0);
    }

    #[test]
    fn malformed_eth_address_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.data = ActiveUserTransactionData::OneSecIcpToEvm(OneSecIcpToEvmData {
            source_token: TokenId::IcpNative,
            dest_token: TokenId::EvmNative(1),
            amount: Nat::from(1u32),
            recipient_evm_address: "not-an-address".to_string(),
        });
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    fn liquidium_data(amount: u64, pool_id: &str) -> ActiveUserTransactionData {
        ActiveUserTransactionData::Liquidium(LiquidiumData {
            action: LiquidiumAction::Supply,
            pool_id: pool_id.to_string(),
            token: TokenId::Icrc(Principal::from_text("mxzaz-hqaaa-aaaar-qaada-cai").unwrap()),
            amount: Nat::from(amount),
        })
    }

    #[test]
    fn liquidium_create_roundtrip() {
        let (mut map, _mm) = setup();
        let mut req = create_req("liq-1");
        req.data = liquidium_data(5_100, "mxzaz-hqaaa-aaaar-qaada-cai");
        let tx = create(&mut map, principal(), req, 1).expect("create");
        assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);
        assert_eq!(
            tx.data,
            liquidium_data(5_100, "mxzaz-hqaaa-aaaar-qaada-cai")
        );
    }

    #[test]
    fn liquidium_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("liq-1");
        req.data = liquidium_data(0, "mxzaz-hqaaa-aaaar-qaada-cai");
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    #[test]
    fn liquidium_empty_pool_id_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("liq-1");
        req.data = liquidium_data(5_100, "");
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    #[test]
    fn liquidium_overlong_pool_id_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("liq-1");
        // A canister principal text is at most 63 chars; anything longer can
        // never be a valid pool id.
        req.data = liquidium_data(5_100, &"a".repeat(MAX_LIQUIDIUM_POOL_ID_LEN + 1));
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    fn near_intents_data(amount: u64) -> ActiveUserTransactionData {
        ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::EvmNative(8453),
            dest_token: TokenId::SolNativeMainnet,
            amount: Nat::from(amount),
            source_address: None,
        })
    }

    #[test]
    fn near_intents_create_roundtrip() {
        let (mut map, _mm) = setup();
        let mut req = create_req("near-1");
        req.data = near_intents_data(250_000);
        let tx = create(&mut map, principal(), req, 1).expect("create");
        assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);
        assert_eq!(tx.data, near_intents_data(250_000));
    }

    #[test]
    fn near_intents_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("near-1");
        req.data = near_intents_data(0);
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    fn near_intents_btc_source_data(amount: u64) -> ActiveUserTransactionData {
        ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::BtcNativeMainnet,
            dest_token: TokenId::EvmNative(8453),
            amount: Nat::from(amount),
            source_address: None,
        })
    }

    fn near_intents_btc_dest_data(amount: u64) -> ActiveUserTransactionData {
        ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::SolNativeMainnet,
            dest_token: TokenId::BtcNativeMainnet,
            amount: Nat::from(amount),
            source_address: None,
        })
    }

    #[test]
    fn near_intents_btc_create_roundtrip() {
        // The BTC-via-NEAR-Intents swap relies on the chain-agnostic variant
        // accepting BTC token ids in either position with no extra validation;
        // pin both directions so a validation change cannot break it silently.
        for (id, data) in [
            ("near-btc-src", near_intents_btc_source_data(250_000)),
            ("near-btc-dst", near_intents_btc_dest_data(250_000)),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req(id);
            req.data = data.clone();
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);
            assert_eq!(tx.data, data);

            let listed = list(&map, principal());
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].data, data);
        }
    }

    #[test]
    fn near_intents_btc_zero_amount_rejected() {
        for data in [
            near_intents_btc_source_data(0),
            near_intents_btc_dest_data(0),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("near-btc-1");
            req.data = data;
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        }
    }

    fn velora_data(amount: u64, mode: VeloraSwapMode) -> ActiveUserTransactionData {
        ActiveUserTransactionData::Velora(VeloraData {
            mode,
            source_token: TokenId::Erc20(
                ErcTokenId("0x0000000000000000000000000000000000000abc".to_string()),
                1,
            ),
            dest_token: TokenId::Erc20(
                ErcTokenId("0x0000000000000000000000000000000000000def".to_string()),
                1,
            ),
            amount: Nat::from(amount),
        })
    }

    #[test]
    fn velora_create_roundtrip() {
        // Both modes share one variant, so both must survive create unchanged —
        // the mode is what the FE poller routes on.
        for mode in [VeloraSwapMode::Delta, VeloraSwapMode::Market] {
            let (mut map, _mm) = setup();
            let mut req = create_req("velora-1");
            req.data = velora_data(7_500, mode.clone());
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);
            assert_eq!(tx.data, velora_data(7_500, mode));
        }
    }

    #[test]
    fn velora_zero_amount_rejected() {
        for mode in [VeloraSwapMode::Delta, VeloraSwapMode::Market] {
            let (mut map, _mm) = setup();
            let mut req = create_req("velora-1");
            req.data = velora_data(0, mode);
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        }
    }

    const CKBTC_LEDGER: &str = "mxzaz-hqaaa-aaaar-qaada-cai";
    const CKETH_LEDGER: &str = "ss2fx-dyaaa-aaaar-qacoq-cai";
    const CKUSDC_LEDGER: &str = "xevnm-gaaaa-aaaar-qafnq-cai";
    const CKSOL_LEDGER: &str = "ls5lp-lqaaa-aaaar-qb5oa-cai";
    const USDC_ETHEREUM: &str = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

    fn icrc(ledger: &str) -> TokenId {
        TokenId::Icrc(Principal::from_text(ledger).unwrap())
    }

    fn chain_fusion_data(
        amount: u64,
        direction: ChainFusionDirection,
    ) -> ActiveUserTransactionData {
        // Mirrors `chain_fusion_leg` in the shared-crate tests: each direction
        // carries the token pair it can actually settle, since `validate_data`
        // rejects a pair that contradicts the direction.
        let (source_token, dest_token) = match &direction {
            ChainFusionDirection::BtcToCkBtc => (TokenId::BtcNativeMainnet, icrc(CKBTC_LEDGER)),
            ChainFusionDirection::CkBtcToBtc => (icrc(CKBTC_LEDGER), TokenId::BtcNativeMainnet),
            ChainFusionDirection::EthToCkEth => (TokenId::EvmNative(1), icrc(CKETH_LEDGER)),
            ChainFusionDirection::CkEthToEth => (icrc(CKETH_LEDGER), TokenId::EvmNative(1)),
            ChainFusionDirection::Erc20ToCkErc20 => (
                TokenId::Erc20(ErcTokenId(USDC_ETHEREUM.to_string()), 1),
                icrc(CKUSDC_LEDGER),
            ),
            ChainFusionDirection::CkErc20ToErc20 => (
                icrc(CKUSDC_LEDGER),
                TokenId::Erc20(ErcTokenId(USDC_ETHEREUM.to_string()), 1),
            ),
            ChainFusionDirection::SolToCkSol => (TokenId::SolNativeMainnet, icrc(CKSOL_LEDGER)),
            ChainFusionDirection::CkSolToSol => (icrc(CKSOL_LEDGER), TokenId::SolNativeMainnet),
        };
        ActiveUserTransactionData::ChainFusion(ChainFusionData {
            direction,
            source_token,
            dest_token,
            amount: Nat::from(amount),
        })
    }

    #[test]
    fn chain_fusion_create_roundtrip() {
        // All eight directions share one variant, so each must survive create —
        // and the stable-memory read path — unchanged; the direction is what
        // the FE poller routes on.
        for direction in ChainFusionDirection::ALL {
            let (mut map, _mm) = setup();
            let mut req = create_req("ck-1");
            req.data = chain_fusion_data(1_000, direction.clone());
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);

            let listed = list(&map, principal());
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].data, chain_fusion_data(1_000, direction));
        }
    }

    #[test]
    fn chain_fusion_zero_amount_rejected() {
        for direction in ChainFusionDirection::ALL {
            let (mut map, _mm) = setup();
            let mut req = create_req("ck-1");
            req.data = chain_fusion_data(0, direction);
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        }
    }

    #[test]
    fn chain_fusion_mismatched_token_pair_rejected() {
        // The BtcToCkBtc pair submitted under every other direction: `data` is
        // immutable after creation, so a row whose tokens contradict its
        // direction could never settle and must be rejected up front.
        for direction in ChainFusionDirection::ALL {
            if direction == ChainFusionDirection::BtcToCkBtc {
                continue;
            }
            let (mut map, _mm) = setup();
            let mut req = create_req("ck-1");
            req.data = ActiveUserTransactionData::ChainFusion(ChainFusionData {
                direction,
                source_token: TokenId::BtcNativeMainnet,
                dest_token: icrc(CKBTC_LEDGER),
                amount: Nat::from(1_000u64),
            });
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        }
    }

    #[test]
    fn chain_fusion_sol_devnet_accepted() {
        // Only kinds are checked, so Devnet SOL passes as Bitcoin testnet does.
        for (direction, source_token, dest_token) in [
            (
                ChainFusionDirection::SolToCkSol,
                TokenId::SolNativeDevnet,
                icrc(CKSOL_LEDGER),
            ),
            (
                ChainFusionDirection::CkSolToSol,
                icrc(CKSOL_LEDGER),
                TokenId::SolNativeDevnet,
            ),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("ck-1");
            req.data = ActiveUserTransactionData::ChainFusion(ChainFusionData {
                direction,
                source_token,
                dest_token,
                amount: Nat::from(1_000u64),
            });
            create(&mut map, principal(), req, 1).expect("create");
        }
    }

    #[test]
    fn chain_fusion_spl_token_rejected_as_sol() {
        // An SPL token is not SOL, so it never stands in for the SOL side.
        for (direction, source_token, dest_token) in [
            (
                ChainFusionDirection::SolToCkSol,
                spl(USDC_SOLANA),
                icrc(CKSOL_LEDGER),
            ),
            (
                ChainFusionDirection::CkSolToSol,
                icrc(CKSOL_LEDGER),
                spl(USDC_SOLANA),
            ),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("ck-1");
            req.data = ActiveUserTransactionData::ChainFusion(ChainFusionData {
                direction,
                source_token,
                dest_token,
                amount: Nat::from(1_000u64),
            });
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        }
    }

    fn sol_mint_req(id: &str) -> CreateActiveUserTransactionRequest {
        let mut req = create_req(id);
        req.data = chain_fusion_data(1_000, ChainFusionDirection::SolToCkSol);
        req
    }

    // The invariant the SOL → ckSOL guard exists for, enforced here because the frontend's own
    // check cannot be atomic with this create.
    #[test]
    fn chain_fusion_second_sol_mint_rejected_while_the_first_is_open() {
        for status in [
            ActiveUserTransactionStatus::Pending,
            ActiveUserTransactionStatus::Executing,
        ] {
            let (mut map, _mm) = setup();
            create(&mut map, principal(), sol_mint_req("ck-1"), 1).expect("first mint");
            set_status(&mut map, "ck-1", status);

            let err = create(&mut map, principal(), sol_mint_req("ck-2"), 3).unwrap_err();

            assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
        }
    }

    #[test]
    fn chain_fusion_second_sol_mint_allowed_once_the_first_is_terminal() {
        for status in [
            ActiveUserTransactionStatus::Succeeded,
            ActiveUserTransactionStatus::Failed,
        ] {
            let (mut map, _mm) = setup();
            create(&mut map, principal(), sol_mint_req("ck-1"), 1).expect("first mint");
            set_status(&mut map, "ck-1", status);

            create(&mut map, principal(), sol_mint_req("ck-2"), 3).expect("second mint");
        }
    }

    #[test]
    fn chain_fusion_second_sol_mint_allowed_once_the_first_is_deleted() {
        // The frontend deletes the row of a transfer the node refused.
        let (mut map, _mm) = setup();
        create(&mut map, principal(), sol_mint_req("ck-1"), 1).expect("first mint");
        delete(&mut map, principal(), "ck-1".to_string()).expect("delete");

        create(&mut map, principal(), sol_mint_req("ck-2"), 2).expect("second mint");
    }

    #[test]
    fn chain_fusion_open_sol_mint_does_not_block_another_user() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), sol_mint_req("ck-1"), 1).expect("first mint");

        create(&mut map, other_principal(), sol_mint_req("ck-1"), 2).expect("other user");
    }

    #[test]
    fn chain_fusion_open_sol_mint_does_not_block_other_conversions() {
        // Only the deposit side carries the minter's one-deposit limit.
        let (mut map, _mm) = setup();
        create(&mut map, principal(), sol_mint_req("ck-1"), 1).expect("first mint");

        for (i, direction) in ChainFusionDirection::ALL
            .into_iter()
            .filter(|direction| *direction != ChainFusionDirection::SolToCkSol)
            .enumerate()
        {
            let mut req = create_req(&format!("other-{i}"));
            req.data = chain_fusion_data(1_000, direction);
            create(&mut map, principal(), req, 2).expect("other conversion");
        }
    }

    const ICP_LEDGER: &str = "ryjl3-tyaaa-aaaaa-aaaba-cai";
    const CYCLES_LEDGER: &str = "um5iw-rqaaa-aaaaq-qaaba-cai";

    fn cycles_mint_data(
        amount: u64,
        source_token: TokenId,
        dest_token: TokenId,
    ) -> ActiveUserTransactionData {
        ActiveUserTransactionData::CyclesMint(CyclesMintData {
            source_token,
            dest_token,
            amount: Nat::from(amount),
            transfer_created_at_ns: 1_790_000_000_000_000_000,
        })
    }

    #[test]
    fn cycles_mint_create_roundtrip() {
        // The wallet sends ICP as `Icrc` of its ledger, while `IcpNative` exists
        // for the exchange-rate path, so both spellings of the source must
        // survive create and the stable-memory read path.
        for source_token in [icrc(ICP_LEDGER), TokenId::IcpNative] {
            let (mut map, _mm) = setup();
            let mut req = create_req("mint-1");
            req.data = cycles_mint_data(100_000_000, source_token.clone(), icrc(CYCLES_LEDGER));
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);

            let listed = list(&map, principal());
            assert_eq!(listed.len(), 1);
            assert_eq!(
                listed[0].data,
                cycles_mint_data(100_000_000, source_token, icrc(CYCLES_LEDGER))
            );
        }
    }

    #[test]
    fn cycles_mint_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("mint-1");
        req.data = cycles_mint_data(0, icrc(ICP_LEDGER), icrc(CYCLES_LEDGER));
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    /// The width bound the other variants share, checked on this arm too.
    #[test]
    fn cycles_mint_oversized_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("mint-1");
        req.data = ActiveUserTransactionData::CyclesMint(CyclesMintData {
            source_token: icrc(ICP_LEDGER),
            dest_token: icrc(CYCLES_LEDGER),
            amount: Nat::parse(OVER_WIDTH_AMOUNT).unwrap(),
            transfer_created_at_ns: 1_790_000_000_000_000_000,
        });
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        assert_eq!(list(&map, principal()).len(), 0);
    }

    #[test]
    fn cycles_mint_wrong_token_kinds_rejected() {
        // A mint spends ICP and deposits into the cycles ledger, so any other
        // kind on either side could never settle — and `data` is immutable after
        // creation. `IcpNative` is a valid source but never a destination: the
        // CMC deposits into the cycles ledger.
        let non_ic = [
            TokenId::EvmNative(1),
            TokenId::Erc20(ErcTokenId(USDC_ETHEREUM.to_string()), 1),
            TokenId::BtcNativeMainnet,
            TokenId::SolNativeMainnet,
        ];
        let mut pairs: Vec<(TokenId, TokenId)> = non_ic
            .iter()
            .flat_map(|token| {
                [
                    (token.clone(), icrc(CYCLES_LEDGER)),
                    (icrc(ICP_LEDGER), token.clone()),
                ]
            })
            .collect();
        pairs.push((icrc(ICP_LEDGER), TokenId::IcpNative));

        for (source_token, dest_token) in pairs {
            let (mut map, _mm) = setup();
            let mut req = create_req("mint-1");
            req.data = cycles_mint_data(100_000_000, source_token, dest_token);
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(err, cycles_mint_pair_error());
        }
    }

    #[test]
    fn cycles_mint_other_ledgers_rejected() {
        // Right kinds, wrong ledgers: only ICP into the cycles ledger is a mint.
        let pairs = [
            (icrc(CKBTC_LEDGER), icrc(CYCLES_LEDGER)),
            (icrc(ICP_LEDGER), icrc(CKUSDC_LEDGER)),
            (icrc(CKBTC_LEDGER), icrc(CKUSDC_LEDGER)),
            (TokenId::IcpNative, icrc(ICP_LEDGER)),
        ];

        for (source_token, dest_token) in pairs {
            let (mut map, _mm) = setup();
            let mut req = create_req("mint-1");
            req.data = cycles_mint_data(100_000_000, source_token, dest_token);
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(err, cycles_mint_pair_error());
        }
    }

    fn cycles_mint_pair_error() -> ActiveUserTransactionError {
        ActiveUserTransactionError::InvalidData(
            "cycles-mint tokens must be ICP as the source and the cycles ledger as the destination"
                .to_string(),
        )
    }

    const TOP_UP_CANISTER: &str = "ywcsb-maaaa-aaaai-q6k7a-cai";

    fn top_up_canister() -> Principal {
        Principal::from_text(TOP_UP_CANISTER).unwrap()
    }

    fn cycles_top_up_data(
        amount: u64,
        source_token: TokenId,
        canister_id: Principal,
    ) -> ActiveUserTransactionData {
        ActiveUserTransactionData::CyclesTopUp(CyclesTopUpData {
            source_token,
            canister_id,
            amount: Nat::from(amount),
            transfer_created_at_ns: 1_790_000_000_000_000_000,
        })
    }

    #[test]
    fn cycles_top_up_create_roundtrip() {
        // As for a mint, the source is ICP in either spelling, and both must
        // survive create and the stable-memory read path.
        for source_token in [icrc(ICP_LEDGER), TokenId::IcpNative] {
            let (mut map, _mm) = setup();
            let mut req = create_req("top-up-1");
            req.data = cycles_top_up_data(100_000_000, source_token.clone(), top_up_canister());
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);

            let listed = list(&map, principal());
            assert_eq!(listed.len(), 1);
            assert_eq!(
                listed[0].data,
                cycles_top_up_data(100_000_000, source_token, top_up_canister())
            );
        }
    }

    #[test]
    fn cycles_top_up_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("top-up-1");
        req.data = cycles_top_up_data(0, icrc(ICP_LEDGER), top_up_canister());
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    /// The width bound the other variants share, checked on this arm too.
    #[test]
    fn cycles_top_up_oversized_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("top-up-1");
        req.data = ActiveUserTransactionData::CyclesTopUp(CyclesTopUpData {
            source_token: icrc(ICP_LEDGER),
            canister_id: top_up_canister(),
            amount: Nat::parse(OVER_WIDTH_AMOUNT).unwrap(),
            transfer_created_at_ns: 1_790_000_000_000_000_000,
        });
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        assert_eq!(list(&map, principal()).len(), 0);
    }

    #[test]
    fn cycles_top_up_source_other_than_icp_rejected() {
        // The CMC converts only ICP, so any other source, the cycles ledger's own
        // token included, describes a top-up that cannot exist.
        for source_token in [
            TokenId::EvmNative(1),
            TokenId::Erc20(ErcTokenId(USDC_ETHEREUM.to_string()), 1),
            TokenId::BtcNativeMainnet,
            TokenId::SolNativeMainnet,
            icrc(CKBTC_LEDGER),
            icrc(CYCLES_LEDGER),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("top-up-1");
            req.data = cycles_top_up_data(100_000_000, source_token, top_up_canister());
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "cycles-top-up source must be ICP".to_string()
                )
            );
        }
    }

    #[test]
    fn cycles_top_up_non_canister_rejected() {
        // Only a canister can take cycles: a user's principal, the anonymous
        // principal and the management canister's empty id are refused.
        for canister_id in [
            principal(),
            Principal::anonymous(),
            Principal::management_canister(),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("top-up-1");
            req.data = cycles_top_up_data(100_000_000, icrc(ICP_LEDGER), canister_id);
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "canister_id must be a canister id".to_string()
                )
            );
        }
    }

    fn oisy_trade_data(
        amount: u64,
        side: OisyTradeSide,
        source_token: TokenId,
        dest_token: TokenId,
    ) -> ActiveUserTransactionData {
        ActiveUserTransactionData::OisyTrade(OisyTradeData {
            side,
            source_token,
            dest_token,
            amount: Nat::from(amount),
        })
    }

    #[test]
    fn oisy_trade_create_roundtrip() {
        // The ICP ledger reaches the wallet as `IcpNative` rather than `Icrc`,
        // so both spellings of an IC leg must survive create — and the
        // stable-memory read path — in either position. `side` fixes the
        // base/quote orientation the token pair alone cannot express, and the
        // recovery paths route on it, so both sides must survive too.
        for (side, source_token, dest_token) in [
            (OisyTradeSide::Sell, icrc(CKBTC_LEDGER), icrc(CKUSDC_LEDGER)),
            (OisyTradeSide::Buy, icrc(CKUSDC_LEDGER), icrc(CKBTC_LEDGER)),
            (OisyTradeSide::Sell, TokenId::IcpNative, icrc(CKUSDC_LEDGER)),
            (OisyTradeSide::Buy, icrc(CKUSDC_LEDGER), TokenId::IcpNative),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("trade-1");
            req.data = oisy_trade_data(
                1_000_000,
                side.clone(),
                source_token.clone(),
                dest_token.clone(),
            );
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);

            let listed = list(&map, principal());
            assert_eq!(listed.len(), 1);
            assert_eq!(
                listed[0].data,
                oisy_trade_data(1_000_000, side, source_token, dest_token)
            );
        }
    }

    #[test]
    fn oisy_trade_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("trade-1");
        req.data = oisy_trade_data(
            0,
            OisyTradeSide::Sell,
            icrc(CKBTC_LEDGER),
            icrc(CKUSDC_LEDGER),
        );
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    #[test]
    fn oisy_trade_non_ic_token_rejected() {
        // OISY Trade pairs are ledger principals, so a non-IC leg in either
        // position is unsatisfiable by construction — and `data` is immutable
        // after creation, so the row could never settle.
        let non_ic = [
            TokenId::EvmNative(1),
            TokenId::Erc20(ErcTokenId(USDC_ETHEREUM.to_string()), 1),
            TokenId::BtcNativeMainnet,
            TokenId::SolNativeMainnet,
        ];

        for token in non_ic {
            for (source_token, dest_token) in [
                (token.clone(), icrc(CKUSDC_LEDGER)),
                (icrc(CKUSDC_LEDGER), token.clone()),
            ] {
                let (mut map, _mm) = setup();
                let mut req = create_req("trade-1");
                req.data =
                    oisy_trade_data(1_000_000, OisyTradeSide::Sell, source_token, dest_token);
                let err = create(&mut map, principal(), req, 1).unwrap_err();
                assert_eq!(
                    err,
                    ActiveUserTransactionError::InvalidData(
                        "oisy-trade tokens must both be Internet Computer ledgers".to_string()
                    )
                );
            }
        }
    }

    const USDC_ETHEREUM_CHECKSUMMED: &str = "0xA0b86991c6218b36c1D19D4a2e9Eb0cE3606eB48";
    const USDC_SOLANA: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

    fn erc20(address: &str, chain_id: u64) -> TokenId {
        TokenId::Erc20(ErcTokenId(address.to_string()), chain_id)
    }

    fn spl(mint: &str) -> TokenId {
        TokenId::SplMainnet(SplTokenId(mint.to_string()))
    }

    fn lifi_data(
        amount: u64,
        source_token: TokenId,
        dest_token: TokenId,
    ) -> ActiveUserTransactionData {
        ActiveUserTransactionData::Lifi(LifiData {
            source_token,
            dest_token,
            amount: Nat::from(amount),
        })
    }

    const LIFI_EVM_TX_HASH: &str =
        "0x1111111111111111111111111111111111111111111111111111111111111111";
    // Base58 of the 64 bytes 1..=64 and of the 32 bytes 101..=132.
    const LIFI_SOLANA_SIGNATURE: &str =
        "2Ana1pUpv2ZbMVkwF5FXapYeBEjdxDatLn7nvJkhgTSXbs59SyZSx866bXirPgj8QQVB57uxHJBG1YFvkRbFj4T";
    const LIFI_SOLANA_BLOCKHASH: &str = "7ppk9w8NHnH6ehajvJyU31VcMafwZ3ybRtJWumSyD2wd";
    // The genesis block's coinbase txid.
    const LIFI_BTC_TXID: &str = "4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b";

    fn lifi_ref(key: &str, value: &str) -> ActiveUserTransactionRef {
        ActiveUserTransactionRef {
            key: key.to_string(),
            value: value.to_string(),
        }
    }

    /// The poll keys the frontend writes when it opens a row for a swap from
    /// `source_token`.
    fn lifi_refs(source_token: &TokenId) -> Vec<ActiveUserTransactionRef> {
        if matches!(
            source_token,
            TokenId::SolNativeMainnet | TokenId::SplMainnet(_)
        ) {
            vec![
                lifi_ref(LIFI_REF_BLOCKHASH, LIFI_SOLANA_BLOCKHASH),
                lifi_ref(LIFI_REF_TX_HASH, LIFI_SOLANA_SIGNATURE),
            ]
        } else if *source_token == TokenId::BtcNativeMainnet {
            vec![lifi_ref(LIFI_REF_TX_HASH, LIFI_BTC_TXID)]
        } else {
            vec![
                lifi_ref(LIFI_REF_NONCE, "7"),
                lifi_ref(LIFI_REF_TX_HASH, LIFI_EVM_TX_HASH),
            ]
        }
    }

    fn lifi_req(source_token: TokenId, dest_token: TokenId) -> CreateActiveUserTransactionRequest {
        CreateActiveUserTransactionRequest {
            external_refs: lifi_refs(&source_token),
            data: lifi_data(1_000_000, source_token, dest_token),
            ..create_req("lifi-1")
        }
    }

    fn assert_lifi_pair_rejected(source_token: TokenId, dest_token: TokenId, expected: &str) {
        let (mut map, _mm) = setup();
        let err = create(&mut map, principal(), lifi_req(source_token, dest_token), 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData(expected.to_string())
        );
    }

    const LIFI_PAIR_ERROR: &str = "token pair is outside the LI.FI v1 matrix";

    #[test]
    fn lifi_create_roundtrip() {
        // One pair per route the variant covers, spread so that every pinned EVM
        // chain appears at least once.
        for (source_token, dest_token) in [
            // EVM → EVM, same chain.
            (erc20(USDC_ETHEREUM, 1), TokenId::EvmNative(1)),
            // EVM → EVM, cross-chain; a vault share is an ERC-20 to LI.FI.
            (
                TokenId::EvmNative(42161),
                TokenId::Erc4626(
                    ErcTokenId("0x0000000000000000000000000000000000000abc".to_string()),
                    8453,
                ),
            ),
            (TokenId::EvmNative(56), TokenId::EvmNative(137)),
            // EVM → Solana.
            (TokenId::EvmNative(4663), spl(USDC_SOLANA)),
            // Solana → Solana.
            (TokenId::SolNativeMainnet, spl(USDC_SOLANA)),
            // BTC → EVM and BTC → Solana, with a txid and no nonce.
            (TokenId::BtcNativeMainnet, TokenId::EvmNative(1)),
            (TokenId::BtcNativeMainnet, erc20(USDC_ETHEREUM, 8453)),
            (TokenId::BtcNativeMainnet, spl(USDC_SOLANA)),
        ] {
            let (mut map, _mm) = setup();
            let req = lifi_req(source_token.clone(), dest_token.clone());
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);
            assert_eq!(tx.external_refs, lifi_refs(&source_token));
            assert_eq!(tx.data, lifi_data(1_000_000, source_token, dest_token));
        }
    }

    #[test]
    fn lifi_zero_amount_rejected() {
        // Every poll key is present, so the amount is the only thing wrong and
        // the message names the check that refused it: without the poll keys,
        // the create would fail on them even if the amount check were gone.
        let (mut map, _mm) = setup();
        let req = CreateActiveUserTransactionRequest {
            data: lifi_data(0, erc20(USDC_ETHEREUM, 1), TokenId::EvmNative(1)),
            ..lifi_req(erc20(USDC_ETHEREUM, 1), TokenId::EvmNative(1))
        };
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("amount must be greater than zero".to_string())
        );
    }

    #[test]
    fn lifi_evm_chain_without_pinned_diamond_rejected() {
        // Optimism is a chain LI.FI serves but the frontend pins no Diamond for;
        // Sepolia is a testnet. Either leg on such a chain is refused.
        for chain_id in [10, 11_155_111] {
            assert_lifi_pair_rejected(
                TokenId::EvmNative(chain_id),
                TokenId::EvmNative(1),
                LIFI_PAIR_ERROR,
            );
            assert_lifi_pair_rejected(
                TokenId::EvmNative(1),
                erc20(USDC_ETHEREUM, chain_id),
                LIFI_PAIR_ERROR,
            );
        }
    }

    #[test]
    fn lifi_devnet_solana_rejected() {
        for devnet in [
            TokenId::SolNativeDevnet,
            TokenId::SplDevnet(SplTokenId(USDC_SOLANA.to_string())),
        ] {
            assert_lifi_pair_rejected(devnet.clone(), TokenId::SolNativeMainnet, LIFI_PAIR_ERROR);
            assert_lifi_pair_rejected(TokenId::SolNativeMainnet, devnet, LIFI_PAIR_ERROR);
        }
    }

    #[test]
    fn lifi_solana_to_evm_rejected() {
        // Its EVM recipient cannot be verified before signing yet, so the
        // frontend never executes it and no row may claim it.
        assert_lifi_pair_rejected(
            TokenId::SolNativeMainnet,
            TokenId::EvmNative(1),
            LIFI_PAIR_ERROR,
        );
        assert_lifi_pair_rejected(spl(USDC_SOLANA), erc20(USDC_ETHEREUM, 1), LIFI_PAIR_ERROR);
    }

    #[test]
    fn lifi_unsupported_token_kinds_rejected() {
        let address = || ErcTokenId(USDC_ETHEREUM.to_string());
        for token in [
            TokenId::Erc721(address(), 1),
            TokenId::Erc1155(address(), 1),
            TokenId::IcpNative,
            icrc(CKUSDC_LEDGER),
            TokenId::BtcNativeTestnet,
            TokenId::XrpNativeMainnet,
        ] {
            assert_lifi_pair_rejected(token.clone(), TokenId::EvmNative(1), LIFI_PAIR_ERROR);
            assert_lifi_pair_rejected(TokenId::EvmNative(1), token, LIFI_PAIR_ERROR);
        }
    }

    #[test]
    fn lifi_btc_destination_rejected() {
        // BTC is a LI.FI source only: no swap into it is executed.
        for source_token in [
            TokenId::EvmNative(1),
            erc20(USDC_ETHEREUM, 1),
            TokenId::SolNativeMainnet,
            spl(USDC_SOLANA),
            TokenId::BtcNativeMainnet,
        ] {
            assert_lifi_pair_rejected(source_token, TokenId::BtcNativeMainnet, LIFI_PAIR_ERROR);
        }
    }

    #[test]
    fn lifi_btc_source_toward_unsupported_destinations_rejected() {
        for dest_token in [
            // A chain without a pinned Diamond, a Solana devnet, and ICP.
            TokenId::EvmNative(10),
            TokenId::SolNativeDevnet,
            TokenId::IcpNative,
        ] {
            assert_lifi_pair_rejected(TokenId::BtcNativeMainnet, dest_token, LIFI_PAIR_ERROR);
        }
    }

    #[test]
    fn lifi_same_token_rejected() {
        let same_token_error = "dest_token must differ from source_token";
        for (source_token, dest_token) in [
            (TokenId::EvmNative(1), TokenId::EvmNative(1)),
            (TokenId::SolNativeMainnet, TokenId::SolNativeMainnet),
            (spl(USDC_SOLANA), spl(USDC_SOLANA)),
            // One contract in two spellings is still one token.
            (erc20(USDC_ETHEREUM, 1), erc20(USDC_ETHEREUM_CHECKSUMMED, 1)),
        ] {
            assert_lifi_pair_rejected(source_token, dest_token, same_token_error);
        }

        // The same address on another chain is another token: a bridge.
        let (mut map, _mm) = setup();
        let req = lifi_req(erc20(USDC_ETHEREUM, 1), erc20(USDC_ETHEREUM, 8453));
        create(&mut map, principal(), req, 1).expect("create");
    }

    fn assert_lifi_refs_rejected(
        source_token: TokenId,
        dest_token: TokenId,
        external_refs: Vec<ActiveUserTransactionRef>,
        expected: &str,
    ) {
        let (mut map, _mm) = setup();
        let req = CreateActiveUserTransactionRequest {
            external_refs,
            ..lifi_req(source_token, dest_token)
        };
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData(expected.to_string())
        );
        assert!(
            list(&map, principal()).is_empty(),
            "a rejected create must not leave a row behind"
        );
    }

    #[test]
    fn lifi_evm_source_without_poll_keys_rejected() {
        let tx_hash = lifi_ref(LIFI_REF_TX_HASH, LIFI_EVM_TX_HASH);
        let nonce = lifi_ref(LIFI_REF_NONCE, "7");
        for (refs, expected) in [
            (vec![], "lifi_tx_hash is required"),
            (vec![nonce], "lifi_tx_hash is required"),
            (vec![tx_hash], "lifi_nonce is required for an EVM source"),
        ] {
            assert_lifi_refs_rejected(
                erc20(USDC_ETHEREUM, 1),
                TokenId::EvmNative(1),
                refs,
                expected,
            );
        }
    }

    #[test]
    fn lifi_solana_source_without_poll_keys_rejected() {
        let tx_hash = lifi_ref(LIFI_REF_TX_HASH, LIFI_SOLANA_SIGNATURE);
        let blockhash = lifi_ref(LIFI_REF_BLOCKHASH, LIFI_SOLANA_BLOCKHASH);
        for (refs, expected) in [
            (vec![], "lifi_tx_hash is required"),
            (vec![blockhash], "lifi_tx_hash is required"),
            (
                // An EVM source's key does not stand in for a Solana one.
                vec![tx_hash, lifi_ref(LIFI_REF_NONCE, "7")],
                "lifi_blockhash is required for a Solana source",
            ),
        ] {
            assert_lifi_refs_rejected(TokenId::SolNativeMainnet, spl(USDC_SOLANA), refs, expected);
        }
    }

    #[test]
    fn lifi_evm_source_malformed_poll_keys_rejected() {
        let hash_error = "lifi_tx_hash must be 0x followed by 64 hex characters";
        for tx_hash in [
            // No prefix, one digit short, a non-hex digit, and a Solana
            // signature on an EVM row.
            &LIFI_EVM_TX_HASH[2..],
            &LIFI_EVM_TX_HASH[..65],
            "0x111111111111111111111111111111111111111111111111111111111111111g",
            LIFI_SOLANA_SIGNATURE,
        ] {
            assert_lifi_refs_rejected(
                TokenId::EvmNative(1),
                erc20(USDC_ETHEREUM, 1),
                vec![
                    lifi_ref(LIFI_REF_NONCE, "7"),
                    lifi_ref(LIFI_REF_TX_HASH, tx_hash),
                ],
                hash_error,
            );
        }

        // Empty, signed, fractional, and one past `u64::MAX`.
        for nonce in ["", "+7", "7.0", "18446744073709551616"] {
            assert_lifi_refs_rejected(
                TokenId::EvmNative(1),
                erc20(USDC_ETHEREUM, 1),
                vec![
                    lifi_ref(LIFI_REF_NONCE, nonce),
                    lifi_ref(LIFI_REF_TX_HASH, LIFI_EVM_TX_HASH),
                ],
                "lifi_nonce must be a u64",
            );
        }
    }

    #[test]
    fn lifi_btc_source_poll_keys() {
        assert_lifi_refs_rejected(
            TokenId::BtcNativeMainnet,
            TokenId::EvmNative(1),
            vec![lifi_ref(LIFI_REF_NONCE, "7")],
            "lifi_tx_hash is required",
        );

        // An EVM hash, `0x` and all, one digit short, a non-hex digit, and a
        // Solana signature on a BTC row.
        for tx_hash in [
            LIFI_EVM_TX_HASH,
            &LIFI_BTC_TXID[..63],
            &LIFI_BTC_TXID.replacen('a', "g", 1),
            LIFI_SOLANA_SIGNATURE,
        ] {
            assert_lifi_refs_rejected(
                TokenId::BtcNativeMainnet,
                TokenId::EvmNative(1),
                vec![lifi_ref(LIFI_REF_TX_HASH, tx_hash)],
                "lifi_tx_hash must be 64 hex characters for a BTC source",
            );
        }

        // Upper-case hex is still hex.
        let (mut map, _mm) = setup();
        let req = CreateActiveUserTransactionRequest {
            external_refs: vec![lifi_ref(
                LIFI_REF_TX_HASH,
                &LIFI_BTC_TXID.to_ascii_uppercase(),
            )],
            ..lifi_req(TokenId::BtcNativeMainnet, TokenId::EvmNative(1))
        };
        create(&mut map, principal(), req, 1).expect("create");
    }

    #[test]
    fn lifi_solana_source_malformed_poll_keys_rejected() {
        // An EVM hash on a Solana row, base58 of the wrong length, and a
        // character outside the base58 alphabet.
        for tx_hash in [
            LIFI_EVM_TX_HASH,
            LIFI_SOLANA_BLOCKHASH,
            &LIFI_SOLANA_SIGNATURE.replacen('2', "0", 1),
        ] {
            assert_lifi_refs_rejected(
                TokenId::SolNativeMainnet,
                spl(USDC_SOLANA),
                vec![
                    lifi_ref(LIFI_REF_BLOCKHASH, LIFI_SOLANA_BLOCKHASH),
                    lifi_ref(LIFI_REF_TX_HASH, tx_hash),
                ],
                "lifi_tx_hash must be a Solana signature",
            );
        }

        for blockhash in [LIFI_SOLANA_SIGNATURE, "", "0OIl"] {
            assert_lifi_refs_rejected(
                TokenId::SolNativeMainnet,
                spl(USDC_SOLANA),
                vec![
                    lifi_ref(LIFI_REF_BLOCKHASH, blockhash),
                    lifi_ref(LIFI_REF_TX_HASH, LIFI_SOLANA_SIGNATURE),
                ],
                "lifi_blockhash must be a Solana blockhash",
            );
        }
    }

    #[test]
    fn lifi_update_cannot_strip_poll_keys() {
        // `external_refs` is replaced wholesale, so an update that drops a poll
        // key would leave the same row `create` refuses.
        for source_token in [
            TokenId::EvmNative(1),
            TokenId::SolNativeMainnet,
            TokenId::BtcNativeMainnet,
        ] {
            let (mut map, _mm) = setup();
            let req = lifi_req(source_token.clone(), spl(USDC_SOLANA));
            create(&mut map, principal(), req, 1).expect("create");

            let refs = lifi_refs(&source_token);
            let update_refs =
                |external_refs: Vec<ActiveUserTransactionRef>| UpdateActiveUserTransactionRequest {
                    id: "lifi-1".to_string(),
                    status: Some(ActiveUserTransactionStatus::Executing),
                    progress_step: None,
                    external_refs: Some(external_refs),
                    error: None,
                };

            for (key, expected) in [
                (LIFI_REF_TX_HASH, "lifi_tx_hash is required"),
                (LIFI_REF_NONCE, "lifi_nonce is required for an EVM source"),
                (
                    LIFI_REF_BLOCKHASH,
                    "lifi_blockhash is required for a Solana source",
                ),
            ] {
                if !refs.iter().any(|r| r.key == key) {
                    continue;
                }
                let stripped = refs.iter().filter(|r| r.key != key).cloned().collect();
                let err = update(&mut map, principal(), update_refs(stripped), 2).unwrap_err();
                assert_eq!(
                    err,
                    ActiveUserTransactionError::InvalidData(expected.to_string())
                );
            }

            // Learned refs merged onto the creation ones are accepted.
            let mut learned = refs.clone();
            learned.push(lifi_ref("lifi_dest_tx_hash", LIFI_EVM_TX_HASH));
            let tx = update(&mut map, principal(), update_refs(learned.clone()), 3)
                .expect("update with every poll key");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Executing);
            assert_eq!(tx.external_refs, learned);
        }
    }

    const XRP_SOURCE: &str = "rBNLHADLTBV5WqQ8rDyLaTrGXMxrjfzoMi";
    const XRP_DESTINATION: &str = "rDsbeomae4FXwgQTJp9Rs64Qg9vDiTCdBv";
    const XRP_OTHER_SOURCE: &str = "rETD6N4kWuW9tDE6ewyzZsXw2uqzDAPQwg";
    const XRP_OTHER_DESTINATION: &str = "rJkHLRqmFWoMGPsBdP8ZPMK8PR7GtbxTWi";

    fn xrp_data(
        amount: u64,
        fee: u64,
        destination_tag: Option<u32>,
        source_address: &str,
        destination_address: &str,
    ) -> ActiveUserTransactionData {
        ActiveUserTransactionData::Xrp(XrpData {
            token: TokenId::XrpNativeMainnet,
            source_address: source_address.to_string(),
            destination_address: destination_address.to_string(),
            destination_tag,
            amount: Nat::from(amount),
            fee: Nat::from(fee),
        })
    }

    const XRP_TX_HASH: &str = "8F2C4D1A9B3E5760A1C8D4F2B6E093751A4C8D2F6B0E93751A4C8D2F6B0E9375";
    const XRP_LAST_LEDGER_SEQUENCE: &str = "96312004";

    /// The refs every XRP row must carry. Tests not about the refs use this, so
    /// they still exercise the check they are named for.
    fn xrp_refs() -> Vec<ActiveUserTransactionRef> {
        vec![
            ActiveUserTransactionRef {
                key: XRP_REF_TX_HASH.to_string(),
                value: XRP_TX_HASH.to_string(),
            },
            ActiveUserTransactionRef {
                key: XRP_REF_LAST_LEDGER_SEQUENCE.to_string(),
                value: XRP_LAST_LEDGER_SEQUENCE.to_string(),
            },
        ]
    }

    fn xrp_refs_without(key: &str) -> Vec<ActiveUserTransactionRef> {
        xrp_refs().into_iter().filter(|r| r.key != key).collect()
    }

    fn xrp_refs_with(key: &str, value: &str) -> Vec<ActiveUserTransactionRef> {
        let mut refs = xrp_refs_without(key);
        refs.push(ActiveUserTransactionRef {
            key: key.to_string(),
            value: value.to_string(),
        });
        refs
    }

    #[test]
    fn xrp_create_roundtrip() {
        // `destination_tag` has to survive create — and the stable-memory read
        // path — in all three shapes: `0` is a real XRPL tag, `None` is its
        // absence, and `u32::MAX` is the value a narrower encoding would
        // truncate. Collapsing any of them changes the payment.
        for destination_tag in [None, Some(0), Some(u32::MAX)] {
            let (mut map, _mm) = setup();
            let mut req = create_req("xrp-1");
            req.data = xrp_data(25_000_000, 12, destination_tag, XRP_SOURCE, XRP_DESTINATION);
            req.external_refs = xrp_refs();
            let tx = create(&mut map, principal(), req, 1).expect("create");
            assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);

            let listed = list(&map, principal());
            assert_eq!(listed.len(), 1);
            assert_eq!(
                listed[0].data,
                xrp_data(25_000_000, 12, destination_tag, XRP_SOURCE, XRP_DESTINATION)
            );
        }
    }

    #[test]
    fn xrp_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("xrp-1");
        req.data = xrp_data(0, 12, None, XRP_SOURCE, XRP_DESTINATION);
        req.external_refs = xrp_refs();
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    #[test]
    fn xrp_zero_fee_rejected() {
        // Every XRPL transaction destroys a non-zero transaction cost, so a row
        // claiming a zero fee describes a payment that could not have been
        // signed.
        //
        // The exact message is asserted, not just the variant: the fee is the
        // second `Nat` this payload validates, and a shared validator that named
        // the wrong field would send the reader to the amount instead.
        let (mut map, _mm) = setup();
        let mut req = create_req("xrp-1");
        req.data = xrp_data(25_000_000, 0, None, XRP_SOURCE, XRP_DESTINATION);
        req.external_refs = xrp_refs();
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("fee must be greater than zero".to_string())
        );
    }

    #[test]
    fn xrp_oversized_fee_rejected() {
        // The other end of the same bound, and the other message that has to name
        // the fee rather than the amount.
        let (mut map, _mm) = setup();
        let mut req = create_req("xrp-1");
        req.data = ActiveUserTransactionData::Xrp(XrpData {
            token: TokenId::XrpNativeMainnet,
            source_address: XRP_SOURCE.to_string(),
            destination_address: XRP_DESTINATION.to_string(),
            destination_tag: None,
            amount: Nat::from(25_000_000u64),
            fee: Nat::parse(MAX_WIDTH_AMOUNT).unwrap() + Nat::from(1u32),
        });
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("fee is too large".to_string())
        );
    }

    #[test]
    fn xrp_zero_amount_names_the_amount() {
        // The counterpart to the two above: making the validator field-aware must
        // not make an amount problem report as a fee one.
        let (mut map, _mm) = setup();
        let mut req = create_req("xrp-1");
        req.data = xrp_data(0, 12, None, XRP_SOURCE, XRP_DESTINATION);
        req.external_refs = xrp_refs();
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("amount must be greater than zero".to_string())
        );
    }

    #[test]
    fn xrp_non_xrp_token_rejected() {
        // The resolver polls the XRP Ledger for this row, so a token from any
        // other chain leaves it with nothing to ask — and `data` is immutable
        // after creation, so the row could never resolve.
        for token in [
            TokenId::EvmNative(1),
            TokenId::IcpNative,
            TokenId::BtcNativeMainnet,
            TokenId::SolNativeMainnet,
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("xrp-1");
            req.data = ActiveUserTransactionData::Xrp(XrpData {
                token,
                source_address: XRP_SOURCE.to_string(),
                destination_address: XRP_DESTINATION.to_string(),
                destination_tag: None,
                amount: Nat::from(25_000_000u64),
                fee: Nat::from(12u64),
            });
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "token must be a native XRP token".to_string()
                )
            );
        }
    }

    #[test]
    fn xrp_malformed_address_rejected() {
        // Both fields are checked, and the error names which one — the guard
        // reads `source_address`, so a row that stored a wrong one would gate
        // the wrong account.
        for (source, destination, expected) in [
            ("", XRP_DESTINATION, "source_address invalid length"),
            (XRP_SOURCE, "", "destination_address invalid length"),
            // Clears the prefix and charset checks but is far too short for
            // base58check to have produced it — the lower bound is the only
            // thing that refuses it.
            ("r", XRP_DESTINATION, "source_address invalid length"),
            // One character below the bound, still valid base58 with the right
            // prefix, so the length is the only thing that can refuse it.
            (
                "rBNLHADLTBV5WqQ8rDyLaTrG",
                XRP_DESTINATION,
                "source_address invalid length",
            ),
            (XRP_SOURCE, "r", "destination_address invalid length"),
            (
                "rBNLHADLTBV5WqQ8rDyLaTrGXMxrjfzoMiXXXXX",
                XRP_DESTINATION,
                "source_address invalid length",
            ),
            (
                "xBNLHADLTBV5WqQ8rDyLaTrGXMxrjfzoMi",
                XRP_DESTINATION,
                "source_address must start with r",
            ),
            // `0`, `O`, `I` and `l` are the four characters base58 omits, so an
            // address carrying one cannot have come from a base58 encoder.
            (
                "rBNLHADLTBV5WqQ8rDyLaTrGXMxrjfzoM0",
                XRP_DESTINATION,
                "source_address must be base58",
            ),
            (
                XRP_SOURCE,
                "rDsbeomae4FXwgQTJp9Rs64Qg9vDiTCdBl",
                "destination_address must be base58",
            ),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("xrp-1");
            req.data = xrp_data(25_000_000, 12, None, source, destination);
            req.external_refs = xrp_refs();
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(expected.to_string())
            );
        }
    }

    // The invariant the whole XRP guard exists for, enforced here because the
    // frontend's own check cannot be atomic with this create.
    #[test]
    fn xrp_second_open_send_from_the_same_address_rejected() {
        let (mut map, _mm) = setup();

        let mut first = create_req("xrp-1");
        first.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        first.external_refs = xrp_refs();
        create(&mut map, principal(), first, 1).expect("first send");

        // A different id and a different destination: neither is what refuses it.
        let mut second = create_req("xrp-2");
        second.data = xrp_data(1, 12, Some(7), XRP_SOURCE, XRP_OTHER_DESTINATION);
        second.external_refs = xrp_refs();
        let err = create(&mut map, principal(), second, 2).unwrap_err();

        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
    }

    #[test]
    fn xrp_second_send_rejected_while_the_first_is_executing() {
        // `Executing` is non-terminal too, and a row that has advanced past
        // `Pending` is exactly one whose sequence is still in play.
        let (mut map, _mm) = setup();

        let mut first = create_req("xrp-1");
        first.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        first.external_refs = xrp_refs();
        create(&mut map, principal(), first, 1).expect("first send");
        update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "xrp-1".to_string(),
                status: Some(ActiveUserTransactionStatus::Executing),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            2,
        )
        .expect("advance");

        let mut second = create_req("xrp-2");
        second.data = xrp_data(1, 12, None, XRP_SOURCE, XRP_DESTINATION);
        second.external_refs = xrp_refs();
        let err = create(&mut map, principal(), second, 3).unwrap_err();

        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
    }

    #[test]
    fn xrp_second_send_allowed_once_the_first_is_terminal() {
        // Bounded by design: the record self-clears within the signed validity
        // window, and the address is free again the moment it does.
        for status in [
            ActiveUserTransactionStatus::Succeeded,
            ActiveUserTransactionStatus::Failed,
        ] {
            let (mut map, _mm) = setup();

            let mut first = create_req("xrp-1");
            first.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
            first.external_refs = xrp_refs();
            create(&mut map, principal(), first, 1).expect("first send");
            update(
                &mut map,
                principal(),
                UpdateActiveUserTransactionRequest {
                    id: "xrp-1".to_string(),
                    status: Some(status),
                    progress_step: None,
                    external_refs: None,
                    error: None,
                },
                2,
            )
            .expect("resolve");

            let mut second = create_req("xrp-2");
            second.data = xrp_data(1, 12, None, XRP_SOURCE, XRP_DESTINATION);
            second.external_refs = xrp_refs();

            create(&mut map, principal(), second, 3).expect("second send");
        }
    }

    #[test]
    fn xrp_open_send_does_not_block_another_address() {
        // Per address, not per user: a record for a different address says
        // nothing about this one's sequence.
        let (mut map, _mm) = setup();

        let mut first = create_req("xrp-1");
        first.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        first.external_refs = xrp_refs();
        create(&mut map, principal(), first, 1).expect("first send");

        let mut second = create_req("xrp-2");
        second.data = xrp_data(1, 12, None, XRP_OTHER_SOURCE, XRP_DESTINATION);
        second.external_refs = xrp_refs();

        create(&mut map, principal(), second, 2).expect("other address");
    }

    #[test]
    fn xrp_open_send_does_not_block_another_user() {
        // The scan is principal-scoped, so one user's open payment cannot refuse
        // another's — even from the same address, which two users cannot share
        // anyway.
        let (mut map, _mm) = setup();

        let mut first = create_req("xrp-1");
        first.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        first.external_refs = xrp_refs();
        create(&mut map, principal(), first, 1).expect("first send");

        let mut second = create_req("xrp-1");
        second.data = xrp_data(1, 12, None, XRP_SOURCE, XRP_DESTINATION);
        second.external_refs = xrp_refs();

        create(&mut map, other_principal(), second, 2).expect("other user");
    }

    #[test]
    fn xrp_open_send_does_not_block_another_flow() {
        // Only XRP carries this constraint; the six swap flows are unaffected.
        let (mut map, _mm) = setup();

        let mut first = create_req("xrp-1");
        first.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        first.external_refs = xrp_refs();
        create(&mut map, principal(), first, 1).expect("first send");

        create(&mut map, principal(), create_req("swap-1"), 2).expect("another flow");
    }

    #[test]
    fn xrp_self_payment_rejected() {
        // XRPL answers `temREDUNDANT` and never applies it, so this row could
        // never resolve.
        let (mut map, _mm) = setup();
        let mut req = create_req("xrp-1");
        req.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_SOURCE);
        req.external_refs = xrp_refs();
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData(
                "destination_address must differ from source_address".to_string()
            )
        );
    }

    /// Helper for the ref tests: an otherwise-valid XRP create carrying `refs`.
    fn xrp_create_with_refs(
        map: &mut ActiveUserTransactionsMap,
        refs: Vec<ActiveUserTransactionRef>,
    ) -> Result<ActiveUserTransaction, ActiveUserTransactionError> {
        let mut req = create_req("xrp-1");
        req.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        req.external_refs = refs;
        create(map, principal(), req, 1)
    }

    #[test]
    fn xrp_create_without_poll_keys_rejected() {
        // Both are derived from the signed blob before this call, so a row
        // without them describes a payment nothing can poll — and an unpollable
        // row is worse than a rejected create, because it is `Pending`, it
        // refuses every later send from its address, and nothing clears it.
        for (missing, expected) in [
            (XRP_REF_TX_HASH, "tx_hash is required"),
            (
                XRP_REF_LAST_LEDGER_SEQUENCE,
                "last_ledger_sequence is required",
            ),
        ] {
            let (mut map, _mm) = setup();
            let err = xrp_create_with_refs(&mut map, xrp_refs_without(missing)).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(expected.to_string())
            );
            assert!(
                list(&map, principal()).is_empty(),
                "a rejected create must not leave a row behind"
            );
        }
    }

    #[test]
    fn xrp_create_with_malformed_tx_hash_rejected() {
        // Length and alphabet, because a hash that is not one cannot be looked
        // up: the poll would 404 forever rather than resolve.
        let too_short = &XRP_TX_HASH[..63];
        let too_long = format!("{XRP_TX_HASH}0");
        let non_hex = format!("{}Z", &XRP_TX_HASH[..63]);
        assert_eq!(too_short.len(), XRP_TX_HASH_LEN - 1);
        assert_eq!(too_long.len(), XRP_TX_HASH_LEN + 1);
        assert_eq!(non_hex.len(), XRP_TX_HASH_LEN);

        for value in ["", too_short, too_long.as_str(), non_hex.as_str()] {
            let (mut map, _mm) = setup();
            let err =
                xrp_create_with_refs(&mut map, xrp_refs_with(XRP_REF_TX_HASH, value)).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "tx_hash must be 64 hex characters".to_string()
                ),
                "accepted {value:?}"
            );
        }
    }

    #[test]
    fn xrp_create_with_unusable_last_ledger_sequence_rejected() {
        // Mirrors what the resolver refuses to parse. `Number(" 12")`,
        // `Number("0x1f")` and `Number("1e5")` all produce a number, and each
        // would decide expiry against a ledger range the payment was never
        // signed against — so digits only, then a `UInt32` that is not zero.
        let over_u32 = (u64::from(u32::MAX) + 1).to_string();

        for value in [
            "",
            " 12",
            "12 ",
            "0x1f",
            "1e5",
            "+7",
            "-7",
            "7.0",
            "0",
            over_u32.as_str(),
        ] {
            let (mut map, _mm) = setup();
            let err =
                xrp_create_with_refs(&mut map, xrp_refs_with(XRP_REF_LAST_LEDGER_SEQUENCE, value))
                    .unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "last_ledger_sequence must be a positive UInt32".to_string()
                ),
                "accepted {value:?}"
            );
        }
    }

    #[test]
    fn xrp_create_accepts_display_refs_alongside_the_poll_keys() {
        // The requirement is "these two are present", not "only these two" —
        // the row also snapshots what it needs to render itself later.
        let (mut map, _mm) = setup();
        let mut refs = xrp_refs();
        for (key, value) in [
            ("amount", "25"),
            ("token_symbol", "XRP"),
            ("network_symbol", "XRP"),
        ] {
            refs.push(ActiveUserTransactionRef {
                key: key.to_string(),
                value: value.to_string(),
            });
        }

        let tx = xrp_create_with_refs(&mut map, refs.clone()).expect("create");
        assert_eq!(tx.external_refs, refs);
    }

    #[test]
    fn xrp_update_cannot_strip_the_poll_keys() {
        // `external_refs` is replaced wholesale, so without this check an update
        // reaches the same unresolvable state `create` rejects — on a row that
        // is already refusing sends from its address.
        let (mut map, _mm) = setup();
        xrp_create_with_refs(&mut map, xrp_refs()).expect("create");

        let err = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "xrp-1".to_string(),
                status: None,
                progress_step: None,
                external_refs: Some(xrp_refs_without(XRP_REF_TX_HASH)),
                error: None,
            },
            2,
        )
        .unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("tx_hash is required".to_string())
        );

        // The stored row is untouched, and the update the resolver actually
        // sends — status only — still goes through.
        let tx = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "xrp-1".to_string(),
                status: Some(ActiveUserTransactionStatus::Succeeded),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            3,
        )
        .expect("status-only update");
        assert_eq!(tx.status, ActiveUserTransactionStatus::Succeeded);
        assert_eq!(tx.external_refs, xrp_refs());
    }

    #[test]
    fn poll_keys_are_required_of_xrp_rows_only() {
        // Guards against the check leaking into flows that have no such refs;
        // every other variant still creates with none.
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("other-1"), 1).expect("non-xrp create");
    }

    /// A NEAR Intents swap whose source is native XRP: its deposit is an XRP
    /// payment from `source_address`.
    fn xrp_swap_data(amount: u64, source_address: Option<&str>) -> ActiveUserTransactionData {
        ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::XrpNativeMainnet,
            dest_token: TokenId::EvmNative(1),
            amount: Nat::from(amount),
            source_address: source_address.map(str::to_string),
        })
    }

    fn create_xrp_send(map: &mut ActiveUserTransactionsMap, id: &str, source_address: &str) {
        let mut req = create_req(id);
        req.data = xrp_data(25_000_000, 12, None, source_address, XRP_DESTINATION);
        req.external_refs = xrp_refs();
        create(map, principal(), req, 1).expect("send");
    }

    fn create_xrp_swap(
        map: &mut ActiveUserTransactionsMap,
        id: &str,
        source_address: &str,
    ) -> Result<ActiveUserTransaction, ActiveUserTransactionError> {
        let mut req = create_req(id);
        req.data = xrp_swap_data(25_000_000, Some(source_address));
        req.external_refs = xrp_refs();
        create(map, principal(), req, 1)
    }

    fn set_status(
        map: &mut ActiveUserTransactionsMap,
        id: &str,
        status: ActiveUserTransactionStatus,
    ) {
        update(
            map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: id.to_string(),
                status: Some(status),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            2,
        )
        .expect("status update");
    }

    /// The update the XRP ledger resolution makes: the new status with the row's
    /// refs plus the deposit's `ledger_result`.
    fn resolve_xrp_swap(
        map: &mut ActiveUserTransactionsMap,
        id: &str,
        status: ActiveUserTransactionStatus,
        ledger_result: &str,
    ) -> Result<ActiveUserTransaction, ActiveUserTransactionError> {
        update(
            map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: id.to_string(),
                status: Some(status),
                progress_step: None,
                external_refs: Some(xrp_refs_with(XRP_REF_LEDGER_RESULT, ledger_result)),
                error: None,
            },
            2,
        )
    }

    #[test]
    fn xrp_swap_create_roundtrip() {
        let (mut map, _mm) = setup();
        let tx = create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("create");
        assert_eq!(tx.status, ActiveUserTransactionStatus::Pending);

        let listed = list(&map, principal());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].data, xrp_swap_data(25_000_000, Some(XRP_SOURCE)));
    }

    #[test]
    fn xrp_swap_without_source_address_rejected() {
        // Without the address the in-flight check cannot count the deposit, and
        // a second payment from the same address would pass it.
        let (mut map, _mm) = setup();
        let mut req = create_req("swap-1");
        req.data = xrp_swap_data(25_000_000, None);
        req.external_refs = xrp_refs();
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData(
                "source_address is required for a native XRP source".to_string()
            )
        );
    }

    #[test]
    fn xrp_swap_malformed_source_address_rejected() {
        // The same shape check as a send's `source_address`, since the in-flight
        // check compares the two.
        for (source, expected) in [
            ("r", "source_address invalid length"),
            (
                "xBNLHADLTBV5WqQ8rDyLaTrGXMxrjfzoMi",
                "source_address must start with r",
            ),
            (
                "rBNLHADLTBV5WqQ8rDyLaTrGXMxrjfzoM0",
                "source_address must be base58",
            ),
        ] {
            let (mut map, _mm) = setup();
            let err = create_xrp_swap(&mut map, "swap-1", source).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(expected.to_string())
            );
        }
    }

    #[test]
    fn source_address_rejected_for_a_non_xrp_swap_source() {
        // Only a native XRP source pays its deposit from an XRP address. A swap
        // toward XRP makes no XRP payment either, so it carries no address.
        for (source_token, dest_token) in [
            (TokenId::EvmNative(1), TokenId::XrpNativeMainnet),
            (TokenId::BtcNativeMainnet, TokenId::EvmNative(1)),
        ] {
            let (mut map, _mm) = setup();
            let mut req = create_req("swap-1");
            req.data = ActiveUserTransactionData::NearIntents(NearIntentsData {
                source_token,
                dest_token,
                amount: Nat::from(250_000u64),
                source_address: Some(XRP_SOURCE.to_string()),
            });
            let err = create(&mut map, principal(), req, 1).unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "source_address is only allowed for a native XRP source".to_string()
                )
            );
        }
    }

    #[test]
    fn swap_toward_xrp_needs_no_address_or_poll_keys() {
        // The payout arrives at the user's address; nothing is paid from it.
        let (mut map, _mm) = setup();
        let mut req = create_req("swap-1");
        req.data = ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::EvmNative(1),
            dest_token: TokenId::XrpNativeMainnet,
            amount: Nat::from(250_000u64),
            source_address: None,
        });
        create(&mut map, principal(), req, 1).expect("create");
    }

    #[test]
    fn xrp_swap_without_poll_keys_rejected() {
        // A `Pending` swap row refuses every later payment from its address until
        // its deposit resolves, so, like a send row, it must be pollable.
        let (mut map, _mm) = setup();
        let mut req = create_req("swap-1");
        req.data = xrp_swap_data(25_000_000, Some(XRP_SOURCE));
        req.external_refs = xrp_refs_without(XRP_REF_TX_HASH);
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("tx_hash is required".to_string())
        );
    }

    #[test]
    fn xrp_swap_update_cannot_strip_the_poll_keys() {
        let (mut map, _mm) = setup();
        create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("create");

        let err = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "swap-1".to_string(),
                status: None,
                progress_step: None,
                external_refs: Some(xrp_refs_without(XRP_REF_LAST_LEDGER_SEQUENCE)),
                error: None,
            },
            2,
        )
        .unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("last_ledger_sequence is required".to_string())
        );
    }

    #[test]
    fn xrp_swap_rejected_while_a_send_is_in_flight() {
        for status in [
            ActiveUserTransactionStatus::Pending,
            ActiveUserTransactionStatus::Executing,
        ] {
            let (mut map, _mm) = setup();
            create_xrp_send(&mut map, "xrp-1", XRP_SOURCE);
            if status != ActiveUserTransactionStatus::Pending {
                set_status(&mut map, "xrp-1", status);
            }

            let err = create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).unwrap_err();
            assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
        }
    }

    #[test]
    fn xrp_payment_rejected_while_a_swap_deposit_is_in_flight() {
        // A `Pending` swap row is a deposit that has not resolved on the ledger,
        // so it refuses a send and a second swap from the same address alike.
        let (mut map, _mm) = setup();
        create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");

        let mut send = create_req("xrp-1");
        send.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        send.external_refs = xrp_refs();
        let err = create(&mut map, principal(), send, 2).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);

        let err = create_xrp_swap(&mut map, "swap-2", XRP_SOURCE).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
    }

    #[test]
    fn xrp_payment_allowed_once_the_swap_deposit_has_resolved() {
        // `Executing` means the deposit validated and the swap goes on at 1Click;
        // the address is free even though the swap row is still open.
        for (status, ledger_result) in [
            (ActiveUserTransactionStatus::Executing, "tesSUCCESS"),
            (ActiveUserTransactionStatus::Failed, "tecNO_DST_INSUF_XRP"),
            (ActiveUserTransactionStatus::Failed, "expired"),
        ] {
            let (mut map, _mm) = setup();
            create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");
            resolve_xrp_swap(&mut map, "swap-1", status, ledger_result).expect("resolve");

            create_xrp_send(&mut map, "xrp-1", XRP_SOURCE);
        }
    }

    #[test]
    fn xrp_payment_allowed_once_the_swap_succeeds() {
        let (mut map, _mm) = setup();
        create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");
        resolve_xrp_swap(
            &mut map,
            "swap-1",
            ActiveUserTransactionStatus::Executing,
            "tesSUCCESS",
        )
        .expect("deposit validated");
        // From `Executing` on, 1Click decides, without a ledger result.
        set_status(&mut map, "swap-1", ActiveUserTransactionStatus::Succeeded);

        create_xrp_send(&mut map, "xrp-1", XRP_SOURCE);
    }

    #[test]
    fn xrp_swap_cannot_leave_pending_without_its_ledger_result() {
        // What a frontend from before the swap UI sends: 1Click's
        // `PENDING_DEPOSIT` mapped to `Executing`, and no ledger result. Accepted,
        // it would release the address while the deposit can still apply.
        for status in [
            ActiveUserTransactionStatus::Executing,
            ActiveUserTransactionStatus::Succeeded,
            ActiveUserTransactionStatus::Failed,
        ] {
            let (mut map, _mm) = setup();
            create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");

            let err = update(
                &mut map,
                principal(),
                UpdateActiveUserTransactionRequest {
                    id: "swap-1".to_string(),
                    status: Some(status),
                    progress_step: None,
                    external_refs: None,
                    error: None,
                },
                2,
            )
            .unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "ledger_result is required to leave Pending".to_string()
                )
            );

            assert_eq!(
                list(&map, principal())[0].status,
                ActiveUserTransactionStatus::Pending
            );

            let mut send = create_req("xrp-1");
            send.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
            send.external_refs = xrp_refs();
            let err = create(&mut map, principal(), send, 3).unwrap_err();
            assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
        }
    }

    #[test]
    fn xrp_swap_ledger_result_must_match_the_status() {
        for (status, ledger_result) in [
            (ActiveUserTransactionStatus::Failed, "tesSUCCESS"),
            (
                ActiveUserTransactionStatus::Executing,
                "tecUNFUNDED_PAYMENT",
            ),
            (ActiveUserTransactionStatus::Executing, "expired"),
            // The ledger only ever says the deposit validated; the swap's outcome
            // is 1Click's, from `Executing`.
            (ActiveUserTransactionStatus::Succeeded, "tesSUCCESS"),
        ] {
            let (mut map, _mm) = setup();
            create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");

            let err = resolve_xrp_swap(&mut map, "swap-1", status, ledger_result).unwrap_err();
            assert_eq!(err, ActiveUserTransactionError::IllegalStatusTransition);
        }
    }

    #[test]
    fn xrp_swap_malformed_ledger_result_rejected() {
        for ledger_result in [
            "",
            "tes",
            "tec",
            "tecfoo",
            "SUCCESS",
            "EXPIRED",
            "tefPAST_SEQ",
        ] {
            let (mut map, _mm) = setup();
            create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");

            let err = resolve_xrp_swap(
                &mut map,
                "swap-1",
                ActiveUserTransactionStatus::Failed,
                ledger_result,
            )
            .unwrap_err();
            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData(
                    "ledger_result must be tesSUCCESS, a tec code or expired".to_string()
                ),
                "{ledger_result:?}"
            );
        }
    }

    #[test]
    fn ledger_result_is_required_of_xrp_source_swaps_only() {
        let (mut map, _mm) = setup();

        // A send resolves with no ledger result, as it did before swaps.
        create_xrp_send(&mut map, "xrp-1", XRP_SOURCE);
        set_status(&mut map, "xrp-1", ActiveUserTransactionStatus::Succeeded);

        // A swap from any other chain follows 1Click from `Pending`.
        let mut req = create_req("swap-evm");
        req.data = ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::EvmNative(1),
            dest_token: TokenId::XrpNativeMainnet,
            amount: Nat::from(250_000u64),
            source_address: None,
        });
        create(&mut map, principal(), req, 1).expect("evm swap");
        set_status(&mut map, "swap-evm", ActiveUserTransactionStatus::Executing);
    }

    #[test]
    fn xrp_swap_deposit_does_not_block_another_address() {
        let (mut map, _mm) = setup();
        create_xrp_swap(&mut map, "swap-1", XRP_SOURCE).expect("first swap");

        create_xrp_send(&mut map, "xrp-1", XRP_OTHER_SOURCE);
    }

    #[test]
    fn swap_toward_xrp_does_not_block_a_payment() {
        let (mut map, _mm) = setup();
        let mut req = create_req("swap-1");
        req.data = ActiveUserTransactionData::NearIntents(NearIntentsData {
            source_token: TokenId::EvmNative(1),
            dest_token: TokenId::XrpNativeMainnet,
            amount: Nat::from(250_000u64),
            source_address: None,
        });
        create(&mut map, principal(), req, 1).expect("swap toward XRP");

        create_xrp_send(&mut map, "xrp-1", XRP_SOURCE);
    }

    #[test]
    fn evm_to_icp_rejects_anonymous_recipient() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.data = ActiveUserTransactionData::OneSecEvmToIcp(OneSecEvmToIcpData {
            source_token: TokenId::EvmNative(1),
            dest_token: TokenId::IcpNative,
            amount: Nat::from(1u32),
            recipient_principal: Principal::anonymous(),
        });

        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData(
                "recipient_principal must not be anonymous".to_string()
            )
        );
    }

    #[test]
    fn duplicate_external_ref_key_rejected() {
        let (mut map, _mm) = setup();
        let mut req = create_req("id-1");
        req.external_refs = vec![
            ActiveUserTransactionRef {
                key: "tx_hash".to_string(),
                value: "a".to_string(),
            },
            ActiveUserTransactionRef {
                key: "tx_hash".to_string(),
                value: "b".to_string(),
            },
        ];
        let err = create(&mut map, principal(), req, 1).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
    }

    #[test]
    fn duplicate_id_at_cap_returns_already_exists() {
        let (mut map, _mm) = setup();
        for i in 0..MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
            create(&mut map, principal(), create_req(&format!("id-{i}")), 1).expect("within cap");
        }
        // Idempotent retry of an existing id, even at the cap, must surface
        // AlreadyExists rather than TooManyActiveTransactions.
        let err = create(&mut map, principal(), create_req("id-0"), 2).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::AlreadyExists);
    }

    #[test]
    fn per_user_cap_enforced() {
        let (mut map, _mm) = setup();
        for i in 0..MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
            create(&mut map, principal(), create_req(&format!("id-{i}")), 1).expect("within cap");
        }
        let err = create(&mut map, principal(), create_req("overflow"), 1).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::TooManyActiveTransactions);

        // Other principals are unaffected.
        create(&mut map, other_principal(), create_req("id-1"), 1)
            .expect("other principal not throttled");
    }

    /// Fills the caller's store to the cap with `Pending` rows `id-0`…`id-99`,
    /// all created at time 1.
    fn fill_to_cap(map: &mut ActiveUserTransactionsMap) {
        for i in 0..MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
            create(map, principal(), create_req(&format!("id-{i}")), 1).expect("within cap");
        }
    }

    /// Moves a row to `status` at `now_ns`, which becomes its `updated_at_ns`.
    fn set_status_at(
        map: &mut ActiveUserTransactionsMap,
        principal: Principal,
        id: &str,
        status: ActiveUserTransactionStatus,
        now_ns: u64,
    ) {
        update(
            map,
            principal,
            UpdateActiveUserTransactionRequest {
                id: id.to_string(),
                status: Some(status),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            now_ns,
        )
        .expect("status update");
    }

    fn ids(map: &ActiveUserTransactionsMap, principal: Principal) -> BTreeSet<String> {
        list(map, principal).into_iter().map(|tx| tx.id).collect()
    }

    #[test]
    fn at_cap_the_finished_row_updated_longest_ago_makes_room() {
        let (mut map, _mm) = setup();
        fill_to_cap(&mut map);
        set_status_at(
            &mut map,
            principal(),
            "id-10",
            ActiveUserTransactionStatus::Succeeded,
            5,
        );
        set_status_at(
            &mut map,
            principal(),
            "id-20",
            ActiveUserTransactionStatus::Failed,
            3,
        );
        set_status_at(
            &mut map,
            principal(),
            "id-30",
            ActiveUserTransactionStatus::Succeeded,
            4,
        );

        let mut expected = ids(&map, principal());
        create(&mut map, principal(), create_req("new-1"), 10).expect("room made");
        expected.remove("id-20");
        expected.insert("new-1".to_string());
        assert_eq!(ids(&map, principal()), expected);

        create(&mut map, principal(), create_req("new-2"), 11).expect("room made");
        expected.remove("id-30");
        expected.insert("new-2".to_string());
        assert_eq!(ids(&map, principal()), expected);
        assert_eq!(expected.len(), MAX_ACTIVE_USER_TRANSACTIONS_PER_USER);
    }

    #[test]
    fn finished_rows_updated_at_the_same_time_lose_exactly_one() {
        let (mut map, _mm) = setup();
        fill_to_cap(&mut map);
        set_status_at(
            &mut map,
            principal(),
            "id-5",
            ActiveUserTransactionStatus::Succeeded,
            3,
        );
        set_status_at(
            &mut map,
            principal(),
            "id-7",
            ActiveUserTransactionStatus::Failed,
            3,
        );

        create(&mut map, principal(), create_req("new"), 4).expect("room made");

        let after = ids(&map, principal());
        assert_eq!(after.len(), MAX_ACTIVE_USER_TRANSACTIONS_PER_USER);
        assert_eq!(
            usize::from(after.contains("id-5")) + usize::from(after.contains("id-7")),
            1
        );
    }

    #[test]
    fn at_cap_pending_and_executing_rows_are_never_removed() {
        let (mut map, _mm) = setup();
        fill_to_cap(&mut map);
        for i in 0..50 {
            set_status_at(
                &mut map,
                principal(),
                &format!("id-{i}"),
                ActiveUserTransactionStatus::Executing,
                2,
            );
        }
        set_status_at(
            &mut map,
            principal(),
            "id-99",
            ActiveUserTransactionStatus::Failed,
            3,
        );

        create(&mut map, principal(), create_req("new-1"), 4).expect("room made");
        let before = ids(&map, principal());
        assert!(!before.contains("id-99"));

        // Nothing finished is left: refused, and nothing is removed.
        let err = create(&mut map, principal(), create_req("new-2"), 5).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::TooManyActiveTransactions);
        assert_eq!(ids(&map, principal()), before);
    }

    // Pruning must come after every other check, or a create that is refused
    // anyway would still cost the user a row.
    #[test]
    fn a_create_refused_at_cap_for_another_reason_removes_nothing() {
        let (mut map, _mm) = setup();

        let mut open = create_req("xrp-open");
        open.data = xrp_data(25_000_000, 12, None, XRP_SOURCE, XRP_DESTINATION);
        open.external_refs = xrp_refs();
        create(&mut map, principal(), open, 1).expect("open send");
        for i in 1..MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
            let id = format!("id-{i}");
            create(&mut map, principal(), create_req(&id), 1).expect("within cap");
            set_status_at(
                &mut map,
                principal(),
                &id,
                ActiveUserTransactionStatus::Succeeded,
                2,
            );
        }
        let before = ids(&map, principal());
        assert_eq!(before.len(), MAX_ACTIVE_USER_TRANSACTIONS_PER_USER);

        let err = create(&mut map, principal(), create_req(""), 3).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::InvalidId);
        assert_eq!(ids(&map, principal()), before);

        let err = create(&mut map, principal(), create_req("id-1"), 3).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::AlreadyExists);
        assert_eq!(ids(&map, principal()), before);

        let mut invalid = create_req("invalid");
        invalid.data = xrp_data(0, 12, None, XRP_OTHER_SOURCE, XRP_DESTINATION);
        invalid.external_refs = xrp_refs();
        let err = create(&mut map, principal(), invalid, 3).unwrap_err();
        assert!(matches!(err, ActiveUserTransactionError::InvalidData(_)));
        assert_eq!(ids(&map, principal()), before);

        let mut second = create_req("xrp-second");
        second.data = xrp_data(1, 12, None, XRP_SOURCE, XRP_OTHER_DESTINATION);
        second.external_refs = xrp_refs();
        let err = create(&mut map, principal(), second, 3).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
        assert_eq!(ids(&map, principal()), before);
    }

    #[test]
    fn below_cap_a_create_removes_nothing() {
        let (mut map, _mm) = setup();
        for i in 1..MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
            let id = format!("id-{i}");
            create(&mut map, principal(), create_req(&id), 1).expect("within cap");
            set_status_at(
                &mut map,
                principal(),
                &id,
                ActiveUserTransactionStatus::Succeeded,
                2,
            );
        }
        let mut expected = ids(&map, principal());

        create(&mut map, principal(), create_req("last"), 3).expect("within cap");

        expected.insert("last".to_string());
        assert_eq!(ids(&map, principal()), expected);
        assert_eq!(expected.len(), MAX_ACTIVE_USER_TRANSACTIONS_PER_USER);
    }

    #[test]
    fn making_room_never_touches_another_users_rows() {
        let (mut map, _mm) = setup();
        // Finished before anything of the caller's, so they would go first if
        // the scan crossed principals.
        for id in ["other-1", "other-2"] {
            create(&mut map, other_principal(), create_req(id), 1).expect("other user");
            set_status_at(
                &mut map,
                other_principal(),
                id,
                ActiveUserTransactionStatus::Succeeded,
                1,
            );
        }
        let others = ids(&map, other_principal());

        fill_to_cap(&mut map);
        set_status_at(
            &mut map,
            principal(),
            "id-0",
            ActiveUserTransactionStatus::Succeeded,
            5,
        );

        create(&mut map, principal(), create_req("new"), 6).expect("room made");

        assert!(!ids(&map, principal()).contains("id-0"));
        assert_eq!(ids(&map, other_principal()), others);
    }

    #[test]
    fn dismissing_a_row_frees_its_slot() {
        let (mut map, _mm) = setup();
        fill_to_cap(&mut map);
        let err = create(&mut map, principal(), create_req("overflow"), 2).unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::TooManyActiveTransactions);

        delete(&mut map, principal(), "id-0".to_string()).expect("delete");
        create(&mut map, principal(), create_req("after-delete"), 3)
            .expect("slot freed after delete");
    }

    #[test]
    fn update_partial_fields() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("id-1"), 1).expect("create");

        let updated = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "id-1".to_string(),
                status: Some(ActiveUserTransactionStatus::Executing),
                progress_step: Some("submitting".to_string()),
                external_refs: Some(vec![ActiveUserTransactionRef {
                    key: "tx_hash".to_string(),
                    value: "0xabc".to_string(),
                }]),
                error: None,
            },
            5,
        )
        .expect("update");

        assert_eq!(updated.status, ActiveUserTransactionStatus::Executing);
        assert_eq!(updated.progress_step.as_deref(), Some("submitting"));
        assert_eq!(updated.external_refs.len(), 1);
        assert_eq!(updated.updated_at_ns, 5);
        assert_eq!(updated.created_at_ns, 1);
    }

    #[test]
    fn illegal_transition_rejected() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("id-1"), 1).expect("create");
        update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "id-1".to_string(),
                status: Some(ActiveUserTransactionStatus::Succeeded),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            2,
        )
        .expect("Pending -> Succeeded allowed");

        let err = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "id-1".to_string(),
                status: Some(ActiveUserTransactionStatus::Executing),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            3,
        )
        .unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::IllegalStatusTransition);
    }

    #[test]
    fn update_missing_with_invalid_payload_returns_not_found() {
        let (mut map, _mm) = setup();
        // Payload would fail semantic validation, but existence check must
        // run first so the caller sees `NotFound`, not `InvalidData`.
        let err = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "missing".to_string(),
                status: None,
                progress_step: Some("x".repeat(1024)),
                external_refs: None,
                error: None,
            },
            1,
        )
        .unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::NotFound);
    }

    #[test]
    fn update_missing_rejected() {
        let (mut map, _mm) = setup();
        let err = update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "missing".to_string(),
                status: None,
                progress_step: None,
                external_refs: None,
                error: None,
            },
            1,
        )
        .unwrap_err();
        assert_eq!(err, ActiveUserTransactionError::NotFound);
    }

    #[test]
    fn list_returns_all_statuses() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("a"), 1).expect("a");
        create(&mut map, principal(), create_req("b"), 1).expect("b");
        update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "b".to_string(),
                status: Some(ActiveUserTransactionStatus::Succeeded),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            2,
        )
        .expect("update b");

        let all = list(&map, principal());
        let mut ids: Vec<String> = all.iter().map(|tx| tx.id.clone()).collect();
        ids.sort();
        assert_eq!(ids, vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn list_is_principal_scoped() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("a"), 1).expect("a");
        create(&mut map, other_principal(), create_req("a"), 1).expect("other");

        let mine = list(&map, principal());
        assert_eq!(mine.len(), 1);

        let theirs = list(&map, other_principal());
        assert_eq!(theirs.len(), 1);
    }

    #[test]
    fn seen_mark_starts_at_zero() {
        let (seen, _mm) = seen_setup();
        assert_eq!(seen_up_to(&seen, principal()), 0);
    }

    #[test]
    fn seen_mark_moves_forward() {
        let (mut seen, _mm) = seen_setup();
        assert_eq!(mark_seen(&mut seen, principal(), 5, 10), 5);
        assert_eq!(mark_seen(&mut seen, principal(), 7, 10), 7);
        assert_eq!(seen_up_to(&seen, principal()), 7);
    }

    // Two devices can mark out of order. The later, lower mark must not turn
    // records the earlier one marked unread again.
    #[test]
    fn seen_mark_never_moves_back() {
        let (mut seen, _mm) = seen_setup();
        mark_seen(&mut seen, principal(), 7, 10);
        assert_eq!(mark_seen(&mut seen, principal(), 5, 10), 7);
        assert_eq!(seen_up_to(&seen, principal()), 7);
    }

    #[test]
    fn seen_mark_is_capped_at_now() {
        let (mut seen, _mm) = seen_setup();
        assert_eq!(mark_seen(&mut seen, principal(), u64::MAX, 10), 10);
        assert_eq!(seen_up_to(&seen, principal()), 10);
    }

    #[test]
    fn seen_mark_is_principal_scoped() {
        let (mut seen, _mm) = seen_setup();
        mark_seen(&mut seen, principal(), 5, 10);
        assert_eq!(seen_up_to(&seen, other_principal()), 0);
    }

    #[test]
    fn delete_is_idempotent() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("a"), 1).expect("create");
        delete(&mut map, principal(), "a".to_string()).expect("first delete");
        delete(&mut map, principal(), "a".to_string()).expect("second delete idempotent");
        assert_eq!(list(&map, principal()), vec![]);
    }

    #[test]
    fn terminal_records_are_retained_until_deleted() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), create_req("a"), 1).expect("create");
        update(
            &mut map,
            principal(),
            UpdateActiveUserTransactionRequest {
                id: "a".to_string(),
                status: Some(ActiveUserTransactionStatus::Succeeded),
                progress_step: None,
                external_refs: None,
                error: None,
            },
            10,
        )
        .expect("succeed");

        // No matter how far in the future we read, the terminal record stays
        // until the FE explicitly deletes it.
        let far_future = 10u64 + 30 * 24 * 60 * 60 * 1_000_000_000;
        let res = list(&map, principal());
        assert_eq!(res.len(), 1, "terminal entry must be retained");

        create(&mut map, principal(), create_req("b"), far_future).expect("create b");
        let after_write: Vec<String> = {
            let mut ids: Vec<String> = list(&map, principal())
                .into_iter()
                .map(|tx| tx.id)
                .collect();
            ids.sort();
            ids
        };
        assert_eq!(after_write, vec!["a".to_string(), "b".to_string()]);
    }

    const RIFT_ORDER_ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const OTHER_RIFT_ORDER_ID: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

    fn rift_data(
        amount: u64,
        source_token: TokenId,
        dest_token: TokenId,
    ) -> ActiveUserTransactionData {
        ActiveUserTransactionData::Rift(RiftData {
            source_token,
            dest_token,
            amount: Nat::from(amount),
        })
    }

    fn rift_order_ref(order_id: &str) -> ActiveUserTransactionRef {
        ActiveUserTransactionRef {
            key: RIFT_REF_ORDER_ID.to_string(),
            value: order_id.to_string(),
        }
    }

    fn rift_req(id: &str, order_id: &str) -> CreateActiveUserTransactionRequest {
        CreateActiveUserTransactionRequest {
            data: rift_data(100_000, TokenId::BtcNativeMainnet, erc20(USDC_ETHEREUM, 1)),
            external_refs: vec![rift_order_ref(order_id)],
            ..create_req(id)
        }
    }

    fn rift_update_refs(
        id: &str,
        refs: Vec<ActiveUserTransactionRef>,
    ) -> UpdateActiveUserTransactionRequest {
        UpdateActiveUserTransactionRequest {
            id: id.to_string(),
            status: None,
            progress_step: None,
            external_refs: Some(refs),
            error: None,
        }
    }

    #[test]
    fn rift_create_roundtrip() {
        // Both v1 directions, with a native coin and an ERC-20 on the EVM side.
        for (i, (source_token, dest_token)) in [
            (TokenId::BtcNativeMainnet, TokenId::EvmNative(8453)),
            (TokenId::BtcNativeMainnet, erc20(USDC_ETHEREUM, 1)),
            (erc20(USDC_ETHEREUM, 1), TokenId::BtcNativeMainnet),
            (TokenId::EvmNative(42161), TokenId::BtcNativeMainnet),
        ]
        .into_iter()
        .enumerate()
        {
            let (mut map, _mm) = setup();
            let data = rift_data(100_000, source_token, dest_token);
            let refs = vec![rift_order_ref(RIFT_ORDER_ID)];
            let req = CreateActiveUserTransactionRequest {
                data: data.clone(),
                external_refs: refs.clone(),
                ..create_req(&format!("rift-{i}"))
            };

            let tx = create(&mut map, principal(), req, 1).expect("create");

            assert_eq!(tx.data, data);
            assert_eq!(tx.external_refs, refs);
            assert_eq!(list(&map, principal())[0].data, data);
        }
    }

    #[test]
    fn rift_zero_amount_rejected() {
        let (mut map, _mm) = setup();
        let req = CreateActiveUserTransactionRequest {
            data: rift_data(0, TokenId::BtcNativeMainnet, TokenId::EvmNative(1)),
            ..rift_req("rift-1", RIFT_ORDER_ID)
        };

        let err = create(&mut map, principal(), req, 1).unwrap_err();

        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("amount must be greater than zero".to_string())
        );
    }

    #[test]
    fn rift_without_order_id_rejected() {
        let (mut map, _mm) = setup();
        let req = CreateActiveUserTransactionRequest {
            external_refs: vec![],
            ..rift_req("rift-1", RIFT_ORDER_ID)
        };

        let err = create(&mut map, principal(), req, 1).unwrap_err();

        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("rift_order_id is required".to_string())
        );
        assert_eq!(list(&map, principal()).len(), 0);
    }

    #[test]
    fn rift_malformed_order_id_rejected() {
        for order_id in [
            "",
            "0f8fad5bd9cb469fa16570867728950e",
            "{0f8fad5b-d9cb-469f-a165-70867728950e}",
            "0f8fad5b-d9cb-469f-a165-70867728950",
            "0f8fad5b-d9cb-469f-a165-70867728950e0",
            "0f8fad5b-d9cb-469f-a165-70867728950e-",
            "0f8fad5b-d9cb-469f-a16-570867728950e",
            "0f8fad5g-d9cb-469f-a165-70867728950e",
            "+f8fad5b-d9cb-469f-a165-70867728950e",
        ] {
            let (mut map, _mm) = setup();

            let err = create(&mut map, principal(), rift_req("rift-1", order_id), 1).unwrap_err();

            assert_eq!(
                err,
                ActiveUserTransactionError::InvalidData("rift_order_id must be a UUID".to_string()),
                "{order_id:?}"
            );
        }
    }

    #[test]
    fn rift_order_id_accepted_in_either_case() {
        let (mut map, _mm) = setup();
        let upper = RIFT_ORDER_ID.to_ascii_uppercase();

        create(&mut map, principal(), rift_req("rift-1", &upper), 1).expect("create");
    }

    // The invariant the guard exists for: a second row, and so a second deposit, for
    // an order that already has one. Refused whatever the first row's status, since
    // a settled order's deposit address must not be paid again either.
    #[test]
    fn rift_second_row_for_the_same_order_rejected_in_any_status() {
        for status in [
            None,
            Some(ActiveUserTransactionStatus::Executing),
            Some(ActiveUserTransactionStatus::Succeeded),
            Some(ActiveUserTransactionStatus::Failed),
        ] {
            let (mut map, _mm) = setup();
            create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");
            if let Some(status) = status.clone() {
                set_status(&mut map, "rift-1", status);
            }

            let err =
                create(&mut map, principal(), rift_req("rift-2", RIFT_ORDER_ID), 3).unwrap_err();

            assert_eq!(
                err,
                ActiveUserTransactionError::AlreadyInFlight,
                "{status:?}"
            );
            assert_eq!(list(&map, principal()).len(), 1);
        }
    }

    #[test]
    fn rift_second_row_for_the_same_order_rejected_in_another_case() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");
        let upper = RIFT_ORDER_ID.to_ascii_uppercase();

        let err = create(&mut map, principal(), rift_req("rift-2", &upper), 2).unwrap_err();

        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
    }

    #[test]
    fn rift_second_row_for_the_same_order_allowed_once_the_first_is_deleted() {
        // The frontend deletes the row of a deposit the network refused outright,
        // which sent nothing.
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");
        delete(&mut map, principal(), "rift-1".to_string()).expect("delete");

        create(&mut map, principal(), rift_req("rift-2", RIFT_ORDER_ID), 2).expect("retry");
    }

    #[test]
    fn rift_order_freed_once_its_finished_row_is_dismissed() {
        // By design (spec, "Re-check before broadcast"): the guard lives with the
        // row. A finished row is dismissed only after the first deposit settled,
        // and the frontend re-reads the order right before broadcasting, which is
        // what stops a stalled tab from paying the order again.
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");
        set_status(&mut map, "rift-1", ActiveUserTransactionStatus::Succeeded);
        delete(&mut map, principal(), "rift-1".to_string()).expect("dismiss");

        create(&mut map, principal(), rift_req("rift-2", RIFT_ORDER_ID), 3).expect("recreate");
    }

    #[test]
    fn rift_rows_for_different_orders_allowed() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");

        create(
            &mut map,
            principal(),
            rift_req("rift-2", OTHER_RIFT_ORDER_ID),
            2,
        )
        .expect("second");

        assert_eq!(list(&map, principal()).len(), 2);
    }

    #[test]
    fn rift_order_does_not_block_another_user() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");

        create(
            &mut map,
            other_principal(),
            rift_req("rift-1", RIFT_ORDER_ID),
            2,
        )
        .expect("other user");
    }

    #[test]
    fn rift_order_id_ref_on_another_variant_does_not_count() {
        // Only a Rift row tracks a Rift order, whatever refs another row carries.
        let (mut map, _mm) = setup();
        let other = CreateActiveUserTransactionRequest {
            external_refs: vec![rift_order_ref(RIFT_ORDER_ID)],
            ..create_req("other-1")
        };
        create(&mut map, principal(), other, 1).expect("other variant");

        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 2).expect("rift row");
    }

    #[test]
    fn rift_duplicate_order_at_the_cap_deletes_nothing() {
        // `AlreadyInFlight` precedes the cap, so a refused create never evicts the
        // finished rows `make_room` would otherwise delete.
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("first");
        for i in 1..MAX_ACTIVE_USER_TRANSACTIONS_PER_USER {
            let id = format!("done-{i}");
            create(&mut map, principal(), create_req(&id), 1).expect("filler");
            set_status(&mut map, &id, ActiveUserTransactionStatus::Succeeded);
        }

        let err = create(&mut map, principal(), rift_req("rift-2", RIFT_ORDER_ID), 3).unwrap_err();

        assert_eq!(err, ActiveUserTransactionError::AlreadyInFlight);
        assert_eq!(
            list(&map, principal()).len(),
            MAX_ACTIVE_USER_TRANSACTIONS_PER_USER
        );
    }

    #[test]
    fn rift_update_cannot_strip_or_change_the_order_id() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("create");

        let err = update(&mut map, principal(), rift_update_refs("rift-1", vec![]), 2).unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("rift_order_id is required".to_string())
        );

        let err = update(
            &mut map,
            principal(),
            rift_update_refs("rift-1", vec![rift_order_ref(OTHER_RIFT_ORDER_ID)]),
            3,
        )
        .unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("rift_order_id cannot change".to_string())
        );

        // Learned refs merged onto the creation ones are accepted.
        let learned = vec![
            rift_order_ref(RIFT_ORDER_ID),
            ActiveUserTransactionRef {
                key: "rift_status".to_string(),
                value: "executing".to_string(),
            },
        ];
        let tx = update(
            &mut map,
            principal(),
            rift_update_refs("rift-1", learned.clone()),
            4,
        )
        .expect("update keeping the order id");
        assert_eq!(tx.external_refs, learned);
    }

    #[test]
    fn rift_update_accepts_the_order_id_in_another_case() {
        let (mut map, _mm) = setup();
        create(&mut map, principal(), rift_req("rift-1", RIFT_ORDER_ID), 1).expect("create");

        let upper = vec![rift_order_ref(&RIFT_ORDER_ID.to_ascii_uppercase())];
        let tx = update(
            &mut map,
            principal(),
            rift_update_refs("rift-1", upper.clone()),
            2,
        )
        .expect("update with the same order id in upper case");
        assert_eq!(tx.external_refs, upper);

        // Ignoring case does not let another order through.
        let err = update(
            &mut map,
            principal(),
            rift_update_refs(
                "rift-1",
                vec![rift_order_ref(&OTHER_RIFT_ORDER_ID.to_ascii_uppercase())],
            ),
            3,
        )
        .unwrap_err();
        assert_eq!(
            err,
            ActiveUserTransactionError::InvalidData("rift_order_id cannot change".to_string())
        );
    }
}
