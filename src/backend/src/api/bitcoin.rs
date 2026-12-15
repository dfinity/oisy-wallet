use std::collections::HashSet;

use candid::Principal;
use ic_cdk::{
    api::{is_controller, msg_caller, time},
    query, update,
};
use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, Txid, Utxo};
use shared::types::{
    bitcoin::{
        BtcAddPendingTransactionError, BtcAddPendingTransactionRequest,
        BtcBroadcastTransactionError, BtcBroadcastTransactionRequest, BtcGetBalanceError,
        BtcGetBalanceRequest, BtcGetFeePercentilesRequest, BtcGetFeePercentilesResponse,
        BtcGetPendingTransactionsError, BtcGetPendingTransactionsReponse,
        BtcGetPendingTransactionsRequest, BtcGetSpendableUtxosError, BtcGetSpendableUtxosRequest,
        PendingTransaction, StoredPendingTransaction,
    },
    result_types::{
        BtcAddPendingTransactionResult, BtcBroadcastTransactionResult, BtcGetBalanceResult,
        BtcGetFeePercentilesResult, BtcGetPendingTransactionsResult, BtcGetSpendableUtxosResult,
    },
};

use crate::{
    bitcoin::{
        api::{self, AllUtxos, GetAllUtxosError},
        pending_tx_model::{BtcUserPendingTransactionsModel, TipUtxos},
    },
    delegation, signer,
    state::mutate_state,
    utils::{
        guards::{caller_is_not_anonymous, caller_is_registered_user},
        rate_limiter::{self, BTC_ADD_PENDING_TX_RATE_LIMITER, BTC_GET_PENDING_TX_RATE_LIMITER},
    },
};

/// Confirmation floor a UTXO must clear to be accepted as an input of a pending transaction.
///
/// Must stay in sync with `CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS` in
/// `src/frontend/src/btc/constants/btc.constants.ts`, which is the floor the frontend selects
/// UTXOs at. A frontend floor below this one selects inputs that
/// [`btc_add_pending_transaction`] then rejects as `InvalidUtxos` — after the broadcast, so the
/// spent UTXOs would never get reserved.
const MIN_CONFIRMATIONS_ACCEPTED_BTC_TX: u32 = 4;

/// Confirmation floor of the UTXOs at the chain tip, which tell whether a pending transaction is
/// already in a block (see `BtcUserPendingTransactionsModel::prune_pending_transactions`).
const TIP_MIN_CONFIRMATIONS: u32 = 1;

/// What the disabled endpoints answer every call with.
const DISABLED_ENDPOINT_MSG: &str =
    "This endpoint is disabled and does nothing: OISY no longer sends BTC through the backend";

/// Retrieves the current fee percentiles for Bitcoin transactions from the cache
/// for the specified network. Fee percentiles are measured in millisatoshi per byte
/// and are periodically updated in the background.
///
/// # Returns
/// - `Ok(BtcGetFeePercentilesResponse)` containing an array of fee percentiles
///
/// # Errors
/// - `InternalError`: If fee percentiles are not available in the cache for the requested network
///
/// # Note
/// This function only returns data from the in-memory cache and doesn't make any calls
/// to the Bitcoin API itself. If the cache doesn't have data for the requested network,
/// it returns the default percentiles.
#[query(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn btc_get_current_fee_percentiles(
    params: BtcGetFeePercentilesRequest,
) -> BtcGetFeePercentilesResult {
    let fee_percentiles = api::get_current_fee_percentiles(params.network);

    Ok(BtcGetFeePercentilesResponse { fee_percentiles }).into()
}

