import type { TokenId as BackendTokenId } from '$declarations/backend/backend.did';
import {
	ETH_OLDER_PAGE_RETRY_BASE_DELAY,
	ETH_OLDER_PAGE_RETRY_MAX_DELAY
} from '$eth/constants/eth.constants';
import { etherscanProviders } from '$eth/providers/etherscan.providers';
import { infuraProviders } from '$eth/providers/infura.providers';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import type { EthAddress, OptionEthAddress } from '$eth/types/address';
import type { EtherscanHistoryCursor } from '$eth/types/etherscan-transaction';
import { isEthHistoryRow } from '$eth/utils/transactions.utils';
import {
	isTransactionFinalized,
	mapTransactionToUserTransaction,
	mapUserTransactionToTransaction
} from '$eth/utils/user-transactions.utils';
import { WALLET_PAGINATION } from '$lib/constants/app.constants';
import { MAX_USER_TRANSACTIONS_PER_TOKEN } from '$lib/constants/user-transactions.constants';
import {
	loadUserTransactions,
	saveFinalizedTransactions
} from '$lib/services/user-transactions.services';
import type { NullishIdentity } from '$lib/types/identity';
import type { NetworkId } from '$lib/types/network';
import type { TokenId } from '$lib/types/token';
import type { Transaction } from '$lib/types/transaction';
import type { LoadUserTransactionsResult } from '$lib/types/user-transactions';
import type { ResultSuccess } from '$lib/types/utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

/**
 * Where paging through the backend's stored history has got to, per token.
 *
 * The initial load reads the newest page and is handed the cursor to the one below it. Without
 * keeping that cursor, scrolling back would skip the backend and ask Etherscan for history the
 * backend already holds.
 */
const ethBackendPaginationCursors = new Map<TokenId, bigint>();

export const setEthBackendPaginationCursor = ({
	tokenId,
	nextStart
}: {
	tokenId: TokenId;
	nextStart: bigint | undefined;
}) => {
	if (nonNullish(nextStart)) {
		ethBackendPaginationCursors.set(tokenId, nextStart);

		return;
	}

	ethBackendPaginationCursors.delete(tokenId);
};

export const getEthBackendPaginationCursor = (tokenId: TokenId): bigint | undefined =>
	ethBackendPaginationCursors.get(tokenId);

/**
 * Where paging back through Etherscan has got to, per token: the cursor of the last page read.
 *
 * Etherscan keeps two lists of the history and cuts each answer off at a fixed number of rows, so
 * the two reach back to different blocks. The cursor carries each list on from where it stopped;
 * starting both below the oldest row on screen would pass over rows the shorter one did not return.
 * A token without one starts below the oldest row on screen, or at the newest block when there is
 * none.
 *
 * A token is in the map once its history has been read from the newest page or paged back, without a
 * cursor once that reached the end. The cache can write a list before the network has read anything,
 * so a written list does not tell.
 */
const etherscanHistoryCursors = new Map<TokenId, EtherscanHistoryCursor | undefined>();

export const setEtherscanHistoryCursor = ({
	tokenId,
	cursor
}: {
	tokenId: TokenId;
	cursor: EtherscanHistoryCursor | undefined;
}) => {
	etherscanHistoryCursors.set(tokenId, cursor);
};

export const getEtherscanHistoryCursor = (tokenId: TokenId): EtherscanHistoryCursor | undefined =>
	etherscanHistoryCursors.get(tokenId);

export const isEtherscanHistoryCursorSet = (tokenId: TokenId): boolean =>
	etherscanHistoryCursors.has(tokenId);

/**
 * The newest block of the history when it was read from its newest page, failed rows included, per
 * token: 0 when it held no row. A list with no row starts its next load above it.
 */
const etherscanHistoryNewestBlocks = new Map<TokenId, number>();

export const setEtherscanHistoryNewestBlock = ({
	tokenId,
	newestBlock
}: {
	tokenId: TokenId;
	newestBlock: number;
}) => {
	etherscanHistoryNewestBlocks.set(tokenId, newestBlock);
};

export const getEtherscanHistoryNewestBlock = (tokenId: TokenId): number | undefined =>
	etherscanHistoryNewestBlocks.get(tokenId);

