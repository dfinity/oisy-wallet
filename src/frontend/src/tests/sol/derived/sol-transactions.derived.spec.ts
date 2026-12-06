import { SOLANA_TOKEN, SOLANA_TOKEN_ID } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import { token } from '$lib/stores/token.store';
import {
	solKnownDestinations,
	solTransactions,
	solTransactionsInitialized,
	solTransactionsNotInitialized
} from '$sol/derived/sol-transactions.derived';
import { solTransactionsStore } from '$sol/stores/sol-transactions.store';
import { createMockSolTransactionUi } from '$tests/mocks/sol-transactions.mock';
import { get } from 'svelte/store';

describe('sol-transactions.derived', () => {
	const transactions = [
		{
			data: createMockSolTransactionUi('tx1'),
			certified: false
		},
		{
			data: createMockSolTransactionUi('tx2'),
			certified: false
		}
	];

	beforeEach(() => {
		token.set(SOLANA_TOKEN);
	});

	describe('solTransactions', () => {
		it('should return an empty array when transactions store is empty', () => {
			const result = get(solTransactions);

			expect(result).toEqual([]);
		});

		it('should return empty array when transactions is nullish', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			solTransactionsStore.nullify(SOLANA_TOKEN_ID);

			const result = get(solTransactions);

			expect(result).toHaveLength(0);
			expect(result).toEqual([]);
		});

		it('should return transactions for the current token', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			const result = get(solTransactions);

			expect(result).toEqual(transactions.map(({ data }) => data));
		});

		it('should return transactions sorted by newest timestamp first', () => {
			solTransactionsStore.reset(SOLANA_TOKEN_ID);

			const oldestTransaction = {
				data: { ...createMockSolTransactionUi('oldest'), timestamp: 1_707_004_800n },
				certified: false
			};
			const newestTransaction = {
				data: { ...createMockSolTransactionUi('newest'), timestamp: 1_709_596_800n },
				certified: false
			};
			const middleTransaction = {
				data: { ...createMockSolTransactionUi('middle'), timestamp: 1_708_300_800n },
				certified: false
			};

			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions: [oldestTransaction, newestTransaction, middleTransaction]
			});

			const result = get(solTransactions);

			expect(result).toEqual([
				newestTransaction.data,
				middleTransaction.data,
				oldestTransaction.data
			]);
		});
	});

	describe('solTransactionsInitialized', () => {
		it('should return false when transactions store is empty', () => {
			solTransactionsStore.reset(SOLANA_TOKEN_ID);
			const result = get(solTransactionsInitialized);

			expect(result).toBeFalsy();
		});

		it('should return false when transactions are nullish', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			solTransactionsStore.nullify(SOLANA_TOKEN_ID);

			const result = get(solTransactionsInitialized);

			expect(result).toBeFalsy();
		});

		it('should return true when transactions are initialized', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			const result = get(solTransactionsInitialized);

			expect(result).toBeTruthy();
		});
	});

	describe('solTransactionsNotInitialized', () => {
		it('should return true when transactions store is empty', () => {
			solTransactionsStore.reset(SOLANA_TOKEN_ID);
			const result = get(solTransactionsNotInitialized);

			expect(result).toBeTruthy();
		});

		it('should return true when transactions are nullish', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			solTransactionsStore.nullify(SOLANA_TOKEN_ID);

			const result = get(solTransactionsNotInitialized);

			expect(result).toBeTruthy();
		});

		it('should return false when transactions are initialized', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			const result = get(solTransactionsNotInitialized);

			expect(result).toBeFalsy();
		});
	});

	describe('solKnownDestinations', () => {
		// Sends the wallet made: it paid their fee.
		const walletSends = transactions.map(({ data, ...rest }) => ({
			...rest,
			data: { ...data, fee: 5000n }
		}));

		beforeEach(() => {
			solTransactionsStore.reset(SOLANA_TOKEN_ID);
		});

		it('should return known destinations if transactions store has some data', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions: walletSends
			});

			const maxTimestamp = Math.max(...walletSends.map(({ data }) => Number(data.timestamp)));

			expect(get(solKnownDestinations)).toEqual({
				[walletSends[0].data.to as string]: {
					amounts: walletSends.map(({ data }) => ({ value: data.value, token: SOLANA_TOKEN })),
					timestamp: maxTimestamp,
					address: walletSends[0].data.to
				}
			});
		});

		// A token can let its issuer move it out of any holder's account: the user's balance goes down
		// in a transaction that someone else signed and paid for.
		it('should leave out a send whose fee another account paid', () => {
			const [paid] = walletSends;
			const notPaid = createMockSolTransactionUi('not-paid');

			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions: [paid, { data: { ...notPaid, to: 'lookalike', fee: ZERO }, certified: false }]
			});

			expect(get(solKnownDestinations)).toEqual({
				[paid.data.to as string]: {
					amounts: [{ value: paid.data.value, token: SOLANA_TOKEN }],
					timestamp: Number(paid.data.timestamp),
					address: paid.data.to
				}
			});
		});

		it('should leave out a send without a fee', () => {
			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions
			});

			expect(get(solKnownDestinations)).toEqual({});
		});

		it('should return known destinations with owner addresses if exists', () => {
			const mockTransactions = walletSends.map((tx) => ({
				...tx,
				data: {
					...tx.data,
					toOwner: 'ownerAddress',
					fromOwner: 'fromOwnerAddress'
				}
			}));

			solTransactionsStore.append({
				tokenId: SOLANA_TOKEN_ID,
				transactions: mockTransactions
			});

			const maxTimestamp = Math.max(...mockTransactions.map(({ data }) => Number(data.timestamp)));

			expect(get(solKnownDestinations)).toEqual({
				[mockTransactions[0].data.toOwner as string]: {
					amounts: mockTransactions.map(({ data }) => ({ value: data.value, token: SOLANA_TOKEN })),
					timestamp: maxTimestamp,
					address: mockTransactions[0].data.toOwner
				}
			});
		});

		it('should return empty object if transactions store does not have data', () => {
			expect(get(solKnownDestinations)).toEqual({});
		});
	});
});