/// Adds a pending Bitcoin transaction for the caller.
///
/// Requires a valid II delegation chain to verify the caller authenticated
/// through Internet Identity. This protects against unauthorised CLI callers.
/// Controllers bypass this check.
///
/// # Errors
/// Errors are enumerated by: `BtcAddPendingTransactionError`.
#[update(guard = "caller_is_registered_user")]
pub async fn btc_add_pending_transaction(
    params: BtcAddPendingTransactionRequest,
) -> BtcAddPendingTransactionResult {
    async fn inner(
        params: BtcAddPendingTransactionRequest,
    ) -> Result<(), BtcAddPendingTransactionError> {
        BTC_ADD_PENDING_TX_RATE_LIMITER
            .with(rate_limiter::RateLimiter::check_caller)
            .map_err(BtcAddPendingTransactionError::RateLimited)?;

        let principal = msg_caller();
        let now_ns = time();

        let (ii_canister_ids, root_key, guard_enabled) = delegation::read_ii_verification_config();
        delegation::require_ii_delegation(
            params.ii_delegation_chain.as_ref(),
            is_controller(&principal),
            principal,
            &ii_canister_ids,
            &root_key,
            now_ns,
            guard_enabled,
        )
        .map_err(|msg| BtcAddPendingTransactionError::InvalidDelegationChain { msg })?;

        if params.utxos.is_empty() {
            return Err(BtcAddPendingTransactionError::EmptyUtxos);
        }

        let unique_keys: HashSet<(Txid, u32)> = params
            .utxos
            .iter()
            .map(|u| (u.outpoint.txid, u.outpoint.vout))
            .collect();

        if unique_keys.len() != params.utxos.len() {
            return Err(BtcAddPendingTransactionError::DuplicateUtxos);
        }

        let source_address = signer::btc_principal_to_p2wpkh_address(params.network, &principal)
            .await
            .map_err(|msg| BtcAddPendingTransactionError::InternalError { msg })?;

        let (snapshot_started_ns, current_utxos, tip_utxos) =
            get_utxos_for_prune(params.network, principal, &source_address)
                .await
                .map_err(|err| match err {
                    GetAllUtxosError::RateLimited(e) => {
                        BtcAddPendingTransactionError::RateLimited(e)
                    }
                    GetAllUtxosError::InternalError(msg) => {
                        BtcAddPendingTransactionError::InternalError { msg }
                    }
                })?;

        let current_keys: HashSet<(Txid, u32)> = current_utxos
            .iter()
            .map(|u| (u.outpoint.txid, u.outpoint.vout))
            .collect();

        let all_param_utxos_are_current = params
            .utxos
            .iter()
            .all(|u| current_keys.contains(&(u.outpoint.txid, u.outpoint.vout)));

        if !all_param_utxos_are_current {
            return Err(BtcAddPendingTransactionError::InvalidUtxos);
        }

        mutate_state(|state| {
            // Taken after the UTXO fetch, so the reservation post-dates any concurrent call's
            // snapshot that could still lack its UTXOs (see `prune_pending_transactions`).
            let reserved_at_ns = time();
            let mut model = BtcUserPendingTransactionsModel::new(
                &mut state.btc_user_pending_transactions,
                None,
                None,
            );
            model.prune_pending_transactions(
                principal,
                &source_address,
                &current_utxos,
                &tip_utxos,
                snapshot_started_ns,
                reserved_at_ns,
            );
            model.reserve_pending_transaction(
                principal,
                &source_address,
                StoredPendingTransaction {
                    txid: params.txid,
                    utxos: params.utxos,
                    created_at_timestamp_ns: reserved_at_ns,
                },
            )
        })
    }
    inner(params).await.into()
}

