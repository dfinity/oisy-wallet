import AllUtxosLoader from '$btc/components/fee/AllUtxosLoader.svelte';
import {
	BTC_LOADED_UTXOS_MAX,
	CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS
} from '$btc/constants/btc.constants';
import { allUtxosStore } from '$btc/stores/all-utxos.store';
import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
import * as btcUtxosUtils from '$btc/utils/btc-utxos.utils';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import { ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import {
	BITCOIN_CANISTER_IDS,
	IC_CKBTC_MINTER_CANISTER_ID
} from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import * as bitcoinApi from '$icp/api/bitcoin.api';
import * as timeUtils from '$lib/utils/time.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockBtcAddress, mockUtxo } from '$tests/mocks/btc.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockPage } from '$tests/mocks/page.store.mock';
import { mockSnippet } from '$tests/mocks/snippet.mock';
import { btcSendViaBackend } from '$tests/utils/btc-env.test-utils';
import { runResolvedPromises } from '$tests/utils/timers.test-utils';
import { render, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';

describe('AllUtxosLoader', () => {
	const networkId = BTC_MAINNET_NETWORK_ID;
	const source = mockBtcAddress;
	const mockAllUtxos = [mockUtxo];

	const mockGetUtxosQuery = () =>
		vi.spyOn(bitcoinApi, 'getUtxosQuery').mockResolvedValue({
			utxos: mockAllUtxos,
			tip_block_hash: new Uint8Array(),
			tip_height: 100,
			next_page: []
		});

	const props = {
		source,
		networkId,
		children: mockSnippet
	};

	beforeEach(() => {
		vi.clearAllMocks();

		mockPage.reset();

		allUtxosStore.reset();

		btcPendingSentTransactionsStore.reset();
		btcPendingSentTransactionsStore.setPendingTransactions({
			address: source,
			pendingTransactions: []
		});
	});

	it('should call getUtxosQuery and set store with proper params', async () => {
		const getUtxosQuerySpy = mockGetUtxosQuery();

		mockAuthStore();

		render(AllUtxosLoader, { props });

		await waitFor(() => {
			expect(getUtxosQuerySpy).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				address: source,
				network: 'mainnet',
				bitcoinCanisterId: BITCOIN_CANISTER_IDS[IC_CKBTC_MINTER_CANISTER_ID],
				minConfirmations: CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS
			});
			expect(get(allUtxosStore)?.allUtxos).toEqual(mockAllUtxos);
		});
	});

	describe('with more than one page', () => {
		const nextPage = Uint8Array.from([9, 9, 9]);

		const utxoAt = ({ value, txid }: { value: bigint; txid: number }) => ({
			...mockUtxo,
			value,
			outpoint: { txid: Uint8Array.from([txid]), vout: 0 }
		});

		const mockPages = ({
			firstPage,
			secondPage
		}: {
			firstPage: (typeof mockUtxo)[];
			secondPage: (typeof mockUtxo)[];
		}) =>
			vi
				.spyOn(bitcoinApi, 'getUtxosQuery')
				.mockResolvedValueOnce({
					utxos: firstPage,
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: [nextPage]
				})
				.mockResolvedValueOnce({
					utxos: secondPage,
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: []
				});

		it('should read every page and set the store with the UTXOs of all of them', async () => {
			const firstPage = [utxoAt({ value: 1_000n, txid: 1 })];
			const secondPage = [utxoAt({ value: 2_000n, txid: 2 })];

			const getUtxosQuerySpy = mockPages({ firstPage, secondPage });

			mockAuthStore();

			render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual([...firstPage, ...secondPage]);
			});

			expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
			expect(getUtxosQuerySpy).toHaveBeenNthCalledWith(2, {
				identity: mockIdentity,
				address: source,
				network: 'mainnet',
				bitcoinCanisterId: BITCOIN_CANISTER_IDS[IC_CKBTC_MINTER_CANISTER_ID],
				minConfirmations: CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS,
				page: nextPage
			});
		});

		it(`should keep the ${BTC_LOADED_UTXOS_MAX} largest UTXOs when the first page holds only smaller ones`, async () => {
			const firstPage = Array.from({ length: BTC_LOADED_UTXOS_MAX }, (_, i) => ({
				...mockUtxo,
				value: 294n,
				outpoint: { txid: Uint8Array.from([1]), vout: i }
			}));
			const secondPage = [
				utxoAt({ value: 5_000_000n, txid: 2 }),
				utxoAt({ value: 70_000n, txid: 3 })
			];

			mockPages({ firstPage, secondPage });

			mockAuthStore();

			render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toHaveLength(BTC_LOADED_UTXOS_MAX);
			});

			const allUtxos = get(allUtxosStore)?.allUtxos ?? [];

			expect(allUtxos.slice(0, 2)).toEqual(secondPage);
			expect(allUtxos.slice(2).every(({ value }) => value === 294n)).toBeTruthy();
		});

		it(`should never hold more than one page beyond the ${BTC_LOADED_UTXOS_MAX} largest UTXOs`, async () => {
			const fullPage = ({ value, txid }: { value: bigint; txid: number }) =>
				Array.from({ length: BTC_LOADED_UTXOS_MAX }, (_, i) => ({
					...mockUtxo,
					value,
					outpoint: { txid: Uint8Array.from([txid]), vout: i }
				}));
			const largest = utxoAt({ value: 5_000_000n, txid: 3 });

			vi.spyOn(bitcoinApi, 'getUtxosQuery')
				.mockResolvedValueOnce({
					utxos: fullPage({ value: 294n, txid: 1 }),
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: [nextPage]
				})
				.mockResolvedValueOnce({
					utxos: fullPage({ value: 70_000n, txid: 2 }),
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: [nextPage]
				})
				.mockResolvedValueOnce({
					utxos: [largest],
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: []
				});

			const pickLargestUtxosSpy = vi.spyOn(btcUtxosUtils, 'pickLargestUtxos');

			mockAuthStore();

			render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toHaveLength(BTC_LOADED_UTXOS_MAX);
			});

			const allUtxos = get(allUtxosStore)?.allUtxos ?? [];

			expect(allUtxos[0]).toEqual(largest);
			expect(allUtxos.slice(1).every(({ value }) => value === 70_000n)).toBeTruthy();

			expect(pickLargestUtxosSpy).toHaveBeenCalledTimes(3);

			const mostPicked = Math.max(
				...pickLargestUtxosSpy.mock.calls.map(([{ utxos }]) => utxos.length)
			);

			expect(mostPicked).toBeLessThanOrEqual(2 * BTC_LOADED_UTXOS_MAX);
		});
	});

	describe('with the pending transactions of the source', () => {
		const nextPage = Uint8Array.from([9, 9, 9]);

		const utxoOf = ({ value, txid, vout }: { value: bigint; txid: number; vout: number }) => ({
			...mockUtxo,
			value,
			outpoint: { txid: Uint8Array.from([txid]), vout }
		});

		it(`should leave out the UTXOs they reserve before keeping the ${BTC_LOADED_UTXOS_MAX} largest`, async () => {
			const reserved = Array.from({ length: BTC_LOADED_UTXOS_MAX }, (_, vout) =>
				utxoOf({ value: 70_000n, txid: 1, vout })
			);
			const free = utxoOf({ value: 294n, txid: 2, vout: 0 });

			btcPendingSentTransactionsStore.setPendingTransactions({
				address: source,
				pendingTransactions: [{ txid: Uint8Array.from([7]), utxos: reserved }]
			});

			vi.spyOn(bitcoinApi, 'getUtxosQuery')
				.mockResolvedValueOnce({
					utxos: reserved,
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: [nextPage]
				})
				.mockResolvedValueOnce({
					utxos: [free],
					tip_block_hash: new Uint8Array(),
					tip_height: 100,
					next_page: []
				});

			mockAuthStore();

			render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
			});
		});

		it('should not read before the pending transactions are loaded', async () => {
			btcPendingSentTransactionsStore.reset();

			const getUtxosQuerySpy = mockGetUtxosQuery();

			mockAuthStore();

			render(AllUtxosLoader, { props });

			await runResolvedPromises();

			expect(getUtxosQuerySpy).not.toHaveBeenCalled();

			btcPendingSentTransactionsStore.setPendingTransactions({
				address: source,
				pendingTransactions: []
			});

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual(mockAllUtxos);
			});

			expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
		});

		it('should leave none out if the pending transactions failed to load', async () => {
			btcPendingSentTransactionsStore.reset();
			btcPendingSentTransactionsStore.setPendingTransactionsError({ address: source });

			const getUtxosQuerySpy = mockGetUtxosQuery();

			mockAuthStore();

			render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual(mockAllUtxos);
			});

			expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
		});

		describe('when they load again', () => {
			const reserved = utxoOf({ value: 70_000n, txid: 1, vout: 0 });
			const free = utxoOf({ value: 294n, txid: 2, vout: 0 });
			const reservingSend = { txid: Uint8Array.from([7]), utxos: [reserved] };

			type UtxosPage = Awaited<ReturnType<typeof bitcoinApi.getUtxosQuery>>;

			const pageOf = (utxos: (typeof mockUtxo)[]): UtxosPage => ({
				utxos,
				tip_block_hash: new Uint8Array(),
				tip_height: 100,
				next_page: []
			});

			beforeEach(() => {
				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: [reservingSend]
				});
			});

			it('should read again when a reservation is released', async () => {
				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([reserved, free]));

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
				});

				expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
			});

			it('should not read again when the reservations are the same', async () => {
				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([reserved, free]));

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: [{ ...reservingSend }]
				});

				await runResolvedPromises();

				expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
			});

			it('should keep the list when they fail to load', async () => {
				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([reserved, free]));

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				btcPendingSentTransactionsStore.setPendingTransactionsError({ address: source });

				await runResolvedPromises();

				expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
				expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
			});

			it('should let only the newest read fill the store', async () => {
				let resolveFirstRead: ((response: UtxosPage) => void) | undefined;

				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockImplementationOnce(
						() =>
							new Promise((resolve) => {
								resolveFirstRead = resolve;
							})
					)
					.mockResolvedValueOnce(pageOf([reserved, free]));

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
				});

				resolveFirstRead?.(pageOf([reserved, free]));

				await runResolvedPromises();

				expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
			});

			it('should keep the list when the reservations change back before the read for the change ends', async () => {
				let resolveSecondRead: ((response: UtxosPage) => void) | undefined;

				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValueOnce(pageOf([reserved, free]))
					.mockImplementationOnce(
						() =>
							new Promise((resolve) => {
								resolveSecondRead = resolve;
							})
					);

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: [{ ...reservingSend }]
				});

				resolveSecondRead?.(pageOf([reserved, free]));

				await runResolvedPromises();

				expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
				expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
			});

			it('should read again when mounted again over its list and the reservations change', async () => {
				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([reserved, free]));

				mockAuthStore();

				const { unmount } = render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				// As the swap flow does when its source token switches away from Bitcoin and back: the
				// list stays in the store.
				unmount();

				render(AllUtxosLoader, { props });

				await runResolvedPromises();

				expect(getUtxosQuerySpy).toHaveBeenCalledOnce();

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
				});

				expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
			});

			it('should drop the read of a loader destroyed before the read ends', async () => {
				const other = utxoOf({ value: 1_000n, txid: 3, vout: 0 });
				let resolveFirstRead: ((response: UtxosPage) => void) | undefined;

				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([]))
					.mockImplementationOnce(
						() =>
							new Promise((resolve) => {
								resolveFirstRead = resolve;
							})
					)
					.mockResolvedValueOnce(pageOf([reserved, free]));

				mockAuthStore();

				const { unmount } = render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
				});

				unmount();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				resolveFirstRead?.(pageOf([other]));

				await runResolvedPromises();

				expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
			});

			it('should stop reading pages once the reservations change', async () => {
				let resolveFirstPage: ((response: UtxosPage) => void) | undefined;

				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([]))
					.mockImplementationOnce(
						() =>
							new Promise((resolve) => {
								resolveFirstPage = resolve;
							})
					)
					.mockResolvedValueOnce(pageOf([reserved, free]));

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(getUtxosQuerySpy).toHaveBeenCalledOnce();
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
				});

				resolveFirstPage?.({ ...pageOf([free]), next_page: [Uint8Array.from([9])] });

				await runResolvedPromises();

				expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
				expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
			});

			it('should read a page that fails again until it loads, so a released reservation is offered', async () => {
				const randomWaitSpy = vi.spyOn(timeUtils, 'randomWait').mockResolvedValue(undefined);

				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([reserved, free]))
					.mockResolvedValueOnce(pageOf([reserved, free]))
					.mockRejectedValueOnce(new Error('unavailable'))
					.mockRejectedValueOnce(new Error('unavailable'));

				mockAuthStore();

				render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([reserved, free]);
				});

				expect(getUtxosQuerySpy).toHaveBeenCalledTimes(4);
				expect(randomWaitSpy).toHaveBeenNthCalledWith(1, { min: 1_000, max: 2_000 });
				expect(randomWaitSpy).toHaveBeenNthCalledWith(2, { min: 2_000, max: 4_000 });
			});

			it('should stop reading a page that fails once the loader is destroyed', async () => {
				let endWait: (() => void) | undefined;

				vi.spyOn(timeUtils, 'randomWait').mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							endWait = resolve;
						})
				);

				const getUtxosQuerySpy = vi
					.spyOn(bitcoinApi, 'getUtxosQuery')
					.mockResolvedValue(pageOf([reserved, free]))
					.mockResolvedValueOnce(pageOf([reserved, free]))
					.mockRejectedValueOnce(new Error('unavailable'));

				mockAuthStore();

				const { unmount } = render(AllUtxosLoader, { props });

				await waitFor(() => {
					expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
				});

				btcPendingSentTransactionsStore.setPendingTransactions({
					address: source,
					pendingTransactions: []
				});

				await waitFor(() => {
					expect(endWait).toBeDefined();
				});

				unmount();
				endWait?.();

				await runResolvedPromises();

				expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
				expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
			});

			describe('with a page token', () => {
				const token = Uint8Array.from([9]);
				const other = utxoOf({ value: 1_000n, txid: 3, vout: 0 });

				it('should start the read over from the first page when the canister refuses the token', async () => {
					vi.spyOn(timeUtils, 'randomWait').mockResolvedValue(undefined);

					const getUtxosQuerySpy = vi
						.spyOn(bitcoinApi, 'getUtxosQuery')
						.mockResolvedValue(pageOf([reserved, free]))
						.mockResolvedValueOnce({ ...pageOf([other]), next_page: [token] })
						.mockRejectedValueOnce(
							new Error(
								'Reject text: get_utxos_query failed: UnknownTipBlockHash { tip_block_hash: [1] }'
							)
						);

					mockAuthStore();

					render(AllUtxosLoader, { props });

					await waitFor(() => {
						expect(get(allUtxosStore)?.allUtxos).toEqual([free]);
					});

					expect(getUtxosQuerySpy).toHaveBeenCalledTimes(3);
					expect(getUtxosQuerySpy).toHaveBeenNthCalledWith(
						2,
						expect.objectContaining({ page: token })
					);
					expect(getUtxosQuerySpy).toHaveBeenNthCalledWith(
						3,
						expect.objectContaining({ page: undefined })
					);
				});

				it('should read the same page again after any other failure', async () => {
					vi.spyOn(timeUtils, 'randomWait').mockResolvedValue(undefined);

					const getUtxosQuerySpy = vi
						.spyOn(bitcoinApi, 'getUtxosQuery')
						.mockResolvedValue(pageOf([free]))
						.mockResolvedValueOnce({ ...pageOf([other]), next_page: [token] })
						.mockRejectedValueOnce(new Error('Failed to fetch'));

					mockAuthStore();

					render(AllUtxosLoader, { props });

					await waitFor(() => {
						expect(get(allUtxosStore)?.allUtxos).toEqual([other, free]);
					});

					expect(getUtxosQuerySpy).toHaveBeenCalledTimes(3);
					expect(getUtxosQuerySpy).toHaveBeenNthCalledWith(
						3,
						expect.objectContaining({ page: token })
					);
				});
			});
		});
	});

	it('should not call getUtxosQuery if no networkId provided', async () => {
		const getUtxosQuerySpy = mockGetUtxosQuery();
		const { networkId: _, ...newProps } = props;

		mockAuthStore();

		render(AllUtxosLoader, { props: newProps });

		await waitFor(() => {
			expect(getUtxosQuerySpy).not.toHaveBeenCalled();
		});
	});

	it('should not call getUtxosQuery if invalid networkId is provided', async () => {
		const getUtxosQuerySpy = mockGetUtxosQuery();

		mockAuthStore();

		render(AllUtxosLoader, {
			props: { ...props, networkId: ICP_NETWORK_ID }
		});

		await waitFor(() => {
			expect(getUtxosQuerySpy).not.toHaveBeenCalled();
		});
	});

	it('should not call getUtxosQuery if store already has data', async () => {
		allUtxosStore.setAllUtxos({ allUtxos: mockAllUtxos });

		const getUtxosQuerySpy = mockGetUtxosQuery();

		mockAuthStore();

		render(AllUtxosLoader, { props });

		await waitFor(() => {
			expect(getUtxosQuerySpy).not.toHaveBeenCalled();
		});
	});

	it('should not call getUtxosQuery with BTC_SEND_VIA_BACKEND_ENABLED', async () => {
		btcSendViaBackend.enabled = true;

		const getUtxosQuerySpy = mockGetUtxosQuery();

		mockAuthStore();

		render(AllUtxosLoader, { props });

		await runResolvedPromises();

		expect(getUtxosQuerySpy).not.toHaveBeenCalled();
		expect(get(allUtxosStore)?.allUtxos).toBeUndefined();
	});

	describe('when the source changes', () => {
		const otherSource = 'bc1qother000000000000000000000000000000000';
		const oldUtxo = { ...mockUtxo, value: 1_000n };
		const newUtxo = { ...mockUtxo, value: 2_000n };

		type UtxosPage = Awaited<ReturnType<typeof bitcoinApi.getUtxosQuery>>;

		const pageOf = (utxos: (typeof mockUtxo)[]): UtxosPage => ({
			utxos,
			tip_block_hash: new Uint8Array(),
			tip_height: 100,
			next_page: []
		});

		it('should not fill the store from a read of the previous address', async () => {
			let endOldRead: ((page: UtxosPage) => void) | undefined;

			const getUtxosQuerySpy = vi
				.spyOn(bitcoinApi, 'getUtxosQuery')
				.mockResolvedValue(pageOf([newUtxo]))
				.mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							endOldRead = resolve;
						})
				);

			mockAuthStore();

			const { rerender } = render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(endOldRead).toBeDefined();
			});

			// The new address's pending transactions have not loaded yet.
			await rerender({ ...props, source: otherSource });

			endOldRead?.(pageOf([oldUtxo]));
			await runResolvedPromises();

			expect(get(allUtxosStore)?.allUtxos).toBeUndefined();

			btcPendingSentTransactionsStore.setPendingTransactions({
				address: otherSource,
				pendingTransactions: []
			});

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual([newUtxo]);
			});

			expect(getUtxosQuerySpy).toHaveBeenLastCalledWith(
				expect.objectContaining({ address: otherSource })
			);
		});

		it('should read the new address when the store holds the list of the previous one', async () => {
			const getUtxosQuerySpy = vi
				.spyOn(bitcoinApi, 'getUtxosQuery')
				.mockResolvedValue(pageOf([newUtxo]))
				.mockResolvedValueOnce(pageOf([oldUtxo]));

			mockAuthStore();

			const { rerender } = render(AllUtxosLoader, { props });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual([oldUtxo]);
			});

			btcPendingSentTransactionsStore.setPendingTransactions({
				address: otherSource,
				pendingTransactions: []
			});
			await rerender({ ...props, source: otherSource });

			await waitFor(() => {
				expect(get(allUtxosStore)?.allUtxos).toEqual([newUtxo]);
			});

			expect(get(allUtxosStore)?.address).toBe(otherSource);
			expect(getUtxosQuerySpy).toHaveBeenCalledTimes(2);
		});
	});
});
