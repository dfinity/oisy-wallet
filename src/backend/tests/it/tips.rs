//! End-to-end tests for tips, against a **real** ICRC-1/2 ledger.
//!
//! A mock would not be worth writing here: every guarantee this feature makes is
//! a guarantee about what a real ledger does with an allowance — that a spender
//! subaccount scopes it, that the fee comes out of it rather than out of the
//! payout, and that a revoked allowance turns a claim into a refusal instead of
//! a loss. These tests spend as few `setup()` calls as possible (each spins up a
//! full pocket-ic instance) and group assertions per flow, the same way
//! `personal_note_shares.rs` does.

use std::{cell::RefCell, collections::HashMap, time::Duration};

use candid::{decode_one, encode_args, encode_one, CandidType, Nat, Principal};
use ic_ed25519::PrivateKey;
use ic_vetkeys::TransportSecretKey;
use pocket_ic::common::rest::RawMessageId;
use pretty_assertions::assert_eq;
use serde_bytes::ByteBuf;
use sha2::{Digest, Sha256};
use shared::types::{
    delegation::IIDelegationChain,
    result_types::{CancelTipResult, GetTipSecretResult, SetTipSecretResult},
    signer::RateLimitError,
    tip::{
        CreateTipRequest, MyTip, PublicTip, SetTipSecretRequest, TipClaim, TipClaimFailureReason,
        TipClaimRequest, TipDetails, TipError, TipStatus, MAX_FAILED_TIP_PAYOUTS,
        MAX_FAILED_TIP_PAYOUTS_PER_SENDER, MAX_OPEN_CALLS_PER_TIP_LEDGER,
        MAX_OPEN_TIP_LEDGER_CALLS, TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS, TIP_PAYOUT_DEDUP_WINDOW_NS,
    },
};

use crate::utils::{
    icrc1_ledger::{self, Allowance, TransferFromError, TRANSFER_FEE},
    ii::IICanister,
    pocketic::{controller, setup_with_ii, PicBackend, PicCanisterTrait},
    scripted_ledger::{self, Answer},
};

// -------------------------------------------------------------------------------------------------
// - Helpers
// -------------------------------------------------------------------------------------------------

const ONE_HOUR_NS: u64 = 60 * 60 * 1_000_000_000;
const TIP_AMOUNT: u64 = 500_000;
const SENDER_BALANCE: u64 = 100_000_000;
/// The longest delegation II signs, so a session outlasts every time jump here.
const SESSION_TTL_NS: u64 = 30 * 24 * ONE_HOUR_NS;

fn now_ns(pic_setup: &PicBackend) -> u64 {
    pic_setup.pic.get_time().as_nanos_since_unix_epoch()
}

/// The tip's spender subaccount, derived here **independently** of the canister.
/// If the backend ever changed how it derives this, the allowance the test
/// grants would stop matching the one the backend spends from, and every claim
/// would fail — which is the point of computing it separately.
fn spender_subaccount(tip_id: &str) -> [u8; 32] {
    Sha256::digest(tip_id.as_bytes()).into()
}

fn claim_code_hash(claim_code: &str) -> ByteBuf {
    ByteBuf::from(Sha256::digest(claim_code.as_bytes()).to_vec())
}

/// A claim key of the test's own, one per tip.
fn claim_key(tip_id: &str) -> PrivateKey {
    PrivateKey::deserialize_raw_32(&Sha256::digest(format!("claim-key-{tip_id}")).into())
}

/// A claim signed for `claimer`, built here **independently** of the canister:
/// the domain, the tip id with its length, then the claimer's principal.
fn signed_claim(key: &PrivateKey, tip_id: &str, claimer: Principal) -> TipClaimRequest {
    let mut message = b"oisy-tip-claim".to_vec();
    message.push(u8::try_from(tip_id.len()).unwrap());
    message.extend_from_slice(tip_id.as_bytes());
    message.extend_from_slice(claimer.as_slice());
    TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: String::new(),
        claim_signature: Some(ByteBuf::from(key.sign_message(&message).to_vec())),
    }
}

struct TipEnv {
    pic_setup: PicBackend,
    ii: IICanister,
    ledger: Principal,
    sender: Principal,
    /// The chain each sender signed in with Internet Identity sends.
    chains: RefCell<HashMap<Principal, IIDelegationChain>>,
}

fn setup_tips() -> TipEnv {
    let (pic_setup, ii) = setup_with_ii();
    let (sender, chain) = ii.sign_in("tip-sender", Some(SESSION_TTL_NS));
    let ledger = icrc1_ledger::deploy(&pic_setup.pic, controller(), &[(sender, SENDER_BALANCE)]);
    pic_setup.ensure_user_profile(sender);
    TipEnv {
        pic_setup,
        ii,
        ledger,
        sender,
        chains: RefCell::new(HashMap::from([(sender, chain)])),
    }
}

impl TipEnv {
    /// Signs another sender in with Internet Identity and gives them a profile.
    fn ii_sender(&self, name: &str) -> Principal {
        let (sender, chain) = self.ii.sign_in(name, Some(SESSION_TTL_NS));
        self.pic_setup.ensure_user_profile(sender);
        self.chains.borrow_mut().insert(sender, chain);
        sender
    }

    /// The chain `sender` sends, none for a sender that did not sign in with
    /// Internet Identity.
    fn chain_of(&self, sender: Principal) -> Option<IIDelegationChain> {
        self.chains.borrow().get(&sender).cloned()
    }

    /// Grants the backend an allowance for this tip, sized the way the client
    /// will size it: the payout **plus** one ledger fee, since the ledger draws
    /// its fee from the allowance rather than from the amount.
    fn approve(&self, tip_id: &str, amount: u64, expires_at_ns: Option<u64>) {
        icrc1_ledger::approve(
            &self.pic_setup.pic,
            self.ledger,
            self.sender,
            icrc1_ledger::account_with_subaccount(
                self.pic_setup.canister_id(),
                spender_subaccount(tip_id),
            ),
            amount,
            expires_at_ns,
        )
        .expect("approve should succeed");
    }

    fn create(
        &self,
        tip_id: &str,
        claim_code: &str,
        amount: u64,
        expires_at_ns: u64,
    ) -> Result<(), TipError> {
        self.create_with_key(tip_id, claim_code, amount, expires_at_ns, None)
    }

    fn create_with_key(
        &self,
        tip_id: &str,
        claim_code: &str,
        amount: u64,
        expires_at_ns: u64,
        claim_public_key: Option<ByteBuf>,
    ) -> Result<(), TipError> {
        self.pic_setup
            .update::<Result<(), TipError>>(
                self.sender,
                "create_tip",
                CreateTipRequest {
                    tip_id: tip_id.to_string(),
                    ledger_canister_id: self.ledger,
                    amount: Nat::from(amount),
                    expires_at_ns,
                    message: Some("thanks for the help".to_string()),
                    claim_code_hash: claim_code_hash(claim_code),
                    ii_delegation_chain: self.chain_of(self.sender),
                    claim_public_key,
                },
            )
            .expect("create_tip should reach the handler")
    }

    /// Approve and create in one step — the pairing every real client performs.
    fn reserve(&self, tip_id: &str, claim_code: &str, amount: u64) -> u64 {
        let expires_at_ns = now_ns(&self.pic_setup) + ONE_HOUR_NS;
        self.approve(tip_id, amount + TRANSFER_FEE, Some(expires_at_ns));
        assert_eq!(
            self.create(tip_id, claim_code, amount, expires_at_ns),
            Ok(())
        );
        expires_at_ns
    }

    /// Approve and create a tip claimed with a key, as the wallet does: the
    /// returned key stands in for the one the wallet derives from the link.
    fn reserve_keyed(&self, tip_id: &str, claim_code: &str, amount: u64) -> PrivateKey {
        let key = claim_key(tip_id);
        let expires_at_ns = now_ns(&self.pic_setup) + ONE_HOUR_NS;
        self.approve(tip_id, amount + TRANSFER_FEE, Some(expires_at_ns));
        assert_eq!(
            self.create_with_key(
                tip_id,
                claim_code,
                amount,
                expires_at_ns,
                Some(ByteBuf::from(key.public_key().serialize_raw().to_vec())),
            ),
            Ok(())
        );
        key
    }

    fn claim_with(
        &self,
        caller: Principal,
        request: &TipClaimRequest,
    ) -> Result<TipClaim, TipError> {
        self.pic_setup
            .update::<Result<TipClaim, TipError>>(caller, "claim_tip", request.clone())
            .expect("claim_tip should reach the handler")
    }

    fn details_with(
        &self,
        caller: Principal,
        request: &TipClaimRequest,
    ) -> Result<TipDetails, TipError> {
        self.pic_setup
            .query::<Result<TipDetails, TipError>>(caller, "get_tip_details", request.clone())
            .expect("get_tip_details should reach the handler")
    }

    fn claim(
        &self,
        claimer: Principal,
        tip_id: &str,
        claim_code: &str,
    ) -> Result<TipClaim, TipError> {
        self.pic_setup
            .update::<Result<TipClaim, TipError>>(
                claimer,
                "claim_tip",
                TipClaimRequest {
                    tip_id: tip_id.to_string(),
                    claim_code: claim_code.to_string(),
                    claim_signature: None,
                },
            )
            .expect("claim_tip should reach the handler")
    }

    /// Submits a `claim_tip` without waiting for it.
    fn submit_claim(&self, claimer: Principal, tip_id: &str, claim_code: &str) -> RawMessageId {
        self.pic_setup
            .pic
            .submit_call(
                self.pic_setup.canister_id(),
                claimer,
                "claim_tip",
                encode_one(TipClaimRequest {
                    tip_id: tip_id.to_string(),
                    claim_code: claim_code.to_string(),
                    claim_signature: None,
                })
                .unwrap(),
            )
            .expect("claim_tip should be accepted")
    }

    fn public_tip(&self, caller: Principal, tip_id: &str) -> Result<PublicTip, TipError> {
        self.pic_setup
            .query::<Result<PublicTip, TipError>>(caller, "get_tip", tip_id.to_string())
            .expect("get_tip should reach the handler")
    }

    fn details(
        &self,
        caller: Principal,
        tip_id: &str,
        claim_code: &str,
    ) -> Result<TipDetails, TipError> {
        self.pic_setup
            .query::<Result<TipDetails, TipError>>(
                caller,
                "get_tip_details",
                TipClaimRequest {
                    tip_id: tip_id.to_string(),
                    claim_code: claim_code.to_string(),
                    claim_signature: None,
                },
            )
            .expect("get_tip_details should reach the handler")
    }

    fn my_tips(&self, caller: Principal) -> Vec<MyTip> {
        self.pic_setup
            .query::<Result<Vec<MyTip>, TipError>>(caller, "get_my_tips", ())
            .expect("get_my_tips should reach the handler")
            .expect("get_my_tips should succeed")
    }

    fn cancel(&self, caller: Principal, tip_id: &str) -> Result<(), TipError> {
        self.pic_setup
            .update::<Result<(), TipError>>(caller, "cancel_tip", tip_id.to_string())
            .expect("cancel_tip should reach the handler")
    }

    fn balance(&self, owner: Principal) -> Nat {
        icrc1_ledger::balance_of(&self.pic_setup.pic, self.ledger, owner)
    }

    /// Submits a `create_tip` from `sender` without waiting for it. No allowance
    /// backs it, so once it gets a place it reads the fee and the allowance and
    /// comes back `Uncovered`.
    fn submit_uncovered_create(&self, sender: Principal, tip_id: &str) -> RawMessageId {
        self.submit_create_on(self.ledger, sender, tip_id)
    }

    /// Submits a `create_tip` on `ledger` from `sender` without waiting for it,
    /// with the tip id as its claim code.
    fn submit_create_on(&self, ledger: Principal, sender: Principal, tip_id: &str) -> RawMessageId {
        self.pic_setup
            .pic
            .submit_call(
                self.pic_setup.canister_id(),
                sender,
                "create_tip",
                encode_one(CreateTipRequest {
                    tip_id: tip_id.to_string(),
                    ledger_canister_id: ledger,
                    amount: Nat::from(TIP_AMOUNT),
                    expires_at_ns: now_ns(&self.pic_setup) + ONE_HOUR_NS,
                    message: None,
                    claim_code_hash: claim_code_hash(tip_id),
                    ii_delegation_chain: self.chain_of(sender),
                    claim_public_key: None,
                })
                .unwrap(),
            )
            .expect("create_tip should be accepted")
    }

