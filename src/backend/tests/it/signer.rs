//! Tests the ledger account logic.

use std::time::Duration;

use candid::{decode_one, encode_one, Nat, Principal};
use ic_cycles_ledger_client::{Account, Allowance, AllowanceArgs};
use pretty_assertions::assert_eq;
use serde_bytes::ByteBuf;
use shared::types::{
    pow::AllowSigningStatus,
    signer::{
        topup::{
            TopUpCyclesLedgerError, TopUpCyclesLedgerRequest, TopUpCyclesLedgerResult,
            MAX_PERCENTAGE, MIN_PERCENTAGE,
        },
        AllowSigningError, AllowSigningRequest, AllowSigningResponse, GetAllowedCyclesError,
        GetAllowedCyclesResponse, RateLimitError, SIGNER_PAYMENT_SUBACCOUNT,
    },
    user_profile::{CreateUserProfileError, UserProfile},
    Stats,
};

use crate::utils::{
    mock::{CALLER, USER_1},
    pocketic::{
        controller, pic_canister::PicCanisterTrait, setup, setup_with_ii,
        setup_with_ii_and_cycles_ledger, setup_with_production_config, BackendBuilder, PicBackend,
        REFUSED_BY_INSPECTION,
    },
};

pub fn call_create_user_profile(
    pic_setup: &PicBackend,
    caller: Principal,
) -> Result<UserProfile, String> {
    let profile_result = pic_setup.update::<Result<UserProfile, CreateUserProfileError>>(
        caller,
        "create_user_profile",
        (),
    )?;
    match profile_result {
        Ok(profile) => Ok(profile),
        Err(err) => panic!("create_user_profile rejected with {err:?}"),
    }
}

pub fn call_allow_signing(
    pic_setup: &PicBackend,
    caller: Principal,
) -> Result<AllowSigningResponse, AllowSigningError> {
    call_allow_signing_with_delegation(pic_setup, caller, None)
}

pub fn call_allow_signing_with_delegation(
    pic_setup: &PicBackend,
    caller: Principal,
    ii_delegation_chain: Option<shared::types::delegation::IIDelegationChain>,
) -> Result<AllowSigningResponse, AllowSigningError> {
    let wrapped_result = pic_setup.update::<Result<AllowSigningResponse, AllowSigningError>>(
        caller,
        "allow_signing",
        Some(AllowSigningRequest {
            ii_delegation_chain,
        }),
    );
    wrapped_result.expect("that allow_signing exists")
}

/// Mirrors `signer::service::principal2account`: the signer's allowance is
/// keyed by the user's principal encoded as a ledger subaccount.
fn principal_to_subaccount(principal: &Principal) -> ByteBuf {
    let hex_str =
        ic_ledger_types::AccountIdentifier::new(principal, &ic_ledger_types::Subaccount([0u8; 32]))
            .to_hex();
    ByteBuf::from(hex::decode(hex_str).expect("valid account hex"))
}

/// The backend's cycles-ledger account that pays for signer calls.
fn signer_payment_account(backend: Principal) -> Account {
    Account {
        owner: backend,
        subaccount: Some(ByteBuf::from(SIGNER_PAYMENT_SUBACCOUNT.to_vec())),
    }
}

/// Reads the allowance the backend granted the signer for `user`, straight from the cycles ledger.
fn signer_allowance(pic_setup: &PicBackend, user: Principal) -> Allowance {
    let args = AllowanceArgs {
        account: signer_payment_account(pic_setup.canister_id),
        spender: Account {
            owner: Principal::from_text(crate::utils::mock::SIGNER_CANISTER_ID).expect("signer id"),
            subaccount: Some(principal_to_subaccount(&user)),
        },
    };
    let reply = pic_setup
        .pic
        .query_call(
            Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id"),
            user,
            "icrc2_allowance",
            encode_one(args).expect("encode allowance args"),
        )
        .expect("icrc2_allowance query");
    decode_one(&reply).expect("decode allowance")
}

fn now_ns(pic_setup: &PicBackend) -> u64 {
    pic_setup.pic.get_time().as_nanos_since_unix_epoch()
}

/// Signs in a new II identity named after `name`, creates its profile and has
/// `allow_signing` grant it a signing allowance.
fn sign_in_with_allowance(
    pic_setup: &PicBackend,
    ii: &crate::utils::ii::IICanister,
    name: &str,
) -> Principal {
    let (caller, chain) = ii.sign_in(name, None);
    call_create_user_profile(pic_setup, caller).expect("create user profile");
    call_allow_signing_with_delegation(pic_setup, caller, Some(chain))
        .expect("allow_signing should succeed");
    caller
}

/// A session long enough to outlast the one-day `allow_signing` window.
const TWO_DAYS_NS: u64 = 2 * 24 * 60 * 60 * 1_000_000_000;

/// Registers a new II identity and returns the caller principal together with
/// a valid delegation chain ready for `call_allow_signing_with_delegation`.
fn register_ii_caller(
    ii: &crate::utils::ii::IICanister,
    device_key: &[u8],
) -> (Principal, shared::types::delegation::IIDelegationChain) {
    let (user_number, device_principal) = ii.register_identity(device_key);
    let session_pubkey = b"session-key-for-rate-limit-tests";
    let delegation_chain = ii.get_delegation_chain(
        user_number,
        device_principal,
        session_pubkey,
        "https://oisy.com",
        None,
    );
    let caller = Principal::self_authenticating(&delegation_chain.public_key);
    (caller, delegation_chain)
}

#[test]
fn test_topup_cannot_be_called_if_not_controller() {
    let pic_setup = setup();
    // A random unauthorized user.
    let caller = Principal::from_text(USER_1).unwrap();

    let response = pic_setup.update::<TopUpCyclesLedgerResult>(caller, "top_up_cycles_ledger", ());

    assert_eq!(
        response,
        Err(
            "Update call error. RejectionCode: CanisterReject, Error: Caller is not a controller."
                .to_string()
        )
    );
}

#[test]
fn test_topup_fails_for_percentage_out_of_bounds() {
    let pic_setup = setup();
    // A random unauthorized user.
    let caller = controller();

    for percentage in [MIN_PERCENTAGE - 1, MAX_PERCENTAGE + 1] {
        let response = pic_setup.update::<TopUpCyclesLedgerResult>(
            caller,
            "top_up_cycles_ledger",
            Some(TopUpCyclesLedgerRequest {
                threshold: None,
                percentage: Some(percentage),
            }),
        );

        assert_eq!(
            response,
            Ok(Err(TopUpCyclesLedgerError::InvalidArgPercentageOutOfRange {
                percentage,
                min: MIN_PERCENTAGE,
                max: MAX_PERCENTAGE
            })
            .into())
        );
    }
}

// -------------------------------------------------------------------------------------------------
// - The integration tests for testing the get_allowed_cycles endpoint
// -------------------------------------------------------------------------------------------------

fn setup_with_cycles_ledger() -> crate::utils::pocketic::PicBackend {
    crate::utils::pocketic::BackendBuilder::default()
        .with_cycles_ledger(true)
        .deploy()
}

fn call_get_allowed_cycles(
    pic_setup: &crate::utils::pocketic::PicBackend,
    caller: Principal,
) -> Result<GetAllowedCyclesResponse, GetAllowedCyclesError> {
    let wrapped_result = pic_setup
        .update::<Result<GetAllowedCyclesResponse, GetAllowedCyclesError>>(
            caller,
            "get_allowed_cycles",
            (),
        );
    wrapped_result.expect("get_allowed_cycles function should exist")
}

