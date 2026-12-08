use std::fmt::Debug;

use candid::{CandidType, Deserialize};

pub type Timestamp = u64;

pub mod account;
pub mod active_user_transaction;
pub mod agreement;
pub mod api_keys;
pub mod backend_config;
pub mod bitcoin;
pub mod contact;
pub mod custom_token;
pub mod dapp;
pub mod delegation;
pub mod exchange;
pub mod experimental_feature;
pub mod frontend_api_keys;
pub mod network;
pub mod notification;
pub mod number;
pub mod onramper;
pub mod personal_note;
pub mod personal_note_share;
pub mod pow;
pub mod result_types;
pub mod settings;
pub mod signer;
pub mod tip;
pub mod token;
pub mod token_id;
pub mod token_standard;
pub mod transaction;
pub mod transaction_settings;
pub mod user_profile;
pub mod user_transaction;

#[cfg(test)]
mod tests;

pub type Version = u64;

pub trait TokenVersion: Debug {
    #[must_use]
    fn get_version(&self) -> Option<Version>;
    #[must_use]
    fn with_incremented_version(&self) -> Self
    where
        Self: Sized + Clone;
    #[must_use]
    fn with_initial_version(&self) -> Self
    where
        Self: Sized + Clone;
}

/// The default maximum length of a token symbol.
pub const MAX_SYMBOL_LENGTH: usize = 20;

#[derive(CandidType, Deserialize, Copy, Clone, Eq, PartialEq, Debug, Default)]
pub struct Stats {
    pub user_profile_count: u64,
    pub user_timestamps_count: u64,
    pub user_token_count: u64,
    pub custom_token_count: u64,
    pub token_activity_count: u64,
    pub exchange_rates_count: u64,
    pub user_transactions_count: u64,
    pub agreement_history_count: u64,
    pub active_user_transactions_count: u64,
    /// Total number of stored (encrypted) personal-note entries across all users.
    pub personal_notes_count: u64,
    /// Total number of stored personal-note shares across all users (active or
    /// not yet pruned).
    pub personal_note_shares_count: u64,
    /// Total number of tips ever created and not yet pruned, across all users
    /// and every status. Aggregate only, deliberately: the negative guarantee
    /// that no endpoint enumerates another principal's tips holds for this one
    /// too, so there is a count here and never a row.
    pub tips_count: u64,
}
