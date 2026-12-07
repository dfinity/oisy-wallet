use std::{cell::RefCell, collections::HashMap, future::Future, thread::LocalKey};

use candid::Principal;
use ic_cdk::call::{CallResult, Error as CallError, RejectCode};
use ic_cdk_bitcoin_canister::{
    bitcoin_get_balance, bitcoin_get_current_fee_percentiles, bitcoin_get_utxos,
    bitcoin_send_transaction, GetBalanceRequest, GetCurrentFeePercentilesRequest, GetUtxosRequest,
    GetUtxosResponse, MillisatoshiPerByte, Network as BitcoinNetwork, Page, Satoshi,
    SendTransactionRequest, Utxo, UtxosFilterInRequest,
};
use ic_cdk_timers::{set_timer, set_timer_interval};
use shared::types::{
    bitcoin::{
        FEE_PERCENTILES_INITIAL_DELAY, FEE_PERCENTILES_UPDATE_INTERVAL, FEE_UPDATE_TIMEOUT_NS,
    },
    signer::RateLimitError,
};

use super::{
    broadcast_state_model::BroadcastOutcome,
    utxo_read_model::{
        KeptUtxoRead, KeptUtxoReads, UtxoRead, FINISHED_TIP_UTXO_READ_TTL_NS,
        FINISHED_UTXO_READ_TTL_NS,
    },
};
use crate::utils::rate_limiter::{
    RateLimiter, BTC_UTXO_PAGES_RATE_LIMITER, BTC_UTXO_TIP_PAGES_RATE_LIMITER,
};

/// The start of the reject message the Bitcoin canister sends when its `send_transaction` returns
/// an error, which it does only before queueing the transaction (a transaction it cannot decode).
const SEND_TRANSACTION_REFUSED_PREFIX: &str = "send_transaction failed:";

// Default fee values for different networks when API fails
const DEFAULT_MAINNET_FEE: u64 = 10_000; // 10 sat/byte (10,000 msat/byte)
const DEFAULT_TESTNET_FEE: u64 = 5_000; // 5 sat/byte (5,000 msat/byte)
const DEFAULT_REGTEST_FEE: u64 = 2_000; // 2 sat/byte (2,000 msat/byte)

thread_local! {
    // We use thread_local! + RefCell for fee percentiles cache since the data is refreshed
    // regularly via timer. Heap memory provides faster access for frequent fee calculations,
    // and there's no need to persist these quickly-stale values across canister upgrades.
    static FEE_PERCENTILES_CACHE: RefCell<HashMap<BitcoinNetwork, Vec<MillisatoshiPerByte>>> = RefCell::new(HashMap::new());
    /// `None` = idle; `Some(timestamp_ns)` = update started at that IC time.
    static FEE_UPDATE_STARTED_AT: RefCell<Option<u64>> = const { RefCell::new(None) };
    /// The callers' kept UTXO reads (see [`get_all_utxos`]). Heap only: after an upgrade, a read
    /// starts over.
    static KEPT_UTXO_READS: RefCell<KeptUtxoReads> =
        RefCell::new(KeptUtxoReads::default());
}

/// Returns the UTXOs of the given bitcoin address.
///
/// NOTE: Relies on the `bitcoin_get_utxos` endpoint.
/// See [IC Interface](https://internetcomputer.org/docs/current/references/ic-interface-spec/#ic-bitcoin_get_utxos)
async fn get_utxos(
    network: BitcoinNetwork,
    address: String,
    filter: Option<UtxosFilterInRequest>,
) -> Result<GetUtxosResponse, String> {
    bitcoin_get_utxos(&GetUtxosRequest {
        address,
        network: network.into(),
        filter,
    })
    .await
    .map_err(|err| err.to_string())
}
/// Returns the balance of the given bitcoin address, counting only the outputs with at least
/// `min_confirmations` confirmations.
///
/// NOTE: Relies on the `bitcoin_get_balance` endpoint.
/// See [IC Interface](https://internetcomputer.org/docs/current/references/ic-interface-spec/#ic-bitcoin_get_balance)
pub async fn get_balance(
    network: BitcoinNetwork,
    address: String,
    min_confirmations: Option<u32>,
) -> Result<Satoshi, String> {
    bitcoin_get_balance(&GetBalanceRequest {
        address,
        network: network.into(),
        min_confirmations,
    })
    .await
    .map_err(|err| err.to_string())
}

/// Why [`get_all_utxos`] returned no UTXOs.
pub enum GetAllUtxosError {
    /// The caller has no further pages left in `BTC_UTXO_PAGES_RATE_LIMITER`. [`get_all_utxos`]
    /// keeps the read so far, if `KeptUtxoReads` has room for it, for the caller's next read to
    /// continue.
    RateLimited(RateLimitError),
    InternalError(String),
}

/// All the UTXOs of an address, as the chain was when the read's first page was read, plus those
/// that have cleared the confirmation floor since. A UTXO spent since the first page can still be
/// listed (see [`get_all_utxos`]).
pub struct AllUtxos {
    pub utxos: Vec<Utxo>,
    /// When the first page was read. A read the caller continued over several calls has the time
    /// of the call it started in.
    pub read_started_ns: u64,
}