    /// Deploys `count` ledgers that answer with a fee and no allowance, so a
    /// create on one of them reads both and comes back `Uncovered`.
    fn deploy_uncovered_ledgers(&self, count: usize) -> Vec<Principal> {
        (0..count)
            .map(|_| {
                let [fee, allowance, transfer_from] = uncovered_answers();
                scripted_ledger::deploy(&self.pic_setup.pic, fee, allowance, transfer_from)
            })
            .collect()
    }

    /// The same ledger at `ledger`, an id the test picks.
    fn deploy_uncovered_ledger_at(&self, ledger: Principal) -> Principal {
        let [fee, allowance, transfer_from] = uncovered_answers();
        scripted_ledger::deploy_at(&self.pic_setup.pic, ledger, fee, allowance, transfer_from)
    }

    /// Submits `count` creates together, taking `senders` and `ledgers` in
    /// turn, and returns each one's sender and message.
    fn submit_creates_spread(
        &self,
        senders: &[Principal],
        ledgers: &[Principal],
        count: usize,
        tip_id_prefix: &str,
    ) -> Vec<(Principal, RawMessageId)> {
        senders
            .iter()
            .cycle()
            .take(count)
            .enumerate()
            .map(|(i, &sender)| {
                let ledger = ledgers[i % ledgers.len()];
                (
                    sender,
                    self.submit_create_on(ledger, sender, &format!("{tip_id_prefix}-{i}")),
                )
            })
            .collect()
    }

    /// What a submitted `create_tip` answered.
    fn create_reply(&self, message: RawMessageId) -> Result<(), TipError> {
        decode_one(&self.pic_setup.pic.await_call(message).unwrap()).unwrap()
    }

    /// A create on `ledger` rather than the env's own, with the tip id as its
    /// claim code.
    fn create_on(&self, ledger: Principal, tip_id: &str) -> Result<(), TipError> {
        self.pic_setup
            .update::<Result<(), TipError>>(
                self.sender,
                "create_tip",
                CreateTipRequest {
                    tip_id: tip_id.to_string(),
                    ledger_canister_id: ledger,
                    amount: Nat::from(TIP_AMOUNT),
                    expires_at_ns: now_ns(&self.pic_setup) + ONE_HOUR_NS,
                    message: None,
                    claim_code_hash: claim_code_hash(tip_id),
                    ii_delegation_chain: self.chain_of(self.sender),
                    claim_public_key: None,
                },
            )
            .expect("create_tip should reach the handler")
    }

    /// The backend's cycles spent while `run` runs.
    fn cycles_spent<T>(&self, run: impl FnOnce() -> T) -> (T, u128) {
        let backend = self.pic_setup.canister_id();
        let before = self.pic_setup.pic.cycle_balance(backend);
        let result = run();
        let spent = before
            .checked_sub(self.pic_setup.pic.cycle_balance(backend))
            .expect("nothing tops the backend up here");
        (result, spent)
    }

    fn tip_allowance(&self, tip_id: &str) -> Nat {
        icrc1_ledger::allowance(
            &self.pic_setup.pic,
            self.ledger,
            self.sender,
            icrc1_ledger::account_with_subaccount(
                self.pic_setup.canister_id(),
                spender_subaccount(tip_id),
            ),
        )
        .allowance
    }
}

/// What a ledger answers to `icrc1_fee`, `icrc2_allowance` and
/// `icrc2_transfer_from` when it holds no allowance for anyone: a create on it
/// reads both and comes back `Uncovered`.
fn uncovered_answers() -> [Answer; 3] {
    [
        Answer::Bytes(encode_one(Nat::from(TRANSFER_FEE)).unwrap()),
        Answer::Bytes(
            encode_one(Allowance {
                allowance: Nat::from(0u64),
                expires_at: None,
            })
            .unwrap(),
        ),
        Answer::Zeros(0),
    ]
}

// -------------------------------------------------------------------------------------------------
// - Tests
// -------------------------------------------------------------------------------------------------

#[test]
fn a_tip_pays_a_brand_new_principal_exactly_once_and_takes_no_custody() {
    let env = setup_tips();
    let tip_id = "tip-happy";
    let code = "claim-code-happy";

    let sender_balance_before = env.balance(env.sender);
    env.reserve(tip_id, code, TIP_AMOUNT);

    // Nothing has moved: the only ledger transaction so far is the approve,
    // which costs the sender one fee and leaves the tip amount in their account.
    assert_eq!(
        env.balance(env.sender),
        sender_balance_before.clone() - Nat::from(TRANSFER_FEE),
        "creating a tip must not transfer the amount anywhere"
    );

    // The anonymous preview carries the amount but nothing about anyone.
    let preview = env
        .public_tip(Principal::anonymous(), tip_id)
        .expect("an anonymous reader can see a live tip");
    assert_eq!(preview.amount, Nat::from(TIP_AMOUNT));
    assert_eq!(preview.ledger_canister_id, env.ledger);
    assert_eq!(
        preview.claim_by_signature,
        Some(false),
        "a tip created without a claim key is claimed with its code"
    );

    // A claimer who has never used OISY — no user profile at all — is exactly
    // who this feature is for.
    let claimer = Principal::self_authenticating("never-seen-before");
    let details = env
        .details(claimer, tip_id, code)
        .expect("a signed-in claimer sees the review");
    assert_eq!(details.message, Some("thanks for the help".to_string()));

    let claim = env
        .claim(claimer, tip_id, code)
        .expect("the claim succeeds");
    assert_eq!(claim.amount, Nat::from(TIP_AMOUNT));

    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "the claimer receives the full amount: the ledger charges its fee to the allowance"
    );
    assert_eq!(
        env.balance(env.sender),
        sender_balance_before - Nat::from(2 * TRANSFER_FEE) - Nat::from(TIP_AMOUNT),
        "the sender carries both fees — one to reserve, one to move — and the claimer \
         carries none. `transfer_from` debits amount + fee from the sender's balance \
         while crediting the amount in full, which is exactly why the allowance has \
         to be sized at amount + fee."
    );
    assert_eq!(
        env.tip_allowance(tip_id),
        Nat::from(0u8),
        "the reservation is spent exactly: amount plus one fee"
    );

    // Claiming twice pays once. The second attempt is indistinguishable from a
    // tip that never existed.
    assert_eq!(
        env.claim(claimer, tip_id, code),
        Err(TipError::NotFound),
        "a claimed tip cannot be claimed again"
    );
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));

    let history = env.my_tips(env.sender);
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].status, TipStatus::Claimed);
    assert_eq!(
        history[0].claimed_by,
        Some(claimer),
        "the sender learns who claimed, as the claim screen disclosed"
    );

    let as_update =
        env.pic_setup
            .update::<Result<Vec<MyTip>, TipError>>(env.sender, "get_my_tips", ());
    assert!(
        as_update
            .as_ref()
            .is_err_and(|e| e.contains("This method can only be called as a query.")),
        "History is read as a query only, got: {as_update:?}"
    );
}

#[test]
fn a_tip_with_a_claim_key_pays_only_the_principal_its_signature_names() {
    let env = setup_tips();
    let tip_id = "tip-keyed";
    let code = "claim-code-keyed";
    let key = env.reserve_keyed(tip_id, code, TIP_AMOUNT);

    let preview = env
        .public_tip(Principal::anonymous(), tip_id)
        .expect("an anonymous reader can see a live tip");
    assert_eq!(preview.claim_by_signature, Some(true));

    let claimer = Principal::self_authenticating("keyed-claimer");
    let request = signed_claim(&key, tip_id, claimer);
    let someone_else = Principal::self_authenticating("someone-else");
    let with_the_code = TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: code.to_string(),
        claim_signature: None,
    };

    // What the claimer sends is of no use to anyone else: the same signature from
    // another principal, and the code itself, are both refused like a wrong code.
    for (caller, request) in [
        (someone_else, &request),
        (someone_else, &with_the_code),
        (claimer, &with_the_code),
    ] {
        assert_eq!(env.details_with(caller, request), Err(TipError::NotFound));
        assert_eq!(env.claim_with(caller, request), Err(TipError::NotFound));
    }
    assert_eq!(env.balance(someone_else), Nat::from(0u64));

    let details = env
        .details_with(claimer, &request)
        .expect("the claimer sees the review with its own signature");
    assert_eq!(details.message, Some("thanks for the help".to_string()));

    let claim = env
        .claim_with(claimer, &request)
        .expect("the claimer's signature claims the tip");
    assert_eq!(claim.amount, Nat::from(TIP_AMOUNT));
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));

    let mine = env.my_tips(env.sender);
    assert_eq!(mine[0].status, TipStatus::Claimed);
    assert_eq!(mine[0].claimed_by, Some(claimer));
}

#[test]
fn a_claim_key_that_is_not_a_proper_key_is_refused_at_creation() {
    let env = setup_tips();
    let expires_at_ns = now_ns(&env.pic_setup) + ONE_HOUR_NS;
    let mut neutral_point = vec![0u8; 32];
    neutral_point[0] = 1;

    for (tip_id, key) in [
        ("tip-short-key", vec![7u8; 31]),
        ("tip-neutral-key", neutral_point),
    ] {
        assert_eq!(
            env.create_with_key(
                tip_id,
                "claim-code",
                TIP_AMOUNT,
                expires_at_ns,
                Some(ByteBuf::from(key)),
            ),
            Err(TipError::InvalidClaimCodeHash)
        );
    }
}

#[test]
fn every_unclaimable_tip_looks_the_same_from_outside() {
    let env = setup_tips();
    let stranger = Principal::self_authenticating("stranger");

    // Unknown id.
    assert_eq!(
        env.claim(stranger, "no-such-tip", "whatever"),
        Err(TipError::NotFound)
    );
    assert_eq!(
        env.public_tip(Principal::anonymous(), "no-such-tip"),
        Err(TipError::NotFound)
    );

    // A wrong claim code is refused, and — importantly — does not consume the
    // tip: the right code still works afterwards.
    let guessed = "tip-guessed";
    env.reserve(guessed, "the-real-code", TIP_AMOUNT);
    assert_eq!(
        env.claim(stranger, guessed, "not-the-code"),
        Err(TipError::NotFound),
        "a wrong code is indistinguishable from a missing tip"
    );
    assert_eq!(
        env.details(stranger, guessed, "not-the-code"),
        Err(TipError::NotFound),
        "and it does not reveal the message either"
    );
    assert!(env.claim(stranger, guessed, "the-real-code").is_ok());

    // Expiry: nothing is transferred, and History says so.
    let expiring = "tip-expiring";
    env.reserve(expiring, "code-expiring", TIP_AMOUNT);
    env.pic_setup.pic.advance_time(Duration::from_hours(2));
    let late = Principal::self_authenticating("late-claimer");
    assert_eq!(
        env.claim(late, expiring, "code-expiring"),
        Err(TipError::NotFound)
    );
    assert_eq!(
        env.balance(late),
        Nat::from(0u8),
        "an expired tip transfers nothing, to anyone"
    );
    let expired_row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == expiring)
        .expect("an expired tip stays in History");
    assert_eq!(expired_row.status, TipStatus::Expired);

    // Cancellation.
    let cancelled = "tip-cancelled";
    env.reserve(cancelled, "code-cancelled", TIP_AMOUNT);
    assert_eq!(env.cancel(env.sender, cancelled), Ok(()));
    assert_eq!(
        env.public_tip(Principal::anonymous(), cancelled),
        Err(TipError::NotFound)
    );
    assert_eq!(
        env.claim(stranger, cancelled, "code-cancelled"),
        Err(TipError::NotFound)
    );
    let cancelled_row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == cancelled)
        .expect("a cancelled tip stays in History");
    assert_eq!(cancelled_row.status, TipStatus::Cancelled);
}

#[test]
fn a_revoked_allowance_tells_the_claimer_and_leaves_the_tip_recoverable() {
    let env = setup_tips();
    let tip_id = "tip-uncovered";
    let code = "code-uncovered";
    let expires_at_ns = env.reserve(tip_id, code, TIP_AMOUNT);

    // The sender changes their mind at the ledger without telling us — the case
    // the whole "a tip is a reservation, not a guarantee" framing exists for.
    env.approve(tip_id, 0, None);

    let claimer = Principal::self_authenticating("unlucky-claimer");
    assert_eq!(
        env.claim(claimer, tip_id, code),
        Err(TipError::Uncovered),
        "the one failure a claimer is told the truth about"
    );
    assert_eq!(env.balance(claimer), Nat::from(0u8));

    // The failed claim did not consume the tip. It now reports `Failed` rather
    // than `Reserved` — a live state that says "somebody tried and the payout did
    // not go through", which is the one thing in History a sender can act on. The
    // re-approve below is what proves it is still live: the same link works again.
    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip is still on record");
    assert_eq!(row.status, TipStatus::Failed);

    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    assert!(
        env.claim(claimer, tip_id, code).is_ok(),
        "re-covering the tip makes the same link work again"
    );
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));
}

