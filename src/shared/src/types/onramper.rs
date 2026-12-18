//! Types for the `OnRamper` widget URL signing endpoint.
//!
//! `OnRamper`'s Signature V2: an Ed25519 signature over `apiKey` and the other signed parameters,
//! with a timestamp and a single-use nonce. See
//! <https://docs.onramper.com/docs/widget-sign-a-url-v2>.

use candid::{CandidType, Deserialize};

use crate::types::signer::RateLimitError;

/// The most entries the `network_wallets` of a [`SignOnramperWidgetUrlV2Request`] holds. The
/// frontend sends at most one entry per network, four in all.
pub const MAX_ONRAMPER_SIGNED_ENTRIES: usize = 100;
/// The longest key of an [`OnramperSignedEntry`], in bytes: a network id, or the name of a widget
/// parameter.
pub const MAX_ONRAMPER_ENTRY_KEY_BYTES: usize = 32;
/// The longest value of an [`OnramperSignedEntry`] in `network_wallets`, in bytes. The longest
/// address of a supported network, an ICP account identifier, takes 64.
pub const MAX_ONRAMPER_ENTRY_VALUE_BYTES: usize = 128;
/// The most entries [`SignOnramperWidgetUrlV2Request::params`] holds: one per parameter the backend
/// signs with V2.
pub const MAX_ONRAMPER_WIDGET_PARAMS: usize = 11;
/// The longest value of a widget parameter, in bytes: a list of about 500 `OnRamper` ids.
pub const MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES: usize = 8 * 1024;

/// A `(key, value)` entry: in `SignOnramperWidgetUrlV2Request::params`, a widget parameter's name
/// and its value as it goes into the URL before encoding, e.g. `(onlyCryptos, btc,eth)`; in
/// `network_wallets`, a network id and an address, e.g. `(ethereum, <address>)`. The canister
/// normalizes a network id to lowercase before signing.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct OnramperSignedEntry {
    pub key: String,
    pub value: String,
}

/// Request body for `sign_onramper_widget_url_v2`.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug, Default)]
#[serde(remote = "Self")]
pub struct SignOnramperWidgetUrlV2Request {
    /// The parameters to sign as `(name, value)` entries, `apiKey` included: every parameter of
    /// the URL except `networkWallets` and display-only ones such as `themeName`.
    pub params: Vec<OnramperSignedEntry>,
    /// `<networkId>:<address>` pairs for the `networkWallets` parameter. Each address must be the
    /// one the backend derives for the caller on that network.
    pub network_wallets: Vec<OnramperSignedEntry>,
}

/// A widget URL query signed with `OnRamper`'s Signature V2.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct OnramperSignedQueryV2 {
    /// The signed parameters, then `sigV2`, `sigV2Timestamp`, `sigV2Nonce` and `sigV2Fields`, all
    /// encoded as `URLSearchParams` does. The frontend puts it after the `?` as it is and adds
    /// only display parameters. It works once: `OnRamper` uses up the nonce when the URL first
    /// loads.
    pub query: String,
}

/// Successful response of `sign_onramper_widget_url_v2`. A variant, so that the V1 signature it
/// used to carry could go without changing the type for callers.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub enum SignOnramperWidgetUrlV2Response {
    /// The whole query, signed with V2.
    V2(OnramperSignedQueryV2),
}

/// Errors returned by `sign_onramper_widget_url_v2`.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub enum SignOnramperWidgetUrlV2Error {
    /// The backend holds no V2 key, so the widget cannot open.
    NotConfigured,
    /// The caller exceeded the per-principal rate limit for signing requests, which bounds the
    /// endpoint's use as a signing oracle.
    RateLimited(RateLimitError),
    /// A wallet address supplied by the caller did not match the address the backend derives for
    /// that network from the caller's principal. The backend signs only addresses the caller
    /// provably owns, so a mismatch fails the whole request.
    AddressMismatch,
    /// The backend could not derive one of the caller's addresses (e.g. a threshold public-key
    /// read failed), so the supplied address could not be verified.
    AddressDerivationFailed,
    /// A parameter is not one the backend signs, comes twice, or has a value outside its form or
    /// size, or `apiKey` is missing. Carries the parameter's name. Nothing is signed.
    InvalidParam(String),
    /// The backend could not get random bytes for the nonce.
    NonceUnavailable,
}

/// Errors returned by `set_onramper_signing_key`.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub enum SetOnramperSigningKeyError {
    /// The text is not an Ed25519 private key in PKCS#8 PEM, as
    /// `openssl genpkey -algorithm ED25519` writes it.
    InvalidKey,
}
