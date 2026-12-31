import { btcTransactionsStore } from '$btc/stores/btc-transactions.store';
import { USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-polygon/tokens-erc20/tokens.usdc.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import { icTransactionsStore } from '$icp/stores/ic-transactions.store';
import type { IcToken } from '$icp/types/ic-token';
import {
	clearIdbBtcTransactions,
	clearIdbEthTransactions,
	clearIdbIcTransactions,
	clearIdbSolTransactions,
	getIdbBtcTransactions,
	getIdbEthTransactions,
	getIdbIcTransactions,
	getIdbSolTransactions,
	setIdbBtcTransactions,
	setIdbEthTransactions,
	setIdbIcTransactions,
	setIdbSolTransactions,
	setIdbTransactionsStore
} from '$lib/api/idb-transactions.api';
import { parseTokenId } from '$lib/validation/token.validation';
import { solTransactionsStore } from '$sol/stores/sol-transactions.store';
import { createMockBtcTransactionsUi } from '$tests/mocks/blockchain-transactions.mock';
import { createMockEthTransactions } from '$tests/mocks/eth-transactions.mock';
import { mockValidIcrcToken } from '$tests/mocks/ic-tokens.mock';
import { createMockIcTransactionsUi } from '$tests/mocks/ic-transactions.mock';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import { createMockSolTransactionsUi } from '$tests/mocks/sol-transactions.mock';
import * as idbKeyval from 'idb-keyval';
import { createStore } from 'idb-keyval';
import { get } from 'svelte/store';

vi.mock('$app/environment', () => ({
	browser: true
}));

describe('idb-transactions.api', () => {
	const mockIdbTransactionsStore = createStore('mock-store', 'mock-store');

	const mockToken1 = ETHEREUM_TOKEN;
	const mockToken2 = BTC_MAINNET_TOKEN;
	const mockToken3 = USDC_TOKEN;
	const mockToken4 = ICP_TOKEN;
	const mockToken5 = SOLANA_TOKEN;
	const mockTokens = [mockToken1, mockToken2, mockToken3, mockToken4, mockToken5];

	const mockTransactions1 = createMockEthTransactions(3);
	const mockTransactions2 = createMockBtcTransactionsUi(7);
	const mockCertifiedTransactions2 = mockTransactions2.map((transaction) => ({
		data: transaction,
		certified: false
	}));
	const mockTransactions3 = createMockEthTransactions(5);

	const mockParams = {
		identity: mockIdentity,
		idbTransactionsStore: mockIdbTransactionsStore,
		tokens: mockTokens
	};

	beforeEach(() => {
		vi.clearAllMocks();

		ethTransactionsStore.reset(mockToken1.id);
		ethTransactionsStore.reset(mockToken3.id);

		ethTransactionsStore.set({
			tokenId: mockToken1.id,
			transactions: mockTransactions1.map((data) => ({
				data,
				certified: false
			}))
		});
		ethTransactionsStore.set({
			tokenId: mockToken3.id,
			transactions: mockTransactions3.map((data) => ({
				data,
				certified: false
			}))
		});

		btcTransactionsStore.reset(mockToken2.id);

		btcTransactionsStore.append({
			tokenId: mockToken2.id,
			transactions: mockCertifiedTransactions2
		});

		icTransactionsStore.reset(mockToken4.id);

		solTransactionsStore.reset(mockToken5.id);
	});

	describe('setIdbTransactionsStore', () => {
		it('should not set the transactions in the IDB if the identity is nullish', async () => {
			await setIdbTransactionsStore({
				...mockParams,
				identity: null,
				transactionsStoreData: get(ethTransactionsStore)
			});

			expect(idbKeyval.set).not.toHaveBeenCalled();

			await setIdbTransactionsStore({
				...mockParams,
				identity: undefined,
				transactionsStoreData: get(ethTransactionsStore)
			});

			expect(idbKeyval.set).not.toHaveBeenCalled();
		});

		it('should not set the transactions in the IDB if the transactions store data is nullish', async () => {
			await setIdbTransactionsStore({
				...mockParams,
				transactionsStoreData: undefined
			});

			expect(idbKeyval.set).not.toHaveBeenCalled();
		});

		it('should set the transactions in the IDB', async () => {
			await setIdbTransactionsStore({
				...mockParams,
				transactionsStoreData: get(ethTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledTimes(2);
			expect(idbKeyval.set).toHaveBeenNthCalledWith(
				1,
				[
					mockIdentity.getPrincipal().toText(),
					mockToken1.id.description,
					mockToken1.network.id.description
				],
				mockTransactions1,
				mockIdbTransactionsStore
			);
			expect(idbKeyval.set).toHaveBeenNthCalledWith(
				2,
				[
					mockIdentity.getPrincipal().toText(),
					mockToken3.id.description,
					mockToken3.network.id.description
				],
				mockTransactions3,
				mockIdbTransactionsStore
			);
		});

		it('should set the certified transactions in the IDB', async () => {
			await setIdbTransactionsStore({
				...mockParams,
				transactionsStoreData: get(btcTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockToken2.id.description,
					mockToken2.network.id.description
				],
				mockTransactions2,
				mockIdbTransactionsStore
			);
		});

		it('should not set the transactions in the IDB if the transactions are nullish for one token', async () => {
			ethTransactionsStore.nullify(mockToken1.id);

			await setIdbTransactionsStore({
				...mockParams,
				transactionsStoreData: get(ethTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockToken3.id.description,
					mockToken3.network.id.description
				],
				mockTransactions3,
				mockIdbTransactionsStore
			);
		});

		it('should not set the transactions in the IDB if the transactions are nullish for all tokens', async () => {
			ethTransactionsStore.nullify(mockToken1.id);
			ethTransactionsStore.nullify(mockToken3.id);

			await setIdbTransactionsStore({
				...mockParams,
				transactionsStoreData: get(ethTransactionsStore)
			});

			expect(idbKeyval.set).not.toHaveBeenCalled();
		});

		it('should ignore errors if a single token throws', async () => {
			vi.mocked(idbKeyval.set).mockRejectedValueOnce(new Error('Mocked error'));

			await expect(
				setIdbTransactionsStore({
					...mockParams,
					transactionsStoreData: get(ethTransactionsStore)
				})
			).resolves.not.toThrow();

			expect(idbKeyval.set).toHaveBeenCalledTimes(2);
		});
	});

	describe('getIdbBtcTransactions', () => {
		it('should get BTC transactions', async () => {
			vi.mocked(idbKeyval.get).mockResolvedValue(mockTokens);

			const result = await getIdbBtcTransactions({
				principal: mockPrincipal,
				tokenId: mockToken1.id,
				networkId: mockToken1.network.id
			});

			expect(result).toEqual(mockTokens);
			expect(idbKeyval.get).toHaveBeenCalledWith(
				[mockPrincipal.toText(), mockToken1.id.description, mockToken1.network.id.description],
				expect.any(Object)
			);
		});
	});

	describe('getIdbEthTransactions', () => {
		const getParams = {
			principal: mockPrincipal,
			tokenId: mockToken1.id,
			networkId: mockToken1.network.id
		};

		it('should get ETH transactions', async () => {
			vi.mocked(idbKeyval.get).mockResolvedValue(mockTransactions1);

			const result = await getIdbEthTransactions(getParams);

			expect(result).toEqual(mockTransactions1);
			expect(idbKeyval.get).toHaveBeenCalledWith(
				[mockPrincipal.toText(), mockToken1.id.description, mockToken1.network.id.description],
				expect.any(Object)
			);
		});

		// The send flow's rows carry a `pendingTimestamp` and whatever block the provider gave: none,
		// 0 for a missing one, or the block the transaction was already mined in.
		it.each([
			{ blockNumber: 0, pendingTimestamp: 1_000 },
			{ blockNumber: undefined, pendingTimestamp: 1_000 },
			{ blockNumber: 456, pendingTimestamp: 1_000 },
			{ blockNumber: 0, pendingTimestamp: undefined }
		])(
			'should not restore a row with block number $blockNumber and pending timestamp $pendingTimestamp',
			async ({ blockNumber, pendingTimestamp }) => {
				vi.mocked(idbKeyval.get).mockResolvedValue([
					...mockTransactions1,
					{ ...mockTransactions1[0], hash: '0xpending', blockNumber, pendingTimestamp }
				]);

				const result = await getIdbEthTransactions(getParams);

				expect(result).toEqual(mockTransactions1);
			}
		);

		it('should return nothing when nothing is cached', async () => {
			vi.mocked(idbKeyval.get).mockResolvedValue(undefined);

			const result = await getIdbEthTransactions(getParams);

			expect(result).toBeUndefined();
		});
	});

	describe('getIdbIcTransactions', () => {
		it('should get IC transactions by Ledger and Index canister', async () => {
			vi.mocked(idbKeyval.get).mockResolvedValue(mockTokens);

			const result = await getIdbIcTransactions({
				principal: mockPrincipal,
				ledgerCanisterId: mockToken4.ledgerCanisterId,
				indexCanisterId: mockToken4.indexCanisterId,
				networkId: mockToken4.network.id
			});

			expect(result).toEqual(mockTokens);
			expect(idbKeyval.get).toHaveBeenCalledExactlyOnceWith(
				[
					mockPrincipal.toText(),
					mockToken4.ledgerCanisterId,
					mockToken4.indexCanisterId,
					mockToken4.network.id.description
				],
				expect.any(Object)
			);
		});

		it('should get IC transactions by Ledger canister alone for a token without an Index canister', async () => {
			vi.mocked(idbKeyval.get).mockResolvedValue(mockTokens);

			const result = await getIdbIcTransactions({
				principal: mockPrincipal,
				ledgerCanisterId: mockValidIcrcToken.ledgerCanisterId,
				networkId: mockValidIcrcToken.network.id
			});

			expect(result).toEqual(mockTokens);
			expect(idbKeyval.get).toHaveBeenCalledExactlyOnceWith(
				[
					mockPrincipal.toText(),
					mockValidIcrcToken.ledgerCanisterId,
					mockValidIcrcToken.network.id.description
				],
				expect.any(Object)
			);
		});
	});

	describe('getIdbSolTransactions', () => {
		it('should get SOL transactions', async () => {
			vi.mocked(idbKeyval.get).mockResolvedValue(mockTokens);

			const result = await getIdbSolTransactions({
				principal: mockPrincipal,
				tokenId: mockToken1.id,
				networkId: mockToken1.network.id
			});

			expect(result).toEqual(mockTokens);
			expect(idbKeyval.get).toHaveBeenCalledWith(
				[mockPrincipal.toText(), mockToken1.id.description, mockToken1.network.id.description],
				expect.any(Object)
			);
		});
	});

	describe('clearIdbBtcTransactions', () => {
		it('should clear BTC transactions', async () => {
			await clearIdbBtcTransactions();

			expect(idbKeyval.clear).toHaveBeenCalledExactlyOnceWith(expect.any(Object));
		});
	});

	describe('clearIdbEthTransactions', () => {
		it('should clear ETH transactions', async () => {
			await clearIdbEthTransactions();

			expect(idbKeyval.clear).toHaveBeenCalledExactlyOnceWith(expect.any(Object));
		});
	});

	describe('clearIdbIcTransactions', () => {
		it('should clear IC transactions', async () => {
			await clearIdbIcTransactions();

			expect(idbKeyval.clear).toHaveBeenCalledExactlyOnceWith(expect.any(Object));
		});
	});

	describe('clearIdbSolTransactions', () => {
		it('should clear SOL transactions', async () => {
			await clearIdbSolTransactions();

			expect(idbKeyval.clear).toHaveBeenCalledExactlyOnceWith(expect.any(Object));
		});
	});

	describe('setIdbBtcTransactions', () => {
		it('should delegate to setIdbTransactionsStore with btc store', async () => {
			await setIdbBtcTransactions({
				identity: mockIdentity,
				tokens: [mockToken2],
				transactionsStoreData: get(btcTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockToken2.id.description,
					mockToken2.network.id.description
				],
				mockTransactions2,
				expect.any(Object)
			);
		});
	});

	describe('setIdbEthTransactions', () => {
		it('should delegate to setIdbTransactionsStore with eth store', async () => {
			await setIdbEthTransactions({
				identity: mockIdentity,
				tokens: [mockToken1],
				transactionsStoreData: get(ethTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockToken1.id.description,
					mockToken1.network.id.description
				],
				mockTransactions1,
				expect.any(Object)
			);
		});
	});

	it('keeps IC transactions in a versioned database, so caches saved by symbol, with an older top-up label, with rows not certified or without the spender of a burn are not read', async () => {
		vi.resetModules();

		const { createStore: createStoreOnImport } = await import('idb-keyval');

		await import('$lib/api/idb-transactions.api');

		expect(createStoreOnImport).toHaveBeenCalledWith(
			'oisy-icp-v6-transactions',
			'icp-v6-transactions'
		);
		expect(createStoreOnImport).not.toHaveBeenCalledWith(
			'oisy-icp-v5-transactions',
			'icp-v5-transactions'
		);
		expect(createStoreOnImport).not.toHaveBeenCalledWith(
			'oisy-icp-v4-transactions',
			'icp-v4-transactions'
		);
		expect(createStoreOnImport).not.toHaveBeenCalledWith(
			'oisy-icp-v3-transactions',
			'icp-v3-transactions'
		);
		expect(createStoreOnImport).not.toHaveBeenCalledWith(
			'oisy-icp-v2-transactions',
			'icp-v2-transactions'
		);
		expect(createStoreOnImport).not.toHaveBeenCalledWith(
			'oisy-icp-transactions',
			'icp-transactions'
		);
	});

	it('keeps ETH transactions in a versioned database, so caches that can hold failed transactions are not read', async () => {
		vi.resetModules();

		const { createStore: createStoreOnImport } = await import('idb-keyval');

		await import('$lib/api/idb-transactions.api');

		expect(createStoreOnImport).toHaveBeenCalledWith(
			'oisy-eth-v2-transactions',
			'eth-v2-transactions'
		);
		expect(createStoreOnImport).not.toHaveBeenCalledWith(
			'oisy-eth-transactions',
			'eth-transactions'
		);
	});

	describe('setIdbIcTransactions', () => {
		const mockIcTransactions = createMockIcTransactionsUi(4);

		it('should delegate to setIdbTransactionsStore with ic store', async () => {
			icTransactionsStore.set({
				tokenId: mockToken4.id,
				transactions: mockIcTransactions.map((data) => ({ data, certified: true }))
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken4],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockToken4.ledgerCanisterId,
					mockToken4.indexCanisterId,
					mockToken4.network.id.description
				],
				mockIcTransactions,
				expect.any(Object)
			);
		});

		it('should set the transactions of a token without an Index canister by its Ledger canister alone', async () => {
			icTransactionsStore.set({
				tokenId: mockValidIcrcToken.id,
				transactions: mockIcTransactions.map((data) => ({ data, certified: true }))
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockValidIcrcToken],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockValidIcrcToken.ledgerCanisterId,
					mockValidIcrcToken.network.id.description
				],
				mockIcTransactions,
				expect.any(Object)
			);
		});

		it('should set nothing while the newest transactions are not certified', async () => {
			const [newest, next, ...older] = mockIcTransactions;

			icTransactionsStore.set({
				tokenId: mockToken4.id,
				transactions: [
					{ data: newest, certified: false },
					{ data: next, certified: false },
					...older.map((data) => ({ data, certified: true }))
				]
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken4],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				expect.any(Array),
				[],
				expect.any(Object)
			);
		});

		it('should stop at a page that is not certified below certified transactions', async () => {
			const [newest, notCertified, ...older] = mockIcTransactions;

			icTransactionsStore.set({
				tokenId: mockToken4.id,
				transactions: [
					{ data: newest, certified: true },
					{ data: notCertified, certified: false },
					...older.map((data) => ({ data, certified: true }))
				]
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken4],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				expect.any(Array),
				[newest],
				expect.any(Object)
			);
		});

		it('should set an empty history when no transaction is certified yet', async () => {
			icTransactionsStore.set({
				tokenId: mockToken4.id,
				transactions: mockIcTransactions.map((data) => ({ data, certified: false }))
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken4],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				expect.any(Array),
				[],
				expect.any(Object)
			);
		});

		it('should not set the transactions of a token whose history is nullish', async () => {
			icTransactionsStore.nullify(mockToken4.id);

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken4],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).not.toHaveBeenCalled();
		});

		it('should skip tokens that are not IC tokens', async () => {
			icTransactionsStore.set({
				tokenId: mockToken5.id,
				transactions: mockIcTransactions.map((data) => ({ data, certified: true }))
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken5],
				transactionsStoreData: get(icTransactionsStore)
			});

			expect(idbKeyval.set).not.toHaveBeenCalled();
		});
	});

	describe('the IC cache source', () => {
		const mockIcTransactions = createMockIcTransactionsUi(2);

		const otherCanisterId = 'b77ix-eeaaa-aaaaa-qaada-cai';

		const sourceParams = {
			principal: mockIdentity.getPrincipal(),
			ledgerCanisterId: mockToken4.ledgerCanisterId,
			indexCanisterId: mockToken4.indexCanisterId,
			networkId: mockToken4.network.id
		};

		beforeEach(async () => {
			const entries = new Map<string, unknown>();

			// eslint-disable-next-line local-rules/prefer-object-params -- external callback signature
			vi.mocked(idbKeyval.set).mockImplementation((key, value) => {
				entries.set(JSON.stringify(key), value);

				return Promise.resolve();
			});

			vi.mocked(idbKeyval.get).mockImplementation(<T>(key: IDBValidKey) =>
				Promise.resolve(entries.get(JSON.stringify(key)) as T | undefined)
			);

			icTransactionsStore.set({
				tokenId: mockToken4.id,
				transactions: mockIcTransactions.map((data) => ({ data, certified: true }))
			});

			await setIdbIcTransactions({
				identity: mockIdentity,
				tokens: [mockToken4],
				transactionsStoreData: get(icTransactionsStore)
			});
		});

		afterEach(() => {
			vi.mocked(idbKeyval.set).mockReset();
			vi.mocked(idbKeyval.get).mockReset();
		});

		it('should return the transactions loaded from the same Ledger and Index canister', async () => {
			await expect(getIdbIcTransactions(sourceParams)).resolves.toEqual(mockIcTransactions);
		});

		it('should return nothing for the same token with another Index canister', async () => {
			await expect(
				getIdbIcTransactions({ ...sourceParams, indexCanisterId: otherCanisterId })
			).resolves.toBeUndefined();
		});

		it('should return nothing for the same token without an Index canister', async () => {
			await expect(
				getIdbIcTransactions({ ...sourceParams, indexCanisterId: undefined })
			).resolves.toBeUndefined();
		});

		it('should return nothing for another Ledger canister with the same Index canister', async () => {
			await expect(
				getIdbIcTransactions({ ...sourceParams, ledgerCanisterId: otherCanisterId })
			).resolves.toBeUndefined();
		});

		it('should return nothing for another token with the same symbol', async () => {
			const sameSymbolToken: IcToken = {
				...mockValidIcrcToken,
				id: parseTokenId(`${mockToken4.id.description}`),
				symbol: mockToken4.symbol,
				indexCanisterId: otherCanisterId
			};

			await expect(
				getIdbIcTransactions({
					...sourceParams,
					ledgerCanisterId: sameSymbolToken.ledgerCanisterId,
					indexCanisterId: sameSymbolToken.indexCanisterId
				})
			).resolves.toBeUndefined();
		});
	});

	describe('setIdbSolTransactions', () => {
		const mockSolTransactions = createMockSolTransactionsUi(3);

		it('should delegate to setIdbTransactionsStore with sol store', async () => {
			solTransactionsStore.set({
				tokenId: mockToken5.id,
				transactions: mockSolTransactions.map((data) => ({ data, certified: false }))
			});

			await setIdbSolTransactions({
				identity: mockIdentity,
				tokens: [mockToken5],
				transactionsStoreData: get(solTransactionsStore)
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				[
					mockIdentity.getPrincipal().toText(),
					mockToken5.id.description,
					mockToken5.network.id.description
				],
				mockSolTransactions,
				expect.any(Object)
			);
		});
	});
});