#[test]
fn a_tip_ends_at_its_third_refused_payout() {
    let env = setup_tips();
    let tip_id = "tip-refused";
    let code = "code-refused";
    let expires_at_ns = env.reserve(tip_id, code, TIP_AMOUNT);
    env.approve(tip_id, 0, None);
    let claimer = Principal::self_authenticating("refused-claimer");

    for refusal in 1..=MAX_FAILED_TIP_PAYOUTS {
        assert_eq!(
            env.claim(claimer, tip_id, code),
            Err(TipError::Uncovered),
            "refusal {refusal} tells the claimer why"
        );
        if refusal < MAX_FAILED_TIP_PAYOUTS {
            assert!(
                env.public_tip(claimer, tip_id).is_ok(),
                "the link still works after refusal {refusal}"
            );
        }
    }

    // Covered again, the link still no longer pays.
    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    assert_eq!(env.public_tip(claimer, tip_id), Err(TipError::NotFound));
    assert_eq!(env.claim(claimer, tip_id, code), Err(TipError::NotFound));
    assert_eq!(env.balance(claimer), Nat::from(0u8));
    assert_eq!(
        env.cancel(env.sender, tip_id),
        Err(TipError::NotCancellable),
        "it ended the way an expired tip does"
    );

    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip stays in History");
    assert_eq!(row.status, TipStatus::Expired);
    assert!(
        row.expires_at_ns < expires_at_ns,
        "it ended before its deadline"
    );
    assert_eq!(
        row.last_claim_failure.map(|failure| failure.reason),
        Some(TipClaimFailureReason::Uncovered),
        "History keeps why"
    );
}

#[test]
fn a_payout_with_no_answer_does_not_count_toward_ending_a_tip() {
    let env = setup_tips();
    let tip_id = "tip-refused-then-unanswered";
    let code = "code-refused-then-unanswered";
    let expires_at_ns = env.reserve(tip_id, code, TIP_AMOUNT);
    let claimer = Principal::self_authenticating("refused-then-unanswered-claimer");

    env.approve(tip_id, 0, None);
    for _ in 1..MAX_FAILED_TIP_PAYOUTS {
        assert_eq!(env.claim(claimer, tip_id, code), Err(TipError::Uncovered));
    }
    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));

    // The next payout lands, but its answer misses the deadline, as in
    // `a_payout_past_its_deadline_holds_the_claim_and_pays_exactly_once`.
    let request = encode_one(TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: code.to_string(),
        claim_signature: None,
    })
    .expect("the claim request encodes");
    let claim = env
        .pic_setup
        .pic
        .submit_call(env.pic_setup.canister_id(), claimer, "claim_tip", request)
        .expect("claim_tip should be accepted");
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));
    let reply = env
        .pic_setup
        .pic
        .await_call(claim)
        .expect("claim_tip should return rather than trap");
    let result: Result<TipClaim, TipError> = decode_one(&reply).expect("the claim result decodes");
    assert!(
        matches!(result, Err(TipError::TransferFailed { .. })),
        "the outcome is unknown: {result:?}"
    );
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));

    // Had it counted, the tip would have ended and this retry would find nothing.
    env.pic_setup
        .pic
        .advance_time(Duration::from_secs(5 * 60 + 1));
    // Another account holding the link cannot claim in between, so no refusal
    // of its own can follow the payout with no answer and end the tip.
    let other = Principal::self_authenticating("refused-then-unanswered-other");
    assert_eq!(env.claim(other, tip_id, code), Err(TipError::NotFound));
    assert!(
        env.claim(claimer, tip_id, code).is_ok(),
        "the retry is told the payout happened"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "paid exactly once"
    );
    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip is on record");
    assert_eq!(row.status, TipStatus::Claimed);
}

#[test]
fn failed_retries_of_a_payout_with_no_answer_do_not_end_the_tip() {
    let env = setup_tips();
    let tip_id = "tip-unanswered-retries";
    let code = "code-unanswered-retries";
    let claimer = Principal::self_authenticating("unanswered-retries-claimer");
    env.reserve(tip_id, code, TIP_AMOUNT);

    // A payout lands, but its answer misses the deadline.
    let claim = env
        .pic_setup
        .pic
        .submit_call(
            env.pic_setup.canister_id(),
            claimer,
            "claim_tip",
            encode_one(TipClaimRequest {
                tip_id: tip_id.to_string(),
                claim_code: code.to_string(),
                claim_signature: None,
            })
            .unwrap(),
        )
        .expect("claim_tip should be accepted");
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));
    let result: Result<TipClaim, TipError> =
        decode_one(&env.pic_setup.pic.await_call(claim).unwrap()).unwrap();
    assert!(
        matches!(result, Err(TipError::TransferFailed { .. })),
        "the outcome is unknown: {result:?}"
    );

    // Past the in-flight window, as many retries as would end a tip fail while
    // the ledger is stopped.
    env.pic_setup
        .pic
        .advance_time(Duration::from_secs(5 * 60 + 1));
    env.pic_setup
        .pic
        .stop_canister(env.ledger, None)
        .expect("the ledger stops");
    for retry in 1..=MAX_FAILED_TIP_PAYOUTS {
        assert!(
            matches!(
                env.claim(claimer, tip_id, code),
                Err(TipError::TransferFailed { .. })
            ),
            "retry {retry} fails"
        );
    }
    env.pic_setup
        .pic
        .start_canister(env.ledger, None)
        .expect("the ledger starts again");

    // The tip did not end, so the next retry gets the payout that landed.
    assert!(
        env.claim(claimer, tip_id, code).is_ok(),
        "the retry is told the payout happened"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "paid exactly once"
    );
    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip is on record");
    assert_eq!(row.status, TipStatus::Claimed);
}

#[test]
fn only_the_sender_can_cancel_and_only_a_principal_can_claim() {
    let env = setup_tips();
    let tip_id = "tip-guards";
    let code = "code-guards";
    env.reserve(tip_id, code, TIP_AMOUNT);

    let someone_else = Principal::self_authenticating("not-the-sender");
    env.pic_setup.ensure_user_profile(someone_else);
    assert_eq!(
        env.cancel(someone_else, tip_id),
        Err(TipError::NotYourTip),
        "a tip is only its sender's to cancel"
    );

    // An anonymous caller has nowhere to receive tokens, so the guard rejects
    // the call outright rather than returning a `TipError`.
    assert!(
        env.pic_setup
            .update::<Result<TipClaim, TipError>>(
                Principal::anonymous(),
                "claim_tip",
                TipClaimRequest {
                    tip_id: tip_id.to_string(),
                    claim_code: code.to_string(),
                    claim_signature: None,
                },
            )
            .is_err(),
        "claiming anonymously is rejected by the guard"
    );

    // Reading the tip anonymously, however, is the whole point.
    assert!(env.public_tip(Principal::anonymous(), tip_id).is_ok());
}

#[test]
fn a_tip_below_one_ledger_fee_is_refused() {
    let env = setup_tips();
    let tip_id = "tip-dust";
    let expires_at_ns = now_ns(&env.pic_setup) + ONE_HOUR_NS;
    env.approve(tip_id, TRANSFER_FEE * 10, Some(expires_at_ns));

    assert_eq!(
        env.create(tip_id, "code-dust", TRANSFER_FEE - 1, expires_at_ns),
        Err(TipError::AmountTooSmall),
        "a tip that cannot cover the cost of moving it is spam by construction"
    );
}

#[test]
fn a_tip_without_a_covering_allowance_is_refused_at_creation() {
    let env = setup_tips();
    let tip_id = "tip-underfunded";
    let expires_at_ns = now_ns(&env.pic_setup) + ONE_HOUR_NS;

    // One fee short of what the payout needs.
    env.approve(tip_id, TIP_AMOUNT, Some(expires_at_ns));
    assert_eq!(
        env.create(tip_id, "code-underfunded", TIP_AMOUNT, expires_at_ns),
        Err(TipError::Uncovered),
        "the allowance must cover the amount plus the fee the ledger draws from it"
    );

    // And a reservation that lapses before the tip does is refused too: it would
    // advertise a deadline the ledger will not honour.
    let short_lived = "tip-short-allowance";
    env.approve(
        short_lived,
        TIP_AMOUNT + TRANSFER_FEE,
        Some(expires_at_ns - ONE_HOUR_NS / 2),
    );
    assert_eq!(
        env.create(short_lived, "code-short", TIP_AMOUNT, expires_at_ns),
        Err(TipError::InvalidExpiry)
    );
}

#[test]
fn an_amount_no_allowance_can_cover_is_refused_before_any_ledger_call() {
    let env = setup_tips();
    // Not a canister: asking it anything ends in `TransferFailed`, so `Uncovered`
    // shows the width check answered before a ledger was called.
    let no_ledger = Principal::from_slice(&[0xab; 10]);
    let wider_than_256_bits = Nat::from(u128::MAX) * Nat::from(u128::MAX) * Nat::from(2u8);

    let result = env
        .pic_setup
        .update::<Result<(), TipError>>(
            env.sender,
            "create_tip",
            CreateTipRequest {
                tip_id: "tip-too-wide".to_string(),
                ledger_canister_id: no_ledger,
                amount: wider_than_256_bits,
                expires_at_ns: now_ns(&env.pic_setup) + ONE_HOUR_NS,
                message: None,
                claim_code_hash: claim_code_hash("code-too-wide"),
                ii_delegation_chain: env.chain_of(env.sender),
                claim_public_key: None,
            },
        )
        .expect("create_tip should reach the handler");

    assert_eq!(result, Err(TipError::Uncovered));
    assert!(
        env.my_tips(env.sender).is_empty(),
        "a refused tip leaves nothing stored"
    );
}

#[test]
fn a_stored_claim_code_is_readable_only_by_the_sender_who_stored_it() {
    // The recovery store exists so a sender can get back to their own link. It
    // must not become a way to read anybody else's: `EncryptedMaps` keys every
    // map by its owner, and this pins that the isolation actually holds through
    // the endpoints rather than only in the library.
    let env = setup_tips();
    let tip_id = "tip-secret";
    env.reserve(tip_id, "claim-code-secret", TIP_AMOUNT);

    // Opaque bytes as far as the canister is concerned — in production this is
    // AES-GCM ciphertext under a vetKey only the sender can derive.
    let ciphertext = ByteBuf::from(vec![7u8; 48]);

    let stored: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: tip_id.to_string(),
                encrypted_claim_code: ciphertext.clone(),
            },
        )
        .expect("storing an encrypted claim code should succeed");
    assert!(matches!(stored, SetTipSecretResult::Ok));

    // The sender reads back exactly what they wrote.
    let mine: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id.to_string())
        .expect("the sender may read their own secret");
    assert_eq!(
        mine,
        GetTipSecretResult::Ok(Some(ciphertext)),
        "a sender must get their own ciphertext back verbatim"
    );

    // Anyone else asking for the same tip id sees an empty map of their own —
    // not the sender's ciphertext, and not an error that would confirm one
    // exists.
    let stranger = Principal::self_authenticating("tip-stranger");
    env.pic_setup.ensure_user_profile(stranger);
    let theirs: GetTipSecretResult = env
        .pic_setup
        .query(stranger, "get_tip_secret", tip_id.to_string())
        .expect("the query itself is allowed for any registered user");
    assert_eq!(
        theirs,
        GetTipSecretResult::Ok(None),
        "another principal must never see the sender's stored claim code"
    );
}

#[test]
fn cancelling_a_tip_drops_its_recoverable_claim_code() {
    // Once cancelled the link is worthless, so the recoverable copy should not
    // outlive it.
    let env = setup_tips();
    let tip_id = "tip-cancel-secret";
    env.reserve(tip_id, "claim-code-cancel", TIP_AMOUNT);

    let _: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: tip_id.to_string(),
                encrypted_claim_code: ByteBuf::from(vec![9u8; 32]),
            },
        )
        .expect("storing should succeed");

    let cancelled: CancelTipResult = env
        .pic_setup
        .update(env.sender, "cancel_tip", tip_id.to_string())
        .expect("the sender may cancel their own tip");
    assert!(matches!(cancelled, CancelTipResult::Ok(())));

    let after: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id.to_string())
        .expect("the query still answers");
    assert_eq!(
        after,
        GetTipSecretResult::Ok(None),
        "cancelling must drop the stored claim code"
    );
}

