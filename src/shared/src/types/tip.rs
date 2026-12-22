//! Types for **sending a tip via link or QR code**: a sender sets aside an
//! amount of an ICRC-2 token, and whoever opens the link claims it into their
//! own wallet.
//!
//! The defining property is that **the canister never holds the tokens**. A tip
//! is an ICRC-2 allowance granted to this canister under a per-tip spender
//! subaccount, so the funds stay in the sender's account until a claim moves
//! them, and an unclaimed tip lapses on the ledger with nothing to refund. See
//! `docs/ai/spec-driven-development/specs/2026-08-05-feat-tips-via-link.md`.

use candid::{CandidType, Deserialize, Nat, Principal};
use serde_bytes::ByteBuf;

use super::{delegation::IIDelegationChain, signer::RateLimitError};

/// Maximum number of *active* (unexpired, unclaimed, uncancelled) tips one
/// sender may have outstanding. Each active tip holds an allowance against the
/// sender's own balance, so the cap bounds how much of their balance a single
/// user can encumber through this feature — and bounds our stored volume the
/// way [`super::personal_note_share::MAX_PERSONAL_NOTE_SHARES_PER_USER`] does.
pub const MAX_TIPS_PER_USER: usize = 100;

/// Most calls the canister keeps open at once to the ledgers tips name, creates
/// and claims together, in each of two shares: one for the ledgers the backend
/// lists (ICP and the main ck tokens) and one for every other ledger. Calls to
/// other ledgers never take a place from the listed ones, and at most twice this
/// many are open in total.
///
/// The ledger is whichever canister the sender named, and every open call holds
/// the cycles the system sets aside for its reply until the ledger answers or
/// the call's deadline passes. How many calls are open follows the request rate,
/// so this cap is what bounds what the feature holds at any moment, out of the
/// same balance every other call of the canister draws on. A create or
/// claim over it is answered with [`TipError::RateLimited`] before anything
/// leaves the canister. `u32` because [`RateLimitError::max_calls`] carries it.
pub const MAX_OPEN_TIP_LEDGER_CALLS: u32 = 50;

/// Most of the [`MAX_OPEN_TIP_LEDGER_CALLS`] that may be open to one ledger the
/// backend does not list. A listed ledger has no cap of its own.
///
/// A ledger is no longer called once a reply from it was over the size the
/// backend accepts, but every call already open to it by then still pays for
/// its reply. This bounds how many those can be, while leaving room for the
/// tips of several users on the same token at once. A create or claim over it
/// is answered with [`TipError::RateLimited`] before anything leaves the
/// canister.
pub const MAX_OPEN_CALLS_PER_TIP_LEDGER: u32 = 5;

/// Most payouts of one sender's tips that may fail within an hour.
///
/// A refused payout puts the tip back, so its code can call the ledger again
/// from any principal, and whether a payout pays is up to the sender. Each
/// payout that does not pay out is therefore charged to the tip's sender, and a
/// claim of one of their tips over this is answered with
/// [`TipError::RateLimited`] before anything leaves the canister. `u32` because
/// [`RateLimitError::max_calls`] carries it.
pub const MAX_FAILED_TIP_PAYOUTS_PER_SENDER: u32 = 20;

/// Upper bound on the stored `tip_id`, in bytes. The client generates a
/// 128-bit random id, base64url-encoded (22 ASCII characters); this is
/// generous headroom rather than a protocol-locked length. `u32` because it
/// feeds `ic_stable_structures::storable::Bound::Bounded.max_size` directly.
pub const MAX_TIP_ID_BYTES: u32 = 64;

/// Maximum length of the optional sender message, in **characters** (not
/// bytes) — it is user-facing text, and the design specifies 250 characters.
pub const MAX_TIP_MESSAGE_CHARS: usize = 250;

/// Maximum width, in bits, of a tip's `amount`. ICRC ledgers keep balances and
/// allowances in at most 256 bits, so a wider amount is one no allowance can
/// cover. `Nat` is variable-length on the wire, so without this bound a single
/// tip could carry megabytes of digits.
pub const MAX_TIP_AMOUNT_BITS: u64 = 256;

/// Byte length of the stored claim-code hash: SHA-256 of the claim code that
/// lives only in the link fragment. The code itself never reaches the canister
/// and no endpoint returns the hash.
pub const TIP_CLAIM_CODE_HASH_BYTES: usize = 32;

