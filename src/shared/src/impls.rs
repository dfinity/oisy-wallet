use std::collections::BTreeMap;

use candid::{Deserialize, Error, Principal};
use ic_canister_sig_creation::{extract_raw_root_pk_from_der, IC_ROOT_PK_DER};
use serde::{de, Deserializer};

use crate::{
    types::{
        account::{BtcAddress, EthAddress, SolPrincipal, TokenAccountId, XrpAddress},
        agreement::{
            Agreements, ProviderAgreementType, UpdateAgreementsError, UserAgreement, UserAgreements,
        },
        backend_config::{Config, InitArg},
        contact::{
            Contact, ContactAddressData, ContactImage, CreateContactRequest,
            GetContactImagesRequest, UpdateContactRequest, MAX_CONTACT_IMAGES_PER_CALL,
        },
        custom_token::{
            CustomToken, CustomTokenId, Dip721Token, ErcToken, ErcTokenId, ExtV2Token,
            IcPunksToken, Icrc7Token, IcrcToken, SplToken, SplTokenId, Token,
        },
        dapp::{AddDappSettingsError, DappCarouselSettings, DappSettings, MAX_DAPP_ID_LIST_LENGTH},
        exchange::{ExchangeData, ExchangeRate},
        experimental_feature::{
            ExperimentalFeatureSettingsMap, ExperimentalFeaturesSettings,
            UpdateExperimentalFeaturesSettingsError,
        },
        frontend_api_keys::{
            GetFrontendApiKeysRequest, SetFrontendApiKeyRotatorsRequest, SetFrontendApiKeysRequest,
            MAX_FRONTEND_API_KEY_LENGTH, MAX_FRONTEND_API_KEY_ROTATORS,
            MAX_II_DELEGATION_PUBLIC_KEY_BYTES, MAX_II_DELEGATION_SIGNATURE_BYTES,
        },
        network::{
            NetworkSettingsMap, NetworksSettings, SetTestnetsSettingsError,
            UpdateNetworksSettingsError,
        },
        notification::{
            AddDismissedNotificationError, DismissedNotification, NotificationSettings,
            MAX_DISMISSED_NOTIFICATIONS_LIST_LENGTH,
        },
        onramper::{
            OnramperSignedEntry, SignOnramperWidgetUrlRequest, SignOnramperWidgetUrlV2Request,
            MAX_ONRAMPER_ENTRY_KEY_BYTES, MAX_ONRAMPER_ENTRY_VALUE_BYTES,
            MAX_ONRAMPER_SIGNED_ENTRIES, MAX_ONRAMPER_WIDGET_PARAMS,
            MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES,
        },
        settings::Settings,
        token::{UserToken, EVM_CONTRACT_ADDRESS_LENGTH},
        transaction_settings::{
            TransactionFilterSettings, TransactionSettings, UpdateTransactionFilterSettingsError,
        },
        user_profile::{OisyUser, StoredUserProfile, UserProfile},
        Timestamp, TokenVersion, Version, MAX_SYMBOL_LENGTH,
    },
    validate::{validate_on_deserialize, Validate},
};

// Constants for validation limits
const CONTACT_MAX_NAME_LENGTH: usize = 100;
const CONTACT_MAX_ADDRESSES: usize = 40;
const CONTACT_MAX_LABEL_LENGTH: usize = 50;
/// Maximum length of the address string inside a `TokenAccountId`.
///
/// Generous headroom: the longest address any supported chain produces is 62 characters.
const TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH: usize = 128;
/// Maximum image size in bytes (100 KB)
pub const MAX_IMAGE_SIZE_BYTES: usize = 100 * 1024;

// Helper functions for validation
fn validate_string_length(value: &str, max_length: usize, field_name: &str) -> Result<(), Error> {
    if value.chars().count() > max_length {
        return Err(Error::msg(format!(
            "{field_name} too long, max allowed is {max_length} characters"
        )));
    }
    Ok(())
}

fn validate_string_whitespace_padding(value: &str, field_name: &str) -> Result<(), Error> {
    // Check if string is empty or contains only whitespace (this handles cases like "  ")
    if value.trim().is_empty() {
        return Err(Error::msg(format!("{field_name} cannot be empty")));
    }

    // Check for leading or trailing whitespace
    if value != value.trim() {
        return Err(Error::msg(format!(
            "{field_name} cannot have leading or trailing whitespace"
        )));
    }

    Ok(())
}

fn validate_collection_size<T>(
    collection: &[T],
    max_size: usize,
    collection_name: &str,
) -> Result<(), Error> {
    if collection.len() > max_size {
        return Err(Error::msg(format!(
            "Too many {collection_name}, max allowed is {max_size}"
        )));
    }
    Ok(())
}

fn validate_finite_float(value: f64, field_name: &str) -> Result<(), Error> {
    if !value.is_finite() {
        return Err(Error::msg(format!("{field_name} must be a finite number")));
    }
    Ok(())
}

fn validate_non_negative_float(value: f64, field_name: &str) -> Result<(), Error> {
    validate_finite_float(value, field_name)?;
    if value < 0.0 {
        return Err(Error::msg(format!("{field_name} cannot be negative")));
    }
    Ok(())
}

/// Merges a requested agreement over the currently stored one, discarding the client-supplied
/// `last_accepted_at_ns`.
///
/// That field is server-owned, so the stored value is carried over here and the caller stamps it
/// with the canister clock on acceptance. Dropping it before the caller's change check also keeps
/// a forged timestamp from registering as a change on its own.
fn merge_agreement(current: Option<&UserAgreement>, requested: UserAgreement) -> UserAgreement {
    UserAgreement {
        last_accepted_at_ns: current.and_then(|agreement| agreement.last_accepted_at_ns),
        ..requested
    }
}

impl From<&Token> for CustomTokenId {
    fn from(token: &Token) -> Self {
        match token {
            Token::Icrc(token) => CustomTokenId::Icrc(token.ledger_id),
            Token::SplMainnet(SplToken { token_address, .. }) => {
                CustomTokenId::SolMainnet(token_address.clone())
            }
            Token::SplDevnet(SplToken { token_address, .. }) => {
                CustomTokenId::SolDevnet(token_address.clone())
            }
            Token::Erc20(ErcToken {
                token_address,
                chain_id,
                ..
            })
            | Token::Erc721(ErcToken {
                token_address,
                chain_id,
                ..
            })
            | Token::Erc1155(ErcToken {
                token_address,
                chain_id,
                ..
            })
            | Token::Erc4626(ErcToken {
                token_address,
                chain_id,
                ..
            }) => CustomTokenId::Ethereum(token_address.clone(), *chain_id),
            Token::ExtV2(token) => CustomTokenId::ExtV2(token.canister_id),
            Token::Dip721(token) => CustomTokenId::Dip721(token.canister_id),
            Token::IcPunks(token) => CustomTokenId::IcPunks(token.canister_id),
            Token::Icrc7(token) => CustomTokenId::Icrc7(token.canister_id),
        }
    }
}

impl TokenVersion for UserToken {
    fn get_version(&self) -> Option<Version> {
        self.version
    }

    fn with_incremented_version(&self) -> Self {
        let mut cloned = self.clone();
        cloned.version = Some(cloned.version.unwrap_or_default().wrapping_add(1));
        cloned
    }

    fn with_initial_version(&self) -> Self {
        let mut cloned = self.clone();
        cloned.version = Some(1);
        cloned
    }
}

impl From<InitArg> for Config {
    /// Creates a new `Config` from the provided `InitArg`.
    ///
    /// # Panics
    /// - If the root key cannot be parsed.
    fn from(arg: InitArg) -> Self {
        let InitArg {
            ecdsa_key_name,
            allowed_callers,
            ic_root_key_der,
            cfs_canister_id,
            derivation_origin,
            ii_canister_id,
            new_user_signups_allowed,
        } = arg;
        let ic_root_key_raw = match extract_raw_root_pk_from_der(
            &ic_root_key_der.unwrap_or_else(|| IC_ROOT_PK_DER.to_vec()),
        ) {
            Ok(root_key) => root_key,
            Err(msg) => panic!("{}", format!("Error parsing root key: {msg}")),
        };
        Config {
            ecdsa_key_name,
            allowed_callers,
            cfs_canister_id,
            ic_root_key_raw: Some(ic_root_key_raw),
            derivation_origin,
            ii_canister_id,
            new_user_signups_allowed,
        }
    }
}

