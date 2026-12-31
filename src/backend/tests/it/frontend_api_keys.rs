//! Integration tests for the frontend API keys: who may read them, who may replace them, and that
//! a request the canister must not store is refused before anything changes.

use candid::Principal;
use pretty_assertions::assert_eq;
use shared::types::{
    delegation::{Delegation, IIDelegationChain, SignedDelegation},
    frontend_api_keys::{
        FrontendApiKeys, GetFrontendApiKeysError, GetFrontendApiKeysRequest,
        SetFrontendApiKeyRotatorsRequest, SetFrontendApiKeysError, SetFrontendApiKeysRequest,
        MAX_FRONTEND_API_KEY_ROTATORS,
    },
    result_types::{GetFrontendApiKeysResult, SetFrontendApiKeysResult},
};

use crate::utils::{
    ii::IICanister,
    mock::{CALLER, USER_1},
    pocketic::{
        controller, setup, setup_with_ii, PicBackend, PicCanisterTrait, REFUSED_BY_INSPECTION,
    },
};

const ETHERSCAN_KEY: &str = "ETHERSCANKEY1234567890ABCDEFGHIJKL";
const NEXT_ETHERSCAN_KEY: &str = "ETHERSCANKEY0987654321LKJIHGFEDCBA";
const COINGECKO_KEY: &str = "CG-COINGECKOKEY1234567890A";

fn rotator() -> Principal {
    Principal::from_text(CALLER).expect("valid caller principal")
}

fn user() -> Principal {
    Principal::from_text(USER_1).expect("valid user principal")
}

fn etherscan_key(key: &str) -> SetFrontendApiKeysRequest {
    SetFrontendApiKeysRequest {
        etherscan_api_key: Some(key.to_string()),
        coingecko_api_key: None,
    }
}

fn coingecko_key(key: &str) -> SetFrontendApiKeysRequest {
    SetFrontendApiKeysRequest {
        etherscan_api_key: None,
        coingecko_api_key: Some(key.to_string()),
    }
}

fn set_rotators(pic_setup: &PicBackend, rotators: Vec<Principal>) -> Result<(), String> {
    pic_setup.update::<()>(
        controller(),
        "set_frontend_api_key_rotators",
        SetFrontendApiKeyRotatorsRequest { rotators },
    )
}

fn get_rotators(pic_setup: &PicBackend, caller: Principal) -> Result<Vec<Principal>, String> {
    pic_setup.query::<Vec<Principal>>(caller, "get_frontend_api_key_rotators", ())
}

fn set_keys(
    pic_setup: &PicBackend,
    caller: Principal,
    request: SetFrontendApiKeysRequest,
) -> Result<SetFrontendApiKeysResult, String> {
    pic_setup.update::<SetFrontendApiKeysResult>(caller, "set_frontend_api_keys", request)
}

fn clear_keys(
    pic_setup: &PicBackend,
    caller: Principal,
) -> Result<SetFrontendApiKeysResult, String> {
    pic_setup.update::<SetFrontendApiKeysResult>(caller, "clear_frontend_api_keys", ())
}

fn get_keys(
    pic_setup: &PicBackend,
    caller: Principal,
    ii_delegation_chain: Option<IIDelegationChain>,
) -> Result<GetFrontendApiKeysResult, String> {
    pic_setup.update::<GetFrontendApiKeysResult>(
        caller,
        "get_frontend_api_keys",
        GetFrontendApiKeysRequest {
            ii_delegation_chain,
        },
    )
}

/// The stored keys, read by a controller, which needs no delegation chain.
fn stored_keys(pic_setup: &PicBackend) -> FrontendApiKeys {
    match get_keys(pic_setup, controller(), None) {
        Ok(GetFrontendApiKeysResult::Ok(keys)) => keys,
        other => panic!("a controller should read the keys; got {other:?}"),
    }
}

/// The stored Etherscan key, read by a controller, which needs no delegation chain.
fn stored_etherscan_key(pic_setup: &PicBackend) -> Option<String> {
    stored_keys(pic_setup).etherscan_api_key
}

/// An II user signed in to OISY: their delegation chain and the principal it belongs to.
fn ii_user(ii: &IICanister, name: &str) -> (IIDelegationChain, Principal) {
    let (caller, chain) = ii.sign_in(name, None);
    (chain, caller)
}

#[test]
fn get_frontend_api_keys_rejects_anonymous_caller() {
    let pic_setup = setup();

    let result = get_keys(&pic_setup, Principal::anonymous(), None);

    assert!(
        result
            .expect_err("anonymous caller should be refused")
            .contains(REFUSED_BY_INSPECTION),
        "anonymous reads must be refused by message inspection"
    );
}

