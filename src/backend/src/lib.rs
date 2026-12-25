#![warn(clippy::wildcard_imports)]

use candid::Principal;
use ic_cdk::{
    api::{accept_message, msg_arg_data, msg_caller, msg_method_name},
    export_candid, init, inspect_message, post_upgrade,
};
use ic_cdk_management_canister_outcalls::{HttpRequestResult, TransformArgs};
use serde_bytes::ByteBuf;
use shared::{
    http::{HttpRequest, HttpResponse},
    std_canister_status,
    types::{
        active_user_transaction::{
            CreateActiveUserTransactionRequest, UpdateActiveUserTransactionRequest,
        },
        agreement::{UpdateProviderAgreementsRequest, UpdateUserAgreementsRequest},
        api_keys::ApiKeys,
        backend_config::{Arg, Config},
        bitcoin::{
            BtcAddPendingTransactionRequest, BtcBroadcastTransactionRequest, BtcGetBalanceRequest,
            BtcGetFeePercentilesRequest, BtcGetPendingTransactionsRequest,
            BtcGetSpendableUtxosRequest,
        },
        contact::{CreateContactRequest, GetContactImagesRequest, UpdateContactRequest},
        custom_token::CustomToken,
        dapp::AddHiddenDappIdRequest,
        delegation::IIDelegationChain,
        exchange::ExchangeRate,
        experimental_feature::UpdateExperimentalFeaturesSettingsRequest,
        frontend_api_keys::{
            GetFrontendApiKeysRequest, SetFrontendApiKeyRotatorsRequest, SetFrontendApiKeysRequest,
        },
        network::{SaveNetworksSettingsRequest, SetShowTestnetsRequest},
        notification::AddDismissedNotificationRequest,
        onramper::{SignOnramperWidgetUrlRequest, SignOnramperWidgetUrlV2Request},
        personal_note::{DeletePersonalNoteRequest, SetPersonalNoteRequest},
        personal_note_share::CreatePersonalNoteShareRequest,
        result_types::{
            ActiveUserTransactionResult, AddUserDismissedNotificationResult,
            AddUserHiddenDappIdResult, AllowSigningResult, BtcAddPendingTransactionResult,
            BtcBroadcastTransactionResult, BtcGetBalanceResult, BtcGetFeePercentilesResult,
            BtcGetPendingTransactionsResult, BtcGetSpendableUtxosResult, CancelTipResult,
            ClaimTipResult, ConsumePersonalNoteShareResult, CreateContactResult,
            CreatePersonalNoteShareResult, CreateTipResult, CreateUserProfileResult,
            DeleteActiveUserTransactionResult, DeleteContactResult, DeletePersonalNoteResult,
            GetActiveUserTransactionsResult, GetAgreementHistoryResult, GetAllowedCyclesResult,
            GetContactImagesResult, GetContactResult, GetContactsPageResult, GetContactsResult,
            GetFrontendApiKeysResult, GetMyTipsResult, GetPersonalNoteShareResult,
            GetPersonalNoteSharesCountResult, GetPersonalNotesCountResult, GetPersonalNotesResult,
            GetTipDetailsResult, GetTipResult, GetTipSecretResult, GetUserProfileResult,
            GetUserTransactionsResult, MarkActiveUserTransactionsSeenResult,
            PersonalNotesVetkeyResult, SaveUserTransactionsResult,
            SetExchangeRateOutcallNodesResult, SetExchangeRatePriceToleranceResult,
            SetFrontendApiKeysResult, SetOnramperSigningKeyResult, SetPersonalNoteResult,
            SetTipSecretResult, SetUserShowTestnetsResult, SignOnramperWidgetUrlResult,
            SignOnramperWidgetUrlV2Result, TipVetkeyResult, UpdateContactResult,
            UpdateExperimentalFeaturesSettingsResult, UpdateProviderAgreementsResult,
            UpdateTransactionFilterSettingsResult, UpdateUserAgreementsResult,
            UpdateUserNetworkSettingsResult,
        },
        signer::{
            topup::{TopUpCyclesLedgerRequest, TopUpCyclesLedgerResult},
            AllowSigningRequest,
        },
        tip::{CreateTipRequest, SetTipSecretRequest, TipClaimRequest},
        token_id::TokenId,
        transaction_settings::UpdateTransactionFilterSettingsRequest,
        user_profile::HasUserProfileResponse,
        user_transaction::{GetUserTransactionsRequest, SaveUserTransactionsRequest},
        Stats, Timestamp,
    },
};

use crate::state::{ensure_personal_notes, read_state, set_config};