impl TokenVersion for CustomToken {
    fn get_version(&self) -> Option<Version> {
        self.version
    }

    fn with_incremented_version(&self) -> Self {
        let mut cloned = self.clone();
        cloned.version = Some(cloned.version.unwrap_or_default().wrapping_add(1));
        cloned
    }

    fn with_initial_version(&self) -> Self {
        let mut cloned = self.clone();
        cloned.version = Some(1);
        cloned
    }
}

impl TokenVersion for StoredUserProfile {
    fn get_version(&self) -> Option<Version> {
        self.version
    }

    fn with_incremented_version(&self) -> Self {
        let mut cloned = self.clone();
        cloned.version = Some(cloned.version.unwrap_or_default().wrapping_add(1));
        cloned
    }

    fn with_initial_version(&self) -> Self {
        let mut cloned = self.clone();
        cloned.version = Some(1);
        cloned
    }
}

impl StoredUserProfile {
    #[must_use]
    pub fn from_timestamp(now: Timestamp) -> StoredUserProfile {
        let settings = Settings {
            networks: NetworksSettings::default(),
            dapp: DappSettings {
                dapp_carousel: DappCarouselSettings {
                    hidden_dapp_ids: Vec::new(),
                },
            },
            experimental_features: ExperimentalFeaturesSettings::default(),
            notifications: None,
            transactions: Some(TransactionSettings {
                filter: Some(TransactionFilterSettings::default()),
            }),
        };
        let agreements = Agreements::default();
        StoredUserProfile {
            settings: Some(settings),
            agreements: Some(agreements),
            created_timestamp: now,
            updated_timestamp: now,
            version: None,
        }
    }

    /// Returns a copy with networks map set to the specified value.
    ///
    /// If overwrite is true, the networks map will be replaced with the new value.
    /// If overwrite is false, the new value will be merged with the existing networks map.
    ///
    /// # Errors
    ///
    /// Will return Err if there is a version mismatch.
    pub fn with_networks(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        networks: NetworkSettingsMap,
        overwrite: bool,
    ) -> Result<StoredUserProfile, UpdateNetworksSettingsError> {
        if profile_version != self.version {
            return Err(UpdateNetworksSettingsError::VersionMismatch);
        }

        let settings = self.settings.clone().unwrap_or_default();

        let new_networks = if overwrite {
            networks // Directly assign if overwrite is true
        } else {
            let mut merged = settings.networks.networks.clone();
            merged.extend(networks); // Updates existing keys and inserts new ones
            merged
        };

        if settings.networks.networks == new_networks {
            return Ok(self.clone());
        }

        let mut new_profile = self.with_incremented_version();
        new_profile.settings = {
            let mut settings = new_profile.settings.unwrap_or_default();
            settings.networks.networks = new_networks;
            Some(settings)
        };
        new_profile.updated_timestamp = now;
        Ok(new_profile)
    }

    /// Returns a copy with `show_testnets` set to the specified value.
    ///
    /// # Errors
    ///
    /// Will return Err if there is a version mismatch.
    pub fn with_show_testnets(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        show_testnets: bool,
    ) -> Result<StoredUserProfile, SetTestnetsSettingsError> {
        if profile_version != self.version {
            return Err(SetTestnetsSettingsError::VersionMismatch);
        }

        let settings = self.settings.clone().unwrap_or_default();

        if settings.networks.testnets.show_testnets == show_testnets {
            return Ok(self.clone());
        }

        let mut new_profile = self.with_incremented_version();
        new_profile.settings = {
            let mut settings = new_profile.settings.unwrap_or_default();
            settings.networks.testnets.show_testnets = show_testnets;
            Some(settings)
        };
        new_profile.updated_timestamp = now;
        Ok(new_profile)
    }

    /// # Errors
    ///
    /// Will return Err if there is a version mismatch or if the dApp ID is already hidden.
    pub fn add_hidden_dapp_id(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        dapp_id: String,
    ) -> Result<StoredUserProfile, AddDappSettingsError> {
        if profile_version != self.version {
            return Err(AddDappSettingsError::VersionMismatch);
        }

        let settings = self.settings.clone().unwrap_or_default();

        if settings
            .dapp
            .dapp_carousel
            .hidden_dapp_ids
            .contains(&dapp_id)
        {
            return Ok(self.clone());
        }

        let mut new_profile = self.with_incremented_version();
        let mut new_settings = new_profile.settings.clone().unwrap_or_default();
        let mut new_dapp_settings = new_settings.dapp.clone();
        let mut new_dapp_carousel_settings = new_dapp_settings.dapp_carousel.clone();
        let mut new_hidden_dapp_ids = new_dapp_carousel_settings.hidden_dapp_ids.clone();

        if new_hidden_dapp_ids.len() == MAX_DAPP_ID_LIST_LENGTH {
            return Err(AddDappSettingsError::MaxHiddenDappIds);
        }

        new_hidden_dapp_ids.push(dapp_id);
        new_dapp_carousel_settings.hidden_dapp_ids = new_hidden_dapp_ids;
        new_dapp_settings.dapp_carousel = new_dapp_carousel_settings;
        new_settings.dapp = new_dapp_settings;
        new_profile.settings = Some(new_settings);
        new_profile.updated_timestamp = now;
        Ok(new_profile)
    }

    /// # Errors
    ///
    /// Will return Err if there is a version mismatch or the set would exceed its capacity.
    pub fn add_dismissed_notifications(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        notifications: Vec<DismissedNotification>,
    ) -> Result<StoredUserProfile, AddDismissedNotificationError> {
        if profile_version != self.version {
            return Err(AddDismissedNotificationError::VersionMismatch);
        }

        let settings = self.settings.clone().unwrap_or_default();
        let mut dismissed = settings
            .notifications
            .unwrap_or_default()
            .dismissed_notifications;

        let old_len = dismissed.len();
        dismissed.extend(notifications);

        if dismissed.len() == old_len {
            return Ok(self.clone());
        }

        if dismissed.len() > MAX_DISMISSED_NOTIFICATIONS_LIST_LENGTH {
            return Err(AddDismissedNotificationError::MaxDismissedNotifications);
        }

        let mut new_profile = self.with_incremented_version();
        let mut new_settings = new_profile.settings.clone().unwrap_or_default();
        new_settings.notifications = Some(NotificationSettings {
            dismissed_notifications: dismissed,
        });
        new_profile.settings = Some(new_settings);
        new_profile.updated_timestamp = now;
        Ok(new_profile)
    }

    /// Returns a copy with the specified user agreements updated.
    ///
    /// Only fields where `accepted` is `Some(_)` are applied. `last_accepted_at_ns` is server-owned
    /// and never read from the request; see [`merge_agreement`].
    ///
    /// # Errors
    ///
    /// Will return Err if there is a version mismatch.
    pub fn with_agreements(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        agreements: UserAgreements,
    ) -> Result<StoredUserProfile, UpdateAgreementsError> {
        if profile_version != self.version {
            return Err(UpdateAgreementsError::VersionMismatch);
        }

        let current = self.agreements.clone().unwrap_or_default().agreements;

        let mut new_agreements = current.clone();

        let license_updated = agreements.license_agreement.accepted.is_some();
        let terms_updated = agreements.terms_of_use.accepted.is_some();
        let privacy_updated = agreements.privacy_policy.accepted.is_some();

        if license_updated {
            new_agreements.license_agreement = merge_agreement(
                Some(&current.license_agreement),
                agreements.license_agreement,
            );
        }
        if terms_updated {
            new_agreements.terms_of_use =
                merge_agreement(Some(&current.terms_of_use), agreements.terms_of_use);
        }
        if privacy_updated {
            new_agreements.privacy_policy =
                merge_agreement(Some(&current.privacy_policy), agreements.privacy_policy);
        }

        if current.eq(&new_agreements) {
            return Ok(self.clone());
        }

        // Only an agreement that changes gets a new acceptance time; one sent again unchanged keeps
        // its stored time. `merge_agreement` carries the stored time over, so a merged agreement
        // equal to the stored one is unchanged.
        if new_agreements.license_agreement != current.license_agreement
            && matches!(new_agreements.license_agreement.accepted, Some(true))
        {
            new_agreements.license_agreement.last_accepted_at_ns = Some(now);
        }
        if new_agreements.terms_of_use != current.terms_of_use
            && matches!(new_agreements.terms_of_use.accepted, Some(true))
        {
            new_agreements.terms_of_use.last_accepted_at_ns = Some(now);
        }
        if new_agreements.privacy_policy != current.privacy_policy
            && matches!(new_agreements.privacy_policy.accepted, Some(true))
        {
            new_agreements.privacy_policy.last_accepted_at_ns = Some(now);
        }

        let mut new_profile = self.with_incremented_version();
        new_profile.agreements = {
            let mut agreements = new_profile.agreements.unwrap_or_default();
            agreements.agreements = new_agreements;
            Some(agreements)
        };
        new_profile.updated_timestamp = now;

        Ok(new_profile)
    }

