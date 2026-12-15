//! API keys the frontend sends to third-party providers, and the principals who may rotate them.
//!
//! These are not secrets: every browser that runs OISY sends them. The backend gives them only to
//! callers signed in with Internet Identity, so that reading them takes an II sign-in rather than
//! a key pair a script makes. Keeping them in the backend means a principal on the rotators list
//! can replace one without a controller call or a new release. Keys only the backend uses stay in
//! [`super::api_keys::ApiKeys`], which only controllers can read.

use std::fmt::Debug;

use candid::{CandidType, Deserialize, Principal};

use super::{delegation::IIDelegationChain, signer::RateLimitError};

/// The most principals the rotators list can hold.
pub const MAX_FRONTEND_API_KEY_ROTATORS: usize = 10;

/// The longest frontend API key accepted, in bytes.
pub const MAX_FRONTEND_API_KEY_LENGTH: usize = 128;

/// The longest public key accepted in the delegation chain of `get_frontend_api_keys`, in bytes:
/// the chain's own (an II canister-signature key, about 60 bytes) and the session key it delegates
/// to (at most about 120 bytes in DER).
pub const MAX_II_DELEGATION_PUBLIC_KEY_BYTES: usize = 256;

/// The longest delegation signature accepted in the delegation chain of `get_frontend_api_keys`,
/// in bytes. An II canister signature carries a certificate and a hash tree, a few KiB.
pub const MAX_II_DELEGATION_SIGNATURE_BYTES: usize = 32 * 1024;

/// The request of `get_frontend_api_keys`.
///
/// The chain must have the shape Internet Identity issues, one delegation without targets, and
/// public keys and a signature within [`MAX_II_DELEGATION_PUBLIC_KEY_BYTES`] and
/// [`MAX_II_DELEGATION_SIGNATURE_BYTES`]; anything else is refused when the request is decoded.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
#[serde(remote = "Self")]
pub struct GetFrontendApiKeysRequest {
    /// The caller's Internet Identity delegation chain. Controllers may leave it out.
    pub ii_delegation_chain: Option<IIDelegationChain>,
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub enum GetFrontendApiKeysError {
    RateLimited(RateLimitError),
    /// The II delegation chain is missing or failed verification.
    InvalidDelegationChain {
        msg: String,
    },
}

/// The API keys the frontend uses, as `get_frontend_api_keys` returns them. `None` means the
/// backend has no key for that provider, so the frontend uses the one built into it.
///
/// Also the argument of `set_frontend_api_keys` in the Candid interface, which merges records of
/// the same shape: there a key left as `None` keeps its stored value.
#[derive(CandidType, Deserialize, Clone, Default, Eq, PartialEq)]
pub struct FrontendApiKeys {
    pub etherscan_api_key: Option<String>,
    pub coingecko_api_key: Option<String>,
}

impl Debug for FrontendApiKeys {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        let redact = |key: &Option<String>| if key.is_some() { "set" } else { "not set" };

        f.debug_struct("FrontendApiKeys")
            .field("etherscan_api_key", &redact(&self.etherscan_api_key))
            .field("coingecko_api_key", &redact(&self.coingecko_api_key))
            .finish()
    }
}

/// The frontend API keys and the principals who may replace them, as the backend stores them.
#[derive(CandidType, Deserialize, Clone, Debug, Default, Eq, PartialEq)]
pub struct StoredFrontendApiKeys {
    pub keys: FrontendApiKeys,
    pub rotators: Vec<Principal>,
}

/// The keys `set_frontend_api_keys` replaces. A key left as `None` keeps its stored value.
///
/// Each key is 1 to [`MAX_FRONTEND_API_KEY_LENGTH`] characters that need no escaping in a URL
/// (ASCII letters, digits, `-`, `.`, `_` and `~`), because the frontend puts it in request URLs
/// and headers.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct SetFrontendApiKeysRequest {
    pub etherscan_api_key: Option<String>,
    pub coingecko_api_key: Option<String>,
}

impl Debug for SetFrontendApiKeysRequest {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        let redact = |key: &Option<String>| if key.is_some() { "set" } else { "not set" };

        f.debug_struct("SetFrontendApiKeysRequest")
            .field("etherscan_api_key", &redact(&self.etherscan_api_key))
            .field("coingecko_api_key", &redact(&self.coingecko_api_key))
            .finish()
    }
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub enum SetFrontendApiKeysError {
    RateLimited(RateLimitError),
}

/// The principals who may call `set_frontend_api_keys`, besides the controllers. Replaces the
/// whole list: an empty list leaves the keys to the controllers.
///
/// At most [`MAX_FRONTEND_API_KEY_ROTATORS`] principals, and never the anonymous one, which would
/// let anyone replace the keys.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct SetFrontendApiKeyRotatorsRequest {
    pub rotators: Vec<Principal>,
}
