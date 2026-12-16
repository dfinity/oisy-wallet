//! ICRC-1/2 calls for arbitrary token ledgers.
//!
//! The **types** come from `icrc-ledger-types`, the canonical ICRC crate. It is
//! types only — no client, no transport — so it carries no opinion about how the
//! calls below are made. Its `Subaccount` is `[u8; 32]` rather than a `ByteBuf`,
//! which is the same `blob` on the wire and makes a wrong-length subaccount
//! unrepresentable.
//!
//! The **calls** stay local, for two reasons that survive that:
//!
//! - `CyclesLedgerService` uses `Call::bounded_wait` throughout, and so does every call here. The
//!   two reads at creation are the plain case: a read that times out only fails that one create.
//!   The payout once used `unbounded_wait`, on the grounds that a payout must not come back
//!   "maybe": a wait that times out leaves the canister unable to say whether money moved. The
//!   premise holds; the conclusion did not follow. The ledger is whichever canister the sender
//!   named, and a call that waits unboundedly keeps its response reservation held until that
//!   canister answers — so one that never answers holds a slice of the backend's cycles
//!   indefinitely, and enough slices held at once leave it unable to make any outgoing call at all,
//!   this feature's and every other's. `claim_tip` has to survive a "maybe" either way:
//!   `TIP_CLAIM_IN_FLIGHT_TIMEOUT_NS` lets the `Claiming` guard lapse while a first
//!   `icrc2_transfer_from` may still be in flight, so a second attempt can overlap the first
//!   whatever shape the wait has, and what keeps that safe is the allowance covering exactly one
//!   payout, as `service::claim_tip` says at length. What turns a "maybe" back into an answer is
//!   the payout's `created_at_time`: a retry by the same claimer inside the ledger's transaction
//!   window is the same transaction, which the ledger either executes once or answers with the
//!   block where it already did (see [`transfer_from`]). Every call here waits
//!   [`LEDGER_CALL_TIMEOUT_SECONDS`] rather than the `bounded_wait` default of 300 s, which is far
//!   longer than a ledger's answer stays worth having.
//! - That client is a struct bound to one canister and bundles cycles-only methods — `deposit`,
//!   `withdraw`, `create_canister`. Tips points at whatever ledger the sender chose, and needs
//!   three methods.
//!
//! Every reply is held to [`MAX_LEDGER_REPLY_BYTES`] before it is decoded, and a
//! ledger that sends a larger one is not called again: see [`check_reply_size`].
//! It is then decoded with a limit on the work that takes: see [`decode_reply`].
//!
//! An earlier version of this comment claimed the existing client "speaks the
//! cycles ledger's dialect — `icrc_2_approve`, with underscores". That was
//! wrong: the underscore is in the Rust method name only, and the wire strings
//! there are the standard `icrc2_*`. Recorded because it is the obvious thing to
//! assume, and it is not a reason to write a second client.

use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, BTreeSet, VecDeque},
};

use candid::{
    decode_one_with_config, utils::ArgumentEncoder, CandidType, DecoderConfig, Deserialize, Nat,
    Principal,
};
use ic_cdk::call::{Call, CallFailed, RejectCode, Response};
// Re-exported so callers keep importing the ledger shapes from the module that
// speaks to the ledger.
pub use icrc_ledger_types::{
    icrc1::account::Account,
    icrc2::{
        allowance::{Allowance, AllowanceArgs},
        transfer_from::{TransferFromArgs, TransferFromError},
    },
};
use shared::types::{
    signer::RateLimitError,
    tip::{MAX_OPEN_CALLS_PER_TIP_LEDGER, MAX_OPEN_TIP_LEDGER_CALLS},
};

/// Why a payout did not happen.
///
/// The split matters. `InsufficientAllowance` is the sender having reduced or
/// revoked the reservation; `InsufficientFunds` is the reservation still standing
/// with the money gone, which topping up fixes. `Unresolved` is no answer at
/// all, and `TooOld` a stamp the ledger can no longer match. Everything else is
/// `Failed`. All of them leave the tip claimable.
#[derive(Debug)]
pub enum TransferFromCallError {
    InsufficientAllowance,
    /// The sender's balance dropped below the amount. Kept apart from `Failed`
    /// because it is the one failure the sender can fix, and the claimer can be
    /// told to come back rather than just "try again".
    InsufficientFunds,
    /// The deadline passed with no answer. Kept apart from `Failed` because it
    /// is not one: the message may have run, and may still pay. Recording it as
    /// a failure would claim to know something the system does not, and
    /// `service::claim_tip` leans on the difference.
    Unresolved(String),
    /// The payout's `created_at_time` has aged out of the ledger's transaction
    /// window. Kept apart from `Failed` because the caller has to act on it:
    /// the stamp is dead, every retry carrying it is refused the same way, and
    /// the next attempt has to pin a fresh one.
    TooOld,
    Failed(String),
}

/// Whether a call error is the deadline passing rather than an answer.
///
/// `SysUnknown` is the system stating it cannot say whether the callee ran the
/// message — the one outcome that must not be written down as a failure.
fn is_unresolved(err: &CallFailed) -> bool {
    matches!(err, CallFailed::CallRejected(rejected)
        if matches!(rejected.reject_code(), Ok(RejectCode::SysUnknown)))
}

/// Reads the ledger's own answer as the outcome a claim acts on.
///
/// Split out from [`transfer_from`] because every line of it is a decision
/// rather than a call, and a decision is worth testing without a ledger.
///
/// `Duplicate` is a **success**, and the reason the payout carries a
/// `created_at_time` at all. A retry of an attempt whose answer never arrived is
/// the same transaction to the ledger: it is not executed again, and the reply
/// names the block of the one that did land. That block is this tip's payout and
/// nothing else — the transaction's identity covers the per-tip spender
/// subaccount, the sender, the claimer and the amount, so no other transfer can
/// collide with it.
///
/// `TooOld` is the one answer that leaves the outcome genuinely unknown. The
/// stamp has fallen outside the ledger's transaction window, so the ledger can
/// no longer say whether the previous attempt landed, and will refuse every
/// further retry that carries it. `TIP_PAYOUT_DEDUP_WINDOW_NS` is meant to
/// retire a stamp before this happens; reaching it anyway means the ledger's own
/// window is shorter than that, and the caller renews the stamp so the tip stays
/// claimable.
///
/// `CreatedInFuture` is a plain failure and deliberately not special: nothing
/// was written, and the very same stamp is accepted once the ledger's clock
/// passes it, so retrying unchanged is right. `BadFee`, `BadBurn`,
/// `TemporarilyUnavailable` and `GenericError` are failures in the same sense —
/// the ledger refused and nothing moved.
fn classify(response: Result<Nat, TransferFromError>) -> Result<Nat, TransferFromCallError> {
    match response {
        Ok(block_index) => Ok(block_index),
        Err(TransferFromError::Duplicate { duplicate_of }) => Ok(duplicate_of),
        Err(TransferFromError::InsufficientAllowance { .. }) => {
            Err(TransferFromCallError::InsufficientAllowance)
        }
        Err(TransferFromError::InsufficientFunds { .. }) => {
            Err(TransferFromCallError::InsufficientFunds)
        }
        Err(TransferFromError::TooOld) => Err(TransferFromCallError::TooOld),
        Err(err) => Err(TransferFromCallError::Failed(format!("{err:?}"))),
    }
}

