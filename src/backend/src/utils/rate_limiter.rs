use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, VecDeque},
    thread::LocalKey,
};

use candid::Principal;
use ic_cdk::api::msg_caller;
use shared::types::{signer::RateLimitError, tip::MAX_FAILED_TIP_PAYOUTS_PER_SENDER};

thread_local! {
    /// High-frequency guard rate limiter checked **before** any inter-canister
    /// call.  Designed to cheaply reject rapid-fire requests that would otherwise
    /// drain cycles through the allowance check.
    ///
    /// Limit: 10 calls per caller per minute.
    pub(crate) static ALLOW_SIGNING_GUARD_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 1_000_000_000);

    /// Rate-limits `allow_signing`'s approvals: max 2 per caller per day.
    pub(crate) static ALLOW_SIGNING_RATE_LIMITER: RateLimiter =
        RateLimiter::new(2, 24 * 60 * 60 * 1_000_000_000);

    /// Rate-limits `get_allowed_cycles`: max 10 calls per caller per minute.
    pub(crate) static GET_ALLOWED_CYCLES_RATE_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 1_000_000_000);

    /// Rate-limits `top_up_cycles_ledger`: max 5 calls per caller per minute.
    pub(crate) static TOP_UP_CYCLES_LEDGER_RATE_LIMITER: RateLimiter =
        RateLimiter::new(5, 60 * 1_000_000_000);

    /// Rate-limits `btc_add_pending_transaction`: max 10 calls per caller per minute.
    pub(crate) static BTC_ADD_PENDING_TX_RATE_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 1_000_000_000);

    /// Rate-limits `btc_get_pending_transactions`: max 15 calls per caller per minute.
    pub(crate) static BTC_GET_PENDING_TX_RATE_LIMITER: RateLimiter =
        RateLimiter::new(15, 60 * 1_000_000_000);

    /// Rate-limits the `bitcoin_get_utxos` pages the backend reads for a caller after the first
    /// page of a call: max 20 per caller per minute, shared by `btc_add_pending_transaction` and
    /// `btc_get_pending_transactions`. Each endpoint's own limiter covers the first page of its
    /// calls.
    ///
    /// A page holds up to 1,000 UTXOs and the backend pays for each one: this budget keeps the
    /// backend's cost per caller bounded however many UTXOs the address holds. 20 a minute lets
    /// the wallet read about 10,000 UTXOs twice a minute. A read that runs out continues on the
    /// caller's next call from the page it stopped at (`bitcoin::api::get_all_utxos`).
    pub(crate) static BTC_UTXO_PAGES_RATE_LIMITER: RateLimiter =
        RateLimiter::new(20, 60 * 1_000_000_000);

    /// Rate-limits the pages of a pruning's read at the chain tip, after the first page of a call:
    /// max 20 per caller per minute, apart from `BTC_UTXO_PAGES_RATE_LIMITER`. The tip is read only
    /// while a pending transaction older than an hour still spends a listed UTXO
    /// (`BtcUserPendingTransactionsModel::needs_tip_utxos`), so this adds cost only then. With its
    /// own budget, the read at the other floor, which starts over 5 minutes after it finishes,
    /// never takes the pages the tip read needs to finish within the hour it can be continued.
    pub(crate) static BTC_UTXO_TIP_PAGES_RATE_LIMITER: RateLimiter =
        RateLimiter::new(20, 60 * 1_000_000_000);

    /// Rate-limits `sign_onramper_widget_url` and `sign_onramper_widget_url_v2` together: max 30
    /// calls per caller per minute across both. The widget re-signs on reactive input changes, so
    /// the limit is generous for legitimate use while still bounding abuse of the endpoints as a
    /// signing oracle for `OnRamper`'s secret or key.
    pub(crate) static SIGN_ONRAMPER_WIDGET_URL_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `get_frontend_api_keys`: max 10 calls per caller per minute. The wallet reads
    /// the keys once every 5 minutes in each open tab. A call whose delegation chain the backend
    /// has already checked costs little; a new chain costs about 1.15B cycles to check.
    pub(crate) static GET_FRONTEND_API_KEYS_RATE_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 1_000_000_000);

    /// Rate-limits `set_frontend_api_keys` and `clear_frontend_api_keys` together: max 10 calls
    /// per caller per hour. Only rotators and controllers get past their guard, and rotating or
    /// clearing the keys takes one call.
    pub(crate) static SET_FRONTEND_API_KEYS_RATE_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 60 * 1_000_000_000);

    /// Rate-limits `save_user_transactions`: max 30 calls per caller per minute. The wallet
    /// saves only newly finalized transactions, one call per token, and a refused save is
    /// sent again with the next load.
    pub(crate) static SAVE_USER_TRANSACTIONS_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `set_custom_token`, `set_many_custom_tokens` and `remove_custom_token`
    /// together: max 30 calls per caller per minute. The wallet saves a set of tokens in one
    /// call, and the suggested tokens (at most 15) in one call each.
    pub(crate) static CUSTOM_TOKEN_WRITE_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `list_custom_tokens`: max 120 calls per caller per minute. The wallet loads
    /// the list once or twice when it starts and once after each save, for every token standard
    /// together.
    pub(crate) static LIST_CUSTOM_TOKENS_RATE_LIMITER: RateLimiter =
        RateLimiter::new(120, 60 * 1_000_000_000);

    /// Rate-limits `create_contact`, `update_contact` and `delete_contact` together: max 30 calls
    /// per caller per minute. The wallet writes one contact per action of the user.
    pub(crate) static CONTACT_WRITE_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `set_personal_note`: max 30 calls per caller per minute.
    /// Generous — a single `set` covers both add and edit — while bounding write
    /// abuse of the encrypted store.
    pub(crate) static SET_PERSONAL_NOTE_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `delete_personal_note`: max 30 calls per caller per minute.
    pub(crate) static DELETE_PERSONAL_NOTE_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `create_personal_note_share`: max 20 calls per caller per
    /// minute. The authenticated creator is a real principal, so this is a
    /// normal per-caller limit (mirrors `SET_PERSONAL_NOTE_RATE_LIMITER`).
    pub(crate) static CREATE_PERSONAL_NOTE_SHARE_RATE_LIMITER: RateLimiter =
        RateLimiter::new(20, 60 * 1_000_000_000);

    /// Rate-limits `create_tip`. The sender is an authenticated principal, so the
    /// per-caller tiers (20/min, 200/hour) carry most of the weight; the global
    /// tiers (150/min, 1500/hour) are what a per-caller limit cannot see, namely
    /// a flood spread across many principals. A call reaches them only after the
    /// Internet Identity check, see [`TieredRateLimiter::check_caller_verified`].
    ///
    /// Creates on the ledgers the backend lists count in a [`SharedPool`] of
    /// their own, so the global tiers hold twice these numbers in total and
    /// creates on other ledgers can never use up what tips on listed ledgers
    /// need. The per-caller tiers are one budget across both.
    ///
    /// The global numbers are generous on purpose. Each call makes two ledger
    /// *queries* — a few million cycles when the ledger's reply is small, three
    /// orders of magnitude below a vetKD derivation — so the ceiling is here to
    /// stop a runaway, not to ration ordinary use. A ledger whose reply is
    /// oversized is paid for at most five times before `tips::icrc2` stops
    /// calling it. Any value is stricter than what this had before, which was no
    /// global ceiling at all.
    pub(crate) static CREATE_TIP_RATE_LIMITER: TieredRateLimiter =
        TieredRateLimiter::with_tiers(20, 200, 150, 1500);

    /// Rate-limits `claim_tip`, per caller only (20/min, 200/hour). A claim
    /// always has a real principal to charge it to, since the payout needs a
    /// destination.
    ///
    /// No shared tier. A wrong code is turned down from state alone, before any
    /// ledger call, and a claim code carries 128 random bits, so no number of
    /// principals can guess one. A claim with the right code either pays out,
    /// which ends the tip, or is charged to the tip's sender in
    /// [`FAILED_TIP_PAYOUT_RATE_LIMITER`]. A shared tier would add no bound,
    /// only a budget that principals made for nothing could use up for every
    /// claimer.
    pub(crate) static CLAIM_TIP_RATE_LIMITER: TieredRateLimiter =
        TieredRateLimiter::without_shared_tiers(20, 200);

    /// Rate-limits the tip payouts that do not pay out:
    /// [`MAX_FAILED_TIP_PAYOUTS_PER_SENDER`] an hour, keyed by the tip's sender
    /// rather than by the claimer.
    ///
    /// `claim_tip` checks it once the code has matched and charges it before the
    /// ledger call, so payouts in flight together count too. A payout that pays
    /// gives its charge back; one that does not, refused or unanswered alike,
    /// keeps it. Keyed by sender, the failures of one
    /// sender's tips hold back the claims of that sender's tips only; a budget
    /// shared by every claim would let them hold back every claimer.
    pub(crate) static FAILED_TIP_PAYOUT_RATE_LIMITER: RateLimiter =
        RateLimiter::new(MAX_FAILED_TIP_PAYOUTS_PER_SENDER, 60 * 60 * 1_000_000_000);

    /// Rate-limits `cancel_tip`, per caller only. Cheap state-only work on the
    /// caller's own tips, so the tiers exist to keep a loop from writing to
    /// stable memory without limit rather than to bound cycles, and a shared
    /// tier would bound nothing a caller can reach.
    pub(crate) static CANCEL_TIP_RATE_LIMITER: TieredRateLimiter =
        TieredRateLimiter::without_shared_tiers(30, 300);

    /// Rate-limits `set_tip_secret`, per caller only. The endpoint stores a code
    /// only for one of the caller's own tips, so the store is bounded by the
    /// tips themselves; the tiers keep a loop from rewriting it without limit.
    ///
    /// Same per-caller tiers as `CREATE_TIP_RATE_LIMITER` because the browser
    /// calls this exactly once per created tip: anything a legitimate sender can
    /// do here is already bounded by what they can create.
    pub(crate) static SET_TIP_SECRET_RATE_LIMITER: TieredRateLimiter =
        TieredRateLimiter::without_shared_tiers(20, 200);

    /// Rate-limits `get_personal_notes_encrypted_vetkey` — the paid vetKD
    /// derivation. Per-caller (2/min, 10/hour), then the Internet Identity check,
    /// then a shared global (20/min, 100/hour). See
    /// [`TieredRateLimiter::check_caller_verified`].
    pub(crate) static GET_PERSONAL_NOTES_ENCRYPTED_VETKEY_RATE_LIMITER: TieredRateLimiter =
        TieredRateLimiter::new();

    /// Verification-key reads for the personal-notes store.
    ///
    /// An ordinary limiter, as `GET_TIP_VETKEY_PUBLIC_KEY_RATE_LIMITER`: the
    /// endpoint returns a caller-independent constant that the canister caches
    /// after the first call, so it costs no vetKD derivation and there is nothing
    /// for a shared budget to bound.
    pub(crate) static GET_PERSONAL_NOTES_VETKEY_PUBLIC_KEY_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// vetKD derivation for the tip-secrets store. Its own limiter rather than a
    /// shared one, so a sender recovering tip links cannot exhaust the budget for
    /// reading their notes, or the reverse.
    ///
    /// A raised burst cap (5/min instead of 2), because unlike notes this
    /// derivation sits on the *create* path: a sender spends one per page load,
    /// and at 2/min a third reload inside a minute failed — which silently cost
    /// that tip its recoverable link. The hourly tiers are untouched, so
    /// worst-case cycle spend is unchanged.
    ///
    /// The shared tiers come after the Internet Identity check, as for notes.
    pub(crate) static GET_TIP_ENCRYPTED_VETKEY_RATE_LIMITER: TieredRateLimiter =
        TieredRateLimiter::with_caller_burst(5);

    /// Verification-key reads for the tip-secrets store.
    ///
    /// Deliberately an ordinary limiter, not [`TieredRateLimiter`]: this
    /// endpoint returns a caller-independent constant that the canister now
    /// caches after the first call, so it costs no vetKD derivation and metering
    /// it like one was actively harmful. The browser fetches it alongside the
    /// derivation, so a rejection here used to discard a derivation that had
    /// already been paid for.
    pub(crate) static GET_TIP_VETKEY_PUBLIC_KEY_RATE_LIMITER: RateLimiter =
        RateLimiter::new(30, 60 * 1_000_000_000);

    /// Rate-limits `update_user_agreements`: max 10 calls per caller per minute. The wallet
    /// calls it when the user accepts a new version of the agreements.
    pub(crate) static UPDATE_USER_AGREEMENTS_RATE_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 1_000_000_000);

    /// Rate-limits `update_provider_agreements`: max 10 calls per caller per minute. The wallet
    /// calls it when the user accepts a provider's terms before a swap.
    pub(crate) static UPDATE_PROVIDER_AGREEMENTS_RATE_LIMITER: RateLimiter =
        RateLimiter::new(10, 60 * 1_000_000_000);

    /// Limits how often a caller records token activity for the backend price refresh: 3 times
    /// per minute, shared by `get_exchange_rates` and the custom-token endpoints.
    ///
    /// A recording writes an entry for each of the caller's custom tokens, up to 1,000, and keeps
    /// them in the refresh for 10 minutes, so a second one within the minute adds nothing. The
    /// wallet asks for rates once a minute; 3 leaves room for a reload or a token change.
    pub(crate) static TOKEN_ACTIVITY_RATE_LIMITER: RateLimiter =
        RateLimiter::new(3, 60 * 1_000_000_000);
}

