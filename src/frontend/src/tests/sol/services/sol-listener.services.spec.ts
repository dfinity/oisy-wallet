import { SOLANA_MAINNET_NETWORK, SOLANA_MAINNET_NETWORK_ID } from '$env/networks/networks.sol.env';
import { getIdbBalances } from '$lib/api/idb-balances.api';
import { getIdbSolTransactions } from '$lib/api/idb-transactions.api';
import { balancesStore } from '$lib/stores/balances.store';
import type { TokenId } from '$lib/types/token';
import { parseTokenId } from '$lib/validation/token.validation';
import {
	syncWallet,
	syncWalletError,
	syncWalletFromCache
} from '$sol/services/sol-listener.services';
import * as solTransactionsServices from '$sol/services/sol-transactions.services';
import { reportUnreadableSolTransactions } from '$sol/services/sol-unreadable-transactions.services';
import {
	solTransactionsStore,
	type SolCertifiedTransaction
} from '$sol/stores/sol-transactions.store';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import type { SolAddress } from '$sol/types/address';
import { SolanaNetworks } from '$sol/types/network';
import type { SolNetworkBalances } from '$sol/types/sol-balance';
import type {
	SolPostMessageDataResponseWallet,
	SolWalletRouting
} from '$sol/types/sol-post-message';
import type { SolResolvedTransaction, SolTransactionUi } from '$sol/types/sol-transaction';
import type { SplTokenAddress } from '$sol/types/spl';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockSolSignatureResponse } from '$tests/mocks/sol-signatures.mock';
import { createMockSolTransactionsUi } from '$tests/mocks/sol-transactions.mock';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockAtaAddress3,
	mockSolAddress,
	mockSolAddress2,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { isNullish, jsonReplacer } from '@dfinity/utils';
import { SOLANA_ERROR__JSON_RPC__SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION } from '@solana/kit';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock(import('$lib/api/idb-transactions.api'), async (importOriginal) => ({
	...(await importOriginal()),
	getIdbSolTransactions: vi.fn()
}));

vi.mock(import('$lib/api/idb-balances.api'), async (importOriginal) => ({
	...(await importOriginal()),
	getIdbBalances: vi.fn()
}));

vi.mock('$sol/services/sol-unreadable-transactions.services', () => ({
	reportUnreadableSolTransactions: vi.fn()
}));

