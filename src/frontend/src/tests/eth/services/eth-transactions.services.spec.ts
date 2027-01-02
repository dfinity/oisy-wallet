import { ETHEREUM_NETWORK, ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { LINK_TOKEN } from '$env/tokens/tokens-erc20/tokens.link.env';
import { PEPE_TOKEN } from '$env/tokens/tokens-erc20/tokens.pepe.env';
import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDT_TOKEN, USDT_TOKEN_ID } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { ETHEREUM_TOKEN, ETHEREUM_TOKEN_ID } from '$env/tokens/tokens.eth.env';
import type { EtherscanProvider } from '$eth/providers/etherscan.providers';
import * as etherscanProvidersModule from '$eth/providers/etherscan.providers';
import type * as Erc20UserTransactionsServices from '$eth/services/erc20-user-transactions.services';
import {
	loadErc20UserTransactions,
	loadNextErc20UserTransactions,
	saveErc20FinalizedTransactions
} from '$eth/services/erc20-user-transactions.services';
import {
	loadEthereumTransactions,
	loadNextEthTransactionsByOldest,
	reloadEthereumTransactions
} from '$eth/services/eth-transactions.services';
import {
	getEtherscanHistoryNewestBlock,
	isEtherscanHistoryCursorSet,
	loadEthUserTransactions,
	loadNextEthUserTransactions,
	resetEtherscanHistory,
	saveEthFinalizedTransactions,
	setEthBackendAtCapacity,
	setEthBackendPaginationCursor,
	setEtherscanHistoryCursor,
	setEtherscanHistoryNewestBlock
} from '$eth/services/eth-user-transactions.services';
import { erc1155CustomTokensStore } from '$eth/stores/erc1155-custom-tokens.store';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc4626DefaultTokensStore } from '$eth/stores/erc4626-default-tokens.store';
import { erc721CustomTokensStore } from '$eth/stores/erc721-custom-tokens.store';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import type { EtherscanHistoryCursor } from '$eth/types/etherscan-transaction';
import { TRACK_COUNT_ETH_LOADING_TRANSACTIONS_ERROR } from '$lib/constants/analytics.constants';
import { ZERO_ETH_ADDRESS } from '$lib/constants/app.constants';
import { MAX_USER_TRANSACTIONS_PER_TOKEN } from '$lib/constants/user-transactions.constants';
import { trackEvent } from '$lib/services/analytics.services';
import { ethAddressStore } from '$lib/stores/address.store';
import type { Token } from '$lib/types/token';
import type { Transaction } from '$lib/types/transaction';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockValidErc1155Token } from '$tests/mocks/erc1155-tokens.mock';
import { mockValidErc4626Token } from '$tests/mocks/erc4626-tokens.mock';
import { mockValidErc721Token } from '$tests/mocks/erc721-tokens.mock';
import { createMockEthTransactions } from '$tests/mocks/eth-transactions.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { assertNonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock('$eth/providers/etherscan.providers', () => ({
	etherscanProviders: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn()
}));

vi.mock('$eth/services/eth-user-transactions.services', () => ({
	getEthBackendPaginationCursor: vi.fn(),
	getEtherscanHistoryNewestBlock: vi.fn(),
	isEthBackendAtCapacity: vi.fn(),
	isEtherscanHistoryCursorSet: vi.fn(),
	loadEthUserTransactions: vi.fn(),
	loadNextEthUserTransactions: vi.fn(),
	resetEtherscanHistory: vi.fn(),
	saveEthFinalizedTransactions: vi.fn(),
	setEthBackendAtCapacity: vi.fn(),
	setEthBackendPaginationCursor: vi.fn(),
	setEtherscanHistoryCursor: vi.fn(),
	setEtherscanHistoryNewestBlock: vi.fn()
}));

// Only the canister round-trips are stubbed; `fetchErc20Transfers` stays real so it keeps
// exercising the mocked Etherscan provider.
vi.mock('$eth/services/erc20-user-transactions.services', async (importOriginal) => ({
	...(await importOriginal<typeof Erc20UserTransactionsServices>()),
	loadErc20UserTransactions: vi.fn(),
	loadNextErc20UserTransactions: vi.fn(),
	saveErc20FinalizedTransactions: vi.fn()
}));

vi.mock('$lib/utils/console.utils', () => ({
	consoleError: vi.fn()
}));

vi.mock('$env/user-transactions.env', () => ({
	USER_TRANSACTIONS_LOAD_FROM_BACKEND_ENABLED: true
}));

const infuraMocks = vi.hoisted(() => ({
	mockInfuraGetBlockNumber: vi.fn().mockResolvedValue(99_999_999)
}));

vi.mock('$eth/providers/infura.providers', () => ({
	infuraProviders: vi.fn(() => ({
		getBlockNumber: infuraMocks.mockInfuraGetBlockNumber
	}))
}));

