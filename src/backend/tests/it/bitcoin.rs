use std::sync::LazyLock;

use candid::{CandidType, Deserialize, Principal};
use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, OutPoint, Txid, Utxo};
use pretty_assertions::assert_eq;
use serde_bytes::ByteBuf;
use shared::types::{
    bitcoin::{
        BtcAddPendingTransactionError, BtcAddPendingTransactionRequest,
        BtcBroadcastTransactionError, BtcBroadcastTransactionRequest,
        BtcBroadcastTransactionResponse, BtcGetBalanceError, BtcGetBalanceRequest,
        BtcGetBalanceResponse, BtcGetPendingTransactionsError, BtcGetPendingTransactionsReponse,
        BtcGetPendingTransactionsRequest, BtcGetSpendableUtxosError, BtcGetSpendableUtxosRequest,
        BtcGetSpendableUtxosResponse, MAX_BROADCAST_TX_BYTES,
    },
    signer::RateLimitError,
};

use crate::utils::{
    mock::CALLER,
    pocketic::{controller, setup, setup_with_ii, setup_with_production_config, PicCanisterTrait},
};

static UTXO_1: LazyLock<Utxo> = LazyLock::new(|| Utxo {
    outpoint: OutPoint {
        txid: Txid::from([0; 32]),
        vout: 0,
    },
    value: 1000,
    height: 100,
});

#[test]
fn test_add_pending_transaction_requires_delegation_chain() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let add_request = BtcAddPendingTransactionRequest {
        txid: vec![],
        utxos: vec![UTXO_1.clone()],
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };

    let add_response = pic_setup
        .update::<Result<(), BtcAddPendingTransactionError>>(
            caller,
            "btc_add_pending_transaction",
            add_request,
        )
        .expect("Canister call failed");

    assert!(
        matches!(
            add_response,
            Err(BtcAddPendingTransactionError::InvalidDelegationChain { .. })
        ),
        "Expected InvalidDelegationChain error, got: {add_response:?}"
    );
}

#[test]
fn test_add_pending_transaction_enforces_guard_under_production_config() {
    let pic_setup = setup_with_production_config();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let add_request = BtcAddPendingTransactionRequest {
        txid: vec![],
        utxos: vec![UTXO_1.clone()],
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };

    let add_response = pic_setup
        .update::<Result<(), BtcAddPendingTransactionError>>(
            caller,
            "btc_add_pending_transaction",
            add_request,
        )
        .expect("Canister call failed");

    assert!(
        matches!(
            add_response,
            Err(BtcAddPendingTransactionError::InvalidDelegationChain { .. })
        ),
        "Guard is enforced in production, expected InvalidDelegationChain: {add_response:?}"
    );
}

#[test]
fn test_get_pending_transactions_returns_empty_for_new_user() {
    let (pic_setup, ii) = setup_with_ii();

    let device_pubkey = b"test-device-key-for-empty-pending";
    let (user_number, device_principal) = ii.register_identity(device_pubkey);

    let session_pubkey = b"test-session-key-empty-pending";
    let delegation_chain = ii.get_delegation_chain(
        user_number,
        device_principal,
        session_pubkey,
        "https://oisy.com",
        None,
    );

    let caller = Principal::self_authenticating(&delegation_chain.public_key);
    pic_setup.ensure_user_profile(caller);

    let read_request = BtcGetPendingTransactionsRequest {
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: Some(delegation_chain),
    };
    let read_response = pic_setup.update::<Result<
        BtcGetPendingTransactionsReponse,
        BtcGetPendingTransactionsError,
    >>(caller, "btc_get_pending_transactions", read_request);

    let data = read_response
        .expect("Call failed")
        .expect("Request was not successful");

    pretty_assertions::assert_eq!(data.transactions.len(), 0);
}

