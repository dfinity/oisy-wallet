import { ERC20_SCALED_UI_AMOUNT_MULTIPLIER_ONE } from '$eth/constants/erc20.constants';
import type { Erc20ScaledUiAmountData } from '$eth/stores/erc20-scaled-ui-amount.store';
import { ZERO } from '$lib/constants/app.constants';
import type { Token } from '$lib/types/token';
import { isNullish } from '@dfinity/utils';

/**
 * A raw amount in the token's scaled terms, as ERC-8056 states it: the raw amount times the
 * multiplier, rounded down. A negative amount, a change in a balance, scales like its size.
 */
export const toErc20ScaledUiAmount = ({
	amount,
	multiplier
}: {
	amount: bigint;
	multiplier: bigint;
}): bigint =>
	amount < ZERO
		? -toErc20ScaledUiAmount({ amount: -amount, multiplier })
		: (amount * multiplier) / ERC20_SCALED_UI_AMOUNT_MULTIPLIER_ONE;

/**
 * A scaled amount as the raw amount the chain moves: the raw amount that `toErc20ScaledUiAmount`
 * states as it, or as the most it can below it, so that a transfer never moves more than the amount
 * typed. Where several raw amounts state the same, below a multiplier of one, the smallest of them.
 * An amount of zero or below moves nothing.
 */
export const fromErc20ScaledUiAmount = ({
	amount,
	multiplier
}: {
	amount: bigint;
	multiplier: bigint;
}): bigint => {
	if (amount <= ZERO) {
		return ZERO;
	}

	// The largest raw amount that states at most `amount`: its product with the multiplier stays
	// below `amount + 1` whole units.
	const largest = ((amount + 1n) * ERC20_SCALED_UI_AMOUNT_MULTIPLIER_ONE - 1n) / multiplier;

	const stated = toErc20ScaledUiAmount({ amount: largest, multiplier });

	// The smallest raw amount that states as much.
	return (stated * ERC20_SCALED_UI_AMOUNT_MULTIPLIER_ONE + multiplier - 1n) / multiplier;
};

/**
 * An amount of a token as OISY shows it: scaled with the multiplier the store holds for an ERC-20
 * with a scaled UI amount, unchanged for any other token and for one not read yet. For display only:
 * records keep the raw amounts the chain states, and checks read those.
 */
export const toDisplayedErc20Amount = ({
	amount,
	token,
	scaledUiAmounts
}: {
	amount: bigint;
	token: Token | undefined;
	scaledUiAmounts: Erc20ScaledUiAmountData;
}): bigint => {
	const multiplier = isNullish(token) ? undefined : scaledUiAmounts[token.id];

	return isNullish(multiplier) ? amount : toErc20ScaledUiAmount({ amount, multiplier });
};