#[test]
fn a_cleanup_right_after_an_upgrade_still_drops_the_stored_claim_code() {
    // The claim-code store opens lazily, and its heap handle does not survive an
    // upgrade while its stable memory does. Here the cancel is the first call
    // after the upgrade that touches the store, so it has to reopen it rather
    // than find nothing open and skip the delete. Cancel stands in for every
    // cleanup path: create, claim and the hourly sweep go through the same helper.
    let env = setup_tips();
    let tip_id = "tip-upgrade-secret";

    // Long enough to outlive the time the upgrade helper advances.
    let expires_at_ns = now_ns(&env.pic_setup) + 48 * ONE_HOUR_NS;
    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    assert_eq!(
        env.create(
            tip_id,
            "claim-code-upgrade-secret",
            TIP_AMOUNT,
            expires_at_ns
        ),
        Ok(())
    );

    let _: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: tip_id.to_string(),
                encrypted_claim_code: ByteBuf::from(vec![5u8; 32]),
            },
        )
        .expect("storing should succeed");

    env.pic_setup
        .upgrade_latest_wasm(None)
        .expect("upgrade should succeed");

    assert_eq!(env.cancel(env.sender, tip_id), Ok(()));

    let after: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id.to_string())
        .expect("the query still answers");
    assert_eq!(
        after,
        GetTipSecretResult::Ok(None),
        "the first cleanup after an upgrade must still drop the stored claim code"
    );
}

#[test]
fn claiming_a_tip_drops_its_recoverable_claim_code() {
    // A spent link has nothing left to recover, so its stored copy should go with
    // it. This is the case that used to leak: removal was addressed to whoever was
    // calling, and a claim runs as the *recipient*, so the delete looked in the
    // claimer's own (empty) map and silently succeeded while the sender's entry
    // stayed put.
    let env = setup_tips();
    let tip_id = "tip-claim-secret";
    let code = "claim-code-claimed";
    env.reserve(tip_id, code, TIP_AMOUNT);

    let _: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: tip_id.to_string(),
                encrypted_claim_code: ByteBuf::from(vec![7u8; 32]),
            },
        )
        .expect("storing should succeed");

    // Asserted before the claim so a regression cannot pass by never having
    // stored anything in the first place.
    let before: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id.to_string())
        .expect("the query answers");
    assert!(
        matches!(before, GetTipSecretResult::Ok(Some(_))),
        "the claim code should be stored before the claim"
    );

    let claimer = Principal::self_authenticating("claims-and-clears");
    env.claim(claimer, tip_id, code)
        .expect("the claim succeeds");

    let after: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id.to_string())
        .expect("the query still answers");
    assert_eq!(
        after,
        GetTipSecretResult::Ok(None),
        "a claimed tip must drop the stored claim code"
    );
}

#[test]
fn a_swept_tip_drops_its_recoverable_claim_code() {
    // The retention sweep removes the tip's record; without this its ciphertext
    // stayed behind forever, pointed at by nothing. The sweep runs as the
    // canister on a timer, which is the other reason removal cannot be scoped to
    // the caller.
    let env = setup_tips();
    let tip_id = "tip-swept-secret";
    env.reserve(tip_id, "claim-code-swept", TIP_AMOUNT);

    let _: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: tip_id.to_string(),
                encrypted_claim_code: ByteBuf::from(vec![5u8; 32]),
            },
        )
        .expect("storing should succeed");

    // Past the one-hour expiry, then past the 30-day retention window, then far
    // enough again for the hourly housekeeping timer to come round.
    env.pic_setup
        .pic
        .advance_time(Duration::from_hours(31 * 24));
    for _ in 0..20 {
        env.pic_setup.pic.tick();
    }

    let after: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id.to_string())
        .expect("the query still answers");
    assert_eq!(
        after,
        GetTipSecretResult::Ok(None),
        "a swept tip must drop the stored claim code"
    );
}

#[test]
fn storing_claim_codes_is_rate_limited() {
    // `set_tip_secret` writes to stable memory, so a loop rewriting the code of
    // one tip is held back after the per-caller minute's worth.
    let env = setup_tips();
    let tip_id = "tip-rewritten-code";
    env.reserve(tip_id, "claim-code-rewritten", TIP_AMOUNT);

    let mut stored = 0;
    let mut limited = false;
    for _ in 0..40u32 {
        let result: SetTipSecretResult = env
            .pic_setup
            .update(
                env.sender,
                "set_tip_secret",
                SetTipSecretRequest {
                    tip_id: tip_id.to_string(),
                    encrypted_claim_code: ByteBuf::from(vec![1u8; 32]),
                },
            )
            .expect("the endpoint answers");

        match result {
            SetTipSecretResult::Ok => stored += 1,
            SetTipSecretResult::Err(TipError::RateLimited(_)) => {
                limited = true;
                break;
            }
            other @ SetTipSecretResult::Err(_) => {
                panic!("a code for the sender's own tip is stored: {other:?}")
            }
        }
    }

    assert!(limited, "rewriting a code without limit is held back");
    assert_eq!(stored, 20, "after the per-caller minute's worth");
}

#[test]
fn a_claim_code_is_stored_only_for_the_callers_own_tip() {
    // Each stored code belongs to one of the caller's tips and goes with it, so
    // the store holds no more codes than there are tips.
    let env = setup_tips();
    let tip_id = "tip-own-code";
    env.reserve(tip_id, "claim-code-own", TIP_AMOUNT);

    let store = |caller: Principal, tip_id: &str| -> SetTipSecretResult {
        env.pic_setup
            .update(
                caller,
                "set_tip_secret",
                SetTipSecretRequest {
                    tip_id: tip_id.to_string(),
                    encrypted_claim_code: ByteBuf::from(vec![3u8; 32]),
                },
            )
            .expect("set_tip_secret should reach the handler")
    };
    let read = |caller: Principal, tip_id: &str| -> GetTipSecretResult {
        env.pic_setup
            .query(caller, "get_tip_secret", tip_id.to_string())
            .expect("get_tip_secret should reach the handler")
    };

    assert_eq!(
        store(env.sender, "no-such-tip"),
        SetTipSecretResult::Err(TipError::NotFound)
    );
    assert_eq!(
        read(env.sender, "no-such-tip"),
        GetTipSecretResult::Ok(None)
    );

    let stranger = Principal::self_authenticating("tip-code-stranger");
    env.pic_setup.ensure_user_profile(stranger);
    assert_eq!(
        store(stranger, tip_id),
        SetTipSecretResult::Err(TipError::NotYourTip)
    );
    assert_eq!(read(stranger, tip_id), GetTipSecretResult::Ok(None));

    assert_eq!(store(env.sender, tip_id), SetTipSecretResult::Ok);
}

#[test]
fn wrong_codes_from_many_principals_leave_the_claim_open() {
    // A wrong code is turned down from state alone, and a code cannot be guessed,
    // so claims share no budget between callers: a minute of wrong codes from 300
    // principals leaves the holder of the right one free to claim.
    let env = setup_tips();
    let tip_id = "tip-many-wrong-codes";
    let claim_code = "claim-code-right";
    env.reserve(tip_id, claim_code, TIP_AMOUNT);

    let wrong: Vec<RawMessageId> = (0..300u32)
        .map(|i| {
            env.pic_setup
                .pic
                .submit_call(
                    env.pic_setup.canister_id(),
                    Principal::self_authenticating(format!("wrong-code-{i}")),
                    "claim_tip",
                    encode_one(TipClaimRequest {
                        tip_id: tip_id.to_string(),
                        claim_code: format!("wrong-code-{i}"),
                        claim_signature: None,
                    })
                    .unwrap(),
                )
                .expect("claim_tip should be accepted")
        })
        .collect();
    for message in wrong {
        let reply = env.pic_setup.pic.await_call(message).unwrap();
        assert_eq!(
            decode_one::<Result<TipClaim, TipError>>(&reply).unwrap(),
            Err(TipError::NotFound)
        );
    }

    let claimer = Principal::self_authenticating("holds-the-right-code");
    env.claim(claimer, tip_id, claim_code)
        .expect("the claim is paid");
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));
}

#[test]
fn a_senders_failed_payouts_stop_reaching_the_ledger_once_their_budget_is_used() {
    // A refused payout puts the tip back, so its code could keep the ledger
    // called from any number of principals. Each payout that does not pay out is
    // charged to the tip's sender instead: once that budget is used up, claims of
    // the sender's tips stop before the ledger, while another sender's tip still
    // pays, and an hour on the budget is back.
    let env = setup_tips();
    let claim_code = "claim-code-failing-payouts";
    // Live past the hour the budget runs for.
    let expires_at_ns = now_ns(&env.pic_setup) + 2 * ONE_HOUR_NS;
    // The budget is the sender's across all of their tips. The failures are
    // spread so that no tip reaches the refusals that end it
    // (`MAX_FAILED_TIP_PAYOUTS`), with one tip more for the last payout the
    // budget allows.
    let per_tip = u32::from(MAX_FAILED_TIP_PAYOUTS - 1);
    let tips: Vec<String> = (0..=MAX_FAILED_TIP_PAYOUTS_PER_SENDER / per_tip)
        .map(|i| format!("tip-failing-payouts-{i}"))
        .collect();
    for tip in &tips {
        env.approve(tip, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
        assert_eq!(
            env.create(tip, claim_code, TIP_AMOUNT, expires_at_ns),
            Ok(())
        );
        env.approve(tip, 0, None);
    }
    let tip_id = tips[0].as_str();

    // Each from a principal of its own, so no claimer's own limit holds them back.
    for i in 0..MAX_FAILED_TIP_PAYOUTS_PER_SENDER - 1 {
        let claimer = Principal::self_authenticating(format!("failing-payout-{i}"));
        let tip = &tips[usize::try_from(i / per_tip).unwrap()];
        assert_eq!(
            env.claim(claimer, tip, claim_code),
            Err(TipError::Uncovered),
            "a payout within the sender's budget reaches the ledger"
        );
    }

    // The last payout the budget allows, and a claim of another tip started
    // together with it: the first one in is charged before its ledger call, so
    // the other finds the budget used up.
    let last = tips.len() - 1;
    let together = [
        (&tips[last - 1], "failing-payout-last"),
        (&tips[last], "failing-payout-together"),
    ]
    .map(|(tip, claimer)| {
        env.submit_claim(Principal::self_authenticating(claimer), tip, claim_code)
    });
    let mut answers: Vec<Result<TipClaim, TipError>> = together
        .into_iter()
        .map(|claim| decode_one(&env.pic_setup.pic.await_call(claim).unwrap()).unwrap())
        .collect();
    answers.sort_by_key(|answer| matches!(answer, Err(TipError::RateLimited(_))));
    assert!(
        matches!(
            answers.as_slice(),
            [Err(TipError::Uncovered), Err(TipError::RateLimited(_))]
        ),
        "one reaches the ledger and the other does not: {answers:?}"
    );

    // Covered again, the tip would pay at once, so a claim turned away now made
    // no ledger call.
    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    let claimer = Principal::self_authenticating("claims-past-the-budget");
    assert_eq!(
        env.claim(claimer, tip_id, claim_code),
        Err(TipError::RateLimited(RateLimitError {
            max_calls: MAX_FAILED_TIP_PAYOUTS_PER_SENDER,
            window_ns: ONE_HOUR_NS,
            caller: claimer,
        })),
        "the sender's budget is used up, and the claimer is the one named"
    );
    assert_eq!(env.balance(claimer), Nat::from(0u8));

    // Another sender's tip is not held back.
    let other_sender = env.ii_sender("tip-sender-whose-payouts-pay");
    let paying_ledger = scripted_ledger::deploy(
        &env.pic_setup.pic,
        Answer::Bytes(encode_one(Nat::from(TRANSFER_FEE)).unwrap()),
        Answer::Bytes(
            encode_one(Allowance {
                allowance: Nat::from(TIP_AMOUNT + TRANSFER_FEE),
                expires_at: None,
            })
            .unwrap(),
        ),
        Answer::Bytes(encode_one(Ok::<Nat, TransferFromError>(Nat::from(7u64))).unwrap()),
    );
    let other_tip = "tip-of-a-sender-whose-payouts-pay";
    let created = env
        .pic_setup
        .pic
        .await_call(env.submit_create_on(paying_ledger, other_sender, other_tip))
        .unwrap();
    assert_eq!(
        decode_one::<Result<(), TipError>>(&created).unwrap(),
        Ok(())
    );
    let paid = env
        .claim(claimer, other_tip, other_tip)
        .expect("a tip of another sender still pays");
    assert_eq!(paid.block_index, Nat::from(7u64));

    // An hour on, the sender's budget is back and the tip pays.
    env.pic_setup
        .pic
        .advance_time(Duration::from_nanos(ONE_HOUR_NS + 1));
    env.claim(claimer, tip_id, claim_code)
        .expect("the budget is back an hour on");
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));
}