/// The ledgers whose calls take places in the listed share of
/// [`MAX_OPEN_TIP_LEDGER_CALLS`]: ICP and the main ck tokens, the standard
/// ledgers most tips are sent in. Calls to any other ledger take places in the
/// other share, so they can never use up the places these need.
///
/// A ledger missing from here still works, in the other share.
const LISTED_TIP_LEDGERS: [&str; 6] = [
    "ryjl3-tyaaa-aaaaa-aaaba-cai", // ICP
    "mxzaz-hqaaa-aaaar-qaada-cai", // ckBTC
    "ss2fx-dyaaa-aaaar-qacoq-cai", // ckETH
    "xevnm-gaaaa-aaaar-qafnq-cai", // ckUSDC
    "cngnf-vqaaa-aaaar-qag4q-cai", // ckUSDT
    "ls5lp-lqaaa-aaaar-qb5oa-cai", // ckSOL
];

/// Which share of the [`MAX_OPEN_TIP_LEDGER_CALLS`] places a ledger's calls take.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Share {
    /// One of [`LISTED_TIP_LEDGERS`]. No cap per ledger: that cap bounds what
    /// oversized replies cost, and these standard ledgers send small ones, so it
    /// would only hold back tips on the tokens used most.
    Listed,
    /// Any other ledger, held to [`MAX_OPEN_CALLS_PER_TIP_LEDGER`] each.
    Unlisted,
}

/// Whether `ledger` is one of [`LISTED_TIP_LEDGERS`], whose tips have shares of
/// the backend's shared limits of their own.
pub(crate) fn is_listed_tip_ledger(ledger: &Principal) -> bool {
    Share::of(ledger) == Share::Listed
}

impl Share {
    fn of(ledger: &Principal) -> Self {
        let id = ledger.to_text();
        if LISTED_TIP_LEDGERS.contains(&id.as_str()) {
            Self::Listed
        } else {
            Self::Unlisted
        }
    }

    fn open_calls(self) -> &'static std::thread::LocalKey<Cell<u32>> {
        match self {
            Self::Listed => &OPEN_LISTED_LEDGER_CALLS,
            Self::Unlisted => &OPEN_UNLISTED_LEDGER_CALLS,
        }
    }
}

thread_local! {
    /// Places in use in the listed share of the [`MAX_OPEN_TIP_LEDGER_CALLS`].
    /// On the heap, so an upgrade starts again at zero. The count can then only
    /// be low, never high: a call still open across an upgrade loses its
    /// callback and goes uncounted until it reaches its deadline, so no place is
    /// ever lost. In production there is none, as Orbit stops the canister
    /// before installing and a canister stops only once every call it made has
    /// returned.
    static OPEN_LISTED_LEDGER_CALLS: Cell<u32> = const { Cell::new(0) };

    /// Places in use in the other share, on the heap for the same reason as
    /// [`OPEN_LISTED_LEDGER_CALLS`].
    static OPEN_UNLISTED_LEDGER_CALLS: Cell<u32> = const { Cell::new(0) };

    /// Places in use per unlisted ledger, among the
    /// [`MAX_OPEN_CALLS_PER_TIP_LEDGER`] each one has; a ledger with none in use
    /// has no entry. On the heap for the same reason as
    /// [`OPEN_LISTED_LEDGER_CALLS`].
    static OPEN_CALLS_PER_LEDGER: RefCell<BTreeMap<Principal, u32>> =
        const { RefCell::new(BTreeMap::new()) };
}

/// One of the [`MAX_OPEN_TIP_LEDGER_CALLS`] places in its ledger's [`Share`],
/// and for an unlisted ledger one of the [`MAX_OPEN_CALLS_PER_TIP_LEDGER`]
/// places for that ledger, held for as long as the value lives.
///
/// The deadline bounds how long one call holds its reply reservation; this
/// bounds how many calls hold one at the same time, which no deadline can,
/// because the requests that open them may keep coming. The cap per ledger also
/// bounds how many calls are open to a ledger whose reply turns out oversized:
/// each of them is paid for before [`check_reply_size`] can refuse the ledger.
/// A create or a claim takes a place before its first ledger call and keeps it
/// until its last one has answered, and it makes one call at a time. Dropping
/// the value gives the place back, and ic-cdk drops it too when a trap cancels
/// the task holding it, so a place is never lost.
#[must_use = "the place is given back as soon as this value is dropped"]
pub struct LedgerCallSlot {
    ledger: Principal,
    share: Share,
}

impl LedgerCallSlot {
    /// Takes a place for `caller`'s request to `ledger` at `now_ns`.
    ///
    /// # Errors
    /// A [`RateLimitError`] when every place in `ledger`'s share is taken, or
    /// every place for `ledger`, naming that cap and, as the window, the longest
    /// a place can stay taken: two call deadlines, because a create keeps its
    /// place across its fee and allowance reads. While `ledger` is paused (see
    /// [`LedgerPauses`]), a [`RateLimitError`] that allows no call and names how
    /// long the pause still runs; nothing is taken and nothing is called.
    pub fn acquire(
        caller: Principal,
        ledger: Principal,
        now_ns: u64,
    ) -> Result<Self, RateLimitError> {
        refuse_while_paused(&ledger, caller, now_ns)?;
        let turned_away = |max_calls| RateLimitError {
            max_calls,
            window_ns: 2 * u64::from(LEDGER_CALL_TIMEOUT_SECONDS) * 1_000_000_000,
            caller,
        };
        let share = Share::of(&ledger);
        share.open_calls().with(|open| {
            let taken = open.get();
            if taken >= MAX_OPEN_TIP_LEDGER_CALLS {
                return Err(turned_away(MAX_OPEN_TIP_LEDGER_CALLS));
            }
            if share == Share::Unlisted {
                OPEN_CALLS_PER_LEDGER.with(|per_ledger| {
                    let mut per_ledger = per_ledger.borrow_mut();
                    let taken_for_ledger = per_ledger.get(&ledger).copied().unwrap_or(0);
                    if taken_for_ledger >= MAX_OPEN_CALLS_PER_TIP_LEDGER {
                        return Err(turned_away(MAX_OPEN_CALLS_PER_TIP_LEDGER));
                    }
                    per_ledger.insert(ledger, taken_for_ledger + 1);
                    Ok(())
                })?;
            }
            open.set(taken + 1);
            Ok(Self { ledger, share })
        })
    }

    /// Checks again that this place's ledger is not paused, before a call that
    /// follows an await: the ledger may have been paused in between. Every call
    /// goes out in the same execution as the check that allows it.
    ///
    /// # Errors
    /// The [`RateLimitError`] [`Self::acquire`] gives for a paused ledger.
    pub fn check_not_paused(&self, caller: Principal, now_ns: u64) -> Result<(), RateLimitError> {
        refuse_while_paused(&self.ledger, caller, now_ns)
    }

    /// How long a call sent now on this place waits for its answer, set by how
    /// many places its share holds at this moment.
    fn timeout_seconds(&self) -> u32 {
        ledger_call_timeout_seconds(self.share.open_calls().with(Cell::get))
    }
}