#[test]
fn test_add_pending_transaction_with_valid_delegation() {
    let (pic_setup, ii) = setup_with_ii();

    let device_pubkey = b"test-device-key-for-ii-registration";
    let (user_number, device_principal) = ii.register_identity(device_pubkey);

    let session_pubkey = b"test-session-key";

    let delegation_chain = ii.get_delegation_chain(
        user_number,
        device_principal,
        session_pubkey,
        "https://oisy.com",
        None,
    );

    let caller = Principal::self_authenticating(&delegation_chain.public_key);
    pic_setup.ensure_user_profile(caller);

    let add_request = BtcAddPendingTransactionRequest {
        txid: vec![],
        utxos: vec![UTXO_1.clone()],
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: Some(delegation_chain),
    };

    let add_response = pic_setup
        .update::<Result<(), BtcAddPendingTransactionError>>(
            caller,
            "btc_add_pending_transaction",
            add_request,
        )
        .expect("Canister call failed");

    if let Err(BtcAddPendingTransactionError::InvalidDelegationChain { msg }) = add_response {
        panic!("Delegation verification failed unexpectedly: {msg}");
    }
    // The delegation passed verification. The call may still fail for other reasons
    // (e.g., InvalidUtxos because PocketIC's bitcoin canister doesn't have real UTXOs),
    // but that's fine — we're testing delegation verification, not the full BTC flow.
}

#[test]
fn test_controller_bypasses_delegation_check() {
    let pic_setup = setup();
    pic_setup.ensure_user_profile(controller());

    let add_request = BtcAddPendingTransactionRequest {
        txid: vec![],
        utxos: vec![UTXO_1.clone()],
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };

    let add_response = pic_setup
        .update::<Result<(), BtcAddPendingTransactionError>>(
            controller(),
            "btc_add_pending_transaction",
            add_request,
        )
        .expect("Canister call failed");

    assert!(
        !matches!(
            add_response,
            Err(BtcAddPendingTransactionError::InvalidDelegationChain { .. })
        ),
        "Controller should bypass delegation check, got: {add_response:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - Delegation chain integration tests for btc_get_pending_transactions
// -------------------------------------------------------------------------------------------------

#[test]
fn test_get_pending_transactions_requires_delegation_chain() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let request = BtcGetPendingTransactionsRequest {
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };

    let response = pic_setup
        .update::<Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>>(
            caller,
            "btc_get_pending_transactions",
            request,
        )
        .expect("Canister call failed");

    assert!(
        matches!(
            response,
            Err(BtcGetPendingTransactionsError::InvalidDelegationChain { .. })
        ),
        "Expected InvalidDelegationChain error, got: {response:?}"
    );
}

#[test]
fn test_get_pending_transactions_enforces_guard_under_production_config() {
    let pic_setup = setup_with_production_config();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let request = BtcGetPendingTransactionsRequest {
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };

    let response = pic_setup
        .update::<Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>>(
            caller,
            "btc_get_pending_transactions",
            request,
        )
        .expect("Canister call failed");

    assert!(
        matches!(
            response,
            Err(BtcGetPendingTransactionsError::InvalidDelegationChain { .. })
        ),
        "Guard is enforced in production, expected InvalidDelegationChain: {response:?}"
    );
}

#[test]
fn test_get_pending_transactions_controller_bypasses_delegation_check() {
    let pic_setup = setup();
    pic_setup.ensure_user_profile(controller());

    let request = BtcGetPendingTransactionsRequest {
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };

    let response = pic_setup
        .update::<Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>>(
            controller(),
            "btc_get_pending_transactions",
            request,
        )
        .expect("Canister call failed");

    assert!(
        !matches!(
            response,
            Err(BtcGetPendingTransactionsError::InvalidDelegationChain { .. })
        ),
        "Controller should bypass delegation check, got: {response:?}"
    );
}

#[test]
fn test_get_pending_transactions_with_valid_delegation() {
    let (pic_setup, ii) = setup_with_ii();

    let device_pubkey = b"test-device-key-for-get-pending";
    let (user_number, device_principal) = ii.register_identity(device_pubkey);

    let session_pubkey = b"test-session-key-pending";

    let delegation_chain = ii.get_delegation_chain(
        user_number,
        device_principal,
        session_pubkey,
        "https://oisy.com",
        None,
    );

    let caller = Principal::self_authenticating(&delegation_chain.public_key);
    pic_setup.ensure_user_profile(caller);

    let request = BtcGetPendingTransactionsRequest {
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: Some(delegation_chain),
    };

    let response = pic_setup
        .update::<Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>>(
            caller,
            "btc_get_pending_transactions",
            request,
        )
        .expect("Canister call failed");

    if let Err(BtcGetPendingTransactionsError::InvalidDelegationChain { msg }) = response {
        panic!("Delegation verification failed unexpectedly: {msg}");
    }
}

// -------------------------------------------------------------------------------------------------
// - Rate-limit integration tests for btc_add_pending_transaction
// -------------------------------------------------------------------------------------------------

fn call_btc_add_pending_transaction(
    pic_setup: &crate::utils::pocketic::PicBackend,
    caller: Principal,
) -> Result<(), BtcAddPendingTransactionError> {
    let request = BtcAddPendingTransactionRequest {
        txid: vec![],
        utxos: vec![UTXO_1.clone()],
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };
    pic_setup
        .update::<Result<(), BtcAddPendingTransactionError>>(
            caller,
            "btc_add_pending_transaction",
            request,
        )
        .expect("btc_add_pending_transaction should exist")
}

/// Calling `btc_add_pending_transaction` more than 10 times within a minute must
/// return `BtcAddPendingTransactionError::RateLimited`.
#[test]
fn test_btc_add_pending_transaction_rate_limited_after_exceeding_limit() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    for i in 0..10 {
        let result = call_btc_add_pending_transaction(&pic_setup, caller);
        assert!(
            !matches!(result, Err(BtcAddPendingTransactionError::RateLimited(_))),
            "call {i} should not be rate-limited: {result:?}",
        );
    }

    let result = call_btc_add_pending_transaction(&pic_setup, caller);
    match result {
        Err(BtcAddPendingTransactionError::RateLimited(RateLimitError {
            max_calls,
            window_ns,
            caller: err_caller,
        })) => {
            assert_eq!(max_calls, 10);
            assert_eq!(window_ns, 60 * 1_000_000_000);
            assert_eq!(err_caller, caller);
        }
        other => panic!("expected BtcAddPendingTransactionError::RateLimited, got {other:?}"),
    }
}

