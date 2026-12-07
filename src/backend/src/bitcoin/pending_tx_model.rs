use std::{cmp::Reverse, collections::HashSet};

use candid::Principal;
use ic_cdk_bitcoin_canister::{Txid, Utxo};
use shared::types::bitcoin::StoredPendingTransaction;

use crate::{
    bitcoin::utxo_read_model::KEPT_UTXO_READ_TTL_NS,
    types::{BtcUserPendingTransactionsMap, Candid, StoredPrincipal},
};

const MAX_PENDING_TRANSACTIONS: usize = 1000;

const MAX_ADDRESS_COUNT_PER_USER: usize = 20;

const HOUR_IN_NS: u64 = 60 * 60 * 1_000_000_000;

/// How long past its hour a pending transaction waits for a read of the chain tip that can tell
/// whether it is in a block. A read the page budget stops goes on in later calls for as long as it
/// can be continued, which is this long after its first page, so one begun at the transaction's
/// hour finishes within it if it can.
const TIP_READ_WAIT_NS: u64 = KEPT_UTXO_READ_TTL_NS;

/// What a pruning knows of an address's utxos at the chain tip (see
/// [`BtcUserPendingTransactionsModel::prune_pending_transactions`]).
pub enum TipUtxos {
    /// Not read, or its read failed or cannot be continued by a later call.
    Unread,
    /// Its read stopped on the page budget, and a later call goes on with it.
    Reading,
    /// Read in full, as of `read_started_ns`.
    Read {
        outpoints: HashSet<(Txid, u32)>,
        read_started_ns: u64,
    },
}

impl TipUtxos {
    /// The tip as `utxos`, read from `read_started_ns` on.
    #[must_use]
    pub fn read(utxos: &[Utxo], read_started_ns: u64) -> Self {
        Self::Read {
            outpoints: outpoints(utxos),
            read_started_ns,
        }
    }
}

// With this structure, if multiple users share the same address
// they wouldn't share the pending transactions.
// This is not possible with the current implementation of the addresses in CFS.
// But something to have in mind for the future.
pub struct BtcUserPendingTransactionsModel<'a> {
    /// Map of `user_principal` to `PendingTransactionsMap`;
    pending_transactions_map: &'a mut BtcUserPendingTransactionsMap,
    /// Maximum number of transactions that will be stored per `(principal, address)` tuple.
    max_pending_transactions: usize,
    /// Maximum number of addresses per user.
    max_addresses_per_user: usize,
}

impl<'a> BtcUserPendingTransactionsModel<'a> {
    pub fn new(
        pending_transactions_map: &'a mut BtcUserPendingTransactionsMap,
        max_pending_txs: Option<usize>,
        max_addresses_per_user: Option<usize>,
    ) -> Self {
        Self {
            pending_transactions_map,
            max_pending_transactions: max_pending_txs.unwrap_or(MAX_PENDING_TRANSACTIONS),
            max_addresses_per_user: max_addresses_per_user.unwrap_or(MAX_ADDRESS_COUNT_PER_USER),
        }
    }

    /// Returns the pending transactions of a specific principal per address.
    pub fn get_pending_transactions(
        &self,
        principal: &Principal,
        address: &str,
    ) -> Vec<StoredPendingTransaction> {
        let stored_principal = StoredPrincipal(*principal);
        self.pending_transactions_map
            .get(&stored_principal)
            .and_then(|map| map.0.get(address).cloned())
            .unwrap_or_default()
    }

    /// Adds a pending transaction for a specific principal and address.
    /// It has a limit of storable transactions set on init.
    pub fn add_pending_transaction(
        &mut self,
        principal: Principal,
        address: String,
        new_transaction: StoredPendingTransaction,
    ) -> Result<(), String> {
        let stored_principal = StoredPrincipal(principal);
        let mut address_map = self
            .pending_transactions_map
            .get(&stored_principal)
            .map(|c| c.0)
            .unwrap_or_default();

        if let Some(list) = address_map.get_mut(&address) {
            if list.len() >= self.max_pending_transactions {
                return Err("Maximum pending transactions reached".to_string());
            }
            list.push(new_transaction);
        } else {
            if address_map.keys().len() >= self.max_addresses_per_user {
                return Err("Maximum address per user reached".to_string());
            }
            let list: Vec<StoredPendingTransaction> = vec![new_transaction];
            address_map.insert(address, list);
        }

        self.pending_transactions_map
            .insert(stored_principal, Candid(address_map));
        Ok(())
    }

