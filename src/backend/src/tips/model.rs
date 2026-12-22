//! Pure domain type and invariant checks for tips. No IC calls or state access
//! here — see `service.rs` for orchestration.

use candid::{CandidType, Deserialize, Nat, Principal};
use ic_ed25519::PublicKey;
use serde_bytes::ByteBuf;
use sha2::{Digest, Sha256};
use shared::types::tip::{
    MyTip, PublicTip, TipClaimFailure, TipClaimFailureReason, TipClaimRequest, TipDetails,
    TipError, TipStatus, MAX_FAILED_TIP_PAYOUTS, MAX_TIPS_PER_USER, MAX_TIP_AMOUNT_BITS,
    MAX_TIP_EXPIRY_NS, MAX_TIP_ID_BYTES, MAX_TIP_MESSAGE_CHARS, TIP_CLAIM_CODE_HASH_BYTES,
    TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS, TIP_PAYOUT_DEDUP_WINDOW_NS,
};

/// Where a tip is in its lifecycle, as stored.
///
/// `Claiming` exists so a claim can reserve the tip *before* awaiting the
/// ledger: two concurrent claims cannot both reach the transfer, and a claim
/// that dies mid-flight (canister upgrade) is recoverable by timeout rather
/// than stranding the tip forever.
#[derive(CandidType, Deserialize, Clone, Debug)]
pub enum TipState {
    Reserved,
    Claiming {
        claimer: Principal,
        started_at_ns: u64,
    },
    Claimed {
        claimer: Principal,
        block_index: Nat,
        claimed_at_ns: u64,
    },
    Cancelled,
}

/// The stored record for one tip.
///
/// `claim_code_hash` is the SHA-256 of the code that lives only in the link
/// fragment: the code itself never reaches the canister, and no endpoint
/// returns the hash. `sender` is returned only to the sender's own
/// `get_my_tips` — never to a claimer or an anonymous reader.
#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct TipRecord {
    pub sender: Principal,
    pub ledger_canister_id: Principal,
    pub amount: Nat,
    pub expires_at_ns: u64,
    pub created_at_ns: u64,
    pub message: Option<String>,
    pub claim_code_hash: ByteBuf,
    pub state: TipState,
    /// When the tip reached a terminal state, which is where its retention
    /// window starts counting from.
    ///
    /// Only `Cancelled` needs it — `Claimed` already carries `claimed_at_ns`,
    /// and a live tip has no terminal instant. An `Option` rather than a field
    /// on the variant so records already in stable memory keep decoding:
    /// candid reads a missing `opt` as `None`, whereas turning the unit
    /// `Cancelled` into a record would make every stored cancellation
    /// undecodable.
    pub terminal_at_ns: Option<u64>,
    /// The most recent claim attempt that did not pay out.
    ///
    /// Set on every failed payout and never cleared: a tip that failed once and
    /// then succeeded is worth being able to see. `status` decides what that
    /// means for the reader, and only reports `Failed` while the tip is still
    /// live. `Option` so records already in stable memory keep decoding.
    pub last_claim_failure: Option<TipClaimFailure>,
    /// The `created_at_time` this tip's payout is sent with, pinned by the first
    /// claim attempt and reused by later ones.
    ///
    /// This is what makes a retry the *same* transaction to the ledger, so an
    /// attempt whose answer never arrived is deduplicated rather than executed
    /// twice. `TipState::Claiming`'s `started_at_ns` cannot serve: it is taken
    /// fresh on every takeover, which is precisely what would defeat
    /// deduplication.
    ///
    /// One stamp per tip rather than per claimer, because two claimers differ in
    /// the `to` account and their payouts are distinct transactions regardless.
    /// `Option` so records already in stable memory keep decoding, and so a
    /// stamp the ledger has stopped recognising can be retired — see
    /// [`TIP_PAYOUT_DEDUP_WINDOW_NS`].
    pub payout_created_at_ns: Option<u64>,
    /// How many payouts the ledger has refused, which is what ends the tip at
    /// [`MAX_FAILED_TIP_PAYOUTS`]. Kept apart from `last_claim_failure`, which
    /// holds only the latest. `Option` so records already in stable memory keep
    /// decoding; `None` reads as no refusal yet.
    pub failed_payouts: Option<u8>,
    /// The raw Ed25519 key a claim's signature is checked against, for a tip
    /// created with one ([`TipRecord::accepts_claim`]). `Option` so records
    /// already in stable memory keep decoding; `None` checks the code instead.
    pub claim_public_key: Option<ByteBuf>,
}

impl TipRecord {
    pub fn is_expired(&self, now_ns: u64) -> bool {
        self.expires_at_ns <= now_ns
    }

    /// Whether a claim may proceed: the tip is unexpired and either untouched
    /// or left in flight by a claim that never came back (see
    /// [`TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS`]).
    ///
    /// A claim left in flight stays claimable past [`TIP_PAYOUT_DEDUP_WINDOW_NS`].
    /// Its retry then carries a new stamp, so the ledger sees a new transaction,
    /// but the allowance the app grants a tip covers one payout: if the first one
    /// landed, the retry is refused for a used-up allowance, and that refusal
    /// ends the tip ([`Self::returned_to_unanswered_claim`]).
    pub fn is_claimable(&self, now_ns: u64) -> bool {
        if self.is_expired(now_ns) {
            return false;
        }
        match &self.state {
            TipState::Reserved => true,
            TipState::Claiming { started_at_ns, .. } => {
                now_ns.saturating_sub(*started_at_ns) >= TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS
            }
            TipState::Claimed { .. } | TipState::Cancelled => false,
        }
    }

    /// Whether a claim is in flight and still within its window — the one case
    /// that earns [`TipError::ClaimInProgress`] rather than `NotFound`, since it
    /// resolves on its own and the caller should simply retry.
    pub fn has_claim_in_flight(&self, now_ns: u64) -> bool {
        matches!(&self.state, TipState::Claiming { started_at_ns, .. }
            if now_ns.saturating_sub(*started_at_ns) < TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS)
            && !self.is_expired(now_ns)
    }

    /// Whether `claimer` may start a claim now: [`Self::is_claimable`], except
    /// that a claim left in flight past its window passes to its own claimer only.
    ///
    /// That claim never got an answer, so its payout may have landed. Its own
    /// claimer's retry carries the pinned stamp to the same `to` account, which the
    /// ledger runs once or answers with the block where it already ran. Anyone
    /// else's payout is a new transaction to the ledger, held back by the
    /// allowance alone.
    pub fn is_claimable_by(&self, claimer: Principal, now_ns: u64) -> bool {
        self.is_claimable(now_ns)
            && !matches!(&self.state, TipState::Claiming { claimer: in_flight, .. }
                if *in_flight != claimer)
    }