/// Returns all the UTXOs of a specific address, which the Bitcoin canister returns newest first,
/// 1,000 per page.
///
/// The first page is covered by the calling endpoint's own limiter. Each further page is taken from
/// the caller's `BTC_UTXO_PAGES_RATE_LIMITER` budget before it is read. When the budget runs out,
/// the read stops with `RateLimited` and returns none of the UTXOs: a part of the list would make
/// `prune_pending_transactions` drop reservations whose UTXOs are on a page not read.
///
/// The pages read are kept for the caller (`KeptUtxoReads`), and the caller's next read at the same
/// floor continues from the page it stopped at. So an address with more UTXOs than one minute of
/// the budget reads is read over several calls, unless its pages come slowly: the budget's window
/// moves on while a call waits for them, so at 3 seconds a page or more one call reads every page,
/// and can take minutes. Its pages list the UTXOs as of the call that read
/// the first page (`AllUtxos::read_started_ns`). The call that completes it reads the newest pages
/// again, down to the newest UTXO listed, so every UTXO that has cleared `min_confirmations` since
/// is listed too. That refresh takes its pages from the budget like any other, and one the budget
/// stops is continued like any read.
///
/// A read of more than one page stays kept for `FINISHED_UTXO_READ_TTL_NS` after it finishes, and
/// the caller's reads in that time continue it the same way, reading only the newest pages again.
/// So the read a send makes right after the check before it does not read every page again, which
/// one call cannot do for an address the budget reads over several calls.
///
/// A UTXO spent after the first page is still listed: only every page read again at the current tip
/// would show it spent. That lasts as long as the read is kept: at most `FINISHED_UTXO_READ_TTL_NS`
/// after it finishes, and `KEPT_UTXO_READ_TTL_NS` after its first page. Any read has the same gap,
/// only shorter, as the Bitcoin canister lists a UTXO until the transaction that spends it has
/// `min_confirmations` confirmations.
pub async fn get_all_utxos(
    network: BitcoinNetwork,
    address: String,
    min_confirmations: Option<u32>,
    caller: Principal,
) -> Result<AllUtxos, GetAllUtxosError> {
    read_utxos(
        network,
        address,
        min_confirmations,
        caller,
        &BTC_UTXO_PAGES_RATE_LIMITER,
        FINISHED_UTXO_READ_TTL_NS,
    )
    .await
}

/// [`get_all_utxos`] for a pruning's read at the chain tip, which takes its further pages from
/// its own budget (`BTC_UTXO_TIP_PAGES_RATE_LIMITER`), so the read at the other floor never takes
/// them, and keeps a finished read until the hour after its first page
/// (`FINISHED_TIP_UTXO_READ_TTL_NS`), so the pruning still has it when the read at the other floor
/// finishes again.
pub async fn get_all_tip_utxos(
    network: BitcoinNetwork,
    address: String,
    min_confirmations: Option<u32>,
    caller: Principal,
) -> Result<AllUtxos, GetAllUtxosError> {
    read_utxos(
        network,
        address,
        min_confirmations,
        caller,
        &BTC_UTXO_TIP_PAGES_RATE_LIMITER,
        FINISHED_TIP_UTXO_READ_TTL_NS,
    )
    .await
}

async fn read_utxos(
    network: BitcoinNetwork,
    address: String,
    min_confirmations: Option<u32>,
    caller: Principal,
    page_budget: &'static LocalKey<RateLimiter>,
    finished_read_ttl_ns: u64,
) -> Result<AllUtxos, GetAllUtxosError> {
    // Kept by the floor the read asks for, not the one sent to the Bitcoin canister: on regtest
    // every floor sends 1, and the pruning's two reads must still go on apart.
    let final_min_confirmations = read_floor(network, min_confirmations);

    let now_ns = ic_cdk::api::time();
    let kept = KEPT_UTXO_READS
        .with_borrow_mut(|reads| reads.take(caller, network, &address, min_confirmations, now_ns));

    read_all_utxos(
        kept,
        ic_cdk::api::time,
        || {
            get_utxos(
                network,
                address.clone(),
                final_min_confirmations.map(UtxosFilterInRequest::MinConfirmations),
            )
        },
        || page_budget.with(|limiter| limiter.check_principal(caller)),
        |page| {
            get_utxos(
                network,
                address.clone(),
                Some(UtxosFilterInRequest::Page(page)),
            )
        },
        |read| {
            KEPT_UTXO_READS.with_borrow_mut(|reads| {
                reads.keep(
                    caller,
                    network,
                    min_confirmations,
                    KeptUtxoRead {
                        address: address.clone(),
                        read,
                        finished_read_ttl_ns,
                    },
                    ic_cdk::api::time(),
                );
            });
        },
    )
    .await
}

/// Whether the caller's next [`get_all_utxos`] of `address` at `min_confirmations` goes on with a
/// read the caller left, as one the page budget stopped, rather than starting over. A read the
/// budget stopped is not left when `KeptUtxoReads` has no room for it.
#[must_use]
pub fn has_kept_read(
    network: BitcoinNetwork,
    address: &str,
    min_confirmations: Option<u32>,
    caller: Principal,
) -> bool {
    KEPT_UTXO_READS.with_borrow(|reads| {
        reads.holds(
            caller,
            network,
            address,
            min_confirmations,
            ic_cdk::api::time(),
        )
    })
}

/// The confirmation floor a read at `min_confirmations` asks the Bitcoin canister for. Kept reads
/// stay keyed by `min_confirmations` itself (see [`read_utxos`]).
fn read_floor(network: BitcoinNetwork, min_confirmations: Option<u32>) -> Option<u32> {
    if network == BitcoinNetwork::Regtest {
        // Tests with Regtest fail if min_confirmations is higher than 1.
        Some(1)
    } else {
        min_confirmations
    }
}

