import {
	isErc20ScaledUiAmountToken,
	toErc20RawAmount,
	toErc20ScaledAmount,
	toStoredErc20ScaledAmount
} from '$eth/services/erc20-scaled-ui-amount.services';
import { isTokenErc20 } from '$eth/utils/erc20.utils';
import type { Token } from '$lib/types/token';
import {
	isSplScaledUiAmountToken,
	toSplRawAmount,
	toSplScaledAmount,
	toStoredSplScaledAmount
} from '$sol/services/spl-scaled-ui-amount.services';

// A token with a scaled UI amount, on whichever chain it is: a Token-2022 mint with the extension on
// Solana, an ERC-20 implementing ERC-8056 on an EVM network. Each function hands the token to its
// chain's service, which leaves the amount of every other token unchanged. For providers that take
// tokens of several chains, as a swap does.

interface ScaledUiAmountParams {
	token: Token;
	amount: bigint;
	maxAgeMillis?: number;
}

/**
 * Whether a token's amounts are scaled. Rejects when such a token cannot be read.
 */
export const isScaledUiAmountToken = (token: Token): Promise<boolean> =>
	isTokenErc20(token) ? isErc20ScaledUiAmountToken(token) : isSplScaledUiAmountToken(token);

/**
 * An amount as OISY shows and takes it, as the raw amount the chain and a provider count in.
 */
export const toRawTokenAmount = (params: ScaledUiAmountParams): Promise<bigint> =>
	isTokenErc20(params.token) ? toErc20RawAmount(params) : toSplRawAmount(params);

/**
 * A raw amount, as the chain and a provider count it, as OISY shows it.
 */
export const toScaledTokenAmount = (params: ScaledUiAmountParams): Promise<bigint> =>
	isTokenErc20(params.token) ? toErc20ScaledAmount(params) : toSplScaledAmount(params);

/**
 * A raw amount as OISY shows it, with the multiplier read before and without reading the token
 * again. `undefined` when nothing was read yet for a token that may scale.
 */
export const toStoredScaledTokenAmount = (
	params: Omit<ScaledUiAmountParams, 'maxAgeMillis'>
): bigint | undefined =>
	isTokenErc20(params.token) ? toStoredErc20ScaledAmount(params) : toStoredSplScaledAmount(params);