    /// The lifecycle as the sender sees it in History. A claim in flight still
    /// reads as `Reserved` — an attempt is not a payout.
    pub fn status(&self, now_ns: u64) -> TipStatus {
        match &self.state {
            TipState::Claimed { .. } => TipStatus::Claimed,
            TipState::Cancelled => TipStatus::Cancelled,
            TipState::Reserved | TipState::Claiming { .. } => {
                if self.is_expired(now_ns) {
                    // Expired outranks Failed: once the deadline has passed there
                    // is nothing left for the sender to do about the failure.
                    TipStatus::Expired
                } else if self.last_claim_failure.is_some() {
                    TipStatus::Failed
                } else {
                    TipStatus::Reserved
                }
            }
        }
    }

    /// Reserves the tip for a claim attempt: flips it to `Claiming` and settles
    /// the `created_at_time` the payout will carry.
    ///
    /// The stamp the first attempt pinned is reused while the ledger can still
    /// deduplicate against it, and renewed once it has aged past
    /// [`TIP_PAYOUT_DEDUP_WINDOW_NS`] — a stamp the ledger would answer `TooOld`
    /// for is worse than no stamp, since it refuses the retry instead of
    /// resolving it. A claim left without an answer gets this far with an old
    /// stamp too; its retry is then a new transaction, which
    /// [`Self::is_claimable`] explains cannot pay twice.
    ///
    /// What the stamp cannot cover alone: a transaction's identity also covers the
    /// `to` account, so only a retry by the *same claimer* is recognised. That is
    /// why a claim whose answer never came back passes to its own claimer only
    /// ([`Self::is_claimable_by`]): if A's payout landed and its answer was lost,
    /// A retrying is told it worked, and B is told `NotFound` instead of sending a
    /// second transaction.
    ///
    /// Returns the stamp alongside the record so the caller never has to unwrap
    /// the `Option` it has just filled in.
    pub fn start_claim(self, claimer: Principal, now_ns: u64) -> (Self, u64) {
        let payout_created_at_ns = self
            .payout_created_at_ns
            .filter(|pinned| now_ns.saturating_sub(*pinned) < TIP_PAYOUT_DEDUP_WINDOW_NS)
            .unwrap_or(now_ns);

        (
            Self {
                state: TipState::Claiming {
                    claimer,
                    started_at_ns: now_ns,
                },
                payout_created_at_ns: Some(payout_created_at_ns),
                ..self
            },
            payout_created_at_ns,
        )
    }

    /// Returns a tip whose payout did not happen to `Reserved` and records why.
    ///
    /// `retire_payout_stamp` drops the pinned `created_at_time`, and only a
    /// `TooOld` answer asks for it: the ledger has said it no longer recognises
    /// that stamp, so every retry carrying it would be refused the same way and
    /// the tip would be unclaimable for the rest of its life. Dropping it costs
    /// the one thing the stamp bought — from here on the ledger cannot say
    /// whether the previous attempt landed — which is why no other failure does.
    ///
    /// The [`MAX_FAILED_TIP_PAYOUTS`]th refusal ends the tip by moving its
    /// deadline to `at_ns`, never later than it was. An ended tip is then an
    /// expired one everywhere: the link is no longer claimable, History shows
    /// it as expired with this failure, and the sender's live-tip slot is free.
    pub fn released_after_failure(
        self,
        reason: TipClaimFailureReason,
        at_ns: u64,
        retire_payout_stamp: bool,
    ) -> Self {
        let failed_payouts = self.failed_payouts.unwrap_or(0).saturating_add(1);
        Self {
            state: TipState::Reserved,
            expires_at_ns: if failed_payouts >= MAX_FAILED_TIP_PAYOUTS {
                self.expires_at_ns.min(at_ns)
            } else {
                self.expires_at_ns
            },
            last_claim_failure: Some(TipClaimFailure { at_ns, reason }),
            payout_created_at_ns: if retire_payout_stamp {
                None
            } else {
                self.payout_created_at_ns
            },
            failed_payouts: Some(failed_payouts),
            ..self
        }
    }

    /// Returns a tip whose retry of a payout with no answer failed to
    /// `unanswered`, the lapsed claim the retry took over, and records why, as
    /// [`Self::released_after_failure`] does.
    ///
    /// The failure does not count toward [`MAX_FAILED_TIP_PAYOUTS`]: the earlier
    /// payout may have landed, and a tip that paid must not end as expired.
    ///
    /// A refusal for a used-up allowance ends the tip, by moving its deadline to
    /// `at_ns`, never later than it was: either the earlier payout landed and
    /// used the allowance, or the sender took it back, and in both cases nothing
    /// is left to pay out. Left to the claim instead, it could be retried at once
    /// and again, each refusal counting against the sender's failed payouts.
    pub fn returned_to_unanswered_claim(
        self,
        unanswered: TipState,
        reason: TipClaimFailureReason,
        at_ns: u64,
        retire_payout_stamp: bool,
    ) -> Self {
        let nothing_left = matches!(reason, TipClaimFailureReason::Uncovered);
        Self {
            state: unanswered,
            expires_at_ns: if nothing_left {
                self.expires_at_ns.min(at_ns)
            } else {
                self.expires_at_ns
            },
            last_claim_failure: Some(TipClaimFailure { at_ns, reason }),
            payout_created_at_ns: if retire_payout_stamp {
                None
            } else {
                self.payout_created_at_ns
            },
            ..self
        }
    }

    pub fn claimed_by(&self) -> Option<Principal> {
        match &self.state {
            TipState::Claimed { claimer, .. } => Some(*claimer),
            _ => None,
        }
    }

    /// What an anonymous reader of the link may see: amount, token, deadline.
    /// Never the message, the sender, or the claimer.
    pub fn to_public(&self) -> PublicTip {
        PublicTip {
            ledger_canister_id: self.ledger_canister_id,
            amount: self.amount.clone(),
            expires_at_ns: self.expires_at_ns,
            claim_by_signature: Some(self.claim_public_key.is_some()),
        }
    }

    /// Whether a claim from `claimer` holds this tip's link. A tip created with a
    /// claim key takes only that key's signature for `claimer`, never the code: a
    /// code sent for it gets the same answer as a wrong one. A tip without a key
    /// takes only its code.
    ///
    /// Takes the request **by value**, as [`claim_code_matches`] takes the code.
    pub fn accepts_claim(&self, claimer: Principal, request: TipClaimRequest) -> bool {
        match &self.claim_public_key {
            Some(public_key) => request.claim_signature.is_some_and(|signature| {
                claim_signature_matches(public_key, &request.tip_id, claimer, &signature)
            }),
            None => claim_code_matches(&self.claim_code_hash, request.claim_code),
        }
    }

    /// What an authenticated claimer sees before committing: the preview plus
    /// the sender's message.
    pub fn to_details(&self) -> TipDetails {
        TipDetails {
            ledger_canister_id: self.ledger_canister_id,
            amount: self.amount.clone(),
            expires_at_ns: self.expires_at_ns,
            message: self.message.clone(),
        }
    }

    pub fn to_my_tip(&self, tip_id: String, now_ns: u64) -> MyTip {
        MyTip {
            tip_id,
            ledger_canister_id: self.ledger_canister_id,
            amount: self.amount.clone(),
            expires_at_ns: self.expires_at_ns,
            created_at_ns: self.created_at_ns,
            status: self.status(now_ns),
            message: self.message.clone(),
            claimed_by: self.claimed_by(),
            last_claim_failure: self.last_claim_failure.clone(),
        }
    }
}

