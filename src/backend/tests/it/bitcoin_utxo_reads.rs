//! The BTC endpoints' UTXO reads over several pages, against the Bitcoin canister stub: a read the
//! caller's page budget stops goes on in the caller's next calls, a finished read stays kept for a
//! while, and the pruning reads the chain tip apart from its read at 4 confirmations.
//!
//! No endpoint returns the UTXOs a read lists. A reservation of UTXOs succeeds only if they are
//! listed, so the tests reserve some to tell.

use std::{ops::RangeInclusive, time::Duration};

use candid::{decode_one, encode_one};
use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, OutPoint, Txid, Utxo};
use pocket_ic::common::rest::RawMessageId;
use pretty_assertions::assert_eq;
use shared::types::bitcoin::{
    BtcAddPendingTransactionError, BtcAddPendingTransactionRequest, BtcGetPendingTransactionsError,
    BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsRequest,
};

use crate::utils::{
    bitcoin_canister_stub::{first_page_request, page_request, BitcoinCanisterStub},
    pocketic::{controller, BackendBuilder, PicBackend, PicCanisterTrait},
};

/// The stub's tip, above every UTXO a test starts with.
const TIP_HEIGHT: u32 = 1_000;

/// 30 of the stub's pages of 10: more than one call reads, its first page and the 20 further pages
/// of the caller's page budget for a minute.
const UTXO_COUNT: u32 = 300;

/// Long enough for the caller's page budget to refill.
const NEXT_MINUTE: Duration = Duration::from_secs(61);

type PendingTransactionsResult =
    Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>;

/// The UTXO at `height`.
fn utxo(height: u32) -> Utxo {
    let mut txid = [0; 32];
    txid[..4].copy_from_slice(&height.to_be_bytes());
    Utxo {
        outpoint: OutPoint {
            txid: Txid::from(txid),
            vout: 0,
        },
        value: 10_000 + u64::from(height),
        height,
    }
}

fn utxos(heights: RangeInclusive<u32>) -> Vec<Utxo> {
    heights.map(utxo).collect()
}

/// The address's first page, at the floor every read asks for on regtest.
fn first_page() -> String {
    first_page_request(1)
}

fn pages(indexes: RangeInclusive<u32>) -> Vec<String> {
    indexes.map(page_request).collect()
}

/// A read started in a call: the first page, then the 20 further pages of the page budget.
fn started_read() -> Vec<String> {
    [vec![first_page()], pages(1..=20)].concat()
}

/// The rest of a read started in a previous call: its last 9 pages, then the newest page again,
/// which reaches the newest UTXO the read lists.
fn completed_read() -> Vec<String> {
    [pages(21..=29), vec![first_page()]].concat()
}

/// The backend, with the stub at the Bitcoin canister's id serving `UTXO_COUNT` UTXOs at heights
/// 1 to `UTXO_COUNT` for the caller's address. The caller is the controller, which skips the
/// delegation check.
struct Wallet {
    backend: PicBackend,
    stub: BitcoinCanisterStub,
}

impl Wallet {
    fn new() -> Self {
        let backend = BackendBuilder::default()
            .with_bitcoin_canister_stub()
            .deploy();
        let stub = BitcoinCanisterStub::of(&backend);
        stub.set_tip_height(TIP_HEIGHT);
        stub.add_utxos(utxos(1..=UTXO_COUNT));
        backend.ensure_user_profile(controller());
        Self { backend, stub }
    }

    fn wait(&self, duration: Duration) {
        self.backend.pic.advance_time(duration);
    }

    fn pending_transactions_request() -> BtcGetPendingTransactionsRequest {
        BtcGetPendingTransactionsRequest {
            network: BitcoinNetwork::Regtest,
            ii_delegation_chain: None,
        }
    }

    /// Submits a `btc_get_pending_transactions` call without running it.
    fn submit_pending_transactions(&self) -> RawMessageId {
        self.backend
            .pic
            .submit_call(
                self.backend.canister_id,
                controller(),
                "btc_get_pending_transactions",
                encode_one(Self::pending_transactions_request()).unwrap(),
            )
            .expect("btc_get_pending_transactions was not accepted")
    }

    fn await_pending_transactions(&self, call: RawMessageId) -> PendingTransactionsResult {
        let reply = self
            .backend
            .pic
            .await_call(call)
            .expect("btc_get_pending_transactions failed");
        decode_one(&reply).expect("btc_get_pending_transactions reply did not decode")
    }

    fn pending_transactions(&self) -> PendingTransactionsResult {
        self.backend
            .update(
                controller(),
                "btc_get_pending_transactions",
                Self::pending_transactions_request(),
            )
            .expect("btc_get_pending_transactions failed")
    }