/// How much further into the future than IC time a tip's `expires_at_ns` may
/// be set (7 days — the longest expiry option in the creator UI).
/// Defense-in-depth against a client bypassing the UI to encumber a balance
/// indefinitely.
/// Largest accepted encrypted-claim-code blob. A claim code is 16 random bytes
/// base64url-encoded; AES-GCM adds a nonce and a tag, so the ciphertext is well
/// under 100 bytes. The cap is generous but bounded — the point is that this
/// store can never be used as general-purpose storage.
pub const MAX_TIP_SECRET_CIPHERTEXT_BYTES: usize = 512;

pub const MAX_TIP_EXPIRY_NS: u64 = 7 * 24 * 60 * 60 * 1_000_000_000;

/// How long a claim may stay in flight before its claimer may retry it.
///
/// A claim flips the record to "claiming" *before* awaiting the ledger, so two
/// concurrent claims can never both pay out. If the canister is upgraded
/// between that write and the ledger's reply, the record would otherwise be
/// stranded in "claiming" forever. After this window the same claimer may
/// retry, and no one else: that retry is the same transaction to the ledger,
/// which runs it once or names the block where it already ran.
pub const TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS: u64 = 5 * 60 * 1_000_000_000;

/// How long a payout keeps one transaction identity before a claim starts a
/// fresh one.
///
/// Every payout carries a `created_at_time`, pinned by the first attempt and
/// reused by later ones, so a retry is the *same* transaction to the ledger: an
/// attempt whose answer never came back is deduplicated against the block it
/// already wrote rather than paying a second time. An ICRC-1 ledger only
/// deduplicates inside its own transaction window — 24 hours on the ledgers
/// this feature targets — and refuses anything older with `TooOld`. A tip lives
/// up to [`MAX_TIP_EXPIRY_NS`], so it cannot hold one identity for its whole
/// life; an hour of headroom under the ledger's window means a retry is never
/// refused merely for being stale, at the cost of the ledger no longer being
/// able to say what became of an attempt older than this. Past it, a claim left
/// without an answer is retried as a new transaction, which the allowance the
/// app grants a tip, one payout, keeps from paying twice.
pub const TIP_PAYOUT_DEDUP_WINDOW_NS: u64 = 23 * 60 * 60 * 1_000_000_000;

/// How many payouts the ledger may refuse before the tip ends.
///
/// Every claim of a live tip is a ledger call, and a refused payout leaves the
/// tip claimable. Ending it at this count caps the payouts one tip can ask its
/// ledger for, so the ledger calls a tip can cause are bounded once it is
/// created. A payout with no answer does not count: it may have gone through,
/// and its claimer's retry has to stay possible.
pub const MAX_FAILED_TIP_PAYOUTS: u8 = 3;

/// How long a terminal tip (claimed, cancelled, or lapsed) is kept before the
/// housekeeping sweep removes it.
///
/// Unlike a note share — which is pure transient state and can go the moment it
/// expires — a finished tip is a **History row** the sender is entitled to see.
/// Keeping it for a month, then dropping it, bounds storage without erasing the
/// record of where someone's money went the day after it moved.
pub const TIP_RETENTION_AFTER_TERMINAL_NS: u64 = 30 * 24 * 60 * 60 * 1_000_000_000;

/// Upper bound on how many of a sender's tips `get_my_tips` returns, newest
/// first. Retention keeps terminal rows around, so a heavy user's History can
/// outgrow a single response; this bounds it explicitly rather than letting the
/// call fail at the message-size limit.
pub const MAX_TIPS_RETURNED: usize = 200;

/// Maximum number of tips one sender keeps stored, History included.
///
/// [`MAX_TIPS_PER_USER`] counts only live tips, and a finished one is kept for
/// [`TIP_RETENTION_AFTER_TERMINAL_NS`], so without this a sender's stored rows
/// would be bounded by how many tips they create in that window rather than by
/// a count. History never shows more than [`MAX_TIPS_RETURNED`] rows, so that
/// is the bound. It must stay above the live cap, so a new tip finds finished
/// rows to make room with unless every one of them is still `Claiming`.
pub const MAX_STORED_TIPS_PER_USER: usize = MAX_TIPS_RETURNED;