// -------------------------------------------------------------------------------------------------
// - Rate-limit integration tests for btc_get_pending_transactions
// -------------------------------------------------------------------------------------------------

fn call_btc_get_pending_transactions(
    pic_setup: &crate::utils::pocketic::PicBackend,
    caller: Principal,
) -> Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError> {
    let request = BtcGetPendingTransactionsRequest {
        network: BitcoinNetwork::Regtest,
        ii_delegation_chain: None,
    };
    pic_setup
        .update::<Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>>(
            caller,
            "btc_get_pending_transactions",
            request,
        )
        .expect("btc_get_pending_transactions should exist")
}

/// Calling `btc_get_pending_transactions` more than 15 times within a minute must
/// return `BtcGetPendingTransactionsError::RateLimited` with the expected payload.
#[test]
fn test_btc_get_pending_transactions_rate_limited_after_exceeding_limit() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    for i in 0..15 {
        let result = call_btc_get_pending_transactions(&pic_setup, caller);
        assert!(
            !matches!(result, Err(BtcGetPendingTransactionsError::RateLimited(_))),
            "call {i} should not be rate-limited: {result:?}",
        );
    }

    let result = call_btc_get_pending_transactions(&pic_setup, caller);
    match result {
        Err(BtcGetPendingTransactionsError::RateLimited(RateLimitError {
            max_calls,
            window_ns,
            caller: err_caller,
        })) => {
            assert_eq!(max_calls, 15);
            assert_eq!(window_ns, 60 * 1_000_000_000);
            assert_eq!(err_caller, caller);
        }
        other => panic!("expected BtcGetPendingTransactionsError::RateLimited, got {other:?}"),
    }
}

