use candid::Principal;
use ic_cdk::{
    api::{msg_caller, time},
    query, update,
};
use shared::types::{
    frontend_api_keys::{
        FrontendApiKeys, GetFrontendApiKeysError, GetFrontendApiKeysRequest,
        SetFrontendApiKeyRotatorsRequest, SetFrontendApiKeysError, SetFrontendApiKeysRequest,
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

/// Returns the API keys the frontend sends to third-party providers, where the backend has one.
///
/// They are not secrets: every browser that runs OISY sends them. Still, only callers signed in
/// with Internet Identity get them, so that reading them takes an II sign-in rather than a key pair
/// a script makes. Requires the caller's II delegation chain; controllers bypass this check.
///
/// An update, so that the per-caller rate limit holds.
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
        delegation::require_caller_ii_delegation(ii_delegation_chain.as_ref(), msg_caller(), time())
    {
        return GetFrontendApiKeysResult::Err(GetFrontendApiKeysError::InvalidDelegationChain {
            msg,
        });
    }

    GetFrontendApiKeysResult::Ok(with_frontend_api_keys(|stored| stored.keys.clone()))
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
        if let Some(key) = request.coingecko_api_key {
            stored.keys.coingecko_api_key = Some(key);
        }
    });

    SetFrontendApiKeysResult::Ok
}

/// Removes every frontend API key the backend holds, so the frontend falls back to the keys built
/// into it, as before the backend held any.
///
/// For the same callers as [`set_frontend_api_keys`], and counted against the same rate limit.
///
/// # Errors
/// Errors are enumerated by: `SetFrontendApiKeysError`.
#[update(guard = "caller_is_frontend_api_key_rotator")]
pub fn clear_frontend_api_keys() -> SetFrontendApiKeysResult {
    if let Err(err) =
        SET_FRONTEND_API_KEYS_RATE_LIMITER.with(rate_limiter::RateLimiter::check_caller)
    {
        return SetFrontendApiKeysResult::Err(SetFrontendApiKeysError::RateLimited(err));
    }

    mutate_frontend_api_keys(|stored| stored.keys = FrontendApiKeys::default());

    SetFrontendApiKeysResult::Ok
}

/// Replaces the list of principals who may call [`set_frontend_api_keys`].
///
/// Restricted to canister controllers.
#[update(guard = "caller_is_controller")]
pub fn set_frontend_api_key_rotators(request: SetFrontendApiKeyRotatorsRequest) {
    mutate_frontend_api_keys(|stored| stored.rotators = request.rotators);
}

/// Returns the list of principals who may call [`set_frontend_api_keys`].
///
/// For the same callers as [`set_frontend_api_keys`], because the backend is the only record of
/// the list.
#[query(guard = "caller_is_frontend_api_key_rotator")]
pub fn get_frontend_api_key_rotators() -> Vec<Principal> {
    with_frontend_api_keys(|stored| stored.rotators.clone())
}
