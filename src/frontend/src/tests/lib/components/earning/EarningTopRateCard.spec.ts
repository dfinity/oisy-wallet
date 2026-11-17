import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import EarningTopRateCard from '$lib/components/earning/EarningTopRateCard.svelte';
import { lendBorrowProvidersConfig } from '$lib/config/lend-borrow.config';
import { currentCurrency } from '$lib/derived/currency.derived';
import { currentLanguage } from '$lib/derived/i18n.derived';
import { PLAUSIBLE_EVENT_SOURCE_LOCATIONS } from '$lib/enums/plausible';
import { currencyExchangeStore } from '$lib/stores/currency-exchange.store';
import type { EarningTopRate } from '$lib/types/earning';
import { LendBorrowProvider } from '$lib/types/lend-borrow';
import { formatCurrency, formatStakeApyNumber } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { getTokenDisplayName } from '$lib/utils/token.utils';
import en from '$tests/mocks/i18n.mock';
import { fireEvent, render } from '@testing-library/svelte';
import { get } from 'svelte/store';

describe('EarningTopRateCard', () => {
	const topRate = (overrides: Partial<EarningTopRate> = {}): EarningTopRate => ({
		id: 'liquidium-pool-usdt',
		providerId: 'liquidium',
		token: USDT_TOKEN,
		symbol: 'USDT',
		networkIcons: ['eth-icon', 'icp-icon'],
		networkNames: ['Ethereum', 'Internet Computer'],
		apy: 6.47,
		earningPotentialUsd: 64.7,
		hasPosition: false,
		action: vi.fn().mockResolvedValue(undefined),
		...overrides
	});

	const usd = (value: number): string =>
		formatCurrency({
			value,
			currency: get(currentCurrency),
			exchangeRate: get(currencyExchangeStore),
			language: get(currentLanguage)
		}) ?? '';

	it('shows the token, its APY and the Liquidium tag', () => {
		const { container } = render(EarningTopRateCard, {
			props: {
				topRate: topRate(),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN
			}
		});

		expect(container).toHaveTextContent('USDT');
		expect(container).toHaveTextContent(
			`${formatStakeApyNumber(6.47)}% ${en.earning.card_fields.apy}`
		);
		expect(container).toHaveTextContent(
			lendBorrowProvidersConfig[LendBorrowProvider.LIQUIDIUM].name
		);
	});

	it('shows the Autopilot tag for an Autopilot vault', () => {
		const { container } = render(EarningTopRateCard, {
			props: {
				topRate: topRate({ providerId: 'harvest-autopilot' }),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN
			}
		});

		expect(container).toHaveTextContent(en.vaults.text.autopilot);
	});

	it('names every network the rate applies to', () => {
		const { getByRole } = render(EarningTopRateCard, {
			props: {
				topRate: topRate(),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN
			}
		});

		expect(getByRole('img', { name: 'Ethereum, Internet Computer' })).toBeInTheDocument();
	});

	it('keeps the logo column as wide for one network as for two', () => {
		const { getByRole: getByRoleTwo } = render(EarningTopRateCard, {
			props: { topRate: topRate(), uninvestedUsd: 1_000 }
		});
		const { getByRole: getByRoleOne } = render(EarningTopRateCard, {
			props: {
				topRate: topRate({ networkIcons: ['eth-icon'], networkNames: ['Ethereum'] }),
				uninvestedUsd: 1_000
			}
		});

		const two = getByRoleTwo('img', { name: 'Ethereum, Internet Computer' });
		const one = getByRoleOne('img', { name: 'Ethereum' });

		expect(two).toHaveClass('absolute');
		expect(one).toHaveClass('absolute');
		expect(two.parentElement?.className).toBe(one.parentElement?.className);
		expect(two.parentElement).toHaveClass('w-[71px]');
	});

	it('names the token under its symbol', () => {
		const { getByText } = render(EarningTopRateCard, {
			props: {
				topRate: topRate(),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN
			}
		});

		expect(getByText(getTokenDisplayName(USDT_TOKEN))).toBeInTheDocument();
	});

	it('shows in bold blue up to what the rate earns in a year, above the APY, without the total not invested', () => {
		const { container, getByText } = render(EarningTopRateCard, {
			props: {
				topRate: topRate(),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN
			}
		});

		const potential = replacePlaceholders(en.stake.text.potential_earning_per_year_short, {
			$amount: `+${usd(64.7)}`
		});
		const apy = `${formatStakeApyNumber(6.47)}% ${en.earning.card_fields.apy}`;

		expect(getByText(potential)).toHaveClass('text-brand-primary-alt', 'font-bold');
		expect(
			getByText(potential).compareDocumentPosition(getByText(apy)) &
				Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
		expect(container).not.toHaveTextContent(usd(1_000));
	});

	it('shows only the APY, without a yearly amount, for a negative APY', () => {
		const { container, getByText } = render(EarningTopRateCard, {
			props: {
				topRate: topRate({ providerId: 'harvest-autopilot', apy: -1.2, earningPotentialUsd: -12 }),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN
			}
		});

		expect(getByText(`${formatStakeApyNumber(-1.2)}% ${en.earning.card_fields.apy}`)).toBeVisible();
		expect(container).not.toHaveTextContent(usd(12));
	});

	it('opens the opportunity with where the row is shown when clicked', async () => {
		const action = vi.fn().mockResolvedValue(undefined);

		const { getByRole } = render(EarningTopRateCard, {
			props: {
				topRate: topRate({ action }),
				uninvestedUsd: 1_000,
				sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARNING_TAB
			}
		});

		await fireEvent.click(getByRole('button'));

		expect(action).toHaveBeenCalledExactlyOnceWith(PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARNING_TAB);
	});
});