describe('sol-listener.services', () => {
	const nativeTokenId: TokenId = parseTokenId('nativeTokenId');
	const splTokenId: TokenId = parseTokenId('splTokenId');
	const splTokenId2: TokenId = parseTokenId('splTokenId2');
	const tokenIds = [nativeTokenId, splTokenId, splTokenId2];

	const mint: SplTokenAddress = mockSplAddress;
	const mint2: SplTokenAddress = mockSolAddress2;

	// The wallet is the source of native SOL, each associated token account the source of its mint.
	const routing: SolWalletRouting = {
		network: SOLANA_MAINNET_NETWORK,
		nativeTokenId,
		splTokenIds: new Map([
			[mint, splTokenId],
			[mint2, splTokenId2]
		]),
		sourceTokens: new Map<SolAddress, SplTokenAddress | null>([
			[mockSolAddress, null],
			[mockAtaAddress, mint],
			[mockAtaAddress2, mint2]
		])
	};

	const mockBalances: SolNetworkBalances = { sol: 1000n, spl: { [mint]: 5n, [mint2]: 7n } };

	const mockPostMessage = ({
		balances = mockBalances,
		transactions = []
	}: {
		balances?: SolNetworkBalances;
		transactions?: SolResolvedTransaction[];
	}): SolPostMessageDataResponseWallet => ({
		wallet: {
			balances,
			newTransactions: JSON.stringify(transactions, jsonReplacer)
		}
	});

	const toCertified = (transaction: SolTransactionUi): SolCertifiedTransaction => ({
		data: transaction,
		certified: false
	});

	const [transaction, transaction2] = createMockSolTransactionsUi(2);

	const storedTransactions = (tokenId: TokenId) => get(solTransactionsStore)?.[tokenId];

	beforeEach(() => {
		vi.clearAllMocks();

		tokenIds.forEach((tokenId) => {
			balancesStore.reset(tokenId);
			solTransactionsStore.reset(tokenId);
		});

		splScaledUiAmountStore.reset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('syncWallet', () => {
		it('should set the SOL balance on the native token and each SPL balance on the token of its mint', async () => {
			vi.useFakeTimers();

			syncWallet({ data: mockPostMessage({}), routing });

			await vi.runAllTimersAsync();

			const balances = get(balancesStore);

			expect(balances?.[nativeTokenId]).toEqual({ data: 1000n, certified: false });
			expect(balances?.[splTokenId]).toEqual({ data: 5n, certified: false });
			expect(balances?.[splTokenId2]).toEqual({ data: 7n, certified: false });
		});

		it('should keep the scaled UI amounts the balances were read with, per network', () => {
			const config = {
				multiplier: 1,
				newMultiplier: 10,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 8
			};

			syncWallet({
				data: mockPostMessage({
					balances: { ...mockBalances, scaledUiAmounts: { [mint]: { config, slot: 1n } } }
				}),
				routing
			});

			expect(get(splScaledUiAmountStore)[SolanaNetworks.mainnet]?.[mint]).toStrictEqual(config);
			expect(get(splScaledUiAmountStore)[SolanaNetworks.devnet]?.[mint]).toBeUndefined();
		});

		it('should keep the scaled UI amounts the worker read for its records, under a later read of the balances', () => {
			const read = {
				multiplier: 1,
				newMultiplier: 1,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 8
			};
			const latest = {
				multiplier: 1,
				newMultiplier: 10,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 8
			};

			const { wallet } = mockPostMessage({
				balances: { ...mockBalances, scaledUiAmounts: { [mint]: { config: latest, slot: 2n } } }
			});

			syncWallet({
				data: {
					wallet: {
						...wallet,
						transactionsScaledUiAmounts: {
							[mint]: { config: read, slot: 1n },
							[mockAtaAddress3]: { config: read, slot: 1n }
						}
					}
				},
				routing
			});

			const scaled = get(splScaledUiAmountStore)[SolanaNetworks.mainnet];

			expect(scaled?.[mockAtaAddress3]).toStrictEqual(read);
			expect(scaled?.[mint]).toStrictEqual(latest);
		});

		it('should leave a read of a later slot in place when the worker posts an older one, and state the balance with it', () => {
			vi.useFakeTimers();

			const later = {
				multiplier: 20,
				newMultiplier: 20,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 8
			};

			splScaledUiAmountStore.set({
				network: SolanaNetworks.mainnet,
				reads: { [mint]: { config: later, slot: 200n } }
			});

			const receivedAt = splScaledUiAmountStore.receivedAt({
				network: SolanaNetworks.mainnet,
				address: mint
			});

			vi.advanceTimersByTime(30_000);

			// 100,000,000 raw units of an 8-decimal mint, which the worker scaled tenfold.
			const { wallet } = mockPostMessage({
				balances: {
					...mockBalances,
					spl: { ...mockBalances.spl, [mint]: 1_000_000_000n },
					scaledUiAmounts: {
						[mint]: {
							config: { ...later, multiplier: 10, newMultiplier: 10 },
							slot: 100n
						}
					},
					rawAmounts: { [mint]: 100_000_000n }
				}
			});

			// What the listener writes: the store flushes its writes later, with another test's timers.
			const spyBatchSet = vi.spyOn(balancesStore, 'batchSet');

			syncWallet({
				data: {
					wallet: {
						...wallet,
						transactionsScaledUiAmounts: {
							[mint]: { config: { ...later, multiplier: 10, newMultiplier: 10 }, slot: 150n }
						}
					}
				},
				routing
			});

			expect(get(splScaledUiAmountStore)[SolanaNetworks.mainnet]?.[mint]).toStrictEqual(later);
			expect(
				splScaledUiAmountStore.receivedAt({ network: SolanaNetworks.mainnet, address: mint })
			).toBe(receivedAt);

			// Twentyfold, as the multiplier the UI keeps and converts what the user types with.
			expect(spyBatchSet).toHaveBeenCalledWith({
				id: splTokenId,
				data: { data: 2_000_000_000n, certified: false }
			});

			spyBatchSet.mockRestore();
		});

		it('should keep the names the worker read for its records', () => {
			const named = { name: 'Named Token', symbol: 'NAMED' };

			const { wallet } = mockPostMessage({});

			syncWallet({
				data: { wallet: { ...wallet, transactionsTokenMetadata: { [mockAtaAddress3]: named } } },
				routing
			});

			expect(get(splTokenMetadataStore)[SolanaNetworks.mainnet]?.[mockAtaAddress3]).toStrictEqual(
				named
			);
		});

		it('should keep a name the UI holds when the worker posts its mint as unnamed', () => {
			const named = { name: 'Named Token', symbol: 'NAMED' };

			splTokenMetadataStore.set({
				network: SolanaNetworks.mainnet,
				metadata: { [mockAtaAddress3]: named }
			});

			// What the worker holds for a mint whose read came back without its account.
			const { wallet } = mockPostMessage({});

			syncWallet({
				data: {
					wallet: {
						...wallet,
						transactionsTokenMetadata: { [mockAtaAddress3]: { name: '', symbol: '' } }
					}
				},
				routing
			});

			expect(get(splTokenMetadataStore)[SolanaNetworks.mainnet]?.[mockAtaAddress3]).toStrictEqual(
				named
			);
		});

		// A mint can be removed at zero supply and created again at its address with the other
		// configuration, so a read without a multiplier and a read with one can follow each other.
		describe('a mint created again with the other configuration', () => {
			const tenfold = {
				multiplier: 10,
				newMultiplier: 10,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 8
			};

			const syncPlainBalance = (slot: bigint) =>
				syncWallet({
					data: mockPostMessage({
						balances: {
							...mockBalances,
							spl: { ...mockBalances.spl, [mint]: 100_000_000n },
							scaledUiAmounts: { [mint]: { config: null, slot } },
							rawAmounts: { [mint]: 100_000_000n }
						}
					}),
					routing
				});

			it('should drop an older multiplier for a later read without one, and state the balance as posted', () => {
				splScaledUiAmountStore.set({
					network: SolanaNetworks.mainnet,
					reads: { [mint]: { config: tenfold, slot: 100n } }
				});

				const spyBatchSet = vi.spyOn(balancesStore, 'batchSet');

				syncPlainBalance(200n);

				expect(get(splScaledUiAmountStore)[SolanaNetworks.mainnet]?.[mint]).toBeNull();
				expect(spyBatchSet).toHaveBeenCalledWith({
					id: splTokenId,
					data: { data: 100_000_000n, certified: false }
				});

				spyBatchSet.mockRestore();
			});

			it('should state a balance read without a multiplier with a later one, from its raw amount', () => {
				splScaledUiAmountStore.set({
					network: SolanaNetworks.mainnet,
					reads: { [mint]: { config: tenfold, slot: 200n } }
				});

				const spyBatchSet = vi.spyOn(balancesStore, 'batchSet');

				syncPlainBalance(100n);

				expect(get(splScaledUiAmountStore)[SolanaNetworks.mainnet]?.[mint]).toStrictEqual(tenfold);
				// Tenfold, as the multiplier the UI keeps and converts what the user types with.
				expect(spyBatchSet).toHaveBeenCalledWith({
					id: splTokenId,
					data: { data: 1_000_000_000n, certified: false }
				});

				spyBatchSet.mockRestore();
			});

			it('should state an older scaled balance unscaled after a later read without a multiplier', () => {
				splScaledUiAmountStore.set({
					network: SolanaNetworks.mainnet,
					reads: { [mint]: { config: null, slot: 200n } }
				});

				const spyBatchSet = vi.spyOn(balancesStore, 'batchSet');

				// Read at slot 100, while the mint still scaled tenfold.
				syncWallet({
					data: mockPostMessage({
						balances: {
							...mockBalances,
							spl: { ...mockBalances.spl, [mint]: 1_000_000_000n },
							scaledUiAmounts: { [mint]: { config: tenfold, slot: 100n } },
							rawAmounts: { [mint]: 100_000_000n }
						}
					}),
					routing
				});

				expect(get(splScaledUiAmountStore)[SolanaNetworks.mainnet]?.[mint]).toBeNull();
				expect(spyBatchSet).toHaveBeenCalledWith({
					id: splTokenId,
					data: { data: 100_000_000n, certified: false }
				});

				spyBatchSet.mockRestore();
			});
		});

		// The balances leave out a mint whose account could not be read, so as not to report zero for a
		// balance the user may well hold.
		it('should keep the balance of an SPL token whose mint the balances leave out', async () => {
			vi.useFakeTimers();

			balancesStore.set({ id: splTokenId2, data: { data: 9n, certified: false } });

			syncWallet({
				data: mockPostMessage({ balances: { sol: 1000n, spl: { [mint]: 5n } } }),
				routing
			});

			await vi.runAllTimersAsync();

			expect(get(balancesStore)?.[splTokenId2]).toEqual({ data: 9n, certified: false });
		});

		it('should write a record to the token of the source that returned it', () => {
			syncWallet({
				data: mockPostMessage({ transactions: [{ transaction, sources: [mockAtaAddress] }] }),
				routing
			});

			expect(storedTransactions(splTokenId)).toEqual([toCertified(transaction)]);
			expect(storedTransactions(nativeTokenId)).toEqual([]);
			expect(storedTransactions(splTokenId2)).toEqual([]);
		});

		it('should write a record returned by the wallet and two token accounts to all three tokens', () => {
			syncWallet({
				data: mockPostMessage({
					transactions: [
						{ transaction, sources: [mockSolAddress, mockAtaAddress, mockAtaAddress2] }
					]
				}),
				routing
			});

			tokenIds.forEach((tokenId) =>
				expect(storedTransactions(tokenId)).toEqual([toCertified(transaction)])
			);
		});

		it('should drop a record from a source the routing does not know', () => {
			syncWallet({
				data: mockPostMessage({ transactions: [{ transaction, sources: [mockAtaAddress3] }] }),
				routing
			});

			tokenIds.forEach((tokenId) => expect(storedTransactions(tokenId)).toEqual([]));
		});

		// A token without an entry in the store is still loading.
		it('should give every token of the network a list, even an empty one', () => {
			syncWallet({ data: mockPostMessage({}), routing });

			tokenIds.forEach((tokenId) => expect(storedTransactions(tokenId)).toEqual([]));
		});

		describe('transactions the RPC refused to return', () => {
			const refused = mockSolSignatureResponse().signature;

			const withUnreadable = (sources: SolAddress[]): SolPostMessageDataResponseWallet => ({
				wallet: {
					...mockPostMessage({}).wallet,
					unreadableTransactions: [
						{
							signature: refused,
							sources,
							reason: 'refused',
							errorCode: SOLANA_ERROR__JSON_RPC__SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION
						}
					]
				}
			});

			it('should report one for the tokens of the sources that returned it, on the network', () => {
				syncWallet({ data: withUnreadable([mockSolAddress, mockAtaAddress2]), routing });

				expect(reportUnreadableSolTransactions).toHaveBeenCalledExactlyOnceWith({
					transactions: [
						{
							signature: refused,
							reason: 'refused',
							errorCode: SOLANA_ERROR__JSON_RPC__SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION,
							network: SOLANA_MAINNET_NETWORK,
							tokenIds: [nativeTokenId, splTokenId2]
						}
					]
				});
			});

			it('should report one from a source the routing does not know for no token', () => {
				syncWallet({ data: withUnreadable([mockAtaAddress3]), routing });

				expect(reportUnreadableSolTransactions).toHaveBeenCalledExactlyOnceWith({
					transactions: [expect.objectContaining({ signature: refused, tokenIds: [] })]
				});
			});

			it('should still write the records of the tick', () => {
				syncWallet({
					data: {
						wallet: {
							...withUnreadable([mockSolAddress]).wallet,
							newTransactions: JSON.stringify(
								[{ transaction, sources: [mockSolAddress] }],
								jsonReplacer
							)
						}
					},
					routing
				});

				expect(storedTransactions(nativeTokenId)).toEqual([toCertified(transaction)]);
			});

			it('should report nothing for a tick without any', () => {
				syncWallet({ data: mockPostMessage({}), routing });

				expect(reportUnreadableSolTransactions).not.toHaveBeenCalled();
			});
		});

		describe('when the history was unavailable', () => {
			const unavailable: SolPostMessageDataResponseWallet = {
				wallet: { ...mockPostMessage({}).wallet, transactionsUnavailable: true }
			};

			// Balances are flushed on the next frame, which may already be scheduled by an earlier test.
			it('should still set the balances', async () => {
				syncWallet({ data: unavailable, routing });

				await vi.waitFor(() => {
					expect(get(balancesStore)?.[nativeTokenId]).toEqual({ data: 1000n, certified: false });
					expect(get(balancesStore)?.[splTokenId]).toEqual({ data: 5n, certified: false });
				});
			});

			it('should keep the records a token holds', () => {
				solTransactionsStore.set({
					tokenId: nativeTokenId,
					transactions: [toCertified(transaction2)]
				});

				syncWallet({ data: unavailable, routing });

				expect(storedTransactions(nativeTokenId)).toEqual([toCertified(transaction2)]);
			});

			// An empty list would read as a token without any history.
			it('should leave a token whose history never loaded still loading', () => {
				const before = tokenIds.map(storedTransactions);

				syncWallet({ data: unavailable, routing });

				expect(tokenIds.map(storedTransactions)).toEqual(before);
				expect(before.every(isNullish)).toBeTruthy();
			});
		});

		it('should prepend new records to the ones a token holds', () => {
			solTransactionsStore.set({
				tokenId: nativeTokenId,
				transactions: [toCertified(transaction2)]
			});

			syncWallet({
				data: mockPostMessage({ transactions: [{ transaction, sources: [mockSolAddress] }] }),
				routing
			});

			expect(storedTransactions(nativeTokenId)).toEqual([
				toCertified(transaction),
				toCertified(transaction2)
			]);
		});

		// Older builds stored one row per instruction (`<signature>-<index>`); the worker emits one
		// record per signature, so those rows must go once the record arrives.
		describe('stale per-instruction rows', () => {
			const signature = String(transaction.signature);

			const withId = (id: string): SolCertifiedTransaction => toCertified({ ...transaction, id });

			const instructionRows = [withId(`${signature}-0`), withId(`${signature}-1`)];
			const record = withId(signature);
			const otherRecord = toCertified(transaction2);

			const syncRecord = (sources: SolAddress[]) =>
				syncWallet({
					data: mockPostMessage({ transactions: [{ transaction: record.data, sources }] }),
					routing
				});

			it('should replace the per-instruction rows of a signature with its record', () => {
				solTransactionsStore.set({ tokenId: nativeTokenId, transactions: instructionRows });

				syncRecord([mockSolAddress]);

				expect(storedTransactions(nativeTokenId)).toEqual([record]);
			});

			it('should keep the rows of other signatures', () => {
				solTransactionsStore.set({
					tokenId: nativeTokenId,
					transactions: [...instructionRows, otherRecord]
				});

				syncRecord([mockSolAddress]);

				expect(storedTransactions(nativeTokenId)).toEqual([record, otherRecord]);
			});

			it('should not duplicate a record re-sent with the same id', () => {
				solTransactionsStore.set({ tokenId: nativeTokenId, transactions: [record, otherRecord] });

				syncRecord([mockSolAddress]);

				expect(storedTransactions(nativeTokenId)).toEqual([record, otherRecord]);
			});

			it('should replace the per-instruction rows in every token the record reaches', () => {
				solTransactionsStore.set({ tokenId: nativeTokenId, transactions: instructionRows });
				solTransactionsStore.set({ tokenId: splTokenId, transactions: instructionRows });

				syncRecord([mockSolAddress, mockAtaAddress]);

				expect(storedTransactions(nativeTokenId)).toEqual([record]);
				expect(storedTransactions(splTokenId)).toEqual([record]);
			});
		});
	});

	describe('syncWalletError', () => {
		beforeEach(() => {
			syncWallet({
				data: mockPostMessage({ transactions: [{ transaction, sources: [mockSolAddress] }] }),
				routing
			});
		});

		it('should reset balanceStore on error', () => {
			syncWalletError({ error: 'test error', tokenId: nativeTokenId, hideToast: true });

			expect(get(balancesStore)?.[nativeTokenId]).toBeNull();
		});

		it('should reset transactionsStore on error', () => {
			syncWalletError({ error: 'test error', tokenId: nativeTokenId, hideToast: true });

			expect(storedTransactions(nativeTokenId)).toBeNull();
		});

		it('should leave the other tokens alone', () => {
			balancesStore.set({ id: splTokenId, data: { data: 5n, certified: false } });

			syncWalletError({ error: 'test error', tokenId: nativeTokenId, hideToast: true });

			expect(get(balancesStore)?.[splTokenId]).toEqual({ data: 5n, certified: false });
			expect(storedTransactions(splTokenId)).toEqual([]);
		});

		it('should log a warning if hideToast is true', () => {
			syncWalletError({ error: 'test error', tokenId: nativeTokenId, hideToast: true });

			expect(console.warn).toHaveBeenCalled();
		});
	});

	describe('syncWalletFromCache', () => {
		let spyLoadSolTransactionMints: MockInstance<
			typeof solTransactionsServices.loadSolTransactionMints
		>;

		beforeEach(() => {
			mockAuthStore();

			vi.mocked(getIdbBalances).mockResolvedValue(undefined);

			spyLoadSolTransactionMints = vi
				.spyOn(solTransactionsServices, 'loadSolTransactionMints')
				.mockResolvedValue();
		});

		afterEach(() => {
			spyLoadSolTransactionMints.mockRestore();
		});

		// Cached records reach the activity without the main thread reading their mints.
		it('should read the names and scaled UI amounts of the mints cached records mention', async () => {
			const [cached] = createMockSolTransactionsUi(1);

			vi.mocked(getIdbSolTransactions).mockResolvedValue([
				{
					...cached,
					summary: { kind: 'receive' as const },
					netChanges: [{ tokenAddress: mockAtaAddress3, delta: 1n }]
				}
			]);

			await syncWalletFromCache({ tokenId: nativeTokenId, networkId: SOLANA_MAINNET_NETWORK_ID });

			expect(spyLoadSolTransactionMints).toHaveBeenCalledExactlyOnceWith({
				tokenAddresses: [mockAtaAddress3],
				network: SolanaNetworks.mainnet
			});
		});

		it('should read nothing for cached records that mention no mint', async () => {
			const [cached] = createMockSolTransactionsUi(1);

			vi.mocked(getIdbSolTransactions).mockResolvedValue([
				{ ...cached, summary: { kind: 'send' as const } }
			]);

			await syncWalletFromCache({ tokenId: nativeTokenId, networkId: SOLANA_MAINNET_NETWORK_ID });

			expect(spyLoadSolTransactionMints).not.toHaveBeenCalled();
		});

		// Earlier versions cached the backend copy of a record, which has no summary. It is not
		// what the chain says, so it must not reach the store.
		it('should leave out cached records that were not derived from chain data', async () => {
			const [derived, restored] = createMockSolTransactionsUi(2);
			const derivedRecord = { ...derived, summary: { kind: 'send' as const } };

			vi.mocked(getIdbSolTransactions).mockResolvedValue([
				derivedRecord,
				{ ...restored, summary: undefined }
			]);

			await syncWalletFromCache({ tokenId: nativeTokenId, networkId: SOLANA_MAINNET_NETWORK_ID });

			expect(storedTransactions(nativeTokenId)).toEqual([
				{ data: derivedRecord, certified: false }
			]);
		});

		// Earlier versions read a self-transfer of a token without its decimals, and the row states
		// its amount in the wrong ones. Deriving it again reads them from the token balances.
		it('should leave out cached self-transfers of a token without its decimals', async () => {
			const [scaled, unscaled, native] = createMockSolTransactionsUi(3);
			const scaledRecord = {
				...scaled,
				summary: {
					kind: 'self' as const,
					spent: { delta: -1_000_000_000n, tokenAddress: mockSplAddress, decimals: 6 }
				}
			};
			const nativeRecord = {
				...native,
				summary: { kind: 'self' as const, spent: { delta: -2_000_000_000n } }
			};

			vi.mocked(getIdbSolTransactions).mockResolvedValue([
				scaledRecord,
				{
					...unscaled,
					summary: {
						kind: 'self' as const,
						spent: { delta: -1_000_000_000n, tokenAddress: mockSplAddress }
					}
				},
				nativeRecord
			]);

			await syncWalletFromCache({ tokenId: nativeTokenId, networkId: SOLANA_MAINNET_NETWORK_ID });

			expect(storedTransactions(nativeTokenId)).toEqual([
				{ data: scaledRecord, certified: false },
				{ data: nativeRecord, certified: false }
			]);
		});
	});
});
