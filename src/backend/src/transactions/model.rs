use std::{collections::BTreeMap, ops::Range};

use candid::Principal;
use shared::types::{
    token_id::TokenId,
    user_transaction::{
        EvmTransactionData, GetUserTransactionsResponse, NetworkTransactionData, UserTransaction,
        UserTransactionError, MAX_GET_USER_TRANSACTIONS_RESULTS, MAX_SAVE_USER_TRANSACTIONS_BATCH,
        MAX_STORED_USER_TRANSACTION_DATA_LEN, MAX_USER_TRANSACTIONS_PER_TOKEN,
        MAX_USER_TRANSACTION_TOKENS_PER_USER,
    },
};

use crate::types::{
    Candid, StoredPrincipal, StoredTokenId, UserTransactionHistoriesMap, UserTransactionHistory,
    UserTransactionKey, UserTransactionRowKey, UserTransactionRowsMap, UserTransactionSaveKey,
    UserTransactionSavesMap, UserTransactionTotalCell, VMem,
};

/// The saved transaction histories: one row per transaction, what is kept about each history, the
/// histories by last save, and the number of rows over all of them. Only this module writes
/// them, so that the four always agree.
pub struct UserTransactionStore {
    rows: UserTransactionRowsMap,
    histories: UserTransactionHistoriesMap,
    saves: UserTransactionSavesMap,
    total: UserTransactionTotalCell,
}

impl UserTransactionStore {
    /// Opens the store on its four memories, as they were left.
    pub fn init(rows: VMem, histories: VMem, saves: VMem, total: VMem) -> Self {
        Self {
            rows: UserTransactionRowsMap::init(rows),
            histories: UserTransactionHistoriesMap::init(histories),
            saves: UserTransactionSavesMap::init(saves),
            total: UserTransactionTotalCell::init(total, 0),
        }
    }

    /// The number of (user, token) histories stored.
    pub fn history_count(&self) -> u64 {
        self.histories.len()
    }

    /// Empties every history at once, so that the four still agree.
    pub fn clear(&mut self) {
        self.rows.clear_new();
        self.histories.clear_new();
        self.saves.clear_new();
        self.total.set(0);
    }
}

/// Read one page of a user's saved history for a token, newest first, without mutating state.
///
/// The cursor is a position in the history, counted from the oldest transaction, making
/// pagination correct even when multiple transactions share the same `block_index`. A page decodes
/// only its own rows, but reaches them by walking past the keys of the newer ones: the stable map
/// cannot seek to a position, so the deepest page of a full history walks past 9,900 keys.
pub fn get_transactions(
    store: &UserTransactionStore,
    principal: Principal,
    token_id: &TokenId,
    start: Option<u64>,
    max_results: u64,
) -> GetUserTransactionsResponse {
    let rows = &store.rows;
    let history = history_key(principal, token_id);
    let total_stored = store
        .histories
        .get(&history)
        .map_or(0, |stored| stored.rows);

    let end = start.map_or(total_stored, |cursor| cursor.min(total_stored));
    let start = end.saturating_sub(max_results.min(MAX_GET_USER_TRANSACTIONS_RESULTS));

    // The page is `start..end` counted from the oldest row, listed newest first: past the
    // `total_stored - end` newest rows, the next `end - start`.
    let transactions: Vec<UserTransaction> = rows
        .range(history_rows(&history))
        .rev()
        .skip(usize::try_from(total_stored - end).unwrap_or(usize::MAX))
        .take(usize::try_from(end - start).unwrap_or(0))
        .map(|row| row.value().0)
        .collect();

    let oldest_block_index = rows
        .keys_range(history_rows(&history))
        .next()
        .map(|key| key.block_index);
    let newest_block_index = rows
        .keys_range(history_rows(&history))
        .next_back()
        .map(|key| key.block_index);

    let next_start = (start > 0 && !transactions.is_empty()).then_some(start);

    GetUserTransactionsResponse {
        transactions,
        newest_block_index,
        oldest_block_index,
        total_stored,
        next_start,
    }
}

/// Save finalized transactions for a user and token, each under its own key.
///
/// Transactions are deduplicated by block and hash, and a history is kept in block order. A save
/// reads and writes only the transactions it adds and, once the history is full, the oldest ones
/// it drops, never the rest of the history.
///
/// Only what the wallet shows is kept: EVM input data is cut to
/// `MAX_STORED_USER_TRANSACTION_DATA_LEN`. A token the user has no history for yet counts against
/// `MAX_USER_TRANSACTION_TOKENS_PER_USER`. A save that adds rows makes `now_ns` the history's last
/// save, which keeps it from eviction longest.
pub fn save_transactions(
    store: &mut UserTransactionStore,
    principal: Principal,
    token_id: &TokenId,
    transactions: &[UserTransaction],
    now_ns: u64,
) -> Result<(), UserTransactionError> {
    if transactions.len() > MAX_SAVE_USER_TRANSACTIONS_BATCH {
        return Err(UserTransactionError::TooManyTransactions);
    }

    let history = history_key(principal, token_id);

    let mut new_rows = BTreeMap::new();
    for tx in transactions {
        let key = row_key(&history, tx);
        if !store.rows.contains_key(&key) {
            new_rows.entry(key).or_insert(tx);
        }
    }

    // Nothing new: the stored history stays as it is, and a token without one gets no count.
    if new_rows.is_empty() {
        return Ok(());
    }

    let stored = store.histories.get(&history);
    if stored.is_none()
        && count_tokens(&store.histories, principal) >= MAX_USER_TRANSACTION_TOKENS_PER_USER
    {
        return Err(UserTransactionError::TooManyTokens);
    }

    let stored_rows = stored.map_or(0, |stored| stored.rows);
    let mut count = stored_rows;
    for (key, tx) in new_rows {
        let mut tx = tx.clone();
        cut_stored_data(&mut tx);
        store.rows.insert(key, Candid(tx));
        count += 1;
    }

    let max_count = u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap_or(u64::MAX);
    if count > max_count {
        count -= drop_oldest(&mut store.rows, &history, count - max_count);
    }

    if let Some(stored) = stored {
        store.saves.remove(&UserTransactionSaveKey {
            saved_at_ns: stored.saved_at_ns,
            history: history.clone(),
        });
    }
    store.saves.insert(
        UserTransactionSaveKey {
            saved_at_ns: now_ns,
            history: history.clone(),
        },
        (),
    );
    store.histories.insert(
        history,
        UserTransactionHistory {
            rows: count,
            saved_at_ns: now_ns,
        },
    );
    let total = store
        .total
        .get()
        .saturating_sub(stored_rows)
        .saturating_add(count);
    store.total.set(total);

    Ok(())
}

