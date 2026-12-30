use std::collections::BTreeSet;

use ic_cdk::{
    api::{msg_caller, subnet_self_node_count, time},
    query, update,
};
use shared::types::{
    exchange::ExchangeRate,
    result_types::{SetExchangeRateOutcallNodesResult, SetExchangeRatePriceToleranceResult},
    token_id::TokenId,
};

use crate::{
    exchange::{
        check_outcall_nodes, check_price_tolerance, is_exchange_rate_refresh_enabled,
        note_rate_request, priceable_tokens_for_caller, queue_for_next_refresh,
        record_token_activity, snapshot_and_stale,
    },
    state::{mutate_api_keys, read_state},
    types::{StoredPrincipal, StoredTokenId},
    utils::guards::{argument_fits, caller_is_controller, caller_is_not_anonymous},
};

/// Returns the latest USD prices for the caller's priceable tokens.
///
/// "Priceable" means the union of:
/// - the always-on native tokens (BTC, ICP, SOL, ETH on the supported EVM mainnets), and
/// - the caller's custom tokens, filtered to variants the configured providers can actually price
///   (testnets, NFTs and ERC-4626 vaults are excluded).
///
/// While the backend price refresh is on, the endpoint also records the
/// caller's custom tokens as active so the recurring refresh keeps them warm
/// (see [`record_token_activity`]), and queues for that refresh the stale ones
/// `token_activity` did not take. Prices missing or older than the freshness
/// window (see [`snapshot_and_stale`]) are returned as `None`; a later call
/// picks them up once the recurring refresh has fetched them.
///
/// The endpoint never sends a price lookup itself: every lookup comes from the
/// recurring refresh, once a minute and within its budget, so no number of
/// callers can make the backend send more of them.
///
/// This is still an `update` (rather than a `query`) because it mutates
/// state (`token_activity`, the refresh queue).
#[update(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_exchange_rates() -> Vec<(TokenId, Option<ExchangeRate>)> {
    let caller = msg_caller();

    // Signal that a caller wants rates, so the recurring timer keeps the
    // always-on native tokens warm (see `should_refresh_natives`).
    note_rate_request();

    let tokens = priceable_tokens_for_caller(StoredPrincipal(caller));

    if tokens.is_empty() {
        return Vec::new();
    }

    let token_ids: Vec<TokenId> = tokens.iter().map(|stored| stored.0.clone()).collect();
    let not_recorded = record_token_activity(caller, &token_ids, time());

    let (snapshot, stale) = snapshot_and_stale(tokens);

    // The recurring refresh covers the recorded tokens; the stale ones the full map did not take
    // wait in the queue for it.
    if let Some(not_recorded) = not_recorded {
        let not_recorded: BTreeSet<StoredTokenId> = not_recorded.into_iter().collect();
        queue_for_next_refresh(
            stale
                .into_iter()
                .filter(|token_id| not_recorded.contains(token_id)),
        );
    }

    snapshot
}

#[query(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_exchange_rate(token_id: TokenId) -> Option<ExchangeRate> {
    read_state(|s| s.exchange_rates.get(&StoredTokenId(token_id)).map(|c| c.0))
}

/// Returns whether the backend is currently fetching and caching exchange rates.
///
/// Delegates to [`is_exchange_rate_refresh_enabled`] so this query stays coupled to the
/// actual refresh predicate used by the recurring refresh.
///
/// Exposed as an unauthenticated query so the frontend worker can decide whether to read
/// cached rates from the backend or fetch directly from public providers.
#[query(guard = "argument_fits")]
#[must_use]
pub fn exchange_rate_enabled() -> bool {
    is_exchange_rate_refresh_enabled()
}

/// Enables or disables periodic exchange-rate refresh without touching the stored API keys.
///
/// Sets `exchange_rate_enabled` to `Some(enabled)`, leaving the configured `CoinGecko` (and other)
/// keys intact. Disabling stops the refresh outcalls even while a key is configured; enabling lets
/// them resume (still gated on a `CoinGecko` key being set, see
/// [`is_exchange_rate_refresh_enabled`]).
///
/// Restricted to canister controllers only.
#[update(guard = "caller_is_controller")]
pub fn set_exchange_rate_enabled(enabled: bool) {
    mutate_api_keys(|keys| keys.exchange_rate_enabled = Some(enabled));
}

/// Sets whether exchange-rate HTTP outcalls are sent replicated, without touching the stored API
/// keys.
///
/// Sets `exchange_rate_replicated` to `Some(replicated)`. `true` sends the outcalls through
/// consensus (every replica issues the request); `false` leaves it to
/// [`set_exchange_rate_outcall_nodes`] how many replicas ask, one when that is unset.
///
/// Restricted to canister controllers only.
#[update(guard = "caller_is_controller")]
pub fn set_exchange_rate_replicated(replicated: bool) {
    mutate_api_keys(|keys| keys.exchange_rate_replicated = Some(replicated));
}

/// Sets how many nodes exchange-rate HTTP outcalls ask while replication is off, or clears the
/// setting with `None`, which means one node. See
/// [`shared::types::api_keys::ApiKeys::exchange_rate_outcall_nodes`].
///
/// Rejects 0, and any number above twice the subnet's node count minus one: the backend asks at
/// most every node of the subnet, so a larger number could never reach a majority.
///
/// Restricted to canister controllers only.
#[update(guard = "caller_is_controller")]
pub fn set_exchange_rate_outcall_nodes(nodes: Option<u32>) -> SetExchangeRateOutcallNodesResult {
    check_outcall_nodes(nodes, subnet_self_node_count())
        .map(|()| mutate_api_keys(|keys| keys.exchange_rate_outcall_nodes = nodes))
        .into()
}

/// Sets how far apart, in basis points, several nodes' prices for a token may be and still agree,
/// or clears the setting with `None`, which means 50 (0.5%). See
/// [`shared::types::api_keys::ApiKeys::exchange_rate_price_tolerance_bps`].
///
/// Rejects values above 1,000 basis points (10%).
///
/// Restricted to canister controllers only.
#[update(guard = "caller_is_controller")]
pub fn set_exchange_rate_price_tolerance_bps(
    tolerance_bps: Option<u32>,
) -> SetExchangeRatePriceToleranceResult {
    check_price_tolerance(tolerance_bps)
        .map(|()| mutate_api_keys(|keys| keys.exchange_rate_price_tolerance_bps = tolerance_bps))
        .into()
}
