use std::collections::HashMap;

use ic_stable_structures::{
    memory_manager::VirtualMemory, DefaultMemoryImpl, StableBTreeMap, StableCell,
};
use serde_bytes::ByteBuf;
use shared::types::{
    active_user_transaction::ActiveUserTransaction,
    agreement::AgreementHistoryEntry,
    api_keys::ApiKeys,
    backend_config::Config,
    bitcoin::StoredPendingTransaction,
    contact::{ContactImage, StoredContacts},
    custom_token::CustomToken,
    exchange::ExchangeRate,
    frontend_api_keys::StoredFrontendApiKeys,
    token::UserToken,
    user_profile::StoredUserProfile,
    user_transaction::UserTransaction,
    Timestamp,
};

use crate::{
    personal_notes::share::model::PersonalNoteShareRecord,
    tips::model::TipRecord,
    types::storable::{
        ActiveUserTransactionKey, Candid, ContactImageKey, PersonalNoteShareCreatorKey,
        PersonalNoteShareToken, StoredPrincipal, StoredTokenId, TipId, TipSenderKey,
        UserTransactionHistory, UserTransactionKey, UserTransactionRowKey, UserTransactionSaveKey,
    },
};

pub type VMem = VirtualMemory<DefaultMemoryImpl>;

pub type ConfigCell = StableCell<Option<Candid<Config>>, VMem>;

pub type ApiKeysCell = StableCell<Option<Candid<ApiKeys>>, VMem>;

/// The 32-byte Ed25519 seed that signs `OnRamper` widget URLs with Signature V2.
pub type OnramperSigningKeyCell = StableCell<Option<Candid<ByteBuf>>, VMem>;

pub type FrontendApiKeysCell = StableCell<Option<Candid<StoredFrontendApiKeys>>, VMem>;

pub type UserTokenMap = StableBTreeMap<StoredPrincipal, Candid<Vec<UserToken>>, VMem>;

pub type CustomTokenMap = StableBTreeMap<StoredPrincipal, Candid<Vec<CustomToken>>, VMem>;

/// Map of (`updated_timestamp`, `user_principal`) to `UserProfile`
pub type UserProfileMap =
    StableBTreeMap<(Timestamp, StoredPrincipal), Candid<StoredUserProfile>, VMem>;

/// Map of `user_principal` to `updated_timestamp` (in `UserProfile`)
pub type UserProfileUpdatedMap = StableBTreeMap<StoredPrincipal, Timestamp, VMem>;

// Define a new type for the contact storage
pub type ContactMap = StableBTreeMap<StoredPrincipal, Candid<StoredContacts>, VMem>;

/// Contact images, held outside [`ContactMap`] so that a contact read or write decodes only the
/// contact metadata rather than every image the principal has stored.
pub type ContactImageMap = StableBTreeMap<ContactImageKey, Candid<ContactImage>, VMem>;

pub type PendingTransactionsMap = HashMap<String, Vec<StoredPendingTransaction>>;

pub type BtcUserPendingTransactionsMap =
    StableBTreeMap<StoredPrincipal, Candid<PendingTransactionsMap>, VMem>;

pub type TokenActivityMap = StableBTreeMap<StoredTokenId, Timestamp, VMem>;

pub type ExchangeRateMap = StableBTreeMap<StoredTokenId, Candid<ExchangeRate>, VMem>;

/// Saved finalized transactions, one row each. Rows of one (user, token) history sit together,
/// oldest first, so that a save reads and writes only the rows it adds or drops, and a page decodes
/// only its own rows, never the whole history.
pub type UserTransactionRowsMap =
    StableBTreeMap<UserTransactionRowKey, Candid<UserTransaction>, VMem>;

/// What is kept about each history of [`UserTransactionRowsMap`]: the number of its rows, which
/// caps a history and the histories of a user without counting their rows, and its last save.
pub type UserTransactionHistoriesMap =
    StableBTreeMap<UserTransactionKey, UserTransactionHistory, VMem>;

/// The histories of [`UserTransactionHistoriesMap`] by their last save, least recent first, so
/// that eviction finds the least recently saved without reading the others.
pub type UserTransactionSavesMap = StableBTreeMap<UserTransactionSaveKey, (), VMem>;

/// The number of rows in [`UserTransactionRowsMap`], over all histories.
pub type UserTransactionTotalCell = StableCell<u64, VMem>;

/// Per-user audit trail of agreement consent/rejection events.
pub type AgreementHistoryMap =
    StableBTreeMap<StoredPrincipal, Candid<Vec<AgreementHistoryEntry>>, VMem>;

/// Per-record storage of in-flight user transactions (Active Transactions).
/// Key: `(principal, frontend-generated UUID)`. One row per operation so that
/// partial updates during polling do not rewrite a whole `Vec`.
pub type ActiveUserTransactionsMap =
    StableBTreeMap<ActiveUserTransactionKey, Candid<ActiveUserTransaction>, VMem>;

/// Map of `user_principal` to the time up to which the user has seen their records in
/// [`ActiveUserTransactionsMap`].
pub type ActiveUserTransactionsSeenMap = StableBTreeMap<StoredPrincipal, Timestamp, VMem>;

/// Primary personal-note-share store: token → record. Publicly readable by
/// design (unlike every other map here) — see `personal_notes::share`.
pub type PersonalNoteShareMap =
    StableBTreeMap<PersonalNoteShareToken, Candid<PersonalNoteShareRecord>, VMem>;

/// By-creator index for the active-share cap: `(creator, token) → expires_at_ns`.
/// Lets the cap check range-scan one creator's shares without touching
/// [`PersonalNoteShareMap`].
pub type PersonalNoteSharesByCreatorMap =
    StableBTreeMap<PersonalNoteShareCreatorKey, Timestamp, VMem>;

/// Primary tip store: tip id → record. Readable anonymously through
/// `get_tip`, which returns only the amount, token and deadline — see
/// `tips::service`.
pub type TipMap = StableBTreeMap<TipId, Candid<TipRecord>, VMem>;

/// By-sender index for the active-tip cap and History: `(sender, tip_id) → expires_at_ns`.
/// Lets both range-scan one sender's tips without touching [`TipMap`].
pub type TipsBySenderMap = StableBTreeMap<TipSenderKey, Timestamp, VMem>;
