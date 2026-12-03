import { ZERO } from '$lib/constants/app.constants';
import { SPL_TOKEN_MAX_AMOUNT } from '$sol/constants/sol.constants';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SplScaledUiAmountConfig } from '$sol/types/spl';
import { isNullish } from '@dfinity/utils';

const isMultiplier = (value: number): boolean => Number.isFinite(value) && value > 0;

/**
 * The scaled UI amount of a mint, read from its `jsonParsed` account. `undefined` when the account
 * is not a mint or carries no such extension: its amounts are what the chain holds.
 *
 * An account the RPC did not parse, or a configuration it cannot read, throws rather than reading
 * as none, which would show and send the raw amount as if it were the scaled one.
 */
export const parseScaledUiAmountConfig = (
	account: NonNullable<SolanaParsedAccountInfo>
): SplScaledUiAmountConfig | undefined => {
	const { data } = account;

	if (!('parsed' in data)) {
		throw new Error('Unreadable scaled UI amount configuration.');
	}

	if (data.parsed.type !== 'mint') {
		return;
	}

	const { extensions } = (data.parsed.info ?? {}) as {
		extensions?: { extension: string; state?: Record<string, unknown> }[];
	};

	const extension = extensions?.find(({ extension }) => extension === 'scaledUiAmountConfig');

	if (isNullish(extension)) {
		return;
	}

	const state = extension.state ?? {};

	const config: SplScaledUiAmountConfig = {
		multiplier: Number(state.multiplier),
		newMultiplier: Number(state.newMultiplier),
		newMultiplierEffectiveTimestamp: Number(state.newMultiplierEffectiveTimestamp)
	};

	if (
		!isMultiplier(config.multiplier) ||
		!isMultiplier(config.newMultiplier) ||
		!Number.isFinite(config.newMultiplierEffectiveTimestamp)
	) {
		throw new Error('Unreadable scaled UI amount configuration.');
	}

	return config;
};

/**
 * The multiplier in effect at a time, chosen as the token program chooses it: the new one from its
 * effective time on.
 */
export const scaledUiAmountMultiplier = ({
	config: { multiplier, newMultiplier, newMultiplierEffectiveTimestamp },
	nowSeconds = Date.now() / 1000
}: {
	config: SplScaledUiAmountConfig;
	nowSeconds?: number;
}): number => (nowSeconds >= newMultiplierEffectiveTimestamp ? newMultiplier : multiplier);

/**
 * A raw amount in the token's scaled terms, in base units of its decimals: the amount a holder has,
 * as the token program's `AmountToUiAmount` states it, the raw amount times the multiplier in
 * floating point, rounded down. In base units, it does not depend on the decimals. A negative
 * amount, a change in a balance, scales like its size.
 */
export const toScaledUiAmount = ({
	amount,
	multiplier
}: {
	amount: bigint;
	multiplier: number;
}): bigint => {
	if (amount < ZERO) {
		return -toScaledUiAmount({ amount: -amount, multiplier });
	}

	return BigInt(Math.trunc(Number(amount) * multiplier));
};

/**
 * A scaled amount, in base units of the token's decimals, as the raw amount the chain moves: the
 * raw amount that `toScaledUiAmount` states as it, or as the most it can below it. Where several
 * raw amounts state the same, below a multiplier of one, the smallest of them, so that the whole
 * balance shown never asks for more than the balance. An amount of zero or below moves nothing.
 *
 * The token program's own `UiAmountToAmount` divides in floating point and can come out a unit short
 * of an amount it states exactly, one share at a multiplier of ten among them. The scaled amount
 * never decreases as the raw one grows, so both raw amounts are found by bisection over every amount
 * a token account can hold: exact in 64 steps, also where floating point counts in steps wider than
 * one unit.
 */
export const fromScaledUiAmount = ({
	amount,
	multiplier
}: {
	amount: bigint;
	multiplier: number;
}): bigint => {
	const scaled = (raw: bigint): bigint => toScaledUiAmount({ amount: raw, multiplier });

	// The largest raw amount that states at most `target`, which is not below zero.
	const largestStatingAtMost = (target: bigint): bigint => {
		if (scaled(SPL_TOKEN_MAX_AMOUNT) <= target) {
			return SPL_TOKEN_MAX_AMOUNT;
		}

		// `low` states at most the target, `high` more than it.
		let low = ZERO;
		let high = SPL_TOKEN_MAX_AMOUNT;

		while (high - low > 1n) {
			const middle = (low + high) / 2n;

			if (scaled(middle) <= target) {
				low = middle;
			} else {
				high = middle;
			}
		}

		return low;
	};

	if (amount <= ZERO) {
		return ZERO;
	}

	const stated = scaled(largestStatingAtMost(amount));

	// The first raw amount that states it: one past the last that states less.
	return stated === ZERO ? ZERO : largestStatingAtMost(stated - 1n) + 1n;
};