/// [`get_all_utxos`] from the caller's `kept` read, if any, with the clock, the calls and the
/// budget as closures, so unit tests can drive it: `now` tells the time, `fetch_first_page` reads
/// the address's first page, and `keep` keeps a read for the caller's next reads, one that ran out
/// of budget or one of more than one page that finished (`UtxoRead::finished_at_ns`).
async fn read_all_utxos<FirstPageFut, PageFut>(
    kept: Option<UtxoRead>,
    now: impl Fn() -> u64,
    mut fetch_first_page: impl FnMut() -> FirstPageFut,
    mut take_page: impl FnMut() -> Result<(), RateLimitError>,
    mut fetch_page: impl FnMut(Page) -> PageFut,
    keep: impl FnOnce(UtxoRead),
) -> Result<AllUtxos, GetAllUtxosError>
where
    FirstPageFut: Future<Output = Result<GetUtxosResponse, String>>,
    PageFut: Future<Output = Result<GetUtxosResponse, String>>,
{
    let mut continued = kept.is_some();

    let mut read = if let Some(read) = kept {
        read
    } else {
        let started_at_ns = now();
        let first_page = fetch_first_page()
            .await
            .map_err(GetAllUtxosError::InternalError)?;

        UtxoRead {
            started_at_ns,
            utxos: first_page.utxos,
            next_page: first_page.next_page,
            refresh_down_to: None,
            finished_at_ns: None,
        }
    };

    let several_pages = continued || read.next_page.is_some();

    loop {
        read = match read_further_pages(read, &mut take_page, &mut fetch_page).await {
            Ok(read) => read,
            Err(ReadStopped::RateLimited(err, read)) => {
                keep(*read);
                return Err(GetAllUtxosError::RateLimited(err));
            }
            Err(ReadStopped::Failed(msg)) => return Err(GetAllUtxosError::InternalError(msg)),
        };

        if !continued {
            if several_pages {
                keep(UtxoRead {
                    started_at_ns: read.started_at_ns,
                    utxos: read.utxos.clone(),
                    next_page: None,
                    refresh_down_to: None,
                    // When it finished, not when the call began: one call can read pages for
                    // minutes. A refresh keeps the time the read first finished.
                    finished_at_ns: read.finished_at_ns.or_else(|| Some(now())),
                });
            }
            return Ok(AllUtxos {
                utxos: read.utxos,
                read_started_ns: read.started_at_ns,
            });
        }

        // The pages list the UTXOs as of a previous call. A refresh started in this call lists the
        // newer ones as of this call, unless the budget stops it, and then the call that completes
        // it refreshes again.
        continued = false;
        read.refresh_down_to = read.utxos.iter().map(|utxo| utxo.height).max();
        let newest = fetch_first_page()
            .await
            .map_err(GetAllUtxosError::InternalError)?;
        add_page(&mut read, newest);
    }
}

/// Adds the UTXOs of `page` to `read`, and points `read` to the page after it if the read goes on.
/// A refresh adds only the UTXOs above `UtxoRead::refresh_down_to`, as the read lists every UTXO
/// at or below that height and none above it, and ends at the page that reaches that height.
fn add_page(read: &mut UtxoRead, page: GetUtxosResponse) {
    let Some(down_to) = read.refresh_down_to else {
        read.utxos.extend(page.utxos);
        read.next_page = page.next_page;
        return;
    };

    let reached = page.utxos.iter().any(|utxo| utxo.height <= down_to);
    read.utxos
        .extend(page.utxos.into_iter().filter(|utxo| utxo.height > down_to));
    read.next_page = if reached { None } else { page.next_page };
}

/// Why [`read_further_pages`] stopped before the last page.
enum ReadStopped {
    /// The page budget ran out before the next page; the read so far, to be continued.
    RateLimited(RateLimitError, Box<UtxoRead>),
    /// A page could not be read.
    Failed(String),
}

/// Adds the UTXOs of the pages after those `read` holds, up to the last one or the end of a refresh
/// (see [`add_page`]), taking each page from `take_page` before `fetch_page` reads it. Both are
/// closures so unit tests can drive them.
async fn read_further_pages<Fut>(
    mut read: UtxoRead,
    mut take_page: impl FnMut() -> Result<(), RateLimitError>,
    mut fetch_page: impl FnMut(Page) -> Fut,
) -> Result<UtxoRead, ReadStopped>
where
    Fut: Future<Output = Result<GetUtxosResponse, String>>,
{
    while let Some(page) = read.next_page.take() {
        if let Err(err) = take_page() {
            read.next_page = Some(page);
            return Err(ReadStopped::RateLimited(err, Box::new(read)));
        }
        let response = fetch_page(page).await.map_err(ReadStopped::Failed)?;
        add_page(&mut read, response);
    }

    Ok(read)
}

/// Broadcasts a signed transaction from the backend's own cycles.
///
/// NOTE: Relies on the `bitcoin_send_transaction` endpoint.
/// See [IC Interface](https://internetcomputer.org/docs/current/references/ic-interface-spec/#ic-bitcoin_send_transaction)
pub async fn send_transaction(network: BitcoinNetwork, transaction: Vec<u8>) -> BroadcastOutcome {
    broadcast_outcome(
        bitcoin_send_transaction(&SendTransactionRequest {
            network: network.into(),
            transaction,
        })
        .await,
    )
}

/// Tells a call that went out from one that did not, or may not have.
///
/// The call is unbounded-wait, so there is no `SysUnknown`. A refusal is certain only when the
/// call was never made, the system rejected it before the Bitcoin canister ran it
/// (`SysFatal`, `SysTransient`, `DestinationInvalid`), or the Bitcoin canister rejected it with its
/// own error. Any other `CanisterReject` can come from the canister being uninstalled after it
/// forwarded the transaction, and a `CanisterError` (a trap) can come after the forwarding too.
/// A reply that does not decode is still a reply, so the transaction went out.
fn broadcast_outcome(result: CallResult<()>) -> BroadcastOutcome {
    match result {
        Ok(()) | Err(CallError::CandidDecodeFailed(_)) => BroadcastOutcome::Sent,
        Err(
            err @ (CallError::InsufficientLiquidCycleBalance(_) | CallError::CallPerformFailed(_)),
        ) => BroadcastOutcome::Refused {
            msg: err.to_string(),
        },
        Err(CallError::CallRejected(rejected)) => {
            let msg = rejected.to_string();
            match rejected.reject_code() {
                Ok(
                    RejectCode::SysFatal
                    | RejectCode::SysTransient
                    | RejectCode::DestinationInvalid,
                ) => BroadcastOutcome::Refused { msg },
                Ok(RejectCode::CanisterReject)
                    if rejected
                        .reject_message()
                        .starts_with(SEND_TRANSACTION_REFUSED_PREFIX) =>
                {
                    BroadcastOutcome::Refused { msg }
                }
                _ => BroadcastOutcome::Unknown { msg },
            }
        }
    }
}

