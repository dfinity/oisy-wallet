use candid::Principal;
use ic_cdk::{
    api::{is_controller, msg_caller, time},
    update,
};
use ic_certification::{Certificate, LookupResult};
use serde::Deserialize;
use serde_bytes::ByteBuf;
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

/// How long after II signed a caller's delegation it may still read the keys: the hour OISY asks
/// II for (`AUTH_MAX_TIME_TO_LIVE` in the frontend), plus 5 minutes for the clock difference
/// between II's subnet and this one.
///
/// Counted from the signature, not up to the expiration: II signs delegations of up to 30 days, and
/// one sign-in can ask for several with staggered lifetimes, so a cap on the time left would let a
/// script stretch one sign-in over a month.
const MAX_DELEGATION_AGE_NS: u64 = 65 * 60 * 1_000_000_000;

/// The part of an IC canister signature read here; see
/// <https://internetcomputer.org/docs/references/ic-interface-spec#canister-signatures>.
#[derive(Deserialize)]
struct CanisterSignature {
    certificate: ByteBuf,
}

/// Returns the API keys the frontend sends to third-party providers, where the backend has one.
///
/// They are not secrets: every browser that runs OISY sends them. Still, only callers signed in
/// with Internet Identity get them, so that reading them takes an II sign-in rather than a key pair
/// a script makes. Requires a valid II delegation chain, signed by II no longer ago than an OISY
/// sign-in lasts; controllers bypass this check.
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

/// Checks the caller's II delegation chain, first refusing one that II signed more than
/// [`MAX_DELEGATION_AGE_NS`] ago: that check is cheap, the chain check is not. It runs on every
/// call, before the cache of checked chains. Like the chain check, it is skipped for controllers
/// and while the II guard is off.
fn require_short_ii_delegation(
    chain: Option<&IIDelegationChain>,
    caller: Principal,
    now_ns: u64,
) -> Result<(), String> {
    let (ii_canister_ids, root_key, guard_enabled) = delegation::read_ii_verification_config();
    let caller_is_controller = is_controller(&caller);

    if let Some(chain) = chain.filter(|_| guard_enabled && !caller_is_controller) {
        if now_ns.saturating_sub(delegation_signed_at_ns(chain)?) > MAX_DELEGATION_AGE_NS {
            return Err(format!(
                "delegation was signed more than {} minutes ago",
                MAX_DELEGATION_AGE_NS / 60_000_000_000
            ));
        }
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

/// When II signed the chain's delegation: the time in the IC certificate that its canister
/// signature carries. Read before the chain is checked: a forged time fails that check, and the
/// cache of checked chains is keyed on the whole chain, signature included, so a cached chain
/// carries the time that was checked.
fn delegation_signed_at_ns(chain: &IIDelegationChain) -> Result<u64, String> {
    let [signed] = chain.delegations.as_slice() else {
        return Err(format!(
            "expected exactly one delegation, got {}",
            chain.delegations.len()
        ));
    };
    let signature: CanisterSignature = serde_cbor::from_slice(&signed.signature)
        .map_err(|e| format!("delegation signature is not a canister signature: {e}"))?;
    let certificate: Certificate = serde_cbor::from_slice(&signature.certificate)
        .map_err(|e| format!("delegation signature carries no valid certificate: {e}"))?;
    let LookupResult::Found(time) = certificate.tree.lookup_path(["time"]) else {
        return Err("delegation signature's certificate carries no time".to_string());
    };
    decode_leb128_u64(time)
}

/// Decodes an unsigned LEB128 number, the encoding of the IC's certified time.
fn decode_leb128_u64(bytes: &[u8]) -> Result<u64, String> {
    let mut value: u64 = 0;
    for (index, byte) in bytes.iter().enumerate() {
        let shift = 7 * index;
        let low_bits = u64::from(byte & 0x7f);
        if shift >= 64 || (shift == 63 && low_bits > 1) {
            return Err("certified time does not fit in 64 bits".to_string());
        }
        value |= low_bits << shift;
        if byte & 0x80 == 0 {
            return if index + 1 == bytes.len() {
                Ok(value)
            } else {
                Err("certified time has bytes after its end".to_string())
            };
        }
    }
    Err("certified time is cut off".to_string())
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

#[cfg(test)]
mod tests {
    use pretty_assertions::assert_eq;
    use shared::types::delegation::{Delegation, SignedDelegation};

    use super::*;

    #[test]
    fn decodes_the_certified_time() {
        assert_eq!(decode_leb128_u64(&[0x00]), Ok(0));
        assert_eq!(decode_leb128_u64(&[0x87, 0xad, 0x4b]), Ok(1_234_567));
        let mut max = vec![0xff; 9];
        max.push(0x01);
        assert_eq!(decode_leb128_u64(&max), Ok(u64::MAX));
    }

    #[test]
    fn refuses_a_certified_time_that_is_cut_off_too_long_or_followed_by_more_bytes() {
        assert!(decode_leb128_u64(&[]).is_err());
        assert!(decode_leb128_u64(&[0x80]).is_err());
        let mut too_big = vec![0xff; 9];
        too_big.push(0x02);
        assert!(decode_leb128_u64(&too_big).is_err());
        assert!(decode_leb128_u64(&[0x80; 11]).is_err());
        assert!(decode_leb128_u64(&[0x01, 0x00]).is_err());
    }

    #[test]
    fn refuses_a_delegation_whose_signature_is_not_a_canister_signature() {
        let chain = IIDelegationChain {
            delegations: vec![SignedDelegation {
                delegation: Delegation {
                    pubkey: vec![1],
                    expiration: 0,
                    targets: None,
                },
                signature: vec![0xff],
            }],
            public_key: vec![1],
        };

        assert!(delegation_signed_at_ns(&chain).is_err());
    }
}