impl Drop for LedgerCallSlot {
    fn drop(&mut self) {
        self.share
            .open_calls()
            .with(|open| open.set(open.get().saturating_sub(1)));
        if self.share == Share::Unlisted {
            OPEN_CALLS_PER_LEDGER.with(|per_ledger| {
                let mut per_ledger = per_ledger.borrow_mut();
                if let Some(taken) = per_ledger.get_mut(&self.ledger) {
                    *taken = taken.saturating_sub(1);
                    if *taken == 0 {
                        per_ledger.remove(&self.ledger);
                    }
                }
            });
        }
    }
}

/// A [`RateLimitError`] that allows no call, for as long as `ledger` stays paused
/// at `now_ns`.
fn refuse_while_paused(
    ledger: &Principal,
    caller: Principal,
    now_ns: u64,
) -> Result<(), RateLimitError> {
    match LEDGER_PAUSES.with(|pauses| pauses.borrow().remaining_ns(ledger, now_ns)) {
        Some(window_ns) => Err(RateLimitError {
            max_calls: 0,
            window_ns,
            caller,
        }),
        None => Ok(()),
    }
}

/// Up to this many places taken in a share, a call waits the full
/// [`LEDGER_CALL_TIMEOUT_SECONDS`]: a quarter of them.
const QUIET_SHARE_CALLS: u32 = MAX_OPEN_TIP_LEDGER_CALLS / 4;

/// From this many places taken in a share, a call waits only
/// [`BUSY_LEDGER_CALL_TIMEOUT_SECONDS`]: three quarters of them.
const BUSY_SHARE_CALLS: u32 = (MAX_OPEN_TIP_LEDGER_CALLS * 3).div_ceil(4);

/// The wait for a call sent while its share is busy.
const BUSY_LEDGER_CALL_TIMEOUT_SECONDS: u32 = 10;

/// How long a call waits for its answer when `open` places are taken in its
/// share: the full [`LEDGER_CALL_TIMEOUT_SECONDS`] while the share is quiet, so
/// a slow but working ledger still answers in time, and less as it fills, so
/// places come back sooner when they are scarce. The wait drops gradually rather
/// than in one step, so keeping the count just below a step gains nothing.
fn ledger_call_timeout_seconds(open: u32) -> u32 {
    if open <= QUIET_SHARE_CALLS {
        LEDGER_CALL_TIMEOUT_SECONDS
    } else if open >= BUSY_SHARE_CALLS {
        BUSY_LEDGER_CALL_TIMEOUT_SECONDS
    } else {
        let range = LEDGER_CALL_TIMEOUT_SECONDS - BUSY_LEDGER_CALL_TIMEOUT_SECONDS;
        LEDGER_CALL_TIMEOUT_SECONDS
            - range * (open - QUIET_SHARE_CALLS) / (BUSY_SHARE_CALLS - QUIET_SHARE_CALLS)
    }
}

/// How long a ledger is not called after its first missed deadline.
const FIRST_LEDGER_PAUSE_NS: u64 = 60 * 1_000_000_000;

/// The longest a ledger is not called, however often it missed. It stays well
/// inside `TIP_PAYOUT_DEDUP_WINDOW_NS`, so a payout with no answer can still be
/// retried several times inside its window once its ledger answers again.
const MAX_LEDGER_PAUSE_NS: u64 = 4 * 60 * 60 * 1_000_000_000;

/// An answer halves a ledger's pause once it has stood this long unchanged.
const LEDGER_PAUSE_HALVING_AFTER_NS: u64 = 60 * 60 * 1_000_000_000;

/// How many ledgers outside [`LISTED_TIP_LEDGERS`] [`LedgerPauses`] keeps
/// before it drops the oldest, for the same reason as [`MAX_REFUSED_LEDGERS`].
/// A listed ledger's pause is never dropped this way, so no number of other
/// ledgers can cut it short.
const MAX_PAUSED_LEDGERS: usize = 50_000;

/// A ledger's pause: the last one, and what the next one would be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LedgerPause {
    /// How long the latest pause runs.
    length_ns: u64,
    /// When the latest pause began. A miss by a call sent before this belongs
    /// to the outage that started it.
    started_at_ns: u64,
    /// When `length_ns` last changed.
    changed_at_ns: u64,
}

impl LedgerPause {
    const fn until_ns(&self) -> u64 {
        self.started_at_ns.saturating_add(self.length_ns)
    }
}

thread_local! {
    /// On the heap, like [`REFUSED_LEDGERS`]: an upgrade clears every pause.
    static LEDGER_PAUSES: RefCell<LedgerPauses> = const { RefCell::new(LedgerPauses::new()) };
}

/// Ledgers that missed a call's deadline, and for how long none of their calls
/// is made.
///
/// A missed deadline pauses the ledger for [`FIRST_LEDGER_PAUSE_NS`], and every
/// further miss doubles it, up to [`MAX_LEDGER_PAUSE_NS`]. While a ledger is
/// paused, a create or claim on it is turned away before any call, so a ledger
/// that does not answer holds open calls for one deadline at a time rather than
/// for as long as requests keep coming. Calls sent before a pause began that
/// miss too are the same outage and change nothing. An answered call halves the
/// pause once it has stood an hour unchanged, and a ledger back below the first
/// pause is forgotten, so a ledger that recovers from a subnet upgrade returns
/// to a short pause.
struct LedgerPauses {
    by_ledger: BTreeMap<Principal, LedgerPause>,
    /// The paused ledgers outside [`LISTED_TIP_LEDGERS`], oldest first.
    oldest_first: VecDeque<Principal>,
}

impl LedgerPauses {
    const fn new() -> Self {
        Self {
            by_ledger: BTreeMap::new(),
            oldest_first: VecDeque::new(),
        }
    }

    /// How long `ledger` stays paused from `now_ns`, if it is paused.
    fn remaining_ns(&self, ledger: &Principal, now_ns: u64) -> Option<u64> {
        let until_ns = self.by_ledger.get(ledger)?.until_ns();
        (until_ns > now_ns).then(|| until_ns - now_ns)
    }

    /// A call to `ledger` sent at `sent_at_ns` missed its deadline at `now_ns`.
    fn missed(&mut self, ledger: Principal, sent_at_ns: u64, now_ns: u64) {
        if let Some(pause) = self.by_ledger.get_mut(&ledger) {
            // Strictly later: a call sent in the round the pause began, before it
            // did, has the same time, and no call is sent once it has begun.
            if sent_at_ns > pause.started_at_ns {
                pause.length_ns = pause.length_ns.saturating_mul(2).min(MAX_LEDGER_PAUSE_NS);
                pause.started_at_ns = now_ns;
                pause.changed_at_ns = now_ns;
            }
            return;
        }
        let listed = Share::of(&ledger) == Share::Listed;
        if !listed && self.oldest_first.len() >= MAX_PAUSED_LEDGERS {
            if let Some(oldest) = self.oldest_first.pop_front() {
                self.by_ledger.remove(&oldest);
            }
        }
        self.by_ledger.insert(
            ledger,
            LedgerPause {
                length_ns: FIRST_LEDGER_PAUSE_NS,
                started_at_ns: now_ns,
                changed_at_ns: now_ns,
            },
        );
        if !listed {
            self.oldest_first.push_back(ledger);
        }
    }