mod active_user_transactions;
mod api;
mod bitcoin;
mod contacts;
mod delegation;
mod exchange;
mod onramper;
mod personal_notes;
mod signer;
mod state;
mod status;
mod tips;
mod token;
mod transactions;
mod types;
mod user_profile;
mod utils;

#[cfg(feature = "canbench-rs")]
mod benchmark;

#[init]
pub fn init(arg: Arg) {
    match arg {
        Arg::Init(arg) => set_config(arg),
        Arg::Upgrade => ic_cdk::trap("upgrade args in init"),
    }

    // Initialize the Bitcoin fee percentiles cache
    bitcoin::api::init_fee_percentiles_cache();

    utils::housekeeping::start_periodic_housekeeping_timers();

    exchange::start_exchange_rate_timer();
}

/// Post-upgrade handler.
///
/// # Panics
/// - If the config is not initialized, which should not happen during an upgrade.  Maybe this is a
///   new installation?
#[post_upgrade]
pub fn post_upgrade(arg: Option<Arg>) {
    match arg {
        Some(Arg::Init(arg)) => set_config(arg),
        _ => {
            read_state(|s| {
                let _ = s.config.get().as_ref().expect(
                    "config is not initialized: reinstall the canister instead of upgrading",
                );
            });
        }
    }

    // TODO: remove once every canister has been upgraded past the release that ships it; see
    // `state::token_id_keys`. Runs before the timers that write to these stores are started.
    state::token_id_keys::clear_stores_with_candid_token_id_keys();

    // Attach the personal-notes store eagerly so `stats()` (a query, which
    // cannot run the lazy init) reports the persisted count after an upgrade.
    // Fresh installs (`init`) stay lazy to avoid allocating its memory regions
    // in canisters that never use notes.
    ensure_personal_notes();

    // Initialize the Bitcoin fee percentiles cache
    bitcoin::api::init_fee_percentiles_cache();

    utils::housekeeping::start_periodic_housekeeping_timers();

    exchange::start_exchange_rate_timer();

    // TODO: remove once every canister has been upgraded past the release that ships it; see
    // `contacts::migration`.
    contacts::start_inline_image_migration();

    // TODO: remove only after every upgraded canister has logged cleanup completion; see
    // `contacts::size_cleanup`.
    contacts::start_size_cleanup();

    // TODO: remove once every canister has been upgraded past the release that ships it; see
    // `user_profile::migration`.
    user_profile::start_long_qualifier_cleanup();

    // TODO: remove only after every upgraded canister has logged cleanup completion; see
    // `token::migration`.
    token::start_external_content_source_url_cleanup();
}

/// Refuses, before the canister pays for it, an ingress message from the anonymous principal to a
/// guarded method or with an argument above the cap; see [`shared::ingress`].
#[inspect_message]
fn inspect_message() {
    if shared::ingress::accepts_ingress(&msg_method_name(), msg_caller(), msg_arg_data().len()) {
        accept_message();
    }
}

export_candid!();

#[cfg(test)]
mod tests {
    use std::{
        collections::{BTreeMap, BTreeSet},
        path::{Path, PathBuf},
    };

    use candid_parser::utils::{service_compatible, CandidSource};
    use shared::ingress::{ANONYMOUS_METHODS, QUERY_ONLY_METHODS};