#[test]
fn get_frontend_api_keys_returns_no_key_before_one_is_set() {
    let pic_setup = setup();

    assert_eq!(stored_etherscan_key(&pic_setup), None);
}

#[test]
fn get_frontend_api_keys_gives_the_keys_to_a_caller_signed_in_with_ii() {
    let (pic_setup, ii) = setup_with_ii();
    set_keys(&pic_setup, controller(), etherscan_key(ETHERSCAN_KEY)).expect("controller sets");
    let (chain, caller) = ii_user(&ii, "reader");

    // Every read with the session's chain gives the key.
    for _ in 0..2 {
        assert_eq!(
            get_keys(&pic_setup, caller, Some(chain.clone())),
            Ok(GetFrontendApiKeysResult::Ok(FrontendApiKeys {
                etherscan_api_key: Some(ETHERSCAN_KEY.to_string()),
                coingecko_api_key: None,
            }))
        );
    }
}

#[test]
fn get_frontend_api_keys_refuses_a_caller_without_a_delegation_chain() {
    let pic_setup = setup();
    set_keys(&pic_setup, controller(), etherscan_key(ETHERSCAN_KEY)).expect("controller sets");

    let result = get_keys(&pic_setup, user(), None);

    assert!(
        matches!(
            result,
            Ok(GetFrontendApiKeysResult::Err(
                GetFrontendApiKeysError::InvalidDelegationChain { .. }
            ))
        ),
        "a caller without a chain should be refused; got {result:?}"
    );
}

#[test]
fn get_frontend_api_keys_refuses_a_chain_that_belongs_to_another_caller() {
    let (pic_setup, ii) = setup_with_ii();
    set_keys(&pic_setup, controller(), etherscan_key(ETHERSCAN_KEY)).expect("controller sets");
    let (chain, _) = ii_user(&ii, "owner");

    let result = get_keys(&pic_setup, user(), Some(chain));

    assert!(
        matches!(
            result,
            Ok(GetFrontendApiKeysResult::Err(
                GetFrontendApiKeysError::InvalidDelegationChain { .. }
            ))
        ),
        "someone else's chain should be refused; got {result:?}"
    );
}

#[test]
fn get_frontend_api_keys_rate_limits_a_caller() {
    let pic_setup = setup();

    // The limiter allows 10 calls per caller per minute; the 11th within the window is refused.
    for _ in 0..10 {
        assert!(matches!(
            get_keys(&pic_setup, controller(), None),
            Ok(GetFrontendApiKeysResult::Ok(_))
        ));
    }

    let limited = get_keys(&pic_setup, controller(), None);

    assert!(
        matches!(
            limited,
            Ok(GetFrontendApiKeysResult::Err(
                GetFrontendApiKeysError::RateLimited(_)
            ))
        ),
        "the call over the limit should be rate limited; got {limited:?}"
    );
}

#[test]
fn set_frontend_api_keys_lets_a_rotator_replace_the_key() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");

    assert_eq!(
        set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)),
        Ok(SetFrontendApiKeysResult::Ok)
    );
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );

    assert_eq!(
        set_keys(&pic_setup, rotator(), etherscan_key(NEXT_ETHERSCAN_KEY)),
        Ok(SetFrontendApiKeysResult::Ok)
    );
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(NEXT_ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn set_frontend_api_keys_keeps_a_key_the_request_leaves_out() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).expect("rotator should set");

    let result = set_keys(
        &pic_setup,
        rotator(),
        SetFrontendApiKeysRequest {
            etherscan_api_key: None,
            coingecko_api_key: None,
        },
    );

    assert_eq!(result, Ok(SetFrontendApiKeysResult::Ok));
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn set_frontend_api_keys_sets_the_coingecko_key_apart_from_the_etherscan_key() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).expect("rotator should set");

    assert_eq!(
        set_keys(&pic_setup, rotator(), coingecko_key(COINGECKO_KEY)),
        Ok(SetFrontendApiKeysResult::Ok)
    );
    assert_eq!(
        stored_keys(&pic_setup),
        FrontendApiKeys {
            etherscan_api_key: Some(ETHERSCAN_KEY.to_string()),
            coingecko_api_key: Some(COINGECKO_KEY.to_string()),
        }
    );

    set_keys(&pic_setup, rotator(), etherscan_key(NEXT_ETHERSCAN_KEY))
        .expect("rotator should replace the Etherscan key");
    assert_eq!(
        stored_keys(&pic_setup),
        FrontendApiKeys {
            etherscan_api_key: Some(NEXT_ETHERSCAN_KEY.to_string()),
            coingecko_api_key: Some(COINGECKO_KEY.to_string()),
        }
    );
}