/// Drops whole histories, least recently saved first, while the store holds more than
/// `max_rows` transactions, for as long as `within_budget` holds and always at least one, so that
/// every batch makes progress. A history goes with all its rows, so none is ever left in part.
///
/// Returns whether the store still holds more than `max_rows`, together with the number of
/// histories dropped. Intended for periodic housekeeping, in batches.
pub fn evict_least_recently_saved(
    store: &mut UserTransactionStore,
    max_rows: u64,
    mut within_budget: impl FnMut() -> bool,
) -> (bool, u64) {
    let mut evicted = 0;

    while *store.total.get() > max_rows {
        let Some(oldest) = store.saves.keys().next() else {
            return (false, evicted);
        };

        let dropped = drop_history(&mut store.rows, &oldest.history);
        store.histories.remove(&oldest.history);
        store.saves.remove(&oldest);
        let total = store.total.get().saturating_sub(dropped);
        store.total.set(total);
        evicted += 1;

        if !within_budget() {
            break;
        }
    }

    (*store.total.get() > max_rows, evicted)
}

/// Removes every row of `history`. Returns how many there were.
fn drop_history(rows: &mut UserTransactionRowsMap, history: &UserTransactionKey) -> u64 {
    let keys: Vec<UserTransactionRowKey> = rows.keys_range(history_rows(history)).collect();
    for key in &keys {
        rows.remove(key);
    }
    u64::try_from(keys.len()).unwrap_or(u64::MAX)
}

/// Drops the `excess` oldest rows of `history`, together with the rest of the block the last of
/// them sits in, so that the oldest block kept is complete. If that block is all the history
/// would have left, it stays in part instead.
///
/// Returns how many rows it dropped.
fn drop_oldest(
    rows: &mut UserTransactionRowsMap,
    history: &UserTransactionKey,
    excess: u64,
) -> u64 {
    let dropped = {
        let mut oldest = rows.keys_range(history_rows(history)).peekable();
        let mut dropped: Vec<UserTransactionRowKey> = oldest
            .by_ref()
            .take(usize::try_from(excess).unwrap_or(usize::MAX))
            .collect();

        if let Some(block_index) = dropped.last().map(|key| key.block_index) {
            // The newest row tells whether a later block follows, so a block that is all the
            // history has left is kept without reading the rest of it. Only a block that goes on
            // past the dropped rows needs that look.
            let block_goes_on = oldest
                .peek()
                .is_some_and(|key| key.block_index == block_index);
            let has_later_block = block_goes_on
                && rows
                    .keys_range(history_rows(history))
                    .next_back()
                    .is_some_and(|key| key.block_index > block_index);
            if has_later_block {
                while let Some(key) = oldest.next_if(|key| key.block_index == block_index) {
                    dropped.push(key);
                }
            }
        }

        dropped
    };

    for key in &dropped {
        rows.remove(key);
    }

    u64::try_from(dropped.len()).unwrap_or(u64::MAX)
}

/// Cut the EVM input data to what the wallet reads from it.
fn cut_stored_data(tx: &mut UserTransaction) {
    if let NetworkTransactionData::Evm(EvmTransactionData {
        data: Some(data), ..
    }) = &mut tx.network_data
    {
        data.truncate(data.floor_char_boundary(MAX_STORED_USER_TRANSACTION_DATA_LEN));
    }
}

/// The number of tokens the user stores transactions for. It walks the histories only, so it reads
/// none of the stored transactions.
fn count_tokens(histories: &UserTransactionHistoriesMap, principal: Principal) -> usize {
    // `EvmNative(0)` is the smallest token id, so the range starts at the user's first history.
    histories
        .keys_range(history_key(principal, &TokenId::EvmNative(0))..)
        .take_while(|key| key.0 .0 == principal)
        .count()
}

fn history_key(principal: Principal, token_id: &TokenId) -> UserTransactionKey {
    UserTransactionKey(StoredPrincipal(principal), StoredTokenId(token_id.clone()))
}

fn row_key(history: &UserTransactionKey, tx: &UserTransaction) -> UserTransactionRowKey {
    UserTransactionRowKey {
        history: history.clone(),
        block_index: tx.block_index,
        id: tx.id.clone(),
    }
}

