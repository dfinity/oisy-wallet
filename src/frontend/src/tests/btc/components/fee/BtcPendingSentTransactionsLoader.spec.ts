import BtcPendingSentTransactionsLoader from '$btc/components/fee/BtcPendingSentTransactionsLoader.svelte';
import * as btcPendingSentTransactionsServices from '$btc/services/btc-pending-sent-transactions.services';
import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import * as timeUtils from '$lib/utils/time.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockPage } from '$tests/mocks/page.store.mock';
import { mockSnippet } from '$tests/mocks/snippet.mock';
import { runResolvedPromises } from '$tests/utils/timers.test-utils';
import { render, waitFor } from '@testing-library/svelte';

describe('BtcPendingSentTransactionsLoader', () => {
	const networkId = BTC_MAINNET_NETWORK_ID;
	const source = mockBtcAddress;

	const mockLoadBtcPendingSentTransactions = () =>
		vi
			.spyOn(btcPendingSentTransactionsServices, 'loadBtcPendingSentTransactions')
			.mockResolvedValue({ success: true });

	const props = {
		source,
		networkId,
		children: mockSnippet
	};

	beforeEach(() => {
		vi.clearAllMocks();

		mockPage.reset();
		btcPendingSentTransactionsStore.reset();
	});

	it('should call loadBtcPendingSentTransactions with proper params', async () => {
		const loadBtcPendingSentTransactionsSpy = mockLoadBtcPendingSentTransactions();

		mockAuthStore();

		render(BtcPendingSentTransactionsLoader, { props });

		await waitFor(() => {
			expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				networkId,
				address: source
			});
		});
	});

	it('should not call loadBtcPendingSentTransactions if store already has data for source', async () => {
		btcPendingSentTransactionsStore.setPendingTransactions({
			address: source,
			pendingTransactions: []
		});

		const loadBtcPendingSentTransactionsSpy = mockLoadBtcPendingSentTransactions();

		mockAuthStore();

		render(BtcPendingSentTransactionsLoader, { props });

		await waitFor(() => {
			expect(loadBtcPendingSentTransactionsSpy).not.toHaveBeenCalled();
		});
	});

	it('should call loadBtcPendingSentTransactions for different source address', async () => {
		const differentSource = 'different-btc-address';
		btcPendingSentTransactionsStore.setPendingTransactions({
			address: differentSource,
			pendingTransactions: []
		});

		const loadBtcPendingSentTransactionsSpy = mockLoadBtcPendingSentTransactions();

		mockAuthStore();

		render(BtcPendingSentTransactionsLoader, { props });

		await waitFor(() => {
			expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				networkId,
				address: source
			});
		});
	});

	describe('when the backend is rate-limited', () => {
		it('should load again, after a wait that doubles each time, until the load goes through', async () => {
			const randomWaitSpy = vi.spyOn(timeUtils, 'randomWait').mockResolvedValue(undefined);
			const loadBtcPendingSentTransactionsSpy = mockLoadBtcPendingSentTransactions()
				.mockResolvedValueOnce({ success: false, rateLimited: true })
				.mockResolvedValueOnce({ success: false, rateLimited: true });

			mockAuthStore();

			render(BtcPendingSentTransactionsLoader, { props });

			await waitFor(() => {
				expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledTimes(3);
			});

			await runResolvedPromises();

			expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledTimes(3);
			expect(loadBtcPendingSentTransactionsSpy).toHaveBeenNthCalledWith(3, {
				identity: mockIdentity,
				networkId,
				address: source
			});
			expect(randomWaitSpy).toHaveBeenCalledTimes(2);
			expect(randomWaitSpy).toHaveBeenNthCalledWith(1, { min: 1_000, max: 2_000 });
			expect(randomWaitSpy).toHaveBeenNthCalledWith(2, { min: 2_000, max: 4_000 });
		});

		it('should not load again after a failure that is not a rate limit', async () => {
			const randomWaitSpy = vi.spyOn(timeUtils, 'randomWait').mockResolvedValue(undefined);
			const loadBtcPendingSentTransactionsSpy =
				mockLoadBtcPendingSentTransactions().mockResolvedValue({
					success: false,
					err: new Error('test')
				});

			mockAuthStore();

			render(BtcPendingSentTransactionsLoader, { props });

			await waitFor(() => {
				expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledOnce();
			});

			await runResolvedPromises();

			expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledOnce();
			expect(randomWaitSpy).not.toHaveBeenCalled();
		});

		it('should stop loading again once destroyed', async () => {
			let endWait: (() => void) | undefined;

			vi.spyOn(timeUtils, 'randomWait').mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						endWait = resolve;
					})
			);
			const loadBtcPendingSentTransactionsSpy =
				mockLoadBtcPendingSentTransactions().mockResolvedValue({
					success: false,
					rateLimited: true
				});

			mockAuthStore();

			const { unmount } = render(BtcPendingSentTransactionsLoader, { props });

			await waitFor(() => {
				expect(endWait).toBeDefined();
			});

			unmount();
			endWait?.();

			await runResolvedPromises();

			expect(loadBtcPendingSentTransactionsSpy).toHaveBeenCalledOnce();
		});
	});
});
