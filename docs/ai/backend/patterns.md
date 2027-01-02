# Backend Patterns

Idiomatic Rust + IC canister patterns for this repo. If a pattern here
disagrees with code in `src/backend/` or `src/shared/`, the code wins
(truth hierarchy in [governance.md](../governance.md)). Update this page
in the same PR — that's the
[meta-update rule](../governance.md#meta-update-rule).

## Errors — typed, not panicked

- **No `unwrap()` / `expect()` outside tests.** clippy `pedantic` will
  warn; reviewers will block.
- **No `panic!()` outside `init` / `post_upgrade` traps.** Inside
  `init` / `post_upgrade`, prefer `ic_cdk::trap("…")` with a clear
  message (see [`lib.rs`](../../../src/backend/src/lib.rs)).
- **Return typed result enums** from Candid endpoints. The canonical
  enums live in
  [`shared::types::result_types`](../../../src/shared/src/types/result_types.rs)
  and follow the shape:

  ```rust
  pub enum CreateUserProfileResult {
      Ok(UserProfile),
      Err(CreateUserProfileError),
  }
  ```

  Add a new `*Result` enum there when introducing a new endpoint;
  reusing an existing one is preferred when the error space matches.

- **Convert `Result<T, E>` → endpoint enum** at the API boundary. Inside
  `model.rs` / `service.rs`, return `Result<T, E>`; in `api/<area>.rs`
  map it into the `*Result` Candid enum.

- **Internal logging.** Use `ic_cdk::println!` (not `std::println!` —
  clippy disallows). For errors that you want to surface in canister
  logs but not propagate to the caller, log + map to a typed error.

## State — single borrow, single owner

- All persisted state lives in the single `thread_local!` `STATE` cell
  in [`state/mod.rs`](../../../src/backend/src/state/mod.rs).
- **Read** with `state::read_state(|s| …)`.
- **Write** with `state::mutate_state(|s| …)`.
- **Config** has dedicated helpers `state::read_config(|c| …)` /
  `state::set_config(arg)` because it lives in a `StableCell`.
- **Never hold a state borrow across `.await`.** Borrow, copy out the
  data you need, drop the borrow, then await.

  ```rust
  // Bad:
  state::mutate_state(|s| async move {
      let value = call_other_canister().await; // borrow held across await
      s.map.insert(key, value);
  });

  // Good:
  let value = call_other_canister().await;
  state::mutate_state(|s| s.map.insert(key, value));
  ```

- **Don't introduce parallel globals.** New persisted state goes through
  `state::State` + a new `MemoryId`. See
  [`workflows/state-and-migrations.md`](./workflows/state-and-migrations.md).

## Stable structures — only

- All persisted collections use `ic-stable-structures`
  (`StableBTreeMap`, `StableCell`, …) keyed by a `MemoryId` from
  [`state::memory`](../../../src/backend/src/state/memory.rs).
- Type aliases for the maps/cells live in
  [`types::maps`](../../../src/backend/src/types/maps.rs).
- Custom types are made `Storable` via the generic
  [`Candid<T>`](../../../src/backend/src/types/storable.rs) wrapper.
- **Validate before writing.** `Candid<T>` validates on decode only: a type
  that uses `validate_on_deserialize!` runs `Validate` every time it is read
  back and traps when that fails, but writing it checks nothing. Endpoint
  arguments are validated when they are decoded; a value the canister builds
  itself (HTTP outcall data, merged lists, server-set fields) must pass
  `Validate` before it is written. See `update_price` in
  [`exchange/mod.rs`](../../../src/backend/src/exchange/mod.rs).
- **A stricter rule goes on the write path.** A tighter `Validate` on a type
  that is read back from stable memory would make the values saved before it
  unreadable. Check new values where they are saved instead:
  `UpdateContactRequest::validate` for contact addresses,
  `ErcTokenId::is_hex_address` in `set_custom_token` /
  `set_many_custom_tokens` for EVM token addresses.
- **Bound what one user stores in total, not only each item.** Limits per
  item multiply with the number of items. Check the whole list as it will be
  written, the stored and the incoming items together, before writing it:
  `validate_allowed_external_content_source_url_total` in
  [`token/service.rs`](../../../src/backend/src/token/service.rs) enforces
  `MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER` and is passed as the
  `check_list` argument of `add_to_user_token`; `validate_contacts_bytes` in
  [`shared::types::contact`](../../../src/shared/src/types/contact.rs)
  enforces `MAX_CONTACTS_BYTES_PER_USER` in `create_contact` and
  `update_contact`. Let a write that does not make the stored data larger
  through, so that data stored above a new bound can still shrink, and trim
  what is stored above it in timer batches after the upgrade
  (`contacts::size_cleanup`).
- **Keys must decode cheaply.** A `StableBTreeMap` decodes every key it
  compares, so a lookup decodes a few keys in every node on its path.
  Write a key's bytes by hand, as `StoredTokenId` and
  the composite keys in
  [`types/storable.rs`](../../../src/backend/src/types/storable.rs) do; a
  `Candid<T>` key pays a full Candid decode, plus `Validate`, per comparison.
- Adding, renaming, or repurposing a `MemoryId` is a state migration. See
  [`workflows/state-and-migrations.md`](./workflows/state-and-migrations.md)
  for the contract.

## Guards on endpoints

Public update / query handlers should declare the right guard:

| Caller class                                  | Guard                                | Defined in                        |
| --------------------------------------------- | ------------------------------------ | --------------------------------- |
| Anonymous OK                                  | `argument_fits`                      | `src/backend/src/utils/guards.rs` |
| Authenticated, profile may not yet exist      | `caller_is_not_anonymous`            | same                              |
| Authenticated, must have a registered profile | `caller_is_registered_user`          | same                              |
| Controller-only (admin)                       | `caller_is_controller`               | same                              |
| Allowed-callers list (admin / monitoring)     | `caller_is_allowed`                  | same                              |
| Frontend API key rotators, or a controller    | `caller_is_frontend_api_key_rotator` | same                              |
| Query that must not run as an update          | `called_as_query`                    | same                              |

Anyone can call a `#[query]` as an update: it then runs on every node, the
canister pays for it, and its heap writes are discarded. Give every query that
is never read certified the `called_as_query` guard and put it in
`QUERY_ONLY_METHODS` (see Ingress inspection), as `get_personal_notes` and
`http_request` are. A query the wallet reads certified is called as an update
on purpose, so it cannot have the guard: bound its work per call instead
(`get_contacts_page`).

Apply with `#[update(guard = "caller_is_X")]` /
`#[query(guard = "caller_is_X")]`. New guards live in
`utils/guards.rs`.

Every endpoint has a guard, and every guard starts with `argument_fits`
(directly or through `caller_is_not_anonymous`). It refuses an argument above
`MAX_INGRESS_ARG_BYTES` before the argument is decoded, for every caller:
message inspection refuses such an argument only in ingress messages, and calls
from other canisters skip it. The tests in
[`lib.rs`](../../../src/backend/src/lib.rs) read the endpoint attributes and
the guards and fail when an endpoint or a guard leaves the check out.

## Internet Identity check — the caller's key, not II's signature

An endpoint that needs an Internet Identity session takes the caller's
`IIDelegationChain` and calls `delegation::require_caller_ii_delegation`
(controllers pass without one). The check reads only the key at the root of
the chain: it must hash to the caller and be a canister-signature key of the
II canister. The IC checked every signature along the chain that signed the
call before the call reached the canister, so the canister does not check
II's signature again: doing so would show nothing more. The check shows that
the caller signed in with II, not on which origin (one II anchor gets a
principal per origin).

## Rate limits — a shared tier only behind the Internet Identity check

Rate-limit every update per caller, in
[`utils/rate_limiter.rs`](../../../src/backend/src/utils/rate_limiter.rs). A
tier shared by all callers is what bounds a flood spread over many
principals, and principals cost nothing to make, so:

- Give a shared tier only to paid work (a vetKD derivation, ledger or HTTP
  calls), and check it with `TieredRateLimiter::check_caller_verified`. It
  checks the caller's own tiers, then the shared ones, then runs the Internet
  Identity check (`delegation::require_caller_ii_delegation`), and records the
  call in the shared tiers only once that passes. A full shared tier turns a
  call away before the check runs. A caller the check refuses spends one call
  of its own budget and none of the shared one, so keys made by a script cannot
  use the shared tier up for every other caller. The frontend sends
  `extractIIDelegationChain(identity)` with these calls. Examples: `create_tip`,
  `get_personal_notes_encrypted_vetkey`, `get_tip_encrypted_vetkey`.
- When one group of calls must not use up another group's shared budget, give
  each group a `SharedPool` of its own with
  `TieredRateLimiter::check_caller_verified_in`. Each pool has the full shared
  tiers, and the caller's own tiers stay one budget across all pools. Example:
  `create_tip` counts creates on the ledgers in `LISTED_TIP_LEDGERS` in
  `SharedPool::ListedLedgers` and every other create in `SharedPool::Common`.
- Cheap work, or work only on the caller's own records, gets per-caller tiers
  only (`TieredRateLimiter::without_shared_tiers`): a shared tier there bounds
  no cost and only lets one person with many principals turn every other caller
  away. Examples: `claim_tip`, `cancel_tip`, `set_tip_secret`.
- When someone other than the caller decides whether paid work fails and can
  be tried again, key its limit by that party. A refused tip payout puts the
  tip back for its code to be claimed again from any principal, so `claim_tip`
  charges each payout that does not pay out to the tip's sender
  (`FAILED_TIP_PAYOUT_RATE_LIMITER`), not to the claimer.
- A value that is the same for every caller is cached after the first call and
  gets an ordinary per-caller `RateLimiter`: `get_personal_notes_vetkey_public_key`,
  `get_tip_vetkey_public_key`.
- An anonymous update whose call only looks up a code that cannot be guessed
  and removes at most what that code names gets no limiter. Every anonymous
  caller is the same principal, so a limit there is one budget for all of
  them, which any caller could use up for everyone holding a code. Example:
  `consume_personal_note_share`.
- Size a per-caller limit by the wallet's own peak, and have the wallet load
  what several loaders need once per action: after a token save,
  `reloadAllCustomTokens` loads the custom token list once for every
  standard, and `LIST_CUSTOM_TOKENS_RATE_LIMITER` allows 120 calls a minute.
  An endpoint whose interface has no rate-limit error traps when its limiter
  turns a call away, through `rate_limiter::check_rate_limit`; the refused
  call is not counted (`list_custom_tokens`, the contact writes).
  A call such an endpoint turns down after the limiter counted it is answered
  with `ic_cdk::api::msg_reject` from a `manual_reply = true` endpoint: unlike
  a trap, a reject keeps the count, and the Candid signature stays as it is
  (`set_custom_token` with `reply_or_reject`).

## Ingress inspection — refuse before the canister pays

The canister pays to accept an ingress message, more for a larger one, before
the guard runs. `inspect_message` in [`lib.rs`](../../../src/backend/src/lib.rs)
runs before that at no cost to the canister. It refuses, by the rules in
[`shared::ingress`](../../../src/shared/src/ingress.rs):

- the anonymous principal, except on `ANONYMOUS_METHODS`, the endpoints
  without a caller guard;
- every message to `QUERY_ONLY_METHODS`, queries that are only read as
  queries: inspection runs only for update calls. Each of them also has the
  `called_as_query` guard, for the calls from other canisters, and a unit
  test in `lib.rs` checks that it does;
- an argument above `MAX_INGRESS_ARG_BYTES` (160 KiB), on any method.

An endpoint whose only guard is `argument_fits` goes into `ANONYMOUS_METHODS`.
An endpoint whose valid requests can exceed the cap should take smaller
requests (pages, batches): the frontend's `splitByBackendArgBytes` splits a
batch until each call fits, so the largest valid item has to fit on its own,
as the transaction and custom-token tests check. If an endpoint can't take
smaller requests, raise the cap together with a test that encodes its largest
valid request, as the contact test does.

Keep the guards: inspection runs on one node only and never for calls from
other canisters, so the guards check the argument size again
([Guards on endpoints](#guards-on-endpoints)). Inspection doesn't check
registration either, because that node may not have a user's sign-up yet.

## Endpoint shape

```rust
use ic_cdk::{query, update};
use shared::types::{
    contact::CreateContactRequest,
    result_types::CreateContactResult,
};

use crate::{contacts::service, utils::guards::caller_is_registered_user};

#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn create_contact(req: CreateContactRequest) -> CreateContactResult {
    service::create_contact(req).into()
}
```

- `#[must_use]` on functions returning a meaningful value.
- Keep handlers thin: parse + dispatch to `service::*`. Business logic
  lives in `service.rs` / `model.rs`.
- Update `backend.did` via `npm run generate` after any change to the
  set / signature of `#[update]` / `#[query]` exports.

## Reads a certified call returns — below 2 MiB

A certified call runs a `#[query]` in replicated execution, where a reply
is capped at 2 MiB (a query gets 3 MiB). A read whose result grows with
user data must stay below that at the caps, not only for typical data:

- Return lists in pages filled up to an encoded-size budget, measured per
  item with `candid::encode_one`. The caller passes `after` (the `next` of
  the previous page, none for the first page), the reply sets `next` while
  items remain, and every page holds at least one item. Example:
  `get_contacts_page` with `CONTACTS_PAGE_MAX_BYTES` (1.5 MiB).
- Keep blobs out of list replies and return them in fixed batches sized
  from their own cap: `get_contact_images` takes at most
  `MAX_CONTACT_IMAGES_PER_CALL` (16) IDs of images up to 100 KiB, a bound
  enforced while the request decodes.
- Keep the endpoint that returns the whole list for query callers only:
  `get_contacts` is in `QUERY_ONLY_METHODS`.

## Ledger transfers — carry a `created_at_time`

Any call that **moves** tokens (`icrc1_transfer`, `icrc2_transfer_from`) sets
`created_at_time`, and the value is pinned on the record a retry reads back —
not taken fresh per attempt, or the retry is a different transaction and there
is nothing to match it against.

- Without it, a call that times out, traps on the way back, or fails to decode
  is indistinguishable from one that never executed, and the canister writes off
  a payout that landed as a failure.
- With it, the ledger deduplicates: an identical retry is not executed again and
  the reply is `TransferFromError::Duplicate { duplicate_of }`, naming the
  original block. Treat that as **success** carrying that block index.
- `TooOld` means the stamp has aged out of the ledger's transaction window (24
  hours on the ledgers this repo targets), so the ledger can no longer say what
  became of the previous attempt and will refuse every retry carrying it. Retire
  the stamp so the next attempt pins a fresh one — and renew it before the
  window closes rather than spending an attempt on the refusal
  (`TIP_PAYOUT_DEDUP_WINDOW_NS`).
- `CreatedInFuture` is a plain failure: nothing was written, and the same stamp
  is accepted once the ledger's clock passes it.
- After an attempt with no answer, let only a retry the ledger can deduplicate
  follow it: the same stamp **and** the same `to` account. A transfer to
  another account is a new transaction, so the first payout and the second
  would both execute. Tips hand a claim left without an answer to its own
  claimer only (`TipRecord::is_claimable_by`). Past
  `TIP_PAYOUT_DEDUP_WINDOW_NS` its retry carries a fresh stamp and is a new
  transaction, which the allowance below keeps from paying twice; a refusal for
  a used-up allowance then ends the tip, since nothing is left to pay out
  (`TipRecord::returned_to_unanswered_claim`).
- Deduplication narrows the ambiguous window; it does not replace the invariant
  that makes a second payout impossible. For tips that is the allowance covering
  exactly one payout. Keep both.

Worked example: `classify` in
[`tips/icrc2.rs`](../../../src/backend/src/tips/icrc2.rs) and
`TipRecord::start_claim` in
[`tips/model.rs`](../../../src/backend/src/tips/model.rs).

`icrc2_approve` sets an allowance to an absolute value, but a repeat can restore
allowance already consumed by the spender and charges another approval fee.
[`signer/service.rs`](../../../src/backend/src/signer/service.rs) uses `None`
for replenishing signing allowances; do not generalise this to retries of a
one-shot approval, which should preserve their transaction identity.

`allow_signing` decides from a read made before an `.await` (allowance low →
approve), so it lets one call per caller run that read and the approval at a
time: it takes an `AllowSigningSlot` before the first read, and the slot's
`Drop` frees it on every path. A second call of the same caller waits for the
first by reading the allowance again, up to `MAX_ALLOW_SIGNING_WAITING_READS`
times, and returns the allowance the first one set instead of approving again.

## Codes that pay out — send a signature, not the code

A code whose holder is paid (or let in) is checked without the code travelling
in a request: the wallet derives an Ed25519 key pair from it, the canister keeps
the public key, and each request carries the key's signature over what it does
and the caller's own principal. What a request carries then holds for its
sender only.

- Build the signed bytes with a domain prefix and length-prefixed fields, and
  pin one vector on both sides (`claim_message` in
  [`tips/model.rs`](../../../src/backend/src/tips/model.rs), `claimMessage` in
  `tip.crypto.ts`).
- Refuse a key a signature check cannot rely on: not canonical, or of small
  order (`validate_claim_public_key`).
- Where records made before the key still take the plain code, let the wallet
  learn which of the two a record takes from a certified answer
  (`PublicTip::claim_by_signature`).

Worked example: `TipRecord::accepts_claim`.

## Calls to a canister the caller names — short deadline, capped, small reply

While a call waits for its reply, the system holds the cycles set aside for that
reply. A canister the caller names (the token ledger of a tip, for example)
answers when it likes and with what it likes, so:

- Use `Call::bounded_wait` with a deadline of its own, well below the 300 s
  default. The deadline bounds how long one call holds its reservation.
  Shorten it as the calls open at once near their cap, gradually rather than
  in one step, so places come back sooner when they are scarce.
- Stop calling a canister that missed a deadline for a while, and turn its
  requests away before any call: a minute the first time, twice as long after
  each further miss, with misses by calls sent before the pause began counting
  as one. An answer an hour after the pause last changed halves it, so a
  canister that recovers, as after a subnet upgrade, is soon back to a short
  pause. Cap the pause well inside any window in which a request must still be
  retried, such as the ledger's window for recognising a payout it already
  holds, or the pause alone can close it.
- Cap how many such calls are open at once, and turn a request away before its
  call leaves the canister when the cap is reached. How many calls are open
  follows the request rate, so only a cap bounds what is held in total.
- Keep the calls to canisters you trust, such as well-known ledgers, apart: give
  them a cap of their own, so calls to other canisters can never take their
  places.
- Check the reply's size before decoding it, and stop calling a canister whose
  reply was over the limit. The caller pays for every byte of a reply when it
  arrives (up to 2 MiB, over 5B cycles on a 34-node subnet), so turning the
  reply down saves nothing; not calling that canister again does. Calls already
  open to it by then still pay, so also cap the calls open to any one canister
  you do not trust. A trusted one needs no such cap: its replies are small, and
  a cap would only hold back its most used token.
- Decode the reply with a decoding and a skipping quota (a `DecoderConfig` for
  `decode_one_with_config`), not with `Response::candid`, which sets neither.
  The size check bounds the bytes; the quotas bound the work of reading them.

Worked example: `LEDGER_CALL_TIMEOUT_SECONDS`, `LedgerCallSlot`,
`MAX_LEDGER_REPLY_BYTES` with `check_reply_size`, and `decode_reply` with its
two quotas in [`tips/icrc2.rs`](../../../src/backend/src/tips/icrc2.rs).
`LedgerCallSlot` gives the ledgers in `LISTED_TIP_LEDGERS` one share of
`MAX_OPEN_TIP_LEDGER_CALLS` and every other ledger another, so at most twice
that is open in total, and holds only unlisted ledgers to
`MAX_OPEN_CALLS_PER_TIP_LEDGER`. Both caps are in
[`shared::types::tip`](../../../src/shared/src/types/tip.rs). The deadline per
call is `ledger_call_timeout_seconds`, and `LedgerPauses` keeps the pauses.

## Threshold signatures — chain-fusion signer only

- Direct calls to `sign_with_ecdsa` / `sign_with_schnorr` are forbidden
  (clippy `disallowed-methods` in [`clippy.toml`](../../../clippy.toml)).
- All threshold-signature operations go through the **chain-fusion signer
  canister**. Wiring is in
  [`signer/service.rs`](../../../src/backend/src/signer/service.rs)
  (`allow_signing`, `get_allowed_cycles`, top-up flow, allowance maths).
- The signer is paid from the `SIGNER_PAYMENT_SUBACCOUNT` subaccount
  ([`shared/src/types/signer.rs`](../../../src/shared/src/types/signer.rs)) of
  the backend's cycles-ledger account: the top-up funds it, `allow_signing`
  approves the signer from it, and the frontend's `SIGNER_PAYMENT_TYPE`
  ([`signer.constants.ts`](../../../src/frontend/src/lib/canisters/signer.constants.ts))
  names the same subaccount, so the three change together. Don't fund the
  default account again: allowances granted from it before have no expiry, and
  the top-up moves what it holds above 5T to the subaccount
  (`move_default_account_balance`).
- A user's signer public keys (and so their BTC / ETH / SOL addresses) are
  derived offline from the signer's root keys, which
  [`signer/service.rs`](../../../src/backend/src/signer/service.rs) fetches
  once and caches (`cfs_ecdsa_root_key`, `cfs_ed25519_root_key`, derivation
  via `ic-secp256k1` / `ic-ed25519`). Don't call `ecdsa_public_key` /
  `schnorr_public_key` per user.
- See [SIGNER_DOMAINS.md](../../../SIGNER_DOMAINS.md) for the architecture
  and per-domain considerations.

## HTTP endpoints — `/metrics`, `/status`

- The `http_request` query routes URL paths:
  - `/metrics` → `shared::metrics::get_metrics()`.
  - `/status` → `status::handle()` (defined in
    [`status.rs`](../../../src/backend/src/status.rs)).
  - Anything else → 404.
- New paths are added in `api/admin.rs::http_request`. Each new endpoint
  should have its own module so logic doesn't pile up in `admin.rs`.

## Timers, housekeeping, exchange rates

- Periodic work is scheduled in `init` / `post_upgrade` via:
  - `utils::housekeeping::start_periodic_housekeeping_timers()`.
  - `exchange::start_exchange_rate_timer()`.
  - `bitcoin::api::init_fee_percentiles_cache()`.
- Don't add a new ad-hoc timer at module load time. Wire it through one
  of the existing entry points and ensure both `init` and `post_upgrade`
  trigger it.
- **Timer work over a collection that grows with users runs in batches.**
  Each batch is a timer message of its own that stops once
  `ic_cdk::api::instruction_counter()` passes a budget well below the 40B
  limit, always after at least one item, and schedules the next batch from
  the last key it reached. Take the budget check as a closure so unit tests
  can drive it. Examples: `contacts::migration::schedule_batch`, the tip
  sweep (`utils::housekeeping::schedule_tip_sweep_batch` over
  `tips::service::prune_expired_tips`) and the share prune
  (`utils::housekeeping::schedule_share_prune_batch` over
  `personal_notes::share::service::prune_expired_shares`).
- **Exchange rates:** Controllers store API keys via `set_api_keys`. Periodic
  refreshes are opt-in: they run only when `coingecko_api_key` is set and
  `exchange_rate_enabled` is `opt true` (`null` / unset is treated as disabled). See
  [`shared::types::api_keys::ApiKeys`](../../../src/shared/src/types/api_keys.rs).
  - `get_exchange_rates` is the per-caller fetch endpoint: it returns the
    USD price for each of the caller's priceable tokens (native + custom,
    minus testnets / NFTs / ERC-4626), records the custom ones as active so
    the timer keeps them warm, and starts a background refresh for any token
    whose cache is older than `PRICE_STALENESS_THRESHOLD_SEC` (2 min) or
    missing. Entries that are stale or missing at the time of the call are
    returned as `None`, so returned prices never exceed the freshness window.
    It's an `update` (writes `token_activity`, may issue HTTP outcalls).
  - **Token activity** is recorded only through
    `exchange::record_token_activity`: only while the refresh is on, only for
    priceable custom tokens (the natives are refreshed while callers ask for
    rates), at most 3 times a minute per caller
    (`TOKEN_ACTIVITY_RATE_LIMITER`, which also gates the refresh that
    `get_exchange_rates` starts), and for at most 2,000 tokens at a time
    (`MAX_TOKEN_ACTIVITY_ENTRIES`). Housekeeping evicts inactive entries in
    budgeted timer batches. A caller's stale tokens the map did not take are
    fetched by the refresh `get_exchange_rates` starts or, while another
    refresh holds the lock, queued for the next one (at most 500,
    `QUEUED_FOR_REFRESH`).
  - A refresh fetches the native tokens and the custom tokens as two groups
    and caches each as soon as its own lookups return.
  - **Contract addresses** are looked up once each. An EVM address names the
    same contract in any case, so the refresh asks for it in lower case and
    gives its price to every token saved under it; a Solana mint is matched
    exactly, since case is part of a base58 address. The addresses go into
    the lookup URLs as they are, so the refresh leaves out an EVM address
    that is not `0x` followed by 40 hex digits (`ErcTokenId::is_hex_address`).
  - `get_exchange_rate(TokenId)` is a legacy cache-only query for callers
    that already know the token ID and do not need activation or freshness.

## Workspace dependencies — root or nothing

- Every dependency must be declared at
  [root `Cargo.toml`](../../../Cargo.toml) under `[workspace.dependencies]`.
- Crate-level `Cargo.toml` files reference them as `pkg = { workspace = true }`
  (or `pkg = { workspace = true, optional = true }` for features).
- [`scripts/lint.cargo-workspace-dependencies.sh`](../../../scripts/lint.cargo-workspace-dependencies.sh)
  enforces this in CI (`backend-checks / workspace-dependencies`).
- **Adding a new dependency requires explicit user approval.** Pin a
  version in the workspace; don't take the latest blindly.

## Workspace lints

The root `Cargo.toml` enables strict lints (`pedantic`, `warnings = "deny"`,
`allow_attributes = "warn"`, …). Don't try to disable them locally:

- `#[allow(...)]` on individual items is a code smell; clippy warns. If
  you really need it, justify in the PR description.
- New code must compile clean against `cargo clippy --target wasm32-unknown-unknown
--all-features` and against the native target with tests + benches
  (this is what `./scripts/lint.rust.sh` runs).

## Disallowed macros / methods (from [`clippy.toml`](../../../clippy.toml))

- **Macros:** `std::print`, `std::println`, `std::eprint`, `std::eprintln`
  → use `ic_cdk::print` / `ic_cdk::println`. `std::assert_eq` in tests →
  `pretty_assertions::assert_eq`.
- **Methods:** `dfn_core::api::print`,
  `ic_cdk_management_canister::sign_with_ecdsa`,
  `ic_cdk_management_canister::sign_with_schnorr`.

## Anti-patterns (reject these)

- `unwrap()` / `expect()` / `panic!()` in non-test code.
- Holding a state borrow across `.await`.
- Logging via `std::println!` / `std::eprintln!`.
- Adding a dependency only inside a single crate's `Cargo.toml` without
  routing it through the workspace.
- Editing `src/declarations/**` by hand.
- Editing the public Candid interface without bumping the PR title /
  body to mark it breaking (when applicable). See
  [`workflows/breaking-interface.md`](./workflows/breaking-interface.md).
- Calling threshold-signature management endpoints directly.
- Sprawling `lib.rs` — keep it the wire-up file. Domain logic goes in
  modules.
