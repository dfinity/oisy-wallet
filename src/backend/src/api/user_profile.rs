use ic_cdk::{api::msg_caller, query, update};
use shared::types::{
    agreement::{
        GetAgreementHistoryError, UpdateAgreementsError, UpdateProviderAgreementsRequest,
        UpdateUserAgreementsRequest,
    },
    dapp::{AddDappSettingsError, AddHiddenDappIdRequest},
    experimental_feature::UpdateExperimentalFeaturesSettingsRequest,
    network::{SaveNetworksSettingsRequest, SetShowTestnetsRequest},
    notification::{AddDismissedNotificationError, AddDismissedNotificationRequest},
    result_types::{
        AddUserDismissedNotificationResult, AddUserHiddenDappIdResult, CreateUserProfileResult,
        GetAgreementHistoryResult, GetUserProfileResult, SetUserShowTestnetsResult,
        UpdateExperimentalFeaturesSettingsResult, UpdateProviderAgreementsResult,
        UpdateTransactionFilterSettingsResult, UpdateUserAgreementsResult,
        UpdateUserNetworkSettingsResult,
    },
    transaction_settings::UpdateTransactionFilterSettingsRequest,
    user_profile::{CreateUserProfileError, HasUserProfileResponse, UserProfile},
};

use crate::{
    state::{self, mutate_state, read_state},
    types::StoredPrincipal,
    user_profile::{model::UserProfileModel, service},
    utils::{
        guards::{
            argument_fits, called_as_query, caller_is_controller, caller_is_not_anonymous,
            caller_is_registered_user,
        },
        rate_limiter::{
            self, UPDATE_PROVIDER_AGREEMENTS_RATE_LIMITER, UPDATE_USER_AGREEMENTS_RATE_LIMITER,
        },
    },
};

/// Updates the user's preference to enable (or disable) networks in the interface, merging with any
/// existing settings.
///
/// # Returns
/// - Returns `Ok(())` if the network settings were updated successfully, or if they were already
///   set to the same value.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, or the user profile version is not up-to-date.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn update_user_network_settings(
    request: SaveNetworksSettingsRequest,
) -> UpdateUserNetworkSettingsResult {
    let user_principal = msg_caller();
    let stored_principal = StoredPrincipal(user_principal);

    mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        service::update_network_settings(
            stored_principal,
            request.current_user_version,
            request.networks,
            &mut user_profile_model,
        )
    })
    .into()
}

/// Sets the user's preference to show (or hide) testnets in the interface.
///
/// # Returns
/// - Returns `Ok(())` if the testnets setting was saved successfully, or if it was already set to
///   the same value.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, or the user profile version is not up-to-date.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn set_user_show_testnets(request: SetShowTestnetsRequest) -> SetUserShowTestnetsResult {
    let user_principal = msg_caller();
    let stored_principal = StoredPrincipal(user_principal);

    mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        service::set_show_testnets(
            stored_principal,
            request.current_user_version,
            request.show_testnets,
            &mut user_profile_model,
        )
    })
    .into()
}

/// Adds a dApp ID to the user's list of dApps that are not shown in the carousel.
///
/// # Arguments
/// * `request` - The request to add a hidden dApp ID.
///
/// # Returns
/// - Returns `Ok(())` if the dApp ID was added successfully, or if it was already in the list.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, or the user profile version is not up-to-date.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn add_user_hidden_dapp_id(request: AddHiddenDappIdRequest) -> AddUserHiddenDappIdResult {
    fn inner(request: AddHiddenDappIdRequest) -> Result<(), AddDappSettingsError> {
        request.check()?;
        let user_principal = msg_caller();
        let stored_principal = StoredPrincipal(user_principal);

        mutate_state(|s| {
            let mut user_profile_model =
                UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
            service::add_hidden_dapp_id(
                stored_principal,
                request.current_user_version,
                request.dapp_id,
                &mut user_profile_model,
            )
        })
    }
    inner(request).into()
}