/// Spawns a fee-cache update only if no previous update is still in flight.
/// If a previous update appears stuck (older than `FEE_UPDATE_TIMEOUT_NS`),
/// the stale lock is cleared and a new update is allowed to proceed.
fn spawn_fee_update_if_idle() {
    let now = ic_cdk::api::time();

    let update_in_progress = FEE_UPDATE_STARTED_AT.with(|cell| {
        if let Some(started) = *cell.borrow() {
            let elapsed = now.saturating_sub(started);

            if elapsed > FEE_UPDATE_TIMEOUT_NS {
                ic_cdk::eprintln!(
                    "Fee update appears stuck (started {}s ago), forcing unlock",
                    elapsed / 1_000_000_000
                );
                false
            } else {
                true
            }
        } else {
            false
        }
    });

    if update_in_progress {
        return;
    }

    FEE_UPDATE_STARTED_AT.with(|cell| {
        *cell.borrow_mut() = Some(now);
    });

    ic_cdk::futures::spawn_017_compat(async {
        let _ = update_fee_percentiles_cache().await;
        FEE_UPDATE_STARTED_AT.with(|cell| {
            *cell.borrow_mut() = None;
        });
    });
}

/// Sets up periodic refreshing of Bitcoin transaction fee data.
/// Pre-populates the cache synchronously with defaults so callers never see an empty cache,
/// then schedules async updates to replace them with live data.
pub fn init_fee_percentiles_cache() {
    ic_cdk::println!(
        "Initializing fee percentiles cache with {}-second update interval",
        FEE_PERCENTILES_UPDATE_INTERVAL.as_secs()
    );

    for network in [BitcoinNetwork::Mainnet, BitcoinNetwork::Testnet] {
        initialize_default_fee_percentiles(network);
    }

    // Schedule the initial cache population and timer setup to run after init completes
    set_timer(FEE_PERCENTILES_INITIAL_DELAY, async {
        // Set up the recurring timer to update the data
        set_timer_interval(FEE_PERCENTILES_UPDATE_INTERVAL, || async {
            spawn_fee_update_if_idle();
        });

        // Initialize the cache immediately (after init)
        spawn_fee_update_if_idle();
    });
}

/// Updates the Bitcoin transaction fee percentiles cache for all networks (Mainnet, Testnet,
/// Regtest) sequentially. Fetches current fee data from the bitcoin canister and stores it
/// in the thread-local cache for quick access by other functions.
///
/// Networks are fetched one at a time to avoid concurrent inter-canister callbacks: if one
/// call traps (e.g. Regtest on staging), sequential execution prevents it from corrupting
/// the shared Wasm future state that `join_all` would use.
async fn update_fee_percentiles_cache() -> Result<(), String> {
    // Create an array of network types to fetch
    let networks = [BitcoinNetwork::Mainnet, BitcoinNetwork::Testnet];

    for network in networks {
        match fetch_current_fee_percentiles(network).await {
            Ok(percentiles) => {
                FEE_PERCENTILES_CACHE.with(|cache| {
                    cache.borrow_mut().insert(network, percentiles);
                });
            }
            Err(err) => {
                ic_cdk::eprintln!(
                    "Failed to update fee percentiles for network {:?}: {}",
                    network,
                    err
                );
                // We don't return error here to allow the function to continue for other networks
            }
        }
    }

    Ok(())
}

/// Internal function that actually fetches the fee percentiles from the Bitcoin canister
async fn fetch_current_fee_percentiles(
    network: BitcoinNetwork,
) -> Result<Vec<MillisatoshiPerByte>, String> {
    bitcoin_get_current_fee_percentiles(&GetCurrentFeePercentilesRequest {
        network: network.into(),
    })
    .await
    .map_err(|err| err.to_string())
}

/// This function returns fee percentiles data from the in-memory cache.
/// If the data isn't available in the cache, it falls back to default values.
pub fn get_current_fee_percentiles(network: BitcoinNetwork) -> Vec<MillisatoshiPerByte> {
    // Try to get from cache first
    let cached_percentiles =
        FEE_PERCENTILES_CACHE.with(|cache| cache.borrow().get(&network).cloned());

    match cached_percentiles {
        Some(percentiles) if !percentiles.is_empty() => {
            // Use cached values
            percentiles
        }
        _ => {
            // Cache miss or empty cache, use default values
            ic_cdk::println!("Cache miss for network {:?}, using default values", network);

            // Initialize the default values for this network and return them directly
            initialize_default_fee_percentiles(network)
        }
    }
}

/// Returns the default fee in millisatoshis per byte for a given Bitcoin network.
/// This is used when actual fee data is not available from the Bitcoin API.
fn get_default_fee_for_network(network: BitcoinNetwork) -> u64 {
    match network {
        BitcoinNetwork::Mainnet => DEFAULT_MAINNET_FEE,
        BitcoinNetwork::Testnet => DEFAULT_TESTNET_FEE,
        BitcoinNetwork::Regtest => DEFAULT_REGTEST_FEE,
    }
}