#[test]
fn a_long_tip_id_can_still_recover_its_link() {
    // `MAX_TIP_ID_BYTES` is 64 and the secrets map key is a `Blob<32>`, so the
    // raw bytes made ids of 33-64 a silent dead zone: creatable, claimable and
    // cancellable, but the recovery secret could never be stored or read. The
    // sender would only find out when the link they wanted back was not there.
    let env = setup_tips();
    let tip_id = "a".repeat(48);
    let claim_code = "code-long-id";

    env.reserve(&tip_id, claim_code, TIP_AMOUNT);

    let ciphertext = ByteBuf::from(vec![9u8; 32]);
    let stored: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: tip_id.clone(),
                encrypted_claim_code: ciphertext.clone(),
            },
        )
        .expect("set_tip_secret should reach the handler");

    assert!(matches!(stored, SetTipSecretResult::Ok));

    let read: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", tip_id)
        .expect("get_tip_secret should reach the handler");

    assert_eq!(read, GetTipSecretResult::Ok(Some(ciphertext)));
}

#[test]
fn an_expired_tip_cannot_be_rewritten_as_cancelled() {
    // It lapsed. Calling that a cancellation puts something in the sender's
    // history they did not do, and the allowance expired with it either way.
    let env = setup_tips();
    let tip_id = "tip-lapsed";
    let expires_at_ns = now_ns(&env.pic_setup) + ONE_HOUR_NS;

    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    assert_eq!(
        env.create(tip_id, "code-lapsed", TIP_AMOUNT, expires_at_ns),
        Ok(())
    );

    env.pic_setup
        .pic
        .advance_time(Duration::from_secs(60 * 60 + 1));
    env.pic_setup.pic.tick();

    assert_eq!(
        env.cancel(env.sender, tip_id),
        Err(TipError::NotCancellable)
    );

    let tips = env.my_tips(env.sender);

    assert_eq!(
        tips[0].status,
        TipStatus::Expired,
        "and it still reads as expired"
    );
}

#[test]
fn the_secrets_store_refuses_an_empty_tip_id() {
    // The store had its own length check rather than going through
    // `validate_tip_id`, so it matched on the upper bound and diverged on the
    // lower one: an empty id was accepted. That key matches no tip, so claim,
    // cancel and prune — all of which clean up by tip id — could never remove
    // what was written under it.
    let env = setup_tips();

    let stored: SetTipSecretResult = env
        .pic_setup
        .update(
            env.sender,
            "set_tip_secret",
            SetTipSecretRequest {
                tip_id: String::new(),
                encrypted_claim_code: ByteBuf::from(vec![7u8; 48]),
            },
        )
        .expect("set_tip_secret should reach the handler");

    assert_eq!(stored, SetTipSecretResult::Err(TipError::InvalidTipId));

    let read: GetTipSecretResult = env
        .pic_setup
        .query(env.sender, "get_tip_secret", String::new())
        .expect("get_tip_secret should reach the handler");

    assert_eq!(read, GetTipSecretResult::Err(TipError::InvalidTipId));
}

#[test]
fn a_tip_survives_an_upgrade_and_pays_once() {
    // Tips live in stable memory regions of their own, and those regions were
    // renumbered late (main had taken `MemoryId::new(20)` for contact images
    // while this branch was away). Nothing until now upgraded the canister with
    // a tip in it, so "the records are still there and still mean the same
    // thing afterwards" was an assumption. An upgrade that silently reopened a
    // region as the wrong structure would show up here as a tip that vanished,
    // or one that paid twice.
    let env = setup_tips();
    let tip_id = "tip-upgrade";
    let claim_code = "code-upgrade";
    let claimer = Principal::self_authenticating("tip-claimer-upgrade");

    // Long enough to outlive the time the upgrade helper advances to dodge
    // cycle throttling, which is far more than a tip normally sees.
    let expires_at_ns = now_ns(&env.pic_setup) + 48 * ONE_HOUR_NS;
    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    assert_eq!(
        env.create(tip_id, claim_code, TIP_AMOUNT, expires_at_ns),
        Ok(())
    );

    // A claim is submitted but deliberately not awaited: after one round the
    // canister has written `Claiming` and handed the transfer to the ledger, so
    // the upgrade below lands on a canister mid-way through a payout.
    //
    // Whether the upgrade lands *before* or *after* the ledger's reply is up to
    // the scheduler, and both happen — locally the claim tends to complete
    // first; on CI the upgrade gets in between and destroys the callback, so the
    // claim call comes back as a trap. Nothing below depends on which, because
    // the guarantee does not: the record is committed before the await, the
    // allowance is the source of truth for whether the money moved, and neither
    // outcome may pay twice.
    let in_flight = env
        .pic_setup
        .pic
        .submit_call(
            env.pic_setup.canister_id(),
            claimer,
            "claim_tip",
            encode_one(TipClaimRequest {
                tip_id: tip_id.to_string(),
                claim_code: claim_code.to_string(),
                claim_signature: None,
            })
            .unwrap(),
        )
        .expect("claim_tip should be accepted");

    env.pic_setup.pic.tick();

    env.pic_setup
        .upgrade_latest_wasm(None)
        .expect("upgrade should succeed with a claim outstanding");

    // Answered or trapped, both are fine. A lost callback is exactly the case
    // the `Claiming` state and its timeout exist for.
    let _ = env.pic_setup.pic.await_call(in_flight);

    // Whatever happened to the call, at most one payout may have occurred.
    let tip_amount = Nat::from(TIP_AMOUNT);
    let paid_immediately = env.balance(claimer);

    assert!(
        paid_immediately <= tip_amount,
        "a claim across an upgrade paid more than the tip: {paid_immediately}"
    );

    // The record survived the upgrade as itself. This is the half that was never
    // measured: tips took stable memory regions of their own and those regions
    // were renumbered late, and a region reopened as the wrong structure decodes
    // into plausible rubbish rather than failing outright — so the amount and the
    // deadline are checked, not just that a row came back.
    let tips = env.my_tips(env.sender);

    assert_eq!(tips.len(), 1, "the tip survived the upgrade");
    assert_eq!(tips[0].tip_id, tip_id);
    assert_eq!(tips[0].amount, tip_amount);
    assert_eq!(tips[0].expires_at_ns, expires_at_ns);

    // The upgrade helper advances time past the ledger's deduplication window. A
    // tip left in `Claiming` by a lost callback is retried by its claimer then,
    // as a new transaction: it pays if the first payout never landed, and is
    // refused for the used-up allowance if it did. A claimed tip is not claimable.
    let retry = env.claim(claimer, tip_id, claim_code);
    assert!(
        matches!(retry, Ok(_) | Err(TipError::NotFound | TipError::Uncovered)),
        "{retry:?}"
    );

    // Whichever side of the ledger reply the upgrade landed on, the claimer is
    // paid exactly once.
    let paid = env.balance(claimer);
    let left = env.tip_allowance(tip_id);
    assert!(
        paid == tip_amount && left == 0u64,
        "paid exactly once: paid {paid}, allowance left {left}"
    );
}

#[test]
fn the_ledger_deduplicates_a_repeated_payout_inside_its_window_and_refuses_a_stale_one() {
    // The assumptions the payout's `created_at_time` rests on, put to the real
    // ledger rather than taken on trust: an identical repeat is answered with the
    // block of the original instead of paying again, that still holds past the
    // point `TIP_PAYOUT_DEDUP_WINDOW_NS` renews the stamp, and a stamp older than
    // the ledger's window is refused outright. Called as a plain spender, since
    // the ledger neither knows nor cares that the caller is the backend.
    let env = setup_tips();
    let pic = &env.pic_setup.pic;
    let spender = Principal::self_authenticating("dedup-spender");
    let claimer = Principal::self_authenticating("dedup-claimer");

    icrc1_ledger::approve(
        pic,
        env.ledger,
        env.sender,
        icrc1_ledger::account_owner(spender),
        3 * (TIP_AMOUNT + TRANSFER_FEE),
        None,
    )
    .expect("approve should succeed");

    let payout = |created_at_time: u64| icrc1_ledger::TransferFromArgs {
        spender_subaccount: None,
        from: icrc1_ledger::account_owner(env.sender),
        to: icrc1_ledger::account_owner(claimer),
        amount: Nat::from(TIP_AMOUNT),
        fee: None,
        memo: None,
        created_at_time: Some(created_at_time),
    };

    let stamp = now_ns(&env.pic_setup);
    let block = icrc1_ledger::transfer_from(pic, env.ledger, spender, payout(stamp))
        .expect("the first payout executes");

    assert_eq!(
        icrc1_ledger::transfer_from(pic, env.ledger, spender, payout(stamp)),
        Err(icrc1_ledger::TransferFromError::Duplicate {
            duplicate_of: block.clone()
        }),
        "an identical repeat is the same transaction: answered with the original block, not paid again"
    );
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));

    // `TIP_PAYOUT_DEDUP_WINDOW_NS` is 23 hours. The ledger must still recognise
    // the stamp at that age, or renewing there would give up deduplication the
    // ledger was still offering.
    pic.advance_time(Duration::from_nanos(TIP_PAYOUT_DEDUP_WINDOW_NS));
    assert_eq!(
        icrc1_ledger::transfer_from(pic, env.ledger, spender, payout(stamp)),
        Err(icrc1_ledger::TransferFromError::Duplicate {
            duplicate_of: block
        }),
        "still inside the ledger's window at the age the stamp is renewed"
    );

    // And well past a day, it is refused rather than recognised.
    pic.advance_time(Duration::from_hours(2));
    assert_eq!(
        icrc1_ledger::transfer_from(pic, env.ledger, spender, payout(stamp)),
        Err(icrc1_ledger::TransferFromError::TooOld),
        "outside the window the ledger can no longer say what became of it"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "and none of the repeats paid"
    );

    // A stamp ahead of the ledger's clock writes nothing, so the very same
    // transaction is fine to send again once that clock arrives.
    let ahead = now_ns(&env.pic_setup) + ONE_HOUR_NS;
    assert!(matches!(
        icrc1_ledger::transfer_from(pic, env.ledger, spender, payout(ahead)),
        Err(icrc1_ledger::TransferFromError::CreatedInFuture { .. })
    ));
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));
}

#[test]
fn a_claim_whose_answer_was_lost_is_paid_not_refused_when_it_is_retried() {
    // The case this whole change exists for. A payout is in flight, the backend
    // is upgraded under it, and the ledger's reply has nowhere to land: the
    // money moved, and the backend has no record that it did. The retry must find
    // the payout the ledger already made and say so, rather than meet a spent
    // allowance and tell the claimer the tip is gone while the money sits in
    // their account.
    let env = setup_tips();
    let tip_id = "tip-lost-answer";
    let code = "code-lost-answer";
    let claimer = Principal::self_authenticating("lost-answer-claimer");
    env.reserve(tip_id, code, TIP_AMOUNT);

    let in_flight = env
        .pic_setup
        .pic
        .submit_call(
            env.pic_setup.canister_id(),
            claimer,
            "claim_tip",
            encode_one(TipClaimRequest {
                tip_id: tip_id.to_string(),
                claim_code: code.to_string(),
                claim_signature: None,
            })
            .unwrap(),
        )
        .expect("claim_tip should be accepted");

    // One round: the backend has written `Claiming` — stamp included — and handed
    // the payout to the ledger, which has not run it yet.
    env.pic_setup.pic.tick();

    // The upgrade goes in alongside the payout rather than after it, so the
    // ledger's reply arrives at a canister that has just been replaced and has
    // nothing to receive it. The real backend is then put back without moving the
    // clock: the retry has to find the stamp the first attempt pinned, and a
    // day-old stamp is renewed by design.
    let upgrade = env.pic_setup.submit_upgrade_to_empty_module();
    env.pic_setup
        .pic
        .await_call(upgrade)
        .expect("the upgrade succeeds with a payout in flight");
    let _ = env.pic_setup.pic.await_call(in_flight);
    env.pic_setup
        .restore_latest_wasm_in_place()
        .expect("the backend comes back with its state");

    // The preconditions, stated so that a change in how pocket-ic schedules
    // rounds fails here rather than passing for the wrong reason.
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "the payout landed at the ledger"
    );
    let before = env.my_tips(env.sender);
    assert_eq!(
        before[0].status,
        TipStatus::Reserved,
        "but the backend never recorded it: the answer was lost"
    );
    let blocks_before = icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger);

    env.pic_setup
        .pic
        .advance_time(Duration::from_nanos(TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS + 1));
    let claim = env
        .claim(claimer, tip_id, code)
        .expect("the retry is told the payout happened, not that the tip is gone");

    assert_eq!(claim.amount, Nat::from(TIP_AMOUNT));
    assert_eq!(
        claim.block_index,
        Nat::from(blocks_before - 1),
        "and it carries the block the first attempt wrote — the last one on the ledger — not a new one"
    );
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before,
        "the retry wrote no block of its own"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "paid exactly once"
    );
    assert_eq!(env.tip_allowance(tip_id), Nat::from(0u8));

    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip is on record");
    assert_eq!(
        row.status,
        TipStatus::Claimed,
        "History says claimed, not that the reservation was revoked"
    );
    assert_eq!(row.claimed_by, Some(claimer));
}

