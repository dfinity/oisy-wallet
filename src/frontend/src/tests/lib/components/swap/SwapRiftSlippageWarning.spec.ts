import SwapRiftSlippageWarning from '$lib/components/swap/SwapRiftSlippageWarning.svelte';
import { SWAP_RIFT_SLIPPAGE_WARNING } from '$lib/constants/test-ids.constants';
import { SWAP_AMOUNTS_CONTEXT_KEY, initSwapAmountsStore } from '$lib/stores/swap-amounts.store';
import { SwapProvider, type SwapMappedResult } from '$lib/types/swap';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import en from '$tests/mocks/i18n.mock';
import { mockRiftQuote } from '$tests/mocks/rift.mock';
import { mockNearIntentsProvider } from '$tests/mocks/swap.mocks';
import { render, waitFor } from '@testing-library/svelte';

describe('SwapRiftSlippageWarning', () => {
	const riftOffer: SwapMappedResult = {
		provider: SwapProvider.RIFT,
		receiveAmount: BigInt(mockRiftQuote.estimated_amount_out),
		swapDetails: mockRiftQuote
	};

	const onlyOfferWarning = replacePlaceholders(en.swap.text.no_slippage_protection, {
		$provider: 'Rift'
	});
	const otherOffersWarning = replacePlaceholders(en.swap.text.no_slippage_protection_select_other, {
		$provider: 'Rift'
	});

	const renderWarning = ({
		swaps,
		selectedProvider
	}: {
		swaps: SwapMappedResult[];
		selectedProvider?: SwapMappedResult;
	}) => {
		const store = initSwapAmountsStore();
		store.setSwaps({ swaps, amountForSwap: 1, selectedProvider });

		const context = new Map();
		context.set(SWAP_AMOUNTS_CONTEXT_KEY, { store });

		return { store, ...render(SwapRiftSlippageWarning, { context }) };
	};

	it('warns that Rift has no slippage protection when it is the only offer', () => {
		const { getByTestId } = renderWarning({ swaps: [riftOffer], selectedProvider: riftOffer });

		expect(getByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveTextContent(
			"Rift does not provide slippage protection and can't guarantee a minimum."
		);
		expect(getByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveTextContent(onlyOfferWarning);
		expect(getByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).not.toHaveTextContent(
			'Select a different provider'
		);
		expect(getByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveClass('bg-warning-light');
	});

	it('warns, pointing to a different provider, when Rift is selected among other offers', () => {
		const { getByTestId } = renderWarning({
			swaps: [riftOffer, mockNearIntentsProvider],
			selectedProvider: riftOffer
		});

		expect(getByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveTextContent(otherOffersWarning);
		expect(getByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveClass('bg-warning-light');
	});

	it.each([
		{
			label: 'another provider is selected while Rift is listed',
			swaps: [mockNearIntentsProvider, riftOffer],
			selectedProvider: mockNearIntentsProvider
		},
		{
			label: 'only another provider has an offer',
			swaps: [mockNearIntentsProvider],
			selectedProvider: mockNearIntentsProvider
		},
		{ label: 'there is no offer', swaps: [], selectedProvider: undefined }
	])('does not warn when $label', ({ swaps, selectedProvider }) => {
		const { queryByTestId } = renderWarning({ swaps, selectedProvider });

		expect(queryByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).not.toBeInTheDocument();
	});

	// A pick by hand or a quote refresh can switch to or away from Rift, and change which offers
	// are listed beside it.
	it('follows the selected offer and the offers listed', async () => {
		const { store, queryByTestId } = renderWarning({
			swaps: [mockNearIntentsProvider, riftOffer],
			selectedProvider: mockNearIntentsProvider
		});

		expect(queryByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).not.toBeInTheDocument();

		store.setSelectedProvider(riftOffer);

		await waitFor(() =>
			expect(queryByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveTextContent(otherOffersWarning)
		);

		store.setSwaps({ swaps: [riftOffer], amountForSwap: 1, selectedProvider: riftOffer });

		await waitFor(() =>
			expect(queryByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).toHaveTextContent(onlyOfferWarning)
		);

		store.setSelectedProvider(mockNearIntentsProvider);

		await waitFor(() => expect(queryByTestId(SWAP_RIFT_SLIPPAGE_WARNING)).not.toBeInTheDocument());
	});
});