    fn add_pending_transaction(
        &self,
        utxos: Vec<Utxo>,
    ) -> Result<(), BtcAddPendingTransactionError> {
        self.backend
            .update(
                controller(),
                "btc_add_pending_transaction",
                BtcAddPendingTransactionRequest {
                    txid: vec![0xab; 32],
                    utxos,
                    network: BitcoinNetwork::Regtest,
                    ii_delegation_chain: None,
                },
            )
            .expect("btc_add_pending_transaction failed")
    }

    /// Reserves UTXO 1 in a pending transaction, then lets an hour and a minute pass: the
    /// reservation is past its hour and still spends a listed UTXO, so the pruning reads the tip.
    fn reserve_utxo_an_hour_ago(&self) {
        let started = self.pending_transactions();
        assert!(
            matches!(started, Err(BtcGetPendingTransactionsError::RateLimited(_))),
            "{started:?}"
        );
        self.wait(NEXT_MINUTE);
        self.pending_transactions()
            .expect("the next call must finish the read");
        assert_eq!(self.add_pending_transaction(vec![utxo(1)]), Ok(()));

        self.wait(Duration::from_mins(61));
    }
}

fn assert_pending_transactions_rate_limited(result: &PendingTransactionsResult) {
    assert!(
        matches!(result, Err(BtcGetPendingTransactionsError::RateLimited(_))),
        "expected RateLimited, got {result:?}"
    );
}