    /// Prunes pending transactions for a specific principal.
    /// A pending transaction can be pruned for two reasons:
    /// - Transaction is older than 1 hour and not in a block. Its utxos are freed, so the user can
    ///   send again, with a higher fee if needed, which replaces the transaction still waiting. A
    ///   transaction already in a block is kept while one of its utxos is still in `current_utxos`:
    ///   those are read at the confirmations a send waits for, so they still list a utxo spent in a
    ///   block that is not that deep yet, and a send could pick it again. `tip_utxos` are the
    ///   address's utxos at the chain tip, and a utxo listed in `current_utxos` but missing there
    ///   is spent in such a block. A tip read before the transaction was an hour old cannot tell
    ///   whether it waited the hour, nor can a tip still being read ([`TipUtxos::Reading`]), so the
    ///   transaction stays until a tip read after its hour tells, for at most `TIP_READ_WAIT_NS`
    ///   past its hour. Without a tip ([`TipUtxos::Unread`]), as when its read fails or cannot be
    ///   kept for a later call, nothing counts as spent there and the transaction is freed after
    ///   the hour as before: a tip that cannot be read never keeps a transaction.
    /// - None of the transaction's utxos are present in the current utxos list. We use the pending
    ///   transactions to avoid double spending. Once we know that an utxos is not available, we can
    ///   remove the pending transaction. Normally, all utxos of a pending transaction should be
    ///   present or not. Partial presence could happen if the utxos of a pending transaction were
    ///   not really used in the transaction. We don't remove in partial presence because, in the
    ///   end, the first rule ends it.
    ///
    /// Both rules match utxos by outpoint, as every other reservation check does. A reservation's
    /// value and height are whatever was reserved, and the height changes when a reorg mines the
    /// funding transaction again, so they say nothing about whether the output is spent.
    ///
    /// Both rules apply only to the pending transactions of `utxos_address`, the address
    /// `current_utxos` were fetched for. The principal has one address per network, and the utxos
    /// of one network say nothing about the reservations of another, so those wait for a call on
    /// their own network.
    ///
    /// The second rule also skips pending transactions created at or after `snapshot_started_ns`,
    /// the time the caller started fetching `current_utxos`. Concurrent calls interleave across
    /// that fetch, so an older snapshot can lack a utxo that a newer call has just seen and
    /// reserved. A reservation created before the fetch started was checked against a state no
    /// newer than the snapshot. `>=` keeps a reservation from the same round as the snapshot,
    /// since both share one time.
    ///
    /// An empty `current_utxos` set is treated as "no confirmation information available", not as
    /// "all utxos confirmed". Such transactions are only freed by the 1-hour age rule, so a caller
    /// that fetches utxos for an address with no available utxos cannot wipe its non-expired
    /// pending reservations.
    pub fn prune_pending_transactions(
        &mut self,
        principal: Principal,
        utxos_address: &str,
        current_utxos: &[Utxo],
        tip_utxos: &TipUtxos,
        snapshot_started_ns: u64,
        now_ns: u64,
    ) {
        let stored_principal = StoredPrincipal(principal);
        let Some(mut address_map) = self
            .pending_transactions_map
            .get(&stored_principal)
            .map(|c| c.0)
        else {
            return;
        };

        let current_outpoints = outpoints(current_utxos);

        let mut changed = false;
        let mut addresses_to_remove = Vec::new();
        for (address, transactions) in &mut address_map {
            let is_utxos_address = address == utxos_address;
            let current_utxos_apply = is_utxos_address && !current_utxos.is_empty();

            let initial_len = transactions.len();
            transactions.retain(|pending_transaction| {
                let is_old = is_utxos_address
                    && is_older_than_an_hour(pending_transaction, now_ns)
                    && !stays_for_the_tip(
                        pending_transaction,
                        &current_outpoints,
                        tip_utxos,
                        now_ns,
                    );

                let none_of_tx_utxos_are_still_present = current_utxos_apply
                    && pending_transaction.created_at_timestamp_ns < snapshot_started_ns
                    && pending_transaction
                        .utxos
                        .iter()
                        .all(|u| !current_outpoints.contains(&(u.outpoint.txid, u.outpoint.vout)));

                !is_old && !none_of_tx_utxos_are_still_present
            });

            if transactions.len() != initial_len {
                changed = true;
            }

            if transactions.is_empty() {
                addresses_to_remove.push(address.clone());
            }
        }

        for address in &addresses_to_remove {
            address_map.remove(address.as_str());
            changed = true;
        }

        if changed {
            if address_map.is_empty() {
                self.pending_transactions_map.remove(&stored_principal);
            } else {
                self.pending_transactions_map
                    .insert(stored_principal, Candid(address_map));
            }
        }
    }

    /// Whether pruning `utxos_address` at `now_ns` needs the address's utxos at the chain tip: a
    /// pending transaction there is older than an hour and one of its utxos is still in
    /// `current_utxos`, so only the tip tells whether it is in a block (see
    /// [`Self::prune_pending_transactions`]).
    pub fn needs_tip_utxos(
        &self,
        principal: &Principal,
        utxos_address: &str,
        current_utxos: &[Utxo],
        now_ns: u64,
    ) -> bool {
        let current_outpoints = outpoints(current_utxos);
        self.get_pending_transactions(principal, utxos_address)
            .iter()
            .any(|transaction| {
                is_older_than_an_hour(transaction, now_ns)
                    && spends_listed_utxo(transaction, &current_outpoints)
            })
    }

    /// Checks whether the provided UTXOs intersect with any existing pending
    /// transactions for a specific principal.
    ///
    /// This method is used to prevent double reservation of the same UTXOs.
    /// A conflict occurs if at least one UTXO in `new_utxos` is already present
    /// in the UTXO set of any stored pending transaction for the given principal.
    ///
    /// The check is performed across all addresses associated with the principal.
    /// If the principal has no pending transactions stored, the method returns `false`.
    ///
    /// Returns:
    /// - `true` if there is at least one overlapping UTXO.
    /// - `false` if no overlap is found.
    pub fn has_intersecting_pending_utxos(&self, principal: Principal, new_utxos: &[Utxo]) -> bool {
        let new_keys: HashSet<(Txid, u32)> = new_utxos
            .iter()
            .map(|u| (u.outpoint.txid, u.outpoint.vout))
            .collect();

        let stored_principal = StoredPrincipal(principal);
        let Some(address_map) = self.pending_transactions_map.get(&stored_principal) else {
            return false;
        };

        address_map
            .0
            .values()
            .flat_map(|txs| txs.iter())
            .flat_map(|tx| tx.utxos.iter())
            .any(|u| new_keys.contains(&(u.outpoint.txid, u.outpoint.vout)))
    }

    /// Checks whether a pending transaction of the principal at `address` already reserves exactly
    /// `utxos` under `txid`.
    ///
    /// A retry of a transaction whose outcome was unclear has the same txid over the same UTXOs,
    /// and must not be blocked by its own reservation. Only the address the request is for counts:
    /// a reservation at another network's address does not protect this one.
    pub fn has_same_txid_reservation(
        &self,
        principal: Principal,
        address: &str,
        txid: &[u8],
        utxos: &[Utxo],
    ) -> bool {
        let keys: HashSet<(Txid, u32)> = utxos
            .iter()
            .map(|u| (u.outpoint.txid, u.outpoint.vout))
            .collect();

        self.get_pending_transactions(&principal, address)
            .iter()
            .filter(|tx| tx.txid == txid)
            .any(|tx| {
                let tx_keys: HashSet<(Txid, u32)> = tx
                    .utxos
                    .iter()
                    .map(|u| (u.outpoint.txid, u.outpoint.vout))
                    .collect();
                tx_keys == keys
            })
    }