/// Per-caller sliding-window rate limiter for IC canister methods.
///
/// Tracks timestamps of recent calls per principal and rejects any call
/// that would exceed the configured limit within the time window.
///
/// # Example
///
/// ```ignore
/// thread_local! {
///     static SIGNING_LIMITER: RateLimiter = RateLimiter::new(
///         10,                          // max 10 calls
///         60 * 1_000_000_000,          // per 60 seconds (in nanoseconds)
///     );
/// }
///
/// #[update(guard = "caller_is_not_anonymous")]
/// pub fn sign_transaction(req: SignRequest) -> Result<SignResponse, SignError> {
///     SIGNING_LIMITER.with(|rl| rl.check_caller())?;
///     // ... endpoint logic
/// }
/// ```
pub(crate) struct RateLimiter {
    max_calls: u32,
    window_ns: u64,
    /// Once the tracked-principal map exceeds this many entries, the next
    /// mutating call sweeps out principals with no calls left inside the window
    /// (see [`Self::prune_idle`]).
    tracking_cap: usize,
    /// Timestamp of the last idle sweep. The sweep is throttled to at most once
    /// per `window_ns` so it can't run on every call while the map sits above
    /// the cap (see [`Self::prune_idle`]).
    last_prune_ns: Cell<u64>,
    calls: RefCell<HashMap<Principal, VecDeque<u64>>>,
}

impl RateLimiter {
    /// Default idle-sweep threshold. It is a sweep trigger, **not** a hard cap:
    /// genuinely-active principals are never evicted, so the map may sit above
    /// it under real load. At this size the map is on the order of ~1 MB.
    const MAX_TRACKED_CALLERS: usize = 10_000;

    /// Creates a new rate limiter.
    ///
    /// - `max_calls`: maximum number of calls allowed within the window.
    /// - `window_ns`: sliding window duration in **nanoseconds**.
    #[must_use]
    pub fn new(max_calls: u32, window_ns: u64) -> Self {
        Self::with_tracking_cap(max_calls, window_ns, Self::MAX_TRACKED_CALLERS)
    }