/// The keys of every row of `history`, oldest first. No row sits at block `u64::MAX` (a save
/// request carrying one is refused while it is decoded), so the range ends right after the
/// history's last row, before the next history's first.
fn history_rows(history: &UserTransactionKey) -> Range<UserTransactionRowKey> {
    let at_block = |block_index| UserTransactionRowKey {
        history: history.clone(),
        block_index,
        id: String::new(),
    };
    at_block(0)..at_block(u64::MAX)
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, collections::BTreeMap};

    use candid::{Nat, Principal};
    use ic_stable_structures::{
        memory_manager::{MemoryId, MemoryManager},
        DefaultMemoryImpl,
    };
    use pretty_assertions::assert_eq;
    use shared::types::{
        custom_token::ErcTokenId,
        token_id::TokenId,
        user_transaction::{
            EvmTransactionData, GetUserTransactionsResponse, NetworkTransactionData,
            UserTransaction, UserTransactionError, MAX_GET_USER_TRANSACTIONS_RESULTS,
            MAX_SAVE_USER_TRANSACTIONS_BATCH, MAX_STORED_USER_TRANSACTION_DATA_LEN,
            MAX_USER_TRANSACTIONS_PER_TOKEN, MAX_USER_TRANSACTION_DATA_LEN,
            MAX_USER_TRANSACTION_TOKENS_PER_USER,
        },
    };

    use super::{count_tokens, evict_least_recently_saved, history_key, UserTransactionStore};
    use crate::types::{UserTransactionHistory, UserTransactionKey};

    const PRINCIPAL_TEXT: &str = "7blps-itamd-lzszp-7lbda-4nngn-fev5u-2jvpn-6y3ap-eunp7-kz57e-fqe";

    type Store = UserTransactionStore;

    /// The store on the first four memories of `memory_manager`, as they were left.
    fn open(memory_manager: &RefCell<MemoryManager<DefaultMemoryImpl>>) -> Store {
        let memory = |id| memory_manager.borrow().get(MemoryId::new(id));
        Store::init(memory(0), memory(1), memory(2), memory(3))
    }

    fn setup() -> (Store, RefCell<MemoryManager<DefaultMemoryImpl>>) {
        let memory_manager = RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
        let store = open(&memory_manager);
        (store, memory_manager)
    }

    /// [`super::save_transactions`] at time 0.
    fn save_transactions(
        store: &mut Store,
        principal: Principal,
        token_id: &TokenId,
        transactions: &[UserTransaction],
    ) -> Result<(), UserTransactionError> {
        super::save_transactions(store, principal, token_id, transactions, 0)
    }

    /// [`super::save_transactions`] at `now_ns`, which must succeed.
    fn save_at(
        store: &mut Store,
        principal: Principal,
        token_id: &TokenId,
        transactions: &[UserTransaction],
        now_ns: u64,
    ) {
        super::save_transactions(store, principal, token_id, transactions, now_ns)
            .expect("save should succeed");
    }

    fn get_transactions(
        store: &Store,
        principal: Principal,
        token_id: &TokenId,
        start: Option<u64>,
        max_results: u64,
    ) -> GetUserTransactionsResponse {
        super::get_transactions(store, principal, token_id, start, max_results)
    }

    /// The ids of the newest page of a history, newest first.
    fn newest_ids(store: &Store, principal: Principal, token_id: &TokenId) -> Vec<String> {
        get_transactions(
            store,
            principal,
            token_id,
            None,
            MAX_GET_USER_TRANSACTIONS_RESULTS,
        )
        .transactions
        .into_iter()
        .map(|tx| tx.id)
        .collect()
    }

    /// Checks that the four parts of `store` agree: the total counts every row, each history
    /// counts its own rows, and the index holds each history once, at its last save.
    fn assert_consistent(store: &Store) {
        assert_eq!(
            *store.total.get(),
            store.rows.len(),
            "the total counts every row"
        );

        let mut rows_by_history: BTreeMap<UserTransactionKey, u64> = BTreeMap::new();
        for key in store.rows.keys() {
            *rows_by_history.entry(key.history).or_default() += 1;
        }
        let histories: BTreeMap<UserTransactionKey, UserTransactionHistory> = store
            .histories
            .iter()
            .map(|entry| (entry.key().clone(), entry.value()))
            .collect();
        let counted: BTreeMap<UserTransactionKey, u64> = histories
            .iter()
            .map(|(history, stored)| (history.clone(), stored.rows))
            .collect();
        assert_eq!(counted, rows_by_history, "each history counts its own rows");

        let mut last_saves: Vec<(u64, UserTransactionKey)> = histories
            .into_iter()
            .map(|(history, stored)| (stored.saved_at_ns, history))
            .collect();
        last_saves.sort();
        let indexed: Vec<(u64, UserTransactionKey)> = store
            .saves
            .keys()
            .map(|key| (key.saved_at_ns, key.history))
            .collect();
        assert_eq!(
            indexed, last_saves,
            "the index holds each history at its last save"
        );
    }

    fn make_tx(id: &str, block_index: u64, timestamp: u64) -> UserTransaction {
        UserTransaction {
            id: id.to_string(),
            block_index,
            timestamp,
            from: "0xabc".to_string(),
            to: Some("0xdef".to_string()),
            value: Nat::from(1000u64),
            network_data: NetworkTransactionData::Evm(EvmTransactionData {
                gas_price: Some(Nat::from(20_000_000_000u64)),
                gas_used: Some(Nat::from(21000u64)),
                data: None,
                nft_token_id: None,
            }),
        }
    }

    fn eth_native_token() -> TokenId {
        TokenId::EvmNative(1)
    }

    fn insert_transactions(store: &mut Store, txs: &[UserTransaction]) {
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();
        for batch in txs.chunks(MAX_SAVE_USER_TRANSACTIONS_BATCH) {
            save_transactions(store, principal, &eth_native_token(), batch).unwrap();
        }
    }

    #[test]
    fn test_get_transactions_empty() {
        let (map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions, vec![]);
        assert!(result.newest_block_index.is_none());
        assert!(result.oldest_block_index.is_none());
        assert_eq!(result.total_stored, 0);
        assert!(result.next_start.is_none());
    }

    #[test]
    fn test_clear_empties_every_history_and_keeps_the_store_usable() {
        let (mut store, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        save_at(
            &mut store,
            principal,
            &eth_native_token(),
            &[make_tx("0xa", 1, 1_000)],
            0,
        );

        store.clear();

        assert_eq!(store.history_count(), 0);
        assert_eq!(
            newest_ids(&store, principal, &eth_native_token()),
            Vec::<String>::new()
        );
        assert_consistent(&store);

        save_at(
            &mut store,
            principal,
            &eth_native_token(),
            &[make_tx("0xb", 2, 2_000)],
            1,
        );

        assert_eq!(
            newest_ids(&store, principal, &eth_native_token()),
            vec!["0xb".to_string()]
        );
        assert_consistent(&store);
    }

    #[test]
    fn test_newest_first_ordering() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (10..15)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        let block_indices: Vec<u64> = result.transactions.iter().map(|t| t.block_index).collect();
        assert_eq!(block_indices, vec![14, 13, 12, 11, 10]);
    }

    #[test]
    fn test_newest_and_oldest_block_index() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (5..10)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.oldest_block_index, Some(5));
        assert_eq!(result.newest_block_index, Some(9));
        assert_eq!(result.total_stored, 5);
    }

    #[test]
    fn test_max_results_capping() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let count = MAX_GET_USER_TRANSACTIONS_RESULTS + 50;
        let txs: Vec<UserTransaction> = (0..count)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let result = get_transactions(&map, principal, &eth_native_token(), None, count + 1000);

        assert_eq!(
            result.transactions.len(),
            usize::try_from(MAX_GET_USER_TRANSACTIONS_RESULTS).unwrap(),
            "should be capped to MAX_GET_USER_TRANSACTIONS_RESULTS"
        );
    }

    #[test]
    fn test_multi_page_iteration() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..7)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        // Page 1: newest 3
        let page1 = get_transactions(&map, principal, &eth_native_token(), None, 3);
        let p1_indices: Vec<u64> = page1.transactions.iter().map(|t| t.block_index).collect();
        assert_eq!(p1_indices, vec![6, 5, 4]);
        assert!(page1.next_start.is_some());

        // Page 2
        let page2 = get_transactions(&map, principal, &eth_native_token(), page1.next_start, 3);
        let p2_indices: Vec<u64> = page2.transactions.iter().map(|t| t.block_index).collect();
        assert_eq!(p2_indices, vec![3, 2, 1]);
        assert!(page2.next_start.is_some());

        // Page 3: last remaining
        let page3 = get_transactions(&map, principal, &eth_native_token(), page2.next_start, 3);
        let p3_indices: Vec<u64> = page3.transactions.iter().map(|t| t.block_index).collect();
        assert_eq!(p3_indices, vec![0]);
        assert!(
            page3.next_start.is_none(),
            "no more pages after all transactions are returned"
        );
    }

    #[test]
    fn test_multi_page_no_duplicates_no_gaps() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..10)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let mut all_indices = Vec::new();
        let mut cursor: Option<u64> = None;

        loop {
            let page = get_transactions(&map, principal, &eth_native_token(), cursor, 3);
            let indices: Vec<u64> = page.transactions.iter().map(|t| t.block_index).collect();
            all_indices.extend(indices);
            cursor = page.next_start;
            if cursor.is_none() {
                break;
            }
        }

        assert_eq!(all_indices, vec![9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    }

    #[test]
    fn test_cursor_zero() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..5)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let result = get_transactions(&map, principal, &eth_native_token(), Some(0), 10);

        assert!(
            result.transactions.is_empty(),
            "cursor 0 means end=0, so no transactions before index 0"
        );
        assert!(result.next_start.is_none());
        assert_eq!(result.total_stored, 5);
    }

    #[test]
    fn test_cursor_equal_to_len() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..5)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let result_none = get_transactions(&map, principal, &eth_native_token(), None, 10);
        let result_len = get_transactions(&map, principal, &eth_native_token(), Some(5), 10);

        assert_eq!(
            result_none.transactions, result_len.transactions,
            "cursor=len should behave the same as cursor=None"
        );
    }

    #[test]
    fn test_cursor_beyond_len() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..5)
            .map(|i| make_tx(&format!("0xhash{i}"), i, i * 10))
            .collect();
        insert_transactions(&mut map, &txs);

        let result = get_transactions(&map, principal, &eth_native_token(), Some(999), 10);

        let block_indices: Vec<u64> = result.transactions.iter().map(|t| t.block_index).collect();
        assert_eq!(
            block_indices,
            vec![4, 3, 2, 1, 0],
            "cursor beyond len should be clamped to len"
        );
    }

    #[test]
    fn test_single_transaction() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        insert_transactions(&mut map, &[make_tx("0xhash42", 42, 420)]);

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions.len(), 1);
        assert_eq!(result.transactions[0].block_index, 42);
        assert_eq!(result.newest_block_index, Some(42));
        assert_eq!(result.oldest_block_index, Some(42));
        assert_eq!(result.total_stored, 1);
        assert!(result.next_start.is_none());
    }

    #[test]
    fn test_save_and_get_transactions() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let tx1 = make_tx("0xhash1", 100, 1000);
        let tx2 = make_tx("0xhash2", 200, 2000);
        let tx3 = make_tx("0xhash3", 300, 3000);

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[tx1.clone(), tx2.clone(), tx3.clone()],
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions.len(), 3);
        assert_eq!(result.transactions[0].id, "0xhash3");
        assert_eq!(result.transactions[1].id, "0xhash2");
        assert_eq!(result.transactions[2].id, "0xhash1");
        assert_eq!(result.newest_block_index, Some(300));
        assert_eq!(result.oldest_block_index, Some(100));
        assert_eq!(result.total_stored, 3);
    }

    #[test]
    fn test_pagination_with_cursor() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (1..=5)
            .map(|i| make_tx(&format!("0xhash{i}"), i * 100, i * 1000))
            .collect();

        save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();

        // First page: newest 2
        let page1 = get_transactions(&map, principal, &eth_native_token(), None, 2);

        assert_eq!(page1.transactions.len(), 2);
        assert_eq!(page1.transactions[0].block_index, 500);
        assert_eq!(page1.transactions[1].block_index, 400);
        assert_eq!(page1.next_start, Some(3));
        assert_eq!(page1.newest_block_index, Some(500));

        // Second page
        let page2 = get_transactions(&map, principal, &eth_native_token(), page1.next_start, 2);

        assert_eq!(page2.transactions.len(), 2);
        assert_eq!(page2.transactions[0].block_index, 300);
        assert_eq!(page2.transactions[1].block_index, 200);
        assert_eq!(page2.next_start, Some(1));

        // Third page: only 1 item remaining
        let page3 = get_transactions(&map, principal, &eth_native_token(), page2.next_start, 2);

        assert_eq!(page3.transactions.len(), 1);
        assert_eq!(page3.transactions[0].block_index, 100);
        assert_eq!(page3.next_start, None);
    }

    #[test]
    fn test_deduplication_by_hash() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();
        let tx = make_tx("0xhash1", 100, 1000);

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            std::slice::from_ref(&tx),
        )
        .unwrap();
        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            std::slice::from_ref(&tx),
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions.len(), 1);
    }

    #[test]
    fn test_different_tokens_are_separate() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let eth_tx = make_tx("0xeth_hash", 100, 1000);
        let erc20_token_id = TokenId::Erc20(
            shared::types::custom_token::ErcTokenId(
                "0xdAC17F958D2ee523a2206206994597C13D831ec7".to_string(),
            ),
            1,
        );
        let erc20_tx = make_tx("0xerc20_hash", 200, 2000);

        save_transactions(&mut map, principal, &eth_native_token(), &[eth_tx]).unwrap();
        save_transactions(&mut map, principal, &erc20_token_id, &[erc20_tx]).unwrap();

        let eth_result = get_transactions(&map, principal, &eth_native_token(), None, 10);
        assert_eq!(eth_result.transactions.len(), 1);
        assert_eq!(eth_result.transactions[0].id, "0xeth_hash");

        let erc20_result = get_transactions(&map, principal, &erc20_token_id, None, 10);
        assert_eq!(erc20_result.transactions.len(), 1);
        assert_eq!(erc20_result.transactions[0].id, "0xerc20_hash");
    }

    #[test]
    fn test_different_users_are_separate() {
        let (mut map, _mm) = setup();
        let principal1 = Principal::from_text(PRINCIPAL_TEXT).unwrap();
        let principal2 =
            Principal::from_text("xzg7k-thc6c-idntg-knmtz-2fbhh-utt3e-snqw6-5xph3-54pbp-7axl5-tae")
                .unwrap();

        let tx1 = make_tx("0xuser1_hash", 100, 1000);
        let tx2 = make_tx("0xuser2_hash", 200, 2000);

        save_transactions(&mut map, principal1, &eth_native_token(), &[tx1]).unwrap();
        save_transactions(&mut map, principal2, &eth_native_token(), &[tx2]).unwrap();

        let result1 = get_transactions(&map, principal1, &eth_native_token(), None, 10);
        assert_eq!(result1.transactions.len(), 1);
        assert_eq!(result1.transactions[0].id, "0xuser1_hash");

        let result2 = get_transactions(&map, principal2, &eth_native_token(), None, 10);
        assert_eq!(result2.transactions.len(), 1);
        assert_eq!(result2.transactions[0].id, "0xuser2_hash");
    }

    #[test]
    fn test_transactions_sorted_newest_first() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let tx3 = make_tx("0xhash3", 300, 3000);
        let tx1 = make_tx("0xhash1", 100, 1000);
        let tx2 = make_tx("0xhash2", 200, 2000);

        save_transactions(&mut map, principal, &eth_native_token(), &[tx3, tx1, tx2]).unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions[0].block_index, 300);
        assert_eq!(result.transactions[1].block_index, 200);
        assert_eq!(result.transactions[2].block_index, 100);
    }

    #[test]
    fn test_incremental_save() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xhash1", 100, 1000)],
        )
        .unwrap();

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xhash2", 200, 2000), make_tx("0xhash3", 300, 3000)],
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions.len(), 3);
        assert_eq!(result.newest_block_index, Some(300));
    }

    #[test]
    fn test_persistence_across_reinit() {
        let memory_manager = RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();
        let tx = make_tx("0xpersist", 42, 420);

        {
            let mut store = open(&memory_manager);
            save_transactions(
                &mut store,
                principal,
                &eth_native_token(),
                std::slice::from_ref(&tx),
            )
            .unwrap();
        }

        // Re-init with same memory
        {
            let store = open(&memory_manager);
            let result = get_transactions(&store, principal, &eth_native_token(), None, 10);
            assert_eq!(result.transactions.len(), 1);
            assert_eq!(result.transactions[0].id, "0xpersist");
            assert_eq!(result.total_stored, 1);
            assert_eq!(*store.total.get(), 1);
            assert_consistent(&store);
        }
    }

    // --- Edge case tests ---

    #[test]
    fn test_transaction_at_block_zero() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let tx0 = make_tx("0xgenesis", 0, 0);
        let tx1 = make_tx("0xblock1", 1, 10);

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[tx0.clone(), tx1.clone()],
        )
        .unwrap();

        // Page size 1: first page returns block 1
        let page1 = get_transactions(&map, principal, &eth_native_token(), None, 1);
        assert_eq!(page1.transactions.len(), 1);
        assert_eq!(page1.transactions[0].block_index, 1);
        assert_eq!(page1.next_start, Some(1));

        // Second page: block 0
        let page2 = get_transactions(&map, principal, &eth_native_token(), page1.next_start, 1);
        assert_eq!(page2.transactions.len(), 1);
        assert_eq!(page2.transactions[0].block_index, 0);
        assert_eq!(page2.next_start, None);
    }

    #[test]
    fn test_next_start_none_when_page_not_full() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xonly", 50, 500)],
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);
        assert_eq!(result.transactions.len(), 1);
        assert_eq!(result.next_start, None);
    }

    #[test]
    fn test_next_start_none_when_page_exactly_covers_all() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (1..=3)
            .map(|i| make_tx(&format!("0xhash{i}"), i * 10, i * 100))
            .collect();

        save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 3);
        assert_eq!(result.transactions.len(), 3);
        assert_eq!(result.next_start, None);
    }

    #[test]
    fn test_save_batch_exceeds_limit_returns_error() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..=MAX_SAVE_USER_TRANSACTIONS_BATCH)
            .map(|i| {
                make_tx(
                    &format!("0xhash{i}"),
                    u64::try_from(i).unwrap(),
                    u64::try_from(i * 10).unwrap(),
                )
            })
            .collect();

        let result = save_transactions(&mut map, principal, &eth_native_token(), &txs);

        assert_eq!(result, Err(UserTransactionError::TooManyTransactions));
    }

    #[test]
    fn test_save_at_capacity_evicts_oldest() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let total = MAX_USER_TRANSACTIONS_PER_TOKEN;
        let batch = MAX_SAVE_USER_TRANSACTIONS_BATCH;
        let full_batches = total / batch;
        let remainder = total % batch;

        for b in 0..full_batches {
            let txs: Vec<UserTransaction> = (0..batch)
                .map(|i| {
                    let idx = b * batch + i;
                    make_tx(
                        &format!("0xfill{idx}"),
                        u64::try_from(idx).unwrap(),
                        u64::try_from(idx * 10).unwrap(),
                    )
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        if remainder > 0 {
            let txs: Vec<UserTransaction> = (0..remainder)
                .map(|i| {
                    let idx = full_batches * batch + i;
                    make_tx(
                        &format!("0xfill{idx}"),
                        u64::try_from(idx).unwrap(),
                        u64::try_from(idx * 10).unwrap(),
                    )
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        // At capacity — adding a newer transaction should succeed and evict the oldest
        let overflow = save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xoverflow", 999_999, 9_999_990)],
        );
        assert!(overflow.is_ok());

        let result = get_transactions(&map, principal, &eth_native_token(), None, 1);
        assert_eq!(result.transactions[0].id, "0xoverflow");
        assert_eq!(
            result.total_stored,
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
        assert_eq!(result.oldest_block_index, Some(1));

        // Duplicates of existing hashes should still succeed (they're skipped, no new insert)
        let dup_ok = save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xfill1", 1, 10)],
        );
        assert!(dup_ok.is_ok());
    }

    #[test]
    fn test_eviction_drops_oldest_preserves_newest() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let total = MAX_USER_TRANSACTIONS_PER_TOKEN;
        let batch = MAX_SAVE_USER_TRANSACTIONS_BATCH;

        for b in 0..(total / batch) {
            let txs: Vec<UserTransaction> = (0..batch)
                .map(|i| {
                    let idx = b * batch + i;
                    make_tx(
                        &format!("0xfill{idx}"),
                        u64::try_from(idx + 1).unwrap(),
                        u64::try_from((idx + 1) * 10).unwrap(),
                    )
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        let new_txs = vec![
            make_tx("0xnew1", 20_001, 200_010),
            make_tx("0xnew2", 20_002, 200_020),
            make_tx("0xnew3", 20_003, 200_030),
        ];
        save_transactions(&mut map, principal, &eth_native_token(), &new_txs).unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 3);

        assert_eq!(result.newest_block_index, Some(20_003));
        assert_eq!(result.transactions[0].id, "0xnew3");
        assert_eq!(result.transactions[1].id, "0xnew2");
        assert_eq!(result.transactions[2].id, "0xnew1");

        assert_eq!(result.oldest_block_index, Some(4));
        assert_eq!(
            result.total_stored,
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
    }

    #[test]
    fn test_save_older_transactions_at_capacity_evicts_them() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let total = MAX_USER_TRANSACTIONS_PER_TOKEN;
        let batch = MAX_SAVE_USER_TRANSACTIONS_BATCH;

        let base = 1000u64;
        for b in 0..(total / batch) {
            let txs: Vec<UserTransaction> = (0..batch)
                .map(|i| {
                    let idx = b * batch + i;
                    let bi = base + u64::try_from(idx).unwrap();
                    make_tx(&format!("0xfill{idx}"), bi, bi * 10)
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        let old_txs = vec![make_tx("0xancient1", 1, 10), make_tx("0xancient2", 2, 20)];
        save_transactions(&mut map, principal, &eth_native_token(), &old_txs).unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 1);

        assert_eq!(
            result.total_stored,
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
        assert_eq!(result.oldest_block_index, Some(base));
    }

    #[test]
    fn test_eviction_mid_block_drops_entire_partial_block() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let total = MAX_USER_TRANSACTIONS_PER_TOKEN;
        let batch = MAX_SAVE_USER_TRANSACTIONS_BATCH;

        let shared_block: u64 = 1;
        let txs_in_shared_block: usize = 3;

        let shared_txs: Vec<UserTransaction> = (0..txs_in_shared_block)
            .map(|i| {
                make_tx(
                    &format!("0xshared{i}"),
                    shared_block,
                    shared_block * 10 + u64::try_from(i).unwrap(),
                )
            })
            .collect();
        save_transactions(&mut map, principal, &eth_native_token(), &shared_txs).unwrap();

        let remaining = total - txs_in_shared_block;
        for b in 0..(remaining / batch) {
            let txs: Vec<UserTransaction> = (0..batch)
                .map(|i| {
                    let idx = b * batch + i;
                    let bi = u64::try_from(idx + 2).unwrap();
                    make_tx(&format!("0xfill{idx}"), bi, bi * 10)
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }
        let filled = (remaining / batch) * batch;
        if filled < remaining {
            let txs: Vec<UserTransaction> = (filled..remaining)
                .map(|i| {
                    let bi = u64::try_from(i + 2).unwrap();
                    make_tx(&format!("0xfill{i}"), bi, bi * 10)
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        let before = get_transactions(&map, principal, &eth_native_token(), None, 1);
        assert_eq!(before.total_stored, u64::try_from(total).unwrap());
        assert_eq!(before.oldest_block_index, Some(shared_block));

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xnew", 100_000, 1_000_000)],
        )
        .unwrap();

        let after = get_transactions(&map, principal, &eth_native_token(), None, 1);

        assert_eq!(after.oldest_block_index, Some(2));
        assert_eq!(
            after.total_stored,
            u64::try_from(total - txs_in_shared_block + 1).unwrap()
        );
    }

    #[test]
    fn test_eviction_on_clean_block_boundary_keeps_exact_capacity() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let total = MAX_USER_TRANSACTIONS_PER_TOKEN;
        let batch = MAX_SAVE_USER_TRANSACTIONS_BATCH;

        for b in 0..(total / batch) {
            let txs: Vec<UserTransaction> = (0..batch)
                .map(|i| {
                    let idx = b * batch + i;
                    make_tx(
                        &format!("0xfill{idx}"),
                        u64::try_from(idx + 1).unwrap(),
                        u64::try_from((idx + 1) * 10).unwrap(),
                    )
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        let new_txs = vec![
            make_tx("0xnew1", 50_001, 500_010),
            make_tx("0xnew2", 50_002, 500_020),
        ];
        save_transactions(&mut map, principal, &eth_native_token(), &new_txs).unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 1);

        assert_eq!(
            result.total_stored,
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
        assert_eq!(result.oldest_block_index, Some(3));
        assert_eq!(result.newest_block_index, Some(50_002));
    }

    #[test]
    fn test_eviction_multiple_txs_same_block_at_boundary() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let total = MAX_USER_TRANSACTIONS_PER_TOKEN;
        let batch = MAX_SAVE_USER_TRANSACTIONS_BATCH;

        let b1_txs = vec![make_tx("0xb1_a", 1, 10), make_tx("0xb1_b", 1, 11)];
        save_transactions(&mut map, principal, &eth_native_token(), &b1_txs).unwrap();

        let b2_txs = vec![
            make_tx("0xb2_a", 2, 20),
            make_tx("0xb2_b", 2, 21),
            make_tx("0xb2_c", 2, 22),
        ];
        save_transactions(&mut map, principal, &eth_native_token(), &b2_txs).unwrap();

        let filled_so_far = 5;
        let remaining = total - filled_so_far;
        for b in 0..(remaining / batch) {
            let txs: Vec<UserTransaction> = (0..batch)
                .map(|i| {
                    let idx = b * batch + i;
                    let bi = u64::try_from(idx + 3).unwrap();
                    make_tx(&format!("0xfill{idx}"), bi, bi * 10)
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }
        let full_batches = (remaining / batch) * batch;
        if full_batches < remaining {
            let txs: Vec<UserTransaction> = (full_batches..remaining)
                .map(|i| {
                    let bi = u64::try_from(i + 3).unwrap();
                    make_tx(&format!("0xfill{i}"), bi, bi * 10)
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        let before = get_transactions(&map, principal, &eth_native_token(), None, 1);
        assert_eq!(before.total_stored, u64::try_from(total).unwrap());
        assert_eq!(before.oldest_block_index, Some(1));

        let new_txs = vec![
            make_tx("0xnew1", 200_001, 2_000_010),
            make_tx("0xnew2", 200_002, 2_000_020),
            make_tx("0xnew3", 200_003, 2_000_030),
        ];
        save_transactions(&mut map, principal, &eth_native_token(), &new_txs).unwrap();

        let after = get_transactions(&map, principal, &eth_native_token(), None, 1);

        assert_eq!(after.oldest_block_index, Some(3));
        assert_eq!(after.total_stored, u64::try_from(total - 5 + 3).unwrap());
    }

    #[test]
    fn test_deduplication_large_batch() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..200)
            .map(|i| {
                make_tx(
                    &format!("0xhash{i}"),
                    u64::try_from(i).unwrap(),
                    u64::try_from(i * 10).unwrap(),
                )
            })
            .collect();

        save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();

        // Re-save the same batch — all should be deduplicated
        save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();

        let result = get_transactions(
            &map,
            principal,
            &eth_native_token(),
            None,
            MAX_GET_USER_TRANSACTIONS_RESULTS,
        );
        assert_eq!(
            result.transactions.len(),
            usize::try_from(MAX_GET_USER_TRANSACTIONS_RESULTS).unwrap()
        );
        assert_eq!(result.newest_block_index, Some(199));
    }

    #[test]
    fn test_max_results_zero() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xhash1", 100, 1000)],
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 0);

        assert_eq!(result.transactions, vec![]);
        assert_eq!(result.newest_block_index, Some(100));
        assert_eq!(result.oldest_block_index, Some(100));
        assert_eq!(result.total_stored, 1);
        assert_eq!(result.next_start, None);
    }

    #[test]
    fn test_save_empty_batch_is_ok() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let result = save_transactions(&mut map, principal, &eth_native_token(), &[]);

        assert!(result.is_ok());
    }

    #[test]
    fn test_multiple_transactions_same_block_index() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let tx_a = make_tx("0xhash_a", 100, 1000);
        let tx_b = make_tx("0xhash_b", 100, 1001);
        let tx_c = make_tx("0xhash_c", 100, 1002);

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[tx_a, tx_b, tx_c],
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 10);

        assert_eq!(result.transactions.len(), 3);
        assert_eq!(result.newest_block_index, Some(100));
        assert!(result.transactions.iter().all(|t| t.block_index == 100));
    }

    #[test]
    fn test_pagination_across_same_block_index() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..5)
            .map(|i| make_tx(&format!("0xhash{i}"), 100, 1000 + i))
            .collect();

        save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();

        // All 5 txs at block 100, page size 2
        let page1 = get_transactions(&map, principal, &eth_native_token(), None, 2);
        assert_eq!(page1.transactions.len(), 2);
        assert!(page1.next_start.is_some());

        let page2 = get_transactions(&map, principal, &eth_native_token(), page1.next_start, 2);
        assert_eq!(page2.transactions.len(), 2);
        assert!(page2.next_start.is_some());

        let page3 = get_transactions(&map, principal, &eth_native_token(), page2.next_start, 2);
        assert_eq!(page3.transactions.len(), 1);
        assert_eq!(page3.next_start, None);

        let total = page1.transactions.len() + page2.transactions.len() + page3.transactions.len();
        assert_eq!(total, 5);
    }

    #[test]
    fn test_pagination_walks_entire_large_dataset() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let count = 250usize;
        let batch_size = MAX_SAVE_USER_TRANSACTIONS_BATCH;

        for start in (0..count).step_by(batch_size) {
            let end = (start + batch_size).min(count);
            let txs: Vec<UserTransaction> = (start..end)
                .map(|i| {
                    make_tx(
                        &format!("0xhash{i}"),
                        u64::try_from(i + 1).unwrap(),
                        u64::try_from((i + 1) * 10).unwrap(),
                    )
                })
                .collect();
            save_transactions(&mut map, principal, &eth_native_token(), &txs).unwrap();
        }

        let mut all_hashes = Vec::new();
        let mut cursor: Option<u64> = None;
        let page_size = 30u64;

        loop {
            let page = get_transactions(&map, principal, &eth_native_token(), cursor, page_size);

            all_hashes.extend(page.transactions.iter().map(|t| t.id.clone()));

            if page.next_start.is_none() {
                break;
            }
            cursor = page.next_start;
        }

        assert_eq!(all_hashes.len(), count);

        // Verify monotonically decreasing block indices (newest first)
        let block_indices: Vec<u64> = all_hashes
            .iter()
            .map(|h| {
                let num: usize = h.trim_start_matches("0xhash").parse().unwrap();
                u64::try_from(num + 1).unwrap()
            })
            .collect();
        for window in block_indices.windows(2) {
            assert!(window[0] >= window[1], "blocks should be newest-first");
        }
    }

    fn evm_tx_with_data(id: &str, block_index: u64, data: &str) -> UserTransaction {
        let mut tx = make_tx(id, block_index, block_index);
        tx.network_data = NetworkTransactionData::Evm(EvmTransactionData {
            gas_price: None,
            gas_used: None,
            data: Some(data.to_string()),
            nft_token_id: None,
        });
        tx
    }

    fn stored_data(map: &Store, principal: Principal, id: &str) -> Option<String> {
        get_transactions(
            map,
            principal,
            &eth_native_token(),
            None,
            MAX_GET_USER_TRANSACTIONS_RESULTS,
        )
        .transactions
        .into_iter()
        .find(|tx| tx.id == id)
        .and_then(|tx| match tx.network_data {
            NetworkTransactionData::Evm(d) => d.data,
            _ => None,
        })
    }

    /// An ERC-20 `transfer(address,uint256)` call: the selector and its two arguments.
    fn transfer_data() -> String {
        format!("0xa9059cbb{:0>64}{:0>64}", "11".repeat(20), "3e8")
    }

    #[test]
    fn test_save_cuts_evm_data_to_what_the_list_reads() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let transfer = transfer_data();
        assert_eq!(transfer.len(), MAX_STORED_USER_TRANSACTION_DATA_LEN);
        let long = format!(
            "{transfer}{}",
            "f".repeat(MAX_USER_TRANSACTION_DATA_LEN - transfer.len())
        );

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[
                evm_tx_with_data("tx-1", 1, &long),
                evm_tx_with_data("tx-2", 2, &transfer),
                evm_tx_with_data("tx-3", 3, "0x"),
            ],
        )
        .unwrap();

        assert_eq!(stored_data(&map, principal, "tx-1"), Some(transfer.clone()));
        assert_eq!(stored_data(&map, principal, "tx-2"), Some(transfer));
        assert_eq!(stored_data(&map, principal, "tx-3"), Some("0x".to_string()));
    }

    #[test]
    fn test_save_cuts_evm_data_on_a_character_boundary() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        // The two bytes of `é` straddle the cut.
        let kept = "0".repeat(MAX_STORED_USER_TRANSACTION_DATA_LEN - 1);
        let data = format!("{kept}é");

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[evm_tx_with_data("tx-1", 1, &data)],
        )
        .unwrap();

        assert_eq!(stored_data(&map, principal, "tx-1"), Some(kept));
    }

    #[test]
    fn test_save_empty_batch_stores_no_key() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        save_transactions(&mut map, principal, &eth_native_token(), &[]).unwrap();

        assert!(map.rows.is_empty());
        assert!(map.histories.is_empty());
        assert!(map.saves.is_empty());
        assert_eq!(*map.total.get(), 0);
    }

    #[test]
    fn test_save_refuses_a_new_token_at_the_cap() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();
        let tx = make_tx("tx-1", 1, 1);

        for chain_id in 0..u64::try_from(MAX_USER_TRANSACTION_TOKENS_PER_USER).unwrap() {
            save_transactions(
                &mut map,
                principal,
                &TokenId::EvmNative(chain_id),
                std::slice::from_ref(&tx),
            )
            .unwrap();
        }

        let new_token = TokenId::EvmNative(u64::MAX);
        let result = save_transactions(&mut map, principal, &new_token, std::slice::from_ref(&tx));
        assert_eq!(result, Err(UserTransactionError::TooManyTokens));
        assert!(map
            .histories
            .get(&history_key(principal, &new_token))
            .is_none());
        assert_eq!(
            map.rows.len(),
            u64::try_from(MAX_USER_TRANSACTION_TOKENS_PER_USER).unwrap(),
            "the refused token should store no row"
        );

        // A token the user already stores transactions for keeps taking them.
        save_transactions(
            &mut map,
            principal,
            &TokenId::EvmNative(0),
            &[make_tx("tx-2", 2, 2)],
        )
        .expect("a stored token should take new transactions at the cap");

        // The cap is per user.
        save_transactions(
            &mut map,
            Principal::from_slice(&[1]),
            &new_token,
            std::slice::from_ref(&tx),
        )
        .expect("another user should not be affected by the cap");
        assert_consistent(&map);
    }

    #[test]
    fn test_count_tokens_counts_only_the_users_keys() {
        let (mut map, _mm) = setup();
        let below = Principal::from_slice(&[1]);
        let user = Principal::from_slice(&[2]);
        let above = Principal::from_slice(&[3]);

        // The smallest and the largest token id, plus kinds in between.
        let tokens = [
            TokenId::EvmNative(0),
            TokenId::Erc20(
                ErcTokenId("0x1234567890123456789012345678901234567890".to_string()),
                1,
            ),
            TokenId::SolNativeDevnet,
            TokenId::XrpNativeMainnet,
        ];
        for principal in [below, user, above] {
            for token_id in &tokens {
                map.histories.insert(
                    history_key(principal, token_id),
                    UserTransactionHistory {
                        rows: 1,
                        saved_at_ns: 0,
                    },
                );
            }
        }

        assert_eq!(count_tokens(&map.histories, user), tokens.len());
    }

    #[test]
    fn test_reads_only_its_own_history() {
        let (mut map, _mm) = setup();
        let user = Principal::from_slice(&[2]);
        let target = eth_native_token();

        // The neighbours of the target history on both sides, by user and by token, each with
        // rows at the lowest and the highest block a row can sit at.
        let histories = [
            (Principal::from_slice(&[1]), TokenId::EvmNative(1)),
            (user, TokenId::EvmNative(0)),
            (user, target.clone()),
            (user, TokenId::EvmNative(2)),
            (Principal::from_slice(&[3]), TokenId::EvmNative(1)),
        ];
        for (n, (principal, token_id)) in histories.iter().enumerate() {
            let txs = [
                make_tx(&format!("0xlow{n}"), 0, 1),
                make_tx(&format!("0xhigh{n}"), u64::MAX - 1, 2),
            ];
            save_transactions(&mut map, *principal, token_id, &txs).unwrap();
        }

        let result = get_transactions(&map, user, &target, None, 10);

        let ids: Vec<String> = result.transactions.into_iter().map(|tx| tx.id).collect();
        assert_eq!(ids, vec!["0xhigh2".to_string(), "0xlow2".to_string()]);
        assert_eq!(result.oldest_block_index, Some(0));
        assert_eq!(result.newest_block_index, Some(u64::MAX - 1));
        assert_eq!(result.total_stored, 2);
    }

    #[test]
    fn test_save_counts_each_new_transaction_once() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let first = make_tx("0xa", 1, 1);
        let second = make_tx("0xb", 2, 2);
        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[first.clone(), first.clone()],
        )
        .unwrap();
        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[first, second.clone(), second],
        )
        .unwrap();

        assert_eq!(
            map.histories
                .get(&history_key(principal, &eth_native_token()))
                .map(|stored| stored.rows),
            Some(2)
        );
        assert_eq!(map.rows.len(), 2);
        assert_consistent(&map);
    }

    #[test]
    fn test_eviction_keeps_a_partial_block_that_is_all_that_is_left() {
        let (mut map, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..MAX_USER_TRANSACTIONS_PER_TOKEN)
            .map(|i| make_tx(&format!("0xfill{i:05}"), 7, 70))
            .collect();
        insert_transactions(&mut map, &txs);

        save_transactions(
            &mut map,
            principal,
            &eth_native_token(),
            &[make_tx("0xfill99999", 7, 70)],
        )
        .unwrap();

        let result = get_transactions(&map, principal, &eth_native_token(), None, 1);
        assert_eq!(
            result.total_stored,
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
        assert_eq!(result.transactions[0].id, "0xfill99999");
        assert_eq!(
            map.rows.len(),
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
        assert_consistent(&map);
    }

    #[test]
    fn test_save_keeps_the_total_and_each_last_save() {
        let (mut store, _mm) = setup();
        let user = Principal::from_slice(&[1]);
        let first = TokenId::EvmNative(1);
        let second = TokenId::EvmNative(2);

        save_at(
            &mut store,
            user,
            &first,
            &[make_tx("0xa", 1, 1), make_tx("0xb", 2, 2)],
            10,
        );
        save_at(&mut store, user, &second, &[make_tx("0xc", 1, 1)], 20);
        // Adding to the first history makes it the most recently saved.
        save_at(&mut store, user, &first, &[make_tx("0xd", 3, 3)], 30);
        // A save with nothing new changes nothing.
        save_at(&mut store, user, &second, &[make_tx("0xc", 1, 1)], 40);

        assert_eq!(*store.total.get(), 4);
        assert_eq!(
            store.histories.get(&history_key(user, &first)),
            Some(UserTransactionHistory {
                rows: 3,
                saved_at_ns: 30
            })
        );
        assert_eq!(
            store.histories.get(&history_key(user, &second)),
            Some(UserTransactionHistory {
                rows: 1,
                saved_at_ns: 20
            })
        );
        assert_eq!(
            store
                .saves
                .keys()
                .map(|key| (key.saved_at_ns, key.history))
                .collect::<Vec<_>>(),
            vec![
                (20, history_key(user, &second)),
                (30, history_key(user, &first))
            ]
        );
        assert_consistent(&store);
    }

    #[test]
    fn test_save_at_capacity_keeps_the_total() {
        let (mut store, _mm) = setup();
        let principal = Principal::from_text(PRINCIPAL_TEXT).unwrap();

        let txs: Vec<UserTransaction> = (0..MAX_USER_TRANSACTIONS_PER_TOKEN)
            .map(|i| {
                let block = u64::try_from(i).unwrap();
                make_tx(&format!("0xfill{i:05}"), block, block)
            })
            .collect();
        insert_transactions(&mut store, &txs);
        save_transactions(
            &mut store,
            principal,
            &eth_native_token(),
            &[make_tx("0xnewest", 1_000_000, 1_000_000)],
        )
        .unwrap();

        assert_eq!(
            *store.total.get(),
            u64::try_from(MAX_USER_TRANSACTIONS_PER_TOKEN).unwrap()
        );
        assert_consistent(&store);
    }

    /// Three histories of 3, 2 and 4 rows, saved at 10, 20 and 30, in another order than their
    /// keys sort in, so that eviction is seen to follow the saves.
    fn three_histories(store: &mut Store, user: Principal) -> [TokenId; 3] {
        let tokens = [
            TokenId::EvmNative(3),
            TokenId::EvmNative(1),
            TokenId::EvmNative(2),
        ];
        for (n, (token_id, rows)) in tokens.iter().zip([3u64, 2, 4]).enumerate() {
            let txs: Vec<UserTransaction> = (0..rows)
                .map(|block| make_tx(&format!("0x{n}-{block}"), block, block))
                .collect();
            save_at(
                store,
                user,
                token_id,
                &txs,
                10 * (u64::try_from(n).unwrap() + 1),
            );
        }
        tokens
    }

    #[test]
    fn test_evict_drops_the_least_recently_saved_histories_whole() {
        let (mut store, _mm) = setup();
        let user = Principal::from_slice(&[1]);
        let [oldest, middle, newest] = three_histories(&mut store, user);

        // Dropping the oldest history leaves 6, still over 5, so the next one goes too.
        assert_eq!(
            evict_least_recently_saved(&mut store, 5, || true),
            (false, 2)
        );

        assert_eq!(*store.total.get(), 4);
        assert_eq!(newest_ids(&store, user, &oldest), Vec::<String>::new());
        assert_eq!(newest_ids(&store, user, &middle), Vec::<String>::new());
        assert_eq!(newest_ids(&store, user, &newest).len(), 4);
        assert!(store.histories.get(&history_key(user, &oldest)).is_none());
        assert_consistent(&store);

        // A dropped history starts over with its next save.
        save_at(&mut store, user, &oldest, &[make_tx("0xnew", 9, 9)], 40);
        assert_eq!(newest_ids(&store, user, &oldest), vec!["0xnew".to_string()]);
        assert_eq!(*store.total.get(), 5);
        assert_consistent(&store);
    }

    #[test]
    fn test_evict_does_nothing_within_the_limit() {
        let (mut store, _mm) = setup();
        let user = Principal::from_slice(&[1]);
        let tokens = three_histories(&mut store, user);

        assert_eq!(
            evict_least_recently_saved(&mut store, 9, || true),
            (false, 0)
        );

        assert_eq!(*store.total.get(), 9);
        for (token_id, rows) in tokens.iter().zip([3, 2, 4]) {
            assert_eq!(newest_ids(&store, user, token_id).len(), rows);
        }
        assert_consistent(&store);
    }

    #[test]
    fn test_evict_drops_one_history_per_batch_once_out_of_budget() {
        let (mut store, _mm) = setup();
        let user = Principal::from_slice(&[1]);
        three_histories(&mut store, user);

        assert_eq!(
            evict_least_recently_saved(&mut store, 0, || false),
            (true, 1)
        );
        assert_eq!(*store.total.get(), 6);
        assert_eq!(
            evict_least_recently_saved(&mut store, 0, || false),
            (true, 1)
        );
        assert_eq!(*store.total.get(), 4);
        assert_eq!(
            evict_least_recently_saved(&mut store, 0, || false),
            (false, 1)
        );
        assert_eq!(
            evict_least_recently_saved(&mut store, 0, || false),
            (false, 0)
        );

        assert!(store.rows.is_empty());
        assert_consistent(&store);
    }
}
