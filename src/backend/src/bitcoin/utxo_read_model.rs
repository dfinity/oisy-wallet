//! Reads of an address's UTXOs kept for the caller's next reads at the same confirmation floor: one
//! that ran out of the caller's page budget, which the next read continues from the page it stopped
//! at, and one of more than one page that has just finished, which the next reads continue by
//! reading only its newest pages again.

use std::collections::HashMap;

use candid::Principal;
use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, Page, Utxo};

/// How long after its first page a kept read can be continued. A continued read lists the
/// UTXOs as of its first page, plus the newer ones it reads when it completes, so this bounds how
/// far behind the chain a result can be. An hour of the per-caller page budget
/// (`BTC_UTXO_PAGES_RATE_LIMITER`) reads about 1,200 pages. An older kept read starts over.
pub const KEPT_UTXO_READ_TTL_NS: u64 = 60 * 60 * 1_000_000_000;

/// How long after it finishes a read of more than one page stays kept (within
/// `KEPT_UTXO_READ_TTL_NS`), so the caller's next reads read only its newest pages again. One call
/// cannot read every page of a large address, so the read a send makes right after the check before
/// it needs the check's read. Five minutes covers the signing between the two, and keeps short the
/// time a UTXO spent since the first page is still listed.
pub const FINISHED_UTXO_READ_TTL_NS: u64 = 5 * 60 * 1_000_000_000;

/// How long after it finishes a pruning's read at the chain tip stays kept: until
/// `KEPT_UTXO_READ_TTL_NS` after its first page, as a read under way. The pruning uses it once its
/// read at the other floor finishes again, and that read starts over `FINISHED_UTXO_READ_TTL_NS`
/// after it finishes, so with as many pages it finishes that long after the tip read. A tip read
/// kept longer frees no reservation a fresh one would not: the pruning frees a transaction only on
/// a tip read started after its hour.
pub const FINISHED_TIP_UTXO_READ_TTL_NS: u64 = KEPT_UTXO_READ_TTL_NS;

/// The most UTXOs the kept reads of all callers hold together, at 48 bytes each about 48 MB.
/// A read that would hold more is not kept, and the caller's next read starts over.
pub const MAX_KEPT_UTXO_READS_UTXOS: usize = 1_000_000;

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
    /// Set once a read of more than one page has finished: when it did. It then stays kept for
    /// `KeptUtxoRead::finished_read_ttl_ns` after that, and refreshing it does not move that time.
    pub finished_at_ns: Option<u64>,
}

/// A caller's `read` of `address` to keep for the caller's next reads. Once finished it stays kept
/// for `finished_read_ttl_ns` after it finishes (`FINISHED_UTXO_READ_TTL_NS`, or
/// `FINISHED_TIP_UTXO_READ_TTL_NS` for a pruning's read at the chain tip), within
/// `KEPT_UTXO_READ_TTL_NS` after its first page.
pub struct KeptUtxoRead {
    pub address: String,
    pub read: UtxoRead,
    pub finished_read_ttl_ns: u64,
}

impl KeptUtxoRead {
    fn has_expired(&self, now_ns: u64) -> bool {
        self.read
            .started_at_ns
            .saturating_add(KEPT_UTXO_READ_TTL_NS)
            <= now_ns
            || self.read.finished_at_ns.is_some_and(|finished_at_ns| {
                finished_at_ns.saturating_add(self.finished_read_ttl_ns) <= now_ns
            })
    }
}

/// The callers' kept reads, one per caller, network and confirmation floor, so a pruning's read at
/// the chain tip and the read at the floor a send waits for go on side by side.
pub struct KeptUtxoReads {
    reads: HashMap<(Principal, BitcoinNetwork, Option<u32>), KeptUtxoRead>,
    max_utxos: usize,
}

impl Default for KeptUtxoReads {
    fn default() -> Self {
        Self::new(MAX_KEPT_UTXO_READS_UTXOS)
    }
}

impl KeptUtxoReads {
    #[must_use]
    pub fn new(max_utxos: usize) -> Self {
        Self {
            reads: HashMap::new(),
            max_utxos,
        }
    }