    /// A call to `ledger` was answered at `now_ns`.
    fn answered(&mut self, ledger: &Principal, now_ns: u64) {
        let Some(pause) = self.by_ledger.get_mut(ledger) else {
            return;
        };
        if now_ns.saturating_sub(pause.changed_at_ns) < LEDGER_PAUSE_HALVING_AFTER_NS {
            return;
        }
        if pause.length_ns / 2 >= FIRST_LEDGER_PAUSE_NS {
            pause.length_ns /= 2;
            pause.changed_at_ns = now_ns;
        } else {
            self.by_ledger.remove(ledger);
            self.oldest_first.retain(|kept| kept != ledger);
        }
    }
}

/// Sends `method` to the ledger of `slot`, waiting as long as
/// [`LedgerCallSlot::timeout_seconds`] says, and tells [`LedgerPauses`] whether
/// the ledger answered or missed the deadline. A call the system rejects before
/// the ledger could answer is neither.
async fn call_ledger<A: ArgumentEncoder>(
    slot: &LedgerCallSlot,
    method: &str,
    args: &A,
) -> Result<Response, CallFailed> {
    let sent_at_ns = ic_cdk::api::time();
    let result = Call::bounded_wait(slot.ledger, method)
        .change_timeout(slot.timeout_seconds())
        .with_args(args)
        .await;
    let now_ns = ic_cdk::api::time();
    match &result {
        Ok(_) => LEDGER_PAUSES.with(|pauses| pauses.borrow_mut().answered(&slot.ledger, now_ns)),
        Err(err) if is_unresolved(err) => LEDGER_PAUSES.with(|pauses| {
            pauses.borrow_mut().missed(slot.ledger, sent_at_ns, now_ns);
        }),
        Err(_) => {}
    }
    result
}

/// The largest reply a call to a sender's ledger may bring back.
///
/// The system charges the backend for every byte of a reply as it arrives,
/// before any of it can be read, and a reply may be as large as 2 MiB: over 5B
/// cycles on a 34-node subnet, several hundred times what the same call costs
/// with an ordinary answer. A ledger's answer to any of the three calls here is
/// a few dozen bytes, and an error with a long message stays far below this.
const MAX_LEDGER_REPLY_BYTES: usize = 4 * 1024;

/// How many ledgers [`RefusedLedgers`] keeps before it drops the oldest.
///
/// Every entry is a canister of its own, and creating a canister costs at
/// least 500B cycles, so whoever fills the list has spent over 25,000T cycles
/// on it, while it takes a few MiB of heap here.
const MAX_REFUSED_LEDGERS: usize = 50_000;

thread_local! {
    /// On the heap like the open-call count, so an upgrade empties it and each
    /// ledger in it is called once more after one.
    static REFUSED_LEDGERS: RefCell<RefusedLedgers> = const { RefCell::new(RefusedLedgers::new()) };
}

/// Ledgers that sent a reply over [`MAX_LEDGER_REPLY_BYTES`]. None of them is
/// called again.
///
/// Held twice: as a set for the lookup every call makes, and in the order they
/// were added, so the oldest can go once there are [`MAX_REFUSED_LEDGERS`].
struct RefusedLedgers {
    members: BTreeSet<Principal>,
    oldest_first: VecDeque<Principal>,
}

impl RefusedLedgers {
    const fn new() -> Self {
        Self {
            members: BTreeSet::new(),
            oldest_first: VecDeque::new(),
        }
    }

    fn contains(&self, ledger: &Principal) -> bool {
        self.members.contains(ledger)
    }

    fn add(&mut self, ledger: Principal) {
        if !self.members.insert(ledger) {
            return;
        }
        self.oldest_first.push_back(ledger);
        if self.oldest_first.len() > MAX_REFUSED_LEDGERS {
            if let Some(oldest) = self.oldest_first.pop_front() {
                self.members.remove(&oldest);
            }
        }
    }
}

/// Turns a call away before it leaves the canister when its ledger has sent an
/// oversized reply before, so nothing is paid for it.
fn ensure_not_refused(ledger: Principal, method: &str) -> Result<(), String> {
    if REFUSED_LEDGERS.with(|refused| refused.borrow().contains(&ledger)) {
        return Err(format!(
            "{method} not called: this ledger sent a reply over {MAX_LEDGER_REPLY_BYTES} bytes before"
        ));
    }
    Ok(())
}

/// Lets a reply of up to [`MAX_LEDGER_REPLY_BYTES`] through to be decoded.
///
/// A larger one has already been paid for by the time it is here, so declining
/// to decode it saves nothing. What does is not calling that ledger again,
/// which is what this records.
fn check_reply_size(ledger: Principal, method: &str, reply_bytes: usize) -> Result<(), String> {
    if reply_bytes <= MAX_LEDGER_REPLY_BYTES {
        return Ok(());
    }
    REFUSED_LEDGERS.with(|refused| refused.borrow_mut().add(ledger));
    Err(format!(
        "{method} reply of {reply_bytes} bytes is over the {MAX_LEDGER_REPLY_BYTES}-byte limit"
    ))
}

/// The most work decoding one ledger reply may take, in Candid's cost units.
///
/// Candid counts about four units for each byte of the type description at the
/// head of a reply and about one for each byte of the values after it, so a
/// reply within [`MAX_LEDGER_REPLY_BYTES`] that holds the answer and nothing
/// else decodes well within this. Anything a reply holds besides the answer is
/// stepped over, at fifty times its cost here.
const LEDGER_REPLY_DECODING_QUOTA: usize = 4 * MAX_LEDGER_REPLY_BYTES;

/// The most work stepping over what a ledger reply holds besides the answer may
/// take, in the same units: Candid's suggested figure, and the one ic-cdk sets
/// for every endpoint's arguments.
const LEDGER_REPLY_SKIPPING_QUOTA: usize = 10_000;

/// Decodes a ledger's reply within [`LEDGER_REPLY_DECODING_QUOTA`] and
/// [`LEDGER_REPLY_SKIPPING_QUOTA`].
///
/// `Response::candid` sets neither, which suits bytes the canister wrote itself
/// rather than bytes from a canister the sender named.
fn decode_reply<T>(reply: &[u8]) -> Result<T, candid::Error>
where
    T: CandidType + for<'de> Deserialize<'de>,
{
    let mut config = DecoderConfig::new();
    config
        .set_decoding_quota(LEDGER_REPLY_DECODING_QUOTA)
        .set_skipping_quota(LEDGER_REPLY_SKIPPING_QUOTA);
    decode_one_with_config(reply, &config)
}

/// The ledger's current transfer fee, needed to size the minimum tip and to
/// check that an allowance covers a payout plus its fee.
///
/// # Errors
/// Returns the ledger's own message when the call fails or cannot be decoded,
/// and a message of its own when the ledger is refused or its reply is over
/// [`MAX_LEDGER_REPLY_BYTES`].
pub async fn fee(slot: &LedgerCallSlot) -> Result<Nat, String> {
    let ledger = slot.ledger;
    ensure_not_refused(ledger, "icrc1_fee")?;
    let response = call_ledger(slot, "icrc1_fee", &())
        .await
        .map_err(|err| format!("icrc1_fee call failed: {err:?}"))?;
    check_reply_size(ledger, "icrc1_fee", response.len())?;
    decode_reply::<Nat>(&response).map_err(|err| format!("icrc1_fee decode failed: {err:?}"))
}

