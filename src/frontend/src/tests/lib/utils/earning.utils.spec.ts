import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { ZERO } from '$lib/constants/app.constants';
import type { EarningTopRate } from '$lib/types/earning';
import type { TokenUi } from '$lib/types/token-ui';
import { heldTopRate } from '$lib/utils/earning.utils';

describe('earning.utils', () => {
	describe('heldTopRate', () => {
		const held = ({
			token,
			balance
		}: {
			token: typeof USDT_TOKEN;
			balance: bigint | null;
		}): TokenUi => ({
			...token,
			balance
		});

		const topRate = ({
			token,
			apy
		}: {
			token: typeof USDT_TOKEN;
			apy: number;
		}): EarningTopRate => ({
			id: `top-rate-${token.symbol}`,
			providerId: 'liquidium',
			token,
			symbol: token.symbol,
			networkIcons: [],
			networkNames: [],
			apy,
			earningPotentialUsd: 0,
			hasPosition: false,
			tokenIds: [token.id],
			action: vi.fn()
		});

		const usdtRate = topRate({ token: USDT_TOKEN, apy: 6.47 });
		const usdcRate = topRate({ token: USDC_TOKEN, apy: 5.75 });

		const topRateByTokenId = new Map([
			[USDT_TOKEN.id, usdtRate],
			[USDC_TOKEN.id, usdcRate]
		]);

		it('returns the best rate among the tokens the user holds', () => {
			expect(
				heldTopRate({
					tokens: [
						held({ token: USDC_TOKEN, balance: 1_000_000n }),
						held({ token: USDT_TOKEN, balance: 1_000_000n })
					],
					topRateByTokenId
				})
			).toBe(usdtRate);
		});

		it('leaves out the tokens the user holds none of', () => {
			expect(
				heldTopRate({
					tokens: [
						held({ token: USDC_TOKEN, balance: 1_000_000n }),
						held({ token: USDT_TOKEN, balance: ZERO })
					],
					topRateByTokenId
				})
			).toBe(usdcRate);

			expect(
				heldTopRate({ tokens: [held({ token: USDT_TOKEN, balance: null })], topRateByTokenId })
			).toBeUndefined();
		});

		it('returns undefined when no held token has a top rate', () => {
			expect(
				heldTopRate({
					tokens: [held({ token: USDT_TOKEN, balance: 1_000_000n })],
					topRateByTokenId: new Map()
				})
			).toBeUndefined();
		});
	});
});