/// Adds one or more dismissed notifications to the user's profile.
///
/// # Arguments
/// * `request` - The request containing the typed notifications to dismiss.
///
/// # Returns
/// - Returns `Ok(())` if the notifications were added successfully, or if they were all already
///   present.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, the user profile version is not up-to-date,
///   the batch is too large, or a qualifier is too long.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn add_user_dismissed_notification(
    request: AddDismissedNotificationRequest,
) -> AddUserDismissedNotificationResult {
    fn inner(
        request: AddDismissedNotificationRequest,
    ) -> Result<(), AddDismissedNotificationError> {
        request.check()?;
        let user_principal = msg_caller();
        let stored_principal = StoredPrincipal(user_principal);

        mutate_state(|s| {
            let mut user_profile_model =
                UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
            service::add_dismissed_notifications(
                stored_principal,
                request.current_user_version,
                request.notifications,
                &mut user_profile_model,
            )
        })
    }
    inner(request).into()
}

/// Updates the user's agreements, merging with any existing ones, and records an audit-trail entry
/// for every agreement that was actually changed.
///
/// Only fields where `accepted` is `Some(_)` are applied. If `Some(true)`, `last_accepted_at_ns` is
/// set to `now`.
///
/// # Returns
/// - Returns `Ok(())` if the agreements were saved successfully, or if they were already set to the
///   same value.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, the user profile version is not up-to-date,
///   the caller made too many calls in the last minute, or the change would take the agreement
///   history past `MAX_AGREEMENT_HISTORY_ENTRIES_PER_USER` entries.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn update_user_agreements(request: UpdateUserAgreementsRequest) -> UpdateUserAgreementsResult {
    if let Err(e) =
        UPDATE_USER_AGREEMENTS_RATE_LIMITER.with(rate_limiter::RateLimiter::check_caller)
    {
        return Err(UpdateAgreementsError::RateLimited(e)).into();
    }

    let UpdateUserAgreementsRequest {
        current_user_version,
        agreements,
    } = request;
    let stored_principal = StoredPrincipal(msg_caller());

    mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        service::update_agreements(
            stored_principal,
            current_user_version,
            &agreements,
            &mut user_profile_model,
            &mut s.agreement_history,
        )
    })
    .into()
}

/// Updates the user's provider agreements, merging with any existing ones, and records an
/// audit-trail entry for every provider agreement that was actually changed.
///
/// Only entries where `accepted` is `Some(_)` are applied. If `Some(true)`,
/// `last_accepted_at_ns` is set to `now`.
///
/// # Returns
/// - Returns `Ok(())` if the provider agreements were saved successfully, or if they were already
///   set to the same value.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, the user profile version is not up-to-date,
///   the caller made too many calls in the last minute, or the change would take the agreement
///   history past `MAX_AGREEMENT_HISTORY_ENTRIES_PER_USER` entries.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn update_provider_agreements(
    request: UpdateProviderAgreementsRequest,
) -> UpdateProviderAgreementsResult {
    if let Err(e) =
        UPDATE_PROVIDER_AGREEMENTS_RATE_LIMITER.with(rate_limiter::RateLimiter::check_caller)
    {
        return Err(UpdateAgreementsError::RateLimited(e)).into();
    }

    let UpdateProviderAgreementsRequest {
        current_user_version,
        provider_agreements,
    } = request;
    let stored_principal = StoredPrincipal(msg_caller());

    mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        service::update_provider_agreements(
            stored_principal,
            current_user_version,
            &provider_agreements,
            &mut user_profile_model,
            &mut s.agreement_history,
        )
    })
    .into()
}

/// Returns the full agreement consent/rejection history for the caller.
///
/// # Returns
/// - `Ok(Vec<AgreementHistoryEntry>)` — the chronological audit trail.
///
/// Refuses update calls (see [`called_as_query`]): nothing reads it certified.
///
/// # Errors
/// - `Err(UserNotFound)` if no history exists and the user has no profile.
#[query(guard = "called_as_query", guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_user_agreement_history() -> GetAgreementHistoryResult {
    let stored_principal = StoredPrincipal(msg_caller());

    read_state(|s| {
        if !s.user_profile_updated.contains_key(&stored_principal) {
            return Err(GetAgreementHistoryError::UserNotFound);
        }
        Ok(s.agreement_history
            .get(&stored_principal)
            .unwrap_or_default()
            .0)
    })
    .into()
}