    /// Removes the pending transaction `txid` of the principal at `address`, if there is one.
    pub fn remove_pending_transaction(&mut self, principal: Principal, address: &str, txid: &[u8]) {
        let stored_principal = StoredPrincipal(principal);
        let Some(mut address_map) = self
            .pending_transactions_map
            .get(&stored_principal)
            .map(|c| c.0)
        else {
            return;
        };
        let Some(transactions) = address_map.get_mut(address) else {
            return;
        };

        let initial_len = transactions.len();
        transactions.retain(|tx| tx.txid != txid);
        if transactions.len() == initial_len {
            return;
        }

        if transactions.is_empty() {
            address_map.remove(address);
        }
        if address_map.is_empty() {
            self.pending_transactions_map.remove(&stored_principal);
        } else {
            self.pending_transactions_map
                .insert(stored_principal, Candid(address_map));
        }
    }

    /// Returns the txids of the principal's pending transactions, on every address.
    pub fn pending_txids(&self, principal: Principal) -> HashSet<Vec<u8>> {
        self.pending_transactions_map
            .get(&StoredPrincipal(principal))
            .map(|address_map| {
                address_map
                    .0
                    .values()
                    .flatten()
                    .map(|tx| tx.txid.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Returns the `max_len` largest of `utxos` by value, largest first, that no pending
    /// transaction of the principal spends.
    ///
    /// Matches by outpoint across all of the principal's addresses, as
    /// [`Self::has_intersecting_pending_utxos`] does, so no UTXO it returns is refused as
    /// already reserved. UTXOs of equal value keep their order.
    pub fn spendable_utxos(
        &self,
        principal: Principal,
        utxos: Vec<Utxo>,
        max_len: usize,
    ) -> Vec<Utxo> {
        let reserved_keys: HashSet<(Txid, u32)> = self
            .pending_transactions_map
            .get(&StoredPrincipal(principal))
            .map(|address_map| {
                address_map
                    .0
                    .values()
                    .flat_map(|txs| txs.iter())
                    .flat_map(|tx| tx.utxos.iter())
                    .map(|u| (u.outpoint.txid, u.outpoint.vout))
                    .collect()
            })
            .unwrap_or_default();

        let mut spendable: Vec<Utxo> = utxos
            .into_iter()
            .filter(|u| !reserved_keys.contains(&(u.outpoint.txid, u.outpoint.vout)))
            .collect();
        spendable.sort_by_key(|u| Reverse(u.value));
        spendable.truncate(max_len);
        spendable
    }
}

fn outpoints(utxos: &[Utxo]) -> HashSet<(Txid, u32)> {
    utxos
        .iter()
        .map(|u| (u.outpoint.txid, u.outpoint.vout))
        .collect()
}

fn is_older_than_an_hour(transaction: &StoredPendingTransaction, now_ns: u64) -> bool {
    transaction.created_at_timestamp_ns + HOUR_IN_NS < now_ns
}

/// Whether `transaction` spends a utxo that `current_outpoints` still list.
fn spends_listed_utxo(
    transaction: &StoredPendingTransaction,
    current_outpoints: &HashSet<(Txid, u32)>,
) -> bool {
    transaction
        .utxos
        .iter()
        .any(|u| current_outpoints.contains(&(u.outpoint.txid, u.outpoint.vout)))
}

/// Whether `transaction` spends a utxo that `current_outpoints` still list but `tip_outpoints`
/// lack, i.e. one spent in a block not yet deep enough to leave `current_outpoints`.
fn spends_listed_utxo_missing_at_tip(
    transaction: &StoredPendingTransaction,
    current_outpoints: &HashSet<(Txid, u32)>,
    tip_outpoints: &HashSet<(Txid, u32)>,
) -> bool {
    transaction.utxos.iter().any(|u| {
        let outpoint = (u.outpoint.txid, u.outpoint.vout);
        current_outpoints.contains(&outpoint) && !tip_outpoints.contains(&outpoint)
    })
}

/// Whether `transaction`, older than an hour at `now_ns`, stays reserved for what `tip_utxos` show
/// (see [`BtcUserPendingTransactionsModel::prune_pending_transactions`]): it is in a block, or the
/// tip cannot tell yet and the transaction has waited less than `TIP_READ_WAIT_NS` past its hour.
fn stays_for_the_tip(
    transaction: &StoredPendingTransaction,
    current_outpoints: &HashSet<(Txid, u32)>,
    tip_utxos: &TipUtxos,
    now_ns: u64,
) -> bool {
    let waits_for_the_tip = || {
        spends_listed_utxo(transaction, current_outpoints)
            && now_ns
                < transaction
                    .created_at_timestamp_ns
                    .saturating_add(HOUR_IN_NS + TIP_READ_WAIT_NS)
    };

    match tip_utxos {
        TipUtxos::Unread => false,
        TipUtxos::Reading => waits_for_the_tip(),
        TipUtxos::Read {
            outpoints,
            read_started_ns,
        } => {
            spends_listed_utxo_missing_at_tip(transaction, current_outpoints, outpoints)
                || (!is_older_than_an_hour(transaction, *read_started_ns) && waits_for_the_tip())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, collections::HashMap, sync::LazyLock};

    use candid::Principal;
    use ic_cdk_bitcoin_canister::{OutPoint, Txid, Utxo};
    use ic_stable_structures::{
        memory_manager::{MemoryId, MemoryManager},
        DefaultMemoryImpl,
    };
    use pretty_assertions::assert_eq;
    use shared::types::bitcoin::StoredPendingTransaction;

    use super::{BtcUserPendingTransactionsModel, TipUtxos, HOUR_IN_NS, TIP_READ_WAIT_NS};
    use crate::types::{BtcUserPendingTransactionsMap, Candid, StoredPrincipal};

    const TXID_A: [u8; 32] = [0xAA; 32];
    const TXID_B: [u8; 32] = [0xBB; 32];
    const TXID_C: [u8; 32] = [0xCC; 32];

    static UTXO_1: LazyLock<Utxo> = LazyLock::new(|| Utxo {
        outpoint: OutPoint {
            txid: Txid::from(TXID_A),
            vout: 0,
        },
        value: 1000,
        height: 100,
    });
    static UTXO_2: LazyLock<Utxo> = LazyLock::new(|| Utxo {
        outpoint: OutPoint {
            txid: Txid::from(TXID_A),
            vout: 1,
        },
        value: 2000,
        height: 120,
    });
    static UTXO_3: LazyLock<Utxo> = LazyLock::new(|| Utxo {
        outpoint: OutPoint {
            txid: Txid::from(TXID_B),
            vout: 2,
        },
        value: 3000,
        height: 150,
    });
    static UTXO_4: LazyLock<Utxo> = LazyLock::new(|| Utxo {
        outpoint: OutPoint {
            txid: Txid::from(TXID_B),
            vout: 2,
        },
        value: 8000,
        height: 160,
    });
    static UTXO_5: LazyLock<Utxo> = LazyLock::new(|| Utxo {
        outpoint: OutPoint {
            txid: Txid::from(TXID_C),
            vout: 9,
        },
        value: 9000,
        height: 200,
    });

    const PRINCIPAL_TEXT_1: &str =
        "7blps-itamd-lzszp-7lbda-4nngn-fev5u-2jvpn-6y3ap-eunp7-kz57e-fqe";
    const PRINCIPAL_TEXT_2: &str =
        "xzg7k-thc6c-idntg-knmtz-2fbhh-utt3e-snqw6-5xph3-54pbp-7axl5-tae";
    const ADDRESS_1: &str = "test-address-1";
    const ADDRESS_2: &str = "test-address-2";
    const ADDRESS_3: &str = "test-address-3";
    const ADDRESS_4: &str = "test-address-4";

    fn setup() -> (
        BtcUserPendingTransactionsMap,
        RefCell<MemoryManager<DefaultMemoryImpl>>,
    ) {
        let memory_manager = RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
        let map =
            BtcUserPendingTransactionsMap::init(memory_manager.borrow().get(MemoryId::new(0)));
        (map, memory_manager)
    }

    #[test]
    fn test_get_pending_transactions_empty() {
        let (mut map, _mm) = setup();
        let model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![]);
    }

    #[test]
    fn test_add_pending_transaction_per_address() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let tx = StoredPendingTransaction {
            txid: vec![],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };

        // Add the pending transaction
        let result = model.add_pending_transaction(principal, ADDRESS_1.to_string(), tx.clone());
        assert!(result.is_ok());

        // Check that the transaction was added
        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 1);
        assert_eq!(pending_txs[0], tx);

        // Check that the transaction was added to the proper address
        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_2);
        assert_eq!(pending_txs, vec![]);
    }

    #[test]
    fn test_add_pending_transaction_does_not_add_other_principal() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal1 = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let principal2 = Principal::from_text(PRINCIPAL_TEXT_2).unwrap();
        let tx = StoredPendingTransaction {
            txid: vec![],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };

        let result = model.add_pending_transaction(principal1, ADDRESS_1.to_string(), tx.clone());
        assert!(result.is_ok());

        let pending_txs = model.get_pending_transactions(&principal2, ADDRESS_1);
        assert_eq!(pending_txs, vec![]);
    }