/// The payout deadline, end to end.
///
/// Nothing here is a slow ledger: this ledger answers as soon as it is asked.
/// What produces the deadline is the round the exchange falls into.
/// `submit_call` holds the claim between rounds, so time can move past the
/// call's deadline while the transfer is in flight, and the system then answers
/// the backend with `SysUnknown` — the one outcome that says nothing about
/// whether the payout happened.
///
/// It happened. That is the case the hold exists for: the ledger executed the
/// transfer and only the reply missed the deadline, so a record released as
/// failed here would contradict the ledger, and a tip cancelled on the strength
/// of it would be cancelled after it had paid.
#[test]
fn a_payout_past_its_deadline_holds_the_claim_and_pays_exactly_once() {
    let env = setup_tips();
    let tip_id = "tip-deadline";
    let claim_code = "deadline-code";
    let claimer = Principal::self_authenticating("deadline-claimer");

    env.reserve(tip_id, claim_code, TIP_AMOUNT);

    let request = encode_one(TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: claim_code.to_string(),
        claim_signature: None,
    })
    .expect("the claim request encodes");
    let claim = env
        .pic_setup
        .pic
        .submit_call(env.pic_setup.canister_id(), claimer, "claim_tip", request)
        .expect("claim_tip should be accepted");

    // One round runs `claim_tip` up to its await, which leaves the transfer in
    // flight; 31 s is one second past the payout's deadline.
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));

    let reply = env
        .pic_setup
        .pic
        .await_call(claim)
        .expect("claim_tip should return rather than trap");
    let result: Result<TipClaim, TipError> =
        candid::decode_one(&reply).expect("the claim result decodes");

    assert!(
        matches!(result, Err(TipError::TransferFailed { .. })),
        "the claimer is told the payout did not definitely land: {result:?}"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "while on the ledger it did land, which is why the outcome is unknown rather than failed"
    );
    assert_eq!(
        env.tip_allowance(tip_id),
        Nat::from(0u64),
        "and the allowance that paid for it is spent"
    );
    assert!(
        env.cancel(env.sender, tip_id).is_err(),
        "so the tip stays held and cancelling it is refused, rather than storing a tip that paid as cancelled"
    );

    // Past the in-flight window the tip is open to a fresh claim. The claimer's
    // retry carries the stamp the first attempt pinned, so the ledger answers it
    // with the payout it already made instead of drawing on the allowance again.
    env.pic_setup
        .pic
        .advance_time(Duration::from_secs(5 * 60 + 1));
    let blocks_before = icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger);

    let retry = env
        .claim(claimer, tip_id, claim_code)
        .expect("a later attempt is told the payout happened");
    assert_eq!(
        retry.block_index,
        Nat::from(blocks_before - 1),
        "and it carries the block the first attempt wrote"
    );
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before,
        "without writing one of its own"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "so the claimer is paid exactly once across an outcome the canister could not read"
    );
    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip is on record");
    assert_eq!(
        row.status,
        TipStatus::Claimed,
        "and History records the payout"
    );
}

/// A payout whose answer missed its deadline, on a tip whose allowance covers more than one
/// payout. No OISY screen leaves a link with such an allowance, but the sender's ledger accepts
/// any approve, so the backend must not count on it: only the first claimer's retry, which the
/// ledger deduplicates, may follow a payout whose outcome is unknown.
#[test]
fn an_unanswered_payout_passes_to_its_own_claimer_and_nobody_else() {
    let env = setup_tips();
    let tip_id = "tip-unanswered";
    let claim_code = "unanswered-code";
    let first = Principal::self_authenticating("unanswered-first-claimer");
    let second = Principal::self_authenticating("unanswered-second-claimer");

    let expires_at_ns = env.reserve(tip_id, claim_code, TIP_AMOUNT);
    env.approve(tip_id, 2 * (TIP_AMOUNT + TRANSFER_FEE), Some(expires_at_ns));

    let request = encode_one(TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: claim_code.to_string(),
        claim_signature: None,
    })
    .expect("the claim request encodes");
    let claim = env
        .pic_setup
        .pic
        .submit_call(env.pic_setup.canister_id(), first, "claim_tip", request)
        .expect("claim_tip should be accepted");
    // As in the deadline test above: the transfer runs, its answer arrives past the deadline.
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));
    let reply = env
        .pic_setup
        .pic
        .await_call(claim)
        .expect("claim_tip should return rather than trap");
    let result: Result<TipClaim, TipError> =
        candid::decode_one(&reply).expect("the claim result decodes");
    assert!(
        matches!(result, Err(TipError::TransferFailed { .. })),
        "the first claimer is told the outcome is unknown: {result:?}"
    );
    assert_eq!(env.balance(first), Nat::from(TIP_AMOUNT));
    assert_eq!(
        env.tip_allowance(tip_id),
        Nat::from(TIP_AMOUNT + TRANSFER_FEE),
        "the allowance still covers a second payout"
    );

    env.pic_setup
        .pic
        .advance_time(Duration::from_secs(5 * 60 + 1));
    let blocks_before = icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger);

    assert_eq!(
        env.claim(second, tip_id, claim_code),
        Err(TipError::NotFound),
        "another account holding the link cannot start a second transfer"
    );
    assert_eq!(env.balance(second), Nat::from(0u8));
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before,
        "and nothing reaches the ledger"
    );

    let retry = env
        .claim(first, tip_id, claim_code)
        .expect("the first claimer's retry is told the payout happened");
    assert_eq!(
        retry.block_index,
        Nat::from(blocks_before - 1),
        "with the block the first attempt wrote"
    );
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before
    );
    assert_eq!(
        env.balance(first),
        Nat::from(TIP_AMOUNT),
        "paid exactly once"
    );
    assert_eq!(
        env.tip_allowance(tip_id),
        Nat::from(TIP_AMOUNT + TRANSFER_FEE),
        "the rest of the allowance is untouched"
    );

    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == tip_id)
        .expect("the tip is on record");
    assert_eq!(row.status, TipStatus::Claimed);
    assert_eq!(
        row.claimed_by,
        Some(first),
        "History names the account that was paid"
    );
}

#[test]
fn a_failed_retry_keeps_an_unanswered_payout_with_its_claimer() {
    let env = setup_tips();
    let tip_id = "tip-unanswered-failed-retry";
    let claim_code = "unanswered-failed-retry-code";
    let first = Principal::self_authenticating("failed-retry-first-claimer");
    let second = Principal::self_authenticating("failed-retry-second-claimer");

    // An allowance for two payouts, so only the backend can keep a second one
    // from happening.
    let expires_at_ns = env.reserve(tip_id, claim_code, TIP_AMOUNT);
    env.approve(tip_id, 2 * (TIP_AMOUNT + TRANSFER_FEE), Some(expires_at_ns));

    // The first payout lands, but its answer misses the deadline.
    let request = encode_one(TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: claim_code.to_string(),
        claim_signature: None,
    })
    .expect("the claim request encodes");
    let claim = env
        .pic_setup
        .pic
        .submit_call(env.pic_setup.canister_id(), first, "claim_tip", request)
        .expect("claim_tip should be accepted");
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));
    let reply = env
        .pic_setup
        .pic
        .await_call(claim)
        .expect("claim_tip should return rather than trap");
    let result: Result<TipClaim, TipError> =
        candid::decode_one(&reply).expect("the claim result decodes");
    assert!(
        matches!(result, Err(TipError::TransferFailed { .. })),
        "the first claimer is told the outcome is unknown: {result:?}"
    );
    assert_eq!(env.balance(first), Nat::from(TIP_AMOUNT));

    // Past the in-flight window the first claimer retries while the ledger is
    // stopped, so the retry fails before the ledger can say anything.
    env.pic_setup
        .pic
        .advance_time(Duration::from_secs(5 * 60 + 1));
    env.pic_setup
        .pic
        .stop_canister(env.ledger, None)
        .expect("the ledger stops");
    assert!(
        matches!(
            env.claim(first, tip_id, claim_code),
            Err(TipError::TransferFailed { .. })
        ),
        "the retry fails"
    );
    env.pic_setup
        .pic
        .start_canister(env.ledger, None)
        .expect("the ledger starts again");

    // The tip stays with the first claimer: another account cannot start a
    // second payout.
    let blocks_before = icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger);
    assert_eq!(
        env.claim(second, tip_id, claim_code),
        Err(TipError::NotFound)
    );
    assert_eq!(env.balance(second), Nat::from(0u8));
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before,
        "nothing reaches the ledger"
    );

    // The first claimer's next retry gets the block the first payout wrote.
    let retry = env
        .claim(first, tip_id, claim_code)
        .expect("the retry is told the payout happened");
    assert_eq!(retry.block_index, Nat::from(blocks_before - 1));
    assert_eq!(
        env.balance(first),
        Nat::from(TIP_AMOUNT),
        "paid exactly once"
    );
}

#[test]
fn a_payout_with_no_answer_that_landed_ends_its_tip_when_retried_past_the_ledgers_window() {
    let env = setup_tips();
    let tip_id = "tip-unanswered-past-window";
    let claim_code = "unanswered-past-window-code";
    let claimer = Principal::self_authenticating("past-window-claimer");

    // Live past the window, with the allowance the app grants: one payout.
    let expires_at_ns = now_ns(&env.pic_setup) + 2 * 24 * ONE_HOUR_NS;
    env.approve(tip_id, TIP_AMOUNT + TRANSFER_FEE, Some(expires_at_ns));
    assert_eq!(
        env.create(tip_id, claim_code, TIP_AMOUNT, expires_at_ns),
        Ok(())
    );

    // The payout lands, but its answer misses the deadline.
    let request = encode_one(TipClaimRequest {
        tip_id: tip_id.to_string(),
        claim_code: claim_code.to_string(),
        claim_signature: None,
    })
    .expect("the claim request encodes");
    let claim = env
        .pic_setup
        .pic
        .submit_call(env.pic_setup.canister_id(), claimer, "claim_tip", request)
        .expect("claim_tip should be accepted");
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));
    let reply = env
        .pic_setup
        .pic
        .await_call(claim)
        .expect("claim_tip should return rather than trap");
    let result: Result<TipClaim, TipError> =
        candid::decode_one(&reply).expect("the claim result decodes");
    assert!(
        matches!(result, Err(TipError::TransferFailed { .. })),
        "the claimer is told the outcome is unknown: {result:?}"
    );
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));

    // Past the ledger's deduplication window the retry is a new transaction. The
    // first payout used the allowance, so the ledger refuses it, and that ends
    // the tip.
    env.pic_setup
        .pic
        .advance_time(Duration::from_nanos(TIP_PAYOUT_DEDUP_WINDOW_NS));
    let blocks_before = icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger);
    assert_eq!(
        env.claim(claimer, tip_id, claim_code),
        Err(TipError::Uncovered)
    );
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before,
        "the refusal writes no block"
    );
    assert_eq!(
        env.balance(claimer),
        Nat::from(TIP_AMOUNT),
        "paid exactly once"
    );
    assert_eq!(
        env.claim(claimer, tip_id, claim_code),
        Err(TipError::NotFound),
        "the tip has ended"
    );
    assert_eq!(env.my_tips(env.sender)[0].status, TipStatus::Expired);
}