#[test]
fn test_get_allowed_cycles_requires_authenticated_user() {
    let pic_setup = setup_with_cycles_ledger();
    // Anonymous principal
    let caller = Principal::anonymous();

    let response = pic_setup.update::<Result<GetAllowedCyclesResponse, GetAllowedCyclesError>>(
        caller,
        "get_allowed_cycles",
        (),
    );

    assert!(
        response.is_err_and(|err| err.contains(REFUSED_BY_INSPECTION)),
        "Message inspection should refuse the anonymous caller"
    );
}

/// Sanity check for the `caller_is_registered_user` guard: a non-anonymous
/// caller that has not created a user profile must be rejected by the guard
/// *before* any endpoint logic runs. Without this test, dropping the guard
/// from a user-keyed endpoint would go unnoticed, because every other test
/// calls `create_user_profile`/`ensure_user_profile` up front.
#[test]
fn test_get_allowed_cycles_requires_registered_user() {
    let pic_setup = setup_with_cycles_ledger();
    // Non-anonymous caller, but no user profile has been created.
    let caller = Principal::from_text(USER_1).unwrap();

    let response = pic_setup.update::<Result<GetAllowedCyclesResponse, GetAllowedCyclesError>>(
        caller,
        "get_allowed_cycles",
        (),
    );

    assert_eq!(
        response,
        Err("Update call error. RejectionCode: CanisterReject, Error: Update call error. RejectionCode: CanisterReject, Error: Caller has no user profile. Please create a user profile first via `create_user_profile`.".to_string())
    );
}

#[test]
fn test_get_allowed_cycles_returns_correct_amount() {
    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let (caller, chain) = register_ii_caller(&ii, b"allowed-cycles-device");

    call_create_user_profile(&pic_setup, caller).expect("Failed to call create user profile");

    // The allowance is granted exclusively by `allow_signing`, which requires a valid II
    // delegation chain. Creating a profile on its own grants nothing.
    call_allow_signing_with_delegation(&pic_setup, caller, Some(chain))
        .expect("allow_signing should succeed");

    // Call get_allowed_cycles
    let result = call_get_allowed_cycles(&pic_setup, caller);

    assert!(result.is_ok());
    let response = result.unwrap();
    assert_eq!(response.allowed_cycles, Nat::from(1_000_000_000_000_u64));
}

#[test]
fn test_get_allowed_cycles_returns_zero_when_no_allowance() {
    let pic_setup = setup_with_cycles_ledger();
    let caller = Principal::from_text(USER_1).unwrap();
    pic_setup.ensure_user_profile(caller);

    // Call get_allowed_cycles
    let result = call_get_allowed_cycles(&pic_setup, caller);

    assert!(result.is_ok());
    let response = result.unwrap();
    assert_eq!(response.allowed_cycles, Nat::from(0u64));
}

#[test]
fn test_get_allowed_cycles_returns_correct_error_when_cycles_ledger_unavailable() {
    // Regular setup without cycles ledger
    let pic_setup = setup();
    let caller = Principal::from_text(USER_1).unwrap();
    pic_setup.ensure_user_profile(caller);

    // Call get_allowed_cycles - should fail since cycles ledger is not available
    let result = call_get_allowed_cycles(&pic_setup, caller);

    assert!(result.is_err());
    assert_eq!(
        result.unwrap_err(),
        GetAllowedCyclesError::FailedToContactCyclesLedger
    );
}

// -------------------------------------------------------------------------------------------------
// - Housekeeping integration tests
// -------------------------------------------------------------------------------------------------

/// Verify the canister remains responsive after multiple housekeeping timer
/// ticks, even when the cycles ledger is unavailable (every top-up attempt
/// fails). If the timestamp lock were not properly released on error,
/// housekeeping would be permanently stuck until the timeout expires.
#[test]
fn test_housekeeping_lock_resets_after_failed_topup() {
    let pic_setup = setup();
    let caller = controller();

    // Advance time past several hourly timer intervals and process messages.
    // Each tick fires the timer; the spawned housekeeping task will fail
    // (no cycles ledger) and must release the guard so the next tick can
    // spawn a new one.
    for _ in 0..3 {
        pic_setup.pic.advance_time(Duration::from_hours(1));
        for _ in 0..10 {
            pic_setup.pic.tick();
        }
    }

    // The canister should still be responsive.
    let response = pic_setup.query::<Stats>(caller, "stats", ());
    assert!(
        response.is_ok(),
        "canister should be responsive after repeated failed housekeeping: {:?}",
        response.unwrap_err()
    );
}

/// Verify that creating many user profiles in quick succession does not cause
/// the canister to become unresponsive, and that every profile is persisted.
#[test]
fn test_user_profile_creation_burst_keeps_canister_responsive() {
    let pic_setup = setup();

    for i in 0u8..60 {
        let caller = Principal::self_authenticating(i.to_string());
        let _ = pic_setup.update::<Result<UserProfile, CreateUserProfileError>>(
            caller,
            "create_user_profile",
            (),
        );
    }

    // Process any pending async tasks.
    for _ in 0..20 {
        pic_setup.pic.tick();
    }

    // The canister should still be responsive.
    let response = pic_setup.query::<Stats>(controller(), "stats", ());
    assert!(
        response.is_ok(),
        "canister should be responsive after burst of user profile creations: {:?}",
        response.unwrap_err()
    );
    let stats = response.unwrap();
    assert_eq!(
        stats.user_profile_count, 60,
        "all 60 profiles should have been created"
    );
}

/// After the cycles ledger becomes available, housekeeping should resume
/// successfully (lock was not permanently stuck from prior failures).
#[test]
fn test_housekeeping_resumes_after_cycles_ledger_becomes_available() {
    let pic_setup = BackendBuilder::default().with_cycles_ledger(true).deploy();
    let caller = controller();

    // Advance well past the first hourly interval and process messages, giving
    // the canister time to run housekeeping with a working cycles ledger.
    pic_setup.pic.advance_time(Duration::from_hours(2));
    for _ in 0..20 {
        pic_setup.pic.tick();
    }

    // The canister should respond normally and manual top_up should succeed.
    let response = pic_setup.update::<TopUpCyclesLedgerResult>(caller, "top_up_cycles_ledger", ());
    assert!(
        response.is_ok(),
        "manual top_up should succeed when cycles ledger is available"
    );
}

/// Regression test for the **automatic** (timer-driven) cycles-ledger top-up.
///
/// The hourly housekeeping timer must actually *deposit* cycles into the
/// backend's cycles-ledger account when the balance is below threshold — not
/// merely leave the canister responsive (which is all
/// `test_housekeeping_resumes_after_cycles_ledger_becomes_available` checks).
/// If the timer or its spawned task silently stops refilling the patron
/// account, it drains until threshold signing (BTC / EVM / SOL sends) fails
/// wallet-wide via `PatronPaysIcrc2Cycles`. This asserts the deposit happens.
#[test]
fn test_housekeeping_timer_deposits_into_cycles_ledger() {
    use candid::{decode_one, encode_one};

    let pic_setup = BackendBuilder::default().with_cycles_ledger(true).deploy();
    let backend_id = pic_setup.canister_id;
    // The cycles ledger is installed at its mainnet id in the test harness.
    let cycles_ledger_id =
        Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id");

    let balance_of = || -> Nat {
        let arg = encode_one(signer_payment_account(backend_id)).unwrap();
        let reply = pic_setup
            .pic
            .query_call(cycles_ledger_id, controller(), "icrc1_balance_of", arg)
            .expect("icrc1_balance_of query should succeed");
        decode_one(&reply).expect("decode cycles-ledger balance")
    };

    // Let the immediate (init) housekeeping top-up settle first, so `before`
    // already reflects it. The assertion then isolates the *hourly* interval,
    // rather than passing on the immediate run even if the interval is broken.
    for _ in 0..20 {
        pic_setup.pic.tick();
    }
    let before = balance_of();

    // Advancing past the hourly interval must trigger a further deposit.
    pic_setup.pic.advance_time(Duration::from_hours(1));
    for _ in 0..20 {
        pic_setup.pic.tick();
    }
    let after = balance_of();

    assert!(
        after > before,
        "hourly housekeeping timer must top up the cycles-ledger account \
         (before={before}, after={after})"
    );
}