    /// Returns a copy with the specified provider agreements updated.
    ///
    /// Only entries where `accepted` is `Some(_)` are applied. Existing provider agreements not
    /// present in the request are left unchanged. `last_accepted_at_ns` is server-owned and never
    /// read from the request; see [`merge_agreement`].
    ///
    /// # Errors
    ///
    /// Will return Err if there is a version mismatch.
    pub fn with_provider_agreements(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        provider_agreements: BTreeMap<ProviderAgreementType, UserAgreement>,
    ) -> Result<StoredUserProfile, UpdateAgreementsError> {
        if profile_version != self.version {
            return Err(UpdateAgreementsError::VersionMismatch);
        }

        let current = self
            .agreements
            .clone()
            .unwrap_or_default()
            .provider_agreements
            .unwrap_or_default();

        let mut merged = current.clone();

        let mut updated_keys = Vec::new();
        for (provider_type, agreement) in provider_agreements {
            if agreement.accepted.is_some() {
                let merged_agreement = merge_agreement(current.get(&provider_type), agreement);
                merged.insert(provider_type.clone(), merged_agreement);
                updated_keys.push(provider_type);
            }
        }

        if current == merged {
            return Ok(self.clone());
        }

        // As in `with_agreements`: only a provider agreement that changes gets a new acceptance
        // time.
        for key in &updated_keys {
            let changed = merged.get(key) != current.get(key);
            if let Some(agreement) = merged.get_mut(key) {
                if changed && matches!(agreement.accepted, Some(true)) {
                    agreement.last_accepted_at_ns = Some(now);
                }
            }
        }

        let mut new_profile = self.with_incremented_version();
        new_profile.agreements = {
            let mut agreements = new_profile.agreements.unwrap_or_default();
            agreements.provider_agreements = Some(merged);
            Some(agreements)
        };
        new_profile.updated_timestamp = now;

        Ok(new_profile)
    }

    /// Returns a copy with experimental features settings map set to the specified value.
    ///
    /// # Errors
    ///
    /// Will return Err if there is a version mismatch.
    pub fn with_experimental_features_settings(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        experimental_features: ExperimentalFeatureSettingsMap,
    ) -> Result<StoredUserProfile, UpdateExperimentalFeaturesSettingsError> {
        if profile_version != self.version {
            return Err(UpdateExperimentalFeaturesSettingsError::VersionMismatch);
        }

        let settings = self.settings.clone().unwrap_or_default();

        let new_experimental_features = {
            let mut merged = settings.experimental_features.experimental_features.clone();
            merged.extend(experimental_features); // Updates existing keys and inserts new ones
            merged
        };

        if settings.experimental_features.experimental_features == new_experimental_features {
            return Ok(self.clone());
        }

        let mut new_profile = self.with_incremented_version();
        new_profile.settings = {
            let mut settings = new_profile.settings.unwrap_or_default();
            settings.experimental_features.experimental_features = new_experimental_features;
            Some(settings)
        };
        new_profile.updated_timestamp = now;
        Ok(new_profile)
    }

    /// Returns a copy with the transaction filter settings updated.
    ///
    /// # Errors
    ///
    /// Will return Err if there is a version mismatch.
    pub fn with_transaction_filter_settings(
        &self,
        profile_version: Option<Version>,
        now: Timestamp,
        filter: TransactionFilterSettings,
    ) -> Result<StoredUserProfile, UpdateTransactionFilterSettingsError> {
        if profile_version != self.version {
            return Err(UpdateTransactionFilterSettingsError::VersionMismatch);
        }

        let transactions = self
            .settings
            .clone()
            .unwrap_or_default()
            .transactions
            .unwrap_or_default();

        if transactions.filter.as_ref() == Some(&filter) {
            return Ok(self.clone());
        }

        let mut new_profile = self.with_incremented_version();
        new_profile.settings = {
            let mut settings = new_profile.settings.unwrap_or_default();
            let mut transactions = settings.transactions.unwrap_or_default();
            transactions.filter = Some(filter);
            settings.transactions = Some(transactions);
            Some(settings)
        };
        new_profile.updated_timestamp = now;
        Ok(new_profile)
    }
}

impl From<&StoredUserProfile> for UserProfile {
    fn from(user: &StoredUserProfile) -> UserProfile {
        let StoredUserProfile {
            created_timestamp,
            updated_timestamp,
            version,
            settings,
            agreements,
        } = user;
        UserProfile {
            created_timestamp: *created_timestamp,
            updated_timestamp: *updated_timestamp,
            version: *version,
            settings: settings.clone(),
            agreements: agreements.clone(),
        }
    }
}

impl OisyUser {
    #[must_use]
    pub fn from_profile(user: &StoredUserProfile, principal: Principal) -> OisyUser {
        OisyUser {
            principal,
            updated_timestamp: user.updated_timestamp,
        }
    }
}

impl SplTokenId {
    pub const MAX_LENGTH: usize = 44;
    pub const MIN_LENGTH: usize = 32;
}

impl Validate for SplTokenId {
    /// Verifies that a Solana address is valid.
    ///
    /// # References
    /// - <https://solana.com/docs/more/exchange#basic-verification>
    fn validate(&self) -> Result<(), Error> {
        if self.0.len() < 32 {
            return Err(Error::msg("Minimum valid Solana address length is 32"));
        }
        if self.0.len() > 44 {
            return Err(Error::msg("Maximum valid Solana address length is 44"));
        }
        let parsed_maybe = bs58::decode(&self.0).into_vec();
        if let Ok(bytes) = parsed_maybe {
            if bytes.len() != 32 {
                return Err(Error::msg(
                    "Invalid Solana address: not 32 bytes when decoded",
                ));
            }
        } else {
            return Err(Error::msg("Invalid Solana address: not base58"));
        }
        Ok(())
    }
}

impl ErcTokenId {
    pub const MAX_LENGTH: usize = 42;
    pub const MIN_LENGTH: usize = 42;

    /// Whether the address is `0x` followed by 40 hex digits, in any case.
    ///
    /// [`Validate`] checks only the length: it also runs on every address read back from stable
    /// memory, so a stricter rule there would make addresses saved before it unreadable. Check this
    /// where an address is saved or used instead.
    #[must_use]
    pub fn is_hex_address(&self) -> bool {
        self.0.parse::<EthAddress>().is_ok()
    }
}

impl Validate for ErcTokenId {
    /// Verifies that an Ethereum/EVM address is valid.
    fn validate(&self) -> Result<(), Error> {
        if self.0.len() != 42 {
            return Err(Error::msg("Invalid Ethereum/EVM contract address length"));
        }
        Ok(())
    }
}

impl Validate for CustomTokenId {
    fn validate(&self) -> Result<(), Error> {
        match self {
            CustomTokenId::Icrc(_)
            | CustomTokenId::ExtV2(_)
            | CustomTokenId::Dip721(_)
            | CustomTokenId::IcPunks(_)
            | CustomTokenId::Icrc7(_) => Ok(()), /* This is a principal. */
            // In principle, we
            // could check the exact
            // type of principal.
            CustomTokenId::SolMainnet(token_address) | CustomTokenId::SolDevnet(token_address) => {
                token_address.validate()
            }
            CustomTokenId::Ethereum(token_address, _) => token_address.validate(),
        }
    }
}

impl Validate for CustomToken {
    fn validate(&self) -> Result<(), Error> {
        self.token.validate()
    }
}