#[test]
fn a_ledger_read_past_its_deadline_fails_that_create_alone() {
    let env = setup_tips();
    let tip_id = "tip-read-deadline";
    let create = env.submit_uncovered_create(env.sender, tip_id);

    // One round runs `create_tip` up to its first await, which leaves the fee read in flight; 31 s
    // is one second past the deadline every call to a sender's ledger has.
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));

    let reply = env.pic_setup.pic.await_call(create).unwrap();
    let result = decode_one::<Result<(), TipError>>(&reply).unwrap();
    assert!(
        matches!(&result, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc1_fee call failed")),
        "the read gives up at the deadline rather than waiting the default 300 s: {result:?}"
    );

    // The ledger missed a deadline, so it is paused: the next create on it is
    // turned away before any call, for the rest of the minute.
    let expires_at_ns = now_ns(&env.pic_setup) + ONE_HOUR_NS;
    let paused = env.create(tip_id, "code-read-deadline", TIP_AMOUNT, expires_at_ns);
    assert!(
        matches!(&paused, Err(TipError::RateLimited(limit))
            if limit.max_calls == 0 && limit.window_ns <= 60 * 1_000_000_000),
        "a paused ledger allows no call for the rest of its pause: {paused:?}"
    );

    // Nothing was stored, so the same tip goes through once the pause is over.
    env.pic_setup.pic.advance_time(Duration::from_secs(60));
    env.reserve(tip_id, "code-read-deadline", TIP_AMOUNT);
}

#[test]
fn a_paused_ledger_turns_claims_away_and_leaves_their_tips_as_they_were() {
    let env = setup_tips();
    let claimer = Principal::self_authenticating("paused-ledger-claimer");
    env.reserve("tip-paused-first", "code-paused-first", TIP_AMOUNT);
    env.reserve("tip-paused-second", "code-paused-second", TIP_AMOUNT);

    // The first tip's payout misses its deadline, which pauses the ledger.
    let claim = env.submit_claim(claimer, "tip-paused-first", "code-paused-first");
    env.pic_setup.pic.tick();
    env.pic_setup.pic.advance_time(Duration::from_secs(31));
    let reply = env.pic_setup.pic.await_call(claim).unwrap();
    assert!(matches!(
        decode_one::<Result<TipClaim, TipError>>(&reply).unwrap(),
        Err(TipError::TransferFailed { .. })
    ));

    // A claim of the other tip is turned away before any call.
    let other = Principal::self_authenticating("paused-ledger-other-claimer");
    let blocks_before = icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger);
    assert!(matches!(
        env.claim(other, "tip-paused-second", "code-paused-second"),
        Err(TipError::RateLimited(limit)) if limit.max_calls == 0
    ));
    assert_eq!(
        icrc1_ledger::chain_length(&env.pic_setup.pic, env.ledger),
        blocks_before,
        "nothing reached the ledger"
    );

    // That tip is as it was: no failed payout on record, and it pays once the
    // pause is over.
    let row = env
        .my_tips(env.sender)
        .into_iter()
        .find(|tip| tip.tip_id == "tip-paused-second")
        .expect("the tip is on record");
    assert_eq!(row.status, TipStatus::Reserved);
    assert_eq!(row.last_claim_failure, None);
    env.pic_setup.pic.advance_time(Duration::from_secs(60));
    env.claim(other, "tip-paused-second", "code-paused-second")
        .expect("the tip pays once the pause is over");
    assert_eq!(env.balance(other), Nat::from(TIP_AMOUNT));
}

#[test]
fn ledger_calls_open_at_once_are_capped_for_creates_and_claims_together() {
    // A create or a claim takes one of `MAX_OPEN_TIP_LEDGER_CALLS` places before
    // its first ledger call and keeps it until the ledger has answered. One claim
    // and one create per place are submitted together; each runs up to its first
    // ledger call before any ledger answers, so exactly one of them finds every
    // place taken, whichever one that is. The creates are spread over ledgers
    // that answer with no allowance, so none of them reaches the cap per ledger.
    //
    // A ledger the backend lists has places of its own: creates on one, more of
    // them than an unlisted ledger may have open, all get a place while every
    // other place is taken.
    let env = setup_tips();
    let tip_id = "tip-cap";
    let claim_code = "code-cap";
    let claimer = Principal::self_authenticating("tip-claimer-cap");
    env.reserve(tip_id, claim_code, TIP_AMOUNT);

    // Production keeps tens of T cycles. The test default leaves too little liquid for this many
    // open calls, so the system would turn the last ones away for lack of cycles before the cap.
    env.pic_setup
        .pic
        .add_cycles(env.pic_setup.canister_id(), 80_000_000_000_000);

    let places = usize::try_from(MAX_OPEN_TIP_LEDGER_CALLS).unwrap();
    let places_per_ledger = usize::try_from(MAX_OPEN_CALLS_PER_TIP_LEDGER).unwrap();
    // Spread over fresh senders to stay well inside the per-caller limit of 20 a minute.
    let senders: Vec<Principal> = (0..places.div_ceil(15))
        .map(|i| env.ii_sender(&format!("tip-cap-sender-{i}")))
        .collect();
    let ledgers = env.deploy_uncovered_ledgers(places.div_ceil(places_per_ledger));
    // A sender's first create pays for checking their Internet Identity chain,
    // far more work than a create, so the first creates of this many senders
    // would not all run before the first ledger answers. Paid here, one each.
    for (i, &sender) in senders.iter().enumerate() {
        let reply = env
            .pic_setup
            .pic
            .await_call(env.submit_create_on(ledgers[0], sender, &format!("tip-cap-first-{i}")))
            .unwrap();
        assert_eq!(
            decode_one::<Result<(), TipError>>(&reply).unwrap(),
            Err(TipError::Uncovered)
        );
    }
    // The ckBTC ledger's id, which the backend lists.
    let listed = env.deploy_uncovered_ledger_at(
        Principal::from_text("mxzaz-hqaaa-aaaar-qaada-cai").expect("the ckBTC ledger's id"),
    );

    let creates = env.submit_creates_spread(&senders, &ledgers, places, "tip-cap");
    let listed_creates: Vec<RawMessageId> = (0..=places_per_ledger)
        .map(|i| env.submit_create_on(listed, env.sender, &format!("tip-cap-listed-{i}")))
        .collect();
    let claim = env.submit_claim(claimer, tip_id, claim_code);

    let mut turned_away = Vec::new();
    for (sender, message) in creates {
        let reply = env.pic_setup.pic.await_call(message).unwrap();
        match decode_one::<Result<(), TipError>>(&reply).unwrap() {
            Err(TipError::Uncovered) => {}
            Err(TipError::RateLimited(limit)) => turned_away.push((sender, limit)),
            other => panic!("a create with a place reads an allowance of zero: {other:?}"),
        }
    }
    let reply = env.pic_setup.pic.await_call(claim).unwrap();
    match decode_one::<Result<TipClaim, TipError>>(&reply).unwrap() {
        Ok(_) => {}
        Err(TipError::RateLimited(limit)) => turned_away.push((claimer, limit)),
        other => panic!("a claim with a place pays: {other:?}"),
    }
    for message in listed_creates {
        let reply = env.pic_setup.pic.await_call(message).unwrap();
        assert_eq!(
            decode_one::<Result<(), TipError>>(&reply).unwrap(),
            Err(TipError::Uncovered),
            "every create on the listed ledger got a place"
        );
    }

    let [(caller, limit)] = turned_away.as_slice() else {
        panic!(
            "exactly one request finds every place taken, not {}",
            turned_away.len()
        );
    };
    assert_eq!(
        *limit,
        RateLimitError {
            max_calls: MAX_OPEN_TIP_LEDGER_CALLS,
            window_ns: 60 * 1_000_000_000,
            caller: *caller,
        },
        "and is told the cap and the longest a place can stay taken"
    );

    // A claim turned away left the tip as it was, so it is claimable again.
    // Either way the claimer is paid exactly once.
    if *caller == claimer {
        assert_eq!(env.balance(claimer), Nat::from(0u64));
        env.claim(claimer, tip_id, claim_code)
            .expect("the tip is still claimable");
    }
    assert_eq!(env.balance(claimer), Nat::from(TIP_AMOUNT));

    // Every place came back: a minute later, past the per-caller limit, a full
    // set of creates submitted together all get one.
    env.pic_setup.pic.advance_time(Duration::from_secs(61));
    let again = env.submit_creates_spread(&senders, &ledgers, places, "tip-cap-again");
    for (_, message) in again {
        let reply = env.pic_setup.pic.await_call(message).unwrap();
        assert_eq!(
            decode_one::<Result<(), TipError>>(&reply).unwrap(),
            Err(TipError::Uncovered),
            "no place was lost"
        );
    }
}

#[test]
fn creates_on_other_ledgers_cannot_use_up_the_create_budget_of_listed_ledgers() {
    // The shared budget of creates on unlisted ledgers, a minute.
    const CREATES_A_MINUTE: usize = 150;
    let env = setup_tips();
    // As in `ledger_calls_open_at_once_are_capped_for_creates_and_claims_together`:
    // the test default leaves too little liquid for this many open calls.
    env.pic_setup
        .pic
        .add_cycles(env.pic_setup.canister_id(), 80_000_000_000_000);
    // Spread over fresh accounts to stay inside the per-caller limit of 20 a minute.
    let senders: Vec<Principal> = (0..CREATES_A_MINUTE.div_ceil(15))
        .map(|i| env.ii_sender(&format!("create-pool-sender-{i}")))
        .collect();
    let places_per_ledger = usize::try_from(MAX_OPEN_CALLS_PER_TIP_LEDGER).unwrap();
    let ledgers = env.deploy_uncovered_ledgers(CREATES_A_MINUTE.div_ceil(places_per_ledger));

    // A minute's creates on unlisted ledgers use up their shared budget. Sent in
    // batches that fit the open-call places, so none is turned away for those.
    let places = usize::try_from(MAX_OPEN_TIP_LEDGER_CALLS).unwrap();
    for batch in 0..CREATES_A_MINUTE.div_ceil(places) {
        let count = places.min(CREATES_A_MINUTE - batch * places);
        let prefix = format!("pool-{batch}");
        for (_, message) in env.submit_creates_spread(&senders, &ledgers, count, &prefix) {
            assert_eq!(env.create_reply(message), Err(TipError::Uncovered));
        }
    }
    let late = env.ii_sender("create-pool-late");
    let Err(TipError::RateLimited(limit)) =
        env.create_reply(env.submit_create_on(ledgers[0], late, "pool-over"))
    else {
        panic!("the budget of creates on unlisted ledgers is used up");
    };
    assert_eq!(limit.max_calls, u32::try_from(CREATES_A_MINUTE).unwrap());

    // A create on a ledger the backend lists still gets through.
    let listed = env.deploy_uncovered_ledger_at(
        Principal::from_text("mxzaz-hqaaa-aaaar-qaada-cai").expect("the ckBTC ledger's id"),
    );
    assert_eq!(
        env.create_reply(env.submit_create_on(listed, late, "pool-listed")),
        Err(TipError::Uncovered),
        "creates on listed ledgers have a budget of their own"
    );
}