    /// Like [`Self::new`] but with an explicit idle-sweep threshold. Exposed so
    /// tests can drive the sweep with a small cap.
    #[must_use]
    pub fn with_tracking_cap(max_calls: u32, window_ns: u64, tracking_cap: usize) -> Self {
        Self {
            max_calls,
            window_ns,
            tracking_cap,
            last_prune_ns: Cell::new(0),
            calls: RefCell::new(HashMap::new()),
        }
    }

    /// Checks whether the given principal is within the rate limit,
    /// using the current IC time.
    ///
    /// Records the call timestamp when within limits; returns
    /// [`RateLimitError`] when the limit has been reached.
    pub fn check_principal(&self, principal: Principal) -> Result<(), RateLimitError> {
        self.check_at(principal, ic_cdk::api::time())
    }

    /// Checks whether the current IC caller is within the rate limit.
    ///
    /// Records the call timestamp when within limits; returns
    /// [`RateLimitError`] when the limit has been reached.
    pub fn check_caller(&self) -> Result<(), RateLimitError> {
        self.check_principal(msg_caller())
    }

    /// Checks the rate limit for a given principal at a specific timestamp.
    ///
    /// Exposed for testability so callers can inject controlled timestamps.
    pub fn check_at(&self, caller: Principal, now_ns: u64) -> Result<(), RateLimitError> {
        let mut calls = self.calls.borrow_mut();
        self.prune_idle(&mut calls, now_ns);
        let caller_calls = calls.entry(caller).or_default();

        let window_start = now_ns.saturating_sub(self.window_ns);

        while let Some(&front) = caller_calls.front() {
            if front <= window_start {
                caller_calls.pop_front();
            } else {
                break;
            }
        }

        if caller_calls.len() >= self.max_calls as usize {
            return Err(RateLimitError {
                max_calls: self.max_calls,
                window_ns: self.window_ns,
                caller,
            });
        }

        caller_calls.push_back(now_ns);
        Ok(())
    }

    /// Checks the limit for `caller` at `now_ns` **without recording** the call
    /// and without creating a `HashMap` entry for a previously-unseen caller.
    /// Lets a caller peek a tier before any tier records, so a rejected call
    /// leaves no state behind.
    pub fn check_only(&self, caller: Principal, now_ns: u64) -> Result<(), RateLimitError> {
        let calls = self.calls.borrow();
        let window_start = now_ns.saturating_sub(self.window_ns);
        let in_window = calls.get(&caller).map_or(0, |caller_calls| {
            caller_calls
                .iter()
                .filter(|&&timestamp| timestamp > window_start)
                .count()
        });

        if in_window >= self.max_calls as usize {
            return Err(RateLimitError {
                max_calls: self.max_calls,
                window_ns: self.window_ns,
                caller,
            });
        }
        Ok(())
    }

    /// Records a call for `caller` at `now_ns`, pruning timestamps that have
    /// aged out of the window. Does not enforce the limit — call only after
    /// [`Self::check_only`] has confirmed the tier is within limits.
    pub fn record(&self, caller: Principal, now_ns: u64) {
        let mut calls = self.calls.borrow_mut();
        self.prune_idle(&mut calls, now_ns);
        let caller_calls = calls.entry(caller).or_default();

        let window_start = now_ns.saturating_sub(self.window_ns);
        while let Some(&front) = caller_calls.front() {
            if front <= window_start {
                caller_calls.pop_front();
            } else {
                break;
            }
        }

        caller_calls.push_back(now_ns);
    }

    /// Takes back one call [`Self::record`] stored for `caller` at `at_ns`, for
    /// a call charged before it is known whether it counts. Does nothing if
    /// there is no such call.
    pub fn forget(&self, caller: Principal, at_ns: u64) {
        let mut calls = self.calls.borrow_mut();
        let Some(caller_calls) = calls.get_mut(&caller) else {
            return;
        };
        if let Some(index) = caller_calls
            .iter()
            .position(|&timestamp| timestamp == at_ns)
        {
            caller_calls.remove(index);
        }
        if caller_calls.is_empty() {
            calls.remove(&caller);
        }
    }

    /// Bounds heap growth: once the tracked-principal map exceeds
    /// `tracking_cap`, drop every principal whose most recent call has aged out
    /// of the window. Idle-only — a principal with an in-window call is kept, so
    /// this never changes a rate-limit decision; it only reclaims dead entries.
    ///
    /// The `retain` sweep is throttled to at most once per `window_ns`: above
    /// the cap it would otherwise run on every mutating call, and since active
    /// principals are never evicted, a map that is legitimately above the cap
    /// stays there and re-sweeps on every call while reclaiming nothing. The
    /// throttle bounds that cost without weakening reclamation — a principal
    /// idle at a skipped sweep was already idle at the previous one, so it is
    /// still dropped within one window of going idle.
    fn prune_idle(&self, calls: &mut HashMap<Principal, VecDeque<u64>>, now_ns: u64) {
        if calls.len() <= self.tracking_cap {
            return;
        }
        if now_ns.saturating_sub(self.last_prune_ns.get()) < self.window_ns {
            return;
        }
        self.last_prune_ns.set(now_ns);
        let window_start = now_ns.saturating_sub(self.window_ns);
        calls.retain(|_, timestamps| timestamps.back().is_some_and(|&last| last > window_start));
    }

    #[cfg(test)]
    fn tracked_callers(&self) -> usize {
        self.calls.borrow().len()
    }
}

/// Traps when the caller has no calls left in `limiter`, and counts the call otherwise.
///
/// For endpoints without a rate-limit error in their interface. A refused call is not counted, so
/// the trap takes nothing back. A call that is counted and then turned down must answer without a
/// trap, which would take the count back.
pub(crate) fn check_rate_limit(limiter: &'static LocalKey<RateLimiter>) {
    let caller = msg_caller();
    let now_ns = ic_cdk::api::time();
    limiter.with(|limiter| {
        if let Err(e) = limiter.check_only(caller, now_ns) {
            ic_cdk::trap(format!(
                "Rate limit reached: at most {} calls per {} seconds",
                e.max_calls,
                e.window_ns / 1_000_000_000
            ));
        }
        limiter.record(caller, now_ns);
    });
}

/// Which budget of a [`TieredRateLimiter`]'s shared tiers a call counts against.
///
/// Each pool has the full shared tiers. Every endpoint uses `Common`;
/// `create_tip` counts creates on the ledgers the backend lists in
/// `ListedLedgers`, so creates on other ledgers can never use up the budget that
/// tips on listed ledgers need.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SharedPool {
    Common,
    ListedLedgers,
}

impl SharedPool {
    /// The fixed key the shared tiers count this pool's calls under. Only these
    /// keys ever reach the shared tiers, so they need only differ from each
    /// other.
    fn bucket(self) -> Principal {
        match self {
            Self::Common => Principal::anonymous(),
            Self::ListedLedgers => Principal::management_canister(),
        }
    }
}

/// Tiered rate limiter: per-caller minute and hour tiers, plus shared global
/// minute and hour tiers unless built with [`Self::without_shared_tiers`].
///
/// The per-caller tiers bound one principal; the global tiers bound aggregate
/// load, the only thing that stops a flood spread across many principals. Built
/// for the vetKey endpoints, hence [`Self::new`]'s defaults; the global shape is
/// what an endpoint wants when a single caller's budget is not the whole risk.
/// The other side of a shared budget: one principal with many accounts can
/// exhaust it for everyone.
///
/// Every tier is peeked before any tier records (see [`Self::check_at`]), so a
/// rejected call leaves no state: a per-caller rejection never touches the
/// global counters, and a call the global tier rejects never creates a
/// per-caller `HashMap` entry. The global tiers bucket every caller under one
/// fixed key, capping aggregate load against a many-principals flood the
/// per-caller tiers cannot see.
///
/// Principals cost nothing to make, so an endpoint with global tiers checks them
/// with [`Self::check_caller_verified`]: the Internet Identity check runs between
/// the caller's own tiers and the global ones.
///
/// **Requires an authenticated caller.** The fixed key of the [`SharedPool::Common`]
/// pool is `Principal::anonymous()`, so on an endpoint the anonymous principal can reach
/// the per-caller and global tiers become the same bucket: they consume each
/// other, and one unauthenticated client exhausts the global budget on its own.
/// Every caller today is behind `caller_is_registered_user` or
/// `caller_is_not_anonymous`, which is what makes the shared key safe — a
/// property of those guards, not of this type. An anonymous endpoint wants
/// [`RateLimiter`] against something it can actually distinguish callers by.
pub(crate) struct TieredRateLimiter {
    caller_minute: RateLimiter,
    caller_hour: RateLimiter,
    /// `None` for a limiter without a shared budget ([`Self::without_shared_tiers`]):
    /// a global tier records every allowed call under one key and counts them on
    /// each check, so a never-binding one would only cost work that grows with
    /// all callers' traffic.
    global_minute: Option<RateLimiter>,
    global_hour: Option<RateLimiter>,
}