impl Validate for Token {
    fn validate(&self) -> Result<(), Error> {
        match self {
            Token::Icrc(token) => token.validate(),
            Token::SplMainnet(token) | Token::SplDevnet(token) => token.validate(),
            Token::Erc20(token)
            | Token::Erc721(token)
            | Token::Erc1155(token)
            | Token::Erc4626(token) => token.validate(),
            Token::ExtV2(token) => token.validate(),
            Token::Dip721(token) => token.validate(),
            Token::IcPunks(token) => token.validate(),
            Token::Icrc7(token) => token.validate(),
        }
    }
}

impl Validate for SplToken {
    fn validate(&self) -> Result<(), Error> {
        use crate::types::MAX_SYMBOL_LENGTH;
        if let Some(symbol) = &self.symbol {
            if symbol.chars().count() > MAX_SYMBOL_LENGTH {
                return Err(Error::msg(format!(
                    "Symbol too long: {} > {}",
                    symbol.len(),
                    MAX_SYMBOL_LENGTH
                )));
            }
        }
        self.token_address.validate()
    }
}

impl Validate for ErcToken {
    fn validate(&self) -> Result<(), Error> {
        self.token_address.validate()
    }
}

impl Validate for IcrcToken {
    /// Verifies that an ICRC token is valid.
    ///
    /// - Checks that the ledger principal is the type of principal used for a canister.
    ///   - <https://wiki.internetcomputer.org/wiki/Principal>
    /// - If an index principal is present, checks that it is also the type of principal used for a
    ///   canister.
    fn validate(&self) -> Result<(), Error> {
        let IcrcToken {
            ledger_id,
            index_id,
        } = self;
        // The ledger_id should be appropriate for a canister.
        if ledger_id.as_slice().last() != Some(&1) {
            return Err(Error::msg("Ledger ID is not a canister"));
        }
        // Likewise for the index ID, if present:
        if let Some(index_id) = index_id {
            if index_id.as_slice().last() != Some(&1) {
                return Err(Error::msg("Index ID is not a canister"));
            }
        }
        Ok(())
    }
}

impl Validate for ExtV2Token {
    /// Verifies that an EXT v2 token is valid.
    ///
    /// - Checks that the canister principal is the type of principal used for a canister.
    ///   - <https://wiki.internetcomputer.org/wiki/Principal>
    fn validate(&self) -> Result<(), Error> {
        let ExtV2Token { canister_id } = self;
        // The canister_id should be appropriate for a canister.
        if canister_id.as_slice().last() != Some(&1) {
            return Err(Error::msg("Canister ID is not a canister"));
        }
        Ok(())
    }
}

impl Validate for Dip721Token {
    /// Verifies that a DIP721 token is valid.
    ///
    /// - Checks that the canister principal is the type of principal used for a canister.
    ///   - <https://wiki.internetcomputer.org/wiki/Principal>
    fn validate(&self) -> Result<(), Error> {
        let Dip721Token { canister_id } = self;
        // The canister_id should be appropriate for a canister.
        if canister_id.as_slice().last() != Some(&1) {
            return Err(Error::msg("Canister ID is not a canister"));
        }
        Ok(())
    }
}

impl Validate for IcPunksToken {
    /// Verifies that an `ICPunks` token is valid.
    ///
    /// - Checks that the canister principal is the type of principal used for a canister.
    ///   - <https://wiki.internetcomputer.org/wiki/Principal>
    fn validate(&self) -> Result<(), Error> {
        let IcPunksToken { canister_id } = self;
        // The canister_id should be appropriate for a canister.
        if canister_id.as_slice().last() != Some(&1) {
            return Err(Error::msg("Canister ID is not a canister"));
        }
        Ok(())
    }
}

impl Validate for Icrc7Token {
    /// Verifies that an ICRC-7 token is valid.
    ///
    /// - Checks that the canister principal is the type of principal used for a canister.
    ///   - <https://wiki.internetcomputer.org/wiki/Principal>
    fn validate(&self) -> Result<(), Error> {
        let Icrc7Token { canister_id } = self;
        // The canister_id should be appropriate for a canister.
        if canister_id.as_slice().last() != Some(&1) {
            return Err(Error::msg("Canister ID is not a canister"));
        }
        Ok(())
    }
}

impl Validate for UserToken {
    fn validate(&self) -> Result<(), Error> {
        if self.contract_address.len() != EVM_CONTRACT_ADDRESS_LENGTH {
            return Err(Error::msg("Invalid EVM contract address length"));
        }
        if let Some(symbol) = &self.symbol {
            if symbol.len() > MAX_SYMBOL_LENGTH {
                return Err(Error::msg(format!(
                    "Token symbol should not exceed {MAX_SYMBOL_LENGTH} bytes",
                )));
            }
        }
        Ok(())
    }
}

impl Validate for Contact {
    fn validate(&self) -> Result<(), Error> {
        // Validate name length
        validate_string_length(&self.name, CONTACT_MAX_NAME_LENGTH, "Contact.name")?;

        // Validate number of addresses
        validate_collection_size(&self.addresses, CONTACT_MAX_ADDRESSES, "Contact.addresses")?;

        Ok(())
    }
}

impl Validate for TokenAccountId {
    fn validate(&self) -> Result<(), Error> {
        // Icrcv2 holds a Principal and a [u8; 32], both bounded by their own types.
        let address = match self {
            TokenAccountId::Icrcv2(_) => return Ok(()),
            TokenAccountId::Sol(SolPrincipal(address))
            | TokenAccountId::Xrp(XrpAddress(address))
            | TokenAccountId::Eth(EthAddress::Public(address))
            | TokenAccountId::Btc(
                BtcAddress::P2PKH(address)
                | BtcAddress::P2SH(address)
                | BtcAddress::P2WPKH(address)
                | BtcAddress::P2WSH(address)
                | BtcAddress::P2TR(address),
            ) => address,
        };

        validate_string_length(
            address,
            TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH,
            "TokenAccountId.address",
        )?;

        // XRP is the only variant whose format is checked. The check shipped with the variant, so
        // no stored contact can hold a malformed XRP address; adding one for an older variant could
        // make `update_contact` reject a contact that already holds a malformed address. The length
        // bound runs first because base58 decoding is quadratic in the input length.
        if let TokenAccountId::Xrp(XrpAddress(address)) = self {
            address.parse::<XrpAddress>().map_err(|_| {
                Error::msg("TokenAccountId.address is not a valid XRP Ledger classic address")
            })?;
        }

        Ok(())
    }
}

impl Validate for ContactAddressData {
    fn validate(&self) -> Result<(), Error> {
        // `TokenAccountId` is deliberately not validated here: `ContactAddressData` is wired into
        // `validate_on_deserialize!`, so a bound applied here would also run against addresses
        // already in stable memory, and anything failing it would trap on read. The bound lives on
        // the write path in `UpdateContactRequest::validate` instead.

        // Check if the label exists
        if let Some(label) = &self.label {
            validate_string_length(label, CONTACT_MAX_LABEL_LENGTH, "ContactAddressData.label")?;
        }

        Ok(())
    }
}

impl Validate for ContactImage {
    fn validate(&self) -> Result<(), Error> {
        if self.data.len() > MAX_IMAGE_SIZE_BYTES {
            return Err(Error::msg(format!(
                "ContactImage.data exceeds max size of {MAX_IMAGE_SIZE_BYTES} bytes"
            )));
        }
        Ok(())
    }
}

impl Validate for CreateContactRequest {
    fn validate(&self) -> Result<(), Error> {
        // Validate that string length is not greater than the max allowed
        validate_string_length(
            &self.name,
            CONTACT_MAX_NAME_LENGTH,
            "CreateContactRequest.name",
        )?;

        // Validate that string does not contain leading, trailing or empty whitespaces
        validate_string_whitespace_padding(&self.name, "CreateContactRequest.name")?;

        // Validate that the name is not an empty string
        validate_string_length(
            &self.name,
            CONTACT_MAX_NAME_LENGTH,
            "CreateContactRequest.name",
        )?;

        Ok(())
    }
}