/// SHA-256 of a claim code. Used to check a submitted code against the stored
/// hash, and — over the tip id — to derive the tip's spender subaccount.
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize().into()
}

/// The per-tip spender subaccount: `SHA-256(tip_id)`, 32 bytes, exactly the
/// width an ICRC-1 subaccount takes.
///
/// This is the load-bearing part of the no-custody model. The sender approves
/// this canister *at this subaccount only*, so the resulting allowance can pay
/// out this tip and nothing else — a second tip from the same sender to the
/// same canister sits at a different subaccount and cannot be drawn on.
pub fn spender_subaccount(tip_id: &str) -> [u8; 32] {
    sha256(tip_id.as_bytes())
}

/// Constant-time comparison of a submitted claim code against the stored hash.
///
/// Guessing a 128-bit code is the real barrier here, not comparison timing, but
/// a byte-by-byte early return leaks a prefix oracle for free and there is no
/// reason to hand it over.
///
/// Takes the code **by value**: a claim code is checked once and has no further
/// use, so consuming it keeps the plaintext from lingering in a caller's scope.
pub fn claim_code_matches(stored_hash: &[u8], submitted_code: String) -> bool {
    let submitted = sha256(&submitted_code.into_bytes());
    if stored_hash.len() != submitted.len() {
        return false;
    }
    stored_hash
        .iter()
        .zip(submitted.iter())
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

/// Prefix of every message a claim key signs, so that its signature cannot pass
/// for one over anything else.
const CLAIM_SIGNATURE_DOMAIN: &[u8] = b"oisy-tip-claim";

/// What a claim signs: the tip and the principal it claims for. The tip id
/// carries its length, so no other id and principal give the same bytes. `None`
/// for an id too long to carry it, which [`validate_tip_id`] refuses anyway.
pub fn claim_message(tip_id: &str, claimer: Principal) -> Option<Vec<u8>> {
    let tip_id = tip_id.as_bytes();
    let tip_id_length = u8::try_from(tip_id.len()).ok()?;
    let claimer = claimer.as_slice();
    let mut message =
        Vec::with_capacity(CLAIM_SIGNATURE_DOMAIN.len() + 1 + tip_id.len() + claimer.len());
    message.extend_from_slice(CLAIM_SIGNATURE_DOMAIN);
    message.push(tip_id_length);
    message.extend_from_slice(tip_id);
    message.extend_from_slice(claimer);
    Some(message)
}

/// Whether `signature` is the claim key's signature over [`claim_message`] for
/// this tip and `claimer`. Made by anyone else, or for another principal, it is
/// not.
pub fn claim_signature_matches(
    public_key: &[u8],
    tip_id: &str,
    claimer: Principal,
    signature: &[u8],
) -> bool {
    let Ok(public_key) = PublicKey::deserialize_raw(public_key) else {
        return false;
    };
    claim_message(tip_id, claimer)
        .is_some_and(|message| public_key.verify_signature(&message, signature).is_ok())
}

/// The canonical encoding of the neutral point, the one key of small order that is also
/// torsion-free.
const NEUTRAL_POINT: [u8; 32] = {
    let mut point = [0u8; 32];
    point[0] = 1;
    point
};

/// A claim key, when given, has to be a canonical Ed25519 key of prime order:
/// with a key of small order, signatures could be made without its private key.
/// Torsion-free leaves only the neutral point of small order, refused by itself.
pub fn validate_claim_public_key(public_key: Option<&[u8]>) -> Result<(), TipError> {
    let Some(public_key) = public_key else {
        return Ok(());
    };
    match PublicKey::deserialize_raw(public_key) {
        Ok(key) if key.is_canonical() && key.is_torsion_free() && public_key != NEUTRAL_POINT => {
            Ok(())
        }
        _ => Err(TipError::InvalidClaimCodeHash),
    }
}

pub fn validate_tip_id(tip_id: &str) -> Result<(), TipError> {
    if tip_id.is_empty() || tip_id.len() > MAX_TIP_ID_BYTES as usize {
        return Err(TipError::InvalidTipId);
    }
    Ok(())
}

pub fn validate_claim_code_hash(hash: &[u8]) -> Result<(), TipError> {
    if hash.len() != TIP_CLAIM_CODE_HASH_BYTES {
        return Err(TipError::InvalidClaimCodeHash);
    }
    Ok(())
}

pub fn validate_message(message: Option<&str>) -> Result<(), TipError> {
    if let Some(message) = message {
        if message.chars().count() > MAX_TIP_MESSAGE_CHARS {
            return Err(TipError::MessageTooLong);
        }
    }
    Ok(())
}

/// Validates the requested expiry is strictly in the future and no further out
/// than [`MAX_TIP_EXPIRY_NS`] — defense-in-depth against a client bypassing the
/// UI's expiry options to encumber a balance indefinitely.
pub fn validate_expiry(expires_at_ns: u64, now_ns: u64) -> Result<(), TipError> {
    if expires_at_ns <= now_ns || expires_at_ns - now_ns > MAX_TIP_EXPIRY_NS {
        return Err(TipError::InvalidExpiry);
    }
    Ok(())
}

/// The minimum tip is one ledger fee.
///
/// This is the answer to "minimum amount per token" without a per-token table
/// to maintain: below the cost of moving it, a tip is spam by construction, and
/// the ledger already tells us that number.
pub fn validate_amount(amount: &Nat, ledger_fee: &Nat) -> Result<(), TipError> {
    if amount == &Nat::from(0u8) || amount < ledger_fee {
        return Err(TipError::AmountTooSmall);
    }
    Ok(())
}

/// Refuses an amount wider than [`MAX_TIP_AMOUNT_BITS`]. No allowance can
/// cover it, so the answer is the one a ledger would give, `Uncovered` — but
/// without asking one, so the width check runs before any ledger call.
pub fn validate_amount_width(amount: &Nat) -> Result<(), TipError> {
    if amount.0.bits() > MAX_TIP_AMOUNT_BITS {
        return Err(TipError::Uncovered);
    }
    Ok(())
}

/// The block index a `Claimed` record keeps: the ledger's answer, capped at
/// `u64::MAX`. The value comes from whichever ledger the sender named, decoded
/// with no size limit, so without the cap it would be the one number in the
/// record with no fixed width. No ledger reaches 2^64 blocks, so the cap never
/// changes a real index.
pub fn stored_block_index(block_index: &Nat) -> Nat {
    Nat::from(u64::try_from(&block_index.0).unwrap_or(u64::MAX))
}

/// Whether creating another tip would exceed the per-sender active-tip cap.
pub fn new_tip_exceeds_cap(active_count: usize) -> bool {
    active_count >= MAX_TIPS_PER_USER
}

#[cfg(test)]
mod tests {
    use pretty_assertions::assert_eq;

    use super::*;

    const ONE_SEC: u64 = 1_000_000_000;

    fn principal(id: u8) -> Principal {
        Principal::from_slice(&[id])
    }

    fn record(state: TipState, expires_at_ns: u64) -> TipRecord {
        TipRecord {
            sender: principal(1),
            ledger_canister_id: principal(9),
            amount: Nat::from(1_000u64),
            expires_at_ns,
            created_at_ns: 0,
            message: Some("thanks!".to_string()),
            claim_code_hash: ByteBuf::from(sha256(b"code").to_vec()),
            state,
            terminal_at_ns: None,
            last_claim_failure: None,
            payout_created_at_ns: None,
            failed_payouts: None,
            claim_public_key: None,
        }
    }

    #[test]
    fn tip_id_bounds() {
        assert_eq!(validate_tip_id(""), Err(TipError::InvalidTipId));
        assert!(validate_tip_id("a").is_ok());
        assert!(validate_tip_id(&"a".repeat(MAX_TIP_ID_BYTES as usize)).is_ok());
        assert_eq!(
            validate_tip_id(&"a".repeat(MAX_TIP_ID_BYTES as usize + 1)),
            Err(TipError::InvalidTipId)
        );
    }

    #[test]
    fn claim_code_hash_must_be_exactly_sha256_wide() {
        assert!(validate_claim_code_hash(&[0u8; TIP_CLAIM_CODE_HASH_BYTES]).is_ok());
        assert_eq!(
            validate_claim_code_hash(&[0u8; TIP_CLAIM_CODE_HASH_BYTES - 1]),
            Err(TipError::InvalidClaimCodeHash)
        );
        assert_eq!(
            validate_claim_code_hash(&[0u8; TIP_CLAIM_CODE_HASH_BYTES + 1]),
            Err(TipError::InvalidClaimCodeHash)
        );
        assert_eq!(
            validate_claim_code_hash(&[]),
            Err(TipError::InvalidClaimCodeHash)
        );
    }

    #[test]
    fn message_limit_counts_characters_not_bytes() {
        assert!(validate_message(None).is_ok());
        assert!(validate_message(Some("")).is_ok());
        assert!(validate_message(Some(&"a".repeat(MAX_TIP_MESSAGE_CHARS))).is_ok());
        assert_eq!(
            validate_message(Some(&"a".repeat(MAX_TIP_MESSAGE_CHARS + 1))),
            Err(TipError::MessageTooLong)
        );
        // A 4-byte emoji is one character: 250 of them fit, 251 do not. Counting
        // bytes here would reject a message the UI presents as well within limit.
        assert!(validate_message(Some(&"🎉".repeat(MAX_TIP_MESSAGE_CHARS))).is_ok());
        assert_eq!(
            validate_message(Some(&"🎉".repeat(MAX_TIP_MESSAGE_CHARS + 1))),
            Err(TipError::MessageTooLong)
        );
    }

    #[test]
    fn expiry_must_be_in_the_future_and_bounded() {
        let now = 1_000 * ONE_SEC;
        assert_eq!(validate_expiry(now, now), Err(TipError::InvalidExpiry));
        assert_eq!(validate_expiry(now - 1, now), Err(TipError::InvalidExpiry));
        assert!(validate_expiry(now + ONE_SEC, now).is_ok());
        assert!(validate_expiry(now + MAX_TIP_EXPIRY_NS, now).is_ok());
        assert_eq!(
            validate_expiry(now + MAX_TIP_EXPIRY_NS + 1, now),
            Err(TipError::InvalidExpiry)
        );
    }

    #[test]
    fn minimum_tip_is_one_ledger_fee() {
        let fee = Nat::from(10_000u64);
        assert_eq!(
            validate_amount(&Nat::from(0u8), &fee),
            Err(TipError::AmountTooSmall)
        );
        assert_eq!(
            validate_amount(&Nat::from(9_999u64), &fee),
            Err(TipError::AmountTooSmall)
        );
        assert!(validate_amount(&fee, &fee).is_ok());
        assert!(validate_amount(&Nat::from(10_001u64), &fee).is_ok());
    }

    #[test]
    fn amount_width_boundary() {
        let widest = Nat::from(u128::MAX) * Nat::from(u128::MAX);
        assert_eq!(widest.0.bits(), MAX_TIP_AMOUNT_BITS);
        assert!(validate_amount_width(&widest).is_ok());
        assert!(validate_amount_width(&Nat::from(1u8)).is_ok());
        assert_eq!(
            validate_amount_width(&(widest * Nat::from(2u8))),
            Err(TipError::Uncovered)
        );
    }

    #[test]
    fn stored_block_index_keeps_64_bits_and_caps_the_rest() {
        let widest = Nat::from(u64::MAX);
        assert_eq!(stored_block_index(&Nat::from(7u8)), Nat::from(7u8));
        assert_eq!(stored_block_index(&widest), widest);
        assert_eq!(
            stored_block_index(&(widest.clone() + Nat::from(1u8))),
            widest,
            "one past 64 bits is stored at the cap"
        );
        assert_eq!(
            stored_block_index(&(Nat::from(u128::MAX) * Nat::from(u128::MAX))),
            widest,
            "and so is any wider answer"
        );
    }

    #[test]
    fn cap_boundary() {
        assert!(!new_tip_exceeds_cap(MAX_TIPS_PER_USER - 1));
        assert!(new_tip_exceeds_cap(MAX_TIPS_PER_USER));
    }

    #[test]
    fn claim_code_matches_only_the_right_code() {
        let stored = sha256(b"the-real-code");
        assert!(claim_code_matches(&stored, "the-real-code".to_string()));
        assert!(!claim_code_matches(&stored, "the-real-cod".to_string()));
        assert!(!claim_code_matches(&stored, String::new()));
        // A stored hash of the wrong width can never match, and must not panic.
        assert!(!claim_code_matches(
            &stored[..31],
            "the-real-code".to_string()
        ));
    }

    /// The claim key of the fixed vector below: its raw 32-byte private key.
    const VECTOR_PRIVATE_KEY: [u8; 32] = [7u8; 32];
    const VECTOR_TIP_ID: &str = "AbCdEfGhIjKlMnOpQrStUv";
    /// `ea4a…`: the public key of [`VECTOR_PRIVATE_KEY`].
    const VECTOR_PUBLIC_KEY: &str =
        "ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c";
    /// Ed25519 signatures are deterministic, so the wallet's spec pins the same bytes for the
    /// same key, tip and principal: the two sides sign and check one message.
    const VECTOR_SIGNATURE: &str = "e11db74d71642283b022081ed690ad4c053ac899815bd8baaf65950f9e0cbc92\
                                    4409bb89e78b3cde50bf7c1525dae2349d28846faca2f1f9ac1189ff44d29705";

    fn vector_claimer() -> Principal {
        Principal::from_slice(&[0xab; 29])
    }

    fn vector_key() -> ic_ed25519::PrivateKey {
        ic_ed25519::PrivateKey::deserialize_raw_32(&VECTOR_PRIVATE_KEY)
    }

    fn sign_claim(tip_id: &str, claimer: Principal) -> Vec<u8> {
        vector_key()
            .sign_message(&claim_message(tip_id, claimer).unwrap())
            .to_vec()
    }

    fn keyed_record() -> TipRecord {
        TipRecord {
            claim_public_key: Some(ByteBuf::from(
                vector_key().public_key().serialize_raw().to_vec(),
            )),
            ..record(TipState::Reserved, 100)
        }
    }

    fn claim_request(
        tip_id: &str,
        claim_code: String,
        signature: Option<&[u8]>,
    ) -> TipClaimRequest {
        TipClaimRequest {
            tip_id: tip_id.to_string(),
            claim_code,
            claim_signature: signature.map(|signature| ByteBuf::from(signature.to_vec())),
        }
    }

    #[test]
    fn the_claim_message_and_its_signature_match_the_wallet_vector() {
        let message = claim_message(VECTOR_TIP_ID, vector_claimer()).unwrap();
        assert_eq!(&message[..14], b"oisy-tip-claim");
        assert_eq!(message[14], 22, "the tip id carries its length");
        assert_eq!(&message[15..37], VECTOR_TIP_ID.as_bytes());
        assert_eq!(&message[37..], &[0xab; 29]);

        assert_eq!(
            hex::encode(vector_key().public_key().serialize_raw()),
            VECTOR_PUBLIC_KEY
        );
        assert_eq!(
            hex::encode(sign_claim(VECTOR_TIP_ID, vector_claimer())),
            VECTOR_SIGNATURE.replace(char::is_whitespace, "")
        );
    }

    #[test]
    fn a_tip_with_a_claim_key_takes_its_signature_for_that_claimer_only() {
        let tip = keyed_record();
        let claimer = vector_claimer();
        let signature = sign_claim(VECTOR_TIP_ID, claimer);

        assert!(tip.accepts_claim(
            claimer,
            claim_request(VECTOR_TIP_ID, String::new(), Some(&signature))
        ));
        assert!(
            !tip.accepts_claim(
                principal(2),
                claim_request(VECTOR_TIP_ID, String::new(), Some(&signature))
            ),
            "another principal sending the same signature is refused"
        );
        assert!(
            !tip.accepts_claim(
                claimer,
                claim_request("another-tip", String::new(), Some(&signature))
            ),
            "a signature for one tip does not open another"
        );
        assert!(
            !tip.accepts_claim(
                claimer,
                claim_request(VECTOR_TIP_ID, "code".to_string(), None)
            ),
            "the right code without a signature is refused"
        );
        assert!(!tip.accepts_claim(
            claimer,
            claim_request(VECTOR_TIP_ID, String::new(), Some(&[0u8; 64]))
        ));
        assert!(!tip.accepts_claim(
            claimer,
            claim_request(VECTOR_TIP_ID, String::new(), Some(&signature[..63]))
        ));
        assert_eq!(tip.to_public().claim_by_signature, Some(true));
    }

    #[test]
    fn a_tip_without_a_claim_key_takes_its_code_only() {
        let tip = record(TipState::Reserved, 100);
        let claimer = vector_claimer();
        let signature = sign_claim(VECTOR_TIP_ID, claimer);

        assert!(tip.accepts_claim(
            claimer,
            claim_request(VECTOR_TIP_ID, "code".to_string(), None)
        ));
        assert!(!tip.accepts_claim(
            claimer,
            claim_request(VECTOR_TIP_ID, "wrong".to_string(), None)
        ));
        assert!(
            !tip.accepts_claim(
                claimer,
                claim_request(VECTOR_TIP_ID, String::new(), Some(&signature))
            ),
            "a signature does not stand in for the code of a tip without a key"
        );
        assert_eq!(tip.to_public().claim_by_signature, Some(false));
    }

    #[test]
    fn a_claim_key_has_to_be_a_canonical_key_of_prime_order() {
        assert_eq!(validate_claim_public_key(None), Ok(()));
        let key = vector_key().public_key().serialize_raw();
        assert_eq!(validate_claim_public_key(Some(&key)), Ok(()));
        assert_eq!(
            validate_claim_public_key(Some(&key[..31])),
            Err(TipError::InvalidClaimCodeHash)
        );
        // The neutral point: a signature for it can be made without any private key.
        assert_eq!(
            validate_claim_public_key(Some(&NEUTRAL_POINT)),
            Err(TipError::InvalidClaimCodeHash)
        );
        // A point of order 2, which is not torsion-free.
        let mut order_two = [0xffu8; 32];
        order_two[0] = 0xec;
        order_two[31] = 0x7f;
        assert_eq!(
            validate_claim_public_key(Some(&order_two)),
            Err(TipError::InvalidClaimCodeHash)
        );
    }

    #[test]
    fn spender_subaccount_is_per_tip_and_deterministic() {
        let a = spender_subaccount("tip-a");
        assert_eq!(a, spender_subaccount("tip-a"));
        assert_ne!(
            a,
            spender_subaccount("tip-b"),
            "two tips must never share a spender subaccount — that isolation is what \
             keeps one tip's allowance unusable for another"
        );
        assert_eq!(a.len(), 32, "an ICRC-1 subaccount is 32 bytes wide");
    }

    #[test]
    fn reserved_tip_is_claimable_until_it_expires() {
        let tip = record(TipState::Reserved, 100);
        assert!(tip.is_claimable(99));
        assert!(!tip.is_claimable(100), "expiry is inclusive");
        assert!(!tip.is_claimable(101));
        assert_eq!(tip.status(99), TipStatus::Reserved);
        assert_eq!(tip.status(100), TipStatus::Expired);
    }

    #[test]
    fn a_failed_claim_shows_as_failed_only_while_the_tip_is_still_live() {
        let now = 10 * ONE_SEC;
        let failure = Some(TipClaimFailure {
            at_ns: now - ONE_SEC,
            reason: TipClaimFailureReason::TransferFailed,
        });

        // Live and untouched vs live and already failed: the distinction the
        // status exists to make, since only the second is actionable.
        let live = record(TipState::Reserved, now + ONE_SEC);
        assert_eq!(live.status(now), TipStatus::Reserved);
        assert_eq!(
            TipRecord {
                last_claim_failure: failure.clone(),
                ..live
            }
            .status(now),
            TipStatus::Failed
        );

        // Expiry outranks it: past the deadline there is nothing to act on.
        assert_eq!(
            TipRecord {
                last_claim_failure: failure.clone(),
                ..record(TipState::Reserved, now - ONE_SEC)
            }
            .status(now),
            TipStatus::Expired
        );

        // And a tip that failed once, then paid out, reads as Claimed — while
        // still carrying the failure, so History can say it was not first time
        // lucky.
        let claimed = TipRecord {
            last_claim_failure: failure.clone(),
            ..record(
                TipState::Claimed {
                    claimer: principal(2),
                    block_index: Nat::from(1u64),
                    claimed_at_ns: now,
                },
                now + ONE_SEC,
            )
        };
        assert_eq!(claimed.status(now), TipStatus::Claimed);
        assert_eq!(
            claimed.to_my_tip("t".to_string(), now).last_claim_failure,
            failure
        );

        assert_eq!(
            TipRecord {
                last_claim_failure: failure,
                ..record(TipState::Cancelled, now + ONE_SEC)
            }
            .status(now),
            TipStatus::Cancelled
        );
    }

    #[test]
    fn claimed_and_cancelled_are_terminal() {
        let claimed = record(
            TipState::Claimed {
                claimer: principal(2),
                block_index: Nat::from(7u64),
                claimed_at_ns: 50,
            },
            100,
        );
        assert!(!claimed.is_claimable(99));
        assert_eq!(claimed.status(99), TipStatus::Claimed);
        assert_eq!(
            claimed.status(101),
            TipStatus::Claimed,
            "a claimed tip does not become Expired once its deadline passes"
        );
        assert_eq!(claimed.claimed_by(), Some(principal(2)));

        let cancelled = record(TipState::Cancelled, 100);
        assert!(!cancelled.is_claimable(99));
        assert_eq!(cancelled.status(99), TipStatus::Cancelled);
        assert_eq!(cancelled.claimed_by(), None);
    }

    #[test]
    fn an_in_flight_claim_blocks_others_until_it_times_out() {
        let started = 1_000 * ONE_SEC;
        let tip = TipRecord {
            payout_created_at_ns: Some(started),
            ..record(
                TipState::Claiming {
                    claimer: principal(2),
                    started_at_ns: started,
                },
                started + MAX_TIP_EXPIRY_NS,
            )
        };

        assert!(tip.has_claim_in_flight(started));
        assert!(
            !tip.is_claimable(started),
            "no second payout while in flight"
        );
        assert!(tip.has_claim_in_flight(started + TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS - 1));

        // Past the window the tip may be claimed again (by its own claimer, see
        // `is_claimable_by`) — otherwise a claim interrupted by an upgrade would
        // strand the tip forever.
        assert!(!tip.has_claim_in_flight(started + TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS));
        assert!(tip.is_claimable(started + TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS));

        assert_eq!(
            tip.status(started),
            TipStatus::Reserved,
            "an attempt is not a payout: History still reads Reserved"
        );
    }

    #[test]
    fn a_claim_left_without_an_answer_passes_to_its_own_claimer_only() {
        let claimer = principal(2);
        let started = 1_000 * ONE_SEC;
        let lapsed = started + TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS;
        let tip = TipRecord {
            payout_created_at_ns: Some(started),
            ..record(
                TipState::Claiming {
                    claimer,
                    started_at_ns: started,
                },
                started + MAX_TIP_EXPIRY_NS,
            )
        };

        assert!(
            !tip.is_claimable_by(claimer, started),
            "not while it is still in flight"
        );
        assert!(
            tip.is_claimable_by(claimer, lapsed),
            "its claimer's retry is the same transfer to the ledger"
        );
        assert!(
            !tip.is_claimable_by(principal(3), lapsed),
            "anyone else's payout would be a second transfer"
        );

        let untouched = record(TipState::Reserved, started + MAX_TIP_EXPIRY_NS);
        assert!(
            untouched.is_claimable_by(principal(3), started),
            "an untouched tip is open to whoever holds the link"
        );
    }

    /// A claim left without an answer stays with its claimer past its stamp's
    /// window: the retry is a new transaction then, which the allowance keeps
    /// from paying twice.
    #[test]
    fn a_claim_left_without_an_answer_stays_with_its_claimer_past_its_stamps_window() {
        let claimer = principal(2);
        let started = 1_000 * ONE_SEC;
        let tip = TipRecord {
            payout_created_at_ns: Some(started),
            ..record(
                TipState::Claiming {
                    claimer,
                    started_at_ns: started,
                },
                started + MAX_TIP_EXPIRY_NS,
            )
        };

        assert!(
            tip.is_claimable_by(claimer, started + TIP_PAYOUT_DEDUP_WINDOW_NS - 1),
            "its retry is still the same transaction"
        );
        let past = started + TIP_PAYOUT_DEDUP_WINDOW_NS;
        assert!(tip.is_claimable_by(claimer, past), "and past it");
        assert!(
            !tip.is_claimable_by(principal(3), past),
            "still by its own claimer only"
        );
        assert!(!tip.has_claim_in_flight(past));

        let unstamped = TipRecord {
            payout_created_at_ns: None,
            ..tip
        };
        assert!(
            unstamped.is_claimable_by(claimer, started + TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS),
            "nor a claim with no stamp to match, whose retry is a new transaction too"
        );
    }

    /// What a retry is allowed to change, and what it is not.
    ///
    /// The in-flight guard has to move with each attempt — that is how a claim
    /// whose reply never came back stops blocking the tip. The payout's
    /// `created_at_time` has to do the opposite: if it moved with the attempt,
    /// the retry would be a *different* transaction, the ledger would have
    /// nothing to match it against, and the one thing the stamp exists to buy
    /// would be gone. Both live on the same record, which is why this is worth
    /// nailing down.
    #[test]
    fn a_retry_keeps_the_payout_stamp_and_moves_only_the_in_flight_guard() {
        let claimer = principal(2);
        let first_attempt = 1_000 * ONE_SEC;
        let tip = record(TipState::Reserved, first_attempt + MAX_TIP_EXPIRY_NS);

        let (claiming, pinned) = tip.start_claim(claimer, first_attempt);
        assert_eq!(pinned, first_attempt, "the first attempt sets the stamp");
        assert_eq!(claiming.payout_created_at_ns, Some(first_attempt));

        // The attempt lapses and the tip goes back into the pool, carrying the
        // stamp with it — exactly what `release_claim` writes.
        let released = TipRecord {
            state: TipState::Reserved,
            ..claiming
        };

        let retry = first_attempt + TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS;
        let (retried, reused) = released.start_claim(claimer, retry);
        assert_eq!(
            reused, first_attempt,
            "a retry sends the first attempt's transaction, or the ledger cannot \
             tell it is the same one"
        );
        assert_eq!(retried.payout_created_at_ns, Some(first_attempt));
        assert!(
            matches!(
                retried.state,
                TipState::Claiming { started_at_ns, .. } if started_at_ns == retry
            ),
            "while the in-flight guard restarts, so the next takeover is timed \
             from this attempt and not the first"
        );

        // A different claimer inherits it harmlessly: their `to` account already
        // makes their payout a different transaction.
        let (_, inherited) = TipRecord {
            state: TipState::Reserved,
            ..retried.clone()
        }
        .start_claim(principal(3), retry + ONE_SEC);
        assert_eq!(inherited, first_attempt);
    }

    /// Past the ledger's window a pinned stamp is worse than none: it would be
    /// answered `TooOld` on every attempt, leaving a live tip permanently
    /// unclaimable. Renewing costs the deduplication the stamp bought, which is
    /// the honest price of a ledger that no longer remembers.
    #[test]
    fn a_payout_stamp_is_renewed_once_the_ledger_can_no_longer_match_it() {
        let claimer = principal(2);
        let first_attempt = 1_000 * ONE_SEC;
        let tip = record(TipState::Reserved, first_attempt + MAX_TIP_EXPIRY_NS);
        let (claiming, _) = tip.start_claim(claimer, first_attempt);
        let released = TipRecord {
            state: TipState::Reserved,
            ..claiming
        };

        let last_moment = first_attempt + TIP_PAYOUT_DEDUP_WINDOW_NS - 1;
        assert_eq!(
            released.clone().start_claim(claimer, last_moment).1,
            first_attempt,
            "inside the window the stamp still stands"
        );

        let past_it = first_attempt + TIP_PAYOUT_DEDUP_WINDOW_NS;
        let (renewed, fresh) = released.clone().start_claim(claimer, past_it);
        assert_eq!(fresh, past_it, "the boundary is where it is renewed");
        assert_eq!(renewed.payout_created_at_ns, Some(past_it));

        // And a stamp the ledger refused outright is retired by `release_claim`,
        // which lands here as a record with none.
        let retired = TipRecord {
            state: TipState::Reserved,
            payout_created_at_ns: None,
            ..released
        };
        let within_the_window = first_attempt + ONE_SEC;
        assert_eq!(
            retired.start_claim(claimer, within_the_window).1,
            within_the_window,
            "a retired stamp is never resurrected, however recent it was"
        );
    }

    /// A failed attempt must hand the stamp to the next one untouched. This is the
    /// step between two attempts that the in-memory test above cannot see: the
    /// stamp only helps a retry if the write that returns the tip to `Reserved`
    /// leaves it alone.
    #[test]
    fn a_failed_attempt_keeps_the_payout_stamp_unless_the_ledger_refused_it() {
        let stamped = TipRecord {
            payout_created_at_ns: Some(5),
            ..record(
                TipState::Claiming {
                    claimer: principal(2),
                    started_at_ns: 5,
                },
                1_000,
            )
        };

        let kept =
            stamped
                .clone()
                .released_after_failure(TipClaimFailureReason::TransferFailed, 9, false);
        assert_eq!(kept.payout_created_at_ns, Some(5));
        assert!(matches!(kept.state, TipState::Reserved));
        assert_eq!(
            kept.last_claim_failure,
            Some(TipClaimFailure {
                at_ns: 9,
                reason: TipClaimFailureReason::TransferFailed
            })
        );

        let retired =
            stamped.released_after_failure(TipClaimFailureReason::TransferFailed, 9, true);
        assert_eq!(
            retired.payout_created_at_ns, None,
            "a stamp the ledger refused is dropped, so the next attempt pins a fresh one"
        );
        assert!(matches!(retired.state, TipState::Reserved));
    }

    #[test]
    fn a_tip_ends_at_its_third_refused_payout() {
        let claimer = principal(2);
        let deadline = 1_000 * ONE_SEC;
        let mut tip = record(TipState::Reserved, deadline);

        for refusal in 1..MAX_FAILED_TIP_PAYOUTS {
            let at = u64::from(refusal) * ONE_SEC;
            tip = tip.start_claim(claimer, at).0.released_after_failure(
                TipClaimFailureReason::Uncovered,
                at,
                false,
            );
            assert_eq!(tip.failed_payouts, Some(refusal));
            assert_eq!(
                tip.expires_at_ns, deadline,
                "refusal {refusal} leaves the deadline alone"
            );
            assert!(tip.is_claimable(at));
            assert_eq!(tip.status(at), TipStatus::Failed);
        }

        let last = u64::from(MAX_FAILED_TIP_PAYOUTS) * ONE_SEC;
        let ended = tip.start_claim(claimer, last).0.released_after_failure(
            TipClaimFailureReason::InsufficientFunds,
            last,
            false,
        );
        assert_eq!(ended.failed_payouts, Some(MAX_FAILED_TIP_PAYOUTS));
        assert_eq!(
            ended.expires_at_ns, last,
            "the deadline moves to the refusal"
        );
        assert!(!ended.is_claimable(last));
        assert!(!ended.has_claim_in_flight(last));
        assert_eq!(ended.status(last), TipStatus::Expired);
        assert_eq!(
            ended.last_claim_failure,
            Some(TipClaimFailure {
                at_ns: last,
                reason: TipClaimFailureReason::InsufficientFunds
            }),
            "History keeps why it ended"
        );
    }

    /// A refusal can come back after the deadline, since the ledger answers up
    /// to a call's timeout later. Ending the tip must not move it later.
    #[test]
    fn ending_a_tip_never_moves_its_deadline_later() {
        let tip = TipRecord {
            failed_payouts: Some(MAX_FAILED_TIP_PAYOUTS - 1),
            ..record(
                TipState::Claiming {
                    claimer: principal(2),
                    started_at_ns: 5,
                },
                100,
            )
        };

        let ended = tip.released_after_failure(TipClaimFailureReason::TransferFailed, 150, false);
        assert_eq!(ended.failed_payouts, Some(MAX_FAILED_TIP_PAYOUTS));
        assert_eq!(ended.expires_at_ns, 100);
    }

    /// A retry of a payout with no answer refused for a used-up allowance ends
    /// the tip: nothing is left to pay out, whether the earlier payout used the
    /// allowance or the sender took it back.
    #[test]
    fn a_used_up_allowance_ends_a_tip_whose_payout_had_no_answer() {
        let unanswered = TipState::Claiming {
            claimer: principal(2),
            started_at_ns: 5,
        };
        let retrying = TipRecord {
            failed_payouts: Some(1),
            payout_created_at_ns: Some(400),
            ..record(
                TipState::Claiming {
                    claimer: principal(2),
                    started_at_ns: 400,
                },
                1_000,
            )
        };

        let ended = retrying.clone().returned_to_unanswered_claim(
            unanswered.clone(),
            TipClaimFailureReason::Uncovered,
            401,
            false,
        );
        assert_eq!(
            ended.expires_at_ns, 401,
            "the deadline moves to the refusal"
        );
        assert_eq!(ended.failed_payouts, Some(1), "without counting it");
        assert!(!ended.is_claimable_by(principal(2), 401));
        assert_eq!(ended.status(401), TipStatus::Expired);

        let late = retrying.returned_to_unanswered_claim(
            unanswered,
            TipClaimFailureReason::Uncovered,
            2_000,
            false,
        );
        assert_eq!(late.expires_at_ns, 1_000, "never later than it was");
    }

    /// A failed retry of a payout with no answer goes back to that claim and
    /// leaves the count, and so the deadline, as they were.
    #[test]
    fn a_failed_retry_of_a_payout_with_no_answer_does_not_count() {
        let unanswered = TipState::Claiming {
            claimer: principal(2),
            started_at_ns: 5,
        };
        let retrying = TipRecord {
            failed_payouts: Some(MAX_FAILED_TIP_PAYOUTS - 1),
            payout_created_at_ns: Some(5),
            ..record(
                TipState::Claiming {
                    claimer: principal(2),
                    started_at_ns: 400,
                },
                1_000,
            )
        };

        let back = retrying.returned_to_unanswered_claim(
            unanswered,
            TipClaimFailureReason::TransferFailed,
            401,
            false,
        );
        assert!(matches!(
            back.state,
            TipState::Claiming { claimer, started_at_ns: 5 } if claimer == principal(2)
        ));
        assert_eq!(back.failed_payouts, Some(MAX_FAILED_TIP_PAYOUTS - 1));
        assert_eq!(back.expires_at_ns, 1_000, "the tip does not end");
        assert_eq!(back.payout_created_at_ns, Some(5));
        assert_eq!(
            back.last_claim_failure,
            Some(TipClaimFailure {
                at_ns: 401,
                reason: TipClaimFailureReason::TransferFailed
            })
        );
    }

    /// The shape a row had before the payout stamp existed. Rows like this are in
    /// stable memory on every canister already running tips, and must keep
    /// decoding — candid reads the missing trailing `opt` as `None`, which this
    /// pins rather than assumes.
    #[derive(CandidType, Deserialize)]
    struct RecordBeforeThePayoutStamp {
        sender: Principal,
        ledger_canister_id: Principal,
        amount: Nat,
        expires_at_ns: u64,
        created_at_ns: u64,
        message: Option<String>,
        claim_code_hash: ByteBuf,
        state: TipState,
        terminal_at_ns: Option<u64>,
        last_claim_failure: Option<TipClaimFailure>,
    }

    #[test]
    fn a_row_written_before_the_payout_stamp_still_decodes_and_the_stamp_round_trips() {
        let old = RecordBeforeThePayoutStamp {
            sender: principal(1),
            ledger_canister_id: principal(9),
            amount: Nat::from(1_000u64),
            expires_at_ns: 100,
            created_at_ns: 7,
            message: Some("thanks!".to_string()),
            claim_code_hash: ByteBuf::from(sha256(b"code").to_vec()),
            state: TipState::Reserved,
            terminal_at_ns: None,
            last_claim_failure: None,
        };

        let decoded: TipRecord =
            candid::decode_one(&candid::encode_one(&old).unwrap()).expect("an old row decodes");
        assert_eq!(decoded.payout_created_at_ns, None);
        assert_eq!(decoded.amount, Nat::from(1_000u64));
        assert_eq!(decoded.created_at_ns, 7);
        assert!(matches!(decoded.state, TipState::Reserved));

        // And the new field survives a write and a read, which is what a stamp
        // pinned before the ledger call and read back by the retry depends on.
        let stamped = TipRecord {
            payout_created_at_ns: Some(1_234),
            ..decoded
        };
        let reread: TipRecord = candid::decode_one(&candid::encode_one(&stamped).unwrap())
            .expect("a stamped row decodes");
        assert_eq!(reread.payout_created_at_ns, Some(1_234));
    }

    /// The shape every stored row has before the count of refused payouts
    /// exists. It must keep decoding, with the count read as none.
    #[derive(CandidType, Deserialize)]
    struct RecordBeforeTheFailedPayoutCount {
        sender: Principal,
        ledger_canister_id: Principal,
        amount: Nat,
        expires_at_ns: u64,
        created_at_ns: u64,
        message: Option<String>,
        claim_code_hash: ByteBuf,
        state: TipState,
        terminal_at_ns: Option<u64>,
        last_claim_failure: Option<TipClaimFailure>,
        payout_created_at_ns: Option<u64>,
    }

    #[test]
    fn a_row_written_before_the_failed_payout_count_still_decodes_and_counts_from_none() {
        let old = RecordBeforeTheFailedPayoutCount {
            sender: principal(1),
            ledger_canister_id: principal(9),
            amount: Nat::from(1_000u64),
            expires_at_ns: 100,
            created_at_ns: 7,
            message: Some("thanks!".to_string()),
            claim_code_hash: ByteBuf::from(sha256(b"code").to_vec()),
            state: TipState::Claiming {
                claimer: principal(2),
                started_at_ns: 5,
            },
            terminal_at_ns: None,
            last_claim_failure: None,
            payout_created_at_ns: Some(5),
        };

        let decoded: TipRecord =
            candid::decode_one(&candid::encode_one(&old).unwrap()).expect("an old row decodes");
        assert_eq!(decoded.failed_payouts, None);
        assert_eq!(decoded.payout_created_at_ns, Some(5));
        assert_eq!(decoded.expires_at_ns, 100);

        let released = decoded.released_after_failure(TipClaimFailureReason::Uncovered, 9, false);
        assert_eq!(released.failed_payouts, Some(1));
        let reread: TipRecord = candid::decode_one(&candid::encode_one(&released).unwrap())
            .expect("a counted row decodes");
        assert_eq!(reread.failed_payouts, Some(1));
    }

    /// The shape every stored row has before claim keys exist. It must keep
    /// decoding, as a tip claimed with its code.
    #[derive(CandidType, Deserialize)]
    struct RecordBeforeTheClaimKey {
        sender: Principal,
        ledger_canister_id: Principal,
        amount: Nat,
        expires_at_ns: u64,
        created_at_ns: u64,
        message: Option<String>,
        claim_code_hash: ByteBuf,
        state: TipState,
        terminal_at_ns: Option<u64>,
        last_claim_failure: Option<TipClaimFailure>,
        payout_created_at_ns: Option<u64>,
        failed_payouts: Option<u8>,
    }

    #[test]
    fn a_row_written_before_the_claim_key_still_decodes_and_takes_its_code() {
        let old = RecordBeforeTheClaimKey {
            sender: principal(1),
            ledger_canister_id: principal(9),
            amount: Nat::from(1_000u64),
            expires_at_ns: 100,
            created_at_ns: 7,
            message: None,
            claim_code_hash: ByteBuf::from(sha256(b"code").to_vec()),
            state: TipState::Reserved,
            terminal_at_ns: None,
            last_claim_failure: None,
            payout_created_at_ns: None,
            failed_payouts: Some(1),
        };

        let decoded: TipRecord =
            candid::decode_one(&candid::encode_one(&old).unwrap()).expect("an old row decodes");
        assert_eq!(decoded.claim_public_key, None);
        assert_eq!(decoded.failed_payouts, Some(1));
        assert!(decoded.accepts_claim(
            principal(2),
            claim_request("tip-1", "code".to_string(), None)
        ));

        let keyed = keyed_record();
        let reread: TipRecord = candid::decode_one(&candid::encode_one(&keyed).unwrap())
            .expect("a row with a claim key decodes");
        assert_eq!(reread.claim_public_key, keyed.claim_public_key);
    }

    #[test]
    fn an_expired_tip_has_no_claim_in_flight() {
        let tip = record(
            TipState::Claiming {
                claimer: principal(2),
                started_at_ns: 100,
            },
            200,
        );
        assert!(tip.has_claim_in_flight(150));
        assert!(
            !tip.has_claim_in_flight(200),
            "once expired there is nothing left to be in flight for"
        );
    }

    #[test]
    fn the_anonymous_preview_carries_no_message_and_the_claim_review_does() {
        let tip = record(TipState::Reserved, 100);
        let public = tip.to_public();
        assert_eq!(public.amount, Nat::from(1_000u64));
        assert_eq!(public.expires_at_ns, 100);

        let details = tip.to_details();
        assert_eq!(details.message, Some("thanks!".to_string()));

        let mine = tip.to_my_tip("tip-1".to_string(), 99);
        assert_eq!(mine.tip_id, "tip-1");
        assert_eq!(mine.status, TipStatus::Reserved);
        assert_eq!(mine.claimed_by, None);
    }
}
