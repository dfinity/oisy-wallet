import LiquidiumBorrowModal from '$lib/components/liquidium/borrow/LiquidiumBorrowModal.svelte';
import * as addressesStore from '$lib/derived/address.derived';
import * as liquidiumBorrowServices from '$lib/services/liquidium-borrow.services';
import * as liquidiumSolServices from '$lib/services/liquidium-sol.services';
import { liquidiumStore } from '$lib/stores/liquidium.store';
import type {
	LiquidiumMarket,
	LiquidiumPortfolio,
	LiquidiumSolNativeOutflow
} from '$lib/types/liquidium';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockSolAddress } from '$tests/mocks/sol.mock';
import { runResolvedPromises } from '$tests/utils/timers.test-utils';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { readable } from 'svelte/store';

describe('LiquidiumBorrowModal', () => {
	const market: LiquidiumMarket = {
		poolId: 'pool-sol',
		asset: 'SOL',
		chain: 'SOL',
		supplyApy: 4,
		borrowApy: 8,
		frozen: false,
		available: true
	};

	const portfolio: LiquidiumPortfolio = {
		reserves: [],
		totalSuppliedUsd: 1_000,
		totalBorrowedUsd: 0,
		netValueUsd: 1_000,
		availableBorrowsUsd: 500,
		weightedLiquidationThresholdBps: 8_000,
		healthFactorPercent: 100
	};

	beforeEach(() => {
		vi.clearAllMocks();

		mockAuthStore();
		vi.spyOn(addressesStore, 'ethAddress', 'get').mockImplementation(() =>
			readable(mockEthAddress)
		);
		vi.spyOn(addressesStore, 'solAddressMainnet', 'get').mockImplementation(() =>
			readable(mockSolAddress)
		);

		liquidiumStore.set({ markets: [market], portfolio, assetPrices: { SOL: 150 } });

		// Mainnet today: the minter's 0.002 SOL minimum withdrawal and 0.001 SOL withdrawal fee, each
		// with two 500-lamport ledger fees.
		vi.spyOn(liquidiumSolServices, 'getLiquidiumSolNativeOutflow').mockResolvedValue({
			minimum: 2_001_000n,
			fee: 1_001_000n
		});
	});

	it("holds a native SOL borrow to the ckSOL minter's minimum", async () => {
		const { container } = render(LiquidiumBorrowModal, { props: { market } });

		await waitFor(() => expect(container).toHaveTextContent('0.002001 SOL'));
	});

	// The amount can be checked before the minter answers: the arriving minimum has to check it again,
	// or Review is disabled with no reason shown.
	describe('a minimum that arrives after the amount was checked', () => {
		// The input validates on a 300ms debounce.
		const VALIDATION_DEBOUNCE_MS = 300;

		let resolveOutflow: (outflow: LiquidiumSolNativeOutflow) => void;

		beforeEach(() => {
			vi.useFakeTimers();

			vi.mocked(liquidiumSolServices.getLiquidiumSolNativeOutflow).mockReturnValue(
				new Promise((resolve) => {
					resolveOutflow = resolve;
				})
			);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('shows the below-minimum error', async () => {
			const { container, getByPlaceholderText } = render(LiquidiumBorrowModal, {
				props: { market }
			});

			await vi.advanceTimersByTimeAsync(0);

			await fireEvent.input(getByPlaceholderText('0'), { target: { value: '0.002' } });
			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).not.toHaveTextContent(en.liquidium.text.borrow_below_minimum);

			resolveOutflow({ minimum: 2_001_000n, fee: 1_001_000n });
			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).toHaveTextContent(en.liquidium.text.borrow_below_minimum);
		});
	});

	it('reads no minter minimum or fee for the ckSOL rail', async () => {
		const { container } = render(LiquidiumBorrowModal, {
			props: { market: { ...market, chain: 'ICP' } }
		});

		await waitFor(() => expect(container).toHaveTextContent(en.liquidium.text.borrow_apy));
		await runResolvedPromises();

		expect(liquidiumSolServices.getLiquidiumSolNativeOutflow).not.toHaveBeenCalled();
		expect(container).not.toHaveTextContent(en.liquidium.text.payout_fee);
	});

	it("shows the ckSOL minter's fee and what arrives, on the form and the review", async () => {
		const { container, getByPlaceholderText, getByRole } = render(LiquidiumBorrowModal, {
			props: { market }
		});

		await fireEvent.input(getByPlaceholderText('0'), { target: { value: '0.5' } });

		await waitFor(() => expect(container).toHaveTextContent(en.liquidium.text.you_receive));

		expect(container).toHaveTextContent(en.liquidium.text.payout_fee);
		expect(container).toHaveTextContent('0.001001 SOL');
		expect(container).toHaveTextContent('0.498999 SOL');

		const review = getByRole('button', { name: en.send.text.review });

		await waitFor(() => expect(review).toBeEnabled());
		await fireEvent.click(review);

		await waitFor(() =>
			expect(getByRole('button', { name: en.liquidium.text.action_borrow })).toBeInTheDocument()
		);

		expect(container).toHaveTextContent('0.001001 SOL');
		expect(container).toHaveTextContent('0.498999 SOL');
	});

	it('borrows native SOL to the mainnet SOL address', async () => {
		const executeSpy = vi
			.spyOn(liquidiumBorrowServices, 'executeLiquidiumBorrow')
			.mockResolvedValue(undefined);

		const { getByPlaceholderText, getByRole } = render(LiquidiumBorrowModal, {
			props: { market }
		});

		await fireEvent.input(getByPlaceholderText('0'), { target: { value: '0.5' } });

		const review = getByRole('button', { name: en.send.text.review });

		await waitFor(() => expect(review).toBeEnabled());
		await fireEvent.click(review);

		await fireEvent.click(
			await waitFor(() => getByRole('button', { name: en.liquidium.text.action_borrow }))
		);

		await waitFor(() =>
			expect(executeSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					poolId: 'pool-sol',
					asset: 'SOL',
					chain: 'SOL',
					amount: 500_000_000n,
					receiverAddress: mockSolAddress
				})
			)
		);
	});
});
