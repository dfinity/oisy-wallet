//! Message inspection refuses, before the canister pays to accept them, the ingress messages its
//! methods would refuse anyway: the anonymous principal calling a guarded method, and an argument
//! above `MAX_INGRESS_ARG_BYTES`.

use candid::{encode_one, Principal};
use pocket_ic::{ErrorCode, RejectResponse};
use pretty_assertions::assert_eq;
use shared::ingress::{MAX_INGRESS_ARG_BYTES, UNCAPPED_METHODS};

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

    for method in ["update_contact", "get_user_profile"] {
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
fn uncapped_methods_accept_an_argument_above_the_cap() {
    let pic_setup = setup();
    let caller = registered_user(&pic_setup);

    for method in UNCAPPED_METHODS {
        let result = update_raw(
            &pic_setup,
            caller,
            method,
            arg_of(MAX_INGRESS_ARG_BYTES + 1),
        );
        assert!(!refused_by_inspection(&result), "{method}: {result:?}");
    }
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