#[test]
fn set_frontend_api_keys_lets_a_controller_set_the_key() {
    let pic_setup = setup();

    assert_eq!(
        set_keys(&pic_setup, controller(), etherscan_key(ETHERSCAN_KEY)),
        Ok(SetFrontendApiKeysResult::Ok)
    );
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn set_frontend_api_keys_rejects_callers_off_the_rotators_list() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");

    for caller in [user(), Principal::anonymous()] {
        assert!(
            set_keys(&pic_setup, caller, etherscan_key(ETHERSCAN_KEY)).is_err(),
            "{caller} is not a rotator and should be rejected by the guard"
        );
    }
    assert_eq!(stored_etherscan_key(&pic_setup), None);
}

#[test]
fn set_frontend_api_keys_rejects_a_rotator_taken_off_the_list() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_rotators(&pic_setup, vec![]).expect("controller should empty the rotators");

    let result = set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY));

    assert!(
        result.is_err(),
        "a removed rotator should be rejected by the guard"
    );
    assert_eq!(stored_etherscan_key(&pic_setup), None);
}

#[test]
fn set_frontend_api_keys_refuses_a_key_that_could_change_the_request_url() {
    let pic_setup = setup();
    set_keys(&pic_setup, controller(), etherscan_key(ETHERSCAN_KEY)).expect("controller sets");

    let result = set_keys(&pic_setup, controller(), etherscan_key("KEY&module=proxy"));

    let error = result.expect_err("the key should be refused when the request is decoded");
    assert!(
        !error.contains("KEY&module=proxy"),
        "the refused key should stay out of the error"
    );
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn set_frontend_api_keys_rate_limits_a_rotator() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");

    // The limiter allows 10 calls per caller per hour; the 11th within the window is refused.
    for _ in 0..10 {
        assert_eq!(
            set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)),
            Ok(SetFrontendApiKeysResult::Ok)
        );
    }

    let limited = set_keys(&pic_setup, rotator(), etherscan_key(NEXT_ETHERSCAN_KEY));

    assert!(
        matches!(
            limited,
            Ok(SetFrontendApiKeysResult::Err(
                SetFrontendApiKeysError::RateLimited(_)
            ))
        ),
        "the call over the limit should be rate limited; got {limited:?}"
    );
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn clear_frontend_api_keys_lets_a_rotator_remove_the_key() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).expect("rotator should set");

    assert_eq!(
        clear_keys(&pic_setup, rotator()),
        Ok(SetFrontendApiKeysResult::Ok)
    );
    assert_eq!(stored_etherscan_key(&pic_setup), None);
}

#[test]
fn clear_frontend_api_keys_removes_the_coingecko_key_too() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).expect("rotator should set");
    set_keys(&pic_setup, rotator(), coingecko_key(COINGECKO_KEY)).expect("rotator should set");

    assert_eq!(
        clear_keys(&pic_setup, rotator()),
        Ok(SetFrontendApiKeysResult::Ok)
    );
    assert_eq!(stored_keys(&pic_setup), FrontendApiKeys::default());
}

#[test]
fn clear_frontend_api_keys_rejects_callers_off_the_rotators_list() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).expect("rotator should set");

    for caller in [user(), Principal::anonymous()] {
        assert!(
            clear_keys(&pic_setup, caller).is_err(),
            "{caller} is not a rotator and should be rejected by the guard"
        );
    }
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn clear_frontend_api_keys_shares_the_rate_limit_of_setting_them() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");

    for _ in 0..10 {
        assert_eq!(
            set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)),
            Ok(SetFrontendApiKeysResult::Ok)
        );
    }

    let limited = clear_keys(&pic_setup, rotator());

    assert!(
        matches!(
            limited,
            Ok(SetFrontendApiKeysResult::Err(
                SetFrontendApiKeysError::RateLimited(_)
            ))
        ),
        "the clear over the limit should be rate limited; got {limited:?}"
    );
    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
}

#[test]
fn set_frontend_api_key_rotators_rejects_non_controller() {
    let pic_setup = setup();

    let result = pic_setup.update::<()>(
        rotator(),
        "set_frontend_api_key_rotators",
        SetFrontendApiKeyRotatorsRequest {
            rotators: vec![rotator()],
        },
    );

    assert!(
        result.is_err(),
        "non-controller caller should be rejected by the guard"
    );
}

#[test]
fn set_frontend_api_key_rotators_refuses_a_list_it_must_not_store() {
    let pic_setup = setup();
    let too_many = (0..=MAX_FRONTEND_API_KEY_ROTATORS)
        .map(|index| Principal::from_slice(&index.to_be_bytes()))
        .collect();

    for rotators in [vec![rotator(), Principal::anonymous()], too_many] {
        assert!(
            set_rotators(&pic_setup, rotators).is_err(),
            "the list should be refused when the request is decoded"
        );
    }
    assert!(
        set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).is_err(),
        "no refused list should have been stored"
    );
}

