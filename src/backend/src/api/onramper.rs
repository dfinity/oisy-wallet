use ic_cdk::{api::msg_caller, query, update};
use shared::types::{
    onramper::{SignOnramperWidgetUrlV2Error, SignOnramperWidgetUrlV2Request},
    result_types::{SetOnramperSigningKeyResult, SignOnramperWidgetUrlV2Result},
};

use crate::{
    onramper::service,
    utils::{
        guards::{caller_is_allowed, caller_is_controller, caller_is_not_anonymous},
        rate_limiter::{self, SIGN_ONRAMPER_WIDGET_URL_RATE_LIMITER},
    },
};

/// Sign the `OnRamper` widget URL with Signature V2, with the key set by
/// `set_onramper_signing_key`.
///
/// The backend signs `apiKey`, the caller's network wallets and the other widget parameters, but
/// only parameters on its fixed list, with values in the form OISY sends them, and only addresses
/// it derives for the caller. Each call gets a fresh nonce and timestamp, so a signed URL works
/// once. Authenticated callers only.
///
/// This is an `update` (not a `query`) so the per-caller [`SIGN_ONRAMPER_WIDGET_URL_RATE_LIMITER`]
/// can persist its sliding window, and because it makes inter-canister calls (`raw_rand`, and the
/// signer's public keys for address derivation).
#[update(guard = "caller_is_not_anonymous")]
pub async fn sign_onramper_widget_url_v2(
    req: SignOnramperWidgetUrlV2Request,
) -> SignOnramperWidgetUrlV2Result {
    if let Err(e) =
        SIGN_ONRAMPER_WIDGET_URL_RATE_LIMITER.with(rate_limiter::RateLimiter::check_caller)
    {
        return SignOnramperWidgetUrlV2Result::Err(SignOnramperWidgetUrlV2Error::RateLimited(e));
    }

    service::sign_onramper_widget_url_v2(msg_caller(), req)
        .await
        .into()
}

/// Sets, replaces or clears (with `null`) the private key for Signature V2: an Ed25519 key in
/// PKCS#8 PEM, as `openssl genpkey -algorithm ED25519` writes it. While a key is set,
/// [`sign_onramper_widget_url_v2`] signs with V2.
///
/// Restricted to canister controllers. No endpoint returns the key; `get_api_keys` cannot either,
/// since the key is stored outside the API keys.
#[update(guard = "caller_is_controller")]
#[must_use]
pub fn set_onramper_signing_key(private_key_pem: Option<String>) -> SetOnramperSigningKeyResult {
    service::set_signing_key(private_key_pem).into()
}

/// The public key of the Signature V2 private key as PEM, as `openssl pkey -pubout` writes it,
/// or `null` when no key is set. To send it to `OnRamper` and to check which key an environment
/// holds.
///
/// Restricted to controllers and allowed callers.
#[query(guard = "caller_is_allowed")]
#[must_use]
pub fn get_onramper_signing_public_key() -> Option<String> {
    service::signing_public_key_pem()
}