/// The allowance an account has granted to a spender account.
///
/// # Errors
/// Returns the ledger's own message when the call fails or cannot be decoded,
/// and a message of its own when the ledger is refused or its reply is over
/// [`MAX_LEDGER_REPLY_BYTES`].
pub async fn allowance(slot: &LedgerCallSlot, args: AllowanceArgs) -> Result<Allowance, String> {
    let ledger = slot.ledger;
    ensure_not_refused(ledger, "icrc2_allowance")?;
    let response = call_ledger(slot, "icrc2_allowance", &(args,))
        .await
        .map_err(|err| format!("icrc2_allowance call failed: {err:?}"))?;
    check_reply_size(ledger, "icrc2_allowance", response.len())?;
    decode_reply::<Allowance>(&response)
        .map_err(|err| format!("icrc2_allowance decode failed: {err:?}"))
}

/// How long a call to the sender's ledger waits for an answer at most: the two
/// reads at creation and the payout alike, while its share is quiet (see
/// [`ledger_call_timeout_seconds`]). For the payout, this is when its outcome
/// counts as unknown.
///
/// A cross-subnet ledger call takes seconds, so thirty is roughly ten times what
/// a healthy answer needs and the point past which the answer has stopped being
/// worth waiting for. It also bounds what one open call can hold: the cycles
/// the system sets aside for a reply come back at the deadline whether or not
/// the ledger answers, and the `bounded_wait` default of 300 s would hold ten
/// times as many at once for an answer that went stale long before.
const LEDGER_CALL_TIMEOUT_SECONDS: u32 = 30;

/// Moves tokens from the sender's account to the claimer's, drawing on the
/// per-tip allowance. The ledger charges its fee to the allowance, not to the
/// transferred amount, so the claimer receives `args.amount` in full.
///
/// `args.created_at_time` carries the weight here. Set, it makes this call
/// idempotent at the ledger for the length of the ledger's transaction window:
/// a call that times out, traps on the way back, or fails to decode can be sent
/// again unchanged, and the ledger either executes it once or names the block
/// where it already did. Unset, every one of those answers would be
/// indistinguishable from "nothing happened", which is a payout written off as
/// a failure. Callers pin it per tip rather than per attempt — see
/// [`crate::tips::model::TipRecord::start_claim`].
///
/// # Errors
/// [`TransferFromCallError::InsufficientAllowance`] when the reservation no
/// longer covers the payout; [`TransferFromCallError::InsufficientFunds`] when
/// the sender's balance dropped below it; [`TransferFromCallError::Unresolved`]
/// when [`LEDGER_CALL_TIMEOUT_SECONDS`] passes with no answer, leaving the outcome
/// unknown — see the module comment for why the claim state machine can take
/// that answer; [`TransferFromCallError::TooOld`] when the stamp has aged out
/// of the ledger's window; [`TransferFromCallError::Failed`] for any other
/// ledger rejection or transport failure, and for a ledger that is refused or
/// whose reply is over [`MAX_LEDGER_REPLY_BYTES`].
pub async fn transfer_from(
    slot: &LedgerCallSlot,
    args: TransferFromArgs,
) -> Result<Nat, TransferFromCallError> {
    let ledger = slot.ledger;
    ensure_not_refused(ledger, "icrc2_transfer_from").map_err(TransferFromCallError::Failed)?;
    let response = call_ledger(slot, "icrc2_transfer_from", &(args,))
        .await
        .map_err(|err| {
            let msg = format!("icrc2_transfer_from call failed: {err:?}");
            if is_unresolved(&err) {
                TransferFromCallError::Unresolved(msg)
            } else {
                TransferFromCallError::Failed(msg)
            }
        })?;
    // No ledger answers a payout with this much. `Failed` releases the claim, and
    // no retry reaches this ledger while it is refused.
    check_reply_size(ledger, "icrc2_transfer_from", response.len())
        .map_err(TransferFromCallError::Failed)?;

    // `Result` is what candid's `variant { Ok; Err }` decodes into, so the named
    // wrapper enum this used to carry was a third copy of the same shape.
    classify(
        decode_reply::<Result<Nat, TransferFromError>>(&response).map_err(|err| {
            TransferFromCallError::Failed(format!("icrc2_transfer_from decode failed: {err:?}"))
        })?,
    )
}

#[cfg(test)]
mod tests {
    use candid::{encode_args, encode_one};
    use ic_cdk::call::{CallPerformFailed, CallRejected, InsufficientLiquidCycleBalance};
    use pretty_assertions::assert_eq;
    use shared::types::tip::TIP_PAYOUT_DEDUP_WINDOW_NS;

    use super::*;

    /// A place at time 0, with no ledger paused.
    fn take(caller: Principal, ledger: Principal) -> Result<LedgerCallSlot, RateLimitError> {
        LedgerCallSlot::acquire(caller, ledger, 0)
    }

    fn nat(value: u64) -> Nat {
        Nat::from(value)
    }

    fn rejected(raw_reject_code: u32) -> CallFailed {
        CallFailed::CallRejected(CallRejected::with_rejection(
            raw_reject_code,
            "rejected".to_string(),
        ))
    }

    /// `value`'s encoding followed by a second value, a vector of `u32::MAX`
    /// empty elements, which takes five bytes.
    fn followed_by_long_empty_vector(value: impl CandidType) -> Vec<u8> {
        let mut reply = encode_args((value, vec![(); 1])).unwrap();
        assert_eq!(reply.pop(), Some(1), "the vector's length is the last byte");
        reply.extend([0xff, 0xff, 0xff, 0xff, 0x0f]);
        reply
    }

    /// The case this module exists to get right. A payout whose answer never
    /// came back is retried with the same `created_at_time`; the ledger
    /// recognises it, declines to pay twice, and hands back the block of the
    /// payout that already happened. Reading that as a failure would tell the
    /// claimer the tip was never paid while the money sat in their account.
    #[test]
    fn a_duplicate_is_the_payout_that_already_landed() {
        assert_eq!(
            classify(Err(TransferFromError::Duplicate {
                duplicate_of: nat(42),
            }))
            .expect("a duplicate is a success, not a rejection"),
            nat(42),
            "and it carries the original block, so the claimer gets a real receipt"
        );

        assert_eq!(
            classify(Ok(nat(7))).expect("a plain success stays one"),
            nat(7)
        );
    }

    #[test]
    fn a_stale_stamp_is_kept_apart_from_an_ordinary_refusal() {
        assert!(
            matches!(
                classify(Err(TransferFromError::TooOld)),
                Err(TransferFromCallError::TooOld)
            ),
            "the caller has to renew the stamp, which a `Failed` would not tell it"
        );

        // Not the same thing at all: nothing was written, and the identical
        // transaction is accepted once the ledger's clock catches up.
        assert!(matches!(
            classify(Err(TransferFromError::CreatedInFuture { ledger_time: 1 })),
            Err(TransferFromCallError::Failed(_))
        ));
    }