/// Returns the pending Bitcoin transactions for the caller.
///
/// Requires a valid II delegation chain to verify the caller authenticated
/// through Internet Identity. Controllers bypass this check.
///
/// # Errors
/// Errors are enumerated by: `BtcGetPendingTransactionsError`.
#[update(guard = "caller_is_registered_user")]
pub async fn btc_get_pending_transactions(
    params: BtcGetPendingTransactionsRequest,
) -> BtcGetPendingTransactionsResult {
    async fn inner(
        params: BtcGetPendingTransactionsRequest,
    ) -> Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError> {
        BTC_GET_PENDING_TX_RATE_LIMITER
            .with(rate_limiter::RateLimiter::check_caller)
            .map_err(BtcGetPendingTransactionsError::RateLimited)?;

        let principal = msg_caller();
        let now_ns = time();

        let (ii_canister_ids, root_key, guard_enabled) = delegation::read_ii_verification_config();
        delegation::require_ii_delegation(
            params.ii_delegation_chain.as_ref(),
            is_controller(&principal),
            principal,
            &ii_canister_ids,
            &root_key,
            now_ns,
            guard_enabled,
        )
        .map_err(|msg| BtcGetPendingTransactionsError::InvalidDelegationChain { msg })?;

        let source_address = get_utxos_and_prune(params.network, principal, now_ns)
            .await
            .map_err(|err| match err {
                GetAllUtxosError::RateLimited(e) => BtcGetPendingTransactionsError::RateLimited(e),
                GetAllUtxosError::InternalError(msg) => {
                    BtcGetPendingTransactionsError::InternalError { msg }
                }
            })?;

        let pending_transactions = mutate_state(|state| {
            BtcUserPendingTransactionsModel::new(
                &mut state.btc_user_pending_transactions,
                None,
                None,
            )
            .get_pending_transactions(&principal, &source_address)
        })
        .into_iter()
        .map(PendingTransaction::from)
        .collect();

        Ok(BtcGetPendingTransactionsReponse {
            transactions: pending_transactions,
        })
    }
    inner(params).await.into()
}

/// Disabled: refuses every call with `BroadcastRejected`, and broadcasts nothing.
///
/// Only the frontend's BTC send through the backend called it, and OISY no longer uses that path.
/// It stays in the interface until it is removed, and returns before anything that costs more than
/// the call itself: no rate limit, no delegation check, no Bitcoin canister call.
///
/// # Errors
/// Always `BroadcastRejected`.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn btc_broadcast_transaction(
    _: BtcBroadcastTransactionRequest,
) -> BtcBroadcastTransactionResult {
    BtcBroadcastTransactionResult::Err(BtcBroadcastTransactionError::BroadcastRejected {
        msg: DISABLED_ENDPOINT_MSG.to_string(),
    })
}

/// Disabled: refuses every call with `InternalError`.
///
/// Only the frontend's BTC send through the backend called it, and OISY no longer uses that path.
/// It stays in the interface until it is removed, and returns before anything that costs more than
/// the call itself: no rate limit, no delegation check, no Bitcoin canister call.
///
/// # Errors
/// Always `InternalError`.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn btc_get_spendable_utxos(_: BtcGetSpendableUtxosRequest) -> BtcGetSpendableUtxosResult {
    BtcGetSpendableUtxosResult::Err(BtcGetSpendableUtxosError::InternalError {
        msg: DISABLED_ENDPOINT_MSG.to_string(),
    })
}

/// Disabled: refuses every call with `InternalError`.
///
/// Only the frontend's BTC send through the backend called it, and OISY no longer uses that path.
/// It stays in the interface until it is removed, and returns before anything that costs more than
/// the call itself: no rate limit, no delegation check, no Bitcoin canister call.
///
/// # Errors
/// Always `InternalError`.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn btc_get_balance(_: BtcGetBalanceRequest) -> BtcGetBalanceResult {
    BtcGetBalanceResult::Err(BtcGetBalanceError::InternalError {
        msg: DISABLED_ENDPOINT_MSG.to_string(),
    })
}