#[test]
fn get_frontend_api_key_rotators_lists_the_rotators_for_a_rotator_and_a_controller() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator(), user()]).expect("controller should set the rotators");

    for caller in [rotator(), controller()] {
        assert_eq!(
            get_rotators(&pic_setup, caller),
            Ok(vec![rotator(), user()]),
            "{caller} should see the rotators"
        );
    }
}

#[test]
fn get_frontend_api_key_rotators_rejects_callers_off_the_rotators_list() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");

    for caller in [user(), Principal::anonymous()] {
        assert!(
            get_rotators(&pic_setup, caller).is_err(),
            "{caller} is not a rotator and should be rejected by the guard"
        );
    }
}

#[test]
fn frontend_api_keys_and_rotators_survive_an_upgrade() {
    let pic_setup = setup();
    set_rotators(&pic_setup, vec![rotator()]).expect("controller should set the rotators");
    set_keys(&pic_setup, rotator(), etherscan_key(ETHERSCAN_KEY)).expect("rotator should set");

    pic_setup
        .upgrade_latest_wasm(None)
        .expect("upgrade should succeed");

    assert_eq!(
        stored_etherscan_key(&pic_setup),
        Some(ETHERSCAN_KEY.to_string())
    );
    assert_eq!(
        set_keys(&pic_setup, rotator(), etherscan_key(NEXT_ETHERSCAN_KEY)),
        Ok(SetFrontendApiKeysResult::Ok),
        "the rotator should still be on the list after the upgrade"
    );
}

// -------------------------------------------------------------------------------------------------
// - The Internet Identity check, which every endpoint that requires one shares
// -------------------------------------------------------------------------------------------------

/// The cycles the backend spends on one read of the keys with `chain`, which must succeed.
fn cycles_of_a_read(pic_setup: &PicBackend, caller: Principal, chain: &IIDelegationChain) -> u128 {
    let before = pic_setup.pic.cycle_balance(pic_setup.canister_id);
    let result = get_keys(pic_setup, caller, Some(chain.clone()));
    assert!(
        matches!(result, Ok(GetFrontendApiKeysResult::Ok(_))),
        "the read should succeed; got {result:?}"
    );
    before - pic_setup.pic.cycle_balance(pic_setup.canister_id)
}

/// The check reads the key at the root of the caller's chain and leaves II's signature to the IC,
/// which checked it before the call arrived. So every read costs little: a session's first one, a
/// user's sixth session, and a copy of a chain with other signature bytes alike.
#[test]
fn every_read_with_an_ii_chain_costs_little() {
    let (pic_setup, ii) = setup_with_ii();
    // Otherwise the cycles of the start-up work can land in a read measured below.
    pic_setup.wait_for_startup_work();

    let (user_number, device_principal) = ii.register_identity(b"many-sessions-device");
    let chains: Vec<IIDelegationChain> = (0..6)
        .map(|i| {
            ii.get_delegation_chain(
                user_number,
                device_principal,
                format!("many-sessions-{i}").as_bytes(),
                "https://oisy.com",
                None,
            )
        })
        .collect();
    let caller = Principal::self_authenticating(&chains[0].public_key);

    let mut other_signature = chains[0].clone();
    other_signature.delegations[0].signature.push(0);

    for (i, chain) in chains.iter().chain([&other_signature]).enumerate() {
        let spent = cycles_of_a_read(&pic_setup, caller, chain);
        assert!(spent < 100_000_000, "read {i} should cost little: {spent}");
    }
}

#[test]
fn get_frontend_api_keys_refuses_a_key_pair_the_caller_made() {
    let pic_setup = setup();
    // An Ed25519 key, as a script makes one, with a chain rooted in it.
    let mut public_key = vec![
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    public_key.extend_from_slice(&[7u8; 32]);
    let caller = Principal::self_authenticating(&public_key);
    let chain = IIDelegationChain {
        public_key,
        delegations: vec![SignedDelegation {
            delegation: Delegation {
                pubkey: b"script-session".to_vec(),
                expiration: u64::MAX,
                targets: None,
            },
            signature: vec![1u8; 64],
        }],
    };

    let result = get_keys(&pic_setup, caller, Some(chain));

    assert!(
        matches!(
            result,
            Ok(GetFrontendApiKeysResult::Err(
                GetFrontendApiKeysError::InvalidDelegationChain { .. }
            ))
        ),
        "a key that is not II's should be refused; got {result:?}"
    );
}