    #[test]
    fn the_two_refusals_the_sender_can_act_on_keep_their_own_shape() {
        assert!(matches!(
            classify(Err(TransferFromError::InsufficientAllowance {
                allowance: nat(0)
            })),
            Err(TransferFromCallError::InsufficientAllowance)
        ));
        assert!(matches!(
            classify(Err(TransferFromError::InsufficientFunds {
                balance: nat(0)
            })),
            Err(TransferFromCallError::InsufficientFunds)
        ));

        // Everything else collapses into one bucket, carrying the ledger's own
        // words for the canister log.
        assert!(matches!(
            classify(Err(TransferFromError::TemporarilyUnavailable)),
            Err(TransferFromCallError::Failed(_))
        ));
        assert!(matches!(
            classify(Err(TransferFromError::BadFee {
                expected_fee: nat(10_000)
            })),
            Err(TransferFromCallError::Failed(_))
        ));
        assert!(matches!(
            classify(Err(TransferFromError::GenericError {
                error_code: nat(1),
                message: "nope".to_string(),
            })),
            Err(TransferFromCallError::Failed(_))
        ));
    }

    #[test]
    fn a_deadline_with_no_answer_is_unresolved() {
        assert!(is_unresolved(&rejected(RejectCode::SysUnknown as u32)));
    }

    #[test]
    fn an_answer_from_the_ledger_is_never_unresolved() {
        for code in [
            RejectCode::SysFatal,
            RejectCode::SysTransient,
            RejectCode::DestinationInvalid,
            RejectCode::CanisterReject,
            RejectCode::CanisterError,
        ] {
            assert!(!is_unresolved(&rejected(code as u32)), "{code:?}");
        }
    }

    /// A code the CDK cannot name is not a statement that the outcome is
    /// unknown, so it stays a definite failure rather than defaulting into the
    /// one case that keeps a claim held.
    #[test]
    fn a_reject_code_outside_the_known_set_is_not_unresolved() {
        assert!(!is_unresolved(&rejected(99)));
    }

    /// Both of these say the message never reached the ledger, so the payout
    /// certainly did not happen — `InsufficientLiquidCycleBalance` is what an
    /// outgoing call raises once the canister's own liquid balance runs short.
    #[test]
    fn a_call_that_never_left_is_not_unresolved() {
        assert!(!is_unresolved(&CallFailed::CallPerformFailed(
            CallPerformFailed
        )));
        assert!(!is_unresolved(&CallFailed::InsufficientLiquidCycleBalance(
            InsufficientLiquidCycleBalance {
                available: 1,
                required: 2,
            }
        )));
    }

    /// Every place up to the cap is given out, the next request is turned away
    /// with the numbers the app shows, and a place handed back is there for
    /// the request after.
    #[test]
    fn open_ledger_calls_stop_at_the_cap_until_a_place_is_given_back() {
        let caller = Principal::from_slice(&[7]);
        // A ledger of its own for every place, so the cap per ledger stays out of the way.
        let ledger = |i: u32| Principal::from_slice(&(1_000 + i).to_be_bytes());
        let mut held: Vec<LedgerCallSlot> = (0..MAX_OPEN_TIP_LEDGER_CALLS)
            .map(|i| take(caller, ledger(i)).expect("a place below the cap"))
            .collect();

        assert_eq!(
            take(caller, ledger(MAX_OPEN_TIP_LEDGER_CALLS)).err(),
            Some(RateLimitError {
                max_calls: MAX_OPEN_TIP_LEDGER_CALLS,
                window_ns: 60_000_000_000,
                caller,
            })
        );

        held.pop();

        assert!(
            take(caller, ledger(MAX_OPEN_TIP_LEDGER_CALLS)).is_ok(),
            "a place handed back is free for the next request"
        );
    }

    /// One ledger gets no more than its own places, whatever is left overall,
    /// other ledgers keep theirs, and a place handed back for it is there again.
    #[test]
    fn open_calls_to_one_ledger_stop_at_its_own_cap() {
        let caller = Principal::from_slice(&[8]);
        let ledger = Principal::from_slice(&[9]);
        let other = Principal::from_slice(&[10]);
        let mut held: Vec<LedgerCallSlot> = (0..MAX_OPEN_CALLS_PER_TIP_LEDGER)
            .map(|_| take(caller, ledger).expect("a place below its cap"))
            .collect();

        assert_eq!(
            take(caller, ledger).err(),
            Some(RateLimitError {
                max_calls: MAX_OPEN_CALLS_PER_TIP_LEDGER,
                window_ns: 60_000_000_000,
                caller,
            })
        );
        assert!(
            take(caller, other).is_ok(),
            "another ledger is not held back"
        );

        held.pop();
        let again = take(caller, ledger);
        assert!(again.is_ok(), "a place handed back is free again");

        drop(again);
        held.clear();
        assert!(
            OPEN_CALLS_PER_LEDGER.with(|per_ledger| per_ledger.borrow().is_empty()),
            "a ledger with no place in use keeps no entry"
        );
    }

    /// Every listed id parses, so none of them falls into the other share
    /// unnoticed.
    #[test]
    fn the_listed_ledgers_are_valid_ids() {
        for id in LISTED_TIP_LEDGERS {
            let ledger = Principal::from_text(id).expect("a listed ledger's id parses");
            assert_eq!(Share::of(&ledger), Share::Listed, "{id}");
        }
        assert_eq!(Share::of(&Principal::from_slice(&[9])), Share::Unlisted);
    }

    /// The listed share stays open while every other place is taken, and one
    /// listed ledger may use all of it, far past the cap an unlisted ledger has.
    #[test]
    fn a_listed_ledger_keeps_its_share_and_has_no_cap_of_its_own() {
        let caller = Principal::from_slice(&[11]);
        let unlisted = |i: u32| Principal::from_slice(&(1_000 + i).to_be_bytes());
        let listed = Principal::from_text(LISTED_TIP_LEDGERS[0]).unwrap();

        let _unlisted_places: Vec<LedgerCallSlot> = (0..MAX_OPEN_TIP_LEDGER_CALLS)
            .map(|i| take(caller, unlisted(i)).expect("a place below the cap"))
            .collect();
        assert!(
            take(caller, unlisted(MAX_OPEN_TIP_LEDGER_CALLS)).is_err(),
            "the other share is full"
        );

        let mut listed_places: Vec<LedgerCallSlot> = (0..MAX_OPEN_TIP_LEDGER_CALLS)
            .map(|_| take(caller, listed).expect("a place in the listed share"))
            .collect();
        assert_eq!(
            take(caller, listed).err(),
            Some(RateLimitError {
                max_calls: MAX_OPEN_TIP_LEDGER_CALLS,
                window_ns: 60_000_000_000,
                caller,
            }),
            "the listed share has a cap of its own"
        );

        listed_places.pop();
        assert!(
            take(caller, listed).is_ok(),
            "a place handed back is free again"
        );
        assert!(
            OPEN_CALLS_PER_LEDGER.with(|per_ledger| !per_ledger.borrow().contains_key(&listed)),
            "a listed ledger keeps no count of its own"
        );
    }

    /// A reply up to the limit goes on to be decoded. One byte more is turned
    /// down, and from then on that ledger is not called for any of the three
    /// methods, while other ledgers are not affected.
    #[test]
    fn an_oversized_reply_refuses_its_ledger_from_then_on() {
        let ledger = Principal::from_slice(&[1]);
        let other = Principal::from_slice(&[2]);

        assert_eq!(
            check_reply_size(ledger, "icrc1_fee", MAX_LEDGER_REPLY_BYTES),
            Ok(())
        );
        assert_eq!(ensure_not_refused(ledger, "icrc1_fee"), Ok(()));

        assert!(check_reply_size(ledger, "icrc1_fee", MAX_LEDGER_REPLY_BYTES + 1).is_err());

        for method in ["icrc1_fee", "icrc2_allowance", "icrc2_transfer_from"] {
            assert!(ensure_not_refused(ledger, method).is_err(), "{method}");
        }
        assert_eq!(ensure_not_refused(other, "icrc1_fee"), Ok(()));
    }