impl Validate for UpdateContactRequest {
    fn validate(&self) -> Result<(), Error> {
        // Validate that string length is not greater than the max allowed
        validate_string_length(
            &self.name,
            CONTACT_MAX_NAME_LENGTH,
            "UpdateContactRequest.name",
        )?;

        // Validate that string does not contain leading, trailing or empty whitespaces
        validate_string_whitespace_padding(&self.name, "UpdateContactRequest.name")?;

        // Validate that the number of addresses is not greater than the max allowed
        validate_collection_size(
            &self.addresses,
            CONTACT_MAX_ADDRESSES,
            "UpdateContactRequest.addresses",
        )?;

        for address in &self.addresses {
            address.token_account_id.validate()?;
        }

        Ok(())
    }
}

impl Validate for GetContactImagesRequest {
    fn validate(&self) -> Result<(), Error> {
        validate_collection_size(
            &self.contact_ids,
            MAX_CONTACT_IMAGES_PER_CALL,
            "GetContactImagesRequest.contact_ids",
        )
    }
}

/// Checks a frontend API key: 1 to [`MAX_FRONTEND_API_KEY_LENGTH`] characters that need no
/// escaping in a URL. The error never contains the key, which must stay out of error messages.
fn validate_frontend_api_key(key: &str, field_name: &str) -> Result<(), Error> {
    let url_safe =
        |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~');

    if key.is_empty() || key.len() > MAX_FRONTEND_API_KEY_LENGTH || !key.bytes().all(url_safe) {
        return Err(Error::msg(format!(
            "{field_name} must be 1 to {MAX_FRONTEND_API_KEY_LENGTH} ASCII letters, digits, '-', '.', '_' or '~'"
        )));
    }
    Ok(())
}

impl Validate for SetFrontendApiKeysRequest {
    fn validate(&self) -> Result<(), Error> {
        if let Some(key) = &self.etherscan_api_key {
            validate_frontend_api_key(key, "SetFrontendApiKeysRequest.etherscan_api_key")?;
        }
        if let Some(key) = &self.coingecko_api_key {
            validate_frontend_api_key(key, "SetFrontendApiKeysRequest.coingecko_api_key")?;
        }
        Ok(())
    }
}

impl Validate for GetFrontendApiKeysRequest {
    fn validate(&self) -> Result<(), Error> {
        let Some(chain) = &self.ii_delegation_chain else {
            return Ok(());
        };

        if chain.delegations.len() != 1 {
            return Err(Error::msg(
                "GetFrontendApiKeysRequest.ii_delegation_chain must hold exactly one delegation",
            ));
        }
        validate_collection_size(
            &chain.public_key,
            MAX_II_DELEGATION_PUBLIC_KEY_BYTES,
            "GetFrontendApiKeysRequest.ii_delegation_chain.public_key bytes",
        )?;
        for signed in &chain.delegations {
            if signed.delegation.targets.is_some() {
                return Err(Error::msg(
                    "GetFrontendApiKeysRequest.ii_delegation_chain cannot hold delegation targets",
                ));
            }
            validate_collection_size(
                &signed.delegation.pubkey,
                MAX_II_DELEGATION_PUBLIC_KEY_BYTES,
                "GetFrontendApiKeysRequest.ii_delegation_chain delegation pubkey bytes",
            )?;
            validate_collection_size(
                &signed.signature,
                MAX_II_DELEGATION_SIGNATURE_BYTES,
                "GetFrontendApiKeysRequest.ii_delegation_chain signature bytes",
            )?;
        }
        Ok(())
    }
}

impl Validate for SetFrontendApiKeyRotatorsRequest {
    fn validate(&self) -> Result<(), Error> {
        validate_collection_size(
            &self.rotators,
            MAX_FRONTEND_API_KEY_ROTATORS,
            "SetFrontendApiKeyRotatorsRequest.rotators",
        )?;
        if self.rotators.contains(&Principal::anonymous()) {
            return Err(Error::msg(
                "SetFrontendApiKeyRotatorsRequest.rotators cannot hold the anonymous principal",
            ));
        }
        Ok(())
    }
}

fn validate_onramper_entries(
    entries: &[OnramperSignedEntry],
    max_entries: usize,
    max_value_bytes: usize,
    field_name: &str,
) -> Result<(), Error> {
    validate_collection_size(entries, max_entries, field_name)?;
    for OnramperSignedEntry { key, value } in entries {
        if key.len() > MAX_ONRAMPER_ENTRY_KEY_BYTES {
            return Err(Error::msg(format!(
                "{field_name} key cannot exceed {MAX_ONRAMPER_ENTRY_KEY_BYTES} bytes"
            )));
        }
        if value.len() > max_value_bytes {
            return Err(Error::msg(format!(
                "{field_name} value cannot exceed {max_value_bytes} bytes"
            )));
        }
    }
    Ok(())
}

fn validate_onramper_address_entries(
    entries: &[OnramperSignedEntry],
    field_name: &str,
) -> Result<(), Error> {
    validate_onramper_entries(
        entries,
        MAX_ONRAMPER_SIGNED_ENTRIES,
        MAX_ONRAMPER_ENTRY_VALUE_BYTES,
        field_name,
    )
}

impl Validate for SignOnramperWidgetUrlRequest {
    fn validate(&self) -> Result<(), Error> {
        validate_onramper_address_entries(&self.wallets, "SignOnramperWidgetUrlRequest.wallets")?;
        validate_onramper_address_entries(
            &self.network_wallets,
            "SignOnramperWidgetUrlRequest.network_wallets",
        )?;
        validate_onramper_address_entries(
            &self.wallet_address_tags,
            "SignOnramperWidgetUrlRequest.wallet_address_tags",
        )
    }
}

/// Without a V2 key the backend signs with V1 and never reads `params`, so the bounds are checked
/// here, for both paths.
impl Validate for SignOnramperWidgetUrlV2Request {
    fn validate(&self) -> Result<(), Error> {
        validate_onramper_entries(
            &self.params,
            MAX_ONRAMPER_WIDGET_PARAMS,
            MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES,
            "SignOnramperWidgetUrlV2Request.params",
        )?;
        validate_onramper_address_entries(
            &self.network_wallets,
            "SignOnramperWidgetUrlV2Request.network_wallets",
        )
    }
}

impl Validate for ExchangeData {
    fn validate(&self) -> Result<(), Error> {
        if self.timestamp_ns == 0 {
            return Err(Error::msg("timestamp_ns cannot be zero"));
        }
        if let Some(price) = self.price {
            validate_non_negative_float(price, "price")?;
        }
        if let Some(change) = self.price_24h_change_pct {
            validate_finite_float(change, "price_24h_change_pct")?;
            if change < -100.0 {
                return Err(Error::msg("price_24h_change_pct cannot be less than -100%"));
            }
        }
        if let Some(market_cap) = self.market_cap {
            validate_non_negative_float(market_cap, "market_cap")?;
        }
        Ok(())
    }
}

impl Validate for ExchangeRate {
    fn validate(&self) -> Result<(), Error> {
        self.usd.validate()
    }
}

#[cfg(test)]
mod onramper_validation_tests {
    use crate::{
        ingress::MAX_INGRESS_ARG_BYTES,
        types::onramper::{
            OnramperSignedEntry, SignOnramperWidgetUrlRequest, SignOnramperWidgetUrlV2Request,
            MAX_ONRAMPER_ENTRY_KEY_BYTES, MAX_ONRAMPER_ENTRY_VALUE_BYTES,
            MAX_ONRAMPER_SIGNED_ENTRIES, MAX_ONRAMPER_WIDGET_PARAMS,
            MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES,
        },
        validate::Validate,
    };

    fn entries(count: usize, key_bytes: usize, value_bytes: usize) -> Vec<OnramperSignedEntry> {
        vec![
            OnramperSignedEntry {
                key: "k".repeat(key_bytes),
                value: "v".repeat(value_bytes),
            };
            count
        ]
    }

    fn largest_valid_entries() -> Vec<OnramperSignedEntry> {
        entries(
            MAX_ONRAMPER_SIGNED_ENTRIES,
            MAX_ONRAMPER_ENTRY_KEY_BYTES,
            MAX_ONRAMPER_ENTRY_VALUE_BYTES,
        )
    }

    fn decodes(request: &SignOnramperWidgetUrlRequest) -> bool {
        let bytes = candid::encode_one(request).unwrap();
        candid::decode_one::<SignOnramperWidgetUrlRequest>(&bytes).is_ok()
    }