/// Fetches the caller's UTXOs with at least `MIN_CONFIRMATIONS_ACCEPTED_BTC_TX` confirmations, all
/// pages, and prunes the caller's pending transactions against them. Prunes nothing when the read
/// stops short (see [`api::get_all_utxos`]).
///
/// Returns the address the UTXOs belong to.
async fn get_utxos_and_prune(
    network: BitcoinNetwork,
    principal: Principal,
    now_ns: u64,
) -> Result<String, GetAllUtxosError> {
    let source_address = signer::btc_principal_to_p2wpkh_address(network, &principal)
        .await
        .map_err(GetAllUtxosError::InternalError)?;

    let (snapshot_started_ns, current_utxos, tip_utxos) =
        get_utxos_for_prune(network, principal, &source_address).await?;

    mutate_state(|state| {
        let mut model = BtcUserPendingTransactionsModel::new(
            &mut state.btc_user_pending_transactions,
            None,
            None,
        );
        model.prune_pending_transactions(
            principal,
            &source_address,
            &current_utxos,
            &tip_utxos,
            snapshot_started_ns,
            now_ns,
        );
    });

    Ok(source_address)
}

/// Fetches the UTXOs a pruning of `address` reads: those with at least
/// `MIN_CONFIRMATIONS_ACCEPTED_BTC_TX` confirmations, all pages, and the time that read started
/// (see `BtcUserPendingTransactionsModel::prune_pending_transactions`). Also those at the chain
/// tip, but only while the pruning needs them: a pending transaction there is older than an hour
/// and still spends one of the first (see `BtcUserPendingTransactionsModel::needs_tip_utxos`), so
/// the backend pays for the second read only in that window.
///
/// The tip is read like the first, from its own page budget (`BTC_UTXO_TIP_PAGES_RATE_LIMITER`), so
/// a read the budget stops is kept and goes on in the caller's later calls, beside the caller's
/// read at the other floor, and the pruning keeps such a transaction while it does
/// ([`TipUtxos::Reading`]). A tip read under way also goes on in a call whose read at the other
/// floor is stopped by its budget, as that read starts over 5 minutes after it finishes and would
/// otherwise leave the tip read too few calls to finish within its hour. A finished tip read stays
/// kept until the hour after its first page, so the pruning still has it when that read finishes
/// again. The tip is
/// [`TipUtxos::Unread`] when not needed, when its read fails, or when its read stops and cannot be
/// kept: the pruning then frees such a transaction after the hour, so a tip that cannot be read
/// never keeps its inputs reserved.
async fn get_utxos_for_prune(
    network: BitcoinNetwork,
    principal: Principal,
    address: &str,
) -> Result<(u64, Vec<Utxo>, TipUtxos), GetAllUtxosError> {
    let AllUtxos {
        utxos: current_utxos,
        read_started_ns: snapshot_started_ns,
    } = match api::get_all_utxos(
        network,
        address.to_string(),
        Some(MIN_CONFIRMATIONS_ACCEPTED_BTC_TX),
        principal,
    )
    .await
    {
        Ok(current) => current,
        Err(err) => {
            if matches!(err, GetAllUtxosError::RateLimited(_))
                && api::has_kept_read(network, address, Some(TIP_MIN_CONFIRMATIONS), principal)
            {
                // Only to move the kept tip read on: this call prunes nothing.
                let _ = api::get_all_tip_utxos(
                    network,
                    address.to_string(),
                    Some(TIP_MIN_CONFIRMATIONS),
                    principal,
                )
                .await;
            }
            return Err(err);
        }
    };

    let needs_tip_utxos = mutate_state(|state| {
        BtcUserPendingTransactionsModel::new(&mut state.btc_user_pending_transactions, None, None)
            .needs_tip_utxos(&principal, address, &current_utxos, time())
    });
    let tip_utxos = if needs_tip_utxos {
        match api::get_all_tip_utxos(
            network,
            address.to_string(),
            Some(TIP_MIN_CONFIRMATIONS),
            principal,
        )
        .await
        {
            Ok(tip) => TipUtxos::read(&tip.utxos, tip.read_started_ns),
            Err(GetAllUtxosError::RateLimited(_))
                if api::has_kept_read(network, address, Some(TIP_MIN_CONFIRMATIONS), principal) =>
            {
                TipUtxos::Reading
            }
            Err(_) => TipUtxos::Unread,
        }
    } else {
        TipUtxos::Unread
    };

    Ok((snapshot_started_ns, current_utxos, tip_utxos))
}
