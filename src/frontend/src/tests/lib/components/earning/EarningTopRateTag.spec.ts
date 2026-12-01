import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import EarningTopRateTag from '$lib/components/earning/EarningTopRateTag.svelte';
import type { EarningTopRate } from '$lib/types/earning';
import { formatStakeApyNumber } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import en from '$tests/mocks/i18n.mock';
import { fireEvent, render } from '@testing-library/svelte';

describe('EarningTopRateTag', () => {
	const label = `${formatStakeApyNumber(6.47)}% ${en.earning.card_fields.apy}`;

	const topRate = (action = vi.fn().mockResolvedValue(undefined)): EarningTopRate => ({
		id: 'liquidium-pool-usdt',
		providerId: 'liquidium',
		token: USDT_TOKEN,
		symbol: 'USDT',
		networkIcons: [],
		networkNames: [],
		apy: 6.47,
		earningPotentialUsd: 0,
		hasPosition: false,
		tokenIds: [USDT_TOKEN.id],
		action
	});

	it('shows the APY', () => {
		const { getByRole } = render(EarningTopRateTag, { props: { topRate: topRate() } });

		expect(getByRole('button')).toHaveTextContent(label);
	});

	it('says that it earns that rate', () => {
		const { getByRole } = render(EarningTopRateTag, { props: { topRate: topRate() } });

		expect(getByRole('button')).toHaveAccessibleName(
			replacePlaceholders(en.earning.text.top_rate_tag, { $apy: label })
		);
	});

	it("opens the rate's page", async () => {
		const action = vi.fn().mockResolvedValue(undefined);

		const { getByRole } = render(EarningTopRateTag, { props: { topRate: topRate(action) } });

		await fireEvent.click(getByRole('button'));

		expect(action).toHaveBeenCalledOnce();
	});
});