    // Test for add_pending_transaction when max_pending_transactions is reached
    #[test]
    fn test_add_pending_transaction_max_limit() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, Some(3), None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let tx1 = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };
        let tx2 = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: 2_000_000,
        };
        let tx3 = StoredPendingTransaction {
            txid: vec![7, 8, 9],
            utxos: vec![(*UTXO_3).clone()],
            created_at_timestamp_ns: 3_000_000,
        };
        let tx4 = StoredPendingTransaction {
            txid: vec![10, 11, 12],
            utxos: vec![(*UTXO_4).clone()],
            created_at_timestamp_ns: 4_000_000,
        };

        // Add 3 transactions (max_pending_transactions = 3)
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), tx1)
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), tx2)
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), tx3)
            .unwrap();

        // Try adding a 4th transaction and expect an error
        let result = model.add_pending_transaction(principal, ADDRESS_1.to_string(), tx4);
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), "Maximum pending transactions reached");
    }

    // Test for add_pending_transaction when max_addresses_per_user is reached
    #[test]
    fn test_add_pending_transaction_max_address_limit() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, Some(3));
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let tx1 = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };
        let tx2 = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: 2_000_000,
        };
        let tx3 = StoredPendingTransaction {
            txid: vec![7, 8, 9],
            utxos: vec![(*UTXO_3).clone()],
            created_at_timestamp_ns: 3_000_000,
        };
        let tx4 = StoredPendingTransaction {
            txid: vec![10, 11, 12],
            utxos: vec![(*UTXO_4).clone()],
            created_at_timestamp_ns: 4_000_000,
        };

        // Add 3 transactions (max_addresses_per_user = 3)
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), tx1)
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_2.to_string(), tx2)
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_3.to_string(), tx3)
            .unwrap();

        // Try adding a 4th address and expect an error
        let result = model.add_pending_transaction(principal, ADDRESS_4.to_string(), tx4);
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), "Maximum address per user reached");
    }

    #[test]
    fn test_prune_old_pending_transactions() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let yesterday_ns = 1_000_000;
        let now_ns = yesterday_ns + HOUR_IN_NS;

        let old_transaction = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: yesterday_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), old_transaction.clone())
            .unwrap();

        let valid_transaction = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: now_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), valid_transaction.clone())
            .unwrap();

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 2);

        let all_utxos: &[Utxo] = &[(*UTXO_1).clone(), (*UTXO_2).clone()];

        // Still unspent at the tip: the old transaction is not in a block.
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            all_utxos,
            &TipUtxos::read(all_utxos, now_ns + 1),
            now_ns + 1,
            now_ns + 1,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 1);
        assert_eq!(pending_txs[0], valid_transaction);
    }

    #[test]
    fn test_prune_with_available_utxos() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let now_ns = 1_000_000_000_000;

        let transaction_1 = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: now_ns,
        };
        let transaction_2 = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: now_ns,
        };

        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), transaction_1.clone())
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), transaction_2.clone())
            .unwrap();

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 2);

        let available_utxos = &[(*UTXO_1).clone()];
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            available_utxos,
            &TipUtxos::Unread,
            now_ns + 1,
            now_ns + 1,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 1);
        assert_eq!(pending_txs[0], transaction_1);
    }

    #[test]
    fn test_does_not_prune_with_partial_available_utxos() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let now_ns = 1_000_000_000_000;

        let transaction_1 = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: now_ns,
        };
        let transaction_2 = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone(), (*UTXO_3).clone()],
            created_at_timestamp_ns: now_ns,
        };

        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), transaction_1.clone())
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), transaction_2.clone())
            .unwrap();

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 2);

        let available_utxos = &[(*UTXO_1).clone(), (*UTXO_3).clone()];
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            available_utxos,
            &TipUtxos::Unread,
            now_ns + 1,
            now_ns + 1,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 2);
    }

    // Regression: an empty `current_utxos` means "no confirmation information available", not
    // "all utxos confirmed". A caller fetching utxos for an address with none must not be able
    // to wipe their non-expired pending reservations.
    #[test]
    fn test_empty_current_utxos_retains_non_expired() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let now_ns = 1_000_000_000_000;

        let pending = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone(), (*UTXO_2).clone()],
            created_at_timestamp_ns: now_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), pending.clone())
            .unwrap();

        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[],
            &TipUtxos::Unread,
            now_ns + 1,
            now_ns + 1,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs.len(), 1);
        assert_eq!(pending_txs[0], pending);
    }

    #[test]
    fn test_empty_current_utxos_still_prunes_expired() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let yesterday_ns = 1_000_000;
        let now_ns = yesterday_ns + HOUR_IN_NS + 1;

        let expired = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: yesterday_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), expired)
            .unwrap();

        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[],
            &TipUtxos::Unread,
            now_ns,
            now_ns,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![]);
    }

    // Regression: a principal has one address per network. The utxos fetched for one of them
    // must not prune the non-expired reservations of another.
    #[test]
    fn test_prune_absence_rule_only_applies_to_utxos_address() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let now_ns = 1_000_000_000_000;

        let other_address_tx = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: now_ns,
        };
        let utxos_address_tx = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: now_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), other_address_tx.clone())
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_2.to_string(), utxos_address_tx)
            .unwrap();

        model.prune_pending_transactions(
            principal,
            ADDRESS_2,
            &[(*UTXO_5).clone()],
            &TipUtxos::Unread,
            now_ns + 1,
            now_ns + 1,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![other_address_tx]);

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_2);
        assert_eq!(pending_txs, vec![]);
    }

    // The utxos of one network say nothing about whether a transaction on another is in a block,
    // so an old transaction waits for a call on its own network.
    #[test]
    fn test_prune_other_address_keeps_old_until_its_own_address_is_fetched() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let yesterday_ns = 1_000_000;
        let now_ns = yesterday_ns + HOUR_IN_NS + 1;

        let old = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: yesterday_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), old.clone())
            .unwrap();

        let other_network_utxos: &[Utxo] = &[(*UTXO_5).clone()];
        model.prune_pending_transactions(
            principal,
            ADDRESS_2,
            other_network_utxos,
            &TipUtxos::read(other_network_utxos, now_ns),
            now_ns,
            now_ns,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![old]);

        let own_utxos: &[Utxo] = &[(*UTXO_1).clone()];
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            own_utxos,
            &TipUtxos::read(own_utxos, now_ns),
            now_ns,
            now_ns,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![]);
    }

    // A transaction in a block spends utxos that the confirmed view still lists until the block is
    // deep enough. Freeing them by age alone would let the next send pick an input already spent.
    #[test]
    fn test_prune_keeps_old_transaction_in_a_block_until_its_utxos_leave_the_confirmed_view() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let yesterday_ns = 1_000_000;
        let now_ns = yesterday_ns + HOUR_IN_NS + 1;

        let in_a_block = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: yesterday_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), in_a_block.clone())
            .unwrap();

        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[(*UTXO_1).clone(), (*UTXO_2).clone()],
            &TipUtxos::read(&[(*UTXO_2).clone()], now_ns),
            now_ns,
            now_ns,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![in_a_block]);

        // Deep enough: the confirmed view no longer lists the input.
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[(*UTXO_2).clone()],
            &TipUtxos::read(&[(*UTXO_2).clone()], now_ns),
            now_ns,
            now_ns,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![]);
    }

    /// An old transaction, created at `created_ns`, whose utxo the confirmed view still lists,
    /// pruned at `now_ns` with `tip_utxos`. Returns whether it is still reserved.
    fn old_transaction_stays(created_ns: u64, tip_utxos: &TipUtxos, now_ns: u64) -> bool {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![1, 2, 3],
                    utxos: vec![(*UTXO_1).clone()],
                    created_at_timestamp_ns: created_ns,
                },
            )
            .unwrap();

        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[(*UTXO_1).clone(), (*UTXO_2).clone()],
            tip_utxos,
            now_ns,
            now_ns,
        );

        !model
            .get_pending_transactions(&principal, ADDRESS_1)
            .is_empty()
    }

    // A tip read the page budget stopped goes on in later calls, so an old transaction it would
    // decide waits for it, but no longer than the wait.
    #[test]
    fn test_prune_keeps_old_transaction_while_its_tip_is_still_being_read() {
        let created_ns = 1_000_000;
        let hour_passed_ns = created_ns + HOUR_IN_NS + 1;
        let wait_over_ns = created_ns + HOUR_IN_NS + TIP_READ_WAIT_NS;

        assert!(old_transaction_stays(
            created_ns,
            &TipUtxos::Reading,
            hour_passed_ns
        ));
        assert!(old_transaction_stays(
            created_ns,
            &TipUtxos::Reading,
            wait_over_ns - 1
        ));
        assert!(!old_transaction_stays(
            created_ns,
            &TipUtxos::Reading,
            wait_over_ns
        ));
    }

    // A tip read before the transaction was an hour old cannot show it waited the hour: the
    // transaction may have entered a block since. It waits for a tip read after its hour, but no
    // longer than the wait, while a tip read after its hour that lists its utxo frees it.
    #[test]
    fn test_prune_frees_old_transaction_only_on_a_tip_read_after_its_hour() {
        let created_ns = 1_000_000;
        let hour_passed_ns = created_ns + HOUR_IN_NS + 1;
        let wait_over_ns = created_ns + HOUR_IN_NS + TIP_READ_WAIT_NS;
        let unspent_at_tip = |read_started_ns| {
            TipUtxos::read(&[(*UTXO_1).clone(), (*UTXO_2).clone()], read_started_ns)
        };

        let read_before_its_hour = unspent_at_tip(created_ns + HOUR_IN_NS);
        assert!(old_transaction_stays(
            created_ns,
            &read_before_its_hour,
            hour_passed_ns
        ));
        assert!(!old_transaction_stays(
            created_ns,
            &read_before_its_hour,
            wait_over_ns
        ));

        assert!(!old_transaction_stays(
            created_ns,
            &unspent_at_tip(hour_passed_ns),
            hour_passed_ns
        ));

        // Spent at the tip, it is in a block, whenever the tip was read.
        assert!(old_transaction_stays(
            created_ns,
            &TipUtxos::read(&[(*UTXO_2).clone()], created_ns + HOUR_IN_NS),
            wait_over_ns
        ));
    }

    // A tip that cannot be read, as when its read fails or cannot be kept for a later call, keeps
    // nothing: an old transaction is freed after the hour as before, so such a tip never locks its
    // utxos.
    #[test]
    fn test_prune_releases_old_transaction_with_a_listed_utxo_when_the_tip_is_unknown() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let yesterday_ns = 1_000_000;
        let now_ns = yesterday_ns + HOUR_IN_NS + 1;

        let old = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: yesterday_ns,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), old)
            .unwrap();

        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[(*UTXO_1).clone()],
            &TipUtxos::Unread,
            now_ns,
            now_ns,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![]);
    }

    #[test]
    fn test_needs_tip_utxos_only_for_an_old_transaction_with_a_listed_utxo() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let yesterday_ns = 1_000_000;
        let now_ns = yesterday_ns + HOUR_IN_NS + 1;

        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![1, 2, 3],
                    utxos: vec![(*UTXO_1).clone()],
                    created_at_timestamp_ns: yesterday_ns,
                },
            )
            .unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![4, 5, 6],
                    utxos: vec![(*UTXO_2).clone()],
                    created_at_timestamp_ns: now_ns,
                },
            )
            .unwrap();

        // Old, and its utxo is listed.
        assert!(model.needs_tip_utxos(&principal, ADDRESS_1, &[(*UTXO_1).clone()], now_ns));
        // Only the young transaction's utxo is listed.
        assert!(!model.needs_tip_utxos(&principal, ADDRESS_1, &[(*UTXO_2).clone()], now_ns));
        // Nothing listed.
        assert!(!model.needs_tip_utxos(&principal, ADDRESS_1, &[], now_ns));
        // Not old yet.
        assert!(!model.needs_tip_utxos(
            &principal,
            ADDRESS_1,
            &[(*UTXO_1).clone()],
            yesterday_ns + HOUR_IN_NS
        ));
        // Another address.
        assert!(!model.needs_tip_utxos(&principal, ADDRESS_2, &[(*UTXO_1).clone()], now_ns));
    }

    // Regression: concurrent calls interleave across the utxo fetch. A snapshot that started
    // before a reservation was created can lack that reservation's utxos without them being
    // spent, so it must not prune it.
    #[test]
    fn test_prune_absence_rule_skips_reservations_not_older_than_snapshot() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let snapshot_started_ns = 1_000_000_000_000;

        let before_snapshot = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: snapshot_started_ns - 1,
        };
        let same_round_as_snapshot = StoredPendingTransaction {
            txid: vec![4, 5, 6],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: snapshot_started_ns,
        };
        let after_snapshot = StoredPendingTransaction {
            txid: vec![7, 8, 9],
            utxos: vec![(*UTXO_3).clone()],
            created_at_timestamp_ns: snapshot_started_ns + 1,
        };
        for tx in [&before_snapshot, &same_round_as_snapshot, &after_snapshot] {
            model
                .add_pending_transaction(principal, ADDRESS_1.to_string(), tx.clone())
                .unwrap();
        }

        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[(*UTXO_5).clone()],
            &TipUtxos::Unread,
            snapshot_started_ns,
            snapshot_started_ns + 2,
        );

        let pending_txs = model.get_pending_transactions(&principal, ADDRESS_1);
        assert_eq!(pending_txs, vec![same_round_as_snapshot, after_snapshot]);
    }

    #[test]
    fn test_has_intersecting_pending_utxos_true_across_addresses() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let existing_1 = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };
        let existing_2 = StoredPendingTransaction {
            txid: vec![2],
            utxos: vec![(*UTXO_2).clone()],
            created_at_timestamp_ns: 1_000_000,
        };

        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), existing_1)
            .unwrap();
        model
            .add_pending_transaction(principal, ADDRESS_2.to_string(), existing_2)
            .unwrap();

        assert!(model.has_intersecting_pending_utxos(principal, &[(*UTXO_2).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_false_when_disjoint() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let existing = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };

        map.insert(
            StoredPrincipal(principal),
            Candid(HashMap::from([(ADDRESS_1.to_string(), vec![existing])])),
        );

        let model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        assert!(!model.has_intersecting_pending_utxos(principal, &[(*UTXO_5).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_false_other_principal() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal_1 = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let principal_2 = Principal::from_text(PRINCIPAL_TEXT_2).unwrap();

        let existing = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000_000,
        };

        model
            .add_pending_transaction(principal_1, ADDRESS_1.to_string(), existing)
            .unwrap();

        assert!(!model.has_intersecting_pending_utxos(principal_2, &[(*UTXO_1).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_false_for_self_duplicates_when_no_pending_exists() {
        let (mut map, _mm) = setup();
        let model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        assert!(!model
            .has_intersecting_pending_utxos(principal, &[(*UTXO_1).clone(), (*UTXO_1).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_true_when_second_call_reuses_same_utxos() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        // First call reserves UTXO_1 and UTXO_2
        let first = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_1).clone(), (*UTXO_2).clone()],
            created_at_timestamp_ns: 1_000_000,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), first)
            .unwrap();

        // Second call attempts to reuse the exact same set => must intersect
        assert!(model
            .has_intersecting_pending_utxos(principal, &[(*UTXO_1).clone(), (*UTXO_2).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_true_when_second_call_partially_overlaps() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        // First call reserves UTXO_1 and UTXO_2
        let first = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_1).clone(), (*UTXO_2).clone()],
            created_at_timestamp_ns: 1_000_000,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), first)
            .unwrap();

        // Second call overlaps on UTXO_2 only => still must intersect
        assert!(model
            .has_intersecting_pending_utxos(principal, &[(*UTXO_2).clone(), (*UTXO_5).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_true_when_overlap_is_same_outpoint_even_if_fields_differ(
    ) {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        // UTXO_3 and UTXO_4 share the same outpoint (txid=[], vout=2) but differ in value/height.
        // If your overlap logic is correct (outpoint-based), this should count as intersection.
        let first = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_3).clone()],
            created_at_timestamp_ns: 1_000_000,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), first)
            .unwrap();

        assert!(model.has_intersecting_pending_utxos(principal, &[(*UTXO_4).clone()]));
    }

    #[test]
    fn test_has_intersecting_pending_utxos_false_when_vout_matches_but_txid_differs() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        // Existing pending uses TXID_A, vout=7
        let pending = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![Utxo {
                outpoint: OutPoint {
                    txid: Txid::from(TXID_A),
                    vout: 7,
                },
                value: 1111,
                height: 1,
            }],
            created_at_timestamp_ns: 1_000_000,
        };

        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), pending)
            .unwrap();

        // New utxo has same vout=7 but different txid => must NOT intersect
        let candidate = Utxo {
            outpoint: OutPoint {
                txid: Txid::from(TXID_B),
                vout: 7,
            },
            value: 2222,
            height: 2,
        };

        assert!(!model.has_intersecting_pending_utxos(principal, &[candidate]));
    }

    #[test]
    fn test_persistence_across_reinit() {
        let (memory_manager, _map) = {
            let memory_manager = RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
            let map =
                BtcUserPendingTransactionsMap::init(memory_manager.borrow().get(MemoryId::new(0)));
            (memory_manager, map)
        };
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let address = ADDRESS_1.to_string();
        let tx = StoredPendingTransaction {
            txid: vec![1, 2, 3],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_234_567,
        };

        {
            let memory = memory_manager.borrow().get(MemoryId::new(0));
            let mut map = BtcUserPendingTransactionsMap::init(memory);
            let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
            model
                .add_pending_transaction(principal, address.clone(), tx.clone())
                .unwrap();
        }

        // Re-init with same memory
        {
            let memory = memory_manager.borrow().get(MemoryId::new(0));
            let mut map = BtcUserPendingTransactionsMap::init(memory);
            let model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
            let pending_txs = model.get_pending_transactions(&principal, &address);
            assert_eq!(pending_txs.len(), 1);
            assert_eq!(pending_txs[0], tx);
        }
    }

    fn pending(txid: &[u8], utxos: &[&Utxo]) -> StoredPendingTransaction {
        StoredPendingTransaction {
            txid: txid.to_vec(),
            utxos: utxos.iter().map(|u| (*u).clone()).collect(),
            created_at_timestamp_ns: 1_000_000,
        }
    }

    #[test]
    fn test_has_same_txid_reservation_needs_the_same_txid_and_utxo_set() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let other = Principal::from_text(PRINCIPAL_TEXT_2).unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                pending(&TXID_C, &[&UTXO_1, &UTXO_2]),
            )
            .unwrap();

        let reversed = [(*UTXO_2).clone(), (*UTXO_1).clone()];
        assert!(model.has_same_txid_reservation(principal, ADDRESS_1, &TXID_C, &reversed));
        assert!(!model.has_same_txid_reservation(principal, ADDRESS_1, &TXID_B, &reversed));
        assert!(!model.has_same_txid_reservation(
            principal,
            ADDRESS_1,
            &TXID_C,
            &[(*UTXO_1).clone()]
        ));
        assert!(!model.has_same_txid_reservation(
            principal,
            ADDRESS_1,
            &TXID_C,
            &[(*UTXO_1).clone(), (*UTXO_2).clone(), (*UTXO_3).clone()]
        ));
        assert!(!model.has_same_txid_reservation(other, ADDRESS_1, &TXID_C, &reversed));
        assert!(
            !model.has_same_txid_reservation(principal, ADDRESS_2, &TXID_C, &reversed),
            "another address, as another network's, does not count"
        );
    }

    #[test]
    fn test_remove_pending_transaction_removes_only_that_txid_at_that_address() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                pending(&TXID_A, &[&UTXO_1]),
            )
            .unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                pending(&TXID_B, &[&UTXO_3]),
            )
            .unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_2.to_string(),
                pending(&TXID_C, &[&UTXO_5]),
            )
            .unwrap();

        model.remove_pending_transaction(principal, ADDRESS_2, &TXID_A);
        model.remove_pending_transaction(principal, ADDRESS_1, &TXID_A);

        assert_eq!(
            model.get_pending_transactions(&principal, ADDRESS_1),
            vec![pending(&TXID_B, &[&UTXO_3])]
        );
        assert_eq!(
            model.get_pending_transactions(&principal, ADDRESS_2),
            vec![pending(&TXID_C, &[&UTXO_5])]
        );
    }

    #[test]
    fn test_remove_pending_transaction_drops_emptied_address_and_principal() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                pending(&TXID_A, &[&UTXO_1]),
            )
            .unwrap();

        model.remove_pending_transaction(principal, ADDRESS_1, &TXID_A);

        assert!(model.pending_txids(principal).is_empty());
        assert!(map.get(&StoredPrincipal(principal)).is_none());
    }

    #[test]
    fn test_pending_txids_lists_every_address_of_the_principal_only() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let other = Principal::from_text(PRINCIPAL_TEXT_2).unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                pending(&TXID_A, &[&UTXO_1]),
            )
            .unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_2.to_string(),
                pending(&TXID_B, &[&UTXO_3]),
            )
            .unwrap();
        model
            .add_pending_transaction(other, ADDRESS_1.to_string(), pending(&TXID_C, &[&UTXO_5]))
            .unwrap();

        assert_eq!(
            model.pending_txids(principal),
            [TXID_A.to_vec(), TXID_B.to_vec()].into_iter().collect()
        );
    }

    #[test]
    fn test_prune_matches_utxos_by_outpoint() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let reserved = StoredPendingTransaction {
            txid: vec![1],
            utxos: vec![(*UTXO_1).clone()],
            created_at_timestamp_ns: 1_000,
        };
        model
            .add_pending_transaction(principal, ADDRESS_1.to_string(), reserved.clone())
            .unwrap();

        // The same unspent outpoint, mined again at another height after a reorg, or reserved
        // with other metadata than the Bitcoin canister reports.
        let reported = Utxo {
            height: UTXO_1.height + 1,
            ..(*UTXO_1).clone()
        };
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            std::slice::from_ref(&reported),
            &TipUtxos::Unread,
            2_000,
            3_000,
        );

        assert_eq!(
            model.get_pending_transactions(&principal, ADDRESS_1),
            vec![reserved]
        );
        assert_eq!(model.spendable_utxos(principal, vec![reported], 10), vec![]);

        // Once the outpoint is gone, the reservation goes too.
        model.prune_pending_transactions(
            principal,
            ADDRESS_1,
            &[(*UTXO_2).clone()],
            &TipUtxos::Unread,
            2_000,
            3_000,
        );
        assert_eq!(
            model.get_pending_transactions(&principal, ADDRESS_1),
            vec![]
        );
    }

    #[test]
    fn test_spendable_utxos_returns_all_largest_first_without_pending_transactions() {
        let (mut map, _mm) = setup();
        let model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let utxos = vec![(*UTXO_1).clone(), (*UTXO_3).clone(), (*UTXO_2).clone()];
        assert_eq!(
            model.spendable_utxos(principal, utxos, 10),
            vec![(*UTXO_3).clone(), (*UTXO_2).clone(), (*UTXO_1).clone()]
        );
    }

    #[test]
    fn test_spendable_utxos_drops_reserved_on_any_address() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![1],
                    utxos: vec![(*UTXO_2).clone()],
                    created_at_timestamp_ns: 1_000_000,
                },
            )
            .unwrap();
        model
            .add_pending_transaction(
                principal,
                ADDRESS_2.to_string(),
                StoredPendingTransaction {
                    txid: vec![2],
                    utxos: vec![(*UTXO_5).clone()],
                    created_at_timestamp_ns: 1_000_000,
                },
            )
            .unwrap();

        let utxos = vec![
            (*UTXO_5).clone(),
            (*UTXO_1).clone(),
            (*UTXO_2).clone(),
            (*UTXO_3).clone(),
        ];
        assert_eq!(
            model.spendable_utxos(principal, utxos, 10),
            vec![(*UTXO_3).clone(), (*UTXO_1).clone()]
        );
    }

    #[test]
    fn test_spendable_utxos_matches_by_outpoint_even_if_fields_differ() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        // UTXO_3 and UTXO_4 share an outpoint but differ in value and height.
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![1],
                    utxos: vec![(*UTXO_3).clone()],
                    created_at_timestamp_ns: 1_000_000,
                },
            )
            .unwrap();

        assert_eq!(
            model.spendable_utxos(principal, vec![(*UTXO_4).clone(), (*UTXO_1).clone()], 10),
            vec![(*UTXO_1).clone()]
        );
    }

    #[test]
    fn test_spendable_utxos_ignores_other_principals_reservations() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal_1 = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();
        let principal_2 = Principal::from_text(PRINCIPAL_TEXT_2).unwrap();

        model
            .add_pending_transaction(
                principal_2,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![1],
                    utxos: vec![(*UTXO_1).clone()],
                    created_at_timestamp_ns: 1_000_000,
                },
            )
            .unwrap();

        let utxos = vec![(*UTXO_1).clone(), (*UTXO_2).clone()];
        assert_eq!(
            model.spendable_utxos(principal_1, utxos, 10),
            vec![(*UTXO_2).clone(), (*UTXO_1).clone()]
        );
    }

    #[test]
    fn test_spendable_utxos_keeps_the_largest_unreserved_up_to_max_len() {
        let (mut map, _mm) = setup();
        let mut model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let utxos = vec![
            (*UTXO_1).clone(),
            (*UTXO_5).clone(),
            (*UTXO_3).clone(),
            (*UTXO_2).clone(),
        ];
        assert_eq!(
            model.spendable_utxos(principal, utxos.clone(), 2),
            vec![(*UTXO_5).clone(), (*UTXO_3).clone()]
        );

        // The cap applies to what is left once the reserved UTXOs are gone.
        model
            .add_pending_transaction(
                principal,
                ADDRESS_1.to_string(),
                StoredPendingTransaction {
                    txid: vec![1],
                    utxos: vec![(*UTXO_5).clone()],
                    created_at_timestamp_ns: 1_000_000,
                },
            )
            .unwrap();
        assert_eq!(
            model.spendable_utxos(principal, utxos, 2),
            vec![(*UTXO_3).clone(), (*UTXO_2).clone()]
        );
    }

    #[test]
    fn test_spendable_utxos_keeps_the_order_of_equal_values() {
        let (mut map, _mm) = setup();
        let model = BtcUserPendingTransactionsModel::new(&mut map, None, None);
        let principal = Principal::from_text(PRINCIPAL_TEXT_1).unwrap();

        let same_value_as_utxo_1 = Utxo {
            outpoint: OutPoint {
                txid: Txid::from(TXID_C),
                vout: 0,
            },
            ..(*UTXO_1).clone()
        };

        for utxos in [
            vec![(*UTXO_1).clone(), same_value_as_utxo_1.clone()],
            vec![same_value_as_utxo_1.clone(), (*UTXO_1).clone()],
        ] {
            assert_eq!(model.spendable_utxos(principal, utxos.clone(), 10), utxos);
        }
    }
}
