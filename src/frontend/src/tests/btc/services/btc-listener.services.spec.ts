import { syncWallet, syncWalletError } from '$btc/services/btc-listener.services';
import { btcTransactionsStore } from '$btc/stores/btc-transactions.store';
import { btcUnverifiedBalancesStore } from '$btc/stores/btc-unverified-balances.store';
import type { BtcTransactionUi, BtcWalletBalance } from '$btc/types/btc';
import type { BtcPostMessageDataResponseWallet } from '$btc/types/btc-post-message';
import { ZERO } from '$lib/constants/app.constants';
import { balancesStore } from '$lib/stores/balances.store';
import type { TokenId } from '$lib/types/token';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockBtcTransactionUi } from '$tests/mocks/blockchain-transactions.mock';
import { jsonReplacer } from '@dfinity/utils';
import { get } from 'svelte/store';

// Mock the required dependencies
vi.mock('$btc/services/btc-pending-sent-transactions.services', () => ({
	loadBtcPendingSentTransactions: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$icp/utils/btc.utils', () => ({
	getBtcWalletBalance: vi.fn().mockReturnValue({ confirmed: 1000n, total: 1000n }),
	mapTokenIdToNetworkId: vi.fn().mockReturnValue('test-network-id')
}));

vi.mock('$lib/derived/auth.derived', () => ({
	authIdentity: {
		subscribe: vi.fn((callback) => {
			callback({ mockIdentity: true });
			return { unsubscribe: vi.fn() };
		})
	}
}));

describe('btc-listener', () => {
	const tokenId: TokenId = parseTokenId('testTokenId');

	const mockBalance: BtcWalletBalance = {
		confirmed: 1000n,
		unconfirmed: ZERO,
		locked: ZERO,
		total: 1000n
	};

	const mockTransactions = [mockBtcTransactionUi, mockBtcTransactionUi];

	const mockCertifiedTransactions = (transactions: BtcTransactionUi[]) =>
		transactions.map((data) => ({
			data,
			certified: false
		}));

	const mockPostMessage = ({
		balance = mockBalance,
		transactions = mockTransactions,
		certified = false,
		balanceUnverified = false
	}: {
		balance?: BtcWalletBalance | null;
		transactions?: BtcTransactionUi[];
		certified?: boolean;
		balanceUnverified?: boolean;
	}): BtcPostMessageDataResponseWallet => ({
		wallet: {
			balance: {
				certified,
				data: balance
			},
			balanceUnverified,
			newTransactions: JSON.stringify(mockCertifiedTransactions(transactions), jsonReplacer)
		}
	});

	beforeEach(() => {
		vi.clearAllMocks();

		balancesStore.reset(tokenId);
		btcTransactionsStore.reset(tokenId);
		btcUnverifiedBalancesStore.reset(tokenId);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('syncWallet', () => {
		it('should set the balance in balancesStore', async () => {
			vi.useFakeTimers();

			syncWallet({ data: mockPostMessage({ certified: false }), tokenId });

			await vi.runAllTimersAsync();

			const balance = get(balancesStore);

			expect(balance?.[tokenId]).toEqual({
				data: mockBalance.confirmed,
				certified: false
			});
		});

		it('should set the transactions in btcTransactionsStore', () => {
			syncWallet({ data: mockPostMessage({ certified: false }), tokenId });

			const transactions = get(btcTransactionsStore);

			expect(transactions?.[tokenId]).toEqual(mockCertifiedTransactions(mockTransactions));
		});

		it('should prepend the transactions in btcTransactionsStore', () => {
			syncWallet({ data: mockPostMessage({ certified: false }), tokenId });

			const transactionsToPrepend = [...mockTransactions, ...mockTransactions];

			const mockMorePostMessage: BtcPostMessageDataResponseWallet = mockPostMessage({
				transactions: transactionsToPrepend,
				certified: false
			});

			syncWallet({ data: mockMorePostMessage, tokenId });

			const transactions = get(btcTransactionsStore);

			expect(transactions?.[tokenId]).toEqual(mockCertifiedTransactions(transactionsToPrepend));
		});

		it('should reset balanceStore if balance is empty', () => {
			syncWallet({
				data: mockPostMessage({ balance: null, certified: false }),
				tokenId
			});

			const balance = get(balancesStore);

			expect(balance?.[tokenId]).toBeNull();
		});

		it('should store the transactions posted along with a certified balance', () => {
			// After the query-only warm-up the worker only runs certified syncs, so the new
			// transactions arrive with certified balances and must not be dropped.
			syncWallet({ data: mockPostMessage({ certified: true }), tokenId });

			const transactions = get(btcTransactionsStore);

			expect(transactions?.[tokenId]).toEqual(mockCertifiedTransactions(mockTransactions));
		});

		it('should leave btcTransactionsStore untouched when no new transactions are posted', () => {
			syncWallet({ data: mockPostMessage({ certified: false }), tokenId });

			const before = get(btcTransactionsStore)?.[tokenId];

			syncWallet({ data: mockPostMessage({ transactions: [], certified: true }), tokenId });

			expect(get(btcTransactionsStore)?.[tokenId]).toBe(before);
		});

		it('should record an empty history when a wallet without transactions first syncs', () => {
			btcTransactionsStore.clear(tokenId);

			syncWallet({ data: mockPostMessage({ transactions: [] }), tokenId });

			expect(get(btcTransactionsStore)?.[tokenId]).toEqual([]);
		});

		it('should record an empty history when the first sync after an error has no transactions', () => {
			btcTransactionsStore.reset(tokenId);

			syncWallet({ data: mockPostMessage({ transactions: [], certified: true }), tokenId });

			expect(get(btcTransactionsStore)?.[tokenId]).toEqual([]);
		});

		it('should mark the balance as unverified while the worker reads it with a query', () => {
			syncWallet({ data: mockPostMessage({ balanceUnverified: true }), tokenId });

			expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeTruthy();
		});

		it('should clear the unverified mark once a certified balance comes', () => {
			syncWallet({ data: mockPostMessage({ balanceUnverified: true }), tokenId });

			syncWallet({ data: mockPostMessage({ certified: true }), tokenId });

			expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeUndefined();
		});

		it('should keep the unverified mark through a query-only warm-up after a worker restart', () => {
			syncWallet({ data: mockPostMessage({ balanceUnverified: true }), tokenId });

			syncWallet({ data: mockPostMessage({ certified: false }), tokenId });

			expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeTruthy();
		});
	});

	describe('syncWalletError', () => {
		it('should reset balanceStore and btcTransactionsStore on error', () => {
			syncWallet({ data: mockPostMessage({ certified: false }), tokenId });

			syncWalletError({ error: 'test', tokenId, hideToast: true });

			const balance = get(balancesStore);
			const transactions = get(btcTransactionsStore);

			// The console.warn call count depends on how many times getPendingTransactionsBalance is called
			// and how many console.warn statements are in that function
			expect(console.warn).toHaveBeenCalled();
			expect(balance?.[tokenId]).toBeNull();
			expect(transactions?.[tokenId]).toBeNull();
		});

		it('should clear the unverified mark on error', () => {
			syncWallet({ data: mockPostMessage({ balanceUnverified: true }), tokenId });

			syncWalletError({ error: 'test', tokenId, hideToast: true });

			expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeUndefined();
		});
	});
});