    /// Every Rust source file under `dir`.
    fn rust_sources(dir: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(rust_sources(&path));
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                files.push(path);
            }
        }
        files
    }

    /// The name of the function a source line declares, if it declares one.
    fn declared_fn(line: &str) -> Option<&str> {
        let line = line.strip_prefix("pub ").unwrap_or(line);
        let line = line.strip_prefix("async ").unwrap_or(line);
        line.strip_prefix("fn ")?.split('(').next()
    }

    /// The guards each endpoint names in its attribute, by endpoint, read from the sources so that
    /// a guard added or removed without updating the checks below fails here rather than in
    /// production.
    fn endpoint_guards() -> BTreeMap<String, Vec<String>> {
        let mut endpoints = BTreeMap::new();
        for path in rust_sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src")) {
            let source = std::fs::read_to_string(&path).unwrap();
            let mut guards = None;
            for line in source.lines().map(str::trim) {
                if line.starts_with("#[update") || line.starts_with("#[query") {
                    let names: Vec<String> = line
                        .split("guard = \"")
                        .skip(1)
                        .filter_map(|rest| rest.split('"').next())
                        .map(ToString::to_string)
                        .collect();
                    guards = Some(names);
                } else if let Some(name) = declared_fn(line) {
                    if let Some(names) = guards.take() {
                        endpoints.insert(name.to_string(), names);
                    }
                }
            }
        }
        // It has no guard, but the IC calls it itself with the answer of an HTTP outcall, which
        // can be larger than the cap.
        endpoints.remove("http_request_transform");
        endpoints
    }

    /// Calls from other canisters skip message inspection, so the guards check the argument size
    /// again, before the argument is decoded: every endpoint has a guard from `utils::guards`, and
    /// every guard there starts with `argument_fits`, directly or through
    /// `caller_is_not_anonymous`.
    #[test]
    fn every_endpoint_checks_the_argument_size_before_decoding() {
        let source = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("src/utils/guards.rs"),
        )
        .unwrap();
        let mut guards = BTreeSet::new();
        let mut guard = None;
        for line in source.lines().map(str::trim) {
            if let Some(name) = line
                .strip_prefix("pub(crate) fn ")
                .and_then(|rest| rest.split('(').next())
            {
                guard = Some(name);
            } else if let Some(name) = guard.take() {
                assert!(
                    name == "argument_fits"
                        || line == "argument_fits()?;"
                        || line == "caller_is_not_anonymous()?;",
                    "The guard {name} should check the argument size first, but starts with: {line}"
                );
                guards.insert(name.to_string());
            }
        }

        for (endpoint, names) in endpoint_guards() {
            assert!(!names.is_empty(), "{endpoint} has no guard.");
            for name in names {
                assert!(
                    guards.contains(&name),
                    "{endpoint} uses the guard {name}, which is not in utils::guards."
                );
            }
        }
    }

    /// Message inspection refuses the anonymous principal on every method outside
    /// `ANONYMOUS_METHODS`, so the list has to name exactly the endpoints without a caller guard:
    /// those whose only guard is `argument_fits`.
    #[test]
    fn anonymous_ingress_methods_are_the_endpoints_without_a_caller_guard() {
        let without_caller_guard: BTreeSet<String> = endpoint_guards()
            .into_iter()
            .filter(|(_, names)| names.iter().all(|name| name == "argument_fits"))
            .map(|(endpoint, _)| endpoint)
            .collect();

        let listed: BTreeSet<String> = ANONYMOUS_METHODS.iter().map(ToString::to_string).collect();
        pretty_assertions::assert_eq!(without_caller_guard, listed);
    }

    /// Message inspection refuses every ingress message to `QUERY_ONLY_METHODS`, so each has to be
    /// a query whose `called_as_query` guard also refuses the calls from other canisters.
    #[test]
    fn query_only_ingress_methods_are_guarded_queries() {
        let mut guarded_queries = BTreeSet::new();
        for path in rust_sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src")) {
            let source = std::fs::read_to_string(&path).unwrap();
            let mut is_guarded_query = None;
            for line in source.lines().map(str::trim) {
                if line.starts_with("#[update") || line.starts_with("#[query") {
                    is_guarded_query = Some(
                        line.starts_with("#[query") && line.contains("guard = \"called_as_query\""),
                    );
                } else if let (Some(guarded), Some(name)) = (is_guarded_query, declared_fn(line)) {
                    if guarded {
                        guarded_queries.insert(name.to_string());
                    }
                    is_guarded_query = None;
                }
            }
        }

        for method in QUERY_ONLY_METHODS {
            assert!(
                guarded_queries.contains(method),
                "{method} should be a query with the `called_as_query` guard."
            );
        }
    }

    /// The ingress lists name methods by string, so a renamed method would drop out of them.
    #[test]
    fn anonymous_ingress_methods_are_canister_methods() {
        let interface = super::__export_service();
        for method in ANONYMOUS_METHODS.iter().chain(QUERY_ONLY_METHODS.iter()) {
            assert!(
                interface.contains(&format!("{method} : (")),
                "{method} is not a method of the canister."
            );
        }
    }

    /// Determines the workspace directory when running tests.
    fn workspace_dir() -> PathBuf {
        let output = std::process::Command::new(env!("CARGO"))
            .arg("locate-project")
            .arg("--workspace")
            .arg("--message-format=plain")
            .output()
            .unwrap()
            .stdout;
        let cargo_path = Path::new(std::str::from_utf8(&output).unwrap().trim());
        cargo_path.parent().unwrap().to_path_buf()
    }

    /// Checks candid interface type compatibility with production.
    #[test]
    #[ignore = "Not run unless requested explicitly"]
    fn check_candid_interface_compatibility() {
        let canister_interface = super::__export_service();
        let prod_interface_file = workspace_dir().join("target/ic/candid/backend.ic.did");
        service_compatible(
            CandidSource::Text(&canister_interface),
            CandidSource::File(prod_interface_file.as_path()),
        )
        .expect("The proposed canister interface is not compatible with the production interface");
    }
}