impl TieredRateLimiter {
    const HOUR_NS: u64 = 60 * 60 * 1_000_000_000;
    const MINUTE_NS: u64 = 60 * 1_000_000_000;

    /// The tiers a vetKD derivation is sized for: per-caller 2/min and 10/hour,
    /// checked before a shared global 20/min and 100/hour.
    #[must_use]
    pub fn new() -> Self {
        Self::with_tiers(2, 10, 20, 100)
    }

    /// All four tiers chosen explicitly, for endpoints that are not vetKD
    /// derivations and so have entirely different economics.
    #[must_use]
    pub fn with_tiers(
        caller_minute: u32,
        caller_hour: u32,
        global_minute: u32,
        global_hour: u32,
    ) -> Self {
        Self {
            caller_minute: RateLimiter::new(caller_minute, Self::MINUTE_NS),
            caller_hour: RateLimiter::new(caller_hour, Self::HOUR_NS),
            global_minute: Some(RateLimiter::new(global_minute, Self::MINUTE_NS)),
            global_hour: Some(RateLimiter::new(global_hour, Self::HOUR_NS)),
        }
    }

    /// Same tiers as [`Self::new`] but with a chosen per-caller **burst** cap.
    ///
    /// Only the per-minute caller tier moves. That tier is a burst damper, not a
    /// cost control — the per-hour caller tier is, and it still binds at 10 — so
    /// raising this cannot increase worst-case hourly cycle spend for a caller.
    /// It exists because 2/min throttles ordinary use: one derivation is spent
    /// per page load, so two reloads inside a minute made the third fail.
    #[must_use]
    pub fn with_caller_burst(caller_minute: u32) -> Self {
        Self {
            caller_minute: RateLimiter::new(caller_minute, Self::MINUTE_NS),
            caller_hour: RateLimiter::new(10, Self::HOUR_NS),
            global_minute: Some(RateLimiter::new(20, Self::MINUTE_NS)),
            global_hour: Some(RateLimiter::new(100, Self::HOUR_NS)),
        }
    }

    /// Only per-caller minute and hour tiers, no shared budget. For cheap work,
    /// where a shared budget would bound no cost and only let one person with
    /// many principals turn every other caller away.
    #[must_use]
    pub fn without_shared_tiers(caller_minute: u32, caller_hour: u32) -> Self {
        Self {
            caller_minute: RateLimiter::new(caller_minute, Self::MINUTE_NS),
            caller_hour: RateLimiter::new(caller_hour, Self::HOUR_NS),
            global_minute: None,
            global_hour: None,
        }
    }

    /// Checks every tier for the current IC caller at the current IC time.
    pub fn check_caller(&self) -> Result<(), RateLimitError> {
        self.check_at(msg_caller(), ic_cdk::api::time())
    }

    /// Checks every tier for `caller` at `now_ns`. All tiers are peeked with
    /// [`RateLimiter::check_only`] first and only recorded once every tier
    /// passes, so a rejected call records nothing — no per-caller entry is
    /// created for a call the global tier rejects, and a per-caller rejection
    /// never touches the global counters. Exposed for testability (inject the
    /// caller and timestamp).
    pub fn check_at(&self, caller: Principal, now_ns: u64) -> Result<(), RateLimitError> {
        self.check_in(caller, now_ns, SharedPool::Common)
    }

    /// [`Self::check_at`], with the call counted in `pool` of the shared tiers.
    fn check_in(
        &self,
        caller: Principal,
        now_ns: u64,
        pool: SharedPool,
    ) -> Result<(), RateLimitError> {
        // Peek every tier without recording.
        for tier in self.caller_tiers() {
            tier.check_only(caller, now_ns)?;
        }
        self.check_shared_only(caller, now_ns, pool)?;

        // Every tier is within limits — record the call.
        for tier in self.caller_tiers() {
            tier.record(caller, now_ns);
        }
        for global in self.global_tiers() {
            global.record(pool.bucket(), now_ns);
        }
        Ok(())
    }

    /// Peeks `pool` of the shared tiers without recording. They bucket every
    /// caller under one fixed key per pool, so a rejection's `caller` is mapped
    /// back to the real caller (otherwise it would name the pool's key).
    fn check_shared_only(
        &self,
        caller: Principal,
        now_ns: u64,
        pool: SharedPool,
    ) -> Result<(), RateLimitError> {
        for global in self.global_tiers() {
            global.check_only(pool.bucket(), now_ns).map_err(|mut e| {
                e.caller = caller;
                e
            })?;
        }
        Ok(())
    }

    /// [`Self::check_verified_in`] in the common pool, for the current IC caller
    /// at the current IC time.
    pub fn check_caller_verified(
        &self,
        verify: impl FnOnce(Principal, u64) -> Result<(), String>,
    ) -> Result<(), VerifiedCallRefusal> {
        self.check_caller_verified_in(SharedPool::Common, verify)
    }

    /// [`Self::check_verified_in`] for the current IC caller at the current IC
    /// time.
    pub fn check_caller_verified_in(
        &self,
        pool: SharedPool,
        verify: impl FnOnce(Principal, u64) -> Result<(), String>,
    ) -> Result<(), VerifiedCallRefusal> {
        self.check_verified_in(msg_caller(), ic_cdk::api::time(), pool, verify)
    }

    /// [`Self::check_verified_in`] in the common pool.
    #[cfg(test)]
    pub fn check_verified_at(
        &self,
        caller: Principal,
        now_ns: u64,
        verify: impl FnOnce(Principal, u64) -> Result<(), String>,
    ) -> Result<(), VerifiedCallRefusal> {
        self.check_verified_in(caller, now_ns, SharedPool::Common, verify)
    }

    /// Checks the caller's own tiers, then `pool` of the shared tiers, then
    /// `verify`, for an endpoint whose shared tiers cap paid work: only a caller
    /// that passes `verify` (the Internet Identity check) is recorded in them, so
    /// keys made by a script cannot use them up for every other caller.
    ///
    /// - A full tier records nothing, as in [`Self::check_at`]. A full shared tier turns the call
    ///   away before `verify` runs, so no check is paid for while one is full.
    /// - A caller `verify` refuses is charged one call on its own tiers and none on the shared
    ///   ones. Charged, because a check can cost more than the call it guards: a chain that fails
    ///   it is checked in full every time it is sent.
    /// - A call that passes is recorded in every tier.
    ///
    /// Exposed for testability (inject the caller and timestamp).
    pub fn check_verified_in(
        &self,
        caller: Principal,
        now_ns: u64,
        pool: SharedPool,
        verify: impl FnOnce(Principal, u64) -> Result<(), String>,
    ) -> Result<(), VerifiedCallRefusal> {
        for tier in self.caller_tiers() {
            tier.check_only(caller, now_ns)
                .map_err(VerifiedCallRefusal::RateLimited)?;
        }
        self.check_shared_only(caller, now_ns, pool)
            .map_err(VerifiedCallRefusal::RateLimited)?;

        if let Err(msg) = verify(caller, now_ns) {
            for tier in self.caller_tiers() {
                tier.record(caller, now_ns);
            }
            return Err(VerifiedCallRefusal::Unverified(msg));
        }

        self.check_in(caller, now_ns, pool)
            .map_err(VerifiedCallRefusal::RateLimited)
    }