/// The top-up keeps the frozen reserve plus a margin in the canister, here the 5T minimum: with
/// the balance below that it sends nothing, and above it it sends at most half of the excess.
#[test]
fn test_top_up_keeps_a_margin_over_the_frozen_reserve() {
    const T: u128 = 1_000_000_000_000;
    let pic_setup = setup_with_cycles_ledger();
    let zero = Nat::from(0u32);
    let backend_id = pic_setup.canister_id;
    let caller = controller();
    // Let the start-up housekeeping top-up settle first.
    for _ in 0..20 {
        pic_setup.pic.tick();
    }
    let status = || {
        pic_setup
            .pic
            .canister_status(backend_id, Some(caller))
            .expect("canister_status should succeed")
    };
    let kept_reserve = |status: &pocket_ic::CanisterStatusResult| -> Nat {
        let reserve = status.settings.freezing_threshold.clone()
            * status.idle_cycles_burned_per_day.clone()
            / Nat::from(86_400u32);
        let margin = (reserve.clone() / Nat::from(5u32)).max(Nat::from(5 * T));
        reserve + margin
    };
    let top_up = || match pic_setup
        .update::<TopUpCyclesLedgerResult>(caller, "top_up_cycles_ledger", ())
        .expect("top_up_cycles_ledger should be callable")
    {
        TopUpCyclesLedgerResult::Ok(response) => response.topped_up,
        TopUpCyclesLedgerResult::Err(err) => panic!("top-up failed: {err:?}"),
    };

    // A freezing threshold that puts the frozen reserve 2.5T below the balance: clear of the
    // freeze line, where the backend's own calls to the cycles ledger already fail, but less than
    // the 5T margin the top-up keeps above the reserve.
    let before = status();
    assert!(
        before.idle_cycles_burned_per_day > zero,
        "the backend should burn cycles while idle"
    );
    let freezing_threshold = (before.cycles.clone() - Nat::from(5 * T / 2)) * Nat::from(86_400u32)
        / before.idle_cycles_burned_per_day.clone();
    pic_setup
        .pic
        .update_canister_settings(
            backend_id,
            Some(caller),
            pocket_ic::CanisterSettings {
                freezing_threshold: Some(freezing_threshold),
                ..Default::default()
            },
        )
        .expect("setting the freezing threshold should succeed");

    assert_eq!(
        top_up(),
        zero,
        "nothing may be sent while the balance is below the reserve plus the margin"
    );

    // Cycles added above the reserve plus the margin: at most half of what is above it is sent.
    pic_setup.pic.add_cycles(backend_id, 4 * T);
    let funded = status();
    let max_send = (funded.cycles.clone() - kept_reserve(&funded)) / Nat::from(2u32);
    let sent = top_up();
    assert!(
        sent > zero && sent <= max_send,
        "expected a deposit of at most half the cycles above the reserve plus the margin \
         ({max_send}), got {sent}"
    );
}

/// Faithfully reproduces the production send outage.
///
/// BTC / EVM / SOL sends are signed by the chain-fusion signer, which charges
/// its fee by pulling cycles from the backend's **shared** cycles-ledger
/// account (the "patron") via `icrc2_transfer_from`, using the allowance
/// `allow_signing` grants it. When that shared pool is drained, every signing
/// operation fails with `InsufficientFunds` — the exact error users saw for
/// BTC and EVM sends. This test drives the real drain path (acting as the
/// signer) to reproduce the failure, then verifies the housekeeping top-up
/// refills the pool and signing recovers without manual intervention.
#[test]
fn test_signer_fee_pull_fails_when_patron_drained_and_recovers_after_topup() {
    use candid::{decode_one, encode_one, Nat};
    use ic_cycles_ledger_client::{Account as ClAccount, TransferFromArgs, TransferFromError};

    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let backend_id = pic_setup.canister_id;
    let signer = Principal::from_text(crate::utils::mock::SIGNER_CANISTER_ID).expect("signer id");
    let (user, chain) = register_ii_caller(&ii, b"patron-drain-device");
    let cycles_ledger_id =
        Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id");

    // Logging in makes the backend grant the signer an allowance to spend from
    // its shared cycles-ledger account on this user's behalf, and the
    // housekeeping top-up funds that shared account.
    call_create_user_profile(&pic_setup, user).expect("create user profile");
    call_allow_signing_with_delegation(&pic_setup, user, Some(chain))
        .expect("allow_signing should succeed");
    pic_setup.pic.advance_time(Duration::from_hours(1));
    for _ in 0..20 {
        pic_setup.pic.tick();
    }

    let patron = signer_payment_account(backend_id);
    let signer_account = ClAccount {
        owner: signer,
        subaccount: None,
    };

    let balance_of = |account: &ClAccount| -> Nat {
        let reply = pic_setup
            .pic
            .query_call(
                cycles_ledger_id,
                signer,
                "icrc1_balance_of",
                encode_one(account).unwrap(),
            )
            .expect("icrc1_balance_of query");
        decode_one(&reply).expect("decode balance")
    };

    // The signer pulls `amount` from the shared patron account on `spender`'s
    // behalf — the exact path the chain-fusion signer takes to charge a signing fee.
    let signer_pull =
        |spender: &Principal, amount: Nat| -> std::result::Result<Nat, TransferFromError> {
            let args = TransferFromArgs {
                to: signer_account.clone(),
                fee: None,
                spender_subaccount: Some(principal_to_subaccount(spender)),
                from: patron.clone(),
                memo: None,
                created_at_time: None,
                amount,
            };
            let reply = pic_setup
                .pic
                .update_call(
                    cycles_ledger_id,
                    signer,
                    "icrc2_transfer_from",
                    encode_one(args).unwrap(),
                )
                .expect("icrc2_transfer_from ingress");
            decode_one(&reply).expect("decode transfer_from result")
        };

    // About one signing operation's worth of cycles, the ledger transfer fee, and
    // the allowance `allow_signing` grants each user.
    let op_fee = Nat::from(81_000_000_000u64);
    let ledger_fee = Nat::from(1_000_000_000u64);
    let allowance = Nat::from(1_000_000_000_000u64);

    // The top-up funded the shared pool, so a signing-fee pull succeeds.
    let funded = balance_of(&patron);
    assert!(
        funded > op_fee,
        "patron pool should be funded by the housekeeping top-up (got {funded})"
    );
    signer_pull(&user, op_fee.clone()).expect("signing-fee pull should succeed while funded");

    // Empty the shared pool to (near) zero, simulating heavy signing load. Each
    // user's allowance caps what the signer may pull on that user's behalf, so
    // the pool empties through the allowances of several users.
    let mut spenders = 0;
    while balance_of(&patron) > op_fee {
        assert!(spenders < 10, "the pool should empty within 10 allowances");
        let spender =
            sign_in_with_allowance(&pic_setup, &ii, &format!("patron-spender-{spenders}"));
        let amount = std::cmp::min(
            balance_of(&patron) - ledger_fee.clone(),
            allowance.clone() - ledger_fee.clone(),
        );
        signer_pull(&spender, amount).expect("pull should succeed");
        spenders += 1;
    }

    // Now the pool is empty: the next signing-fee pull fails with the exact
    // error users saw in production.
    let drained = balance_of(&patron);
    assert!(drained < op_fee, "pool should be drained (got {drained})");
    match signer_pull(&user, op_fee.clone()) {
        Err(TransferFromError::InsufficientFunds { balance }) => {
            assert_eq!(balance, drained, "error should report the drained balance");
        }
        other => panic!("expected InsufficientFunds, got {other:?}"),
    }

    // Recovery: the hourly housekeeping top-up refills the shared pool and
    // signing works again — no manual intervention. In production the backend
    // canister holds ample raw cycles (tens of T); mirror that so the top-up
    // has cycles to forward (the tiny default test budget is otherwise spent by
    // repeated top-ups and time-advance burn).
    pic_setup.pic.add_cycles(backend_id, 100_000_000_000_000);
    pic_setup.pic.advance_time(Duration::from_hours(1));
    for _ in 0..20 {
        pic_setup.pic.tick();
    }
    let refilled = balance_of(&patron);
    assert!(
        refilled > op_fee,
        "housekeeping top-up should refill the pool (got {refilled})"
    );
    signer_pull(&user, op_fee).expect("signing-fee pull should succeed after top-up");
}