// How many times the token's history has been forgotten. A page asked before the count moved is of a
// history no longer on screen.
const etherscanHistoryResets = new Map<TokenId, number>();

// Forgets how far the token's history has been read, both down and up.
export const resetEtherscanHistory = (tokenId: TokenId) => {
	etherscanHistoryCursors.delete(tokenId);
	etherscanHistoryNewestBlocks.delete(tokenId);
	etherscanHistoryResets.set(tokenId, (etherscanHistoryResets.get(tokenId) ?? 0) + 1);
};

/**
 * Tokens whose stored history has reached the per-token cap, from the `totalStored` of the last
 * backend read.
 *
 * At the cap the canister trims the oldest entries on every save, so persisting history older than
 * what it already holds is written and evicted in the same call. Newer transactions are still worth
 * saving, which is why this only gates the older-page path.
 */
const ethBackendAtCapacity = new Set<TokenId>();

export const setEthBackendAtCapacity = ({
	tokenId,
	totalStored
}: {
	tokenId: TokenId;
	totalStored: bigint | undefined;
}) => {
	if (nonNullish(totalStored) && totalStored >= BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN)) {
		ethBackendAtCapacity.add(tokenId);

		return;
	}

	ethBackendAtCapacity.delete(tokenId);
};

export const isEthBackendAtCapacity = (tokenId: TokenId): boolean =>
	ethBackendAtCapacity.has(tokenId);

/**
 * Per address and token, how many older pages in a row Etherscan failed to serve, and when it may be
 * asked again.
 *
 * A failed page is not the end of the history, so the lists ask again on the next scroll into view.
 * Held here rather than in either list so the Activity list and the token page share one budget.
 * It never gives up: it only spaces the attempts out, and the first page served clears it.
 *
 * The address is part of the key because this outlives a session: the token ids are the same for
 * everyone, so keying by token alone would hand the next wallet signed in on this tab the previous
 * one's failure, and skip its first request without ever asking for its own address.
 */
const etherscanOlderPageBackOff = new Map<
	string,
	{ failures: number; retryAt: number; err: unknown }
>();

const backOffKey = ({ address, tokenId }: { address: EthAddress; tokenId: TokenId }): string =>
	`${address}:${String(tokenId)}`;

export const resetEtherscanOlderPageBackOff = () => etherscanOlderPageBackOff.clear();

/**
 * Runs an Etherscan request for older history, or skips it while the address and token are backing
 * off from earlier failures. A skipped request resolves with the last failure, so callers treat it
 * exactly like the failed page it stands in for.
 */
export const requestOlderEtherscanPage = async <T>({
	address,
	tokenId,
	request
}: {
	address: EthAddress;
	tokenId: TokenId;
	request: () => Promise<T>;
}): Promise<{ page: T } | { err: unknown }> => {
	const key = backOffKey({ address, tokenId });

	const backOff = etherscanOlderPageBackOff.get(key);

	if (nonNullish(backOff) && Date.now() < backOff.retryAt) {
		return { err: backOff.err };
	}

	try {
		const page = await request();

		etherscanOlderPageBackOff.delete(key);

		return { page };
	} catch (err: unknown) {
		const failures = (backOff?.failures ?? 0) + 1;

		const delay = Math.min(
			ETH_OLDER_PAGE_RETRY_BASE_DELAY * 2 ** (failures - 1),
			ETH_OLDER_PAGE_RETRY_MAX_DELAY
		);

		etherscanOlderPageBackOff.set(key, { failures, retryAt: Date.now() + delay, err });

		return { err };
	}
};

/**
 * Loads a page of stored ETH transactions from the backend, mapping each
 * `UserTransaction` into a frontend `Transaction`.
 *
 * @param identity - The caller's identity; returns `undefined` when nullish.
 * @param tokenId - The backend-typed token identifier.
 * @param start - Optional cursor for pagination (value of `nextStart` from a previous call).
 * @param maxResults - Page size; defaults to {@link WALLET_PAGINATION}.
 * @returns The mapped transactions with block-index boundaries, or `undefined` on failure.
 */