    fn caller_tiers(&self) -> [&RateLimiter; 2] {
        [&self.caller_minute, &self.caller_hour]
    }

    fn global_tiers(&self) -> impl Iterator<Item = &RateLimiter> {
        [&self.global_minute, &self.global_hour]
            .into_iter()
            .flatten()
    }
}

impl Default for TieredRateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

/// Why [`TieredRateLimiter::check_verified_at`] turned a call away.
pub(crate) enum VerifiedCallRefusal {
    /// A tier is full.
    RateLimited(RateLimitError),
    /// The check between the caller's own tiers and the shared ones refused the
    /// caller, with its reason.
    Unverified(String),
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use candid::Principal;
    use pretty_assertions::assert_eq;
    use shared::types::{
        bitcoin::{BtcAddPendingTransactionError, BtcGetPendingTransactionsError},
        signer::{topup::TopUpCyclesLedgerError, AllowSigningError, GetAllowedCyclesError},
    };

    use super::{
        RateLimiter, SharedPool, TieredRateLimiter, VerifiedCallRefusal,
        BTC_UTXO_PAGES_RATE_LIMITER, BTC_UTXO_TIP_PAGES_RATE_LIMITER, CANCEL_TIP_RATE_LIMITER,
        CLAIM_TIP_RATE_LIMITER, GET_PERSONAL_NOTES_VETKEY_PUBLIC_KEY_RATE_LIMITER,
        SET_TIP_SECRET_RATE_LIMITER,
    };

    fn test_principal(id: u8) -> Principal {
        Principal::from_slice(&[id])
    }

    const ONE_SEC: u64 = 1_000_000_000;

    #[test]
    fn allows_calls_within_limit() {
        let rl = RateLimiter::new(3, 10 * ONE_SEC);
        let caller = test_principal(1);

        assert!(rl.check_at(caller, ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 2 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 3 * ONE_SEC).is_ok());
    }

    #[test]
    fn rejects_when_limit_reached() {
        let rl = RateLimiter::new(3, 10 * ONE_SEC);
        let caller = test_principal(1);

        assert!(rl.check_at(caller, ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 2 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 3 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 4 * ONE_SEC).is_err());
    }

    #[test]
    fn allows_calls_after_window_expires() {
        let rl = RateLimiter::new(2, 5 * ONE_SEC);
        let caller = test_principal(1);

        assert!(rl.check_at(caller, ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 2 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 3 * ONE_SEC).is_err());

        // t=6 → window_start = 1; call at t=1 is evicted (1 ≤ 1).
        assert!(rl.check_at(caller, 6 * ONE_SEC).is_ok());
    }

    #[test]
    fn tracks_callers_independently() {
        let rl = RateLimiter::new(1, 10 * ONE_SEC);
        let alice = test_principal(1);
        let bob = test_principal(2);

        assert!(rl.check_at(alice, ONE_SEC).is_ok());
        assert!(rl.check_at(alice, 2 * ONE_SEC).is_err());

        assert!(rl.check_at(bob, 2 * ONE_SEC).is_ok());
        assert!(rl.check_at(bob, 3 * ONE_SEC).is_err());
    }

    #[test]
    fn sliding_window_evicts_oldest_first() {
        let rl = RateLimiter::new(3, 5 * ONE_SEC);
        let caller = test_principal(1);

        // Fill window: [t=1, t=3, t=5]
        assert!(rl.check_at(caller, ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 3 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 5 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 5 * ONE_SEC).is_err());

        // t=7 → window_start=2; call at t=1 evicted → [t=3, t=5, t=7]
        assert!(rl.check_at(caller, 7 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 7 * ONE_SEC).is_err());

        // t=9 → window_start=4; calls at t=3 evicted → [t=5, t=7, t=9]
        assert!(rl.check_at(caller, 9 * ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 9 * ONE_SEC).is_err());
    }

    /// A call taken back frees its place at once, only one call is taken back
    /// per `forget`, and a caller with nothing left is no longer tracked.
    #[test]
    fn a_forgotten_call_frees_its_place() {
        let rl = RateLimiter::new(2, 60 * ONE_SEC);
        let caller = test_principal(1);
        rl.record(caller, ONE_SEC);
        rl.record(caller, ONE_SEC);
        assert!(rl.check_only(caller, ONE_SEC).is_err());

        rl.forget(caller, ONE_SEC);
        assert!(rl.check_only(caller, ONE_SEC).is_ok());
        rl.record(caller, ONE_SEC);
        assert!(
            rl.check_only(caller, ONE_SEC).is_err(),
            "one call back, not both"
        );

        rl.forget(caller, 2 * ONE_SEC);
        assert!(
            rl.check_only(caller, ONE_SEC).is_err(),
            "a call never recorded frees nothing"
        );

        rl.forget(caller, ONE_SEC);
        rl.forget(caller, ONE_SEC);
        assert_eq!(rl.tracked_callers(), 0);
    }

    #[test]
    fn error_contains_correct_info() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();
        let err = rl.check_at(caller, 2 * ONE_SEC).unwrap_err();

