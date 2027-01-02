import type { UserTransaction } from '$declarations/backend/backend.did';
import { ETHEREUM_NETWORK, ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { ETHEREUM_TOKEN, ETHEREUM_TOKEN_ID } from '$env/tokens/tokens.eth.env';
import {
	ETH_OLDER_PAGE_RETRY_BASE_DELAY,
	ETH_OLDER_PAGE_RETRY_MAX_DELAY
} from '$eth/constants/eth.constants';
import type { EtherscanProvider } from '$eth/providers/etherscan.providers';
import * as etherscanProvidersModule from '$eth/providers/etherscan.providers';
import type { InfuraProvider } from '$eth/providers/infura.providers';
import * as infuraProvidersModule from '$eth/providers/infura.providers';
import {
	loadEthereumTransactions,
	loadNextEthTransactionsByOldest
} from '$eth/services/eth-transactions.services';
import {
	getEthBackendPaginationCursor,
	getEtherscanHistoryCursor,
	getEtherscanHistoryNewestBlock,
	isEthBackendAtCapacity,
	isEtherscanHistoryCursorSet,
	loadEthUserTransactions,
	loadNextEthUserTransactions,
	requestOlderEtherscanPage,
	resetEtherscanHistory,
	resetEtherscanOlderPageBackOff,
	saveEthFinalizedTransactions,
	setEthBackendAtCapacity,
	setEthBackendPaginationCursor,
	setEtherscanHistoryCursor,
	setEtherscanHistoryNewestBlock
} from '$eth/services/eth-user-transactions.services';
import {
	ethTransactionsStore,
	type EthCertifiedTransaction
} from '$eth/stores/eth-transactions.store';
import type {
	EtherscanHistoryCursor,
	EtherscanProviderInternalTransaction,
	EtherscanProviderTransaction
} from '$eth/types/etherscan-transaction';
import { mapUserTransactionToTransaction } from '$eth/utils/user-transactions.utils';
import { ZERO } from '$lib/constants/app.constants';
import { MAX_USER_TRANSACTIONS_PER_TOKEN } from '$lib/constants/user-transactions.constants';
import { ethAddressStore } from '$lib/stores/address.store';
import type { GetUserTransactionsResponse } from '$lib/types/api';
import type { TokenId } from '$lib/types/token';
import type { Transaction } from '$lib/types/transaction';
import { parseTokenId } from '$lib/validation/token.validation';
import { createMockEthTransactions } from '$tests/mocks/eth-transactions.mock';
import { mockEthAddress, mockEthAddress2 } from '$tests/mocks/eth.mock';
import {
	createMockEtherscanInternalTransactions,
	createMockEtherscanTransactions
} from '$tests/mocks/etherscan.mock';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import { createMockBackendUserTransaction } from '$tests/mocks/user-transactions.mock';
import { isNullish, nonNullish } from '@dfinity/utils';
import { EtherscanProvider as EtherscanProviderLib, Network } from 'ethers/providers';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock('$lib/api/backend.api', () => ({
	getUserTransactions: vi.fn(),
	saveUserTransactions: vi.fn()
}));

vi.mock('$eth/providers/etherscan.providers', () => ({
	etherscanProviders: vi.fn()
}));

vi.mock('$eth/providers/infura.providers', () => ({
	infuraProviders: vi.fn()
}));

let mockGetUserTransactions: MockInstance;
let mockSaveUserTransactions: MockInstance;

const mockBackendTokenId = { EvmNative: 1n };
const mockNetworkId = ETHEREUM_NETWORK_ID;
const mockTokenId = ETHEREUM_TOKEN_ID;

const makeTx = ({
	hash,
	blockNumber,
	timestamp
}: {
	hash: string;
	blockNumber: number;
	timestamp?: number;
}): Transaction => ({
	hash,
	blockNumber,
	timestamp: timestamp ?? blockNumber * 10,
	from: mockEthAddress,
	to: '0xrecipient',
	nonce: 1,
	value: 1000n,
	chainId: 1n,
	gasLimit: 21000n,
	gasPrice: 20_000_000_000n,
	gasUsed: 21000n,
	data: ''
});

const makeBackendResponse = ({
	overrides = {}
}: {
	overrides?: Partial<GetUserTransactionsResponse>;
} = {}): GetUserTransactionsResponse => ({
	transactions: [],
	totalStored: ZERO,
	...overrides
});

const MOCK_LATEST_BLOCK_NUMBER = 1000;

// What a page leaves while Etherscan's lists go on; the numbers only have to be its own.
const mockHistoryCursor: EtherscanHistoryCursor = {
	endBlocks: { txlist: 10, txlistinternal: 12 },
	pending: []
};

describe('eth-user-transactions.services', () => {
	let etherscanProvidersSpy: MockInstance;
	let infuraProvidersSpy: MockInstance;
	let mockTransactionsPage: MockInstance;
	let mockGetBlockNumber: MockInstance;

	beforeEach(async () => {
		vi.clearAllMocks();

		ethTransactionsStore.reinitialize();

		resetEtherscanOlderPageBackOff();

		resetEtherscanHistory(mockTokenId);

		const backendApi = await import('$lib/api/backend.api');
		mockGetUserTransactions = vi.mocked(backendApi.getUserTransactions);
		mockSaveUserTransactions = vi.mocked(backendApi.saveUserTransactions);

		mockTransactionsPage = vi.fn().mockResolvedValue({ transactions: [] });
		etherscanProvidersSpy = vi.spyOn(etherscanProvidersModule, 'etherscanProviders');
		etherscanProvidersSpy.mockReturnValue({
			transactionsPage: mockTransactionsPage
		} as unknown as EtherscanProvider);

		mockGetBlockNumber = vi.fn().mockResolvedValue(MOCK_LATEST_BLOCK_NUMBER);
		infuraProvidersSpy = vi.spyOn(infuraProvidersModule, 'infuraProviders');
		infuraProvidersSpy.mockReturnValue({
			getBlockNumber: mockGetBlockNumber
		} as unknown as InfuraProvider);
	});

	describe('loadEthUserTransactions', () => {
		it('returns undefined when identity is missing', async () => {
			const result = await loadEthUserTransactions({ identity: null, tokenId: mockBackendTokenId });

			expect(result).toBeUndefined();
			expect(mockGetUserTransactions).not.toHaveBeenCalled();
		});

		it('returns mapped transactions with block index boundaries', async () => {
			mockGetUserTransactions.mockResolvedValue(
				makeBackendResponse({
					overrides: {
						transactions: [
							createMockBackendUserTransaction({
								hash: '0xhash3',
								blockIndex: 300n,
								timestamp: 3000n
							}),
							createMockBackendUserTransaction({
								hash: '0xhash2',
								blockIndex: 200n,
								timestamp: 2000n
							}),
							createMockBackendUserTransaction({
								hash: '0xhash1',
								blockIndex: 100n,
								timestamp: 1000n
							})
						],
						newestBlockIndex: 300n,
						oldestBlockIndex: 100n,
						totalStored: 3n
					}
				})
			);

			const result = await loadEthUserTransactions({
				identity: mockIdentity,
				tokenId: mockBackendTokenId
			});

			expect(result).toBeDefined();

			if (result === undefined) {
				return;
			}

			expect(result.transactions).toHaveLength(3);
			expect(result.newestBlockIndex).toBe(300n);
			expect(result.oldestBlockIndex).toBe(100n);
			expect(result.totalStored).toBe(3n);
			expect(result.nextStart).toBeUndefined();
		});

		it('returns empty result for empty backend', async () => {
			mockGetUserTransactions.mockResolvedValue(makeBackendResponse());

			const result = await loadEthUserTransactions({
				identity: mockIdentity,
				tokenId: mockBackendTokenId
			});

			expect(result).toBeDefined();

			if (result === undefined) {
				return;
			}

			expect(result.transactions).toHaveLength(0);
			expect(result.newestBlockIndex).toBeUndefined();
			expect(result.oldestBlockIndex).toBeUndefined();
			expect(result.totalStored).toBe(ZERO);
		});

		it('returns undefined on backend error', async () => {
			mockGetUserTransactions.mockRejectedValue(new Error('canister error'));

			const result = await loadEthUserTransactions({
				identity: mockIdentity,
				tokenId: mockBackendTokenId
			});

			expect(result).toBeUndefined();
		});
	});

	describe('capacity tracking', () => {
		beforeEach(() => {
			setEthBackendAtCapacity({ tokenId: mockTokenId, totalStored: undefined });
		});

		it('should not flag a token below the cap', () => {
			setEthBackendAtCapacity({
				tokenId: mockTokenId,
				totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN - 1)
			});

			expect(isEthBackendAtCapacity(mockTokenId)).toBeFalsy();
		});

		it('should flag a token at the cap', () => {
			setEthBackendAtCapacity({
				tokenId: mockTokenId,
				totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN)
			});

			expect(isEthBackendAtCapacity(mockTokenId)).toBeTruthy();
		});

		it('should clear the flag once the token drops back below the cap', () => {
			setEthBackendAtCapacity({
				tokenId: mockTokenId,
				totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN)
			});
			setEthBackendAtCapacity({ tokenId: mockTokenId, totalStored: 10n });

			expect(isEthBackendAtCapacity(mockTokenId)).toBeFalsy();
		});

		it('should clear the flag when the backend said nothing about it', () => {
			setEthBackendAtCapacity({
				tokenId: mockTokenId,
				totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN)
			});
			setEthBackendAtCapacity({ tokenId: mockTokenId, totalStored: undefined });

			expect(isEthBackendAtCapacity(mockTokenId)).toBeFalsy();
		});
	});

	describe('loadNextEthUserTransactions', () => {
		// The read cursor is a position in the stored list, so a trim at the per-token cap shifts every
		// entry under it and pages start repeating rows we already hold. Asking again would spin.
		it('should fall through to Etherscan when a cursor page repeats rows we already hold', async () => {
			const stored = createMockBackendUserTransaction({
				hash: '0xstored',
				blockIndex: 50n,
				timestamp: 500n
			});

			// Already in the store, so `append` will dedupe the page away.
			ethTransactionsStore.append({
				tokenId: mockTokenId,
				transactions: [{ data: mapUserTransactionToTransaction(stored), certified: false }]
			});

			setEthBackendPaginationCursor({ tokenId: mockTokenId, nextStart: 42n });

			mockGetUserTransactions.mockResolvedValue(
				makeBackendResponse({ overrides: { transactions: [stored], nextStart: 32n } })
			);

			mockTransactionsPage.mockResolvedValue({
				transactions: [makeTx({ hash: '0xolder', blockNumber: 20 })],
				cursor: mockHistoryCursor
			});

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 42n,
				oldestLoadedBlockNumber: 60
			});

			expect(hasMore).toBeTruthy();
			expect(mockTransactionsPage).toHaveBeenCalledOnce();

			// The cursor is cleared, so the next intersection does not ask the canister again.
			expect(getEthBackendPaginationCursor(mockTokenId)).toBeUndefined();
		});

		// An empty page is the shape a cursor invalidated by eviction comes back as, and eviction only
		// happens because the token is at capacity. Dropping `totalStored` there re-enabled the very
		// saves this branch exists to skip.
		it('should record the capacity signal even when the cursor page comes back empty', async () => {
			setEthBackendAtCapacity({ tokenId: mockTokenId, totalStored: undefined });
			setEthBackendPaginationCursor({ tokenId: mockTokenId, nextStart: 5n });

			mockGetUserTransactions.mockResolvedValue(
				makeBackendResponse({
					overrides: {
						transactions: [],
						totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN)
					}
				})
			);

			await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 5n,
				oldestLoadedBlockNumber: 100
			});

			expect(isEthBackendAtCapacity(mockTokenId)).toBeTruthy();
		});

		// Case 1: Fresh user — backend empty, Etherscan has no older data. With nothing on screen and no
		// cursor yet, the newest page is where the history starts.
		it('returns hasMore false when backend is empty and Etherscan has nothing older', async () => {
			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: undefined
			});

			expect(hasMore).toBeFalsy();
			expect(mockTransactionsPage).toHaveBeenCalledExactlyOnceWith({ address: mockEthAddress });
		});

		// Case 2: Paginating through backend — more pages available
		it('paginates through backend when cursor is defined', async () => {
			mockGetUserTransactions.mockResolvedValue(
				makeBackendResponse({
					overrides: {
						transactions: [
							createMockBackendUserTransaction({
								hash: '0xhash2',
								blockIndex: 200n,
								timestamp: 2000n
							}),
							createMockBackendUserTransaction({
								hash: '0xhash1',
								blockIndex: 100n,
								timestamp: 1000n
							})
						],
						newestBlockIndex: 500n,
						oldestBlockIndex: 50n,
						totalStored: 300n,
						nextStart: 100n
					}
				})
			);

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 200n,
				oldestLoadedBlockNumber: 300
			});

			expect(hasMore).toBeTruthy();
			expect(mockGetUserTransactions).toHaveBeenCalledOnce();
			expect(mockTransactionsPage).not.toHaveBeenCalled();

			const store = get(ethTransactionsStore);

			expect(store?.[mockTokenId]).toHaveLength(2);
		});

		// Case 2b: Last backend page — nextStart is None but oldestBlockIndex exists
		it('signals hasMore when backend exhausted but Etherscan may have older', async () => {
			mockGetUserTransactions.mockResolvedValue(
				makeBackendResponse({
					overrides: {
						transactions: [
							createMockBackendUserTransaction({
								hash: '0xhash1',
								blockIndex: 100n,
								timestamp: 1000n
							})
						],
						newestBlockIndex: 500n,
						oldestBlockIndex: 100n,
						totalStored: 50n
					}
				})
			);

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 1n,
				oldestLoadedBlockNumber: 200
			});

			// nextStart is None but oldestBlockIndex is defined → Etherscan may have older
			expect(hasMore).toBeTruthy();
		});

		// Case 3: Backend exhausted, falls back to Etherscan for older data
		it('falls back to Etherscan when cursor is undefined and older data exists', async () => {
			const olderTxs = [
				makeTx({ hash: '0xold2', blockNumber: 90 }),
				makeTx({ hash: '0xold1', blockNumber: 80 })
			];
			mockTransactionsPage.mockResolvedValue({ transactions: olderTxs, cursor: mockHistoryCursor });
			mockSaveUserTransactions.mockResolvedValue(undefined);

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100,
				beAtCapacity: false
			});

			expect(hasMore).toBeTruthy();
			expect(mockTransactionsPage).toHaveBeenCalledWith({
				address: mockEthAddress,
				endBlock: 99
			});

			const store = get(ethTransactionsStore);

			expect(store?.[mockTokenId]).toHaveLength(2);
		});

		// Case 4: Etherscan returns empty — reached the beginning of history
		it('returns hasMore false when Etherscan has no older transactions', async () => {
			mockTransactionsPage.mockResolvedValue({ transactions: [] });

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 50
			});

			expect(hasMore).toBeFalsy();
			expect(mockTransactionsPage).toHaveBeenCalledWith({
				address: mockEthAddress,
				endBlock: 49
			});
		});

		// Case 5: Backend at capacity — skips saving older Etherscan data
		it('skips saving to backend when beAtCapacity is true', async () => {
			const olderTxs = [makeTx({ hash: '0xold1', blockNumber: 80 })];
			mockTransactionsPage.mockResolvedValue({ transactions: olderTxs, cursor: mockHistoryCursor });

			await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100,
				beAtCapacity: true
			});

			expect(mockSaveUserTransactions).not.toHaveBeenCalled();
		});

		// Case 5b: Backend NOT at capacity — saves older Etherscan data
		it('saves older transactions to backend when not at capacity', async () => {
			const olderTxs = [makeTx({ hash: '0xold1', blockNumber: 80, timestamp: 800 })];
			mockTransactionsPage.mockResolvedValue({ transactions: olderTxs, cursor: mockHistoryCursor });
			mockSaveUserTransactions.mockResolvedValue(undefined);

			await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100,
				beAtCapacity: false
			});

			expect(mockTransactionsPage).toHaveBeenCalledOnce();
			expect(mockGetBlockNumber).toHaveBeenCalledOnce();
			expect(mockSaveUserTransactions).toHaveBeenCalledOnce();
		});

		describe('when the canister refuses the save for its rate limit', () => {
			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('resolves the page while the save waits for the limit window', async () => {
				mockTransactionsPage.mockResolvedValue({
					transactions: [makeTx({ hash: '0xold1', blockNumber: 80, timestamp: 800 })],
					cursor: mockHistoryCursor
				});
				mockSaveUserTransactions
					.mockRejectedValueOnce({
						RateLimited: { max_calls: 30, window_ns: 60_000_000_000n, caller: mockPrincipal }
					})
					.mockResolvedValue(undefined);

				const { hasMore } = await loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: mockTokenId,
					networkId: mockNetworkId,
					cursor: undefined,
					oldestLoadedBlockNumber: 100,
					beAtCapacity: false
				});

				expect(hasMore).toBeTruthy();

				await vi.waitFor(() => expect(mockSaveUserTransactions).toHaveBeenCalledOnce());

				await vi.advanceTimersByTimeAsync(60_000);

				expect(mockSaveUserTransactions).toHaveBeenCalledTimes(2);
			});
		});

		it('resolves the page when the save in the background fails', async () => {
			mockTransactionsPage.mockResolvedValue({
				transactions: [makeTx({ hash: '0xold1', blockNumber: 80, timestamp: 800 })],
				cursor: mockHistoryCursor
			});
			mockGetBlockNumber.mockRejectedValue(new Error('Chain tip unavailable'));

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100,
				beAtCapacity: false
			});

			expect(hasMore).toBeTruthy();

			await vi.waitFor(() => expect(mockGetBlockNumber).toHaveBeenCalledOnce());

			expect(mockSaveUserTransactions).not.toHaveBeenCalled();
		});

		// Case 6: oldestLoadedBlockNumber is 0 — no older history possible
		it('returns hasMore false when oldestLoadedBlockNumber is 0', async () => {
			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 0
			});

			expect(hasMore).toBeFalsy();
			expect(mockTransactionsPage).not.toHaveBeenCalled();
		});

		// Case 7: No address — short-circuits
		it('returns hasMore false when address is nullish', async () => {
			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: undefined,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100
			});

			expect(hasMore).toBeFalsy();
			expect(mockTransactionsPage).not.toHaveBeenCalled();
		});

		// Case 8: Etherscan error. Not the start of the history, so it has to be told apart from one.
		it('returns the error when Etherscan call fails', async () => {
			const mockError = new Error('Etherscan rate limit');
			mockTransactionsPage.mockRejectedValue(mockError);

			const result = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100
			});

			expect(result).toEqual({ hasMore: false, err: mockError });
		});

		it('does not ask Etherscan again while backing off from a failed page', async () => {
			const mockError = new Error('Etherscan rate limit');
			mockTransactionsPage.mockRejectedValue(mockError);

			const params = {
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100
			};

			await loadNextEthUserTransactions(params);

			const result = await loadNextEthUserTransactions(params);

			expect(result).toEqual({ hasMore: false, err: mockError });
			expect(mockTransactionsPage).toHaveBeenCalledOnce();
		});

		// Case 9: Backend returns empty on cursor — falls through to Etherscan
		it('falls to Etherscan when backend returns empty for a cursor', async () => {
			mockGetUserTransactions.mockResolvedValue(makeBackendResponse());

			const olderTxs = [makeTx({ hash: '0xold1', blockNumber: 80 })];
			mockTransactionsPage.mockResolvedValue({ transactions: olderTxs, cursor: mockHistoryCursor });

			const { hasMore } = await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 5n,
				oldestLoadedBlockNumber: 100
			});

			expect(hasMore).toBeTruthy();
			expect(mockGetUserTransactions).toHaveBeenCalledOnce();
			expect(mockTransactionsPage).toHaveBeenCalledWith({
				address: mockEthAddress,
				endBlock: 99
			});
		});

		// Case 10: Appending Etherscan results deduplicates against store
		it('appends Etherscan results without duplicating existing store entries', async () => {
			const existingTx = makeTx({ hash: '0xexisting', blockNumber: 100 });
			ethTransactionsStore.set({
				tokenId: mockTokenId,
				transactions: [{ data: existingTx, certified: false }]
			});

			const olderTxs = [
				makeTx({ hash: '0xexisting', blockNumber: 100 }),
				makeTx({ hash: '0xnew', blockNumber: 90 })
			];
			mockTransactionsPage.mockResolvedValue({ transactions: olderTxs, cursor: mockHistoryCursor });

			await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 110,
				beAtCapacity: true
			});

			const store = get(ethTransactionsStore);

			// The store's append method deduplicates by hash
			expect(store?.[mockTokenId]).toHaveLength(2);
		});

		describe('with a cursor of its own for Etherscan', () => {
			const params = {
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: undefined,
				oldestLoadedBlockNumber: 100,
				beAtCapacity: true
			};

			it('should keep the cursor of the page it read', async () => {
				mockTransactionsPage.mockResolvedValue({
					transactions: [makeTx({ hash: '0xolder', blockNumber: 20 })],
					cursor: mockHistoryCursor
				});

				await loadNextEthUserTransactions(params);

				expect(getEtherscanHistoryCursor(mockTokenId)).toEqual(mockHistoryCursor);
			});

			it('should carry on from that cursor rather than from the oldest row on screen', async () => {
				setEtherscanHistoryCursor({ tokenId: mockTokenId, cursor: mockHistoryCursor });

				await loadNextEthUserTransactions(params);

				expect(mockTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress,
					cursor: mockHistoryCursor
				});
			});

			// The Activity list tells whether a round moved on by the rows it added, so a page that brought
			// none is read on past in the same call.
			it('should read on past a page that brought no row until one does', async () => {
				const nextCursor: EtherscanHistoryCursor = {
					endBlocks: { txlist: 5, txlistinternal: 8 },
					pending: []
				};

				mockTransactionsPage
					.mockResolvedValueOnce({ transactions: [], cursor: mockHistoryCursor })
					.mockResolvedValueOnce({
						transactions: [makeTx({ hash: '0xolder', blockNumber: 7 })],
						cursor: nextCursor
					});

				const { hasMore } = await loadNextEthUserTransactions(params);

				expect(hasMore).toBeTruthy();

				expect(mockTransactionsPage).toHaveBeenCalledTimes(2);
				expect(mockTransactionsPage).toHaveBeenNthCalledWith(2, {
					address: mockEthAddress,
					cursor: mockHistoryCursor
				});

				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data: { hash } }) => hash)).toEqual(
					['0xolder']
				);
				expect(getEtherscanHistoryCursor(mockTokenId)).toEqual(nextCursor);
			});

			// The cache can write rows right after the first load kept its cursor, below that cursor.
			it('should read on past a page whose rows the list already holds', async () => {
				ethTransactionsStore.set({
					tokenId: mockTokenId,
					transactions: [{ data: makeTx({ hash: '0xheld', blockNumber: 30 }), certified: false }]
				});

				const nextCursor: EtherscanHistoryCursor = {
					endBlocks: { txlist: 5, txlistinternal: 8 },
					pending: []
				};

				mockTransactionsPage
					.mockResolvedValueOnce({
						transactions: [makeTx({ hash: '0xheld', blockNumber: 30 })],
						cursor: mockHistoryCursor
					})
					.mockResolvedValueOnce({
						transactions: [makeTx({ hash: '0xolder', blockNumber: 7 })],
						cursor: nextCursor
					});

				const { hasMore } = await loadNextEthUserTransactions(params);

				expect(hasMore).toBeTruthy();

				expect(mockTransactionsPage).toHaveBeenCalledTimes(2);
				expect(mockTransactionsPage).toHaveBeenNthCalledWith(2, {
					address: mockEthAddress,
					cursor: mockHistoryCursor
				});

				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data: { hash } }) => hash)).toEqual(
					['0xheld', '0xolder']
				);
			});

			it('should end the history with the rows of the page that ran the cursor out', async () => {
				setEtherscanHistoryCursor({ tokenId: mockTokenId, cursor: mockHistoryCursor });

				mockTransactionsPage.mockResolvedValue({
					transactions: [makeTx({ hash: '0xlast', blockNumber: 5 })]
				});

				const { hasMore } = await loadNextEthUserTransactions(params);

				expect(hasMore).toBeFalsy();
				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data: { hash } }) => hash)).toEqual(
					['0xlast']
				);
				expect(getEtherscanHistoryCursor(mockTokenId)).toBeUndefined();
			});

			// Asking again would read it once more: over a list with no row, the whole of it from the
			// newest block, each time the list is opened.
			it('should not ask Etherscan again for a history read to its end', async () => {
				setEtherscanHistoryCursor({ tokenId: mockTokenId, cursor: undefined });

				const { hasMore } = await loadNextEthUserTransactions({
					...params,
					oldestLoadedBlockNumber: undefined
				});

				expect(hasMore).toBeFalsy();
				expect(mockTransactionsPage).not.toHaveBeenCalled();
			});

			// The first load starts above it, rather than reading the newest page again.
			it('should keep the newest block of a history it reads from the newest page', async () => {
				mockTransactionsPage.mockResolvedValue({ transactions: [], newestBlock: 120 });

				await loadNextEthUserTransactions({ ...params, oldestLoadedBlockNumber: undefined });

				expect(getEtherscanHistoryNewestBlock(mockTokenId)).toBe(120);
			});

			it('should keep block 0 as the newest of a history that held no row', async () => {
				await loadNextEthUserTransactions({ ...params, oldestLoadedBlockNumber: undefined });

				expect(getEtherscanHistoryNewestBlock(mockTokenId)).toBe(0);
			});

			it('should keep no newest block when it reads below the rows on screen', async () => {
				mockTransactionsPage.mockResolvedValue({ transactions: [], newestBlock: 99 });

				await loadNextEthUserTransactions(params);

				expect(getEtherscanHistoryNewestBlock(mockTokenId)).toBeUndefined();
			});

			it('should leave the cursor where it was when a page fails', async () => {
				setEtherscanHistoryCursor({ tokenId: mockTokenId, cursor: mockHistoryCursor });

				mockTransactionsPage.mockRejectedValue(new Error('Etherscan down'));

				await loadNextEthUserTransactions(params);

				expect(getEtherscanHistoryCursor(mockTokenId)).toEqual(mockHistoryCursor);
			});
		});

		// The real provider over answers served the way Etherscan serves them: each list newest first,
		// from `endblock` down, cut off after a fixed number of rows. Etherscan cuts at 10,000; three
		// show the same here.
		describe('over the two lists Etherscan keeps', () => {
			const CUT = 3;

			let libFetch: typeof EtherscanProviderLib.prototype.fetch;

			const normalRow = ({
				block,
				failed = false
			}: {
				block: number;
				failed?: boolean;
			}): EtherscanProviderTransaction => ({
				...createMockEtherscanTransactions(1)[0],
				blockNumber: `${block}`,
				hash: `0xnormal-${block}`,
				...(failed && { isError: '1', txreceipt_status: '0' })
			});

			const internalRow = ({
				block,
				failed = false
			}: {
				block: number;
				failed?: boolean;
			}): EtherscanProviderInternalTransaction => ({
				...createMockEtherscanInternalTransactions(1)[0],
				blockNumber: `${block}`,
				hash: `0xinternal-${block}`,
				...(failed && { isError: '1' })
			});

			// As the send flow adds its row, with a `pendingTimestamp`: here already mined, so with its block.
			const sentRow = ({ block }: { block: number }): EthCertifiedTransaction => ({
				data: {
					...createMockEthTransactions(1)[0],
					hash: `0xnormal-${block}`,
					blockNumber: block,
					pendingTimestamp: Date.now()
				},
				certified: false
			});

			const serveLists = ({
				normal,
				internal
			}: {
				normal: EtherscanProviderTransaction[];
				internal: EtherscanProviderInternalTransaction[];
			}) => {
				vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
					// eslint-disable-next-line local-rules/prefer-object-params
					(
						_module: string,
						{
							action,
							startblock,
							endblock
						}: { action: string; startblock?: number; endblock?: number }
					) => {
						const rows: { blockNumber: string }[] =
							action === 'txlist' ? normal : action === 'txlistinternal' ? internal : [];

						return Promise.resolve(
							rows
								.filter(
									({ blockNumber }) =>
										(isNullish(startblock) || Number(blockNumber) >= startblock) &&
										(isNullish(endblock) || Number(blockNumber) <= endblock)
								)
								.slice(0, CUT)
						);
					}
				);
			};

			const loadedHashes = (tokenId: TokenId): Transaction['hash'][] =>
				(get(ethTransactionsStore)?.[tokenId] ?? []).map(({ data: { hash } }) => hash).toSorted();

			const sentRowsLeft = (tokenId: TokenId): Transaction['hash'][] =>
				(get(ethTransactionsStore)?.[tokenId] ?? [])
					.filter(({ data: { pendingTimestamp } }) => nonNullish(pendingTimestamp))
					.map(({ data: { hash } }) => hash);

			beforeEach(async () => {
				libFetch = vi.mocked(EtherscanProviderLib).prototype.fetch;

				const { EtherscanProvider: RealEtherscanProvider } = await vi.importActual<
					typeof etherscanProvidersModule
				>('$eth/providers/etherscan.providers');

				etherscanProvidersSpy.mockReturnValue(
					new RealEtherscanProvider(
						new Network(ETHEREUM_NETWORK.name, ETHEREUM_NETWORK.chainId),
						ETHEREUM_NETWORK.chainId
					)
				);

				mockGetUserTransactions.mockResolvedValue(makeBackendResponse());
				mockSaveUserTransactions.mockResolvedValue(undefined);
			});

			afterEach(() => {
				vi.mocked(EtherscanProviderLib).prototype.fetch = libFetch;
			});

			// Measured for WETH over blocks 20,000,000 to 20,020,000 on 2026-12-03: the normal list
			// reached back 10,587 blocks and the internal list only 318.
			it('should load the rows a list cut off did not return while the other one reached further back', async () => {
				const tokenId = parseTokenId('EthHistoryCutOffList');

				const normal = [100, 50, 10].map((block) => normalRow({ block }));
				const internal = [99, 98, 97, 96, 95].map((block) => internalRow({ block }));

				serveLists({ normal, internal });

				ethTransactionsStore.set({
					tokenId,
					transactions: [{ data: makeTx({ hash: '0xhead', blockNumber: 101 }), certified: false }]
				});

				// As a list does that is scrolled to its end: each page asked below the oldest row on screen.
				const scrollToTheEnd = async (pages = 0): Promise<void> => {
					const blocks = (get(ethTransactionsStore)?.[tokenId] ?? [])
						.map(({ data: { blockNumber } }) => blockNumber)
						.filter(nonNullish);

					const { hasMore } = await loadNextEthUserTransactions({
						identity: mockIdentity,
						address: mockEthAddress,
						transactionTokenId: mockBackendTokenId,
						tokenId,
						networkId: mockNetworkId,
						cursor: getEthBackendPaginationCursor(tokenId),
						oldestLoadedBlockNumber: Math.min(...blocks),
						beAtCapacity: true
					});

					if (hasMore && pages < 20) {
						await scrollToTheEnd(pages + 1);
					}
				};

				await scrollToTheEnd();

				expect(loadedHashes(tokenId)).toEqual(
					[
						'0xhead',
						...normal.map(({ hash }) => hash),
						...internal.map(({ hash }) => hash)
					].toSorted()
				);
			});

			it('should load older rows when the newest page held only transactions that failed', async () => {
				serveLists({
					normal: [],
					internal: [
						...[100, 99, 98].map((block) => internalRow({ block, failed: true })),
						internalRow({ block: 50 })
					]
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				// The first load reads on to the first page that holds a row.
				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-50']);

				const signalEnd = vi.fn();

				// As the Activity list does once its end comes into view: pages until the token is done.
				const pageToTheEnd = async (pages = 0): Promise<void> => {
					const { success } = await loadNextEthTransactionsByOldest({
						token: ETHEREUM_TOKEN,
						identity: mockIdentity,
						signalEnd
					});

					if (success && pages < 20) {
						await pageToTheEnd(pages + 1);
					}
				};

				await pageToTheEnd();

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-50']);
				expect(signalEnd).toHaveBeenCalledOnce();
			});

			// An address none of whose transactions succeeded: the first load reads its history to the end.
			it('should not read the history again once it ended with no row', async () => {
				serveLists({
					normal: [],
					internal: [100, 99, 98, 97].map((block) => internalRow({ block, failed: true }))
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([]);

				const { fetch } = vi.mocked(EtherscanProviderLib).prototype;
				const requests = vi.mocked(fetch).mock.calls.length;

				// As the token page does over an empty list.
				const { hasMore } = await loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: ETHEREUM_TOKEN_ID,
					networkId: ETHEREUM_NETWORK_ID,
					cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
					oldestLoadedBlockNumber: undefined,
					beAtCapacity: true
				});

				expect(hasMore).toBeFalsy();
				expect(fetch).toHaveBeenCalledTimes(requests);
			});

			// Every address has a list with no row before its first successful transaction, a new one too.
			// Rows that come in later can sit below the cut of the newest page: a list holding one row near
			// the top asks below it next.
			describe('once the history ended with no row', () => {
				const failed = normalRow({ block: 90, failed: true });

				const load = () =>
					loadEthereumTransactions({
						identity: mockIdentity,
						networkId: ETHEREUM_NETWORK_ID,
						tokenId: ETHEREUM_TOKEN_ID,
						chainId: ETHEREUM_NETWORK.chainId,
						standard: ETHEREUM_TOKEN.standard
					});

				beforeEach(async () => {
					serveLists({ normal: [failed], internal: [] });

					ethAddressStore.set({ data: mockEthAddress, certified: false });

					await load();
				});

				it('should load rows of both lists that come in later', async () => {
					serveLists({
						normal: [normalRow({ block: 99 }), failed],
						internal: [internalRow({ block: 100 })]
					});

					await load();

					expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-100', '0xnormal-99']);
				});

				it('should load a successful row that comes in below a failed one of the other list', async () => {
					serveLists({
						normal: [normalRow({ block: 105 }), failed],
						internal: [internalRow({ block: 106, failed: true })]
					});

					await load();

					expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xnormal-105']);
				});
			});

			// Over a list the cache wrote empty, the token page can read the history to its end before the
			// first load, which then must not read the newest page again: it would keep only the rows above
			// its cut, here a failed internal row at 100 above a new successful one at 99.
			it('should load rows that come in after older pages read the history first', async () => {
				const failed = normalRow({ block: 90, failed: true });

				serveLists({ normal: [failed], internal: [] });

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

				// As the token page does over the empty list.
				const { hasMore } = await loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: ETHEREUM_TOKEN_ID,
					networkId: ETHEREUM_NETWORK_ID,
					cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
					oldestLoadedBlockNumber: undefined,
					beAtCapacity: true
				});

				expect(hasMore).toBeFalsy();

				serveLists({
					normal: [normalRow({ block: 99 }), failed],
					internal: [internalRow({ block: 100, failed: true })]
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xnormal-99']);
			});

			// Over a list the cache restored empty, the token page can read the history to its end while the
			// first load waits for its newest page. Rows that came in between the two reads, below the cut of
			// the first load's page, are read by neither: here a new normal row at 99 below a new internal one
			// at 100.
			it('should load the rows below the cut of the first page when older pages read the history to its end meanwhile', async () => {
				const failed = normalRow({ block: 90, failed: true });

				serveLists({ normal: [failed], internal: [] });

				const servedBefore = vi.mocked(EtherscanProviderLib).prototype.fetch;

				serveLists({
					normal: [normalRow({ block: 99 }), failed],
					internal: [internalRow({ block: 100 })]
				});

				const servedAfter = vi.mocked(EtherscanProviderLib).prototype.fetch;

				let rowsCameIn = false;
				let requests = 0;
				let answerFirstLoad = () => {};

				const firstLoadAnswered = new Promise<void>((resolve) => {
					answerFirstLoad = resolve;
				});

				// The first load's two requests are answered once the rows came in, the others straight away.
				vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
					// eslint-disable-next-line local-rules/prefer-object-params
					(module: string, params: Record<string, unknown>) => {
						requests++;

						if (requests <= 2) {
							return firstLoadAnswered.then(() => servedAfter(module, params));
						}

						return (rowsCameIn ? servedAfter : servedBefore)(module, params);
					}
				);

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

				const loading = loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				await vi.waitFor(() => expect(requests).toBe(2));

				// As the token page does over the empty list.
				const { hasMore } = await loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: ETHEREUM_TOKEN_ID,
					networkId: ETHEREUM_NETWORK_ID,
					cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
					oldestLoadedBlockNumber: undefined,
					beAtCapacity: true
				});

				expect(hasMore).toBeFalsy();

				rowsCameIn = true;

				answerFirstLoad();

				await loading;

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-100', '0xnormal-99']);
			});

			// The other way round: older pages that asked for the newest page before the first load and are
			// answered after it carried on from their own page, of the history before the rows came in.
			it('should load the rows below the cut of the first page when older pages that asked first are answered after the first load', async () => {
				const failed = normalRow({ block: 90, failed: true });

				serveLists({ normal: [failed], internal: [] });

				const servedBefore = vi.mocked(EtherscanProviderLib).prototype.fetch;

				serveLists({
					normal: [normalRow({ block: 99 }), failed],
					internal: [internalRow({ block: 100 })]
				});

				const servedAfter = vi.mocked(EtherscanProviderLib).prototype.fetch;

				let requests = 0;
				let answerOlderPages = () => {};

				const olderPagesAnswered = new Promise<void>((resolve) => {
					answerOlderPages = resolve;
				});

				// The two requests older pages send first are answered after the first load, with the history
				// as it was before the rows came in; the others straight away, with them.
				vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
					// eslint-disable-next-line local-rules/prefer-object-params
					(module: string, params: Record<string, unknown>) => {
						requests++;

						return requests <= 2
							? olderPagesAnswered.then(() => servedBefore(module, params))
							: servedAfter(module, params);
					}
				);

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

				// As the token page does over the empty list.
				const paging = loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: ETHEREUM_TOKEN_ID,
					networkId: ETHEREUM_NETWORK_ID,
					cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
					oldestLoadedBlockNumber: undefined,
					beAtCapacity: true
				});

				await vi.waitFor(() => expect(requests).toBe(2));

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				answerOlderPages();

				await paging;

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-100', '0xnormal-99']);
			});

			// A send adds its row once its transaction is mined, also while the first load waits. Above the
			// newest block older pages saw, the newest row on screen says nothing about the rows below it.
			it('should load the rows below the cut of the first page when a send adds its row meanwhile', async () => {
				const failed = normalRow({ block: 90, failed: true });

				serveLists({ normal: [failed], internal: [] });

				const servedBefore = vi.mocked(EtherscanProviderLib).prototype.fetch;

				serveLists({
					normal: [normalRow({ block: 100 }), normalRow({ block: 99 }), failed],
					internal: [internalRow({ block: 102 })]
				});

				const servedAfter = vi.mocked(EtherscanProviderLib).prototype.fetch;

				let rowsCameIn = false;
				let requests = 0;
				let answerFirstLoad = () => {};

				const firstLoadAnswered = new Promise<void>((resolve) => {
					answerFirstLoad = resolve;
				});

				// The first load's two requests are answered once the rows came in, the others straight away.
				vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
					// eslint-disable-next-line local-rules/prefer-object-params
					(module: string, params: Record<string, unknown>) => {
						requests++;

						if (requests <= 2) {
							return firstLoadAnswered.then(() => servedAfter(module, params));
						}

						return (rowsCameIn ? servedAfter : servedBefore)(module, params);
					}
				);

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

				const loading = loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				await vi.waitFor(() => expect(requests).toBe(2));

				// As the token page does over the empty list.
				const { hasMore } = await loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: ETHEREUM_TOKEN_ID,
					networkId: ETHEREUM_NETWORK_ID,
					cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
					oldestLoadedBlockNumber: undefined,
					beAtCapacity: true
				});

				expect(hasMore).toBeFalsy();

				rowsCameIn = true;

				ethTransactionsStore.add({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [sentRow({ block: 100 })]
				});

				answerFirstLoad();

				await loading;

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
					'0xinternal-102',
					'0xnormal-100',
					'0xnormal-99'
				]);
			});

			// The first load can read the history to its end, and older pages then read nothing more. A send
			// adds its row with the block it was already mined in, but not the rows below it, so a refresh
			// that started above it would leave out a row that came in just before.
			it('should load a row that came in before a send once the history was read to its end', async () => {
				serveLists({ normal: [], internal: [] });

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

				const load = () =>
					loadEthereumTransactions({
						identity: mockIdentity,
						networkId: ETHEREUM_NETWORK_ID,
						tokenId: ETHEREUM_TOKEN_ID,
						chainId: ETHEREUM_NETWORK.chainId,
						standard: ETHEREUM_TOKEN.standard
					});

				await load();

				serveLists({ normal: [normalRow({ block: 100 }), normalRow({ block: 99 })], internal: [] });

				ethTransactionsStore.add({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [sentRow({ block: 100 })]
				});

				await load();

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xnormal-100', '0xnormal-99']);
			});

			// A first load over a list that holds nothing but a send's row reads the history from its newest
			// page. Started below the send's row, older pages would pass over the rows between it and the
			// page's cut, so they carry on from the page's cursor.
			it('should keep the cursor of the first page over a list that holds only a send', async () => {
				serveLists({
					normal: [102, 101, 100].map((block) => normalRow({ block })),
					internal: [105, 104, 103].map((block) => internalRow({ block }))
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [sentRow({ block: 100 })]
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				let hasMore = true;

				for (let page = 0; hasMore && page < 5; page++) {
					({ hasMore } = await loadNextEthUserTransactions({
						identity: mockIdentity,
						address: mockEthAddress,
						transactionTokenId: mockBackendTokenId,
						tokenId: ETHEREUM_TOKEN_ID,
						networkId: ETHEREUM_NETWORK_ID,
						cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
						// The send's row is the oldest on screen.
						oldestLoadedBlockNumber: 100,
						beAtCapacity: true
					}));
				}

				expect(hasMore).toBeFalsy();

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
					'0xinternal-103',
					'0xinternal-104',
					'0xinternal-105',
					'0xnormal-100',
					'0xnormal-101',
					'0xnormal-102'
				]);

				// On a page with other rows, the history's row replaced the one the send flow added.
				expect(sentRowsLeft(ETHEREUM_TOKEN_ID)).toEqual([]);
			});

			// An older page can bring nothing but the history's row for a send. The row replaces the one the
			// send flow added and the page is saved, but it adds no row, so the call reads on past it.
			it('should replace the row of a send that an older page brings alone, save the page and read on past it', async () => {
				serveLists({
					normal: [100, 50].map((block) => normalRow({ block })),
					internal: [103, 102, 101].map((block) => internalRow({ block }))
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [sentRow({ block: 100 })]
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				const loadOlder = () =>
					loadNextEthUserTransactions({
						identity: mockIdentity,
						address: mockEthAddress,
						transactionTokenId: mockBackendTokenId,
						tokenId: ETHEREUM_TOKEN_ID,
						networkId: ETHEREUM_NETWORK_ID,
						cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
						oldestLoadedBlockNumber: 100,
						beAtCapacity: false
					});

				// The page with internal 101.
				await loadOlder();

				await vi.waitFor(() => expect(mockSaveUserTransactions).toHaveBeenCalledOnce());

				expect(sentRowsLeft(ETHEREUM_TOKEN_ID)).toEqual(['0xnormal-100']);

				// The page with the send's row alone, then the one with normal 50.
				const { hasMore } = await loadOlder();

				expect(hasMore).toBeTruthy();

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
					'0xinternal-101',
					'0xinternal-102',
					'0xinternal-103',
					'0xnormal-100',
					'0xnormal-50'
				]);

				expect(sentRowsLeft(ETHEREUM_TOKEN_ID)).toEqual([]);

				await vi.waitFor(() => expect(mockSaveUserTransactions).toHaveBeenCalledTimes(3));
			});

			// A send can add its row before the first load reads the history, with the block it was already
			// mined in but not the rows below it. Started below it, older pages would end a history that
			// holds nothing older, and the first load would then keep none of its page's cursor.
			it('should load every row when Activity pages a list that holds only a send before the first load', async () => {
				serveLists({
					normal: [102, 100].map((block) => normalRow({ block })),
					internal: [105, 104, 103].map((block) => internalRow({ block }))
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [sentRow({ block: 100 })]
				});

				const loadOlder = () =>
					loadNextEthTransactionsByOldest({
						token: ETHEREUM_TOKEN,
						identity: mockIdentity,
						signalEnd: vi.fn()
					});

				const { success } = await loadOlder();

				expect(success).toBeTruthy();

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				let movedOn = true;

				for (let page = 0; movedOn && page < 5; page++) {
					({ success: movedOn } = await loadOlder());
				}

				expect(movedOn).toBeFalsy();

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
					'0xinternal-103',
					'0xinternal-104',
					'0xinternal-105',
					'0xnormal-100',
					'0xnormal-102'
				]);

				expect(sentRowsLeft(ETHEREUM_TOKEN_ID)).toEqual([]);
			});

			// A failed load drops the list and forgets how far the history was read, while an older page asked
			// before can still be on its way: here the one that ends the history without a row.
			describe('when an older page is answered after a failed load forgot the history', () => {
				const load = () =>
					loadEthereumTransactions({
						identity: mockIdentity,
						networkId: ETHEREUM_NETWORK_ID,
						tokenId: ETHEREUM_TOKEN_ID,
						chainId: ETHEREUM_NETWORK.chainId,
						standard: ETHEREUM_TOKEN.standard
					});

				// Every call here carries on from the token's cursor.
				const loadOlder = () =>
					loadNextEthUserTransactions({
						identity: mockIdentity,
						address: mockEthAddress,
						transactionTokenId: mockBackendTokenId,
						tokenId: ETHEREUM_TOKEN_ID,
						networkId: ETHEREUM_NETWORK_ID,
						cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
						oldestLoadedBlockNumber: 109,
						beAtCapacity: true
					});

				const loadOlderToTheEnd = async () => {
					let hasMore = true;

					for (let page = 0; hasMore && page < 5; page++) {
						({ hasMore } = await loadOlder());
					}

					expect(hasMore).toBeFalsy();
				};

				// The first load and the page with normal 108, then the page below it, which is answered only
				// once a refresh failed.
				const askLatePageAndFailRefresh = async () => {
					serveLists({
						normal: [110, 109, 108].map((block) => normalRow({ block })),
						internal: []
					});

					const served = vi.mocked(EtherscanProviderLib).prototype.fetch;

					let answerLatePage = () => {};

					const latePageAnswered = new Promise<void>((resolve) => {
						answerLatePage = resolve;
					});

					let lateAsked = false;
					let failing = false;

					vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
						// eslint-disable-next-line local-rules/prefer-object-params
						(module: string, params: Record<string, unknown>) => {
							if (Number(params.endblock) === 107 && !lateAsked) {
								lateAsked = true;

								return latePageAnswered.then(() => served(module, params));
							}

							return failing ? Promise.reject(new Error('Etherscan down')) : served(module, params);
						}
					);

					ethAddressStore.set({ data: mockEthAddress, certified: false });

					ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

					await load();

					await loadOlder();

					const latePage = loadOlder();

					await vi.waitFor(() => expect(lateAsked).toBeTruthy());

					failing = true;

					const { success } = await load();

					failing = false;

					expect(success).toBeFalsy();

					return { answerLatePage, latePage };
				};

				it('should leave the list to the next load when the page is answered before it', async () => {
					const { answerLatePage, latePage } = await askLatePageAndFailRefresh();

					answerLatePage();

					await latePage;

					expect(get(ethTransactionsStore)?.[ETHEREUM_TOKEN_ID]).toBeNull();
					expect(isEtherscanHistoryCursorSet(ETHEREUM_TOKEN_ID)).toBeFalsy();

					await load();

					await loadOlderToTheEnd();

					expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
						'0xnormal-108',
						'0xnormal-109',
						'0xnormal-110'
					]);
				});

				it('should keep the cursor of the next load when the page is answered after it', async () => {
					const { answerLatePage, latePage } = await askLatePageAndFailRefresh();

					await load();

					answerLatePage();

					await latePage;

					await loadOlderToTheEnd();

					expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
						'0xnormal-108',
						'0xnormal-109',
						'0xnormal-110'
					]);
				});
			});

			// The cache can write the list while the first load reads the newest page, which reaches down to
			// its cut only, and older pages start below the rows on screen.
			it('should load the rows between the newest page and the rows the cache wrote meanwhile', async () => {
				serveLists({
					normal: [99, 98, 10].map((block) => normalRow({ block })),
					internal: [internalRow({ block: 100 })]
				});

				const served = vi.mocked(EtherscanProviderLib).prototype.fetch;

				vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
					// eslint-disable-next-line local-rules/prefer-object-params
					(module: string, params: Record<string, unknown>) => {
						if (isNullish(get(ethTransactionsStore)?.[ETHEREUM_TOKEN_ID])) {
							ethTransactionsStore.append({
								tokenId: ETHEREUM_TOKEN_ID,
								transactions: [
									{ data: makeTx({ hash: '0xnormal-10', blockNumber: 10 }), certified: false }
								]
							});
						}

						return served(module, params);
					}
				);

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				// As the token page does at the end of the list.
				await loadNextEthUserTransactions({
					identity: mockIdentity,
					address: mockEthAddress,
					transactionTokenId: mockBackendTokenId,
					tokenId: ETHEREUM_TOKEN_ID,
					networkId: ETHEREUM_NETWORK_ID,
					cursor: getEthBackendPaginationCursor(ETHEREUM_TOKEN_ID),
					oldestLoadedBlockNumber: 10,
					beAtCapacity: true
				});

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual([
					'0xinternal-100',
					'0xnormal-10',
					'0xnormal-98',
					'0xnormal-99'
				]);
			});

			// Etherscan cuts the read above the newest row on screen off as well, so the rows between the cut
			// and that row come with the answers after it.
			describe('when more rows came in than one answer holds', () => {
				const cached = normalRow({ block: 10 });

				const blocks = [100, 99, 98, 97, 96, 95, 94, 93];

				const load = () =>
					loadEthereumTransactions({
						identity: mockIdentity,
						networkId: ETHEREUM_NETWORK_ID,
						tokenId: ETHEREUM_TOKEN_ID,
						chainId: ETHEREUM_NETWORK.chainId,
						standard: ETHEREUM_TOKEN.standard
					});

				beforeEach(() => {
					ethAddressStore.set({ data: mockEthAddress, certified: false });
				});

				it.each([
					{
						lists: 'the normal list',
						normal: blocks.map((block) => normalRow({ block })),
						internal: [internalRow({ block: 50 })]
					},
					{
						lists: 'the internal list',
						normal: [normalRow({ block: 50 })],
						internal: blocks.map((block) => internalRow({ block }))
					},
					{
						lists: 'both lists',
						normal: blocks.map((block) => normalRow({ block })),
						internal: blocks.map((block) => internalRow({ block: block - 20 }))
					}
				])(
					'should load every row of $lists above the rows the cache restored',
					async ({ normal, internal }) => {
						serveLists({ normal: [...normal, cached], internal });

						ethTransactionsStore.set({
							tokenId: ETHEREUM_TOKEN_ID,
							transactions: [
								{ data: makeTx({ hash: cached.hash, blockNumber: 10 }), certified: false }
							]
						});

						await load();

						expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(
							[...normal, ...internal, cached].map(({ hash }) => hash).toSorted()
						);

						// The history below the row on screen is left to older pages.
						const { fetch } = vi.mocked(EtherscanProviderLib).prototype;

						vi.mocked(fetch).mock.calls.forEach(([, params]) =>
							expect(params).toEqual(expect.objectContaining({ startblock: 11 }))
						);
					}
				);

				it('should load every row between the newest page and the rows the cache wrote meanwhile', async () => {
					const normal = blocks.map((block) => normalRow({ block }));
					const newest = internalRow({ block: 101 });

					serveLists({ normal: [...normal, cached], internal: [newest] });

					const served = vi.mocked(EtherscanProviderLib).prototype.fetch;

					vi.mocked(EtherscanProviderLib).prototype.fetch = vi.fn(
						// eslint-disable-next-line local-rules/prefer-object-params
						(module: string, params: Record<string, unknown>) => {
							if (isNullish(get(ethTransactionsStore)?.[ETHEREUM_TOKEN_ID])) {
								ethTransactionsStore.append({
									tokenId: ETHEREUM_TOKEN_ID,
									transactions: [
										{ data: makeTx({ hash: cached.hash, blockNumber: 10 }), certified: false }
									]
								});
							}

							return served(module, params);
						}
					);

					await load();

					expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(
						[newest, ...normal, cached].map(({ hash }) => hash).toSorted()
					);
				});
			});

			// The cache writes the list before the first load, empty when it was empty the last time.
			it('should load older rows over a list the cache restored empty', async () => {
				serveLists({
					normal: [],
					internal: [
						...[100, 99, 98].map((block) => internalRow({ block, failed: true })),
						internalRow({ block: 50 })
					]
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-50']);
			});

			// The Activity list tells whether a round moved on by the rows it added, so one page has to read
			// on past the pages of rows that all failed to the first that holds a row.
			it('should load a row with one Activity page past pages of only failed rows', async () => {
				serveLists({
					normal: [],
					internal: [
						internalRow({ block: 100 }),
						...[99, 98, 97, 96, 95].map((block) => internalRow({ block, failed: true })),
						internalRow({ block: 50 })
					]
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-100']);

				const { success } = await loadNextEthTransactionsByOldest({
					token: ETHEREUM_TOKEN,
					identity: mockIdentity,
					signalEnd: vi.fn()
				});

				expect(success).toBeTruthy();
				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toEqual(['0xinternal-100', '0xinternal-50']);
			});

			// The cache checks that the list is unset before it reads IndexedDB, so its rows can land right
			// after the first load wrote the list and kept the cursor of the newest page.
			it('should load a row with one Activity page past rows the cache wrote after the first load', async () => {
				serveLists({
					normal: [100, 99, 98, 97, 96, 50].map((block) => normalRow({ block })),
					internal: []
				});

				ethAddressStore.set({ data: mockEthAddress, certified: false });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: ETHEREUM_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: ETHEREUM_TOKEN.standard
				});

				ethTransactionsStore.append({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [98, 97, 96].map((block) => ({
						data: makeTx({ hash: `0xnormal-${block}`, blockNumber: block }),
						certified: false
					}))
				});

				const { success } = await loadNextEthTransactionsByOldest({
					token: ETHEREUM_TOKEN,
					identity: mockIdentity,
					signalEnd: vi.fn()
				});

				expect(success).toBeTruthy();
				expect(loadedHashes(ETHEREUM_TOKEN_ID)).toContain('0xnormal-50');
			});

			// The cache can show rows before the address is known, and Activity levels a token as soon as
			// its first rows arrive.
			it('should keep native ETH in the Activity list while the address is unknown', async () => {
				ethAddressStore.reset();

				ethTransactionsStore.set({
					tokenId: ETHEREUM_TOKEN_ID,
					transactions: [{ data: makeTx({ hash: '0xcached', blockNumber: 100 }), certified: false }]
				});

				const signalEnd = vi.fn();

				const { success } = await loadNextEthTransactionsByOldest({
					token: ETHEREUM_TOKEN,
					identity: mockIdentity,
					signalEnd
				});

				expect(success).toBeFalsy();
				expect(signalEnd).not.toHaveBeenCalled();
			});
		});
	});

	describe('requestOlderEtherscanPage', () => {
		const mockError = new Error('Etherscan down');

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('returns the page and asks every time while Etherscan answers', async () => {
			const request = vi.fn().mockResolvedValue(['page']);

			await expect(
				requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request })
			).resolves.toEqual({
				page: ['page']
			});
			await expect(
				requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request })
			).resolves.toEqual({
				page: ['page']
			});

			expect(request).toHaveBeenCalledTimes(2);
		});

		it('skips the request with the last error until the back-off has passed', async () => {
			const request = vi.fn().mockRejectedValue(mockError);

			await expect(
				requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request })
			).resolves.toEqual({
				err: mockError
			});

			vi.advanceTimersByTime(ETH_OLDER_PAGE_RETRY_BASE_DELAY - 1);

			await expect(
				requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request })
			).resolves.toEqual({
				err: mockError
			});

			expect(request).toHaveBeenCalledOnce();

			vi.advanceTimersByTime(1);

			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });

			expect(request).toHaveBeenCalledTimes(2);
		});

		it('doubles the wait with each failure in a row, up to the ceiling', async () => {
			const request = vi.fn().mockRejectedValue(mockError);

			const waits: number[] = [];

			let wait = ETH_OLDER_PAGE_RETRY_BASE_DELAY;

			// Enough failures to reach the ceiling from the base delay.
			for (let attempt = 0; attempt < 6; attempt++) {
				await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });

				waits.push(wait);

				vi.advanceTimersByTime(wait - 1);

				await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });

				expect(request).toHaveBeenCalledTimes(attempt + 1);

				vi.advanceTimersByTime(1);

				wait = Math.min(wait * 2, ETH_OLDER_PAGE_RETRY_MAX_DELAY);
			}

			expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
		});

		it('clears the back-off once a page is served', async () => {
			const request = vi
				.fn()
				.mockRejectedValueOnce(mockError)
				.mockRejectedValueOnce(mockError)
				.mockResolvedValue([]);

			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });
			vi.advanceTimersByTime(ETH_OLDER_PAGE_RETRY_BASE_DELAY);
			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });
			vi.advanceTimersByTime(ETH_OLDER_PAGE_RETRY_BASE_DELAY * 2);

			await expect(
				requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request })
			).resolves.toEqual({
				page: []
			});

			// Served, so the next failure starts again from the base delay rather than the longer one.
			request.mockRejectedValueOnce(mockError);

			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });
			vi.advanceTimersByTime(ETH_OLDER_PAGE_RETRY_BASE_DELAY);
			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });

			expect(request).toHaveBeenCalledTimes(5);
		});

		it('backs off per token', async () => {
			const request = vi.fn().mockRejectedValue(mockError);

			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });
			await requestOlderEtherscanPage({
				address: mockEthAddress,
				tokenId: parseTokenId('other-token'),
				request
			});

			expect(request).toHaveBeenCalledTimes(2);
		});

		// The token ids are the same for every wallet, so a back-off kept by token alone would skip the
		// first request of the next address signed in on this tab.
		it('backs off per address', async () => {
			const request = vi.fn().mockRejectedValue(mockError);

			await requestOlderEtherscanPage({ address: mockEthAddress, tokenId: mockTokenId, request });
			await requestOlderEtherscanPage({ address: mockEthAddress2, tokenId: mockTokenId, request });

			expect(request).toHaveBeenCalledTimes(2);
		});
	});

	describe('Etherscan history cursor', () => {
		// The cache can write the list before the network has read the history, so the list does not tell.
		it('should keep a token whose history has been read to its end, without a cursor', () => {
			expect(isEtherscanHistoryCursorSet(mockTokenId)).toBeFalsy();

			setEtherscanHistoryCursor({ tokenId: mockTokenId, cursor: undefined });

			expect(isEtherscanHistoryCursorSet(mockTokenId)).toBeTruthy();
			expect(getEtherscanHistoryCursor(mockTokenId)).toBeUndefined();

			resetEtherscanHistory(mockTokenId);

			expect(isEtherscanHistoryCursorSet(mockTokenId)).toBeFalsy();
		});

		it('should forget the newest block of the history with its cursor', () => {
			setEtherscanHistoryNewestBlock({ tokenId: mockTokenId, newestBlock: 120 });

			expect(getEtherscanHistoryNewestBlock(mockTokenId)).toBe(120);

			resetEtherscanHistory(mockTokenId);

			expect(getEtherscanHistoryNewestBlock(mockTokenId)).toBeUndefined();
		});
	});

	describe('backend pagination cursor', () => {
		beforeEach(() => {
			setEthBackendPaginationCursor({ tokenId: mockTokenId, nextStart: undefined });
		});

		it('should keep and clear the cursor of a token', () => {
			setEthBackendPaginationCursor({ tokenId: mockTokenId, nextStart: 42n });

			expect(getEthBackendPaginationCursor(mockTokenId)).toBe(42n);

			setEthBackendPaginationCursor({ tokenId: mockTokenId, nextStart: undefined });

			expect(getEthBackendPaginationCursor(mockTokenId)).toBeUndefined();
		});

		it('should advance the cursor to the next page after loading one', async () => {
			mockGetUserTransactions.mockResolvedValue(
				makeBackendResponse({
					overrides: {
						transactions: [
							createMockBackendUserTransaction({
								hash: '0xhash1',
								blockIndex: 100n,
								timestamp: 1000n
							})
						],
						newestBlockIndex: 500n,
						oldestBlockIndex: 50n,
						totalStored: 300n,
						nextStart: 100n
					}
				})
			);

			await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 200n,
				oldestLoadedBlockNumber: 300
			});

			expect(getEthBackendPaginationCursor(mockTokenId)).toBe(100n);
		});

		it('should clear the cursor once the backend has nothing left', async () => {
			setEthBackendPaginationCursor({ tokenId: mockTokenId, nextStart: 200n });

			mockGetUserTransactions.mockResolvedValue(makeBackendResponse({}));

			await loadNextEthUserTransactions({
				identity: mockIdentity,
				address: mockEthAddress,
				transactionTokenId: mockBackendTokenId,
				tokenId: mockTokenId,
				networkId: mockNetworkId,
				cursor: 200n,
				oldestLoadedBlockNumber: 300
			});

			expect(getEthBackendPaginationCursor(mockTokenId)).toBeUndefined();
		});
	});

	describe('saveEthFinalizedTransactions', () => {
		it('returns success false when identity is missing', async () => {
			const result = await saveEthFinalizedTransactions({
				identity: null,
				tokenId: mockBackendTokenId,
				transactions: [makeTx({ hash: '0xhash1', blockNumber: 100 })],
				currentBlockNumber: 200
			});

			expect(result).toEqual({ success: false });
			expect(mockSaveUserTransactions).not.toHaveBeenCalled();
		});

		it('returns success true without saving when no finalized transactions', async () => {
			// Block 100 with currentBlockNumber 100 — not enough depth (needs 64+ blocks)
			const result = await saveEthFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockBackendTokenId,
				transactions: [makeTx({ hash: '0xhash1', blockNumber: 100 })],
				currentBlockNumber: 100
			});

			expect(result).toEqual({ success: true });
			expect(mockSaveUserTransactions).not.toHaveBeenCalled();
		});

		it('saves only finalized transactions', async () => {
			const finalized = makeTx({ hash: '0xfinalized', blockNumber: 100 });
			const pending = makeTx({ hash: '0xpending', blockNumber: 190 });

			mockSaveUserTransactions.mockResolvedValue(undefined);

			const result = await saveEthFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockBackendTokenId,
				transactions: [finalized, pending],
				currentBlockNumber: 200
			});

			expect(result).toEqual({ success: true });
			expect(mockSaveUserTransactions).toHaveBeenCalledOnce();

			// Only the finalized transaction (block 100, depth=100 >= 64) should be saved
			const savedTxs = (
				mockSaveUserTransactions.mock.calls[0][0] as { transactions: UserTransaction[] }
			).transactions;

			expect(savedTxs).toHaveLength(1);
			expect(savedTxs[0].id).toBe('0xfinalized');
		});

		it('returns success false on backend error', async () => {
			mockSaveUserTransactions.mockRejectedValue(new Error('canister error'));

			const result = await saveEthFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockBackendTokenId,
				transactions: [makeTx({ hash: '0xfinalized', blockNumber: 100 })],
				currentBlockNumber: 200
			});

			expect(result).toEqual({ success: false });
		});

		describe('when the canister refuses the save for its rate limit', () => {
			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('sends it again once the window has passed', async () => {
				mockSaveUserTransactions
					.mockRejectedValueOnce({
						RateLimited: { max_calls: 30, window_ns: 60_000_000_000n, caller: mockPrincipal }
					})
					.mockResolvedValue(undefined);

				const result = saveEthFinalizedTransactions({
					identity: mockIdentity,
					tokenId: mockBackendTokenId,
					transactions: [makeTx({ hash: '0xfinalized', blockNumber: 100 })],
					currentBlockNumber: 200
				});

				await vi.advanceTimersByTimeAsync(60_000);

				await expect(result).resolves.toEqual({ success: true });
				expect(mockSaveUserTransactions).toHaveBeenCalledTimes(2);
			});
		});
	});
});