    /// Past the cap the oldest ledger goes, and a ledger added twice takes one
    /// place.
    #[test]
    fn refused_ledgers_keep_the_latest_up_to_the_cap() {
        let ledger = |i: usize| Principal::from_slice(&u32::try_from(i).unwrap().to_be_bytes());
        let mut refused = RefusedLedgers::new();

        refused.add(ledger(0));
        refused.add(ledger(0));
        for i in 1..=MAX_REFUSED_LEDGERS {
            refused.add(ledger(i));
        }

        assert!(
            !refused.contains(&ledger(0)),
            "the oldest went once the list passed the cap"
        );
        assert!(refused.contains(&ledger(1)));
        assert!(refused.contains(&ledger(MAX_REFUSED_LEDGERS)));
        assert_eq!(refused.members.len(), MAX_REFUSED_LEDGERS);
        assert_eq!(refused.oldest_first.len(), MAX_REFUSED_LEDGERS);
    }

    /// Every answer the three methods can give decodes within the quotas, up to
    /// a reply as large as [`MAX_LEDGER_REPLY_BYTES`] lets through.
    #[test]
    fn every_ledger_answer_decodes_within_the_quotas() {
        let large = Nat::from(u128::MAX);
        assert_eq!(
            decode_reply::<Nat>(&encode_one(&large).unwrap()).unwrap(),
            large
        );

        let allowance = Allowance {
            allowance: large.clone(),
            expires_at: Some(u64::MAX),
        };
        assert_eq!(
            decode_reply::<Allowance>(&encode_one(&allowance).unwrap()).unwrap(),
            allowance
        );

        let generic_error = |message: String| TransferFromError::GenericError {
            error_code: large.clone(),
            message,
        };
        // The message that fills the reply to the limit. Its length takes a
        // second byte once it passes 127.
        let shortest = encode_one(Err::<Nat, _>(generic_error(String::new()))).unwrap();
        let at_the_limit: Result<Nat, TransferFromError> = Err(generic_error(
            "x".repeat(MAX_LEDGER_REPLY_BYTES - shortest.len() - 1),
        ));
        assert_eq!(
            encode_one(&at_the_limit).unwrap().len(),
            MAX_LEDGER_REPLY_BYTES
        );

        for answer in [
            Ok(large.clone()),
            Err(TransferFromError::BadFee {
                expected_fee: large.clone(),
            }),
            Err(TransferFromError::BadBurn {
                min_burn_amount: large.clone(),
            }),
            Err(TransferFromError::InsufficientFunds {
                balance: large.clone(),
            }),
            Err(TransferFromError::InsufficientAllowance {
                allowance: large.clone(),
            }),
            Err(TransferFromError::TooOld),
            Err(TransferFromError::CreatedInFuture {
                ledger_time: u64::MAX,
            }),
            Err(TransferFromError::Duplicate {
                duplicate_of: large.clone(),
            }),
            Err(TransferFromError::TemporarilyUnavailable),
            at_the_limit,
        ] {
            assert_eq!(
                decode_reply::<Result<Nat, TransferFromError>>(&encode_one(&answer).unwrap())
                    .unwrap(),
                answer
            );
        }
    }

    /// A reply that holds more than the answer stops decoding once stepping over
    /// the rest reaches the quota, for each of the three methods.
    #[test]
    fn a_reply_holding_more_than_the_answer_stops_at_the_quota() {
        let stopped = |err: candid::Error| format!("{err:?}").contains("cost exceeds the limit");

        let fee = followed_by_long_empty_vector(nat(10));
        assert!(decode_reply::<Nat>(&fee).is_err_and(stopped));

        let allowance = followed_by_long_empty_vector(Allowance {
            allowance: nat(0),
            expires_at: None,
        });
        assert!(decode_reply::<Allowance>(&allowance).is_err_and(stopped));

        let payout = followed_by_long_empty_vector(Ok::<Nat, TransferFromError>(nat(1)));
        assert!(decode_reply::<Result<Nat, TransferFromError>>(&payout).is_err_and(stopped));
    }

    const ONE_SEC: u64 = 1_000_000_000;
    const ONE_MIN: u64 = 60 * ONE_SEC;
    const ONE_HOUR: u64 = 60 * ONE_MIN;

    #[test]
    fn a_calls_wait_drops_from_thirty_to_ten_seconds_as_its_share_fills() {
        assert_eq!((QUIET_SHARE_CALLS, BUSY_SHARE_CALLS), (12, 38));
        let waits: Vec<u32> = [0, 12, 13, 25, 37, 38, MAX_OPEN_TIP_LEDGER_CALLS]
            .into_iter()
            .map(ledger_call_timeout_seconds)
            .collect();
        assert_eq!(waits, vec![30, 30, 30, 20, 11, 10, 10]);
    }

    #[test]
    fn a_missed_deadline_pauses_the_ledger_and_each_further_miss_doubles_it() {
        let ledger = Principal::from_slice(&[21]);
        let mut pauses = LedgerPauses::new();

        pauses.missed(ledger, 0, 10 * ONE_SEC);
        assert_eq!(pauses.remaining_ns(&ledger, 10 * ONE_SEC), Some(ONE_MIN));
        assert_eq!(pauses.remaining_ns(&ledger, 10 * ONE_SEC + ONE_MIN), None);

        let next = 2 * ONE_MIN;
        pauses.missed(ledger, next, next + 10 * ONE_SEC);
        assert_eq!(
            pauses.remaining_ns(&ledger, next + 10 * ONE_SEC),
            Some(2 * ONE_MIN)
        );
        assert_eq!(
            pauses.remaining_ns(&Principal::from_slice(&[22]), next),
            None,
            "other ledgers are not paused"
        );
    }

    #[test]
    fn misses_by_calls_sent_before_a_pause_began_count_as_one() {
        let ledger = Principal::from_slice(&[21]);
        let mut pauses = LedgerPauses::new();

        pauses.missed(ledger, 0, 10 * ONE_SEC);
        pauses.missed(ledger, 5 * ONE_SEC, 12 * ONE_SEC);
        pauses.missed(ledger, 9 * ONE_SEC, 19 * ONE_SEC);
        // Sent in the round the pause began, before it did: the same instant.
        pauses.missed(ledger, 10 * ONE_SEC, 20 * ONE_SEC);
        assert_eq!(
            pauses.remaining_ns(&ledger, 12 * ONE_SEC),
            Some(ONE_MIN - 2 * ONE_SEC),
            "still the first pause, from the first miss"
        );
    }