        assert_eq!(err.max_calls, 1);
        assert_eq!(err.window_ns, 60 * ONE_SEC);
        assert_eq!(err.caller, caller);
    }

    #[test]
    fn allow_signing_error_carries_rate_limit_details() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();

        let res: Result<(), AllowSigningError> = rl
            .check_at(caller, 2 * ONE_SEC)
            .map_err(AllowSigningError::RateLimited);

        match res.unwrap_err() {
            AllowSigningError::RateLimited(e) => {
                assert_eq!(e.max_calls, 1);
                assert_eq!(e.window_ns, 60 * ONE_SEC);
                assert_eq!(e.caller, caller);
            }
            other => panic!("expected RateLimited, got {other:?}"),
        }
    }

    #[test]
    fn allow_signing_error_carries_guard_rate_limit_details() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();

        let res: Result<(), AllowSigningError> = rl
            .check_at(caller, 2 * ONE_SEC)
            .map_err(AllowSigningError::RateLimitedByGuard);

        match res.unwrap_err() {
            AllowSigningError::RateLimitedByGuard(e) => {
                assert_eq!(e.max_calls, 1);
                assert_eq!(e.window_ns, 60 * ONE_SEC);
                assert_eq!(e.caller, caller);
            }
            other => panic!("expected RateLimitedByGuard, got {other:?}"),
        }
    }

    #[test]
    fn fresh_instance_has_no_history() {
        let caller = test_principal(1);

        let rl = RateLimiter::new(1, 10 * ONE_SEC);
        rl.check_at(caller, ONE_SEC).unwrap();
        assert!(rl.check_at(caller, 2 * ONE_SEC).is_err());

        let rl2 = RateLimiter::new(1, 10 * ONE_SEC);
        assert!(rl2.check_at(caller, 3 * ONE_SEC).is_ok());
    }

    #[test]
    fn zero_max_calls_rejects_everything() {
        let rl = RateLimiter::new(0, 10 * ONE_SEC);
        let caller = test_principal(1);

        assert!(rl.check_at(caller, ONE_SEC).is_err());
    }

    #[test]
    fn get_allowed_cycles_error_carries_rate_limit_details() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();

        let res: Result<(), GetAllowedCyclesError> = rl
            .check_at(caller, 2 * ONE_SEC)
            .map_err(GetAllowedCyclesError::RateLimited);

        match res.unwrap_err() {
            GetAllowedCyclesError::RateLimited(e) => {
                assert_eq!(e.max_calls, 1);
                assert_eq!(e.window_ns, 60 * ONE_SEC);
                assert_eq!(e.caller, caller);
            }
            other => panic!("expected RateLimited, got {other:?}"),
        }
    }

    #[test]
    fn top_up_cycles_ledger_error_carries_rate_limit_details() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();

        let res: Result<(), TopUpCyclesLedgerError> = rl
            .check_at(caller, 2 * ONE_SEC)
            .map_err(TopUpCyclesLedgerError::RateLimited);

        match res.unwrap_err() {
            TopUpCyclesLedgerError::RateLimited(e) => {
                assert_eq!(e.max_calls, 1);
                assert_eq!(e.window_ns, 60 * ONE_SEC);
                assert_eq!(e.caller, caller);
            }
            other => panic!("expected RateLimited, got {other:?}"),
        }
    }

    #[test]
    fn btc_add_pending_tx_error_carries_rate_limit_details() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();

        let res: Result<(), BtcAddPendingTransactionError> = rl
            .check_at(caller, 2 * ONE_SEC)
            .map_err(BtcAddPendingTransactionError::RateLimited);

        let err = res.unwrap_err();

        let BtcAddPendingTransactionError::RateLimited(e) = err else {
            panic!("expected RateLimited");
        };

        assert_eq!(e.max_calls, 1);
        assert_eq!(e.window_ns, 60 * ONE_SEC);
        assert_eq!(e.caller, caller);
    }

    #[test]
    fn btc_get_pending_tx_error_carries_rate_limit_details() {
        let rl = RateLimiter::new(1, 60 * ONE_SEC);
        let caller = test_principal(42);

        rl.check_at(caller, ONE_SEC).unwrap();

        let res: Result<(), BtcGetPendingTransactionsError> = rl
            .check_at(caller, 2 * ONE_SEC)
            .map_err(BtcGetPendingTransactionsError::RateLimited);

        let err = res.unwrap_err();

        let BtcGetPendingTransactionsError::RateLimited(e) = err else {
            panic!("expected RateLimited");
        };

        assert_eq!(e.max_calls, 1);
        assert_eq!(e.window_ns, 60 * ONE_SEC);
        assert_eq!(e.caller, caller);
    }

    #[test]
    fn btc_utxo_pages_allow_20_per_caller_per_minute() {
        let caller = test_principal(42);

        BTC_UTXO_PAGES_RATE_LIMITER.with(|rl| {
            for _ in 0..20 {
                rl.check_at(caller, ONE_SEC).unwrap();
            }

            let err = rl.check_at(caller, 2 * ONE_SEC).unwrap_err();
            assert_eq!(err.max_calls, 20);
            assert_eq!(err.window_ns, 60 * ONE_SEC);
            assert_eq!(err.caller, caller);

            rl.check_at(test_principal(43), 2 * ONE_SEC).unwrap();
            rl.check_at(caller, 61 * ONE_SEC).unwrap();
        });
    }

    #[test]
    fn btc_utxo_tip_pages_have_their_own_budget_of_20_per_caller_per_minute() {
        let caller = test_principal(44);

        BTC_UTXO_PAGES_RATE_LIMITER.with(|rl| {
            for _ in 0..20 {
                rl.check_at(caller, ONE_SEC).unwrap();
            }
            assert!(rl.check_at(caller, 2 * ONE_SEC).is_err());
        });

        BTC_UTXO_TIP_PAGES_RATE_LIMITER.with(|rl| {
            for _ in 0..20 {
                rl.check_at(caller, 2 * ONE_SEC).unwrap();
            }

            let err = rl.check_at(caller, 3 * ONE_SEC).unwrap_err();
            assert_eq!(err.max_calls, 20);
            assert_eq!(err.window_ns, 60 * ONE_SEC);
        });
    }

    #[test]
    fn vetkey_per_caller_minute_limit() {
        let rl = TieredRateLimiter::new();
        let caller = test_principal(1);

        assert!(rl.check_at(caller, ONE_SEC).is_ok());
        assert!(rl.check_at(caller, 2 * ONE_SEC).is_ok());

        let err = rl.check_at(caller, 3 * ONE_SEC).unwrap_err();
        assert_eq!(err.max_calls, 2);
        assert_eq!(err.window_ns, 60 * ONE_SEC);
    }

    #[test]
    fn vetkey_per_caller_hour_limit() {
        let rl = TieredRateLimiter::new();
        let caller = test_principal(1);

        // 61s apart so the per-minute tier (2/min) never trips; the per-hour
        // tier (10/hour) then rejects the 11th call.
        for i in 0..10u64 {
            let t = ONE_SEC + i * 61 * ONE_SEC;
            assert!(rl.check_at(caller, t).is_ok(), "call {i} should pass");
        }

        let err = rl
            .check_at(caller, ONE_SEC + 10 * 61 * ONE_SEC)
            .unwrap_err();
        assert_eq!(err.max_calls, 10);
        assert_eq!(err.window_ns, 60 * 60 * ONE_SEC);
    }

    #[test]
    fn vetkey_global_minute_limit_across_callers() {
        let rl = TieredRateLimiter::new();

        // 20 distinct callers, one call each — the global per-minute cap is 20.
        for id in 1..=20u8 {
            assert!(
                rl.check_at(test_principal(id), ONE_SEC).is_ok(),
                "caller {id}"
            );
        }

        let err = rl.check_at(test_principal(21), ONE_SEC).unwrap_err();
        assert_eq!(err.max_calls, 20);
        assert_eq!(err.window_ns, 60 * ONE_SEC);
        // The global tier buckets under `Principal::anonymous()` internally, but
        // the error must report the real caller, not the bucket key.
        assert_eq!(err.caller, test_principal(21));
    }

    #[test]
    fn a_global_tier_catches_a_flood_the_per_caller_tier_cannot_see() {
        // Why the global tiers exist at all, and why an endpoint may want them
        // sized differently from the per-caller ones: a per-caller limit is blind
        // to one call each from a thousand fresh principals, and identities are
        // free to create.
        let rl = TieredRateLimiter::with_tiers(20, 200, 5, 50);

        for id in 1..=5u8 {
            assert!(
                rl.check_at(test_principal(id), ONE_SEC).is_ok(),
                "caller {id} is well inside its own budget"
            );
        }

        let err = rl.check_at(test_principal(6), ONE_SEC).unwrap_err();
        assert_eq!(
            err.max_calls, 5,
            "the sixth distinct caller is refused by the global tier, not its own"
        );
    }

    #[test]
    fn a_raised_burst_lifts_the_minute_tier_and_leaves_the_hour_tier_binding() {
        let burst = TieredRateLimiter::with_caller_burst(5);
        let caller = test_principal(1);

        // Five inside one minute, where the default would have stopped at two.
        for call in 1..=5 {
            assert!(
                burst.check_at(caller, ONE_SEC).is_ok(),
                "call {call} of the raised burst"
            );
        }
        assert!(
            burst.check_at(caller, ONE_SEC).is_err(),
            "six is still too many"
        );

        // The point of the change: worst-case hourly spend is unmoved, because
        // the hour tier binds at 10 regardless of how the bursts are shaped.
        // Five more across later minutes reach that cap, and the eleventh fails.
        for call in 6..=10u64 {
            let minute_later = ONE_SEC + call * 60 * ONE_SEC;
            assert!(
                burst.check_at(caller, minute_later).is_ok(),
                "call {call} within the hour"
            );
        }
        let err = burst
            .check_at(caller, ONE_SEC + 11 * 60 * ONE_SEC)
            .unwrap_err();
        assert_eq!(
            err.max_calls, 10,
            "the hour tier is what refused, so the cost ceiling is unchanged"
        );
    }

    #[test]
    fn the_default_tiers_survive_the_move_into_with_tiers() {
        // All four, because `with_tiers` takes four positional numbers and
        // getting one pair the wrong way round is the mistake this is for.
        // Asserting only the first tier would have passed with the hour and
        // global limits silently swapped.
        let caller_minute = TieredRateLimiter::new();
        let caller = test_principal(1);

        assert!(caller_minute.check_at(caller, ONE_SEC).is_ok());
        assert!(caller_minute.check_at(caller, ONE_SEC).is_ok());
        assert!(
            caller_minute.check_at(caller, ONE_SEC).is_err(),
            "2 per minute per caller"
        );

        // Spread one call per minute so the minute tier never bites, and the
        // tenth is what the hour tier has to refuse.
        let caller_hour = TieredRateLimiter::new();

        for minute in 0..10 {
            assert!(
                caller_hour
                    .check_at(caller, minute * TieredRateLimiter::MINUTE_NS + ONE_SEC)
                    .is_ok(),
                "10 per hour per caller: call {minute} should pass"
            );
        }
        assert!(
            caller_hour
                .check_at(caller, 10 * TieredRateLimiter::MINUTE_NS + ONE_SEC)
                .is_err(),
            "10 per hour per caller"
        );

        // A fresh principal each time, so only the global tiers can refuse.
        let global_minute = TieredRateLimiter::new();

        for n in 0..20 {
            assert!(
                global_minute.check_at(test_principal(n), ONE_SEC).is_ok(),
                "20 per minute globally: call {n} should pass"
            );
        }
        assert!(
            global_minute
                .check_at(test_principal(200), ONE_SEC)
                .is_err(),
            "20 per minute globally"
        );

        // Five a minute across twenty minutes: 100 calls that all sit inside one
        // sliding hour, and never trip the 20-per-minute tier on the way. One per
        // minute would spread them over 100 minutes, where the hour window only
        // ever holds the last 60 and the limit is never reached.
        let global_hour = TieredRateLimiter::new();

        for n in 0..100 {
            let at = u64::from(n / 5) * TieredRateLimiter::MINUTE_NS + ONE_SEC;

            assert!(
                global_hour.check_at(test_principal(n), at).is_ok(),
                "100 per hour globally: call {n} should pass"
            );
        }
        assert!(
            global_hour
                .check_at(
                    test_principal(200),
                    20 * TieredRateLimiter::MINUTE_NS + ONE_SEC
                )
                .is_err(),
            "100 per hour globally"
        );
    }

    #[test]
    fn vetkey_per_caller_rejection_does_not_consume_global() {
        let rl = TieredRateLimiter::new();
        let heavy = test_principal(1);

        // Heavy caller: 2 pass (2 global slots used); the 3rd is rejected by the
        // per-caller minute tier and must NOT touch the global counter.
        assert!(rl.check_at(heavy, ONE_SEC).is_ok());
        assert!(rl.check_at(heavy, ONE_SEC).is_ok());
        assert!(rl.check_at(heavy, ONE_SEC).is_err());

        // 18 more distinct callers must still fit (global left = 20 - 2 = 18); if
        // the rejected 3rd call had consumed a global slot, only 17 would fit.
        for id in 2..=19u8 {
            assert!(
                rl.check_at(test_principal(id), ONE_SEC).is_ok(),
                "caller {id}"
            );
        }

        // Global is now at 20 → the next distinct caller trips the global tier.
        let err = rl.check_at(test_principal(20), ONE_SEC).unwrap_err();
        assert_eq!(err.max_calls, 20);
    }

    #[test]
    fn check_only_does_not_record() {
        let rl = RateLimiter::new(1, 10 * ONE_SEC);
        let caller = test_principal(1);

        // Repeated peeks never trip the limit — nothing is recorded.
        assert!(rl.check_only(caller, ONE_SEC).is_ok());
        assert!(rl.check_only(caller, ONE_SEC).is_ok());
        assert!(rl.check_only(caller, ONE_SEC).is_ok());
    }

    #[test]
    fn record_then_check_only_reflects_the_recorded_call() {
        let rl = RateLimiter::new(1, 10 * ONE_SEC);
        let caller = test_principal(1);

        rl.record(caller, ONE_SEC);

        let err = rl.check_only(caller, 2 * ONE_SEC).unwrap_err();
        assert_eq!(err.max_calls, 1);
        assert_eq!(err.caller, caller);
    }

    #[test]
    fn vetkey_global_rejection_does_not_consume_caller_budget() {
        let rl = TieredRateLimiter::new();

        // Saturate the global minute tier with 20 distinct callers.
        for id in 1..=20u8 {
            assert!(
                rl.check_at(test_principal(id), ONE_SEC).is_ok(),
                "caller {id}"
            );
        }

        // A fresh caller is rejected by the global tier — and records nothing.
        let caller = test_principal(21);
        assert!(rl.check_at(caller, ONE_SEC).is_err());

        // A minute later the global window has slid; the caller still has its
        // full per-minute budget (the rejected attempt consumed nothing).
        let later = 61 * ONE_SEC;
        assert!(rl.check_at(caller, later).is_ok());
        assert!(rl.check_at(caller, later).is_ok());
        let err = rl.check_at(caller, later).unwrap_err();
        assert_eq!(err.max_calls, 2);
    }

    #[test]
    fn prunes_idle_callers_once_over_the_cap() {
        // Sweep threshold of 1: caller 2 pushes the map over it; caller 3 triggers the sweep.
        let rl = RateLimiter::with_tracking_cap(1, 10 * ONE_SEC, 1);

        rl.record(test_principal(1), ONE_SEC);
        rl.record(test_principal(2), ONE_SEC);

        // t=100s is past the 10s window, so callers 1 and 2 are idle and pruned;
        // only the caller recorded now remains.
        rl.record(test_principal(3), 100 * ONE_SEC);

        assert_eq!(rl.tracked_callers(), 1);
    }

    #[test]
    fn does_not_prune_active_callers() {
        let rl = RateLimiter::with_tracking_cap(5, 10 * ONE_SEC, 1);

        // Three callers, all active (in-window at t=100s). The third record
        // tips the map over the cap of 1 and triggers a sweep, but nothing is
        // idle so it evicts nothing.
        rl.record(test_principal(1), 100 * ONE_SEC);
        rl.record(test_principal(2), 100 * ONE_SEC);
        rl.record(test_principal(3), 100 * ONE_SEC);

        assert_eq!(rl.tracked_callers(), 3);
    }

    #[test]
    fn sweep_runs_at_most_once_per_window() {
        // Cap of 2, 10s window.
        let rl = RateLimiter::with_tracking_cap(2, 10 * ONE_SEC, 2);

        // Four callers whose most recent calls all fall inside the window at
        // t=100s, so the first over-cap sweep keeps them all and the map stays
        // above the cap.
        rl.record(test_principal(1), 92 * ONE_SEC);
        rl.record(test_principal(2), 93 * ONE_SEC);
        rl.record(test_principal(3), 100 * ONE_SEC);
        rl.record(test_principal(4), 100 * ONE_SEC); // triggers sweep #1 (t=100s)
        assert_eq!(rl.tracked_callers(), 4);

        // By t=103s caller 1 (last call t=92s) has aged out of the window, but
        // only 3s have passed since sweep #1 (< the 10s window), so the sweep is
        // skipped and the now-idle caller is not reclaimed.
        rl.record(test_principal(5), 103 * ONE_SEC);
        assert_eq!(rl.tracked_callers(), 5);

        // t=111s is a full window past sweep #1, so the sweep runs again and
        // drops every caller now idle (1, 2, 3, 4), leaving only the in-window
        // callers.
        rl.record(test_principal(6), 111 * ONE_SEC);
        assert_eq!(rl.tracked_callers(), 2);
    }

    #[test]
    fn without_shared_tiers_limits_each_caller_per_minute_and_per_hour() {
        let rl = TieredRateLimiter::without_shared_tiers(20, 200);
        let caller = test_principal(1);

        for call in 0..20 {
            assert!(rl.check_at(caller, ONE_SEC).is_ok(), "call {call}");
        }
        let err = rl.check_at(caller, ONE_SEC).unwrap_err();
        assert_eq!((err.max_calls, err.window_ns), (20, 60 * ONE_SEC));

        // 20 a minute reaches the hourly 200 in the tenth minute (20 are in already).
        for minute in 1..10 {
            for call in 0..20 {
                let at = minute * TieredRateLimiter::MINUTE_NS + ONE_SEC;
                assert!(
                    rl.check_at(caller, at).is_ok(),
                    "minute {minute} call {call}"
                );
            }
        }
        let err = rl
            .check_at(caller, 10 * TieredRateLimiter::MINUTE_NS + ONE_SEC)
            .unwrap_err();
        assert_eq!((err.max_calls, err.window_ns), (200, 60 * 60 * ONE_SEC));
    }

    #[test]
    fn without_shared_tiers_lets_any_number_of_callers_in() {
        let rl = TieredRateLimiter::without_shared_tiers(20, 200);

        // 255 callers using their whole minute: 5,100 calls in one second, far
        // past any shared tier this limiter could have had.
        for id in 1..=255u8 {
            for call in 0..20 {
                assert!(
                    rl.check_at(test_principal(id), ONE_SEC).is_ok(),
                    "caller {id} call {call}"
                );
            }
        }
        assert_eq!(rl.global_tiers().count(), 0);
    }

    #[test]
    fn claims_cancels_and_stored_codes_share_no_budget_between_callers() {
        assert_eq!(
            CLAIM_TIP_RATE_LIMITER.with(|rl| rl.global_tiers().count()),
            0
        );
        assert_eq!(
            CANCEL_TIP_RATE_LIMITER.with(|rl| rl.global_tiers().count()),
            0
        );
        assert_eq!(
            SET_TIP_SECRET_RATE_LIMITER.with(|rl| rl.global_tiers().count()),
            0
        );
    }

    #[test]
    fn the_notes_verification_key_is_limited_per_caller_only() {
        GET_PERSONAL_NOTES_VETKEY_PUBLIC_KEY_RATE_LIMITER.with(|rl| {
            let caller = test_principal(1);

            for call in 0..30 {
                assert!(rl.check_at(caller, ONE_SEC).is_ok(), "call {call}");
            }
            let err = rl.check_at(caller, ONE_SEC).unwrap_err();
            assert_eq!((err.max_calls, err.window_ns), (30, 60 * ONE_SEC));

            // Other callers in the same second are untouched by the first one.
            for id in 2..=255u8 {
                assert!(
                    rl.check_at(test_principal(id), ONE_SEC).is_ok(),
                    "caller {id}"
                );
            }
        });
    }

    #[expect(clippy::unnecessary_wraps)]
    fn passes(_: Principal, _: u64) -> Result<(), String> {
        Ok(())
    }

    fn fails(_: Principal, _: u64) -> Result<(), String> {
        Err("no session".to_string())
    }

    #[test]
    fn callers_the_check_refuses_never_reach_the_shared_tiers() {
        let rl = TieredRateLimiter::new();

        // Far more callers than the shared minute tier holds (20), each refused.
        for id in 1..=200u8 {
            assert!(
                matches!(
                    rl.check_verified_at(test_principal(id), ONE_SEC, fails),
                    Err(VerifiedCallRefusal::Unverified(msg)) if msg == "no session"
                ),
                "caller {id}"
            );
        }

        // The shared tiers are untouched: 20 checked callers still fit in the minute.
        for id in 201..=220u8 {
            assert!(
                rl.check_verified_at(test_principal(id), ONE_SEC, passes)
                    .is_ok(),
                "checked caller {id}"
            );
        }
        let Err(VerifiedCallRefusal::RateLimited(err)) =
            rl.check_verified_at(test_principal(221), ONE_SEC, passes)
        else {
            panic!("the 21st checked caller finds the shared minute tier full");
        };
        assert_eq!((err.max_calls, err.caller), (20, test_principal(221)));
    }

    #[test]
    fn a_caller_the_check_refuses_spends_its_own_budget() {
        let rl = TieredRateLimiter::new();
        let caller = test_principal(1);
        let checks = Cell::new(0);
        let counted_fail = |caller, now_ns| {
            checks.set(checks.get() + 1);
            fails(caller, now_ns)
        };

        // The own minute tier holds 2: two refusals spend it.
        for _ in 0..2 {
            assert!(matches!(
                rl.check_verified_at(caller, ONE_SEC, counted_fail),
                Err(VerifiedCallRefusal::Unverified(_))
            ));
        }

        // The third is turned away by the caller's own tier, before any check runs.
        let Err(VerifiedCallRefusal::RateLimited(err)) =
            rl.check_verified_at(caller, ONE_SEC, counted_fail)
        else {
            panic!("the caller's own minute tier is full");
        };
        assert_eq!((err.max_calls, err.window_ns), (2, 60 * ONE_SEC));
        assert_eq!(checks.get(), 2);
    }

    #[test]
    fn a_full_shared_tier_records_nothing_for_a_checked_caller() {
        let rl = TieredRateLimiter::new();

        for id in 1..=20u8 {
            assert!(
                rl.check_verified_at(test_principal(id), ONE_SEC, passes)
                    .is_ok(),
                "caller {id}"
            );
        }

        // Turned away by the full shared tier before the check runs, which leaves
        // the caller's own budget as it was: a minute later both of its calls pass.
        let caller = test_principal(21);
        let checks = Cell::new(0);
        let counted_pass = |caller, now_ns| {
            checks.set(checks.get() + 1);
            passes(caller, now_ns)
        };
        assert!(matches!(
            rl.check_verified_at(caller, ONE_SEC, counted_pass),
            Err(VerifiedCallRefusal::RateLimited(_))
        ));
        assert_eq!(checks.get(), 0, "a full shared tier costs no check");
        let later = 61 * ONE_SEC;
        assert!(rl.check_verified_at(caller, later, passes).is_ok());
        assert!(rl.check_verified_at(caller, later, passes).is_ok());
    }

    /// A full pool of the shared tiers leaves the other pool's budget whole.
    #[test]
    fn one_shared_pool_cannot_use_up_another() {
        let rl = TieredRateLimiter::with_tiers(10, 100, 2, 100);
        let in_pool = |id, pool| rl.check_verified_in(test_principal(id), ONE_SEC, pool, passes);

        assert!(in_pool(1, SharedPool::Common).is_ok());
        assert!(in_pool(2, SharedPool::Common).is_ok());
        let Err(VerifiedCallRefusal::RateLimited(err)) = in_pool(3, SharedPool::Common) else {
            panic!("the common pool's minute tier is full");
        };
        assert_eq!((err.max_calls, err.caller), (2, test_principal(3)));

        assert!(in_pool(3, SharedPool::ListedLedgers).is_ok());
        assert!(in_pool(4, SharedPool::ListedLedgers).is_ok());
        assert!(
            matches!(
                in_pool(5, SharedPool::ListedLedgers),
                Err(VerifiedCallRefusal::RateLimited(_))
            ),
            "and the listed one has the same cap of its own"
        );
    }

    /// A caller's own tiers count their calls in every pool together.
    #[test]
    fn a_callers_own_tiers_are_one_budget_across_pools() {
        let rl = TieredRateLimiter::with_tiers(2, 100, 50, 100);
        let caller = test_principal(1);

        assert!(rl
            .check_verified_in(caller, ONE_SEC, SharedPool::Common, passes)
            .is_ok());
        assert!(rl
            .check_verified_in(caller, ONE_SEC, SharedPool::ListedLedgers, passes)
            .is_ok());
        let Err(VerifiedCallRefusal::RateLimited(err)) =
            rl.check_verified_in(caller, ONE_SEC, SharedPool::ListedLedgers, passes)
        else {
            panic!("the caller's own minute tier is full");
        };
        assert_eq!(err.max_calls, 2);
    }
}