/// Signer calls are paid from the backend's signer-payment subaccount: housekeeping funds it and
/// `allow_signing` grants from it. Nothing funds the default account any more, so the allowances
/// granted from it before this change have nothing left to pay with once it is spent.
#[test]
fn test_signer_is_paid_from_the_signer_payment_subaccount_only() {
    use ic_cycles_ledger_client::{TransferFromArgs, TransferFromError};

    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let backend_id = pic_setup.canister_id;
    let signer = Principal::from_text(crate::utils::mock::SIGNER_CANISTER_ID).expect("signer id");
    let cycles_ledger_id =
        Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id");
    let (user, chain) = register_ii_caller(&ii, b"signer-payment-subaccount-device");

    call_create_user_profile(&pic_setup, user).expect("create user profile");
    call_allow_signing_with_delegation(&pic_setup, user, Some(chain))
        .expect("allow_signing should succeed");
    // Includes an hourly housekeeping run on top of the one at start-up.
    pic_setup.pic.advance_time(Duration::from_hours(1));
    for _ in 0..20 {
        pic_setup.pic.tick();
    }

    let default_account = Account {
        owner: backend_id,
        subaccount: None,
    };
    let balance_of = |account: &Account| -> Nat {
        let reply = pic_setup
            .pic
            .query_call(
                cycles_ledger_id,
                signer,
                "icrc1_balance_of",
                encode_one(account).unwrap(),
            )
            .expect("icrc1_balance_of query");
        decode_one(&reply).expect("decode balance")
    };
    // One signing operation's worth of cycles, pulled the way the signer charges its fee.
    let signer_pull = |from: Account| -> std::result::Result<Nat, TransferFromError> {
        let args = TransferFromArgs {
            to: Account {
                owner: signer,
                subaccount: None,
            },
            fee: None,
            spender_subaccount: Some(principal_to_subaccount(&user)),
            from,
            memo: None,
            created_at_time: None,
            amount: Nat::from(81_000_000_000u64),
        };
        let reply = pic_setup
            .pic
            .update_call(
                cycles_ledger_id,
                signer,
                "icrc2_transfer_from",
                encode_one(args).unwrap(),
            )
            .expect("icrc2_transfer_from ingress");
        decode_one(&reply).expect("decode transfer_from result")
    };

    assert_eq!(
        balance_of(&default_account),
        Nat::from(0u64),
        "housekeeping must not fund the default account"
    );
    assert!(
        balance_of(&signer_payment_account(backend_id)) > 81_000_000_000u64,
        "housekeeping should fund the signer-payment subaccount"
    );
    signer_pull(signer_payment_account(backend_id))
        .expect("the signer should be paid from the signer-payment subaccount");
    let from_default = signer_pull(default_account);
    assert!(
        matches!(
            from_default,
            Err(TransferFromError::InsufficientAllowance { .. }
                | TransferFromError::InsufficientFunds { .. })
        ),
        "the default account should pay nothing, got {from_default:?}"
    );
}

/// The balance of `account` on the cycles ledger.
fn cycles_ledger_balance(pic_setup: &PicBackend, account: &Account) -> Nat {
    let reply = pic_setup
        .pic
        .query_call(
            Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id"),
            Principal::anonymous(),
            "icrc1_balance_of",
            encode_one(account).unwrap(),
        )
        .expect("icrc1_balance_of query");
    decode_one(&reply).expect("decode balance")
}

/// Charges `user`'s allowance on the signer-payment subaccount the way the signer charges its fee,
/// into the signer's own account.
fn signer_pull(
    pic_setup: &PicBackend,
    user: Principal,
    amount: u64,
) -> std::result::Result<Nat, ic_cycles_ledger_client::TransferFromError> {
    let signer = Principal::from_text(crate::utils::mock::SIGNER_CANISTER_ID).expect("signer id");
    let args = ic_cycles_ledger_client::TransferFromArgs {
        to: Account {
            owner: signer,
            subaccount: None,
        },
        fee: None,
        spender_subaccount: Some(principal_to_subaccount(&user)),
        from: signer_payment_account(pic_setup.canister_id),
        memo: None,
        created_at_time: None,
        amount: Nat::from(amount),
    };
    let reply = pic_setup
        .pic
        .update_call(
            Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id"),
            signer,
            "icrc2_transfer_from",
            encode_one(args).unwrap(),
        )
        .expect("icrc2_transfer_from ingress");
    decode_one(&reply).expect("decode transfer_from result")
}

/// Sends `amount` from the signer's own account to `to`.
fn signer_transfer(
    pic_setup: &PicBackend,
    to: Account,
    amount: u64,
) -> std::result::Result<Nat, ic_cycles_ledger_client::TransferError> {
    let signer = Principal::from_text(crate::utils::mock::SIGNER_CANISTER_ID).expect("signer id");
    let args = ic_cycles_ledger_client::TransferArgs {
        to,
        fee: None,
        memo: None,
        from_subaccount: None,
        created_at_time: None,
        amount: Nat::from(amount),
    };
    let reply = pic_setup
        .pic
        .update_call(
            Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id"),
            signer,
            "icrc1_transfer",
            encode_one(args).unwrap(),
        )
        .expect("icrc1_transfer ingress");
    decode_one(&reply).expect("decode transfer result")
}

/// A controller's top-up, which should succeed.
fn controller_top_up(pic_setup: &PicBackend) {
    let response = pic_setup
        .update::<TopUpCyclesLedgerResult>(controller(), "top_up_cycles_ledger", ())
        .expect("top_up_cycles_ledger should be callable");
    assert!(
        matches!(response, TopUpCyclesLedgerResult::Ok(_)),
        "top-up failed: {response:?}"
    );
}

