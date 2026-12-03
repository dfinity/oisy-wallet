import AllUtxosLoader from '$btc/components/fee/AllUtxosLoader.svelte';
import {
	BTC_LOADED_UTXOS_MAX,
	CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS
} from '$btc/constants/btc.constants';
import { allUtxosStore } from '$btc/stores/all-utxos.store';
import * as btcUtxosUtils from '$btc/utils/btc-utxos.utils';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import { ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import {
	BITCOIN_CANISTER_IDS,
	IC_CKBTC_MINTER_CANISTER_ID
} from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import * as bitcoinApi from '$icp/api/bitcoin.api';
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
});