/// Updates the user's preference to enable (or disable) experimental features in the interface,
/// merging with any existing entries.
///
/// # Returns
/// - Returns `Ok(())` if the experimental features were updated successfully, or if they were
///   already set to the same value.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, or the user profile version is not up-to-date.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn update_user_experimental_feature_settings(
    request: UpdateExperimentalFeaturesSettingsRequest,
) -> UpdateExperimentalFeaturesSettingsResult {
    let user_principal = msg_caller();
    let stored_principal = StoredPrincipal(user_principal);

    mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        service::update_experimental_feature_settings(
            stored_principal,
            request.current_user_version,
            request.experimental_features,
            &mut user_profile_model,
        )
    })
    .into()
}

/// Updates the user's transaction filter settings.
///
/// # Returns
/// - Returns `Ok(())` if the transaction filter settings were updated successfully, or if they were
///   already set to the same value.
///
/// # Errors
/// - Returns `Err` if the user profile is not found, or the user profile version is not up-to-date.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn update_user_transaction_filter_settings(
    request: UpdateTransactionFilterSettingsRequest,
) -> UpdateTransactionFilterSettingsResult {
    let user_principal = msg_caller();
    let stored_principal = StoredPrincipal(user_principal);

    mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        service::update_transaction_filter_settings(
            stored_principal,
            request.current_user_version,
            request.filter,
            &mut user_profile_model,
        )
    })
    .into()
}

/// It creates a new user profile for the caller.
/// If the user has already a profile, it will return that profile.
///
/// # Errors
/// - Returns `Err(SignupsClosed)` when sign-ups of new users are disabled on the backend and the
///   caller does not already have a profile. Existing users are unaffected and still receive
///   `Ok(profile)` for idempotent calls.
#[update(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn create_user_profile() -> CreateUserProfileResult {
    let stored_principal = StoredPrincipal(msg_caller());

    if !state::read_new_user_signups_allowed() && !service::has_user_profile(stored_principal) {
        return Err(CreateUserProfileError::SignupsClosed).into();
    }

    let user_profile: UserProfile = mutate_state(|s| {
        let mut user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        let stored_user = service::create_profile(stored_principal, &mut user_profile_model);

        UserProfile::from(&stored_user)
    });

    Ok::<UserProfile, CreateUserProfileError>(user_profile).into()
}

/// Returns whether sign-ups of new users are currently allowed.
///
/// Exposed as an unauthenticated query so the landing page can display an info banner before the
/// user signs in.
#[query(guard = "argument_fits")]
#[must_use]
pub fn new_user_signups_allowed() -> bool {
    state::read_new_user_signups_allowed()
}

/// Toggles whether sign-ups of new users are allowed. Restricted to canister controllers.
///
/// When disabled, `create_user_profile` rejects callers that do not already have a profile with
/// `CreateUserProfileError::SignupsClosed`. Existing users are unaffected. All other `Config`
/// fields are preserved.
#[update(guard = "caller_is_controller")]
pub fn set_new_user_signups_allowed(allowed: bool) {
    state::set_new_user_signups_allowed(allowed);
}

/// Returns the caller's user profile.
///
/// # Errors
/// Errors are enumerated by: `GetUserProfileError`.
///
/// # Panics
/// - If the caller is anonymous.  See: `may_read_user_data`.
#[query(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_user_profile() -> GetUserProfileResult {
    let stored_principal = StoredPrincipal(msg_caller());

    mutate_state(|s| {
        let user_profile_model =
            UserProfileModel::new(&mut s.user_profile, &mut s.user_profile_updated);
        match service::find_profile(stored_principal, &user_profile_model) {
            Ok(stored_user) => Ok(UserProfile::from(&stored_user)),
            Err(err) => Err(err),
        }
    })
    .into()
}

/// Checks if the caller has an associated user profile.
///
/// # Returns
/// - `Ok(true)` if a user profile exists for the caller.
/// - `Ok(false)` if no user profile exists for the caller.
///
/// Refuses update calls (see [`called_as_query`]): nothing reads it certified.
///
/// # Errors
/// Does not return any error
#[query(guard = "called_as_query", guard = "caller_is_not_anonymous")]
#[must_use]
pub fn has_user_profile() -> HasUserProfileResponse {
    let stored_principal = StoredPrincipal(msg_caller());

    // candid does not support to directly return a bool
    HasUserProfileResponse {
        has_user_profile: service::has_user_profile(stored_principal),
    }
}