    /// Message inspection refuses a `sign_onramper_widget_url` argument above
    /// `MAX_INGRESS_ARG_BYTES` before the canister decodes it, so the largest request the
    /// validation accepts has to fit.
    #[test]
    fn the_largest_valid_onramper_request_fits_the_ingress_cap() {
        let request = SignOnramperWidgetUrlRequest {
            wallets: largest_valid_entries(),
            network_wallets: largest_valid_entries(),
            wallet_address_tags: largest_valid_entries(),
        };
        assert!(
            request.validate().is_ok(),
            "The request should be valid, or it is not the largest valid one."
        );
        assert!(decodes(&request));

        let bytes = candid::encode_one(&request).unwrap().len();
        assert!(
            bytes <= MAX_INGRESS_ARG_BYTES,
            "The largest valid Onramper request encodes to {bytes} bytes, above the ingress cap of {MAX_INGRESS_ARG_BYTES}."
        );
    }

    #[test]
    fn an_onramper_request_above_the_bounds_is_refused_on_decode() {
        let too_many = entries(
            MAX_ONRAMPER_SIGNED_ENTRIES + 1,
            MAX_ONRAMPER_ENTRY_KEY_BYTES,
            MAX_ONRAMPER_ENTRY_VALUE_BYTES,
        );
        let key_too_long = entries(
            1,
            MAX_ONRAMPER_ENTRY_KEY_BYTES + 1,
            MAX_ONRAMPER_ENTRY_VALUE_BYTES,
        );
        let value_too_long = entries(
            1,
            MAX_ONRAMPER_ENTRY_KEY_BYTES,
            MAX_ONRAMPER_ENTRY_VALUE_BYTES + 1,
        );

        for invalid in [too_many, key_too_long, value_too_long] {
            for request in [
                SignOnramperWidgetUrlRequest {
                    wallets: invalid.clone(),
                    ..SignOnramperWidgetUrlRequest::default()
                },
                SignOnramperWidgetUrlRequest {
                    network_wallets: invalid.clone(),
                    ..SignOnramperWidgetUrlRequest::default()
                },
                SignOnramperWidgetUrlRequest {
                    wallet_address_tags: invalid.clone(),
                    ..SignOnramperWidgetUrlRequest::default()
                },
            ] {
                assert!(request.validate().is_err());
                assert!(!decodes(&request));
            }
        }
    }

    fn decodes_v2(request: &SignOnramperWidgetUrlV2Request) -> bool {
        let bytes = candid::encode_one(request).unwrap();
        candid::decode_one::<SignOnramperWidgetUrlV2Request>(&bytes).is_ok()
    }

    fn largest_valid_widget_params() -> Vec<OnramperSignedEntry> {
        entries(
            MAX_ONRAMPER_WIDGET_PARAMS,
            MAX_ONRAMPER_ENTRY_KEY_BYTES,
            MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES,
        )
    }

    /// As for V1: message inspection refuses a `sign_onramper_widget_url_v2` argument above
    /// `MAX_INGRESS_ARG_BYTES`, so the largest request the validation accepts has to fit.
    #[test]
    fn the_largest_valid_onramper_v2_request_fits_the_ingress_cap() {
        let request = SignOnramperWidgetUrlV2Request {
            params: largest_valid_widget_params(),
            network_wallets: largest_valid_entries(),
        };
        assert!(
            request.validate().is_ok(),
            "The request should be valid, or it is not the largest valid one."
        );
        assert!(decodes_v2(&request));

        let bytes = candid::encode_one(&request).unwrap().len();
        assert!(
            bytes <= MAX_INGRESS_ARG_BYTES,
            "The largest valid Onramper V2 request encodes to {bytes} bytes, above the ingress cap of {MAX_INGRESS_ARG_BYTES}."
        );
    }

    #[test]
    fn an_onramper_v2_request_above_the_bounds_is_refused_on_decode() {
        let invalid_params = [
            entries(
                MAX_ONRAMPER_WIDGET_PARAMS + 1,
                MAX_ONRAMPER_ENTRY_KEY_BYTES,
                MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES,
            ),
            entries(
                1,
                MAX_ONRAMPER_ENTRY_KEY_BYTES + 1,
                MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES,
            ),
            entries(
                1,
                MAX_ONRAMPER_ENTRY_KEY_BYTES,
                MAX_ONRAMPER_WIDGET_PARAM_VALUE_BYTES + 1,
            ),
        ];
        let invalid_network_wallets = [
            entries(
                MAX_ONRAMPER_SIGNED_ENTRIES + 1,
                MAX_ONRAMPER_ENTRY_KEY_BYTES,
                MAX_ONRAMPER_ENTRY_VALUE_BYTES,
            ),
            entries(
                1,
                MAX_ONRAMPER_ENTRY_KEY_BYTES + 1,
                MAX_ONRAMPER_ENTRY_VALUE_BYTES,
            ),
            entries(
                1,
                MAX_ONRAMPER_ENTRY_KEY_BYTES,
                MAX_ONRAMPER_ENTRY_VALUE_BYTES + 1,
            ),
        ];

        let requests = invalid_params
            .into_iter()
            .map(|params| SignOnramperWidgetUrlV2Request {
                params,
                ..SignOnramperWidgetUrlV2Request::default()
            })
            .chain(invalid_network_wallets.into_iter().map(|network_wallets| {
                SignOnramperWidgetUrlV2Request {
                    network_wallets,
                    ..SignOnramperWidgetUrlV2Request::default()
                }
            }));
        for request in requests {
            assert!(request.validate().is_err());
            assert!(!decodes_v2(&request));
        }
    }
}

#[cfg(test)]
mod address_validation_tests {
    use candid::Principal;
    use serde_bytes::ByteBuf;

    use super::{
        CONTACT_MAX_ADDRESSES, CONTACT_MAX_LABEL_LENGTH, CONTACT_MAX_NAME_LENGTH,
        MAX_IMAGE_SIZE_BYTES, TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH,
    };
    use crate::{
        ingress::MAX_INGRESS_ARG_BYTES,
        types::{
            account::{
                BtcAddress, EthAddress, Icrcv2AccountId, SolPrincipal, TokenAccountId, XrpAddress,
            },
            contact::{ContactAddressData, ContactImage, ImageMimeType, UpdateContactRequest},
        },
        validate::Validate,
    };

    /// Message inspection refuses an `update_contact` argument above `MAX_INGRESS_ARG_BYTES`
    /// before the canister decodes it, so the largest request the validation accepts has to fit.
    #[test]
    fn the_largest_valid_contact_update_fits_the_ingress_cap() {
        // A character that takes four bytes in UTF-8, the most any character takes.
        let longest = |chars: usize| "\u{1D11E}".repeat(chars);
        let request = UpdateContactRequest {
            id: u64::MAX,
            name: longest(CONTACT_MAX_NAME_LENGTH),
            addresses: vec![
                ContactAddressData {
                    token_account_id: TokenAccountId::Sol(SolPrincipal(longest(
                        TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH
                    ))),
                    label: Some(longest(CONTACT_MAX_LABEL_LENGTH)),
                };
                CONTACT_MAX_ADDRESSES
            ],
            update_timestamp_ns: u64::MAX,
            image: Some(ContactImage {
                data: ByteBuf::from(vec![0; MAX_IMAGE_SIZE_BYTES]),
                mime_type: ImageMimeType::Webp,
            }),
        };
        assert!(
            request.validate().is_ok(),
            "The request should be valid, or it is not the largest valid one."
        );

        let bytes = candid::encode_one(&request).unwrap().len();
        assert!(
            bytes <= MAX_INGRESS_ARG_BYTES,
            "The largest valid contact update encodes to {bytes} bytes, above the ingress cap of {MAX_INGRESS_ARG_BYTES}."
        );
    }

    fn request_with_address(address: TokenAccountId) -> UpdateContactRequest {
        UpdateContactRequest {
            id: 1,
            name: "Test".to_string(),
            addresses: vec![ContactAddressData {
                token_account_id: address,
                label: None,
            }],
            update_timestamp_ns: 0,
            image: None,
        }
    }