/// A backend whose default account holds more than 5T, as it held before the signer-payment
/// subaccount, and whose subaccount is funded. Returns it with what the default account holds.
fn setup_with_default_account_above_5t() -> (PicBackend, u64) {
    const T: u64 = 1_000_000_000_000;
    const FEE: u64 = 100_000_000;
    // What one 1T allowance lets the signer take, the fee included.
    const PULL: u64 = T - FEE;
    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let backend_id = pic_setup.canister_id;
    // Let the start-up housekeeping top-up settle, then fund the subaccount for six pulls.
    for _ in 0..20 {
        pic_setup.pic.tick();
    }
    pic_setup.pic.add_cycles(backend_id, u128::from(30 * T));
    controller_top_up(&pic_setup);

    // The signer charges users' allowances, two each, and hands the cycles on to the default
    // account.
    for device in [
        b"default-move-device-1".as_slice(),
        b"default-move-device-2".as_slice(),
        b"default-move-device-3".as_slice(),
    ] {
        let (user, chain) = register_ii_caller(&ii, device);
        call_create_user_profile(&pic_setup, user).expect("create user profile");
        for _ in 0..2 {
            let response =
                call_allow_signing_with_delegation(&pic_setup, user, Some(chain.clone()))
                    .expect("allow_signing should succeed");
            assert_eq!(response.status, AllowSigningStatus::Executed);
            signer_pull(&pic_setup, user, PULL)
                .expect("the signer should be paid from the signer-payment subaccount");
        }
    }
    let held = 6 * PULL - FEE;
    let default_account = Account {
        owner: backend_id,
        subaccount: None,
    };
    signer_transfer(&pic_setup, default_account.clone(), held)
        .expect("the signer should hand the cycles on to the default account");
    assert_eq!(
        cycles_ledger_balance(&pic_setup, &default_account),
        Nat::from(held)
    );
    (pic_setup, held)
}

/// The top-up moves what the default account, which paid for signer calls before, holds above 5T
/// to the signer-payment subaccount, and leaves 5T there for tabs still running a frontend that
/// pays from it.
#[test]
fn test_top_up_moves_the_default_account_balance_above_5t_to_the_payment_subaccount() {
    const T: u64 = 1_000_000_000_000;
    const FEE: u64 = 100_000_000;
    let (pic_setup, held) = setup_with_default_account_above_5t();
    let backend_id = pic_setup.canister_id;
    let default_account = Account {
        owner: backend_id,
        subaccount: None,
    };

    let before = cycles_ledger_balance(&pic_setup, &signer_payment_account(backend_id));
    controller_top_up(&pic_setup);

    assert_eq!(
        cycles_ledger_balance(&pic_setup, &default_account),
        Nat::from(5 * T),
        "the top-up should leave 5T on the default account"
    );
    let after = cycles_ledger_balance(&pic_setup, &signer_payment_account(backend_id));
    assert!(
        after >= before.clone() + Nat::from(held - 5 * T - FEE),
        "the subaccount should receive the default account's balance above 5T less the fee \
         (before={before}, after={after})"
    );
}

/// Two top-ups that overlap move the default account's balance once: the second finds the move
/// in flight and skips it, so the 5T kept for the previous frontend stay.
#[test]
fn test_overlapping_top_ups_move_the_default_account_balance_once() {
    use candid::{decode_one, encode_args};

    const T: u64 = 1_000_000_000_000;
    let (pic_setup, _) = setup_with_default_account_above_5t();
    let backend_id = pic_setup.canister_id;
    let submit_top_up = || {
        pic_setup
            .pic
            .submit_call(
                backend_id,
                controller(),
                "top_up_cycles_ledger",
                encode_args(()).unwrap(),
            )
            .expect("top_up_cycles_ledger should be accepted")
    };

    let first = submit_top_up();
    // A round apart, so the two transfers would carry different `created_at_time`s and the cycles
    // ledger would not refuse the second as a duplicate of the first.
    pic_setup.pic.tick();
    let second = submit_top_up();
    for call in [first, second] {
        let reply = pic_setup
            .pic
            .await_call(call)
            .expect("top_up_cycles_ledger should reply");
        let result: TopUpCyclesLedgerResult = decode_one(&reply).unwrap();
        assert!(
            matches!(result, TopUpCyclesLedgerResult::Ok(_)),
            "top-up failed: {result:?}"
        );
    }

    assert_eq!(
        cycles_ledger_balance(
            &pic_setup,
            &Account {
                owner: backend_id,
                subaccount: None,
            }
        ),
        Nat::from(5 * T),
        "overlapping top-ups should leave 5T on the default account"
    );
}

/// `allow_signing` is the only path to a cycles allowance — creating a user profile grants
/// nothing — so a caller that cannot present a valid II delegation chain must be rejected.
#[test]
fn test_allow_signing_requires_ii_delegation() {
    let (pic_setup, ii) = setup_with_ii();
    let (caller, _chain) = register_ii_caller(&ii, b"allow-signing-no-delegation-device");

    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    let result = call_allow_signing(&pic_setup, caller);

    assert!(
        matches!(
            result,
            Err(AllowSigningError::InvalidDelegationChain { .. })
        ),
        "expected InvalidDelegationChain, got {result:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - Rate-limit integration tests for allow_signing
// -------------------------------------------------------------------------------------------------

/// Calling `allow_signing` more than 2 times within a day must return
/// `AllowSigningError::RateLimited` with the expected payload fields.
///
/// Note: `create_user_profile` has no signer side effects, so the full budget
/// of 2 entries is available to the explicit calls below.
#[test]
fn test_allow_signing_rate_limited_after_exceeding_limit() {
    let (pic_setup, ii) = setup_with_ii();
    let (caller, chain) = register_ii_caller(&ii, b"rate-limit-exceed-device");

    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    // 2 explicit calls should still be within the business limit.
    for i in 0..2 {
        let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
        assert!(
            !matches!(result, Err(AllowSigningError::RateLimited(_))),
            "call {i} (0-indexed) should not be rate-limited: {result:?}",
        );
    }

    // The next call exceeds 2 total and must be rate-limited by the business limiter.
    let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    match result {
        Err(AllowSigningError::RateLimited(RateLimitError {
            max_calls,
            window_ns,
            caller: err_caller,
        })) => {
            assert_eq!(max_calls, 2, "rate limit should allow 2 calls");
            assert_eq!(
                window_ns,
                24 * 60 * 60 * 1_000_000_000,
                "rate limit window should be one day"
            );
            assert_eq!(err_caller, caller, "error should reference the caller");
        }
        other => panic!("expected AllowSigningError::RateLimited, got {other:?}"),
    }
}

/// Verify that a different principal is independently tracked and not blocked
/// by the first principal's exhausted rate limit.
#[test]
fn test_allow_signing_rate_limit_is_per_caller() {
    let (pic_setup, ii) = setup_with_ii();
    let (caller_a, chain_a) = register_ii_caller(&ii, b"rate-limit-per-caller-a");
    let (caller_b, chain_b) = register_ii_caller(&ii, b"rate-limit-per-caller-b");

    call_create_user_profile(&pic_setup, caller_a).expect("profile A");
    call_create_user_profile(&pic_setup, caller_b).expect("profile B");

    // Exhaust caller_a's 2 entries, then confirm the next is blocked.
    for _ in 0..2 {
        let _ = call_allow_signing_with_delegation(&pic_setup, caller_a, Some(chain_a.clone()));
    }
    assert!(
        matches!(
            call_allow_signing_with_delegation(&pic_setup, caller_a, Some(chain_a.clone())),
            Err(AllowSigningError::RateLimited(_))
        ),
        "caller_a should be rate-limited"
    );

    // caller_b has its own untouched budget.
    let result = call_allow_signing_with_delegation(&pic_setup, caller_b, Some(chain_b.clone()));
    assert!(
        !matches!(result, Err(AllowSigningError::RateLimited(_))),
        "caller_b should not be rate-limited: {result:?}"
    );
}

/// When the caller already has sufficient cycles allowance (above
/// `SUFFICIENT_CYCLES_THRESHOLD`), `allow_signing` should return `Skipped`
/// without consuming a rate-limit entry — even when called more times than
/// the rate limit would normally permit.
#[test]
fn test_allow_signing_skips_rate_limit_when_allowance_sufficient() {
    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let (caller, chain) = register_ii_caller(&ii, b"skip-rate-limit-device");

    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    // Establish the allowance above SUFFICIENT_CYCLES_THRESHOLD (0.5 T cycles). This consumes
    // the first of the 2 rate-limit entries; the remaining calls below must short-circuit before
    // the limiter is consulted, so they never exhaust the other one.
    call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()))
        .expect("allow_signing should succeed");

    // Confirm the allowance is indeed above threshold.
    let allowance =
        call_get_allowed_cycles(&pic_setup, caller).expect("get_allowed_cycles should succeed");
    let expected = Nat::from(1_000_000_000_000_u64);
    assert_eq!(
        allowance.allowed_cycles, expected,
        "unexpected allowance after allow_signing; expected {expected}, got {}",
        allowance.allowed_cycles
    );

    // Call allow_signing well beyond the 2-call rate limit.
    // None of these should be rate-limited because the allowance check
    // short-circuits before the rate limiter is consulted.
    for i in 0..6 {
        let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
        assert!(
            !matches!(result, Err(AllowSigningError::RateLimited(_))),
            "call {i} should not be rate-limited when allowance is sufficient: {result:?}",
        );
    }
}