/// A ledger's reply is paid for in full when it arrives, before the backend can
/// read any of it. One over the limit is turned down and its ledger is not
/// called again, so the cost is paid once, for a fee read at creation and for a
/// payout at claim time alike.
#[test]
fn a_ledger_that_sent_an_oversized_reply_is_not_called_again() {
    const OVERSIZED: u32 = 2_000_000;
    // What the system charges per reply byte on the smallest subnets; larger
    // subnets charge more. A call that costs more than this per byte of its reply
    // can only have paid for the reply.
    const REPLY_FEE_PER_BYTE: u128 = 1_000;
    let env = setup_tips();
    let oversized_reply_fee = u128::from(OVERSIZED) * REPLY_FEE_PER_BYTE;

    // At creation: the fee read comes back oversized.
    let ledger = scripted_ledger::deploy(
        &env.pic_setup.pic,
        Answer::Zeros(OVERSIZED),
        Answer::Zeros(0),
        Answer::Zeros(0),
    );

    let (first, first_cost) = env.cycles_spent(|| env.create_on(ledger, "tip-oversized-fee-1"));
    assert!(
        matches!(&first, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc1_fee reply of 2000000 bytes")),
        "the reply is turned down: {first:?}"
    );
    assert!(
        first_cost > oversized_reply_fee,
        "once the backend has paid for it: {first_cost} cycles"
    );

    let (second, second_cost) = env.cycles_spent(|| env.create_on(ledger, "tip-oversized-fee-2"));
    assert!(
        matches!(&second, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc1_fee not called")),
        "the next create on that ledger makes no call: {second:?}"
    );
    assert!(
        second_cost < first_cost / 10,
        "and pays for no reply: {second_cost} cycles"
    );

    // At claim time: small answers at creation store the tip, then the payout
    // comes back oversized.
    let ledger = scripted_ledger::deploy(
        &env.pic_setup.pic,
        Answer::Bytes(encode_one(Nat::from(TRANSFER_FEE)).unwrap()),
        Answer::Bytes(
            encode_one(Allowance {
                allowance: Nat::from(TIP_AMOUNT + TRANSFER_FEE),
                expires_at: None,
            })
            .unwrap(),
        ),
        Answer::Zeros(OVERSIZED),
    );
    let tip_id = "tip-oversized-payout";
    assert_eq!(env.create_on(ledger, tip_id), Ok(()));
    let claimer = Principal::self_authenticating("oversized-payout-claimer");

    let (first, first_cost) = env.cycles_spent(|| env.claim(claimer, tip_id, tip_id));
    assert!(
        matches!(&first, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc2_transfer_from reply of 2000000 bytes")),
        "the payout's reply is turned down: {first:?}"
    );
    assert!(
        first_cost > oversized_reply_fee,
        "once the backend has paid for it: {first_cost} cycles"
    );

    // The failed payout put the tip back, so it can be claimed again at once.
    let (second, second_cost) = env.cycles_spent(|| env.claim(claimer, tip_id, tip_id));
    assert!(
        matches!(&second, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc2_transfer_from not called")),
        "the next claim makes no call: {second:?}"
    );
    assert!(
        second_cost < first_cost / 10,
        "and pays for no reply: {second_cost} cycles"
    );
}

/// A ledger's reply is decoded with a limit on the work that takes. One that
/// holds more than the answer is turned down at that limit, so it costs about
/// what an ordinary answer costs, for a fee read at creation and for a payout at
/// claim time alike.
#[test]
fn a_ledger_reply_is_decoded_within_a_limit_on_the_work() {
    let env = setup_tips();
    let ordinary = env.deploy_uncovered_ledgers(1)[0];
    // The first create in a fresh canister costs more than later ones, so the
    // one compared against is the second.
    assert_eq!(
        env.create_on(ordinary, "tip-ordinary-answers-1"),
        Err(TipError::Uncovered)
    );
    let (ordinary_create, ordinary_cost) =
        env.cycles_spent(|| env.create_on(ordinary, "tip-ordinary-answers-2"));
    assert_eq!(ordinary_create, Err(TipError::Uncovered));

    // At creation: the fee read's reply holds more than the fee.
    let ledger = scripted_ledger::deploy(
        &env.pic_setup.pic,
        Answer::Bytes(scripted_ledger::followed_by_long_empty_vector(Nat::from(
            TRANSFER_FEE,
        ))),
        Answer::Zeros(0),
        Answer::Zeros(0),
    );
    let (create, create_cost) = env.cycles_spent(|| env.create_on(ledger, "tip-long-fee-answer"));
    assert!(
        matches!(&create, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc1_fee decode failed")),
        "the reply is turned down: {create:?}"
    );
    assert!(
        create_cost < 2 * ordinary_cost,
        "for about what an ordinary create costs: {create_cost} against {ordinary_cost} cycles"
    );

    // At claim time: ordinary answers at creation store the tip, then the
    // payout's reply holds more than the block index.
    let ledger = scripted_ledger::deploy(
        &env.pic_setup.pic,
        Answer::Bytes(encode_one(Nat::from(TRANSFER_FEE)).unwrap()),
        Answer::Bytes(
            encode_one(Allowance {
                allowance: Nat::from(TIP_AMOUNT + TRANSFER_FEE),
                expires_at: None,
            })
            .unwrap(),
        ),
        Answer::Bytes(scripted_ledger::followed_by_long_empty_vector(Ok::<
            Nat,
            icrc1_ledger::TransferFromError,
        >(
            Nat::from(1u64),
        ))),
    );
    let tip_id = "tip-long-payout-answer";
    assert_eq!(env.create_on(ledger, tip_id), Ok(()));
    let claimer = Principal::self_authenticating("long-payout-answer-claimer");

    let (claim, claim_cost) = env.cycles_spent(|| env.claim(claimer, tip_id, tip_id));
    assert!(
        matches!(&claim, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc2_transfer_from decode failed")),
        "the payout's reply is turned down: {claim:?}"
    );
    assert!(
        claim_cost < 2 * ordinary_cost,
        "for about what an ordinary create costs: {claim_cost} against {ordinary_cost} cycles"
    );
}

/// A ledger is refused once an oversized reply from it arrives, but every call
/// already open to it by then still pays for one. The cap per ledger bounds how
/// many those are: of more creates submitted together than that cap, only the
/// ones that get a place reach the ledger, and every create after the first
/// reply makes no call at all.
#[test]
fn calls_open_at_once_to_one_ledger_are_capped() {
    const OVERSIZED: u32 = 2_000_000;
    const EXTRA: usize = 3;
    let env = setup_tips();
    let ledger = scripted_ledger::deploy(
        &env.pic_setup.pic,
        Answer::Zeros(OVERSIZED),
        Answer::Zeros(0),
        Answer::Zeros(0),
    );
    let places_per_ledger = usize::try_from(MAX_OPEN_CALLS_PER_TIP_LEDGER).unwrap();

    let creates: Vec<RawMessageId> = (0..places_per_ledger + EXTRA)
        .map(|i| env.submit_create_on(ledger, env.sender, &format!("tip-burst-{i}")))
        .collect();

    let mut reached_the_ledger = 0;
    let mut turned_away = 0;
    for message in creates {
        let reply = env.pic_setup.pic.await_call(message).unwrap();
        match decode_one::<Result<(), TipError>>(&reply).unwrap() {
            Err(TipError::TransferFailed { msg })
                if msg.starts_with("icrc1_fee reply of 2000000 bytes") =>
            {
                reached_the_ledger += 1;
            }
            Err(TipError::RateLimited(limit)) => {
                assert_eq!(
                    limit,
                    RateLimitError {
                        max_calls: MAX_OPEN_CALLS_PER_TIP_LEDGER,
                        window_ns: 60 * 1_000_000_000,
                        caller: env.sender,
                    },
                    "a create over the cap is told the cap per ledger"
                );
                turned_away += 1;
            }
            other => panic!("a create either reaches the ledger or is turned away: {other:?}"),
        }
    }
    assert_eq!(
        reached_the_ledger, places_per_ledger,
        "only the creates with a place reach the ledger and pay for its reply"
    );
    assert_eq!(
        turned_away, EXTRA,
        "the others are turned away before any call"
    );

    let after = env.create_on(ledger, "tip-burst-after");
    assert!(
        matches!(&after, Err(TipError::TransferFailed { msg }) if msg.starts_with("icrc1_fee not called")),
        "and from then on the ledger is not called at all: {after:?}"
    );
}

/// The request a wallet released before the Internet Identity check sends: no
/// `ii_delegation_chain`.
#[derive(CandidType)]
struct CreateTipRequestWithoutChain {
    tip_id: String,
    ledger_canister_id: Principal,
    amount: Nat,
    expires_at_ns: u64,
    message: Option<String>,
    claim_code_hash: ByteBuf,
}

#[test]
fn a_tip_is_created_only_with_an_internet_identity_session() {
    let env = setup_tips();
    let expires_at_ns = now_ns(&env.pic_setup) + ONE_HOUR_NS;
    let request = |tip_id: &str, chain: Option<IIDelegationChain>| CreateTipRequest {
        tip_id: tip_id.to_string(),
        ledger_canister_id: env.ledger,
        amount: Nat::from(TIP_AMOUNT),
        expires_at_ns,
        message: None,
        claim_code_hash: claim_code_hash(tip_id),
        ii_delegation_chain: chain,
        claim_public_key: None,
    };
    let create = |caller: Principal, request: CreateTipRequest| -> Result<(), TipError> {
        env.pic_setup
            .update::<Result<(), TipError>>(caller, "create_tip", request)
            .expect("create_tip should reach the handler")
    };

    // A key made by a script, with a profile and no session to show.
    let script_key = Principal::self_authenticating("script-made-sender");
    env.pic_setup.ensure_user_profile(script_key);
    assert!(matches!(
        create(script_key, request("tip-no-session", None)),
        Err(TipError::InvalidDelegationChain { .. })
    ));
    // Another user's chain does not help it either.
    assert!(matches!(
        create(
            script_key,
            request("tip-borrowed-session", env.chain_of(env.sender))
        ),
        Err(TipError::InvalidDelegationChain { .. })
    ));
    assert!(
        env.my_tips(script_key).is_empty(),
        "a refused tip leaves nothing stored"
    );

    // A wallet released before the check sends no chain, so it is refused too.
    let reply = env
        .pic_setup
        .pic
        .update_call(
            env.pic_setup.canister_id(),
            env.sender,
            "create_tip",
            encode_one(CreateTipRequestWithoutChain {
                tip_id: "tip-old-wallet".to_string(),
                ledger_canister_id: env.ledger,
                amount: Nat::from(TIP_AMOUNT),
                expires_at_ns,
                message: None,
                claim_code_hash: claim_code_hash("tip-old-wallet"),
            })
            .unwrap(),
        )
        .expect("create_tip should reach the handler");
    assert!(matches!(
        decode_one::<Result<(), TipError>>(&reply).unwrap(),
        Err(TipError::InvalidDelegationChain { .. })
    ));

    // The sender signed in with Internet Identity creates it.
    env.approve(
        "tip-with-session",
        TIP_AMOUNT + TRANSFER_FEE,
        Some(expires_at_ns),
    );
    assert_eq!(
        create(
            env.sender,
            request("tip-with-session", env.chain_of(env.sender))
        ),
        Ok(())
    );
}

#[test]
fn senders_without_a_session_never_use_up_the_create_limit_shared_by_all() {
    // The create limit shared by all senders holds 300 a minute. Keys made by a
    // script are refused before it, so 300 of them leave it whole for a sender
    // signed in with Internet Identity.
    let env = setup_tips();

    let script_keys: Vec<Principal> = (0..300u32)
        .map(|i| {
            let script_key = Principal::self_authenticating(format!("script-made-sender-{i}"));
            env.pic_setup.ensure_user_profile(script_key);
            script_key
        })
        .collect();
    let creates: Vec<RawMessageId> = script_keys
        .iter()
        .enumerate()
        .map(|(i, &script_key)| {
            env.submit_create_on(env.ledger, script_key, &format!("tip-script-made-{i}"))
        })
        .collect();
    for message in creates {
        let reply = env.pic_setup.pic.await_call(message).unwrap();
        assert!(matches!(
            decode_one::<Result<(), TipError>>(&reply).unwrap(),
            Err(TipError::InvalidDelegationChain { .. })
        ));
    }

    env.reserve(
        "tip-after-script-keys",
        "code-after-script-keys",
        TIP_AMOUNT,
    );
}

#[test]
fn the_tip_vetkey_is_derived_only_with_an_internet_identity_session() {
    let env = setup_tips();
    let transport_key = ByteBuf::from(
        TransportSecretKey::from_seed(vec![7; 32])
            .unwrap()
            .public_key(),
    );
    let derive = |caller: Principal, args: Vec<u8>| -> Result<ByteBuf, TipError> {
        let reply = env
            .pic_setup
            .pic
            .update_call(
                env.pic_setup.canister_id(),
                caller,
                "get_tip_encrypted_vetkey",
                args,
            )
            .expect("get_tip_encrypted_vetkey should reach the handler");
        decode_one(&reply).unwrap()
    };

    let script_key = Principal::self_authenticating("script-made-deriver");
    env.pic_setup.ensure_user_profile(script_key);
    assert!(matches!(
        derive(
            script_key,
            encode_args((transport_key.clone(), None::<IIDelegationChain>)).unwrap()
        ),
        Err(TipError::InvalidDelegationChain { .. })
    ));

    // A wallet released before the check sends the transport key alone.
    assert!(matches!(
        derive(env.sender, encode_one(transport_key.clone()).unwrap()),
        Err(TipError::InvalidDelegationChain { .. })
    ));

    let vetkey = derive(
        env.sender,
        encode_args((transport_key, env.chain_of(env.sender))).unwrap(),
    )
    .expect("the sender signed in with Internet Identity gets the vetKey");
    assert!(!vetkey.is_empty());
}