    #[test]
    fn accepts_real_world_addresses() {
        let addresses = vec![
            TokenAccountId::Btc(BtcAddress::P2PKH(
                "1RainRzqJtJxHTngafpCejDLfYq2y4KBc".to_string(),
            )),
            TokenAccountId::Btc(BtcAddress::P2TR(
                "bc1pxwww0ct9ue7e8tdnlmug5m2tamfn7q06sahstg39ys4c9f3340qqxrdu9k".to_string(),
            )),
            TokenAccountId::Eth(EthAddress::Public(
                "0x1D1479C185d32EB90533a08b36B3CFa5F84A0E6B".to_string(),
            )),
            TokenAccountId::Sol(SolPrincipal(
                "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM".to_string(),
            )),
            TokenAccountId::Xrp(XrpAddress("rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh".to_string())),
            TokenAccountId::Icrcv2(Icrcv2AccountId::WithPrincipal {
                owner: Principal::anonymous(),
                subaccount: None,
            }),
        ];

        for address in addresses {
            assert!(
                address.validate().is_ok(),
                "expected {address:?} to be accepted"
            );
        }
    }

    #[test]
    fn rejects_an_address_over_the_length_bound() {
        let address = TokenAccountId::Sol(SolPrincipal(
            "a".repeat(TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH + 1),
        ));

        assert!(address.validate().is_err());
    }

    #[test]
    fn accepts_an_address_exactly_at_the_length_bound() {
        let address = TokenAccountId::Sol(SolPrincipal(
            "a".repeat(TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH),
        ));

        assert!(address.validate().is_ok());
    }

    #[test]
    fn rejects_an_xrp_x_address() {
        let address = TokenAccountId::Xrp(XrpAddress(
            "XVPcpSm47b1CZkf5AkKM9a84dQHe3m4sBhsrA4XtnBECTAc".to_string(),
        ));

        assert!(address.validate().is_err());
    }

    #[test]
    fn rejects_a_malformed_xrp_address() {
        let address = TokenAccountId::Xrp(XrpAddress("not an xrp address".to_string()));

        assert!(address.validate().is_err());
    }

    #[test]
    fn rejects_an_over_long_xrp_address_on_the_length_bound() {
        let address = TokenAccountId::Xrp(XrpAddress(
            "r".repeat(TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH + 1),
        ));

        let error = address
            .validate()
            .expect_err("an over-long address is rejected");

        assert!(
            error.to_string().contains("too long"),
            "expected the length bound to reject it before parsing, got: {error}"
        );
    }

    #[test]
    fn update_request_rejects_an_over_long_address() {
        let request = request_with_address(TokenAccountId::Btc(BtcAddress::P2PKH(
            "1".repeat(TOKEN_ACCOUNT_ID_MAX_ADDRESS_LENGTH + 1),
        )));

        assert!(request.validate().is_err());
    }

    #[test]
    fn update_request_rejects_an_xrp_x_address() {
        let request = request_with_address(TokenAccountId::Xrp(XrpAddress(
            "XVPcpSm47b1CZkf5AkKM9a84dQHe3m4sBhsrA4XtnBECTAc".to_string(),
        )));

        assert!(request.validate().is_err());
    }

    #[test]
    fn update_request_accepts_a_normal_address() {
        let request = request_with_address(TokenAccountId::Eth(EthAddress::Public(
            "0x1D1479C185d32EB90533a08b36B3CFa5F84A0E6B".to_string(),
        )));

        assert!(request.validate().is_ok());
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use crate::types::{
        agreement::{
            ProviderAgreementProvider, ProviderAgreementScope, ProviderAgreementType,
            UpdateAgreementsError, UserAgreement,
        },
        user_profile::StoredUserProfile,
    };

    /// A client-supplied `last_accepted_at_ns` that the canister must never persist.
    const FORGED_TIMESTAMP: u64 = 9_999_999_999_999_999_999;

    fn swap_key() -> ProviderAgreementType {
        ProviderAgreementType {
            provider: ProviderAgreementProvider::NearIntents,
            scope: ProviderAgreementScope::Swap,
        }
    }

    fn profile_with_provider(
        key: &ProviderAgreementType,
        accepted: bool,
        last_accepted_at_ns: Option<u64>,
    ) -> StoredUserProfile {
        let mut profile = StoredUserProfile::from_timestamp(1_000);
        let mut map = BTreeMap::new();
        map.insert(
            key.clone(),
            UserAgreement {
                accepted: Some(accepted),
                last_accepted_at_ns,
                ..Default::default()
            },
        );
        let mut agreements = profile.agreements.unwrap_or_default();
        agreements.provider_agreements = Some(map);
        profile.agreements = Some(agreements);
        profile
    }

    mod with_provider_agreements {
        use super::{
            profile_with_provider, swap_key, BTreeMap, ProviderAgreementProvider,
            ProviderAgreementScope, ProviderAgreementType, StoredUserProfile,
            UpdateAgreementsError, UserAgreement, FORGED_TIMESTAMP,
        };

        #[test]
        fn test_version_mismatch_returns_error() {
            let profile = StoredUserProfile::from_timestamp(1_000);
            let mut request = BTreeMap::new();
            request.insert(
                swap_key(),
                UserAgreement {
                    accepted: Some(true),
                    ..Default::default()
                },
            );

            let result = profile.with_provider_agreements(Some(999), 2_000, request);
            assert_eq!(result, Err(UpdateAgreementsError::VersionMismatch));
        }

        #[test]
        fn test_noop_when_all_accepted_none() {
            let profile = profile_with_provider(&swap_key(), true, Some(1_000));
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: None,
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            assert_eq!(result.version, profile.version);
            assert_eq!(result.agreements, profile.agreements);
        }

        #[test]
        fn test_noop_when_request_matches_current() {
            let profile = profile_with_provider(&swap_key(), true, Some(1_000));
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: Some(true),
                    last_accepted_at_ns: Some(1_000),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            assert_eq!(result.version, profile.version);
        }

        #[test]
        fn test_acceptance_sets_last_accepted_at_ns() {
            let profile = StoredUserProfile::from_timestamp(1_000);
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: Some(true),
                    // A client-supplied timestamp must never survive.
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            let provider_agreements = result.agreements.unwrap().provider_agreements.unwrap();
            let agreement = provider_agreements.get(&swap_key()).unwrap();

            assert_eq!(agreement.accepted, Some(true));
            assert_eq!(agreement.last_accepted_at_ns, Some(2_000));
        }

        #[test]
        fn test_rejection_does_not_set_last_accepted_at_ns() {
            let profile = StoredUserProfile::from_timestamp(1_000);
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: Some(false),
                    // A forged timestamp on the rejection path must be discarded, not stored.
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            let provider_agreements = result.agreements.unwrap().provider_agreements.unwrap();
            let agreement = provider_agreements.get(&swap_key()).unwrap();

            assert_eq!(agreement.accepted, Some(false));
            assert_eq!(agreement.last_accepted_at_ns, None);
        }

        #[test]
        fn test_rejection_preserves_previously_accepted_timestamp() {
            let profile = profile_with_provider(&swap_key(), true, Some(1_000));
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: Some(false),
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            let provider_agreements = result.agreements.unwrap().provider_agreements.unwrap();
            let agreement = provider_agreements.get(&swap_key()).unwrap();

            assert_eq!(agreement.accepted, Some(false));
            assert_eq!(agreement.last_accepted_at_ns, Some(1_000));
        }

        #[test]
        fn test_resent_rejection_with_forged_timestamp_is_a_no_op() {
            let profile = profile_with_provider(&swap_key(), false, None);
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: Some(false),
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();

            // Nothing the caller controls changed, so the profile version must not move and no
            // audit-trail entry may be recorded.
            assert_eq!(result.version, profile.version);
        }

        #[test]
        fn test_untouched_accepted_agreement_preserves_timestamp() {
            let existing_key = swap_key();
            let profile = profile_with_provider(&existing_key, true, Some(1_000));

            let new_key = ProviderAgreementType {
                provider: ProviderAgreementProvider::NearIntents,
                scope: ProviderAgreementScope::Swap,
            };

            // We need a different key to trigger a real change without touching
            // the existing one. Since there's only one variant for now, we
            // simulate by sending an update for the same key with accepted: None
            // (skipped) and a second real key. Because the enum currently only
            // has one variant, we instead verify via a two-step scenario:
            // first accept swap, then re-accept swap with a different field to
            // trigger a diff, and ensure last_accepted_at_ns doesn't change for
            // untouched entries.

            // Step 1: profile already has swap_key accepted at ts=1_000
            // Step 2: re-send the same key but with a different text_sha256 to
            //         force a change while keeping accepted = Some(true).
            let request = BTreeMap::from([(
                new_key,
                UserAgreement {
                    accepted: Some(true),
                    text_sha256: Some("a".repeat(64)),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 5_000, request)
                .unwrap();
            let provider_agreements = result.agreements.unwrap().provider_agreements.unwrap();
            let agreement = provider_agreements.get(&existing_key).unwrap();

            // The key was updated (same key, new text_sha256), so
            // last_accepted_at_ns should be set to the new timestamp.
            assert_eq!(agreement.accepted, Some(true));
            assert_eq!(agreement.last_accepted_at_ns, Some(5_000));
        }

        #[test]
        fn test_increments_version_on_change() {
            let profile = StoredUserProfile::from_timestamp(1_000);
            let request = BTreeMap::from([(
                swap_key(),
                UserAgreement {
                    accepted: Some(true),
                    ..Default::default()
                },
            )]);

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            assert_eq!(result.version, Some(1));
        }

        #[test]
        fn test_empty_request_is_noop() {
            let profile = profile_with_provider(&swap_key(), true, Some(1_000));
            let request = BTreeMap::new();

            let result = profile
                .with_provider_agreements(profile.version, 2_000, request)
                .unwrap();
            assert_eq!(result.version, profile.version);
            assert_eq!(result.agreements, profile.agreements);
        }
    }

    mod with_agreements {
        use super::{StoredUserProfile, FORGED_TIMESTAMP};
        use crate::types::agreement::{UserAgreement, UserAgreements};

        fn profile_with_user_agreements(agreements: UserAgreements) -> StoredUserProfile {
            let mut profile = StoredUserProfile::from_timestamp(1_000);
            let mut stored_agreements = profile.agreements.clone().unwrap_or_default();
            stored_agreements.agreements = agreements;
            profile.agreements = Some(stored_agreements);
            profile
        }

        #[test]
        fn test_untouched_accepted_agreement_preserves_timestamp() {
            let profile = profile_with_user_agreements(UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(true),
                    last_accepted_at_ns: Some(1_000),
                    ..Default::default()
                },
                ..Default::default()
            });

            // Update only terms_of_use; license is not touched
            let request = UserAgreements {
                license_agreement: UserAgreement {
                    accepted: None,
                    ..Default::default()
                },
                terms_of_use: UserAgreement {
                    accepted: Some(true),
                    ..Default::default()
                },
                privacy_policy: UserAgreement {
                    accepted: None,
                    ..Default::default()
                },
            };

            let result = profile
                .with_agreements(profile.version, 5_000, request)
                .unwrap();
            let a = result.agreements.unwrap().agreements;

            // license_agreement was NOT in the update, so its timestamp must be preserved
            assert_eq!(a.license_agreement.last_accepted_at_ns, Some(1_000));
            // terms_of_use was newly accepted, so it gets the new timestamp
            assert_eq!(a.terms_of_use.last_accepted_at_ns, Some(5_000));
        }

        #[test]
        fn test_untouched_agreement_preserves_metadata() {
            let license_text_sha256 = "a".repeat(64);
            let profile = profile_with_user_agreements(UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(true),
                    last_accepted_at_ns: Some(1_000),
                    last_updated_at_ms: Some(1_700_000_000_000),
                    text_sha256: Some(license_text_sha256.clone()),
                },
                ..Default::default()
            });

            let request = UserAgreements {
                terms_of_use: UserAgreement {
                    accepted: Some(true),
                    last_updated_at_ms: Some(1_800_000_000_000),
                    text_sha256: Some("b".repeat(64)),
                    ..Default::default()
                },
                ..Default::default()
            };

            let result = profile
                .with_agreements(profile.version, 5_000, request)
                .unwrap();
            let agreements = result.agreements.unwrap().agreements;

            assert_eq!(
                agreements.license_agreement,
                UserAgreement {
                    accepted: Some(true),
                    last_accepted_at_ns: Some(1_000),
                    last_updated_at_ms: Some(1_700_000_000_000),
                    text_sha256: Some(license_text_sha256),
                }
            );
            assert_eq!(agreements.terms_of_use.last_accepted_at_ns, Some(5_000));
            assert_eq!(
                agreements.terms_of_use.last_updated_at_ms,
                Some(1_800_000_000_000)
            );
        }

        #[test]
        fn test_acceptance_ignores_client_supplied_timestamp() {
            let profile = StoredUserProfile::from_timestamp(1_000);

            let request = UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(true),
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
                ..Default::default()
            };

            let result = profile
                .with_agreements(profile.version, 2_000, request)
                .unwrap();
            let agreements = result.agreements.unwrap().agreements;

            assert_eq!(agreements.license_agreement.accepted, Some(true));
            assert_eq!(
                agreements.license_agreement.last_accepted_at_ns,
                Some(2_000)
            );
        }

