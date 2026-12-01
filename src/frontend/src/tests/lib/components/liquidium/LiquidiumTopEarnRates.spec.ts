import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import LiquidiumTopEarnRates from '$lib/components/liquidium/LiquidiumTopEarnRates.svelte';
import { lendBorrowProvidersConfig } from '$lib/config/lend-borrow.config';
import { enabledFungibleTokens } from '$lib/derived/tokens.derived';
import { liquidiumStore } from '$lib/stores/liquidium.store';
import { modalStore } from '$lib/stores/modal.store';
import { LendBorrowProvider } from '$lib/types/lend-borrow';
import type { LiquidiumMarket } from '$lib/types/liquidium';
import type { Token } from '$lib/types/token';
import en from '$tests/mocks/i18n.mock';
import { fireEvent, render } from '@testing-library/svelte';
import { get } from 'svelte/store';

vi.mock('$app/navigation', () => ({
	goto: vi.fn()
}));

describe('LiquidiumTopEarnRates', () => {
	const pool = ({ asset, supplyApy }: { asset: string; supplyApy: number }): LiquidiumMarket => ({
		poolId: `pool-${asset.toLowerCase()}`,
		asset,
		chain: asset === 'BTC' ? 'BTC' : 'ETH',
		supplyApy,
		borrowApy: 9,
		frozen: false,
		available: true
	});

	beforeEach(() => {
		liquidiumStore.reset();
		modalStore.close();
	});

	it("lists Liquidium's three best supply rates under its title, without the provider tag", () => {
		liquidiumStore.set({
			markets: [
				pool({ asset: 'USDT', supplyApy: 6.47 }),
				pool({ asset: 'ETH', supplyApy: 1 }),
				pool({ asset: 'USDC', supplyApy: 4 }),
				pool({ asset: 'BTC', supplyApy: 2 })
			],
			portfolio: null,
			assetPrices: {}
		});

		const { container, getAllByRole, queryByRole } = render(LiquidiumTopEarnRates);

		expect(container).toHaveTextContent(en.liquidium.text.top_earn_rates);
		expect(getAllByRole('button')).toHaveLength(3);
		expect(
			queryByRole('img', { name: lendBorrowProvidersConfig[LendBorrowProvider.LIQUIDIUM].name })
		).not.toBeInTheDocument();
	});

	it('is hidden while there is no rate', () => {
		const { container } = render(LiquidiumTopEarnRates);

		expect(container).not.toHaveTextContent(en.liquidium.text.top_earn_rates);
	});

	const enableTokens = (tokens: Token[]) =>
		vi.spyOn(enabledFungibleTokens, 'subscribe').mockImplementation((fn) => {
			fn(tokens);
			return () => {};
		});

	it('opens the supply dialog on the token, also when the user holds none of it', async () => {
		enableTokens([USDT_TOKEN]);
		liquidiumStore.set({
			markets: [pool({ asset: 'USDT', supplyApy: 6.47 })],
			portfolio: null,
			assetPrices: {}
		});

		const { getByRole } = render(LiquidiumTopEarnRates);

		await fireEvent.click(getByRole('button', { name: new RegExp(USDT_TOKEN.symbol) }));

		expect(get(modalStore)?.type).toBe('liquidium-supply');
		expect(getByRole('dialog')).not.toHaveTextContent(en.liquidium.text.select_supply_token);
		expect(getByRole('dialog')).toHaveTextContent(USDT_TOKEN.symbol);
	});

	it("opens the supply dialog without a token when none of the token's networks is enabled", async () => {
		enableTokens([]);
		liquidiumStore.set({
			markets: [pool({ asset: 'USDT', supplyApy: 6.47 })],
			portfolio: null,
			assetPrices: {}
		});

		const { getByRole } = render(LiquidiumTopEarnRates);

		await fireEvent.click(getByRole('button', { name: new RegExp(USDT_TOKEN.symbol) }));

		expect(get(modalStore)?.type).toBe('liquidium-supply');
		expect(getByRole('dialog')).toHaveTextContent(en.liquidium.text.supply_collateral_info);
	});
});