// -------------------------------------------------------------------------------------------------
// - Expiry of the allowance granted by allow_signing
// -------------------------------------------------------------------------------------------------

const MINUTE_NS: u64 = 60 * 1_000_000_000;
const HOUR_NS: u64 = 60 * MINUTE_NS;
const ALLOWANCE_VALIDITY_NS: u64 = 25 * HOUR_NS;

#[test]
fn test_allow_signing_grants_an_allowance_that_expires_after_25_hours() {
    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let (caller, chain) = register_ii_caller(&ii, b"allowance-expiry-device");
    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    let before_ns = now_ns(&pic_setup);
    let response = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain))
        .expect("allow_signing should succeed");
    let after_ns = now_ns(&pic_setup);

    assert_eq!(response.status, AllowSigningStatus::Executed);
    let allowance = signer_allowance(&pic_setup, caller);
    assert_eq!(allowance.allowance, Nat::from(1_000_000_000_000_u64));
    let expires_at = allowance.expires_at.expect("the allowance should expire");
    assert!(
        (before_ns + ALLOWANCE_VALIDITY_NS..=after_ns + ALLOWANCE_VALIDITY_NS).contains(&expires_at),
        "expected expiry 25 hours after the grant, got {expires_at} for a grant between {before_ns} \
         and {after_ns}"
    );

    // Once expired, the allowance is worth nothing to the signer.
    pic_setup
        .pic
        .advance_time(Duration::from_nanos(expires_at - now_ns(&pic_setup) + 1));
    pic_setup.pic.tick();
    assert_eq!(
        signer_allowance(&pic_setup, caller).allowance,
        Nat::from(0u64)
    );
}

/// An allowance is kept while it has at least an hour left, the longest frontend session, and
/// renewed for another 25 hours once it has less.
#[test]
fn test_allow_signing_renews_an_allowance_that_expires_within_an_hour() {
    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let (user_number, device_principal) = ii.register_identity(b"allowance-renewal-device");
    // A delegation lasts less than the hours this test skips, so each call gets a fresh one.
    let fresh_chain = || {
        ii.get_delegation_chain(
            user_number,
            device_principal,
            b"allowance-renewal-session",
            "https://oisy.com",
            None,
        )
    };
    let caller = Principal::self_authenticating(&fresh_chain().public_key);
    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    let first = call_allow_signing_with_delegation(&pic_setup, caller, Some(fresh_chain()))
        .expect("allow_signing should succeed");
    assert_eq!(first.status, AllowSigningStatus::Executed);
    let first_expires_at = signer_allowance(&pic_setup, caller)
        .expires_at
        .expect("the allowance should expire");

    // A little more than an hour left: the allowance is kept.
    pic_setup.pic.advance_time(Duration::from_nanos(
        first_expires_at - now_ns(&pic_setup) - HOUR_NS - 5 * MINUTE_NS,
    ));
    let kept = call_allow_signing_with_delegation(&pic_setup, caller, Some(fresh_chain()))
        .expect("allow_signing should succeed");
    assert_eq!(kept.status, AllowSigningStatus::Skipped);
    assert_eq!(
        signer_allowance(&pic_setup, caller).expires_at,
        Some(first_expires_at)
    );

    // Less than an hour left: a new allowance is granted for another 25 hours.
    pic_setup.pic.advance_time(Duration::from_mins(10));
    let before_ns = now_ns(&pic_setup);
    let renewed = call_allow_signing_with_delegation(&pic_setup, caller, Some(fresh_chain()))
        .expect("allow_signing should succeed");
    assert_eq!(renewed.status, AllowSigningStatus::Executed);
    let renewed_allowance = signer_allowance(&pic_setup, caller);
    assert_eq!(
        renewed_allowance.allowance,
        Nat::from(1_000_000_000_000_u64)
    );
    assert!(
        renewed_allowance
            .expires_at
            .is_some_and(|expires_at| expires_at >= before_ns + ALLOWANCE_VALIDITY_NS),
        "expected a new 25-hour expiry, got {:?}",
        renewed_allowance.expires_at
    );
}

/// The signer spends `amount` of `user`'s allowance from the backend's signer-payment subaccount,
/// as it does to charge a signing fee.
fn signer_spends(pic_setup: &PicBackend, user: &Principal, amount: u64) {
    use candid::{decode_one, encode_one};
    use ic_cycles_ledger_client::{Account as ClAccount, TransferFromArgs, TransferFromError};

    let signer = Principal::from_text(crate::utils::mock::SIGNER_CANISTER_ID).expect("signer id");
    let cycles_ledger_id =
        Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").expect("cycles ledger id");
    let args = TransferFromArgs {
        to: ClAccount {
            owner: signer,
            subaccount: None,
        },
        fee: None,
        spender_subaccount: Some(principal_to_subaccount(user)),
        from: signer_payment_account(pic_setup.canister_id),
        memo: None,
        created_at_time: None,
        amount: Nat::from(amount),
    };
    let reply = pic_setup
        .pic
        .update_call(
            cycles_ledger_id,
            signer,
            "icrc2_transfer_from",
            encode_one(args).unwrap(),
        )
        .expect("icrc2_transfer_from ingress");
    let result: Result<Nat, TransferFromError> = decode_one(&reply).expect("decode result");
    result.expect("the signer should be able to spend the allowance");
}

