import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import LiquidiumBorrowForm from '$lib/components/liquidium/borrow/LiquidiumBorrowForm.svelte';
import type { LiquidiumBorrowPreview } from '$lib/services/liquidium-borrow.services';
import type { LiquidiumMarket, LiquidiumPortfolio } from '$lib/types/liquidium';
import en from '$tests/mocks/i18n.mock';
import { fireEvent, render } from '@testing-library/svelte';

describe('LiquidiumBorrowForm', () => {
	const market: LiquidiumMarket = {
		poolId: 'pool-btc',
		asset: 'BTC',
		chain: 'BTC',
		supplyApy: 5,
		borrowApy: 9,
		frozen: false,
		available: true
	};

	const portfolio = (overrides: Partial<LiquidiumPortfolio> = {}): LiquidiumPortfolio => ({
		reserves: [],
		totalSuppliedUsd: 200_000,
		totalBorrowedUsd: 0,
		netValueUsd: 200_000,
		availableBorrowsUsd: 100_000,
		weightedLiquidationThresholdBps: 8000,
		healthFactorPercent: 100,
		...overrides
	});

	const preview = (overrides: Partial<LiquidiumBorrowPreview> = {}): LiquidiumBorrowPreview => ({
		resultingLtvPercent: 40,
		projectedHealthPercent: 70,
		healthLevel: 'healthy',
		valid: true,
		...overrides
	});

	const baseProps = {
		market,
		borrowToken: BTC_MAINNET_TOKEN,
		borrowPrice: 60_000,
		portfolio: portfolio(),
		preview: preview(),
		amount: undefined,
		confirmChecked: false,
		onClose: () => {},
		onNext: () => {}
	};

	const reviewButton = (getByRole: ReturnType<typeof render>['getByRole']) =>
		getByRole('button', { name: en.send.text.review });

	it('renders the collateral context, borrow APY, minimum borrow and risk line', () => {
		const { container } = render(LiquidiumBorrowForm, { props: baseProps });

		expect(container).toHaveTextContent(en.liquidium.text.collateral);
		expect(container).toHaveTextContent(en.liquidium.text.borrowing_power);
		expect(container).toHaveTextContent(en.liquidium.text.borrow_apy);
		expect(container).toHaveTextContent(en.liquidium.text.resulting_ltv);
		expect(container).toHaveTextContent(en.liquidium.text.minimum_borrow);
		expect(container).toHaveTextContent(en.liquidium.text.borrow_risk_info);
	});

	it('disables Review with no amount entered', () => {
		const { getByRole } = render(LiquidiumBorrowForm, { props: baseProps });

		expect(reviewButton(getByRole)).toBeDisabled();
	});

	it('enables Review for a valid amount with a healthy projection', () => {
		const { getByRole } = render(LiquidiumBorrowForm, {
			props: { ...baseProps, amount: 1 }
		});

		expect(reviewButton(getByRole)).toBeEnabled();
	});

	it('requires confirmation for a non-healthy projection before Review', async () => {
		const { container, getByRole } = render(LiquidiumBorrowForm, {
			props: { ...baseProps, amount: 1, preview: preview({ healthLevel: 'at-risk' }) }
		});

		expect(container).toHaveTextContent(en.liquidium.text.borrow_at_risk_warning);
		expect(container).toHaveTextContent(en.liquidium.text.borrow_risk_confirm);
		expect(reviewButton(getByRole)).toBeDisabled();

		await fireEvent.click(getByRole('checkbox'));

		expect(reviewButton(getByRole)).toBeEnabled();
	});

	it('blocks borrowing and warns when the price is unavailable', () => {
		const { container, getByRole } = render(LiquidiumBorrowForm, {
			props: { ...baseProps, amount: 1, borrowPrice: 0 }
		});

		expect(container).toHaveTextContent(en.liquidium.text.borrow_prices_unavailable);
		expect(reviewButton(getByRole)).toBeDisabled();
	});

	it('shows the activation fee info only when the pool charges one', () => {
		const { queryByTestId, unmount } = render(LiquidiumBorrowForm, { props: baseProps });

		expect(queryByTestId('liquidium-activation-fee-info')).not.toBeInTheDocument();

		unmount();

		const { getByTestId } = render(LiquidiumBorrowForm, {
			props: { ...baseProps, market: { ...market, activationFeePercent: 0.5 } }
		});

		expect(getByTestId('liquidium-activation-fee-info')).toBeInTheDocument();
	});

	describe('with the activation fee', () => {
		// The input validates on a 300ms debounce.
		const VALIDATION_DEBOUNCE_MS = 300;

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		// $100k power at $60k/BTC: 1.665 BTC principal is $99.9k, but $100.4k of debt at 0.5%.
		const amount = 1.665;

		it('accepts the principal when the pool charges no fee', async () => {
			const { container } = render(LiquidiumBorrowForm, { props: { ...baseProps, amount } });

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).not.toHaveTextContent(en.liquidium.text.borrow_exceeds_power);
		});

		it('rejects the principal once the fee pushes the debt over the borrowing power', async () => {
			const { container } = render(LiquidiumBorrowForm, {
				props: { ...baseProps, amount, market: { ...market, activationFeePercent: 0.5 } }
			});

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).toHaveTextContent(en.liquidium.text.borrow_exceeds_power);
		});
	});

	// Native SOL pays out through the ckSOL minter, whose minimum is above the protocol's 0.001 SOL.
	describe('with a rail minimum', () => {
		// The input validates on a 300ms debounce.
		const VALIDATION_DEBOUNCE_MS = 300;

		const solProps = {
			...baseProps,
			market: { ...market, poolId: 'pool-sol', asset: 'SOL', chain: 'SOL' },
			borrowToken: SOLANA_TOKEN,
			borrowPrice: 150,
			railMinimum: 2_001_000n
		};

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("shows the rail's minimum at full precision when it is above the protocol's", () => {
			const { container } = render(LiquidiumBorrowForm, { props: solProps });

			expect(container).toHaveTextContent('0.002001 SOL');
		});

		it('holds Review while it loads, showing no minimum yet', async () => {
			const { container, getByRole } = render(LiquidiumBorrowForm, {
				props: { ...solProps, railMinimum: undefined, railMinimumState: 'loading', amount: 0.5 }
			});

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).not.toHaveTextContent('0.001 SOL');
			expect(reviewButton(getByRole)).toBeDisabled();
		});

		it('holds Review and says so when it could not be read', async () => {
			const { container, getByRole } = render(LiquidiumBorrowForm, {
				props: { ...solProps, railMinimum: undefined, railMinimumState: 'unavailable', amount: 0.5 }
			});

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).toHaveTextContent(en.liquidium.text.rail_minimum_unavailable);
			expect(container).not.toHaveTextContent(en.liquidium.text.minimum_borrow);
			expect(reviewButton(getByRole)).toBeDisabled();
		});

		it('enables Review once it is read', async () => {
			const { getByRole } = render(LiquidiumBorrowForm, {
				props: { ...solProps, amount: 0.5 }
			});

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(reviewButton(getByRole)).toBeEnabled();
		});

		it("keeps the protocol's minimum when the rail's is below it", () => {
			const { container } = render(LiquidiumBorrowForm, {
				props: { ...solProps, railMinimum: 500_000n }
			});

			expect(container).toHaveTextContent('0.001 SOL');
		});

		it('blocks an amount below it', async () => {
			const { container, getByRole } = render(LiquidiumBorrowForm, {
				props: { ...solProps, amount: 0.002 }
			});

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).toHaveTextContent(en.liquidium.text.borrow_below_minimum);
			expect(reviewButton(getByRole)).toBeDisabled();
		});

		it('accepts the minimum itself', async () => {
			const { container, getByRole } = render(LiquidiumBorrowForm, {
				props: { ...solProps, amount: 0.002001 }
			});

			await vi.advanceTimersByTimeAsync(VALIDATION_DEBOUNCE_MS);

			expect(container).not.toHaveTextContent(en.liquidium.text.borrow_below_minimum);
			expect(reviewButton(getByRole)).toBeEnabled();
		});
	});
});
