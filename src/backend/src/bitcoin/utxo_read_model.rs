//! Reads of an address's UTXOs that ran out of the caller's page budget, kept so that the caller's
//! next read continues from the page it stopped at.

use std::collections::HashMap;

use candid::Principal;
use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, Page, Utxo};

/// How long after its first page an unfinished read can be continued. A continued read lists the
/// UTXOs as of its first page, plus the newer ones it reads when it completes, so this bounds how
/// far behind the chain a result can be. An hour of the per-caller page budget
/// (`BTC_UTXO_PAGES_RATE_LIMITER`) reads about 1,200 pages. An older unfinished read starts over.
pub const UNFINISHED_UTXO_READ_TTL_NS: u64 = 60 * 60 * 1_000_000_000;

/// The most UTXOs the unfinished reads of all callers hold together, at 48 bytes each about 48 MB.
/// A read that would hold more is not kept, and the caller's next read starts over.
pub const MAX_UNFINISHED_UTXO_READS_UTXOS: usize = 1_000_000;

/// A read of an address's UTXOs: the UTXOs of the pages read so far, the page to read next, if any,
/// and when the first page was read.
#[derive(Debug, PartialEq, Eq)]
pub struct UtxoRead {
    pub started_at_ns: u64,
    pub utxos: Vec<Utxo>,
    pub next_page: Option<Page>,
    /// Set while a read continued from a previous call reads its newest pages again (see
    /// `bitcoin::api::get_all_utxos`): the height of the newest UTXO it listed when that refresh
    /// began. The read lists every UTXO at or below that height already and none above it, so the
    /// refresh adds only the UTXOs above it and ends at the first page that reaches it.
    pub refresh_down_to: Option<u32>,
}

struct UnfinishedUtxoRead {
    address: String,
    min_confirmations: Option<u32>,
    read: UtxoRead,
}

impl UnfinishedUtxoRead {
    fn has_expired(&self, now_ns: u64) -> bool {
        self.read
            .started_at_ns
            .saturating_add(UNFINISHED_UTXO_READ_TTL_NS)
            <= now_ns
    }
}

/// The callers' unfinished reads, one per caller and network.
pub struct UnfinishedUtxoReads {
    reads: HashMap<(Principal, BitcoinNetwork), UnfinishedUtxoRead>,
    max_utxos: usize,
}

impl Default for UnfinishedUtxoReads {
    fn default() -> Self {
        Self::new(MAX_UNFINISHED_UTXO_READS_UTXOS)
    }
}

impl UnfinishedUtxoReads {
    #[must_use]
    pub fn new(max_utxos: usize) -> Self {
        Self {
            reads: HashMap::new(),
            max_utxos,
        }
    }

    /// Takes out the caller's unfinished read of `address` at `min_confirmations`, if it can still
    /// be continued. Any other read the caller left on `network` is dropped.
    pub fn take(
        &mut self,
        caller: Principal,
        network: BitcoinNetwork,
        address: &str,
        min_confirmations: Option<u32>,
        now_ns: u64,
    ) -> Option<UtxoRead> {
        let unfinished = self.reads.remove(&(caller, network))?;

        (unfinished.address == address
            && unfinished.min_confirmations == min_confirmations
            && !unfinished.has_expired(now_ns))
        .then_some(unfinished.read)
    }

    /// Keeps the caller's unfinished `read` of `address` for its next read, after dropping the
    /// reads that can no longer be continued.
    ///
    /// Two calls of one caller can read at the same time: the read that got further is kept. A read
    /// is not kept if it can no longer be continued, or if the reads kept would then hold more than
    /// `max_utxos` UTXOs.
    pub fn keep(
        &mut self,
        caller: Principal,
        network: BitcoinNetwork,
        address: String,
        min_confirmations: Option<u32>,
        read: UtxoRead,
        now_ns: u64,
    ) {
        self.reads
            .retain(|_, unfinished| !unfinished.has_expired(now_ns));

        let mut unfinished = UnfinishedUtxoRead {
            address,
            min_confirmations,
            read,
        };

        if unfinished.has_expired(now_ns) {
            return;
        }

        let key = (caller, network);

        if self
            .reads
            .get(&key)
            .is_some_and(|kept| kept.read.utxos.len() >= unfinished.read.utxos.len())
        {
            return;
        }

        let held_by_others: usize = self
            .reads
            .iter()
            .filter(|(other, _)| **other != key)
            .map(|(_, other)| other.read.utxos.len())
            .sum();

        if held_by_others.saturating_add(unfinished.read.utxos.len()) > self.max_utxos {
            return;
        }

        unfinished.read.utxos.shrink_to_fit();
        self.reads.insert(key, unfinished);
    }

    #[cfg(test)]
    fn held_utxos(&self) -> usize {
        self.reads
            .values()
            .map(|unfinished| unfinished.read.utxos.len())
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, OutPoint, Txid, Utxo};
    use pretty_assertions::assert_eq;
    use serde_bytes::ByteBuf;

    use super::{UnfinishedUtxoReads, UtxoRead, UNFINISHED_UTXO_READ_TTL_NS};

    const ADDRESS: &str = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
    const MIN_CONFIRMATIONS: Option<u32> = Some(4);
    const STARTED_AT_NS: u64 = 1_000_000_000_000;

    fn caller(id: u8) -> Principal {
        Principal::from_slice(&[id])
    }

    /// A read started at `started_at_ns` holding `count` UTXOs, with page `next` still to read.
    fn read(started_at_ns: u64, count: u8, next: u8) -> UtxoRead {
        UtxoRead {
            started_at_ns,
            utxos: (0..count)
                .map(|id| Utxo {
                    outpoint: OutPoint {
                        txid: Txid::from([id; 32]),
                        vout: 0,
                    },
                    value: 1_000,
                    height: 100,
                })
                .collect(),
            next_page: Some(ByteBuf::from(vec![next])),
            refresh_down_to: None,
        }
    }

