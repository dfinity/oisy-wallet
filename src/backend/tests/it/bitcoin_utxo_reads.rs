//! The BTC endpoints' UTXO reads over several pages, against the Bitcoin canister stub: a read the
//! caller's page budget stops goes on in the caller's next calls, a finished read stays kept for a
//! while, and the pruning reads the chain tip apart from its read at 4 confirmations.

use std::{ops::RangeInclusive, time::Duration};

use ::bitcoin::{
    absolute::LockTime, consensus, hashes::Hash, transaction::Version, Amount, ScriptBuf, Sequence,
    TxIn, TxOut, WPubkeyHash, Witness,
};
use candid::{decode_one, encode_one};
use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, OutPoint, Txid, Utxo};
use pocket_ic::common::rest::RawMessageId;
use pretty_assertions::assert_eq;
use serde_bytes::ByteBuf;
use shared::types::bitcoin::{
    BtcAddPendingTransactionError, BtcAddPendingTransactionRequest, BtcBroadcastTransactionError,
    BtcBroadcastTransactionRequest, BtcBroadcastTransactionResponse,
    BtcGetPendingTransactionsError, BtcGetPendingTransactionsReponse,
    BtcGetPendingTransactionsRequest, BtcGetSpendableUtxosError, BtcGetSpendableUtxosRequest,
    BtcGetSpendableUtxosResponse,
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

type SpendableUtxosResult = Result<BtcGetSpendableUtxosResponse, BtcGetSpendableUtxosError>;
type PendingTransactionsResult =
    Result<BtcGetPendingTransactionsReponse, BtcGetPendingTransactionsError>;

/// The UTXO at `height`, worth more than a send's fee.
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

fn by_height(mut utxos: Vec<Utxo>) -> Vec<Utxo> {
    utxos.sort_by_key(|utxo| utxo.height);
    utxos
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

/// A transaction spending `utxo` without a signature, which the backend refuses only after it has
/// read the caller's UTXOs and found `utxo` among them.
fn unsigned_spend(utxo: &Utxo) -> Vec<u8> {
    consensus::serialize(&::bitcoin::Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: vec![TxIn {
            previous_output: ::bitcoin::OutPoint {
                txid: ::bitcoin::Txid::from_byte_array(utxo.outpoint.txid.into()),
                vout: utxo.outpoint.vout,
            },
            script_sig: ScriptBuf::new(),
            sequence: Sequence::MAX,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(utxo.value / 2),
            script_pubkey: ScriptBuf::new_p2wpkh(&WPubkeyHash::from_byte_array([1; 20])),
        }],
    })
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

    fn spendable_utxos_request() -> BtcGetSpendableUtxosRequest {
        BtcGetSpendableUtxosRequest {
            network: BitcoinNetwork::Regtest,
            ii_delegation_chain: None,
        }
    }

    fn spendable_utxos(&self) -> SpendableUtxosResult {
        self.backend
            .update(
                controller(),
                "btc_get_spendable_utxos",
                Self::spendable_utxos_request(),
            )
            .expect("btc_get_spendable_utxos failed")
    }

    /// Submits a `btc_get_spendable_utxos` call without running it.
    fn submit_spendable_utxos(&self) -> RawMessageId {
        self.backend
            .pic
            .submit_call(
                self.backend.canister_id,
                controller(),
                "btc_get_spendable_utxos",
                encode_one(Self::spendable_utxos_request()).unwrap(),
            )
            .expect("btc_get_spendable_utxos was not accepted")
    }

    fn await_spendable_utxos(&self, call: RawMessageId) -> SpendableUtxosResult {
        let reply = self
            .backend
            .pic
            .await_call(call)
            .expect("btc_get_spendable_utxos failed");
        decode_one(&reply).expect("btc_get_spendable_utxos reply did not decode")
    }

    fn pending_transactions(&self) -> PendingTransactionsResult {
        self.backend
            .update(
                controller(),
                "btc_get_pending_transactions",
                BtcGetPendingTransactionsRequest {
                    network: BitcoinNetwork::Regtest,
                    ii_delegation_chain: None,
                },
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

    fn broadcast_transaction(
        &self,
        transaction: Vec<u8>,
    ) -> Result<BtcBroadcastTransactionResponse, BtcBroadcastTransactionError> {
        self.backend
            .update(
                controller(),
                "btc_broadcast_transaction",
                BtcBroadcastTransactionRequest {
                    network: BitcoinNetwork::Regtest,
                    transaction: ByteBuf::from(transaction),
                    ii_delegation_chain: None,
                },
            )
            .expect("btc_broadcast_transaction failed")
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

fn assert_spendable_utxos_rate_limited(result: &SpendableUtxosResult) {
    assert!(
        matches!(result, Err(BtcGetSpendableUtxosError::RateLimited(_))),
        "expected RateLimited, got {result:?}"
    );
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

    let (started, requests) = wallet.stub.requests_during(|| wallet.spendable_utxos());
    assert_spendable_utxos_rate_limited(&started);
    assert_eq!(requests, started_read());

    wallet.wait(NEXT_MINUTE);
    let (completed, requests) = wallet.stub.requests_during(|| wallet.spendable_utxos());
    let completed = completed.expect("the next call must finish the read");
    assert_eq!(by_height(completed.utxos), utxos(1..=UTXO_COUNT));
    assert_eq!(requests, completed_read());
}

#[test]
fn test_utxos_that_clear_the_floor_between_the_calls_are_listed_too() {
    let wallet = Wallet::new();

    let started = wallet.spendable_utxos();
    assert_spendable_utxos_rate_limited(&started);

    // Three new blocks, each with a UTXO of the address.
    let new_utxos = utxos(TIP_HEIGHT + 1..=TIP_HEIGHT + 3);
    wallet.stub.add_utxos(new_utxos.clone());
    wallet.stub.set_tip_height(TIP_HEIGHT + 3);

    wallet.wait(NEXT_MINUTE);
    let (completed, requests) = wallet.stub.requests_during(|| wallet.spendable_utxos());
    let completed = completed.expect("the next call must finish the read");
    assert_eq!(
        by_height(completed.utxos),
        [utxos(1..=UTXO_COUNT), new_utxos].concat()
    );
    // The read's last pages list the UTXOs as of its first page. The newest page lists the new
    // ones above the newest UTXO the read had, and reaches it.
    assert_eq!(requests, completed_read());
}

#[test]
fn test_a_send_right_after_the_check_reads_only_the_newest_page() {
    let wallet = Wallet::new();

    // The check before the send reads the address over two calls.
    let started = wallet.spendable_utxos();
    assert_spendable_utxos_rate_limited(&started);
    wallet.wait(NEXT_MINUTE);
    wallet
        .spendable_utxos()
        .expect("the next call must finish the read");

    // 11 pages of the budget are left this minute, too few to read the address again. UTXO 1 is on
    // its last page.
    let (sent, requests) = wallet
        .stub
        .requests_during(|| wallet.broadcast_transaction(unsigned_spend(&utxo(1))));
    // The input is found, so only the signature fails.
    assert_eq!(
        sent,
        Err(BtcBroadcastTransactionError::InvalidSignature { index: 0 })
    );
    assert_eq!(requests, vec![first_page()]);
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
            wallet.submit_spendable_utxos(),
            wallet.submit_spendable_utxos(),
        ];
        calls.map(|call| wallet.await_spendable_utxos(call))
    });
    for result in &results {
        assert_spendable_utxos_rate_limited(result);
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
    let (completed, requests) = wallet.stub.requests_during(|| wallet.spendable_utxos());
    let completed = completed.expect("the next call must finish the read");
    assert_eq!(by_height(completed.utxos), utxos(1..=UTXO_COUNT));
    assert_eq!(
        requests,
        [pages(furthest + 1..=29), vec![first_page()]].concat()
    );
}

#[test]
fn test_a_read_whose_page_token_is_refused_is_dropped_and_starts_over() {
    let wallet = Wallet::new();

    let started = wallet.spendable_utxos();
    assert_spendable_utxos_rate_limited(&started);

    // The block the read's page tokens were given out at is gone.
    wallet.stub.refuse_page_tokens();

    wallet.wait(NEXT_MINUTE);
    let (refused, requests) = wallet.stub.requests_during(|| wallet.spendable_utxos());
    assert!(
        matches!(
            &refused,
            Err(BtcGetSpendableUtxosError::InternalError { msg }) if msg.contains("UnknownTipBlockHash")
        ),
        "expected the refused page token, got {refused:?}"
    );
    // The stub records only the requests it answers.
    assert_eq!(requests, Vec::<String>::new());

    wallet.wait(NEXT_MINUTE);
    let (next, requests) = wallet.stub.requests_during(|| wallet.spendable_utxos());
    assert_spendable_utxos_rate_limited(&next);
    assert_eq!(requests, started_read());
}