/// Generates a list of fee percentiles based on a given default fee value.
/// The percentiles range from 50% to 150% of the default fee.
#[expect(
    clippy::cast_sign_loss,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss
)]
fn generate_fee_percentiles(default_fee: u64) -> Vec<u64> {
    let mut percentiles = Vec::with_capacity(100);

    for i in 0..100 {
        // Convert i to f64 using From trait to avoid potential issues
        let i_as_f64 = f64::from(i);

        // Calculate the factor, varying from 0.5 to 1.5 across percentiles
        let factor = 0.5 + (i_as_f64 / 100.0);

        // Use a threshold check to prevent overflow
        let max_safe_fee = (u64::MAX as f64 / 1.5) as u64;
        let value = if default_fee <= max_safe_fee {
            // Safe conversion - we know the result won't overflow u64
            (default_fee as f64 * factor) as u64
        } else {
            // Handle potential overflow by capping at max u64
            u64::MAX
        };

        percentiles.push(value);
    }

    percentiles
}

// Helper function to initialize default fee percentiles for a given network
fn initialize_default_fee_percentiles(network: BitcoinNetwork) -> Vec<u64> {
    let default_fee = get_default_fee_for_network(network);

    // Generate percentiles using the helper function
    let percentiles = generate_fee_percentiles(default_fee);

    FEE_PERCENTILES_CACHE.with(|cache| {
        cache.borrow_mut().insert(network, percentiles.clone());
    });

    ic_cdk::println!(
        "Initialized default fee percentiles for network {:?}",
        network
    );

    percentiles
}

#[cfg(test)]
mod tests {
    use std::{
        cell::{Cell, RefCell},
        future::ready,
    };

    use candid::Principal;
    use futures::executor::block_on;
    use ic_cdk::call::{
        CallPerformFailed, CallRejected, Error as CallError, InsufficientLiquidCycleBalance,
        RejectCode,
    };
    use ic_cdk_bitcoin_canister::{
        GetUtxosResponse, Network as BitcoinNetwork, OutPoint, Txid, Utxo,
    };
    use pretty_assertions::assert_eq;
    use serde_bytes::ByteBuf;
    use shared::types::signer::RateLimitError;

    use super::{
        add_page, broadcast_outcome, read_all_utxos, read_further_pages, AllUtxos,
        BroadcastOutcome, GetAllUtxosError, ReadStopped, UtxoRead,
    };
    use crate::bitcoin::utxo_read_model::{KeptUtxoRead, KeptUtxoReads, FINISHED_UTXO_READ_TTL_NS};

    const ADDRESS: &str = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";

    fn utxo(id: u8) -> Utxo {
        utxo_at(id, 100)
    }

    fn utxo_at(id: u8, height: u32) -> Utxo {
        Utxo {
            outpoint: OutPoint {
                txid: Txid::from([id; 32]),
                vout: 0,
            },
            value: 1_000,
            height,
        }
    }

    /// A page with the UTXO `id`, pointing to the page `next` if any.
    fn page(id: u8, next: Option<u8>) -> GetUtxosResponse {
        GetUtxosResponse {
            utxos: vec![utxo(id)],
            tip_block_hash: vec![],
            tip_height: 100,
            next_page: next.map(|n| ByteBuf::from(vec![n])),
        }
    }

    /// A read that has read only the first page, `first_page`.
    fn first_page_read(first_page: GetUtxosResponse) -> UtxoRead {
        UtxoRead {
            started_at_ns: 7,
            utxos: first_page.utxos,
            next_page: first_page.next_page,
            refresh_down_to: None,
            finished_at_ns: None,
        }
    }