    fn keep(reads: &mut UnfinishedUtxoReads, caller_id: u8, unfinished: UtxoRead, now_ns: u64) {
        reads.keep(
            caller(caller_id),
            BitcoinNetwork::Mainnet,
            ADDRESS.to_string(),
            MIN_CONFIRMATIONS,
            unfinished,
            now_ns,
        );
    }

    fn take(reads: &mut UnfinishedUtxoReads, caller_id: u8, now_ns: u64) -> Option<UtxoRead> {
        reads.take(
            caller(caller_id),
            BitcoinNetwork::Mainnet,
            ADDRESS,
            MIN_CONFIRMATIONS,
            now_ns,
        )
    }

    #[test]
    fn a_kept_read_is_taken_back_by_the_callers_next_read() {
        let mut reads = UnfinishedUtxoReads::default();

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS + 1);

        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS + 2),
            Some(read(STARTED_AT_NS, 3, 4))
        );
        assert_eq!(take(&mut reads, 1, STARTED_AT_NS + 3), None);
    }

    #[test]
    fn a_read_is_taken_back_only_by_its_caller_on_its_network() {
        let mut reads = UnfinishedUtxoReads::default();

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);

        assert_eq!(take(&mut reads, 2, STARTED_AT_NS), None);
        assert_eq!(
            reads.take(
                caller(1),
                BitcoinNetwork::Testnet,
                ADDRESS,
                MIN_CONFIRMATIONS,
                STARTED_AT_NS
            ),
            None
        );
        assert!(take(&mut reads, 1, STARTED_AT_NS).is_some());
    }

    #[test]
    fn a_read_of_another_address_or_floor_starts_over_and_is_dropped() {
        let mut reads = UnfinishedUtxoReads::default();

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert_eq!(
            reads.take(
                caller(1),
                BitcoinNetwork::Mainnet,
                "bc1qother",
                MIN_CONFIRMATIONS,
                STARTED_AT_NS
            ),
            None
        );
        assert_eq!(take(&mut reads, 1, STARTED_AT_NS), None);

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert_eq!(
            reads.take(
                caller(1),
                BitcoinNetwork::Mainnet,
                ADDRESS,
                Some(1),
                STARTED_AT_NS
            ),
            None
        );
        assert_eq!(take(&mut reads, 1, STARTED_AT_NS), None);
    }

    #[test]
    fn a_read_can_be_continued_for_its_time_to_live_only() {
        let mut reads = UnfinishedUtxoReads::default();
        let last_ns = STARTED_AT_NS + UNFINISHED_UTXO_READ_TTL_NS - 1;

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert!(take(&mut reads, 1, last_ns).is_some());

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert_eq!(take(&mut reads, 1, last_ns + 1), None);
    }

    #[test]
    fn a_read_past_its_time_to_live_is_not_kept() {
        let mut reads = UnfinishedUtxoReads::default();

        keep(
            &mut reads,
            1,
            read(STARTED_AT_NS, 3, 4),
            STARTED_AT_NS + UNFINISHED_UTXO_READ_TTL_NS,
        );

        assert_eq!(reads.held_utxos(), 0);
    }

    #[test]
    fn of_two_reads_by_one_caller_the_one_that_got_further_is_kept() {
        let mut reads = UnfinishedUtxoReads::default();

        keep(&mut reads, 1, read(STARTED_AT_NS, 5, 6), STARTED_AT_NS);
        keep(
            &mut reads,
            1,
            read(STARTED_AT_NS + 1, 2, 3),
            STARTED_AT_NS + 1,
        );
        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS + 2),
            Some(read(STARTED_AT_NS, 5, 6))
        );

        keep(&mut reads, 1, read(STARTED_AT_NS, 2, 3), STARTED_AT_NS);
        keep(
            &mut reads,
            1,
            read(STARTED_AT_NS + 1, 5, 6),
            STARTED_AT_NS + 1,
        );
        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS + 2),
            Some(read(STARTED_AT_NS + 1, 5, 6))
        );
    }

    #[test]
    fn a_read_that_would_hold_more_than_the_cap_is_not_kept() {
        let mut reads = UnfinishedUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 6, 7), STARTED_AT_NS);
        keep(&mut reads, 2, read(STARTED_AT_NS, 5, 6), STARTED_AT_NS);
        assert_eq!(reads.held_utxos(), 6);
        assert_eq!(take(&mut reads, 2, STARTED_AT_NS), None);

        keep(&mut reads, 2, read(STARTED_AT_NS, 4, 5), STARTED_AT_NS);
        assert_eq!(reads.held_utxos(), 10);
    }

    #[test]
    fn a_callers_own_kept_read_does_not_count_against_the_cap_for_its_next() {
        let mut reads = UnfinishedUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 6, 7), STARTED_AT_NS);
        keep(&mut reads, 1, read(STARTED_AT_NS, 9, 10), STARTED_AT_NS);

        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS),
            Some(read(STARTED_AT_NS, 9, 10))
        );
    }

    #[test]
    fn reads_that_can_no_longer_be_continued_free_their_room() {
        let mut reads = UnfinishedUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 8, 9), STARTED_AT_NS);

        let later_ns = STARTED_AT_NS + UNFINISHED_UTXO_READ_TTL_NS;
        keep(&mut reads, 2, read(later_ns, 8, 9), later_ns);

        assert_eq!(reads.held_utxos(), 8);
        assert_eq!(take(&mut reads, 1, later_ns), None);
        assert_eq!(take(&mut reads, 2, later_ns), Some(read(later_ns, 8, 9)));
    }
}
