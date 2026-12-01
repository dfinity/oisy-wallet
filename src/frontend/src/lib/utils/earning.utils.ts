import { ZERO } from '$lib/constants/app.constants';
import type { EarningTopRate } from '$lib/types/earning';
import type { TokenId } from '$lib/types/token';
import type { TokenUi } from '$lib/types/token-ui';
import { isNullish } from '@dfinity/utils';

// The best top rate among the tokens the user holds, for the tag beside a token or a token group;
// undefined when they hold none that has one.
export const heldTopRate = ({
	tokens,
	topRateByTokenId
}: {
	tokens: TokenUi[];
	topRateByTokenId: Map<TokenId, EarningTopRate>;
}): EarningTopRate | undefined =>
	tokens.reduce<EarningTopRate | undefined>((best, { id, balance }) => {
		const topRate = topRateByTokenId.get(id);

		if (isNullish(topRate) || isNullish(balance) || balance <= ZERO) {
			return best;
		}

		return isNullish(best) || topRate.apy > best.apy ? topRate : best;
	}, undefined);