export const loadEthUserTransactions = ({
	identity,
	tokenId,
	start,
	maxResults = WALLET_PAGINATION
}: {
	identity: NullishIdentity;
	tokenId: BackendTokenId;
	start?: bigint;
	maxResults?: bigint;
}): Promise<LoadUserTransactionsResult<Transaction> | undefined> =>
	loadUserTransactions({
		identity,
		tokenId,
		start,
		maxResults,
		mapFromBackend: mapUserTransactionToTransaction
	});

/**
 * Persists finalized ETH transactions to the backend.
 * Only transactions with a valid hash, block number, and sufficient depth
 * (>= the ETH finality threshold in blocks behind the tip) are saved.
 *
 * @param identity - The caller's identity; returns `{ success: false }` when nullish.
 * @param tokenId - The backend-typed token identifier.
 * @param transactions - The full set of transactions to filter and persist.
 * @param currentBlockNumber - The latest known block number, used to determine finality.
 * @returns Whether the save operation succeeded.
 */
export const saveEthFinalizedTransactions = ({
	identity,
	tokenId,
	transactions,
	currentBlockNumber
}: {
	identity: NullishIdentity;
	tokenId: BackendTokenId;
	transactions: Transaction[];
	currentBlockNumber: number;
}): Promise<ResultSuccess> =>
	saveFinalizedTransactions({
		identity,
		tokenId,
		transactions,
		isFinalizedFn: (tx) =>
			isTransactionFinalized({ blockNumber: tx.blockNumber, currentBlockNumber }),
		mapToBackend: mapTransactionToUserTransaction,
		canSave: (tx) => nonNullish(tx.blockNumber) && nonNullish(tx.hash)
	});

/**
 * Loads the next page of stored transactions from the backend and appends to the store.
 * When the backend has no more pages, falls back to Etherscan to fetch older transactions
 * and persists them in the backend for future sessions.
 *
 * @param identity - The caller's identity; if nullish the backend call is skipped.
 * @param address - The user's ETH address used to query Etherscan for older history;
 *   if nullish the Etherscan fallback is skipped.
 * @param transactionTokenId - The backend-typed token identifier used for API calls.
 * @param tokenId - The frontend token identifier used to key the transactions store.
 * @param networkId - The network to query when falling back to Etherscan.
 * @param cursor - The `nextStart` value from a previous page; `undefined` when the backend is exhausted.
 * @param oldestLoadedBlockNumber - The lowest block number among transactions already
 *   displayed in the UI. Etherscan is asked below it until the token has a cursor of its own
 *   (see `getEtherscanHistoryCursor`), and from the newest block when it is `undefined`.
 * @param beAtCapacity - When `true`, skip persisting Etherscan results to the backend
 *   (e.g. the backend storage is full).
 * @returns Whether more pages may exist beyond the returned batch. `err` is set when the page
 *   failed, in which case `hasMore: false` says nothing about the history and callers must ask again
 *   later rather than treat the token as exhausted.
 */
export const loadNextEthUserTransactions = async ({
	identity,
	address,
	transactionTokenId,
	tokenId,
	networkId,
	cursor,
	oldestLoadedBlockNumber,
	beAtCapacity = false
}: {
	identity: NullishIdentity;
	address: OptionEthAddress;
	transactionTokenId: BackendTokenId;
	tokenId: TokenId;
	networkId: NetworkId;
	cursor: bigint | undefined;
	oldestLoadedBlockNumber: number | undefined;
	beAtCapacity?: boolean;
}): Promise<{ hasMore: boolean; err?: unknown }> => {
	const atCapacity = beAtCapacity || isEthBackendAtCapacity(tokenId);

	if (nonNullish(cursor)) {
		const result = await loadEthUserTransactions({
			identity,
			tokenId: transactionTokenId,
			start: cursor,
			maxResults: WALLET_PAGINATION
		});

		// Record the capacity signal from any successful read, not only one that returned a page. An
		// empty page still carries `totalStored`, and it is the shape a cursor invalidated by eviction
		// comes back as, so dropping it leaves the tracker stale exactly as the fall-through below is
		// about to save.
		if (nonNullish(result)) {
			setEthBackendAtCapacity({ tokenId, totalStored: result.totalStored });
		}

		if (nonNullish(result) && result.transactions.length > 0) {
			const loadedBefore = (get(ethTransactionsStore)?.[tokenId] ?? []).length;

			ethTransactionsStore.append({
				tokenId,
				transactions: result.transactions.map((transaction) => ({
					data: transaction,
					certified: false
				}))
			});

			const loadedAfter = (get(ethTransactionsStore)?.[tokenId] ?? []).length;

			// The cursor is a position in the stored list, so trimming at the per-token cap shifts every
			// entry under it and the cursor stops lining up. Pages then come back full of transactions
			// we already have, which `append` dedupes away. Treat that like an empty page and fall
			// through to the explorer rather than asking the canister for the same rows again.
			if (loadedAfter > loadedBefore) {
				setEthBackendPaginationCursor({ tokenId, nextStart: result.nextStart });

				return {
					hasMore: nonNullish(result.nextStart) || nonNullish(result.oldestBlockIndex)
				};
			}
		}
	}

	// The backend has nothing more to give, so the next intersection must not ask it again.
	setEthBackendPaginationCursor({ tokenId, nextStart: undefined });

	return loadOlderFromEtherscan({
		identity,
		address,
		transactionTokenId,
		tokenId,
		networkId,
		oldestLoadedBlockNumber,
		skipSave: atCapacity
	});
};

