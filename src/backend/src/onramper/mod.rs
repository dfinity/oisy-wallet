//! `OnRamper` widget URL signing.
//!
//! The frontend opens `OnRamper`'s buy/sell widget with a URL that carries the user's wallet
//! addresses and the widget's settings, and `OnRamper` only accepts it signed. This canister signs
//! it with `OnRamper`'s Signature V2: an Ed25519 key pair whose private key controllers set here,
//! so it never reaches the frontend bundle, and whose public key `OnRamper` holds.
//!
//! - [`model`] holds the parameter list and its checks, the canonical string and the encodings.
//!   State-free, covered by unit tests against `OnRamper`'s own example.
//! - [`service`] reads the key from canister state, verifies the caller's wallet addresses and
//!   dispatches into [`model`].
//!
//! The Candid endpoints live in [`crate::api::onramper`].

pub mod model;
pub mod service;
