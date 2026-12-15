import LiquidiumProviderTag from '$lib/components/liquidium/LiquidiumProviderTag.svelte';
import { lendBorrowProvidersConfig } from '$lib/config/lend-borrow.config';
import { LendBorrowProvider } from '$lib/types/lend-borrow';
import { render } from '@testing-library/svelte';

describe('LiquidiumProviderTag', () => {
	it("shows Liquidium's logo, named Liquidium for screen readers", () => {
		const { getByRole } = render(LiquidiumProviderTag);

		expect(
			getByRole('img', { name: lendBorrowProvidersConfig[LendBorrowProvider.LIQUIDIUM].name })
		).toBeInTheDocument();
	});
});