#[test]
fn test_a_read_of_more_pages_than_one_call_reads_goes_on_a_minute_later() {
    let wallet = Wallet::new();

    let (started, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    assert_pending_transactions_rate_limited(&started);
    assert_eq!(requests, started_read());

    wallet.wait(NEXT_MINUTE);
    let (completed, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    completed.expect("the next call must finish the read");
    assert_eq!(requests, completed_read());

    // The read lists the oldest UTXO, on its last page, and the newest, on its first.
    assert_eq!(
        wallet.add_pending_transaction(vec![utxo(1), utxo(UTXO_COUNT)]),
        Ok(())
    );
}

#[test]
fn test_utxos_that_clear_the_floor_between_the_calls_are_listed_too() {
    let wallet = Wallet::new();

    let started = wallet.pending_transactions();
    assert_pending_transactions_rate_limited(&started);

    // Three new blocks, each with a UTXO of the address.
    let new_utxos = utxos(TIP_HEIGHT + 1..=TIP_HEIGHT + 3);
    wallet.stub.add_utxos(new_utxos.clone());
    wallet.stub.set_tip_height(TIP_HEIGHT + 3);

    wallet.wait(NEXT_MINUTE);
    let (completed, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    completed.expect("the next call must finish the read");
    // The read's last pages list the UTXOs as of its first page. The newest page lists the new
    // ones above the newest UTXO the read had, and reaches it.
    assert_eq!(requests, completed_read());

    assert_eq!(
        wallet.add_pending_transaction([vec![utxo(1)], new_utxos].concat()),
        Ok(())
    );
}

#[test]
fn test_a_reservation_after_the_check_reads_only_the_newest_page_for_five_minutes() {
    let wallet = Wallet::new();

    let started = wallet.pending_transactions();
    assert_pending_transactions_rate_limited(&started);
    wallet.wait(NEXT_MINUTE);
    wallet
        .pending_transactions()
        .expect("the next call must finish the read");

    let (reserved, requests) = wallet
        .stub
        .requests_during(|| wallet.add_pending_transaction(vec![utxo(1)]));
    assert_eq!(reserved, Ok(()));
    assert_eq!(requests, vec![first_page()]);

    wallet.wait(Duration::from_mins(4));
    let (pending, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    let pending = pending.expect("a kept read must finish");
    assert_eq!(pending.transactions.len(), 1);
    assert_eq!(requests, vec![first_page()]);

    // Five minutes after the check finished it, the read is no longer kept and starts over.
    wallet.wait(Duration::from_mins(1));
    let (pending, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    assert_pending_transactions_rate_limited(&pending);
    assert_eq!(requests, started_read());
}

#[test]
fn test_a_reservation_past_its_hour_stays_while_the_tip_read_goes_on() {
    let wallet = Wallet::new();
    wallet.reserve_utxo_an_hour_ago();

    // The read at 4 confirmations starts over, and the page budget stops it: nothing is pruned.
    let (pruned, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    assert_pending_transactions_rate_limited(&pruned);
    assert_eq!(requests, started_read());

    // It finishes a minute later, still listing UTXO 1, so the pruning reads the tip, which its own
    // page budget stops. The reservation stays while that read goes on.
    wallet.wait(NEXT_MINUTE);
    let (pruned, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    let pruned = pruned.expect("the read at 4 confirmations must finish");
    assert_eq!(pruned.transactions.len(), 1);
    assert_eq!(requests, [completed_read(), started_read()].concat());

    // The tip read finishes a minute later. It lists UTXO 1, so the transaction is in no block and
    // the reservation is freed.
    wallet.wait(NEXT_MINUTE);
    let (pruned, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    let pruned = pruned.expect("both reads must finish");
    assert_eq!(pruned.transactions.len(), 0);
    assert_eq!(requests, [vec![first_page()], completed_read()].concat());
}

#[test]
fn test_the_pruning_reads_the_tip_apart_from_its_read_at_four_confirmations() {
    let wallet = Wallet::new();
    wallet.reserve_utxo_an_hour_ago();

    let pruned = wallet.pending_transactions();
    assert_pending_transactions_rate_limited(&pruned);
    wallet.wait(NEXT_MINUTE);
    let (pruned, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    let pruned = pruned.expect("the read at 4 confirmations must finish");
    assert_eq!(pruned.transactions.len(), 1);
    assert_eq!(requests, [completed_read(), started_read()].concat());

    // Five minutes after it finished, the read at 4 confirmations starts over, and the page budget
    // stops it. The tip read still goes on in that call, from the page it stopped at, and finishes.
    wallet.wait(Duration::from_mins(6));
    let (pruned, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    assert_pending_transactions_rate_limited(&pruned);
    assert_eq!(requests, [started_read(), completed_read()].concat());

    // The read at 4 confirmations finishes a minute later. The finished tip read is still kept, so
    // the pruning reads only its newest page again, and frees the reservation.
    wallet.wait(NEXT_MINUTE);
    let (pruned, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    let pruned = pruned.expect("both reads must finish");
    assert_eq!(pruned.transactions.len(), 0);
    assert_eq!(requests, [completed_read(), vec![first_page()]].concat());
}

#[test]
fn test_of_two_interleaving_calls_of_one_caller_the_read_that_got_further_goes_on() {
    let wallet = Wallet::new();

    // Both calls are submitted before either runs, so their reads interleave.
    let (results, requests) = wallet.stub.requests_during(|| {
        let calls = [
            wallet.submit_pending_transactions(),
            wallet.submit_pending_transactions(),
        ];
        calls.map(|call| wallet.await_pending_transactions(call))
    });
    for result in &results {
        assert_pending_transactions_rate_limited(result);
    }

    // Each read its first page, and the two shared the caller's 20 further pages.
    let first_pages = requests
        .iter()
        .filter(|request| **request == first_page())
        .count();
    assert_eq!(first_pages, 2);
    let indexes: Vec<u32> = requests
        .iter()
        .filter_map(|request| request.strip_prefix("page ")?.parse().ok())
        .collect();
    assert_eq!(indexes.len(), 20);
    // Both read their page 1, so they went on side by side.
    assert_eq!(indexes.iter().filter(|index| **index == 1).count(), 2);
    let furthest = indexes.iter().copied().max().unwrap();

    wallet.wait(NEXT_MINUTE);
    let (completed, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    completed.expect("the next call must finish the read");
    assert_eq!(
        requests,
        [pages(furthest + 1..=29), vec![first_page()]].concat()
    );
    assert_eq!(
        wallet.add_pending_transaction(vec![utxo(1), utxo(UTXO_COUNT)]),
        Ok(())
    );
}

#[test]
fn test_a_read_whose_page_token_is_refused_is_dropped_and_starts_over() {
    let wallet = Wallet::new();

    let started = wallet.pending_transactions();
    assert_pending_transactions_rate_limited(&started);

    // The block the read's page tokens were given out at is gone.
    wallet.stub.refuse_page_tokens();

    wallet.wait(NEXT_MINUTE);
    let (refused, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    assert!(
        matches!(
            &refused,
            Err(BtcGetPendingTransactionsError::InternalError { msg }) if msg.contains("UnknownTipBlockHash")
        ),
        "expected the refused page token, got {refused:?}"
    );
    // The stub records only the requests it answers.
    assert_eq!(requests, Vec::<String>::new());

    wallet.wait(NEXT_MINUTE);
    let (next, requests) = wallet
        .stub
        .requests_during(|| wallet.pending_transactions());
    assert_pending_transactions_rate_limited(&next);
    assert_eq!(requests, started_read());
}
