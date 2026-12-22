//! Message inspection refuses, before the canister pays to accept them, ingress messages from the
//! anonymous principal to a guarded method, ingress messages to `QUERY_ONLY_METHODS` and ingress
//! messages with an argument above `MAX_INGRESS_ARG_BYTES`.

use candid::{encode_one, Principal};
use pocket_ic::{ErrorCode, RejectResponse};
use pretty_assertions::assert_eq;
use serde_bytes::ByteBuf;
use shared::{
    http::HttpRequest,
    ingress::{MAX_INGRESS_ARG_BYTES, QUERY_ONLY_METHODS},
};

use crate::utils::pocketic::{setup, PicBackend, PicCanisterTrait};

/// Makes an update call with a raw Candid argument, as a client sends it over ingress.
fn update_raw(
    pic_setup: &PicBackend,
    caller: Principal,
    method: &str,
    arg: Vec<u8>,
) -> Result<Vec<u8>, RejectResponse> {
    pic_setup
        .pic
        .update_call(pic_setup.canister_id, caller, method, arg)
}

/// Whether message inspection refused the call, as opposed to the canister.
fn refused_by_inspection(result: &Result<Vec<u8>, RejectResponse>) -> bool {
    matches!(result, Err(reject) if reject.error_code == ErrorCode::CanisterRejectedMessage)
}

/// A caller with a user profile, so that its calls pass every guard.
fn registered_user(pic_setup: &PicBackend) -> Principal {
    let caller = Principal::self_authenticating("inspect-message-test-user");
    pic_setup.ensure_user_profile(caller);
    caller
}

/// An argument of `bytes` bytes. Inspection looks only at its length; the canister refuses it
/// when it decodes it.
fn arg_of(bytes: usize) -> Vec<u8> {
    vec![0; bytes]
}

#[test]
fn an_argument_above_the_cap_is_refused() {
    let pic_setup = setup();
    let caller = registered_user(&pic_setup);

    for method in [
        "update_contact",
        "get_user_profile",
        "save_user_transactions",
        "set_many_custom_tokens",
    ] {
        let result = update_raw(
            &pic_setup,
            caller,
            method,
            arg_of(MAX_INGRESS_ARG_BYTES + 1),
        );
        assert!(refused_by_inspection(&result), "{method}: {result:?}");
    }
}

#[test]
fn an_argument_at_the_cap_reaches_the_canister() {
    let pic_setup = setup();
    let caller = registered_user(&pic_setup);

    let result = update_raw(
        &pic_setup,
        caller,
        "update_contact",
        arg_of(MAX_INGRESS_ARG_BYTES),
    );
    assert!(
        result.is_err(),
        "The bytes are not a valid request: {result:?}"
    );
    assert!(!refused_by_inspection(&result), "{result:?}");
}

#[test]
fn the_anonymous_principal_reaches_only_the_methods_without_a_guard() {
    let pic_setup = setup();

    let guarded = update_raw(
        &pic_setup,
        Principal::anonymous(),
        "create_user_profile",
        encode_one(()).unwrap(),
    );
    assert!(refused_by_inspection(&guarded), "{guarded:?}");

    // Called as an update, as a certified read is.
    let unguarded =
        pic_setup.update::<bool>(Principal::anonymous(), "new_user_signups_allowed", ());
    assert!(unguarded.is_ok(), "{unguarded:?}");
}

#[test]
fn refused_ingress_costs_the_canister_nothing() {
    let pic_setup = setup();
    let caller = registered_user(&pic_setup);
    let balance_before = pic_setup.pic.cycle_balance(pic_setup.canister_id);

    for _ in 0..10 {
        let oversized = update_raw(
            &pic_setup,
            caller,
            "update_contact",
            arg_of(MAX_INGRESS_ARG_BYTES + 1),
        );
        assert!(refused_by_inspection(&oversized), "{oversized:?}");

        let anonymous = update_raw(
            &pic_setup,
            Principal::anonymous(),
            "create_user_profile",
            encode_one(()).unwrap(),
        );
        assert!(refused_by_inspection(&anonymous), "{anonymous:?}");
    }

    let spent = balance_before.saturating_sub(pic_setup.pic.cycle_balance(pic_setup.canister_id));
    assert_eq!(
        spent, 0,
        "Twenty refused ingress messages should cost the canister nothing, but cost {spent} cycles."
    );
}

/// An argument `method` answers as a query.
fn query_only_arg(method: &str) -> Vec<u8> {
    match method {
        "get_contact" => encode_one(1_u64),
        "http_request" => encode_one(HttpRequest {
            method: "GET".to_string(),
            url: "/status".to_string(),
            headers: vec![],
            body: ByteBuf::new(),
        }),
        _ => encode_one(()),
    }
    .unwrap()
}

#[test]
fn update_calls_to_query_only_methods_are_refused_at_no_cost() {
    let pic_setup = setup();
    let caller = registered_user(&pic_setup);

    for method in QUERY_ONLY_METHODS {
        let arg = query_only_arg(method);

        let balance_before = pic_setup.pic.cycle_balance(pic_setup.canister_id);
        let update = update_raw(&pic_setup, caller, method, arg.clone());
        assert!(refused_by_inspection(&update), "{method}: {update:?}");
        let spent =
            balance_before.saturating_sub(pic_setup.pic.cycle_balance(pic_setup.canister_id));
        assert_eq!(
            spent, 0,
            "{method}: the refused update call cost {spent} cycles."
        );

        // As a query, it is answered.
        let query = pic_setup
            .pic
            .query_call(pic_setup.canister_id, caller, method, arg);
        assert!(query.is_ok(), "{method}: {query:?}");
    }
}
