import type { UserTransaction } from '$declarations/backend/backend.did';
import * as backendApi from '$lib/api/backend.api';
import { WALLET_PAGINATION } from '$lib/constants/app.constants';
import { MAX_BACKEND_INGRESS_ARG_BYTES } from '$lib/constants/backend.constants';
import { MAX_SAVE_USER_TRANSACTIONS_BATCH } from '$lib/constants/user-transactions.constants';
import {
	loadUserTransactions,
	saveFinalizedTransactions
} from '$lib/services/user-transactions.services';
import type { Transaction } from '$lib/types/transaction';
import { backendArgBytes } from '$lib/utils/backend-arg-size.utils';
import { consoleError } from '$lib/utils/console.utils';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import {
	mockEthTransaction,
	mockGetUserTransactionsResponse,
	mockMapFromBackendUserTransaction,
	mockMapToBackendUserTransaction,
	mockUserTransaction,
	mockUserTransactionTokenId
} from '$tests/mocks/user-transactions.mock';
import { toNullable } from '@dfinity/utils';

vi.mock('$lib/api/backend.api', () => ({
	getUserTransactions: vi.fn(),
	saveUserTransactions: vi.fn()
}));

vi.mock('$lib/utils/console.utils', () => ({
	consoleError: vi.fn()
}));