/// Different callers should have independent rate-limit buckets for BTC methods.
#[test]
fn test_btc_get_pending_transactions_rate_limit_is_per_caller() {
    let pic_setup = setup();
    let caller_a = Principal::from_text(CALLER).unwrap();
    let caller_b = Principal::self_authenticating("btc-rate-limit-b");
    pic_setup.ensure_user_profile(caller_a);
    pic_setup.ensure_user_profile(caller_b);

    // Exhaust caller_a's rate limit (15 calls/min).
    for _ in 0..15 {
        let _ = call_btc_get_pending_transactions(&pic_setup, caller_a);
    }
    assert!(
        matches!(
            call_btc_get_pending_transactions(&pic_setup, caller_a),
            Err(BtcGetPendingTransactionsError::RateLimited(_))
        ),
        "caller_a should be rate-limited"
    );

    // caller_b should not be affected.
    let result = call_btc_get_pending_transactions(&pic_setup, caller_b);
    assert!(
        !matches!(result, Err(BtcGetPendingTransactionsError::RateLimited(_))),
        "caller_b should not be rate-limited: {result:?}"
    );
}

// -------------------------------------------------------------------------------------------------
// - The disabled endpoints: btc_broadcast_transaction, btc_get_spendable_utxos and btc_get_balance
// -------------------------------------------------------------------------------------------------
// Each refuses every call of a registered user before the rate limit, the delegation check and any
// Bitcoin canister call.

/// One more than the 5 calls an hour each of these endpoints used to allow a caller.
const CALLS_PAST_THE_OLD_LIMIT: usize = 6;

/// The most one of these calls may cost the backend. `PocketIC`'s fiduciary subnet charges what a
/// 34-node subnet does, about 13M cycles to run an update and 3M to receive it, while a delegation
/// check costs about 1.15B and a Bitcoin canister call tens of millions.
const MAX_CYCLES_PER_DISABLED_CALL: u128 = 25_000_000;

/// Calls `method` `CALLS_PAST_THE_OLD_LIMIT` times as a registered user with no delegation chain,
/// under the production config, where the delegation check would refuse the call with
/// `InvalidDelegationChain`. Returns each answer with the cycles the backend spent on it.
fn call_disabled_endpoint<R>(method: &str, request: &(impl CandidType + Clone)) -> Vec<(R, u128)>
where
    R: for<'a> Deserialize<'a> + CandidType,
{
    let pic_setup = setup_with_production_config();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);
    // Otherwise the cycles of the start-up work can land in a call measured below.
    pic_setup.wait_for_startup_work();

    (0..CALLS_PAST_THE_OLD_LIMIT)
        .map(|_| {
            let before = pic_setup.pic.cycle_balance(pic_setup.canister_id);
            let response = pic_setup
                .update::<R>(caller, method, request.clone())
                .expect("Canister call failed");
            (
                response,
                before - pic_setup.pic.cycle_balance(pic_setup.canister_id),
            )
        })
        .collect()
}

fn assert_refused_at_the_cost_of_the_call<R: std::fmt::Debug>(
    answers: Vec<(R, u128)>,
    is_disabled: impl Fn(&R) -> bool,
) {
    for (i, (answer, spent)) in answers.into_iter().enumerate() {
        assert!(is_disabled(&answer), "call {i}: {answer:?}");
        assert!(
            spent < MAX_CYCLES_PER_DISABLED_CALL,
            "call {i} cost {spent} cycles"
        );
    }
}

fn is_disabled_msg(msg: &str) -> bool {
    msg.contains("disabled")
}

// -------------------------------------------------------------------------------------------------
// - btc_broadcast_transaction
// -------------------------------------------------------------------------------------------------

type BtcBroadcastTransactionResult =
    Result<BtcBroadcastTransactionResponse, BtcBroadcastTransactionError>;

fn broadcast_request(transaction: Vec<u8>) -> BtcBroadcastTransactionRequest {
    BtcBroadcastTransactionRequest {
        network: BitcoinNetwork::Regtest,
        transaction: ByteBuf::from(transaction),
        ii_delegation_chain: None,
    }
}

fn call_btc_broadcast_transaction(
    pic_setup: &crate::utils::pocketic::PicBackend,
    caller: Principal,
    request: BtcBroadcastTransactionRequest,
) -> Result<BtcBroadcastTransactionResult, String> {
    pic_setup.update::<BtcBroadcastTransactionResult>(caller, "btc_broadcast_transaction", request)
}

