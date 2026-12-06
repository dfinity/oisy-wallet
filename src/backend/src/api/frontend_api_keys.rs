use candid::Principal;
use ic_cdk::{
    api::{is_controller, msg_caller, time},
    update,
};
use shared::types::{
    delegation::IIDelegationChain,
    frontend_api_keys::{
        GetFrontendApiKeysError, GetFrontendApiKeysRequest, SetFrontendApiKeyRotatorsRequest,
        SetFrontendApiKeysError, SetFrontendApiKeysRequest,
    },
    result_types::{GetFrontendApiKeysResult, SetFrontendApiKeysResult},
};

use crate::{
    delegation,
    state::{mutate_frontend_api_keys, with_frontend_api_keys},
    utils::{
        guards::{
            caller_is_controller, caller_is_frontend_api_key_rotator, caller_is_not_anonymous,
        },
        rate_limiter::{
            self, GET_FRONTEND_API_KEYS_RATE_LIMITER, SET_FRONTEND_API_KEYS_RATE_LIMITER,
        },
    },
};

/// The longest a caller's delegation may still run when it reads the keys: the hour OISY asks II
/// for (`AUTH_MAX_TIME_TO_LIVE` in the frontend), plus 5 minutes for the clock difference between
/// II's subnet and this one. II signs delegations of up to 30 days; refusing those means a script
/// cannot sign in once and then follow every rotation for a month.
const MAX_DELEGATION_LIFETIME_NS: u64 = 65 * 60 * 1_000_000_000;

/// Returns the API keys the frontend sends to third-party providers, where the backend has one.
///
/// They are not secrets: every browser that runs OISY sends them. Still, only callers signed in
/// with Internet Identity get them, so that reading them takes an II sign-in rather than a key pair
/// a script makes. Requires a valid II delegation chain that runs no longer than an OISY sign-in;
/// controllers bypass this check.
///
/// An update, so that a delegation chain checked once is remembered for its caller (checking a new
/// one costs about 1.15B cycles) and the per-caller rate limit holds.
///
/// # Errors
/// Errors are enumerated by: `GetFrontendApiKeysError`.
#[update(guard = "caller_is_not_anonymous")]
pub fn get_frontend_api_keys(request: GetFrontendApiKeysRequest) -> GetFrontendApiKeysResult {
    if let Err(err) =
        GET_FRONTEND_API_KEYS_RATE_LIMITER.with(rate_limiter::RateLimiter::check_caller)
    {
        return GetFrontendApiKeysResult::Err(GetFrontendApiKeysError::RateLimited(err));
    }

    let GetFrontendApiKeysRequest {
        ii_delegation_chain,
    } = request;
    if let Err(msg) =
        require_short_ii_delegation(ii_delegation_chain.as_ref(), msg_caller(), time())
    {
        return GetFrontendApiKeysResult::Err(GetFrontendApiKeysError::InvalidDelegationChain {
            msg,
        });
    }

    GetFrontendApiKeysResult::Ok(with_frontend_api_keys(|stored| stored.keys.clone()))
}

/// Checks the caller's II delegation chain, first refusing one that runs longer than
/// [`MAX_DELEGATION_LIFETIME_NS`]: that check is cheap, the chain check is not. Like the chain
/// check, it is skipped for controllers and while the II guard is off.
fn require_short_ii_delegation(
    chain: Option<&IIDelegationChain>,
    caller: Principal,
    now_ns: u64,
) -> Result<(), String> {
    let (ii_canister_ids, root_key, guard_enabled) = delegation::read_ii_verification_config();
    let caller_is_controller = is_controller(&caller);

    let expiration = chain
        .and_then(|chain| chain.delegations.first())
        .map(|signed| signed.delegation.expiration);
    if guard_enabled
        && !caller_is_controller
        && expiration.is_some_and(|expiration| {
            expiration > now_ns.saturating_add(MAX_DELEGATION_LIFETIME_NS)
        })
    {
        return Err(format!(
            "delegation expires more than {} minutes from now",
            MAX_DELEGATION_LIFETIME_NS / 60_000_000_000
        ));
    }

    delegation::require_ii_delegation(
        chain,
        caller_is_controller,
        caller,
        &ii_canister_ids,
        &root_key,
        now_ns,
        guard_enabled,
    )
}

/// Replaces the frontend API keys the request gives; a key it leaves out keeps its stored value.
///
/// For the principals on the rotators list and the controllers, so that rotating a key takes
/// neither a controller call nor a release.
///
/// # Errors
/// Errors are enumerated by: `SetFrontendApiKeysError`.
#[update(guard = "caller_is_frontend_api_key_rotator")]
pub fn set_frontend_api_keys(request: SetFrontendApiKeysRequest) -> SetFrontendApiKeysResult {
    if let Err(err) =
        SET_FRONTEND_API_KEYS_RATE_LIMITER.with(rate_limiter::RateLimiter::check_caller)
    {
        return SetFrontendApiKeysResult::Err(SetFrontendApiKeysError::RateLimited(err));
    }

    mutate_frontend_api_keys(|stored| {
        if let Some(key) = request.etherscan_api_key {
            stored.keys.etherscan_api_key = Some(key);
        }
    });

    SetFrontendApiKeysResult::Ok
}

/// Replaces the list of principals who may call [`set_frontend_api_keys`].
///
/// Restricted to canister controllers.
#[update(guard = "caller_is_controller")]
pub fn set_frontend_api_key_rotators(request: SetFrontendApiKeyRotatorsRequest) {
    mutate_frontend_api_keys(|stored| stored.rotators = request.rotators);
}