    /// Pages 1 to 3, each pointing to the next.
    fn fetch_from_three_pages(
        fetched: &RefCell<Vec<u8>>,
    ) -> impl FnMut(ByteBuf) -> std::future::Ready<Result<GetUtxosResponse, String>> + '_ {
        move |token| {
            let id = token[0];
            fetched.borrow_mut().push(id);
            ready(Ok(page(id, (id < 3).then_some(id + 1))))
        }
    }

    fn rate_limit_error() -> RateLimitError {
        RateLimitError {
            max_calls: 20,
            window_ns: 60_000_000_000,
            caller: Principal::from_slice(&[1]),
        }
    }

    #[test]
    fn a_single_page_takes_nothing_from_the_budget() {
        let result = block_on(read_further_pages(
            first_page_read(page(1, None)),
            || panic!("a single page must not take from the budget"),
            |_| ready(Err("a single page must not fetch another".to_string())),
        ));

        assert_eq!(result.ok().map(|read| read.utxos), Some(vec![utxo(1)]));
    }

    #[test]
    fn every_further_page_is_taken_from_the_budget_before_it_is_read() {
        let fetched = RefCell::new(vec![]);
        let taken = RefCell::new(0);

        let result = block_on(read_further_pages(
            first_page_read(page(1, Some(2))),
            || {
                // Taken before the page is read: one more taken than fetched.
                assert_eq!(*taken.borrow(), fetched.borrow().len());
                *taken.borrow_mut() += 1;
                Ok(())
            },
            fetch_from_three_pages(&fetched),
        ));

        assert_eq!(
            result.ok(),
            Some(UtxoRead {
                started_at_ns: 7,
                utxos: vec![utxo(1), utxo(2), utxo(3)],
                next_page: None,
                refresh_down_to: None,
                finished_at_ns: None,
            })
        );
        assert_eq!(*taken.borrow(), 2);
        assert_eq!(*fetched.borrow(), vec![2, 3]);
    }

    #[test]
    fn a_used_up_budget_stops_before_the_next_page_and_returns_the_read_so_far() {
        let fetched = RefCell::new(vec![]);
        let mut left = 1;

        let result = block_on(read_further_pages(
            first_page_read(page(1, Some(2))),
            || {
                if left == 0 {
                    return Err(rate_limit_error());
                }
                left -= 1;
                Ok(())
            },
            fetch_from_three_pages(&fetched),
        ));

        let Err(ReadStopped::RateLimited(err, read)) = result else {
            panic!("a used-up budget must stop the read as rate-limited");
        };
        assert_eq!(err, rate_limit_error());
        assert_eq!(
            *read,
            UtxoRead {
                started_at_ns: 7,
                utxos: vec![utxo(1), utxo(2)],
                next_page: Some(ByteBuf::from(vec![3])),
                refresh_down_to: None,
                finished_at_ns: None,
            }
        );
        assert_eq!(*fetched.borrow(), vec![2]);
    }

    #[test]
    fn a_stopped_read_continues_from_its_next_page_and_keeps_its_start() {
        let fetched = RefCell::new(vec![]);

        let result = block_on(read_further_pages(
            UtxoRead {
                started_at_ns: 7,
                utxos: vec![utxo(1), utxo(2)],
                next_page: Some(ByteBuf::from(vec![3])),
                refresh_down_to: None,
                finished_at_ns: None,
            },
            || Ok(()),
            fetch_from_three_pages(&fetched),
        ));

        assert_eq!(
            result.ok(),
            Some(UtxoRead {
                started_at_ns: 7,
                utxos: vec![utxo(1), utxo(2), utxo(3)],
                next_page: None,
                refresh_down_to: None,
                finished_at_ns: None,
            })
        );
        assert_eq!(*fetched.borrow(), vec![3]);
    }

    /// One read of caller 1's address, whose pages are 1 to 3 and whose first page is now
    /// `first_page`, at `now_ns` with `budget` further pages.
    fn read_at(
        reads: &RefCell<KeptUtxoReads>,
        now_ns: u64,
        budget: u32,
        first_page: &GetUtxosResponse,
        fetched: &RefCell<Vec<u8>>,
    ) -> Result<AllUtxos, GetAllUtxosError> {
        let caller = Principal::from_slice(&[1]);
        let kept =
            reads
                .borrow_mut()
                .take(caller, BitcoinNetwork::Mainnet, ADDRESS, Some(4), now_ns);
        let mut left = budget;

        block_on(read_all_utxos(
            kept,
            || now_ns,
            || ready(Ok(first_page.clone())),
            || {
                if left == 0 {
                    return Err(rate_limit_error());
                }
                left -= 1;
                Ok(())
            },
            fetch_from_three_pages(fetched),
            |read| {
                reads.borrow_mut().keep(
                    caller,
                    BitcoinNetwork::Mainnet,
                    Some(4),
                    KeptUtxoRead {
                        address: ADDRESS.to_string(),
                        read,
                        finished_read_ttl_ns: FINISHED_UTXO_READ_TTL_NS,
                    },
                    now_ns,
                );
            },
        ))
    }

    #[test]
    fn an_address_read_over_two_calls_returns_every_utxo_as_of_the_first() {
        let reads = RefCell::new(KeptUtxoReads::default());
        let fetched = RefCell::new(vec![]);

        let first = read_at(&reads, 10, 1, &page(1, Some(2)), &fetched);

        assert!(matches!(first, Err(GetAllUtxosError::RateLimited(_))));
        assert_eq!(*fetched.borrow(), vec![2]);

        // By the next call, a UTXO has cleared the confirmation floor: the address's first page
        // now lists it before the others.
        let newest = GetUtxosResponse {
            utxos: vec![utxo_at(9, 101), utxo(1)],
            ..page(1, Some(2))
        };
        let second = read_at(&reads, 70, 1, &newest, &fetched);

        let Ok(AllUtxos {
            utxos,
            read_started_ns,
        }) = second
        else {
            panic!("the second call must finish the read");
        };
        assert_eq!(utxos, vec![utxo(1), utxo(2), utxo(3), utxo_at(9, 101)]);
        assert_eq!(read_started_ns, 10);
        assert_eq!(*fetched.borrow(), vec![2, 3]);
    }

    #[test]
    fn the_read_a_send_makes_right_after_the_check_reads_only_the_newest_page() {
        let reads = RefCell::new(KeptUtxoReads::default());
        let fetched = RefCell::new(vec![]);
        let caller = Principal::from_slice(&[1]);

        // The check before the send reads the address over two calls.
        let started = read_at(&reads, 10, 1, &page(1, Some(2)), &fetched);
        assert!(matches!(started, Err(GetAllUtxosError::RateLimited(_))));
        let check = read_at(&reads, 70, 1, &page(1, Some(2)), &fetched);
        assert!(check.is_ok());

        // The send's own read comes with no budget left, so it could not read every page again.
        // A UTXO has cleared the floor since the check.
        let newest = GetUtxosResponse {
            utxos: vec![utxo_at(9, 101), utxo(1)],
            ..page(1, Some(2))
        };
        let send = read_at(&reads, 71, 0, &newest, &fetched);

        let Ok(AllUtxos {
            utxos,
            read_started_ns,
        }) = send
        else {
            panic!("the send's read must continue the check's");
        };
        assert_eq!(utxos, vec![utxo(1), utxo(2), utxo(3), utxo_at(9, 101)]);
        assert_eq!(read_started_ns, 10);
        assert_eq!(*fetched.borrow(), vec![2, 3]);

        // Still kept until five minutes after the check finished it, whatever reads it since.
        let kept = reads
            .borrow_mut()
            .take(caller, BitcoinNetwork::Mainnet, ADDRESS, Some(4), 72);
        assert_eq!(kept.and_then(|read| read.finished_at_ns), Some(70));
    }

    #[test]
    fn a_read_of_one_page_is_not_kept() {
        let result = block_on(read_all_utxos(
            None,
            || 10,
            || ready(Ok(page(1, None))),
            || panic!("a single page must not take from the budget"),
            |_| ready(Err("a single page must not fetch another".to_string())),
            |_| panic!("a read of one page must not be kept"),
        ));

        assert!(result.is_ok());
    }

    #[test]
    fn a_read_of_several_pages_finished_in_one_call_reads_the_first_page_once_and_is_kept() {
        let first_pages = RefCell::new(0);
        let kept = RefCell::new(None);
        let fetched = RefCell::new(vec![]);

        let result = block_on(read_all_utxos(
            None,
            || 10,
            || {
                *first_pages.borrow_mut() += 1;
                ready(Ok(page(1, Some(2))))
            },
            || Ok(()),
            fetch_from_three_pages(&fetched),
            |read| *kept.borrow_mut() = Some(read),
        ));

        let Ok(AllUtxos {
            utxos,
            read_started_ns,
        }) = result
        else {
            panic!("a read within the budget must finish");
        };
        assert_eq!(utxos, vec![utxo(1), utxo(2), utxo(3)]);
        assert_eq!(read_started_ns, 10);
        assert_eq!(*first_pages.borrow(), 1);
        assert_eq!(
            kept.into_inner(),
            Some(UtxoRead {
                started_at_ns: 10,
                utxos: vec![utxo(1), utxo(2), utxo(3)],
                next_page: None,
                refresh_down_to: None,
                finished_at_ns: Some(10),
            })
        );
    }

    #[test]
    fn a_read_finished_in_one_long_call_is_kept_from_the_time_it_finished() {
        // At 3 seconds a page or more, the budget's window moves on as fast as the call takes
        // pages, so one call can read every page and take minutes: here its two further pages
        // take 6.
        const PAGE_NS: u64 = 3 * 60 * 1_000_000_000;
        let reads = RefCell::new(KeptUtxoReads::default());
        let caller = Principal::from_slice(&[1]);
        let clock = Cell::new(10);
        let fetched = RefCell::new(vec![]);
        let mut fetch_page = fetch_from_three_pages(&fetched);

        let result = block_on(read_all_utxos(
            None,
            || clock.get(),
            || ready(Ok(page(1, Some(2)))),
            || Ok(()),
            |token| {
                clock.set(clock.get() + PAGE_NS);
                fetch_page(token)
            },
            |read| {
                reads.borrow_mut().keep(
                    caller,
                    BitcoinNetwork::Mainnet,
                    Some(4),
                    KeptUtxoRead {
                        address: ADDRESS.to_string(),
                        read,
                        finished_read_ttl_ns: FINISHED_UTXO_READ_TTL_NS,
                    },
                    clock.get(),
                );
            },
        ));

        assert!(result.is_ok());
        let finished_ns = 10 + 2 * PAGE_NS;
        assert_eq!(clock.get(), finished_ns);
        let kept = reads.borrow_mut().take(
            caller,
            BitcoinNetwork::Mainnet,
            ADDRESS,
            Some(4),
            finished_ns + FINISHED_UTXO_READ_TTL_NS - 1,
        );
        assert_eq!(
            kept.map(|read| (read.started_at_ns, read.finished_at_ns)),
            Some((10, Some(finished_ns)))
        );
    }

    #[test]
    fn a_read_stopped_by_a_failed_page_is_not_kept() {
        let kept = RefCell::new(false);

        let result = block_on(read_all_utxos(
            Some(UtxoRead {
                started_at_ns: 10,
                utxos: vec![utxo(1)],
                next_page: Some(ByteBuf::from(vec![2])),
                refresh_down_to: None,
                finished_at_ns: None,
            }),
            || 70,
            || ready(Ok(page(1, Some(2)))),
            || Ok(()),
            |_| ready(Err("page unavailable".to_string())),
            |_| *kept.borrow_mut() = true,
        ));

        assert!(matches!(
            result,
            Err(GetAllUtxosError::InternalError(msg)) if msg == "page unavailable"
        ));
        assert!(!*kept.borrow());
    }

    /// A read continued from a previous call, holding UTXO 1, with its last page, page 2, to read.
    fn continued_read() -> UtxoRead {
        UtxoRead {
            started_at_ns: 10,
            utxos: vec![utxo(1)],
            next_page: Some(ByteBuf::from(vec![2])),
            refresh_down_to: None,
            finished_at_ns: None,
        }
    }

    /// The address's newest pages once UTXOs 11 and 12 have cleared the floor: the first one, with
    /// UTXO 12, then page 11, with UTXO 11 and UTXO 1.
    fn newest_first_page() -> GetUtxosResponse {
        GetUtxosResponse {
            utxos: vec![utxo_at(12, 102)],
            ..page(12, Some(11))
        }
    }

    /// Page 2 of [`continued_read`] and page 11 of [`newest_first_page`], which points to page 2.
    fn fetch_continued_pages(
        fetched: &RefCell<Vec<u8>>,
    ) -> impl FnMut(ByteBuf) -> std::future::Ready<Result<GetUtxosResponse, String>> + '_ {
        move |token| {
            let id = token[0];
            fetched.borrow_mut().push(id);
            ready(Ok(match id {
                2 => page(2, None),
                11 => GetUtxosResponse {
                    utxos: vec![utxo_at(11, 101), utxo(1)],
                    ..page(11, Some(2))
                },
                _ => panic!("no page {id}"),
            }))
        }
    }

    #[test]
    fn a_continued_read_reads_the_newest_pages_down_to_the_newest_utxo_listed() {
        let fetched = RefCell::new(vec![]);
        let mut taken = 0;

        let result = block_on(read_all_utxos(
            Some(continued_read()),
            || 70,
            || ready(Ok(newest_first_page())),
            || {
                taken += 1;
                Ok(())
            },
            fetch_continued_pages(&fetched),
            |_| {},
        ));

        let Ok(AllUtxos {
            utxos,
            read_started_ns,
        }) = result
        else {
            panic!("a read within the budget must finish");
        };
        assert_eq!(
            utxos,
            vec![utxo(1), utxo(2), utxo_at(12, 102), utxo_at(11, 101)]
        );
        assert_eq!(read_started_ns, 10);
        // Page 11 reaches UTXO 1, so the refresh does not go on to page 2.
        assert_eq!(*fetched.borrow(), vec![2, 11]);
        assert_eq!(taken, 2);
    }

    #[test]
    fn a_refresh_the_budget_stops_is_kept_and_refreshed_again_when_it_completes() {
        let fetched = RefCell::new(vec![]);
        let kept = RefCell::new(None);
        let mut left = 1;

        let first = block_on(read_all_utxos(
            Some(continued_read()),
            || 70,
            || ready(Ok(newest_first_page())),
            || {
                if left == 0 {
                    return Err(rate_limit_error());
                }
                left -= 1;
                Ok(())
            },
            fetch_continued_pages(&fetched),
            |read| *kept.borrow_mut() = Some(read),
        ));

        assert!(matches!(first, Err(GetAllUtxosError::RateLimited(_))));
        let kept = kept.into_inner();
        assert_eq!(
            kept,
            Some(UtxoRead {
                started_at_ns: 10,
                utxos: vec![utxo(1), utxo(2), utxo_at(12, 102)],
                next_page: Some(ByteBuf::from(vec![11])),
                refresh_down_to: Some(100),
                finished_at_ns: None,
            })
        );

        // By the next call, UTXO 13 has cleared the floor too.
        let second = block_on(read_all_utxos(
            kept,
            || 130,
            || {
                ready(Ok(GetUtxosResponse {
                    utxos: vec![utxo_at(13, 103), utxo_at(12, 102)],
                    ..page(13, Some(11))
                }))
            },
            || Ok(()),
            fetch_continued_pages(&fetched),
            |_| {},
        ));

        let Ok(AllUtxos {
            utxos,
            read_started_ns,
        }) = second
        else {
            panic!("the next call must finish the read");
        };
        assert_eq!(
            utxos,
            vec![
                utxo(1),
                utxo(2),
                utxo_at(12, 102),
                utxo_at(11, 101),
                utxo_at(13, 103)
            ]
        );
        assert_eq!(read_started_ns, 10);
        assert_eq!(*fetched.borrow(), vec![2, 11]);
    }

    #[test]
    fn a_refresh_page_adds_only_the_utxos_above_the_newest_listed() {
        let mut read = UtxoRead {
            started_at_ns: 10,
            utxos: vec![utxo(1), utxo(2)],
            next_page: None,
            refresh_down_to: Some(100),
            finished_at_ns: None,
        };

        add_page(
            &mut read,
            GetUtxosResponse {
                utxos: vec![utxo_at(12, 102), utxo_at(11, 101), utxo(1), utxo(2)],
                ..page(12, Some(3))
            },
        );

        assert_eq!(
            read,
            UtxoRead {
                started_at_ns: 10,
                utxos: vec![utxo(1), utxo(2), utxo_at(12, 102), utxo_at(11, 101)],
                next_page: None,
                refresh_down_to: Some(100),
                finished_at_ns: None,
            }
        );
    }

    #[test]
    fn a_failed_page_returns_no_utxos() {
        let result = block_on(read_further_pages(
            first_page_read(page(1, Some(2))),
            || Ok(()),
            |_| ready(Err("page unavailable".to_string())),
        ));

        assert!(matches!(
            &result,
            Err(ReadStopped::Failed(msg)) if msg == "page unavailable"
        ));
    }

    fn rejected(code: RejectCode, message: &str) -> CallError {
        CallError::CallRejected(CallRejected::with_rejection(
            code as u32,
            message.to_string(),
        ))
    }

    fn is_refused(outcome: &BroadcastOutcome) -> bool {
        matches!(outcome, BroadcastOutcome::Refused { .. })
    }

    #[test]
    fn a_reply_is_sent() {
        assert_eq!(broadcast_outcome(Ok(())), BroadcastOutcome::Sent);
    }

    #[test]
    fn a_call_never_made_is_refused() {
        for err in [
            CallError::InsufficientLiquidCycleBalance(InsufficientLiquidCycleBalance {
                available: 1,
                required: 2,
            }),
            CallError::CallPerformFailed(CallPerformFailed),
        ] {
            assert!(is_refused(&broadcast_outcome(Err(err))));
        }
    }

    #[test]
    fn a_system_reject_before_execution_is_refused() {
        for code in [
            RejectCode::SysFatal,
            RejectCode::SysTransient,
            RejectCode::DestinationInvalid,
        ] {
            assert!(
                is_refused(&broadcast_outcome(Err(rejected(code, "queue full")))),
                "{code}"
            );
        }
    }

    #[test]
    fn only_the_bitcoin_canisters_own_reject_is_refused() {
        assert!(is_refused(&broadcast_outcome(Err(rejected(
            RejectCode::CanisterReject,
            "send_transaction failed: MalformedTransaction",
        )))));
        assert_eq!(
            broadcast_outcome(Err(rejected(
                RejectCode::CanisterReject,
                "Canister has been uninstalled.",
            ))),
            BroadcastOutcome::Unknown {
                msg: "call rejected: 4 - Canister has been uninstalled.".to_string()
            }
        );
    }

    #[test]
    fn a_trap_or_an_unknown_code_is_unknown() {
        for err in [
            rejected(
                RejectCode::CanisterError,
                "Sending transaction bitcoin network must succeed",
            ),
            rejected(RejectCode::SysUnknown, "timeout"),
            CallError::CallRejected(CallRejected::with_rejection(42, "new code".to_string())),
        ] {
            assert!(matches!(
                broadcast_outcome(Err(err)),
                BroadcastOutcome::Unknown { .. }
            ));
        }
    }
}