describe('eth-transactions.services', () => {
	const mockErc20CustomTokens = [USDC_TOKEN, LINK_TOKEN, PEPE_TOKEN].map((token) => ({
		data: { ...token, enabled: true },
		certified: false
	}));

	beforeEach(() => {
		vi.clearAllMocks();

		ethAddressStore.set({ data: mockEthAddress, certified: false });
		erc20CustomTokensStore.setAll(mockErc20CustomTokens);

		vi.mocked(loadErc20UserTransactions).mockResolvedValue(undefined);
		vi.mocked(saveErc20FinalizedTransactions).mockResolvedValue({ success: true });
		vi.mocked(isEtherscanHistoryCursorSet).mockReturnValue(false);
		vi.mocked(getEtherscanHistoryNewestBlock).mockReturnValue(undefined);
	});

	describe('loadEthereumTransactions', () => {
		describe('when token is ERC', () => {
			let etherscanProvidersSpy: MockInstance;

			const mockErcTransactions = vi.fn();

			const mockTransactions = createMockEthTransactions(3);

			beforeEach(() => {
				etherscanProvidersSpy = vi.spyOn(etherscanProvidersModule, 'etherscanProviders');

				etherscanProvidersSpy.mockReturnValue({
					erc20Transactions: mockErcTransactions,
					erc721Transactions: mockErcTransactions,
					erc1155Transactions: mockErcTransactions
				} as unknown as EtherscanProvider);

				erc721CustomTokensStore.resetAll();
				erc721CustomTokensStore.setAll([
					{ data: { ...mockValidErc721Token, enabled: true }, certified: false }
				]);

				erc1155CustomTokensStore.resetAll();
				erc1155CustomTokensStore.setAll([
					{ data: { ...mockValidErc1155Token, enabled: true }, certified: false }
				]);
			});

			it('should raise an error if the Ethereum address store is empty', async () => {
				ethAddressStore.reset();

				const {
					id: mockTokenId,
					network: { id: mockNetworkId, chainId: mockChainId },
					standard: mockStandard
				} = USDC_TOKEN;

				const result = await loadEthereumTransactions({
					identity: undefined,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: false });
			});

			it('should return false if token is not enabled', async () => {
				const result = await loadEthereumTransactions({
					identity: undefined,
					networkId: ETHEREUM_NETWORK_ID,
					tokenId: USDT_TOKEN_ID,
					chainId: ETHEREUM_NETWORK.chainId,
					standard: USDT_TOKEN.standard
				});

				expect(result).toEqual({ success: false });
			});

			const tokens = [USDC_TOKEN, mockValidErc721Token, mockValidErc1155Token];

			it.each(tokens)(
				'should call the transaction function for $standard tokens',
				async (token) => {
					const {
						id: mockTokenId,
						network: { id: mockNetworkId, chainId: mockChainId },
						standard: mockStandard
					} = token;

					mockErcTransactions.mockResolvedValueOnce([]);

					await loadEthereumTransactions({
						identity: undefined,
						networkId: mockNetworkId,
						tokenId: mockTokenId,
						chainId: mockChainId,
						standard: mockStandard
					});

					expect(mockErcTransactions).toHaveBeenCalledWith({
						contract: { ...token, enabled: true },
						address: mockEthAddress
					});
				}
			);

			it.each(tokens)(
				'should handle token transactions correctly for $standard tokens',
				async (token) => {
					const {
						id: mockTokenId,
						network: { id: mockNetworkId, chainId: mockChainId },
						standard: mockStandard
					} = token;

					mockErcTransactions.mockResolvedValueOnce(mockTransactions);

					const result = await loadEthereumTransactions({
						identity: undefined,
						networkId: mockNetworkId,
						tokenId: mockTokenId,
						chainId: mockChainId,
						standard: mockStandard
					});

					expect(result).toEqual({ success: true });

					const transactionStore = get(ethTransactionsStore);
					assertNonNullish(transactionStore);

					expect(transactionStore[mockTokenId]).toEqual(
						mockTransactions.map((data) => ({
							data,
							certified: false
						}))
					);
				}
			);

			it.each(tokens)(
				'should handle $standard token transactions correctly when it is update only',
				async (token) => {
					const {
						id: mockTokenId,
						network: { id: mockNetworkId, chainId: mockChainId },
						standard: mockStandard
					} = token;

					mockErcTransactions.mockResolvedValueOnce(mockTransactions);

					const existingTransactions = createMockEthTransactions(5);
					ethTransactionsStore.set({
						tokenId: mockTokenId,
						transactions: [...existingTransactions, mockTransactions[0]].map((data) => ({
							data,
							certified: false
						}))
					});

					const result = await loadEthereumTransactions({
						identity: undefined,
						networkId: mockNetworkId,
						tokenId: mockTokenId,
						chainId: mockChainId,
						standard: mockStandard,
						updateOnly: true
					});

					expect(result).toEqual({ success: true });

					const transactionStore = get(ethTransactionsStore);
					assertNonNullish(transactionStore);

					expect(transactionStore[mockTokenId]).toEqual(
						[...existingTransactions, ...mockTransactions].map((data) => ({
							data,
							certified: false
						}))
					);
				}
			);

			it.each(tokens)(
				'should handle errors during $standard transaction fetching gracefully',
				async (token) => {
					const {
						id: mockTokenId,
						network: { id: mockNetworkId, chainId: mockChainId },
						standard: mockStandard,
						symbol: mockSymbol
					} = token;

					ethTransactionsStore.set({
						tokenId: mockTokenId,
						transactions: mockTransactions.map((data) => ({
							data,
							certified: false
						}))
					});

					const mockError = new Error('Mock Error');
					mockErcTransactions.mockRejectedValue(mockError);

					const result = await loadEthereumTransactions({
						identity: undefined,
						networkId: mockNetworkId,
						tokenId: mockTokenId,
						chainId: mockChainId,
						standard: mockStandard
					});

					expect(result).toEqual({ success: false });

					const transactionStore = get(ethTransactionsStore);
					assertNonNullish(transactionStore);

					expect(transactionStore[mockTokenId]).toEqual(null);

					expect(trackEvent).toHaveBeenCalledWith({
						name: TRACK_COUNT_ETH_LOADING_TRANSACTIONS_ERROR,
						metadata: {
							tokenId: mockTokenId.description,
							networkId: mockNetworkId.description,
							error: mockError.toString()
						},
						warning: `${replacePlaceholders(en.transactions.error.loading_transactions_symbol, {
							$symbol: mockSymbol
						})} ${mockError}`
					});
				}
			);
		}, 60000);

		describe('when token is ERC20 and backed by the canister cache', () => {
			const mockErc20Transactions = vi.fn();

			const {
				id: tokenId,
				network: { id: networkId, chainId },
				standard,
				address: contractAddress
			} = USDC_TOKEN;

			const backendTokenId = { Erc20: [contractAddress, chainId] };

			beforeEach(() => {
				ethTransactionsStore.reinitialize();

				mockErc20Transactions.mockResolvedValue([]);

				vi.spyOn(etherscanProvidersModule, 'etherscanProviders').mockReturnValue({
					erc20Transactions: mockErc20Transactions
				} as unknown as EtherscanProvider);

				vi.mocked(loadErc20UserTransactions).mockResolvedValue(undefined);
			});

			const load = () =>
				loadEthereumTransactions({
					identity: mockIdentity,
					networkId,
					tokenId,
					chainId,
					standard
				});

			it('should read the stored page under the ERC20 token id', async () => {
				await load();

				expect(loadErc20UserTransactions).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ identity: mockIdentity, tokenId: backendTokenId })
				);
			});

			it('should ask Etherscan only for blocks above the newest stored one', async () => {
				vi.mocked(loadErc20UserTransactions).mockResolvedValue({
					transactions: [],
					newestBlockIndex: 500n,
					oldestBlockIndex: 100n,
					totalStored: 4n,
					nextStart: undefined
				});

				await load();

				expect(mockErc20Transactions).toHaveBeenCalledExactlyOnceWith({
					contract: { ...USDC_TOKEN, enabled: true },
					address: mockEthAddress,
					startBlock: 501
				});
			});

			it('should skip Etherscan entirely while the tip is still below the stored height', async () => {
				vi.mocked(loadErc20UserTransactions).mockResolvedValue({
					transactions: [],
					newestBlockIndex: 500n,
					oldestBlockIndex: 100n,
					totalStored: 4n,
					nextStart: undefined
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(400);

				await load();

				expect(mockErc20Transactions).not.toHaveBeenCalled();
			});

			it('should keep the stored page in the store alongside the newer transactions', async () => {
				const [stored] = createMockEthTransactions(1);
				const newer = { ...stored, hash: '0xnewer', blockNumber: 900 };

				vi.mocked(loadErc20UserTransactions).mockResolvedValue({
					transactions: [stored],
					newestBlockIndex: 500n,
					oldestBlockIndex: 100n,
					totalStored: 4n,
					nextStart: 3n
				});

				mockErc20Transactions.mockResolvedValue([newer]);

				await load();

				expect(get(ethTransactionsStore)?.[tokenId]).toHaveLength(2);
			});

			it('should persist the newly fetched transactions', async () => {
				const [newer] = createMockEthTransactions(1);

				mockErc20Transactions.mockResolvedValue([newer]);

				await load();

				expect(saveErc20FinalizedTransactions).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						identity: mockIdentity,
						tokenId: backendTokenId,
						transactions: [newer]
					})
				);
			});

			it('should measure finality against the chain tip, not the batch', async () => {
				const [newer] = createMockEthTransactions(1);

				mockErc20Transactions.mockResolvedValue([newer]);

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(12_345_678);

				await load();

				expect(saveErc20FinalizedTransactions).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ currentBlockNumber: 12_345_678 })
				);
			});

			it('should fall back to the batch newest block when the tip cannot be read', async () => {
				const [newer] = createMockEthTransactions(1);

				mockErc20Transactions.mockResolvedValue([{ ...newer, blockNumber: 4242 }]);

				infuraMocks.mockInfuraGetBlockNumber.mockRejectedValueOnce(new Error('no provider'));

				await load();

				expect(saveErc20FinalizedTransactions).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ currentBlockNumber: 4242 })
				);
			});

			it('should record the stored capacity so older pages can skip a doomed save', async () => {
				vi.mocked(loadErc20UserTransactions).mockResolvedValue({
					transactions: [],
					newestBlockIndex: 500n,
					oldestBlockIndex: 100n,
					totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN),
					nextStart: undefined
				});

				await load();

				expect(setEthBackendAtCapacity).toHaveBeenCalledWith({
					tokenId,
					totalStored: BigInt(MAX_USER_TRANSACTIONS_PER_TOKEN)
				});
			});

			it('should not persist anything when Etherscan returned nothing new', async () => {
				await load();

				expect(saveErc20FinalizedTransactions).not.toHaveBeenCalled();
			});
		});

		describe('when token is native ETH', () => {
			let etherscanProvidersSpy: MockInstance;

			// Reads the newest page of the whole history, or, with a start block, the rows above the newest
			// block already held.
			const mockEthTransactionsPage = vi.fn();

			const mockTokenId = ETHEREUM_TOKEN_ID;
			const mockNetworkId = ETHEREUM_NETWORK_ID;
			const mockChainId = ETHEREUM_NETWORK.chainId;
			const mockStandard = ETHEREUM_TOKEN.standard;

			const mockHistoryCursor: EtherscanHistoryCursor = {
				endBlocks: { txlist: 90, txlistinternal: 95 },
				pending: []
			};

			beforeEach(() => {
				etherscanProvidersSpy = vi.spyOn(etherscanProvidersModule, 'etherscanProviders');

				etherscanProvidersSpy.mockReturnValue({
					transactionsPage: mockEthTransactionsPage
				} as unknown as EtherscanProvider);

				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);
				vi.mocked(saveEthFinalizedTransactions).mockResolvedValue({ success: true });

				infuraMocks.mockInfuraGetBlockNumber.mockReset();
				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValue(99_999_999);

				mockEthTransactionsPage.mockReset();
				mockEthTransactionsPage.mockResolvedValue({ transactions: [] });

				ethTransactionsStore.nullify(mockTokenId);
			});

			it('should return false if address store is empty', async () => {
				ethAddressStore.reset();

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: false });
				expect(loadEthUserTransactions).not.toHaveBeenCalled();
			});

			it('should call loadEthUserTransactions with identity and EvmNative chainId', async () => {
				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(loadEthUserTransactions).toHaveBeenCalledWith({
					identity: mockIdentity,
					tokenId: { EvmNative: mockChainId }
				});
			});

			it('should fetch from Etherscan starting at block 0 when no stored transactions', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const newTransactions = createMockEthTransactions(3);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress
				});

				expect(infuraMocks.mockInfuraGetBlockNumber).not.toHaveBeenCalled();
			});

			it('should keep the Etherscan cursor of a first load from block 0', async () => {
				mockEthTransactionsPage.mockResolvedValueOnce({
					transactions: createMockEthTransactions(3),
					cursor: mockHistoryCursor
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryCursor).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					cursor: mockHistoryCursor
				});
			});

			// The newest rows can all be transactions that failed. The first load reads on to the first
			// page that holds a row, so the list starts out with it.
			it('should read on past first pages with no row that succeeded until one has rows', async () => {
				const firstCursor: EtherscanHistoryCursor = {
					endBlocks: { txlist: 98, txlistinternal: 98 },
					pending: []
				};

				const rows = createMockEthTransactions(2);

				mockEthTransactionsPage
					.mockResolvedValueOnce({ transactions: [], cursor: firstCursor })
					.mockResolvedValueOnce({ transactions: rows, cursor: mockHistoryCursor });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledTimes(2);
				expect(mockEthTransactionsPage).toHaveBeenNthCalledWith(2, {
					address: mockEthAddress,
					cursor: firstCursor
				});

				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data: { hash } }) => hash)).toEqual(
					rows.map(({ hash }) => hash)
				);

				expect(setEtherscanHistoryCursor).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					cursor: mockHistoryCursor
				});
			});

			it('should leave the list empty and the cursor unset when nothing in the history succeeded', async () => {
				mockEthTransactionsPage.mockResolvedValueOnce({
					transactions: [],
					cursor: mockHistoryCursor
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledTimes(2);

				expect(get(ethTransactionsStore)?.[mockTokenId]).toEqual([]);

				expect(setEtherscanHistoryCursor).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					cursor: undefined
				});
			});

			// Where the history stood when it was read: the first page's, not the one with rows.
			it('should keep the newest block of the first page it read from block 0', async () => {
				mockEthTransactionsPage
					.mockResolvedValueOnce({ transactions: [], cursor: mockHistoryCursor, newestBlock: 120 })
					.mockResolvedValueOnce({
						transactions: createMockEthTransactions(2),
						cursor: mockHistoryCursor,
						newestBlock: 98
					});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryNewestBlock).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					newestBlock: 120
				});
			});

			it('should keep block 0 as the newest when the history held no row', async () => {
				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryNewestBlock).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					newestBlock: 0
				});
			});

			// Reading the newest page again, the load would keep only the rows above its cut.
			it('should start a list with no row above the newest block its history was read to', async () => {
				vi.mocked(isEtherscanHistoryCursorSet).mockReturnValue(true);
				vi.mocked(getEtherscanHistoryNewestBlock).mockReturnValue(120);

				ethTransactionsStore.set({ tokenId: mockTokenId, transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress,
					startBlock: 121
				});

				expect(setEtherscanHistoryNewestBlock).not.toHaveBeenCalled();
				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
			});

			// Older pages then start below the rows the backend and the store hold.
			it('should set no Etherscan cursor when it builds the list on the backend copy', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: createMockEthTransactions(2),
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(150);

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress,
					startBlock: 101
				});

				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
				expect(setEtherscanHistoryNewestBlock).not.toHaveBeenCalled();
			});

			it('should leave the Etherscan cursor alone once the history has been read', async () => {
				vi.mocked(isEtherscanHistoryCursorSet).mockReturnValue(true);

				ethTransactionsStore.set({
					tokenId: mockTokenId,
					transactions: createMockEthTransactions(3).map((data) => ({ data, certified: false }))
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
			});

			// Rows the cache wrote can reach further back than the newest page, so older pages start
			// below them.
			it('should set no Etherscan cursor over rows the cache wrote while the first page was read', async () => {
				mockEthTransactionsPage.mockImplementationOnce(() => {
					ethTransactionsStore.set({
						tokenId: mockTokenId,
						transactions: createMockEthTransactions(2).map((data) => ({ data, certified: false }))
					});

					return Promise.resolve({
						transactions: createMockEthTransactions(3),
						cursor: mockHistoryCursor
					});
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
			});

			// The page reaches down to its cut only, and older pages start below the rows on screen.
			it('should add the rows between the newest page and rows the cache wrote while it was read', async () => {
				const row = ({
					hash,
					blockNumber
				}: {
					hash: string;
					blockNumber: number;
				}): Transaction => ({
					...createMockEthTransactions(1)[0],
					hash,
					blockNumber
				});

				mockEthTransactionsPage.mockImplementationOnce(() => {
					ethTransactionsStore.set({
						tokenId: mockTokenId,
						transactions: [{ data: row({ hash: '0xcached', blockNumber: 10 }), certified: false }]
					});

					return Promise.resolve({
						transactions: [row({ hash: '0x100', blockNumber: 100 })],
						cursor: mockHistoryCursor,
						newestBlock: 100
					});
				});

				mockEthTransactionsPage.mockResolvedValueOnce({
					transactions: [
						row({ hash: '0x100', blockNumber: 100 }),
						row({ hash: '0x99', blockNumber: 99 })
					]
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledTimes(2);
				expect(mockEthTransactionsPage).toHaveBeenNthCalledWith(2, {
					address: mockEthAddress,
					startBlock: 11
				});

				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data: { hash } }) => hash)).toEqual(
					['0x100', '0x99', '0xcached']
				);
			});

			// The read reached the end, so older pages have nothing left to ask, whatever the cache wrote.
			it('should keep the end of the history over rows the cache wrote while the first page was read', async () => {
				mockEthTransactionsPage.mockImplementationOnce(() => {
					ethTransactionsStore.set({
						tokenId: mockTokenId,
						transactions: createMockEthTransactions(2).map((data) => ({ data, certified: false }))
					});

					return Promise.resolve({ transactions: createMockEthTransactions(3) });
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryCursor).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					cursor: undefined
				});
			});

			// Once the cache wrote the list, older pages can run while the first load reads the history.
			it('should leave the Etherscan cursor to older pages that set it while the first page was read', async () => {
				ethTransactionsStore.set({ tokenId: mockTokenId, transactions: [] });

				mockEthTransactionsPage.mockImplementationOnce(() => {
					vi.mocked(isEtherscanHistoryCursorSet).mockReturnValue(true);

					return Promise.resolve({
						transactions: createMockEthTransactions(3),
						cursor: mockHistoryCursor
					});
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
			});

			// The cache writes the list before the first load, empty when it was empty the last time.
			it('should read on past pages with no row over a list the cache wrote empty', async () => {
				ethTransactionsStore.set({ tokenId: mockTokenId, transactions: [] });

				const firstCursor: EtherscanHistoryCursor = {
					endBlocks: { txlist: 98, txlistinternal: 98 },
					pending: []
				};

				const rows = createMockEthTransactions(2);

				mockEthTransactionsPage
					.mockResolvedValueOnce({ transactions: [], cursor: firstCursor })
					.mockResolvedValueOnce({ transactions: rows, cursor: mockHistoryCursor });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledTimes(2);

				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data: { hash } }) => hash)).toEqual(
					rows.map(({ hash }) => hash)
				);

				expect(setEtherscanHistoryCursor).toHaveBeenCalledExactlyOnceWith({
					tokenId: mockTokenId,
					cursor: mockHistoryCursor
				});
			});

			// Older pages can read the history from its newest page first, over a list the cache wrote
			// empty. They carry on from where they got: the first load neither takes them back to the
			// newest page nor reads through the history again.
			it('should read one page and leave the Etherscan cursor to older pages that read the history first', async () => {
				vi.mocked(isEtherscanHistoryCursorSet).mockReturnValue(true);

				ethTransactionsStore.set({ tokenId: mockTokenId, transactions: [] });

				mockEthTransactionsPage.mockResolvedValueOnce({
					transactions: [],
					cursor: mockHistoryCursor
				});

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress
				});

				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
			});

			it('should fetch incrementally from Etherscan using newestBlockIndex + 1', async () => {
				const storedTransactions = createMockEthTransactions(2);

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: storedTransactions,
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(150);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress,
					startBlock: 101
				});
			});

			// Etherscan cuts an answer off at a fixed number of rows, so one can stop short of the start block.
			it('should read every page down to the incremental start block, and save and show them all', async () => {
				const [newest, middle, oldest] = [150, 140, 130].map((blockNumber) => ({
					...createMockEthTransactions(1)[0],
					hash: `0x${blockNumber}`,
					blockNumber
				}));

				const nextCursor: EtherscanHistoryCursor = {
					endBlocks: { txlist: 135 },
					pending: []
				};

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: [],
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				mockEthTransactionsPage
					.mockResolvedValueOnce({ transactions: [newest], cursor: mockHistoryCursor })
					.mockResolvedValueOnce({ transactions: [middle], cursor: nextCursor })
					.mockResolvedValueOnce({ transactions: [oldest] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage.mock.calls).toEqual([
					[{ address: mockEthAddress, startBlock: 101 }],
					[{ address: mockEthAddress, startBlock: 101, cursor: mockHistoryCursor }],
					[{ address: mockEthAddress, startBlock: 101, cursor: nextCursor }]
				]);

				expect(get(ethTransactionsStore)?.[mockTokenId]?.map(({ data }) => data)).toEqual([
					newest,
					middle,
					oldest
				]);

				expect(saveEthFinalizedTransactions).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ transactions: [newest, middle, oldest] })
				);

				// Where older pages carry on is not this read's to set.
				expect(setEtherscanHistoryCursor).not.toHaveBeenCalled();
			});

			it('should drop the list when a later page down to the start block fails', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: [],
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				mockEthTransactionsPage
					.mockResolvedValueOnce({
						transactions: createMockEthTransactions(1),
						cursor: mockHistoryCursor
					})
					.mockRejectedValueOnce(new Error('Etherscan error'));

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: false });

				// Kept, the page would start the next load above the rows it did not reach.
				expect(get(ethTransactionsStore)?.[mockTokenId]).toBeNull();
				expect(saveEthFinalizedTransactions).not.toHaveBeenCalled();
			});

			it('should skip Etherscan when the chain tip is still before the incremental start block', async () => {
				const storedTransactions = createMockEthTransactions(2);

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: storedTransactions,
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(100);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).not.toHaveBeenCalled();
			});

			it('should use max block from the store when the backend has no cursor', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const existingTransactions = createMockEthTransactions(2).map((tx, i) => ({
					...tx,
					blockNumber: 300 + i
				}));

				ethTransactionsStore.set({
					tokenId: mockTokenId,
					transactions: existingTransactions.map((data) => ({
						data,
						certified: false
					}))
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(400);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).toHaveBeenCalledExactlyOnceWith({
					address: mockEthAddress,
					startBlock: 302
				});
			});

			it('should combine stored and new transactions in the store', async () => {
				const storedTransactions = createMockEthTransactions(2);
				const newTransactions = createMockEthTransactions(3);

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: storedTransactions,
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(150);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				expect(transactionStore[mockTokenId]).toEqual(
					[...newTransactions, ...storedTransactions].map((data) => ({
						data,
						certified: false
					}))
				);
			});

			it('should set only new transactions when no stored transactions exist', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const newTransactions = createMockEthTransactions(3);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				expect(transactionStore[mockTokenId]).toEqual(
					newTransactions.map((data) => ({
						data,
						certified: false
					}))
				);
			});

			it('should keep the backend cursor of the page below the one it loaded', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: createMockEthTransactions(2),
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: 60n,
					totalStored: 30n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(150);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEthBackendPaginationCursor).toHaveBeenCalledWith({
					tokenId: mockTokenId,
					nextStart: 60n
				});
			});

			it('should leave the backend cursor alone once the list has been built', async () => {
				// The periodic refresh runs the same path, so it must not send the next scroll back over
				// pages the user already has.
				ethTransactionsStore.set({
					tokenId: mockTokenId,
					transactions: createMockEthTransactions(3).map((data) => ({ data, certified: false }))
				});

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: createMockEthTransactions(2),
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: 60n,
					totalStored: 30n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(150);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(setEthBackendPaginationCursor).not.toHaveBeenCalled();
			});

			it('should keep pages already scrolled in when it refreshes', async () => {
				// Hashes are fixed and disjoint: the store deduplicates by hash, so the assertion below
				// would be at the mercy of the mock's random ones colliding.
				const pagedIn = createMockEthTransactions(4).map((transaction, index) => ({
					...transaction,
					hash: `0xpagedin${index}`
				}));

				ethTransactionsStore.set({
					tokenId: mockTokenId,
					transactions: pagedIn.map((data) => ({ data, certified: false }))
				});

				// A refresh only ever returns the newest stored page plus anything newer than it.
				const newestPage = createMockEthTransactions(2).map((transaction, index) => ({
					...transaction,
					hash: `0xnewest${index}`
				}));

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: newestPage,
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: 60n,
					totalStored: 30n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(150);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				const rows = get(ethTransactionsStore)?.[mockTokenId];

				assertNonNullish(rows);

				expect(rows).toHaveLength(pagedIn.length + newestPage.length);

				expect(rows.map(({ data: { hash } }) => hash)).toEqual(
					expect.arrayContaining(pagedIn.map(({ hash }) => hash))
				);
			});

			it('should use update method when updateOnly is true', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const existingTransactions = createMockEthTransactions(2);
				ethTransactionsStore.set({
					tokenId: mockTokenId,
					transactions: existingTransactions.map((data) => ({
						data,
						certified: false
					}))
				});

				const newTransactions = createMockEthTransactions(3);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard,
					updateOnly: true
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				expect(transactionStore[mockTokenId]).toEqual(
					[...existingTransactions, ...newTransactions].map((data) => ({
						data,
						certified: false
					}))
				);
			});

			it('should call saveEthFinalizedTransactions when new transactions have block numbers', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const newTransactions = createMockEthTransactions(3).map((tx, i) => ({
					...tx,
					blockNumber: 100 + i
				}));
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(saveEthFinalizedTransactions).toHaveBeenCalledWith({
					identity: mockIdentity,
					tokenId: { EvmNative: mockChainId },
					transactions: newTransactions,
					currentBlockNumber: 102
				});
			});

			it('should not call saveEthFinalizedTransactions when there are no new transactions', async () => {
				const storedTransactions = createMockEthTransactions(2);

				vi.mocked(loadEthUserTransactions).mockResolvedValue({
					transactions: storedTransactions,
					newestBlockIndex: 100n,
					oldestBlockIndex: 50n,
					nextStart: undefined,
					totalStored: 2n
				});

				infuraMocks.mockInfuraGetBlockNumber.mockResolvedValueOnce(100);
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: [] });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(mockEthTransactionsPage).not.toHaveBeenCalled();
				expect(saveEthFinalizedTransactions).not.toHaveBeenCalled();
			});

			it('should not call saveEthFinalizedTransactions when new transactions have no block numbers', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const newTransactions = createMockEthTransactions(2).map((tx) => ({
					...tx,
					blockNumber: undefined
				}));
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(saveEthFinalizedTransactions).not.toHaveBeenCalled();
			});

			it('should still succeed when saveEthFinalizedTransactions rejects', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const newTransactions = createMockEthTransactions(2).map((tx, i) => ({
					...tx,
					blockNumber: 200 + i
				}));
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				vi.mocked(saveEthFinalizedTransactions).mockRejectedValue(new Error('Backend save failed'));

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				expect(transactionStore[mockTokenId]).toEqual(
					newTransactions.map((data) => ({
						data,
						certified: false
					}))
				);
			});

			it('should handle Etherscan provider error gracefully', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const mockError = new Error('Etherscan error');
				mockEthTransactionsPage.mockRejectedValue(mockError);

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: false });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				expect(transactionStore[mockTokenId]).toEqual(null);

				// The list is gone, so the next load reads the history again from the newest page.
				expect(resetEtherscanHistory).toHaveBeenCalledExactlyOnceWith(mockTokenId);

				expect(trackEvent).toHaveBeenCalledWith({
					name: TRACK_COUNT_ETH_LOADING_TRANSACTIONS_ERROR,
					metadata: {
						tokenId: mockTokenId.description,
						networkId: mockNetworkId.description,
						error: mockError.toString()
					},
					warning: `${replacePlaceholders(en.transactions.error.loading_transactions_symbol, {
						$symbol: 'ETH'
					})} ${mockError}`
				});
			});

			it('should handle loadEthUserTransactions failure gracefully', async () => {
				vi.mocked(loadEthUserTransactions).mockRejectedValue(new Error('Backend read failed'));

				const result = await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(result).toEqual({ success: false });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				expect(transactionStore[mockTokenId]).toEqual(null);
			});

			it('should use max block number from new transactions for finality check', async () => {
				vi.mocked(loadEthUserTransactions).mockResolvedValue(undefined);

				const newTransactions = createMockEthTransactions(3).map((tx, i) => ({
					...tx,
					blockNumber: [50, 300, 150][i]
				}));
				mockEthTransactionsPage.mockResolvedValueOnce({ transactions: newTransactions });

				await loadEthereumTransactions({
					identity: mockIdentity,
					networkId: mockNetworkId,
					tokenId: mockTokenId,
					chainId: mockChainId,
					standard: mockStandard
				});

				expect(saveEthFinalizedTransactions).toHaveBeenCalledWith(
					expect.objectContaining({
						currentBlockNumber: 300
					})
				);
			});
		});

		describe('when token is ERC4626', () => {
			let etherscanProvidersSpy: MockInstance;

			const mockErcTransactions = vi.fn();

			beforeEach(() => {
				etherscanProvidersSpy = vi.spyOn(etherscanProvidersModule, 'etherscanProviders');

				etherscanProvidersSpy.mockReturnValue({
					erc20Transactions: mockErcTransactions
				} as unknown as EtherscanProvider);

				erc4626DefaultTokensStore.set([mockValidErc4626Token]);
			});

			afterEach(() => {
				erc4626DefaultTokensStore.set([]);
			});

			it('should replace zero address with vault address for mint transactions', async () => {
				const mintTransaction = {
					...createMockEthTransactions(1)[0],
					from: ZERO_ETH_ADDRESS,
					to: mockEthAddress
				};

				mockErcTransactions.mockResolvedValueOnce([mintTransaction]);

				const result = await loadEthereumTransactions({
					identity: undefined,
					networkId: mockValidErc4626Token.network.id,
					tokenId: mockValidErc4626Token.id,
					chainId: mockValidErc4626Token.network.chainId,
					standard: mockValidErc4626Token.standard
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				const storedTransactions = transactionStore[mockValidErc4626Token.id];
				assertNonNullish(storedTransactions);

				expect(storedTransactions[0].data.from).toBe(mockValidErc4626Token.address);
				expect(storedTransactions[0].data.to).toBe(mockEthAddress);
			});

			it('should replace zero address with vault address for burn transactions', async () => {
				const burnTransaction = {
					...createMockEthTransactions(1)[0],
					from: mockEthAddress,
					to: ZERO_ETH_ADDRESS
				};

				mockErcTransactions.mockResolvedValueOnce([burnTransaction]);

				const result = await loadEthereumTransactions({
					identity: undefined,
					networkId: mockValidErc4626Token.network.id,
					tokenId: mockValidErc4626Token.id,
					chainId: mockValidErc4626Token.network.chainId,
					standard: mockValidErc4626Token.standard
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				const storedTransactions = transactionStore[mockValidErc4626Token.id];
				assertNonNullish(storedTransactions);

				expect(storedTransactions[0].data.from).toBe(mockEthAddress);
				expect(storedTransactions[0].data.to).toBe(mockValidErc4626Token.address);
			});

			it('should not modify addresses for regular transfer transactions', async () => {
				const regularTransaction = {
					...createMockEthTransactions(1)[0],
					from: mockEthAddress,
					to: mockEthAddress
				};

				mockErcTransactions.mockResolvedValueOnce([regularTransaction]);

				const result = await loadEthereumTransactions({
					identity: undefined,
					networkId: mockValidErc4626Token.network.id,
					tokenId: mockValidErc4626Token.id,
					chainId: mockValidErc4626Token.network.chainId,
					standard: mockValidErc4626Token.standard
				});

				expect(result).toEqual({ success: true });

				const transactionStore = get(ethTransactionsStore);
				assertNonNullish(transactionStore);

				const storedTransactions = transactionStore[mockValidErc4626Token.id];
				assertNonNullish(storedTransactions);

				expect(storedTransactions[0].data.from).toBe(mockEthAddress);
				expect(storedTransactions[0].data.to).toBe(mockEthAddress);
			});
		});
	});

	describe('loadNextEthTransactionsByOldest', () => {
		const signalEnd = vi.fn();

		const storeTransactions = ({
			token,
			blockNumbers
		}: {
			token: Token;
			blockNumbers: number[];
		}) => {
			ethTransactionsStore.set({
				tokenId: token.id,
				transactions: blockNumbers.map((blockNumber, index) => ({
					data: {
						...createMockEthTransactions(1)[0],
						hash: `0x${blockNumber}-${index}`,
						blockNumber,
						timestamp: blockNumber
					},
					certified: false
				}))
			});
		};

		beforeEach(() => {
			ethTransactionsStore.reinitialize();

			signalEnd.mockClear();

			vi.mocked(loadNextEthUserTransactions).mockResolvedValue({ hasMore: false });
			vi.mocked(loadNextErc20UserTransactions).mockResolvedValue({ hasMore: false });
		});

		it('should not page a token before its first load has written its list', async () => {
			const result = await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: false });
			expect(loadNextEthUserTransactions).not.toHaveBeenCalled();
		});

		// The cache can show rows before the address is known, and the loaders' answer without one would
		// retire the token from the Activity list until the page is left.
		it.each([
			{ kind: 'native', token: ETHEREUM_TOKEN },
			{ kind: 'ERC20', token: USDC_TOKEN }
		])(
			'should neither page nor end a $kind history while the address is unknown',
			async ({ token }) => {
				ethAddressStore.reset();

				storeTransactions({ token, blockNumbers: [300, 100] });

				const result = await loadNextEthTransactionsByOldest({
					token,
					identity: mockIdentity,
					signalEnd
				});

				expect(result).toEqual({ success: false });
				expect(signalEnd).not.toHaveBeenCalled();
				expect(loadNextEthUserTransactions).not.toHaveBeenCalled();
				expect(loadNextErc20UserTransactions).not.toHaveBeenCalled();
			}
		);

		// The newest rows can all be transactions that failed, and the native loader reaches the older
		// ones from where Etherscan's lists stopped.
		it('should page a native token whose first load wrote an empty list', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [] });

			await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(loadNextEthUserTransactions).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					tokenId: ETHEREUM_TOKEN.id,
					oldestLoadedBlockNumber: undefined
				})
			);
		});

		it('should not page an ERC20 token whose list is empty', async () => {
			storeTransactions({ token: USDC_TOKEN, blockNumbers: [] });

			const result = await loadNextEthTransactionsByOldest({
				token: USDC_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: false });
			expect(loadNextErc20UserTransactions).not.toHaveBeenCalled();
		});

		it('should stop at the floor when the oldest loaded transaction is already below it', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [300, 100] });

			const result = await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				minTimestamp: 200,
				signalEnd
			});

			expect(result).toEqual({ success: false });
			expect(loadNextEthUserTransactions).not.toHaveBeenCalled();
		});

		it('should page a native token from its oldest loaded block', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [300, 100] });

			await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(loadNextEthUserTransactions).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					transactionTokenId: { EvmNative: ETHEREUM_NETWORK.chainId },
					tokenId: ETHEREUM_TOKEN.id,
					oldestLoadedBlockNumber: 100
				})
			);
		});

		it('should page an ERC20 token through its own loader', async () => {
			storeTransactions({ token: USDC_TOKEN, blockNumbers: [300, 100] });

			await loadNextEthTransactionsByOldest({
				token: USDC_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(loadNextEthUserTransactions).not.toHaveBeenCalled();

			expect(loadNextErc20UserTransactions).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					transactionTokenId: { Erc20: [USDC_TOKEN.address, USDC_TOKEN.network.chainId] },
					tokenId: USDC_TOKEN.id,
					oldestLoadedBlockNumber: 100
				})
			);
		});

		it('should signal the end when the loader reports no more pages', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [300, 100] });

			const result = await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: false });
			expect(signalEnd).toHaveBeenCalledOnce();
		});

		// The ERC-20 loader pages by block from the oldest row on screen and has no floor of its own, so
		// a page that did not reach further back is the only signal that the history is over. Trusting
		// `hasMore` alone loops.
		it('should signal the end when an ERC20 page did not reach further back', async () => {
			storeTransactions({ token: USDC_TOKEN, blockNumbers: [300, 100] });

			vi.mocked(loadNextErc20UserTransactions).mockResolvedValue({ hasMore: true });

			const result = await loadNextEthTransactionsByOldest({
				token: USDC_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: false });
			expect(signalEnd).toHaveBeenCalledOnce();
		});

		// The native loader's cursor moves on with every page, also one that brought no row: its rows
		// can all have failed, or still wait for the other list to reach them.
		it('should go on after a native page that did not reach further back', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [300, 100] });

			vi.mocked(loadNextEthUserTransactions).mockResolvedValue({ hasMore: true });

			const result = await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: true });
			expect(signalEnd).not.toHaveBeenCalled();
		});

		it('should report success when a page reached further back', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [300, 100] });

			vi.mocked(loadNextEthUserTransactions).mockImplementation(async () => {
				ethTransactionsStore.append({
					tokenId: ETHEREUM_TOKEN.id,
					transactions: [
						{
							data: { ...createMockEthTransactions(1)[0], hash: '0xolder', blockNumber: 50 },
							certified: false
						}
					]
				});

				return await Promise.resolve({ hasMore: true });
			});

			const result = await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: true });
			expect(signalEnd).not.toHaveBeenCalled();
		});

		// Signalling the end on a failed page retired the token from the Activity list until the page
		// was left, hiding history the explorer only failed to serve once.
		it('should pass a failed native page up without signalling the end', async () => {
			storeTransactions({ token: ETHEREUM_TOKEN, blockNumbers: [300, 100] });

			const mockError = new Error('Etherscan rate limit');

			vi.mocked(loadNextEthUserTransactions).mockResolvedValue({ hasMore: false, err: mockError });

			const result = await loadNextEthTransactionsByOldest({
				token: ETHEREUM_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: false, err: mockError });
			expect(signalEnd).not.toHaveBeenCalled();
		});

		it('should pass a failed ERC20 page up without signalling the end', async () => {
			storeTransactions({ token: USDC_TOKEN, blockNumbers: [300, 100] });

			const mockError = new Error('Etherscan rate limit');

			vi.mocked(loadNextErc20UserTransactions).mockResolvedValue({
				hasMore: false,
				err: mockError
			});

			const result = await loadNextEthTransactionsByOldest({
				token: USDC_TOKEN,
				identity: mockIdentity,
				signalEnd
			});

			expect(result).toEqual({ success: false, err: mockError });
			expect(signalEnd).not.toHaveBeenCalled();
		});
	});

	describe('reloadEthereumTransactions', () => {
		let etherscanProvidersSpy: MockInstance;

		const mockErc20Transactions = vi.fn();

		const {
			id: mockTokenId,
			network: { id: mockNetworkId, chainId: mockChainId },
			standard: mockStandard
		} = USDC_TOKEN;

		const mockTransactions = createMockEthTransactions(3);

		beforeEach(() => {
			etherscanProvidersSpy = vi.spyOn(etherscanProvidersModule, 'etherscanProviders');

			etherscanProvidersSpy.mockReturnValue({
				erc20Transactions: mockErc20Transactions
			} as unknown as EtherscanProvider);
		});

		it('should handle ERC20 token transactions correctly', async () => {
			mockErc20Transactions.mockResolvedValueOnce(mockTransactions);

			const existingTransactions = createMockEthTransactions(5);
			ethTransactionsStore.set({
				tokenId: mockTokenId,
				transactions: [...existingTransactions, mockTransactions[0]].map((data) => ({
					data,
					certified: false
				}))
			});

			const result = await reloadEthereumTransactions({
				identity: undefined,
				networkId: mockNetworkId,
				tokenId: mockTokenId,
				chainId: mockChainId,
				standard: mockStandard
			});

			expect(result).toEqual({ success: true });

			const transactionStore = get(ethTransactionsStore);
			assertNonNullish(transactionStore);

			expect(transactionStore[mockTokenId]).toEqual(
				[...existingTransactions, ...mockTransactions].map((data) => ({
					data,
					certified: false
				}))
			);
		});
	});
});
