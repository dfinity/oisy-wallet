//! Calls from other canisters skip message inspection, so the guards check the argument size again,
//! before the argument is decoded. A call from another canister with an argument above
//! `MAX_INGRESS_ARG_BYTES` is refused for about what refusing any call costs, whatever the method.

use candid::{decode_one, encode_one, Principal};
use pretty_assertions::assert_eq;
use shared::{
    ingress::MAX_INGRESS_ARG_BYTES,
    types::custom_token::{CustomToken, IcrcToken, Token},
};

use crate::utils::{
    pocketic::{setup, PicBackend, PicCanisterTrait},
    relay_canister,
};

/// What the guard answers to an argument above the cap.
const ABOVE_THE_LIMIT: &str = "is above the limit of";

/// The most the backend may spend on refusing a call: a few times the base fee of an update call on
/// its subnet. Decoding the argument of the test would cost many times more.
const MOST_A_REFUSAL_COSTS: u128 = 100_000_000;

/// `count` custom tokens, each with a ledger of its own.
fn tokens(count: u32) -> Vec<CustomToken> {
    (0..count)
        .map(|i| {
            let [a, b, c, d] = i.to_be_bytes();
            CustomToken {
                token: Token::Icrc(IcrcToken {
                    ledger_id: Principal::from_slice(&[0, 0, 0, 0, a, b, c, d, 1, 1]),
                    index_id: None,
                }),
                enabled: true,
                version: None,
                section: None,
                allow_external_content_source: None,
                allowed_external_content_source_urls: None,
            }
        })
        .collect()
}

/// A backend, and a canister with a user profile that passes `methods` on to it.
fn setup_with_relay(methods: &[&str]) -> (PicBackend, Principal) {
    let pic_setup = setup();
    let relay = relay_canister::deploy(&pic_setup.pic, pic_setup.canister_id, methods);
    // `PocketIc` sends an ingress message as any principal, so the relay's profile is created that
    // way.
    pic_setup.ensure_user_profile(relay);
    pic_setup.wait_for_startup_work();
    (pic_setup, relay)
}

fn stored_tokens(pic_setup: &PicBackend, owner: Principal) -> Vec<CustomToken> {
    pic_setup
        .update::<Vec<CustomToken>>(owner, "list_custom_tokens", ())
        .expect("the list loads")
}

#[test]
fn a_call_from_a_canister_with_an_argument_above_the_cap_is_refused_before_decoding() {
    let (pic_setup, relay) = setup_with_relay(&["set_many_custom_tokens"]);
    let arg = encode_one(tokens(30_000)).unwrap();
    assert!(arg.len() > MAX_INGRESS_ARG_BYTES, "{} bytes", arg.len());

    let balance_before = pic_setup.pic.cycle_balance(pic_setup.canister_id);
    let result = relay_canister::call(&pic_setup.pic, relay, "set_many_custom_tokens", arg);
    let spent = balance_before.saturating_sub(pic_setup.pic.cycle_balance(pic_setup.canister_id));

    let reject = result.expect_err("an argument above the cap is refused");
    assert!(
        reject.reject_message.contains(ABOVE_THE_LIMIT),
        "{reject:?}"
    );
    assert!(
        spent < MOST_A_REFUSAL_COSTS,
        "Refusing the call cost the backend {spent} cycles."
    );
    assert_eq!(stored_tokens(&pic_setup, relay).len(), 0);
}

#[test]
fn a_call_from_a_canister_within_the_cap_still_works() {
    let (pic_setup, relay) = setup_with_relay(&["set_many_custom_tokens"]);

    let reply = relay_canister::call(
        &pic_setup.pic,
        relay,
        "set_many_custom_tokens",
        encode_one(tokens(2)).unwrap(),
    )
    .expect("an argument within the cap reaches the method");

    decode_one::<()>(&reply).expect("the method answers with nothing");
    assert_eq!(stored_tokens(&pic_setup, relay).len(), 2);
}

#[test]
fn a_method_without_a_caller_guard_refuses_an_argument_above_the_cap_too() {
    let (pic_setup, relay) = setup_with_relay(&["get_tip"]);

    let reject = relay_canister::call(
        &pic_setup.pic,
        relay,
        "get_tip",
        encode_one("a".repeat(MAX_INGRESS_ARG_BYTES)).unwrap(),
    )
    .expect_err("an argument above the cap is refused");
    assert!(
        reject.reject_message.contains(ABOVE_THE_LIMIT),
        "{reject:?}"
    );

    relay_canister::call(
        &pic_setup.pic,
        relay,
        "get_tip",
        encode_one("unknown").unwrap(),
    )
    .expect("an argument within the cap reaches the method");
}