/// Create-tip request. The canister stores the tip and verifies the sender's
/// allowance covers it; it never takes custody.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct CreateTipRequest {
    /// Opaque, client-generated random id; also the map key and the `<id>` in
    /// the share link.
    pub tip_id: String,
    /// Ledger the tip is denominated in. Must be ICRC-2 capable — the sender's
    /// allowance is what makes the tip claimable.
    pub ledger_canister_id: Principal,
    /// What the claimer receives, in the ledger's base units. The sender's
    /// allowance must additionally cover one ledger fee, which the ledger
    /// draws from the allowance at claim rather than from this amount.
    pub amount: Nat,
    pub expires_at_ns: u64,
    /// Optional note shown to the claimer *after* they sign in — never in the
    /// anonymous preview.
    pub message: Option<String>,
    /// SHA-256 of the claim code held in the link fragment.
    pub claim_code_hash: ByteBuf,
    /// The sender's Internet Identity delegation chain, checked before the
    /// limit shared by all senders. Controllers need none.
    pub ii_delegation_chain: Option<IIDelegationChain>,
    /// Raw Ed25519 public key of the key pair the wallet derives from the claim
    /// code. A tip created with one is claimed with that key's signature over the
    /// tip id and the claimer's principal, never with the code itself, so what a
    /// claim sends is of use to that claimer only. `None` checks claims against
    /// `claim_code_hash` instead.
    pub claim_public_key: Option<ByteBuf>,
}

/// Identifies a tip **and** proves the caller holds its link.
///
/// One type for both `get_tip_details` and `claim_tip` on purpose: reading the
/// claim review and claiming are the same claim of authority, differing only in
/// whether they move money. Two structurally identical records would also
/// collapse into one name in the generated candid anyway — better to say so than
/// to have the interface say it for us.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct TipClaimRequest {
    pub tip_id: String,
    /// The plaintext code from the link fragment, for a tip created without a
    /// claim public key. Only ever compared against the stored hash; never
    /// persisted, never returned. Empty when `claim_signature` is given.
    pub claim_code: String,
    /// For a tip created with a claim public key: that key's signature over the
    /// tip id and the caller's principal. It shows the caller holds the link, and
    /// holds for this caller only.
    pub claim_signature: Option<ByteBuf>,
}

/// What an **anonymous** reader of a tip link sees. Deliberately excludes the
/// message, the sender, and the claimer: enough to decide whether to sign in,
/// nothing that identifies anyone.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct PublicTip {
    pub ledger_canister_id: Principal,
    pub amount: Nat,
    pub expires_at_ns: u64,
    /// Whether a claim carries `claim_signature` rather than the code. The wallet
    /// reads this in a certified call, as it does for anything that decides what
    /// it sends. `Option` so the wallet also reads the answer of a backend
    /// without it.
    pub claim_by_signature: Option<bool>,
}

/// What an authenticated claimer sees before claiming: the preview plus the
/// sender's message. The payout fee is not included — the client reads it from
/// the ledger directly (`icrc1_fee`), which is also the value the ledger will
/// actually charge.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct TipDetails {
    pub ledger_canister_id: Principal,
    pub amount: Nat,
    pub expires_at_ns: u64,
    pub message: Option<String>,
}

/// Lifecycle as the **sender** sees it in History.
///
/// `Uncovered` is deliberately absent: it is not a stored state but the
/// outcome of a claim attempt against an allowance the sender has since spent,
/// reduced or revoked. Reporting it here would mean querying every tip's
/// allowance on every History read; it surfaces on the claim path instead, as
/// [`TipError::Uncovered`].
#[derive(CandidType, Deserialize, Clone, Copy, Debug, Eq, PartialEq)]
pub enum TipStatus {
    /// Funds are authorised in the sender's own account, waiting for a claimer.
    Reserved,
    /// Somebody tried to claim and the payout did not go through, and the tip is
    /// still live. The code stays valid, so this is the one status the sender can
    /// act on — typically by topping up the account the tip draws from.
    ///
    /// Distinct from `Reserved` precisely because it is actionable: without it a
    /// tip nobody has touched and a tip that has already failed a claimer look
    /// identical in History.
    Failed,
    /// A claimer moved the tokens.
    Claimed,
    /// The deadline passed unclaimed. Nothing was ever transferred, so nothing
    /// is returned — the allowance simply lapsed on the ledger.
    Expired,
    /// The sender revoked it before anyone claimed.
    Cancelled,
}

/// Why a claim attempt did not pay out.
///
/// Three outcomes, and the split is by what the sender can do about it.
/// `Uncovered` is the reservation having been reduced or revoked, so the link is
/// dead and only a new tip fixes it. `InsufficientFunds` is the reservation
/// standing but the money not being there, so the same link works again once
/// they top up. `TransferFailed` is everything else — the ledger refusing or
/// failing to answer — where retrying is the whole advice.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub enum TipClaimFailureReason {
    Uncovered,
    /// The sender's account no longer holds the amount. Distinct from
    /// `Uncovered`: the reservation is still granted, the money is simply not
    /// there, so topping up makes the same link work again.
    InsufficientFunds,
    TransferFailed,
}