/// Two `allow_signing` calls of one caller that arrive together, one from each of two browser
/// tabs, set the allowance once and use one of the caller's two daily approvals: the second call
/// waits for the first and returns the allowance it set. Sequential calls go on as before: the
/// next low allowance gets the second approval, and the one after that is refused.
#[test]
fn test_allow_signing_calls_that_arrive_together_use_one_daily_approval() {
    use candid::{decode_one, encode_one};
    use shared::types::pow::AllowSigningStatus;

    let (pic_setup, ii) = setup_with_ii_and_cycles_ledger();
    let (user_number, device_principal) = ii.register_identity(b"two-tabs-device");
    // Each tab signs in with its own session key: the calls differ, the caller is the same.
    let chains = [b"two-tabs-session-1", b"two-tabs-session-2"].map(|session_pubkey| {
        ii.get_delegation_chain(
            user_number,
            device_principal,
            session_pubkey,
            "https://oisy.com",
            None,
        )
    });
    let caller = Principal::self_authenticating(&chains[0].public_key);
    assert_eq!(
        Principal::self_authenticating(&chains[1].public_key),
        caller,
        "both tabs call as one principal"
    );
    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");
    let allowance = Nat::from(1_000_000_000_000_u64);

    let submitted: Vec<_> = chains
        .iter()
        .map(|chain| {
            let request = Some(AllowSigningRequest {
                ii_delegation_chain: Some(chain.clone()),
            });
            pic_setup
                .pic
                .submit_call(
                    pic_setup.canister_id(),
                    caller,
                    "allow_signing",
                    encode_one(request).unwrap(),
                )
                .expect("allow_signing should be accepted")
        })
        .collect();
    let statuses: Vec<_> = submitted
        .into_iter()
        .map(|call| {
            let reply = pic_setup
                .pic
                .await_call(call)
                .expect("allow_signing should reach the handler");
            let result: Result<AllowSigningResponse, AllowSigningError> =
                decode_one(&reply).unwrap();
            let response = result.expect("allow_signing should succeed in both tabs");
            assert_eq!(
                response.allowed_cycles, allowance,
                "each tab learns the allowance that was set"
            );
            response.status
        })
        .collect();
    // The calls run in either order.
    assert!(
        matches!(
            statuses.as_slice(),
            [AllowSigningStatus::Executed, AllowSigningStatus::Skipped]
                | [AllowSigningStatus::Skipped, AllowSigningStatus::Executed]
        ),
        "one call sets the allowance and the other returns it; got {statuses:?}"
    );

    // Spending 600B leaves 399B (the ledger fee comes on top), below the 500B threshold.
    signer_spends(&pic_setup, &caller, 600_000_000_000);
    let second = call_allow_signing_with_delegation(&pic_setup, caller, Some(chains[0].clone()))
        .expect("the second daily approval is still left");
    assert_eq!(second.status, AllowSigningStatus::Executed);
    assert_eq!(second.allowed_cycles, allowance);

    signer_spends(&pic_setup, &caller, 600_000_000_000);
    let third = call_allow_signing_with_delegation(&pic_setup, caller, Some(chains[0].clone()));
    assert!(
        matches!(third, Err(AllowSigningError::RateLimited(_))),
        "both daily approvals are used; got {third:?}"
    );
}