    /// Takes out the caller's kept read of `address` at `min_confirmations`, if it can still
    /// be continued. A read of another address the caller left at that floor is dropped.
    pub fn take(
        &mut self,
        caller: Principal,
        network: BitcoinNetwork,
        address: &str,
        min_confirmations: Option<u32>,
        now_ns: u64,
    ) -> Option<UtxoRead> {
        let kept = self.reads.remove(&(caller, network, min_confirmations))?;

        (kept.address == address && !kept.has_expired(now_ns)).then_some(kept.read)
    }

    /// Whether the caller has a kept read of `address` at `min_confirmations` that can still be
    /// continued.
    #[must_use]
    pub fn holds(
        &self,
        caller: Principal,
        network: BitcoinNetwork,
        address: &str,
        min_confirmations: Option<u32>,
        now_ns: u64,
    ) -> bool {
        self.reads
            .get(&(caller, network, min_confirmations))
            .is_some_and(|kept| kept.address == address && !kept.has_expired(now_ns))
    }

    /// Keeps the caller's read for its next read, after dropping the reads that can no longer be
    /// continued.
    ///
    /// Two calls of one caller can read at the same floor at the same time: the read that got
    /// further is kept. A read is not kept if it can no longer be continued, or if the reads kept,
    /// the caller's at other floors included, would then hold more than `max_utxos` UTXOs.
    pub fn keep(
        &mut self,
        caller: Principal,
        network: BitcoinNetwork,
        min_confirmations: Option<u32>,
        mut entry: KeptUtxoRead,
        now_ns: u64,
    ) {
        self.reads.retain(|_, kept| !kept.has_expired(now_ns));

        if entry.has_expired(now_ns) {
            return;
        }

        let key = (caller, network, min_confirmations);

        if self
            .reads
            .get(&key)
            .is_some_and(|kept| kept.read.utxos.len() >= entry.read.utxos.len())
        {
            return;
        }

        let held_by_others: usize = self
            .reads
            .iter()
            .filter(|(other, _)| **other != key)
            .map(|(_, other)| other.read.utxos.len())
            .sum();

        if held_by_others.saturating_add(entry.read.utxos.len()) > self.max_utxos {
            return;
        }

        entry.read.utxos.shrink_to_fit();
        self.reads.insert(key, entry);
    }