    #[test]
    fn an_answer_halves_a_pause_only_an_hour_after_it_last_changed() {
        let ledger = Principal::from_slice(&[21]);
        let mut pauses = LedgerPauses::new();
        // Three misses, each after the pause before it: 1, 2, then 4 minutes.
        let mut now = 0;
        for _ in 0..3 {
            pauses.missed(ledger, now, now);
            now += ONE_HOUR / 4;
        }
        let changed = ONE_HOUR / 2;
        let length = |pauses: &LedgerPauses| pauses.by_ledger.get(&ledger).map(|p| p.length_ns);
        assert_eq!(length(&pauses), Some(4 * ONE_MIN));

        pauses.answered(&ledger, changed + ONE_HOUR - 1);
        assert_eq!(length(&pauses), Some(4 * ONE_MIN), "not within the hour");
        pauses.answered(&ledger, changed + ONE_HOUR);
        assert_eq!(length(&pauses), Some(2 * ONE_MIN));
        pauses.answered(&ledger, changed + ONE_HOUR + ONE_SEC);
        assert_eq!(length(&pauses), Some(2 * ONE_MIN), "one step an hour");
        pauses.answered(&ledger, changed + 2 * ONE_HOUR);
        assert_eq!(length(&pauses), Some(ONE_MIN));
        pauses.answered(&ledger, changed + 3 * ONE_HOUR);
        assert_eq!(
            length(&pauses),
            None,
            "back below the first pause, forgotten"
        );
        assert!(pauses.oldest_first.is_empty());
    }

    /// The cap is not a power of two minutes, so halving from it does not land
    /// on one minute; a pause never drops below it, and is then forgotten.
    #[test]
    fn a_pause_recovers_from_the_cap_to_nothing() {
        let ledger = Principal::from_slice(&[21]);
        let mut pauses = LedgerPauses::new();
        let mut now = 0;
        while pauses.by_ledger.get(&ledger).map(|p| p.length_ns) != Some(MAX_LEDGER_PAUSE_NS) {
            pauses.missed(ledger, now, now);
            now += 2 * MAX_LEDGER_PAUSE_NS;
        }

        while let Some(pause) = pauses.by_ledger.get(&ledger).copied() {
            assert!(pause.length_ns >= FIRST_LEDGER_PAUSE_NS, "{pause:?}");
            now += LEDGER_PAUSE_HALVING_AFTER_NS;
            pauses.answered(&ledger, now);
        }

        pauses.missed(ledger, now, now);
        assert_eq!(
            pauses.by_ledger.get(&ledger).map(|p| p.length_ns),
            Some(FIRST_LEDGER_PAUSE_NS),
            "the next miss starts over at the first pause"
        );
    }

    #[test]
    fn a_pause_stops_growing_at_the_cap() {
        let ledger = Principal::from_slice(&[21]);
        let mut pauses = LedgerPauses::new();
        let mut now = 0;
        for _ in 0..20 {
            pauses.missed(ledger, now, now);
            now += 2 * MAX_LEDGER_PAUSE_NS;
        }
        assert_eq!(
            pauses.by_ledger.get(&ledger).map(|p| p.length_ns),
            Some(MAX_LEDGER_PAUSE_NS)
        );
    }

    /// A payout with no answer can be retried only inside
    /// `TIP_PAYOUT_DEDUP_WINDOW_NS`. A ledger paused at the cap, whose every call
    /// misses, is still called at least once a cap until that window closes, so a
    /// retry gets through once the ledger answers again.
    #[test]
    fn a_ledger_paused_at_the_cap_leaves_room_to_retry_a_payout_in_doubt() {
        let ledger = Principal::from_slice(&[21]);
        let mut pauses = LedgerPauses::new();
        let mut now = 0;
        while pauses.by_ledger.get(&ledger).map(|p| p.length_ns) != Some(MAX_LEDGER_PAUSE_NS) {
            pauses.missed(ledger, now, now);
            now += 2 * MAX_LEDGER_PAUSE_NS;
        }

        let paid_at = now;
        let window_closes_at = paid_at + TIP_PAYOUT_DEDUP_WINDOW_NS;
        pauses.missed(ledger, paid_at, paid_at);
        let mut last_call = paid_at;
        let mut calls = 0;
        loop {
            let next_call = last_call + pauses.remaining_ns(&ledger, last_call).unwrap_or(0);
            if next_call >= window_closes_at {
                break;
            }
            assert!(next_call - last_call <= MAX_LEDGER_PAUSE_NS);
            calls += 1;
            pauses.missed(ledger, next_call, next_call);
            last_call = next_call;
        }

        assert!(calls >= 4, "{calls} calls inside the window");
        assert!(window_closes_at - last_call <= MAX_LEDGER_PAUSE_NS);
    }

    #[test]
    fn paused_ledgers_keep_the_latest_up_to_the_cap() {
        let ledger = |i: usize| Principal::from_slice(&(i as u64).to_be_bytes());
        let mut pauses = LedgerPauses::new();
        for i in 0..=MAX_PAUSED_LEDGERS {
            pauses.missed(ledger(i), 0, 0);
        }
        assert_eq!(pauses.by_ledger.len(), MAX_PAUSED_LEDGERS);
        assert_eq!(pauses.remaining_ns(&ledger(0), 0), None, "the oldest went");
        assert!(pauses
            .remaining_ns(&ledger(MAX_PAUSED_LEDGERS), 0)
            .is_some());
    }

    #[test]
    fn a_listed_ledgers_pause_is_never_dropped_for_other_ledgers() {
        let ledger = |i: usize| Principal::from_slice(&(i as u64).to_be_bytes());
        let listed = Principal::from_text(LISTED_TIP_LEDGERS[0]).unwrap();
        let mut pauses = LedgerPauses::new();
        pauses.missed(listed, 0, 0);
        for i in 0..=MAX_PAUSED_LEDGERS {
            pauses.missed(ledger(i), 0, 0);
        }
        assert!(
            pauses.remaining_ns(&listed, 0).is_some(),
            "the listed ledger is still paused"
        );
        assert_eq!(pauses.oldest_first.len(), MAX_PAUSED_LEDGERS);
        assert_eq!(pauses.by_ledger.len(), MAX_PAUSED_LEDGERS + 1);
        assert_eq!(
            pauses.remaining_ns(&ledger(0), 0),
            None,
            "the oldest other ledger went"
        );
    }

    #[test]
    fn a_paused_ledger_is_turned_away_before_a_place_is_taken() {
        let caller = Principal::from_slice(&[7]);
        let ledger = Principal::from_slice(&[21]);
        let taken_before = take(caller, ledger).expect("a place before the pause");
        LEDGER_PAUSES.with(|pauses| pauses.borrow_mut().missed(ledger, 0, 0));
        assert!(
            taken_before.check_not_paused(caller, 20 * ONE_SEC).is_err(),
            "a place taken before the pause allows no further call during it"
        );
        drop(taken_before);

        assert_eq!(
            LedgerCallSlot::acquire(caller, ledger, 20 * ONE_SEC).err(),
            Some(RateLimitError {
                max_calls: 0,
                window_ns: 40 * ONE_SEC,
                caller,
            }),
            "no call allowed for the rest of the pause"
        );
        assert_eq!(OPEN_UNLISTED_LEDGER_CALLS.with(Cell::get), 0);
        assert!(OPEN_CALLS_PER_LEDGER.with(|per_ledger| per_ledger.borrow().is_empty()));

        assert!(
            LedgerCallSlot::acquire(caller, ledger, ONE_MIN).is_ok(),
            "called again once the pause is over"
        );
    }
}