/**
 * Fetches transactions older than what the UI currently has from Etherscan,
 * persists finalized ones in the backend, and appends them to the store. Pages that add no row to
 * the list are read on past, so a call adds rows unless the history ended or a page failed.
 * A history already read to its end is not asked again.
 *
 * @param identity - The caller's identity, used when persisting finalized transactions.
 * @param address - The user's ETH address to query Etherscan with;
 *   returns `{ hasMore: false }` when nullish.
 * @param transactionTokenId - The backend-typed token identifier used for saving.
 * @param tokenId - The frontend token identifier used to key the transactions store.
 * @param networkId - The network whose Etherscan provider will be used.
 * @param oldestLoadedBlockNumber - The lowest block number currently displayed. Without a cursor
 *   for the token, Etherscan is queried for blocks strictly below it, or from the newest block when
 *   it is `undefined`. Returns early when it is `<= 0`, as nothing is older than block 0.
 * @param skipSave - When `true`, fetched transactions are appended to the store
 *   but not persisted to the backend (e.g. storage is at capacity).
 */
const loadOlderFromEtherscan = async ({
	identity,
	address,
	transactionTokenId,
	tokenId,
	networkId,
	oldestLoadedBlockNumber,
	skipSave
}: {
	identity: NullishIdentity;
	address: OptionEthAddress;
	transactionTokenId: BackendTokenId;
	tokenId: TokenId;
	networkId: NetworkId;
	oldestLoadedBlockNumber: number | undefined;
	skipSave: boolean;
}): Promise<{ hasMore: boolean; err?: unknown }> => {
	if (isNullish(address)) {
		return { hasMore: false };
	}

	const cursor = getEtherscanHistoryCursor(tokenId);

	// Read to its end already. Asking again would read it once more: over a list with no row, the whole
	// of it from the newest block.
	if (isNullish(cursor) && isEtherscanHistoryCursorSet(tokenId)) {
		return { hasMore: false };
	}

	if (isNullish(cursor) && nonNullish(oldestLoadedBlockNumber) && oldestLoadedBlockNumber <= 0) {
		return { hasMore: false };
	}

	const from = nonNullish(cursor)
		? { cursor }
		: nonNullish(oldestLoadedBlockNumber)
			? { endBlock: oldestLoadedBlockNumber - 1 }
			: {};

	const resets = etherscanHistoryResets.get(tokenId);

	const result = await requestOlderEtherscanPage({
		address,
		tokenId,
		request: () => {
			const { transactionsPage } = etherscanProviders(networkId);

			return transactionsPage({ address, ...from });
		}
	});

	// A page that could not be fetched is not the start of the history. Reporting it as one used to
	// retire the token from the list until the page was left.
	if ('err' in result) {
		return { hasMore: false, err: result.err };
	}

	// A failed load dropped the list and forgot how far the history was read while this page was read.
	// Kept, its cursor could end the history over the empty list, where the next load then keeps none of
	// its own, or replace the one that load set. Asked again, the token pages from wherever its history
	// stands by then: `hasMore: false` would end it on the token page and in Activity.
	if (etherscanHistoryResets.get(tokenId) !== resets) {
		return { hasMore: true };
	}

	// The first load or other older pages read the newest page meanwhile and set where the history goes
	// on. This page can be of the history before rows came in, which the newer one left below its cut:
	// kept, its cursor would pass over them. Carried on from the one set instead.
	if (isNullish(cursor) && isEtherscanHistoryCursorSet(tokenId)) {
		return loadOlderFromEtherscan({
			identity,
			address,
			transactionTokenId,
			tokenId,
			networkId,
			oldestLoadedBlockNumber,
			skipSave
		});
	}

	const {
		page: { transactions: olderTransactions, cursor: nextCursor, newestBlock }
	} = result;

	// Read from the newest page, which a list the cache wrote empty lets older pages do before the
	// first load: the first load then starts above that page's newest block. Reading the newest page
	// again instead, it would keep only the rows above its cut, and set no cursor below it.
	if (
		isNullish(cursor) &&
		isNullish(oldestLoadedBlockNumber) &&
		isNullish(getEtherscanHistoryNewestBlock(tokenId))
	) {
		setEtherscanHistoryNewestBlock({ tokenId, newestBlock: newestBlock ?? 0 });
	}

	setEtherscanHistoryCursor({ tokenId, cursor: nextCursor });

	// Only the end of the cursor is the end of the history: a page can hold no row the list shows
	// while the lists go on, for instance past rows that all failed.
	const hasMore = nonNullish(nextCursor);

	const rows = get(ethTransactionsStore)?.[tokenId] ?? [];

	const held = new Set(rows.filter(isEthHistoryRow).map(({ data: { hash } }) => hash));

	const sent = new Set(
		rows.filter((row) => !isEthHistoryRow(row)).map(({ data: { hash } }) => hash)
	);

	const fresh = olderTransactions.filter(({ hash }) => !held.has(hash));

	if (fresh.length > 0) {
		// The history's row replaces the one the send flow added, which `append` would keep as a row the
		// list holds.
		const replaced = fresh.filter(({ hash }) => sent.has(hash)).map(({ hash }) => hash);

		if (replaced.length > 0) {
			ethTransactionsStore.cleanUp({ tokenId, transactionIds: replaced });
		}

		ethTransactionsStore.append({
			tokenId,
			transactions: fresh.map((transaction) => ({ data: transaction, certified: false }))
		});

		if (!skipSave) {
			// Not awaited: the page is already on screen, and a save the canister's rate limit refuses
			// waits out the limit's window before it is sent again, which would hold the next page.
			saveOlderEtherscanPage({
				identity,
				transactionTokenId,
				networkId,
				transactions: olderTransactions
			}).catch(() => {
				// We silently ignore the saving errors since it is just useful for the next time, and not necessary for the user experience
			});
		}
	}

	// Such a page is read on past in the same call, until one adds a row, the history ends or a page
	// fails: the Activity list tells whether a round moved on by the rows it added. A page of rows the
	// list already holds adds none either, for instance below rows the cache wrote right after the
	// first load kept its cursor, nor does one that only replaces rows the send flow added. Every page
	// moves the cursor on, so this ends.
	if (fresh.every(({ hash }) => sent.has(hash))) {
		return hasMore
			? await loadOlderFromEtherscan({
					identity,
					address,
					transactionTokenId,
					tokenId,
					networkId,
					oldestLoadedBlockNumber,
					skipSave
				})
			: { hasMore };
	}

	return { hasMore };
};

const saveOlderEtherscanPage = async ({
	identity,
	transactionTokenId,
	networkId,
	transactions
}: {
	identity: NullishIdentity;
	transactionTokenId: BackendTokenId;
	networkId: NetworkId;
	transactions: Transaction[];
}): Promise<void> => {
	const { getBlockNumber } = infuraProviders(networkId);

	const latestBlockNumber = await getBlockNumber();

	await saveEthFinalizedTransactions({
		identity,
		tokenId: transactionTokenId,
		transactions,
		currentBlockNumber: latestBlockNumber
	});
};