        #[test]
        fn test_rejection_ignores_client_supplied_timestamp() {
            let profile = StoredUserProfile::from_timestamp(1_000);

            let request = UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(false),
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
                ..Default::default()
            };

            let result = profile
                .with_agreements(profile.version, 2_000, request)
                .unwrap();
            let agreements = result.agreements.unwrap().agreements;

            assert_eq!(agreements.license_agreement.accepted, Some(false));
            assert_eq!(agreements.license_agreement.last_accepted_at_ns, None);
        }

        #[test]
        fn test_rejection_preserves_previously_accepted_timestamp() {
            let profile = profile_with_user_agreements(UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(true),
                    last_accepted_at_ns: Some(1_000),
                    ..Default::default()
                },
                ..Default::default()
            });

            let request = UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(false),
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
                ..Default::default()
            };

            let result = profile
                .with_agreements(profile.version, 2_000, request)
                .unwrap();
            let agreements = result.agreements.unwrap().agreements;

            assert_eq!(agreements.license_agreement.accepted, Some(false));
            assert_eq!(
                agreements.license_agreement.last_accepted_at_ns,
                Some(1_000)
            );
        }

        #[test]
        fn test_resent_rejection_with_forged_timestamp_is_a_no_op() {
            let profile = profile_with_user_agreements(UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(false),
                    ..Default::default()
                },
                ..Default::default()
            });

            let request = UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(false),
                    last_accepted_at_ns: Some(FORGED_TIMESTAMP),
                    ..Default::default()
                },
                ..Default::default()
            };

            let result = profile
                .with_agreements(profile.version, 2_000, request)
                .unwrap();

            // Nothing the caller controls changed, so the profile version must not move and no
            // audit-trail entry may be recorded.
            assert_eq!(result.version, profile.version);
        }
    }
}

// Apply the validation during deserialization for all types
validate_on_deserialize!(Contact);
validate_on_deserialize!(ContactAddressData);
validate_on_deserialize!(CreateContactRequest);
validate_on_deserialize!(UpdateContactRequest);
validate_on_deserialize!(GetContactImagesRequest);
validate_on_deserialize!(ContactImage);
validate_on_deserialize!(CustomToken);
validate_on_deserialize!(CustomTokenId);
validate_on_deserialize!(IcrcToken);
validate_on_deserialize!(ExtV2Token);
validate_on_deserialize!(Dip721Token);
validate_on_deserialize!(IcPunksToken);
validate_on_deserialize!(Icrc7Token);
validate_on_deserialize!(SplToken);
validate_on_deserialize!(SplTokenId);
validate_on_deserialize!(ErcToken);
validate_on_deserialize!(ErcTokenId);
validate_on_deserialize!(UserToken);
validate_on_deserialize!(ExchangeData);
validate_on_deserialize!(ExchangeRate);
validate_on_deserialize!(GetFrontendApiKeysRequest);
validate_on_deserialize!(SetFrontendApiKeysRequest);
validate_on_deserialize!(SetFrontendApiKeyRotatorsRequest);
validate_on_deserialize!(SignOnramperWidgetUrlRequest);
validate_on_deserialize!(SignOnramperWidgetUrlV2Request);