/// The most recent failed claim on a tip. Returned only to the tip's own sender.
///
/// Deliberately not the ledger's error text: that is written for an operator, it
/// can name balances, and it has no business being rendered to a user.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct TipClaimFailure {
    pub at_ns: u64,
    pub reason: TipClaimFailureReason,
}

/// One of the caller's own tips, as returned by `get_my_tips`.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct MyTip {
    pub tip_id: String,
    pub ledger_canister_id: Principal,
    pub amount: Nat,
    pub expires_at_ns: u64,
    pub created_at_ns: u64,
    pub status: TipStatus,
    pub message: Option<String>,
    /// Set once claimed. The sender learns who claimed their tip; the claim
    /// screen discloses this before the claimer commits.
    pub claimed_by: Option<Principal>,
    /// The most recent claim that did not pay out, if any. Present alongside
    /// `status = Failed` for a live tip, and kept afterwards so a tip that
    /// eventually succeeded can still show it was not first time lucky.
    pub last_claim_failure: Option<TipClaimFailure>,
}

/// Outcome of a successful claim.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct TipClaim {
    pub ledger_canister_id: Principal,
    /// What was transferred to the claimer, in base units.
    pub amount: Nat,
    /// Ledger block index of the payout, so the client can link to it.
    pub block_index: Nat,
}

/// Stores the sender's own encrypted claim code so they can recover the link.
///
/// A single request struct rather than two arguments, matching
/// `SetPersonalNoteRequest`: it keeps the candid signature stable if the store
/// ever needs another field.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct SetTipSecretRequest {
    pub tip_id: String,
    /// AES-GCM ciphertext of the claim code, opaque to the canister. Bounded by
    /// [`MAX_TIP_SECRET_CIPHERTEXT_BYTES`].
    pub encrypted_claim_code: ByteBuf,
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub enum TipError {
    /// The `tip_id` is empty or exceeds [`MAX_TIP_ID_BYTES`].
    InvalidTipId,
    /// The `claim_code_hash` is not exactly [`TIP_CLAIM_CODE_HASH_BYTES`] long,
    /// or the `claim_public_key` is not a canonical Ed25519 key of prime order.
    InvalidClaimCodeHash,
    /// `message` exceeds [`MAX_TIP_MESSAGE_CHARS`] characters.
    MessageTooLong,
    /// `expires_at_ns` is not strictly in the future of IC time, or is further
    /// out than [`MAX_TIP_EXPIRY_NS`].
    InvalidExpiry,
    /// The amount is zero, or below one ledger fee — a tip that cannot cover
    /// its own payout is not a tip.
    AmountTooSmall,
    /// The `tip_id` already exists; the client should generate a fresh random
    /// id and retry.
    DuplicateTipId,
    /// The caller already holds [`MAX_TIPS_PER_USER`] active tips, or
    /// [`MAX_STORED_TIPS_PER_USER`] stored ones that cannot make room for
    /// another because the finished ones are still `Claiming`.
    TooManyTips,
    /// No claimable tip for this id. Also returned for an expired, cancelled or
    /// already-claimed tip, and for a wrong claim code — every case collapsed
    /// into one response so a prober can never distinguish them.
    NotFound,
    /// The tip exists and the claim code is right, but the sender's allowance
    /// no longer covers it — they spent, reduced or revoked it. The one
    /// deliberately distinguishable failure, reachable only with a valid link,
    /// because telling the claimer "come back later" is useless.
    ///
    /// At creation: the allowance does not cover the amount plus its fee, or
    /// the amount is wider than [`MAX_TIP_AMOUNT_BITS`], which no allowance
    /// can cover.
    Uncovered,
    /// The sender's account no longer holds the amount. The reservation is still
    /// granted and the claim code is still valid, so the same link works again
    /// once they top up — which is why this is not folded into `TransferFailed`.
    InsufficientFunds,
    /// A claim is already in flight for this tip. Resolves on its own: either
    /// it completes, or [`TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS`] passes and a retry
    /// may take it over.
    ClaimInProgress,
    /// The caller is not the sender of this tip.
    NotYourTip,
    /// Only a `Reserved` tip can be cancelled.
    NotCancellable,
    /// The encrypted claim code exceeds [`MAX_TIP_SECRET_CIPHERTEXT_BYTES`].
    SecretCiphertextTooLarge,
    /// The ledger rejected or failed to answer the payout. The tip stays
    /// claimable — nothing was transferred.
    TransferFailed {
        msg: String,
    },
    RateLimited(RateLimitError),
    InternalError {
        msg: String,
    },
    /// The caller's Internet Identity delegation chain is missing or did not
    /// pass the check that comes before creating a tip or deriving its vetKey.
    InvalidDelegationChain {
        msg: String,
    },
}