#[test]
fn test_broadcast_transaction_requires_registered_user() {
    let pic_setup = setup();

    for caller in [
        Principal::anonymous(),
        Principal::from_text(CALLER).unwrap(),
    ] {
        let response =
            call_btc_broadcast_transaction(&pic_setup, caller, broadcast_request(vec![0xde]));
        assert!(response.is_err(), "{caller} must be rejected by the guard");
    }
}

#[test]
fn test_broadcast_transaction_refuses_every_call_and_broadcasts_nothing() {
    let answers = call_disabled_endpoint::<BtcBroadcastTransactionResult>(
        "btc_broadcast_transaction",
        &broadcast_request(vec![0xde]),
    );

    assert_refused_at_the_cost_of_the_call(answers, |answer| {
        matches!(
            answer,
            Err(BtcBroadcastTransactionError::BroadcastRejected { msg }) if is_disabled_msg(msg)
        )
    });
}

#[test]
fn test_broadcast_transaction_refuses_an_oversized_transaction_at_decode() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let response = call_btc_broadcast_transaction(
        &pic_setup,
        caller,
        broadcast_request(vec![0; MAX_BROADCAST_TX_BYTES + 1]),
    );

    let err = response.expect_err("an oversized transaction must not decode");
    assert!(
        err.contains("Transaction has too many bytes"),
        "unexpected rejection: {err}"
    );
}

// -------------------------------------------------------------------------------------------------
// - btc_get_spendable_utxos
// -------------------------------------------------------------------------------------------------

type BtcGetSpendableUtxosResult = Result<BtcGetSpendableUtxosResponse, BtcGetSpendableUtxosError>;

const SPENDABLE_UTXOS_REQUEST: BtcGetSpendableUtxosRequest = BtcGetSpendableUtxosRequest {
    network: BitcoinNetwork::Regtest,
    ii_delegation_chain: None,
};

#[test]
fn test_get_spendable_utxos_requires_registered_user() {
    let pic_setup = setup();

    for caller in [
        Principal::anonymous(),
        Principal::from_text(CALLER).unwrap(),
    ] {
        let response = pic_setup.update::<BtcGetSpendableUtxosResult>(
            caller,
            "btc_get_spendable_utxos",
            SPENDABLE_UTXOS_REQUEST,
        );
        assert!(response.is_err(), "{caller} must be rejected by the guard");
    }
}

#[test]
fn test_get_spendable_utxos_refuses_every_call() {
    let answers = call_disabled_endpoint::<BtcGetSpendableUtxosResult>(
        "btc_get_spendable_utxos",
        &SPENDABLE_UTXOS_REQUEST,
    );

    assert_refused_at_the_cost_of_the_call(answers, |answer| {
        matches!(
            answer,
            Err(BtcGetSpendableUtxosError::InternalError { msg }) if is_disabled_msg(msg)
        )
    });
}

// -------------------------------------------------------------------------------------------------
// - btc_get_balance
// -------------------------------------------------------------------------------------------------

type BtcGetBalanceResult = Result<BtcGetBalanceResponse, BtcGetBalanceError>;

const BALANCE_REQUEST: BtcGetBalanceRequest = BtcGetBalanceRequest {
    network: BitcoinNetwork::Regtest,
    min_confirmations: Some(1),
    ii_delegation_chain: None,
};

#[test]
fn test_get_balance_requires_registered_user() {
    let pic_setup = setup();

    for caller in [
        Principal::anonymous(),
        Principal::from_text(CALLER).unwrap(),
    ] {
        let response =
            pic_setup.update::<BtcGetBalanceResult>(caller, "btc_get_balance", BALANCE_REQUEST);
        assert!(response.is_err(), "{caller} must be rejected by the guard");
    }
}

#[test]
fn test_get_balance_refuses_every_call() {
    let answers =
        call_disabled_endpoint::<BtcGetBalanceResult>("btc_get_balance", &BALANCE_REQUEST);

    assert_refused_at_the_cost_of_the_call(answers, |answer| {
        matches!(
            answer,
            Err(BtcGetBalanceError::InternalError { msg }) if is_disabled_msg(msg)
        )
    });
}