    #[cfg(test)]
    fn held_utxos(&self) -> usize {
        self.reads.values().map(|kept| kept.read.utxos.len()).sum()
    }
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, OutPoint, Txid, Utxo};
    use pretty_assertions::assert_eq;
    use serde_bytes::ByteBuf;

    use super::{
        KeptUtxoRead, KeptUtxoReads, UtxoRead, FINISHED_TIP_UTXO_READ_TTL_NS,
        FINISHED_UTXO_READ_TTL_NS, KEPT_UTXO_READ_TTL_NS,
    };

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
            finished_at_ns: None,
        }
    }

    fn keep(reads: &mut KeptUtxoReads, caller_id: u8, kept: UtxoRead, now_ns: u64) {
        reads.keep(
            caller(caller_id),
            BitcoinNetwork::Mainnet,
            MIN_CONFIRMATIONS,
            KeptUtxoRead {
                address: ADDRESS.to_string(),
                read: kept,
                finished_read_ttl_ns: FINISHED_UTXO_READ_TTL_NS,
            },
            now_ns,
        );
    }

    fn take(reads: &mut KeptUtxoReads, caller_id: u8, now_ns: u64) -> Option<UtxoRead> {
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
        let mut reads = KeptUtxoReads::default();

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS + 1);

        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS + 2),
            Some(read(STARTED_AT_NS, 3, 4))
        );
        assert_eq!(take(&mut reads, 1, STARTED_AT_NS + 3), None);
    }

    #[test]
    fn a_read_is_taken_back_only_by_its_caller_on_its_network() {
        let mut reads = KeptUtxoReads::default();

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
    fn a_read_of_another_address_starts_over_and_is_dropped() {
        let mut reads = KeptUtxoReads::default();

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
    }

    #[test]
    fn reads_at_two_floors_are_kept_side_by_side() {
        let mut reads = KeptUtxoReads::default();
        let take_at_the_tip = |reads: &mut KeptUtxoReads| {
            reads.take(
                caller(1),
                BitcoinNetwork::Mainnet,
                ADDRESS,
                Some(1),
                STARTED_AT_NS,
            )
        };

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert_eq!(take_at_the_tip(&mut reads), None);

        reads.keep(
            caller(1),
            BitcoinNetwork::Mainnet,
            Some(1),
            KeptUtxoRead {
                address: ADDRESS.to_string(),
                read: read(STARTED_AT_NS, 5, 6),
                finished_read_ttl_ns: FINISHED_TIP_UTXO_READ_TTL_NS,
            },
            STARTED_AT_NS,
        );
        assert_eq!(reads.held_utxos(), 8);
        assert_eq!(take_at_the_tip(&mut reads), Some(read(STARTED_AT_NS, 5, 6)));
        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS),
            Some(read(STARTED_AT_NS, 3, 4))
        );
    }

    #[test]
    fn a_read_is_held_while_it_can_be_continued() {
        let mut reads = KeptUtxoReads::default();
        let holds = |reads: &KeptUtxoReads, address: &str, min_confirmations, now_ns| {
            reads.holds(
                caller(1),
                BitcoinNetwork::Mainnet,
                address,
                min_confirmations,
                now_ns,
            )
        };

        assert!(!holds(&reads, ADDRESS, MIN_CONFIRMATIONS, STARTED_AT_NS));

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);

        assert!(holds(&reads, ADDRESS, MIN_CONFIRMATIONS, STARTED_AT_NS));
        assert!(!holds(&reads, ADDRESS, Some(1), STARTED_AT_NS));
        assert!(!holds(
            &reads,
            "bc1qother",
            MIN_CONFIRMATIONS,
            STARTED_AT_NS
        ));
        assert!(!holds(
            &reads,
            ADDRESS,
            MIN_CONFIRMATIONS,
            STARTED_AT_NS + KEPT_UTXO_READ_TTL_NS
        ));
        // Holding a read leaves it kept.
        assert!(take(&mut reads, 1, STARTED_AT_NS).is_some());
    }

    #[test]
    fn a_read_can_be_continued_for_its_time_to_live_only() {
        let mut reads = KeptUtxoReads::default();
        let last_ns = STARTED_AT_NS + KEPT_UTXO_READ_TTL_NS - 1;

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert!(take(&mut reads, 1, last_ns).is_some());

        keep(&mut reads, 1, read(STARTED_AT_NS, 3, 4), STARTED_AT_NS);
        assert_eq!(take(&mut reads, 1, last_ns + 1), None);
    }

    #[test]
    fn a_read_past_its_time_to_live_is_not_kept() {
        let mut reads = KeptUtxoReads::default();

        keep(
            &mut reads,
            1,
            read(STARTED_AT_NS, 3, 4),
            STARTED_AT_NS + KEPT_UTXO_READ_TTL_NS,
        );

        assert_eq!(reads.held_utxos(), 0);
    }

    /// A read started at `started_at_ns` and finished at `finished_at_ns`, holding 3 UTXOs.
    fn finished_read(started_at_ns: u64, finished_at_ns: u64) -> UtxoRead {
        UtxoRead {
            next_page: None,
            finished_at_ns: Some(finished_at_ns),
            ..read(started_at_ns, 3, 0)
        }
    }

    #[test]
    fn a_finished_read_stays_kept_for_its_own_time_to_live_only() {
        let mut reads = KeptUtxoReads::default();
        let finished_at_ns = STARTED_AT_NS + 1_000;
        let last_ns = finished_at_ns + FINISHED_UTXO_READ_TTL_NS - 1;

        keep(
            &mut reads,
            1,
            finished_read(STARTED_AT_NS, finished_at_ns),
            finished_at_ns,
        );
        assert!(take(&mut reads, 1, last_ns).is_some());

        keep(
            &mut reads,
            1,
            finished_read(STARTED_AT_NS, finished_at_ns),
            finished_at_ns,
        );
        assert_eq!(take(&mut reads, 1, last_ns + 1), None);

        // Nor past the time to live of a read after its first page.
        let late_ns = STARTED_AT_NS + KEPT_UTXO_READ_TTL_NS - 1;
        keep(
            &mut reads,
            1,
            finished_read(STARTED_AT_NS, late_ns),
            late_ns,
        );
        assert_eq!(take(&mut reads, 1, late_ns + 1), None);
    }

    #[test]
    fn a_finished_tip_read_stays_kept_until_the_read_at_the_other_floor_finishes_again() {
        // A pruning's two reads, of as many pages: the tip read starts when the read at the other
        // floor finishes, and that read starts over once it is no longer kept.
        let mut reads = KeptUtxoReads::default();
        let read_ns = 25 * 60 * 1_000_000_000;
        let tip_started_ns = STARTED_AT_NS + read_ns;
        let tip_is_held = |reads: &KeptUtxoReads, now_ns| {
            reads.holds(caller(1), BitcoinNetwork::Mainnet, ADDRESS, Some(1), now_ns)
        };

        keep(
            &mut reads,
            1,
            finished_read(STARTED_AT_NS, tip_started_ns),
            tip_started_ns,
        );
        let other_started_again_ns = tip_started_ns + FINISHED_UTXO_READ_TTL_NS;
        assert_eq!(take(&mut reads, 1, other_started_again_ns), None);

        let tip_finished_ns = tip_started_ns + read_ns;
        reads.keep(
            caller(1),
            BitcoinNetwork::Mainnet,
            Some(1),
            KeptUtxoRead {
                address: ADDRESS.to_string(),
                read: finished_read(tip_started_ns, tip_finished_ns),
                finished_read_ttl_ns: FINISHED_TIP_UTXO_READ_TTL_NS,
            },
            tip_finished_ns,
        );

        let other_finished_again_ns = other_started_again_ns + read_ns;
        assert!(tip_is_held(&reads, other_finished_again_ns));
        // Not past the time to live of a read after its first page.
        assert!(!tip_is_held(&reads, tip_started_ns + KEPT_UTXO_READ_TTL_NS));
    }

    #[test]
    fn of_two_reads_by_one_caller_the_one_that_got_further_is_kept() {
        let mut reads = KeptUtxoReads::default();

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
        let mut reads = KeptUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 6, 7), STARTED_AT_NS);
        keep(&mut reads, 2, read(STARTED_AT_NS, 5, 6), STARTED_AT_NS);
        assert_eq!(reads.held_utxos(), 6);
        assert_eq!(take(&mut reads, 2, STARTED_AT_NS), None);

        keep(&mut reads, 2, read(STARTED_AT_NS, 4, 5), STARTED_AT_NS);
        assert_eq!(reads.held_utxos(), 10);
    }

    #[test]
    fn a_callers_read_at_another_floor_counts_against_the_cap() {
        let mut reads = KeptUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 6, 7), STARTED_AT_NS);
        reads.keep(
            caller(1),
            BitcoinNetwork::Mainnet,
            Some(1),
            KeptUtxoRead {
                address: ADDRESS.to_string(),
                read: read(STARTED_AT_NS, 5, 6),
                finished_read_ttl_ns: FINISHED_TIP_UTXO_READ_TTL_NS,
            },
            STARTED_AT_NS,
        );

        assert_eq!(reads.held_utxos(), 6);
    }

    #[test]
    fn a_callers_own_kept_read_does_not_count_against_the_cap_for_its_next() {
        let mut reads = KeptUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 6, 7), STARTED_AT_NS);
        keep(&mut reads, 1, read(STARTED_AT_NS, 9, 10), STARTED_AT_NS);

        assert_eq!(
            take(&mut reads, 1, STARTED_AT_NS),
            Some(read(STARTED_AT_NS, 9, 10))
        );
    }

    #[test]
    fn reads_that_can_no_longer_be_continued_free_their_room() {
        let mut reads = KeptUtxoReads::new(10);

        keep(&mut reads, 1, read(STARTED_AT_NS, 8, 9), STARTED_AT_NS);

        let later_ns = STARTED_AT_NS + KEPT_UTXO_READ_TTL_NS;
        keep(&mut reads, 2, read(later_ns, 8, 9), later_ns);

        assert_eq!(reads.held_utxos(), 8);
        assert_eq!(take(&mut reads, 1, later_ns), None);
        assert_eq!(take(&mut reads, 2, later_ns), Some(read(later_ns, 8, 9)));
    }
}
