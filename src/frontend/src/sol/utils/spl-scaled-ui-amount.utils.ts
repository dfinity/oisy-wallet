import { ZERO } from '$lib/constants/app.constants';
import { parseToken } from '$lib/utils/parse.utils';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SplScaledUiAmountConfig } from '$sol/types/spl';
import { isNullish } from '@dfinity/utils';
import {
	amountToUiAmountForScaledUiAmountMintWithoutSimulation,
	uiAmountToAmountForScaledUiAmountMintWithoutSimulation
} from '@solana-program/token-2022';
import { formatUnits } from 'ethers/utils';

const isMultiplier = (value: number): boolean => Number.isFinite(value) && value > 0;

/**
 * The scaled UI amount of a mint, read from its `jsonParsed` account. `undefined` when the account
 * is not a mint or carries no such extension: its amounts are what the chain holds.
 *
 * A configuration it cannot read throws rather than reading as none, which would show and send the
 * raw amount as if it were the scaled one.
 */
export const parseScaledUiAmountConfig = (
	account: NonNullable<SolanaParsedAccountInfo>
): SplScaledUiAmountConfig | undefined => {
	const { data } = account;

	if (!('parsed' in data) || data.parsed.type !== 'mint') {
		return;
	}

	const { extensions } = (data.parsed.info ?? {}) as {
		extensions?: { extension: string; state?: Record<string, unknown> }[];
	};

	const state = extensions?.find(({ extension }) => extension === 'scaledUiAmountConfig')?.state;

	if (isNullish(state)) {
		return;
	}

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
 * as the token program's `AmountToUiAmount` states it. A negative amount, a change in a balance,
 * scales like its size.
 */
export const toScaledUiAmount = ({
	amount,
	decimals,
	multiplier
}: {
	amount: bigint;
	decimals: number;
	multiplier: number;
}): bigint => {
	if (amount < ZERO) {
		return -toScaledUiAmount({ amount: -amount, decimals, multiplier });
	}

	return parseToken({
		value: amountToUiAmountForScaledUiAmountMintWithoutSimulation(amount, decimals, multiplier),
		unitName: decimals
	});
};

// How far the raw amount is walked, one unit at a time: each unit is worth the multiplier, so a
// multiplier down to 1/1000 is walked through within it.
const MAX_FROM_SCALED_UI_AMOUNT_STEPS = 1_000;

/**
 * A scaled amount, in base units of the token's decimals, as the raw amount the chain moves: the
 * raw amount that `toScaledUiAmount` states as it, or as the most it can below it. Where several
 * raw amounts state the same, below a multiplier of one, the smallest of them, so that the whole
 * balance shown never asks for more than the balance.
 *
 * The token program's own `UiAmountToAmount` divides in floating point and can come out a unit short
 * of an amount it states exactly, one share at a multiplier of ten among them. Its answer is only
 * where the walk starts.
 */
export const fromScaledUiAmount = ({
	amount,
	decimals,
	multiplier
}: {
	amount: bigint;
	decimals: number;
	multiplier: number;
}): bigint => {
	const scaled = (raw: bigint): bigint => toScaledUiAmount({ amount: raw, decimals, multiplier });

	let raw = uiAmountToAmountForScaledUiAmountMintWithoutSimulation(
		formatUnits(amount, decimals),
		decimals,
		multiplier
	);

	for (let step = 0; step < MAX_FROM_SCALED_UI_AMOUNT_STEPS && raw > ZERO; step++) {
		if (scaled(raw) <= amount) {
			break;
		}

		raw--;
	}

	for (let step = 0; step < MAX_FROM_SCALED_UI_AMOUNT_STEPS; step++) {
		if (scaled(raw + 1n) > amount) {
			break;
		}

		raw++;
	}

	const stated = scaled(raw);

	for (let step = 0; step < MAX_FROM_SCALED_UI_AMOUNT_STEPS && raw > ZERO; step++) {
		if (scaled(raw - 1n) !== stated) {
			break;
		}

		raw--;
	}

	return raw;
};