/// After the one-day window elapses, the same principal should be able to
/// call `allow_signing` again without being rate-limited.
#[test]
fn test_allow_signing_rate_limit_resets_after_window() {
    let (pic_setup, ii) = setup_with_ii();
    // The session outlasts the window, so the call after it still carries a valid chain.
    let (caller, chain) = ii.sign_in("rate-limit-window", Some(TWO_DAYS_NS));

    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    // Use both entries, then confirm the next is blocked.
    for _ in 0..2 {
        let _ = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    }
    assert!(
        matches!(
            call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone())),
            Err(AllowSigningError::RateLimited(_))
        ),
        "should be rate-limited before window elapses"
    );

    // Advance time past the one-day window.
    pic_setup
        .pic
        .advance_time(Duration::from_secs(24 * 60 * 60 + 1));
    for _ in 0..5 {
        pic_setup.pic.tick();
    }

    // The next call should pass the rate-limit check again.
    let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    assert!(
        !matches!(
            result,
            Err(AllowSigningError::RateLimited(_)
                | AllowSigningError::InvalidDelegationChain { .. })
        ),
        "should not be rate-limited after window elapses: {result:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - Guard rate-limit integration tests for allow_signing
// -------------------------------------------------------------------------------------------------

/// When the business limiter (2/day) fires, the guard (10/min) should not
/// interfere: the error must be `RateLimited`, not `RateLimitedByGuard`.
///
/// The guard is checked first in code, but since it is more permissive for
/// short bursts, the business limiter is the one that rejects first in normal
/// usage.  The guard protects against rapid automated abuse.
#[test]
fn test_allow_signing_guard_does_not_interfere_with_business_limiter() {
    let (pic_setup, ii) = setup_with_ii();
    let (caller, chain) = register_ii_caller(&ii, b"guard-no-interfere-device");

    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    // Exhaust the business limiter (2 explicit entries).
    for _ in 0..2 {
        let _ = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    }

    // The 3rd call must hit the business limiter, NOT the guard.
    let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    assert!(
        matches!(result, Err(AllowSigningError::RateLimited(_))),
        "expected RateLimited (business), got {result:?}"
    );
}

/// After the business limiter window (1 day) elapses, the guard entries have
/// long expired (1-minute window), so neither limiter blocks the caller.
#[test]
fn test_allow_signing_guard_resets_independently_of_business_limiter() {
    let (pic_setup, ii) = setup_with_ii();
    // The session outlasts the window, so the call after it still carries a valid chain.
    let (caller, chain) = ii.sign_in("guard-resets", Some(TWO_DAYS_NS));

    call_create_user_profile(&pic_setup, caller).expect("Failed to create user profile");

    // Exhaust the business limiter.
    for _ in 0..2 {
        let _ = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    }
    assert!(
        matches!(
            call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone())),
            Err(AllowSigningError::RateLimited(_))
        ),
        "should be rate-limited"
    );

    // Advance past both windows (> 1 day covers both the 1-min guard and
    // the 1-day business window).
    pic_setup
        .pic
        .advance_time(Duration::from_secs(24 * 60 * 60 + 1));
    for _ in 0..5 {
        pic_setup.pic.tick();
    }

    // Both limiters should have reset; the next call passes.
    let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(chain.clone()));
    assert!(
        !matches!(
            result,
            Err(AllowSigningError::RateLimited(_)
                | AllowSigningError::RateLimitedByGuard(_)
                | AllowSigningError::InvalidDelegationChain { .. })
        ),
        "should not be rate-limited after both windows elapse: {result:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - Rate-limit integration tests for get_allowed_cycles
// -------------------------------------------------------------------------------------------------

/// Calling `get_allowed_cycles` more than 10 times within a minute must return
/// `GetAllowedCyclesError::RateLimited` with the expected payload fields.
#[test]
fn test_get_allowed_cycles_rate_limited_after_exceeding_limit() {
    let pic_setup = setup_with_cycles_ledger();
    let caller = Principal::from_text(USER_1).unwrap();
    pic_setup.ensure_user_profile(caller);

    // 10 calls within the window should succeed (rate limit: 10/min).
    for i in 0..10 {
        let result = call_get_allowed_cycles(&pic_setup, caller);
        assert!(
            result.is_ok(),
            "call {i} within the rate-limit window should succeed: {result:?}",
        );
    }

    // The 11th call must be rate-limited.
    let result = call_get_allowed_cycles(&pic_setup, caller);
    match result {
        Err(GetAllowedCyclesError::RateLimited(RateLimitError {
            max_calls,
            window_ns,
            caller: err_caller,
        })) => {
            assert_eq!(max_calls, 10, "rate limit should allow 10 calls");
            assert_eq!(
                window_ns,
                60 * 1_000_000_000,
                "rate limit window should be one minute"
            );
            assert_eq!(err_caller, caller, "error should reference the caller");
        }
        other => panic!("expected GetAllowedCyclesError::RateLimited, got {other:?}"),
    }
}

/// After the one-minute window elapses, `get_allowed_cycles` should succeed again.
#[test]
fn test_get_allowed_cycles_rate_limit_resets_after_window() {
    let pic_setup = setup_with_cycles_ledger();
    let caller = Principal::from_text(USER_1).unwrap();
    pic_setup.ensure_user_profile(caller);

    // Exhaust the rate limit.
    for _ in 0..10 {
        let _ = call_get_allowed_cycles(&pic_setup, caller);
    }
    assert!(
        matches!(
            call_get_allowed_cycles(&pic_setup, caller),
            Err(GetAllowedCyclesError::RateLimited(_))
        ),
        "should be rate-limited before window elapses"
    );

    // Advance time past the one-minute window.
    pic_setup.pic.advance_time(Duration::from_secs(61));
    for _ in 0..5 {
        pic_setup.pic.tick();
    }

    let result = call_get_allowed_cycles(&pic_setup, caller);
    assert!(
        !matches!(result, Err(GetAllowedCyclesError::RateLimited(_))),
        "should not be rate-limited after window elapses: {result:?}"
    );
}

/// Different callers should have independent rate-limit buckets for `get_allowed_cycles`.
#[test]
fn test_get_allowed_cycles_rate_limit_is_per_caller() {
    let pic_setup = setup_with_cycles_ledger();
    let caller_a = Principal::from_text(USER_1).unwrap();
    let caller_b = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller_a);
    pic_setup.ensure_user_profile(caller_b);

    // Exhaust caller_a's rate limit.
    for _ in 0..10 {
        let _ = call_get_allowed_cycles(&pic_setup, caller_a);
    }
    assert!(
        matches!(
            call_get_allowed_cycles(&pic_setup, caller_a),
            Err(GetAllowedCyclesError::RateLimited(_))
        ),
        "caller_a should be rate-limited"
    );

    // caller_b should still be allowed.
    let result = call_get_allowed_cycles(&pic_setup, caller_b);
    assert!(
        !matches!(result, Err(GetAllowedCyclesError::RateLimited(_))),
        "caller_b should not be rate-limited: {result:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - Rate-limit integration tests for top_up_cycles_ledger
// -------------------------------------------------------------------------------------------------

/// Calling `top_up_cycles_ledger` more than 5 times within a minute must return
/// `TopUpCyclesLedgerError::RateLimited`.
#[test]
fn test_top_up_cycles_ledger_rate_limited_after_exceeding_limit() {
    let pic_setup = BackendBuilder::default().with_cycles_ledger(true).deploy();
    let caller = controller();

    // Use a threshold of 0 so the cycles-ledger balance is always considered
    // sufficient and no cycles are actually spent on the inter-canister
    // deposit call. This keeps the canister's cycle balance stable across
    // the burst, isolating the test to the rate-limit behaviour.
    let request = TopUpCyclesLedgerRequest {
        threshold: Some(Nat::from(0u64)),
        percentage: None,
    };

    // 5 calls within the window should succeed (rate limit: 5/min).
    for i in 0..5 {
        let result = pic_setup.update::<TopUpCyclesLedgerResult>(
            caller,
            "top_up_cycles_ledger",
            Some(request.clone()),
        );
        assert!(
            matches!(result, Ok(TopUpCyclesLedgerResult::Ok(_))),
            "call {i} within the rate-limit window should succeed: {result:?}",
        );
    }

    // The 6th call must be rate-limited.
    let result = pic_setup.update::<TopUpCyclesLedgerResult>(
        caller,
        "top_up_cycles_ledger",
        Some(request.clone()),
    );
    match result {
        Ok(TopUpCyclesLedgerResult::Err(TopUpCyclesLedgerError::RateLimited(ref e))) => {
            assert_eq!(e.max_calls, 5, "rate limit should allow 5 calls");
            assert_eq!(
                e.window_ns,
                60 * 1_000_000_000,
                "rate limit window should be one minute"
            );
            assert_eq!(e.caller, caller, "error should reference the caller");
        }
        other => panic!("expected TopUpCyclesLedgerError::RateLimited, got {other:?}"),
    }
}

/// After the one-minute window elapses, `top_up_cycles_ledger` should succeed again.
#[test]
fn test_top_up_cycles_ledger_rate_limit_resets_after_window() {
    let pic_setup = BackendBuilder::default().with_cycles_ledger(true).deploy();
    let caller = controller();

    // Exhaust the rate limit.
    for _ in 0..5 {
        let _ = pic_setup.update::<TopUpCyclesLedgerResult>(caller, "top_up_cycles_ledger", ());
    }
    assert!(
        matches!(
            pic_setup.update::<TopUpCyclesLedgerResult>(caller, "top_up_cycles_ledger", ()),
            Ok(TopUpCyclesLedgerResult::Err(
                TopUpCyclesLedgerError::RateLimited(_)
            ))
        ),
        "should be rate-limited before window elapses"
    );

    // Advance time past the one-minute window.
    pic_setup.pic.advance_time(Duration::from_secs(61));
    for _ in 0..5 {
        pic_setup.pic.tick();
    }

    let result = pic_setup.update::<TopUpCyclesLedgerResult>(caller, "top_up_cycles_ledger", ());
    assert!(
        !matches!(
            result,
            Ok(TopUpCyclesLedgerResult::Err(
                TopUpCyclesLedgerError::RateLimited(_)
            ))
        ),
        "should not be rate-limited after window elapses: {result:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - II delegation chain integration tests for allow_signing
// -------------------------------------------------------------------------------------------------

#[test]
fn test_allow_signing_requires_delegation_chain() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let result = call_allow_signing_with_delegation(&pic_setup, caller, None);

    assert!(
        matches!(
            result,
            Err(AllowSigningError::InvalidDelegationChain { .. })
        ),
        "Expected InvalidDelegationChain error, got: {result:?}"
    );
}

#[test]
fn test_allow_signing_enforces_guard_under_production_config() {
    let pic_setup = setup_with_production_config();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let result = call_allow_signing_with_delegation(&pic_setup, caller, None);

    assert!(
        matches!(
            result,
            Err(AllowSigningError::InvalidDelegationChain { .. })
        ),
        "Guard is enforced in production, expected InvalidDelegationChain: {result:?}"
    );
}

#[test]
fn test_allow_signing_controller_bypasses_delegation_check() {
    let pic_setup = setup();
    pic_setup.ensure_user_profile(controller());

    let result = call_allow_signing_with_delegation(&pic_setup, controller(), None);

    assert!(
        !matches!(
            result,
            Err(AllowSigningError::InvalidDelegationChain { .. })
        ),
        "Controller should bypass delegation check, got: {result:?}"
    );
}

#[test]
fn test_allow_signing_with_valid_delegation() {
    let (pic_setup, ii) = setup_with_ii();

    let device_pubkey = b"test-device-key-for-allow-signing";
    let (user_number, device_principal) = ii.register_identity(device_pubkey);

    let session_pubkey = b"test-session-key-allow-signing";

    let delegation_chain = ii.get_delegation_chain(
        user_number,
        device_principal,
        session_pubkey,
        "https://oisy.com",
        None,
    );

    let caller = Principal::self_authenticating(&delegation_chain.public_key);
    pic_setup.ensure_user_profile(caller);

    let result = call_allow_signing_with_delegation(&pic_setup, caller, Some(delegation_chain));

    if let Err(AllowSigningError::InvalidDelegationChain { msg }) = result {
        panic!("Delegation verification failed unexpectedly: {msg}");
    }
}
