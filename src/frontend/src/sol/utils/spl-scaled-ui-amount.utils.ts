import { ZERO } from '$lib/constants/app.constants';
import { SPL_TOKEN_MAX_AMOUNT } from '$sol/constants/sol.constants';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SplScaledUiAmountConfig } from '$sol/types/spl';
import { isNullish } from '@dfinity/utils';

// A multiplier under which every amount an account can hold scales to a finite one. The token
// program accepts any positive normal double and prints an amount that overflows as `inf`, which no
// amount OISY shows or sends can state.
const isMultiplier = (value: number): boolean =>
	value > 0 && Number.isFinite(Number(SPL_TOKEN_MAX_AMOUNT) * value);

// A mint's decimals are a `u8`.
const isDecimals = (value: number): boolean =>
	Number.isInteger(value) && value >= 0 && value <= 255;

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

	const { decimals, extensions } = (data.parsed.info ?? {}) as {
		decimals?: unknown;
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
		newMultiplierEffectiveTimestamp: Number(state.newMultiplierEffectiveTimestamp),
		decimals: Number(decimals)
	};

	if (
		!isMultiplier(config.multiplier) ||
		!isMultiplier(config.newMultiplier) ||
		!Number.isFinite(config.newMultiplierEffectiveTimestamp) ||
		!isDecimals(config.decimals)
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

// Ten to the `decimals` in floating point, computed in the order of the `num_traits::pow` the token
// program calls, so that it rounds the same where the power cannot be exact.
const powTen = (decimals: number): number => {
	// Anything but a mint's decimals would never leave the loop below.
	if (!isDecimals(decimals)) {
		throw new RangeError(`No scaled amount at ${decimals} decimals.`);
	}

	let base = 10;
	let exponent = decimals;

	if (exponent === 0) {
		return 1;
	}

	while ((exponent & 1) === 0) {
		base = base * base;
		exponent >>= 1;
	}

	if (exponent === 1) {
		return base;
	}

	let power = base;

	while (exponent > 1) {
		exponent >>= 1;
		base = base * base;

		if ((exponent & 1) === 1) {
			power = power * base;
		}
	}

	return power;
};

// A finite, non-negative double times ten to the `decimals`, rounded half to even from its exact
// value: what printing it with that many places, as Rust does, states in base units.
const toPrintedBaseUnits = ({ value, decimals }: { value: number; decimals: number }): bigint => {
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, value);

	const bits = view.getBigUint64(0);
	const biasedExponent = Number((bits >> 52n) & 0x7ffn);
	const fraction = bits & ((1n << 52n) - 1n);

	// The double is exactly `mantissa` times two to the `exponent`.
	const mantissa = biasedExponent === 0 ? fraction : fraction | (1n << 52n);
	const exponent = (biasedExponent === 0 ? 1 : biasedExponent) - 1075;

	const scaled = mantissa * 10n ** BigInt(decimals);

	if (exponent >= 0) {
		return scaled << BigInt(exponent);
	}

	const divisor = 1n << BigInt(-exponent);
	const quotient = scaled / divisor;
	const twiceRemainder = 2n * (scaled % divisor);

	return twiceRemainder > divisor || (twiceRemainder === divisor && quotient % 2n === 1n)
		? quotient + 1n
		: quotient;
};

/**
 * A raw amount in the token's scaled terms, in base units of its decimals: the amount a holder has,
 * as the token program's `AmountToUiAmount` states it. The program truncates the raw amount times
 * the multiplier in floating point, divides that by ten to the decimals, again in floating point,
 * and prints the quotient with as many places. Below 2^52 base units the quotient stays within half
 * a unit of the product, which it then states; above, the last digit can move. A negative amount, a
 * change in a balance, scales like its size.
 */
export const toScaledUiAmount = ({
	amount,
	multiplier,
	decimals
}: {
	amount: bigint;
	multiplier: number;
	decimals: number;
}): bigint => {
	if (amount < ZERO) {
		return -toScaledUiAmount({ amount: -amount, multiplier, decimals });
	}

	const quotient = Math.trunc(Number(amount) * multiplier) / powTen(decimals);

	if (!Number.isFinite(quotient)) {
		throw new RangeError(`The amount ${amount} does not scale to a finite amount.`);
	}

	return toPrintedBaseUnits({ value: quotient, decimals });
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
	multiplier,
	decimals
}: {
	amount: bigint;
	multiplier: number;
	decimals: number;
}): bigint => {
	const scaled = (raw: bigint): bigint => toScaledUiAmount({ amount: raw, multiplier, decimals });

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