describe('user-transactions.services', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('loadUserTransactions', () => {
		it('should return undefined when identity is nullish', async () => {
			const result = await loadUserTransactions({
				identity: null,
				tokenId: mockUserTransactionTokenId,
				mapFromBackend: mockMapFromBackendUserTransaction
			});

			expect(result).toBeUndefined();
			expect(backendApi.getUserTransactions).not.toHaveBeenCalled();
		});

		it('should call getUserTransactions with correct params', async () => {
			vi.spyOn(backendApi, 'getUserTransactions').mockResolvedValue(
				mockGetUserTransactionsResponse
			);

			await loadUserTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				start: 5n,
				maxResults: 20n,
				mapFromBackend: mockMapFromBackendUserTransaction
			});

			expect(backendApi.getUserTransactions).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				start: 5n,
				maxResults: 20n
			});
		});

		it('should use WALLET_PAGINATION as default maxResults', async () => {
			vi.spyOn(backendApi, 'getUserTransactions').mockResolvedValue(
				mockGetUserTransactionsResponse
			);

			await loadUserTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				mapFromBackend: mockMapFromBackendUserTransaction
			});

			expect(backendApi.getUserTransactions).toHaveBeenCalledWith(
				expect.objectContaining({ maxResults: WALLET_PAGINATION })
			);
		});

		it('should map backend transactions using mapFromBackend', async () => {
			vi.spyOn(backendApi, 'getUserTransactions').mockResolvedValue(
				mockGetUserTransactionsResponse
			);

			const result = await loadUserTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				mapFromBackend: mockMapFromBackendUserTransaction
			});

			expect(result?.transactions).toHaveLength(
				mockGetUserTransactionsResponse.transactions.length
			);
			expect(result?.transactions[0]).toEqual(
				mockMapFromBackendUserTransaction(mockGetUserTransactionsResponse.transactions[0])
			);
		});

		it('should pass through metadata fields from the response', async () => {
			vi.spyOn(backendApi, 'getUserTransactions').mockResolvedValue(
				mockGetUserTransactionsResponse
			);

			const result = await loadUserTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				mapFromBackend: mockMapFromBackendUserTransaction
			});

			expect(result).toEqual(
				expect.objectContaining({
					newestBlockIndex: mockGetUserTransactionsResponse.newestBlockIndex,
					oldestBlockIndex: mockGetUserTransactionsResponse.oldestBlockIndex,
					totalStored: mockGetUserTransactionsResponse.totalStored,
					nextStart: mockGetUserTransactionsResponse.nextStart
				})
			);
		});

		it('should return undefined when getUserTransactions throws', async () => {
			vi.spyOn(backendApi, 'getUserTransactions').mockRejectedValue(new Error('canister error'));

			const result = await loadUserTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				mapFromBackend: mockMapFromBackendUserTransaction
			});

			expect(result).toBeUndefined();
		});
	});

	describe('saveFinalizedTransactions batching', () => {
		const makeTransactions = (count: number): Transaction[] =>
			Array.from({ length: count }, (_, index) => ({
				...mockEthTransaction,
				hash: `0x${index}`
			}));

		const save = (transactions: Transaction[]) =>
			saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions,
				isFinalizedFn: () => true,
				canSave: () => true,
				mapToBackend: mockMapToBackendUserTransaction
			});

		beforeEach(() => {
			vi.spyOn(backendApi, 'saveUserTransactions').mockResolvedValue(undefined);
		});

		it('should send a single call when the batch fits', async () => {
			const result = await save(makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH));

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).toHaveBeenCalledOnce();
		});

		// The canister rejects an over-sized batch outright, so one call for a long history saved
		// nothing at all. A cold start is exactly when the history is long enough to trip that.
		it('should split a history longer than the cap across calls', async () => {
			const result = await save(makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH * 2 + 1));

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).toHaveBeenCalledTimes(3);
		});

		it('should never exceed the cap in any single call', async () => {
			await save(makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH * 2 + 7));

			vi.mocked(backendApi.saveUserTransactions).mock.calls.forEach(([{ transactions }]) => {
				expect(transactions.length).toBeLessThanOrEqual(MAX_SAVE_USER_TRANSACTIONS_BATCH);
			});
		});

		it('should persist every transaction across the batches, in order', async () => {
			const transactions = makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH + 3);

			// The shared mock mapper returns one fixed object for every input, which would let a
			// dropped or reordered transaction slip through a length-only assertion.
			await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions,
				isFinalizedFn: () => true,
				canSave: () => true,
				mapToBackend: ({ hash }: Transaction) => ({ ...mockUserTransaction, id: `${hash}` })
			});

			const sent = vi
				.mocked(backendApi.saveUserTransactions)
				.mock.calls.flatMap(([{ transactions: batch }]) => batch.map(({ id }) => id));

			expect(sent).toEqual(transactions.map(({ hash }) => `${hash}`));
		});

		it('should split a full batch whose argument is too large for one call, in order', async () => {
			const transactions = makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH);
			const idOf = ({ hash }: Transaction): string => `${hash}`.padEnd(128, '0');

			// Fields as long as the canister allows make a full batch larger than one call may carry.
			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions,
				isFinalizedFn: () => true,
				canSave: () => true,
				mapToBackend: (transaction: Transaction): UserTransaction => ({
					...mockUserTransaction,
					id: idOf(transaction),
					from: '0x'.padEnd(160, 'a'),
					to: toNullable('0x'.padEnd(160, 'b'))
				})
			});

			expect(result).toEqual({ success: true });

			const { calls } = vi.mocked(backendApi.saveUserTransactions).mock;

			expect(calls.length).toBeGreaterThan(1);

			calls.forEach(([{ tokenId, transactions: batch }]) => {
				expect(
					backendArgBytes({
						method: 'save_user_transactions',
						args: [{ token_id: tokenId, transactions: batch }]
					})
				).toBeLessThanOrEqual(MAX_BACKEND_INGRESS_ARG_BYTES);
			});

			expect(calls.flatMap(([{ transactions: batch }]) => batch.map(({ id }) => id))).toEqual(
				transactions.map(idOf)
			);
		});

		it('should report failure rather than throwing when the mapper rejects a transaction', async () => {
			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: makeTransactions(3),
				isFinalizedFn: () => true,
				canSave: () => true,
				mapToBackend: () => {
					throw new Error('Cannot store a transaction without a hash');
				}
			});

			expect(result).toEqual({ success: false });
			expect(backendApi.saveUserTransactions).not.toHaveBeenCalled();
			expect(consoleError).toHaveBeenCalled();
		});

		// The canister validates a batch as a unit and refuses all of it on the first transaction that
		// breaches a field bound, so one unusual transaction must not cost every later batch too.
		it('should keep saving the later batches when one is rejected', async () => {
			vi.spyOn(backendApi, 'saveUserTransactions')
				.mockResolvedValueOnce(undefined)
				.mockRejectedValueOnce(new Error('InvalidTransaction'))
				.mockResolvedValue(undefined);

			const result = await save(makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH * 3));

			expect(result).toEqual({ success: false });
			expect(backendApi.saveUserTransactions).toHaveBeenCalledTimes(3);

			// A save that fails without a trace is what let the over-sized batch go unnoticed.
			expect(consoleError).toHaveBeenCalledOnce();
		});

		it('should keep saving the later batches when one cannot be encoded', async () => {
			const transactions = makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH + 2);

			// A negative value is refused by the Candid types when its batch is measured.
			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions,
				isFinalizedFn: () => true,
				canSave: () => true,
				mapToBackend: ({ hash }: Transaction): UserTransaction => ({
					...mockUserTransaction,
					id: `${hash}`,
					value: hash === '0x0' ? -1n : mockUserTransaction.value
				})
			});

			expect(result).toEqual({ success: false });
			expect(backendApi.saveUserTransactions).toHaveBeenCalledOnce();

			const [[{ transactions: saved }]] = vi.mocked(backendApi.saveUserTransactions).mock.calls;

			expect(saved.map(({ id }) => id)).toEqual(
				transactions.slice(MAX_SAVE_USER_TRANSACTIONS_BATCH).map(({ hash }) => `${hash}`)
			);
			expect(consoleError).toHaveBeenCalledOnce();
		});

		describe('when the canister refuses a batch for its rate limit', () => {
			const rateLimited = {
				RateLimited: { max_calls: 30, window_ns: 60_000_000_000n, caller: mockPrincipal }
			};

			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('should send the batch again once the window has passed', async () => {
				vi.spyOn(backendApi, 'saveUserTransactions')
					.mockRejectedValueOnce(rateLimited)
					.mockResolvedValue(undefined);

				const result = save(makeTransactions(3));

				await vi.advanceTimersByTimeAsync(59_999);

				expect(backendApi.saveUserTransactions).toHaveBeenCalledOnce();

				await vi.advanceTimersByTimeAsync(1);

				await expect(result).resolves.toEqual({ success: true });
				expect(backendApi.saveUserTransactions).toHaveBeenCalledTimes(2);
				expect(consoleError).not.toHaveBeenCalled();
			});

			it('should keep sending it until it is accepted', async () => {
				vi.spyOn(backendApi, 'saveUserTransactions')
					.mockRejectedValueOnce(rateLimited)
					.mockRejectedValueOnce(rateLimited)
					.mockResolvedValue(undefined);

				const result = save(makeTransactions(3));

				await vi.advanceTimersByTimeAsync(120_000);

				await expect(result).resolves.toEqual({ success: true });
				expect(backendApi.saveUserTransactions).toHaveBeenCalledTimes(3);
			});

			it('should send the later batches only once the refused one is accepted', async () => {
				vi.spyOn(backendApi, 'saveUserTransactions')
					.mockRejectedValueOnce(rateLimited)
					.mockResolvedValue(undefined);

				const result = save(makeTransactions(MAX_SAVE_USER_TRANSACTIONS_BATCH + 1));

				await vi.advanceTimersByTimeAsync(59_999);

				expect(backendApi.saveUserTransactions).toHaveBeenCalledOnce();

				await vi.advanceTimersByTimeAsync(1);

				await expect(result).resolves.toEqual({ success: true });

				const batchSizes = vi
					.mocked(backendApi.saveUserTransactions)
					.mock.calls.map(([{ transactions }]) => transactions.length);

				expect(batchSizes).toEqual([
					MAX_SAVE_USER_TRANSACTIONS_BATCH,
					MAX_SAVE_USER_TRANSACTIONS_BATCH,
					1
				]);
			});
		});
	});

	describe('saveFinalizedTransactions', () => {
		const alwaysFinalized = () => true;
		const neverFinalized = () => false;
		const alwaysSaveable = () => true;
		const neverSaveable = () => false;

		const mockTx: Transaction = {
			...mockEthTransaction,
			from: '0xdef',
			blockNumber: 100,
			hash: 'tx-1'
		};

		const mockTx2: Transaction = {
			...mockEthTransaction,
			from: '0x123',
			blockNumber: 101,
			hash: 'tx-2'
		};

		it('should return { success: false } when identity is nullish', async () => {
			const result = await saveFinalizedTransactions({
				identity: null,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx],
				isFinalizedFn: alwaysFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: alwaysSaveable
			});

			expect(result).toEqual({ success: false });
			expect(backendApi.saveUserTransactions).not.toHaveBeenCalled();
		});

		it('should return { success: true } when no transactions pass filters', async () => {
			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx],
				isFinalizedFn: neverFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: alwaysSaveable
			});

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).not.toHaveBeenCalled();
		});

		it('should return { success: true } when canSave rejects all', async () => {
			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx],
				isFinalizedFn: alwaysFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: neverSaveable
			});

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).not.toHaveBeenCalled();
		});

		it('should save finalized transactions that pass both filters', async () => {
			vi.spyOn(backendApi, 'saveUserTransactions').mockResolvedValue();

			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx, mockTx2],
				isFinalizedFn: alwaysFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: alwaysSaveable
			});

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockUserTransaction, mockUserTransaction]
			});
		});

		it('should only save transactions that pass canSave filter', async () => {
			vi.spyOn(backendApi, 'saveUserTransactions').mockResolvedValue();

			const canSaveOnlyFirst = (tx: Transaction) => tx === mockTx;

			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx, mockTx2],
				isFinalizedFn: alwaysFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: canSaveOnlyFirst
			});

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockUserTransaction]
			});
		});

		it('should pass the full transaction to isFinalizedFn', async () => {
			vi.spyOn(backendApi, 'saveUserTransactions').mockResolvedValue();

			const isFinalizedFn = vi.fn().mockReturnValue(true);

			await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx],
				isFinalizedFn,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: alwaysSaveable
			});

			expect(isFinalizedFn).toHaveBeenCalledWith(mockTx);
		});

		it('should return { success: false } when saveUserTransactions throws', async () => {
			vi.spyOn(backendApi, 'saveUserTransactions').mockRejectedValue(new Error('canister error'));

			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [mockTx],
				isFinalizedFn: alwaysFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: alwaysSaveable
			});

			expect(result).toEqual({ success: false });
		});

		it('should return { success: true } when transactions array is empty', async () => {
			const result = await saveFinalizedTransactions({
				identity: mockIdentity,
				tokenId: mockUserTransactionTokenId,
				transactions: [],
				isFinalizedFn: alwaysFinalized,
				mapToBackend: mockMapToBackendUserTransaction,
				canSave: alwaysSaveable
			});

			expect(result).toEqual({ success: true });
			expect(backendApi.saveUserTransactions).not.toHaveBeenCalled();
		});
	});
});
