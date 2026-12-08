import type { Token } from '$lib/types/token';
import { getMultipleAccountsInfoWithContext } from '$sol/api/solana.api';
import {
	SOLANA_MAX_MULTIPLE_ACCOUNTS,
	SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS,
	TOKEN_2022_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import type { SolanaNetworkType } from '$sol/types/network';
import type {
	SplScaledUiAmountConfig,
	SplScaledUiAmountRead,
	SplTokenAddress
} from '$sol/types/spl';
import { mapNetworkIdToNetwork } from '$sol/utils/network.utils';
import {
	fromScaledUiAmount,
	parseScaledUiAmountConfig,
	scaledUiAmountMultiplier,
	toScaledUiAmount
} from '$sol/utils/spl-scaled-ui-amount.utils';
import { isTokenSpl } from '$sol/utils/spl.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

/**
 * Reads, in one call, the scaled UI amount of the mints the store does not hold yet, and of those
 * whose read it received `maxAgeMillis` ago or longer, `SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS` unless
 * told otherwise. That includes a mint read without the extension: Token-2022 lets a mint that has
 * an authority for it be removed once its supply is zero, and a new mint at that address can have
 * the extension.
 *
 * Unlike a token's name, a multiplier decides what an amount is, so no caller goes on without it: a
 * mint that cannot be read rejects the call, whether its request failed, the network did not return
 * it or its configuration does not parse, once every mint that could be read is kept.
 */
export const loadSplScaledUiAmounts = async ({
	tokenAddresses,
	network,
	maxAgeMillis = SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS
}: {
	tokenAddresses: SplTokenAddress[];
	network: SolanaNetworkType;
	maxAgeMillis?: number;
}): Promise<void> => {
	const known = get(splScaledUiAmountStore)[network] ?? {};

	const now = Date.now();

	const stale = (address: SplTokenAddress): boolean =>
		now - (splScaledUiAmountStore.receivedAt({ network, address }) ?? 0) >= maxAgeMillis;

	const missing = [...new Set(tokenAddresses)].filter(
		(address) => !(address in known) || stale(address)
	);

	if (missing.length === 0) {
		return;
	}

	const chunks: SplTokenAddress[][] = [];

	for (let i = 0; i < missing.length; i += SOLANA_MAX_MULTIPLE_ACCOUNTS) {
		chunks.push(missing.slice(i, i + SOLANA_MAX_MULTIPLE_ACCOUNTS));
	}

	// A request that fails leaves only its own mints unread.
	const answers = await Promise.allSettled(
		chunks.map((addresses) => getMultipleAccountsInfoWithContext({ addresses, network }))
	);

	const reads = answers.reduce<Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>>(
		(acc, answer, index) => {
			if (answer.status === 'rejected') {
				return acc;
			}

			const {
				value: { slot, value: accounts }
			} = answer;

			(chunks[index] ?? []).forEach((address, position) => {
				const account = accounts[position];

				if (isNullish(account)) {
					return;
				}

				try {
					acc[address] = { config: parseScaledUiAmountConfig(account) ?? null, slot };
				} catch (_: unknown) {
					// Left unread, as a mint the network does not return is.
				}
			});

			return acc;
		},
		{}
	);

	// Each with the slot of its request, so that a read answered after a later one changes nothing.
	splScaledUiAmountStore.set({ network, reads });

	const unread = missing.filter((address) => !(address in reads));

	if (unread.length > 0) {
		throw new Error(`The scaled UI amount of ${unread.join(', ')} could not be read.`);
	}
};

/**
 * The scaled UI amount of a token's mint, `undefined` when its amounts are not scaled: every token
 * but a Token-2022 mint with a scaled UI amount. Rejects when such a mint cannot be read.
 */
const loadSplScaledUiAmountConfig = async ({
	token,
	maxAgeMillis
}: {
	token: Token;
	maxAgeMillis?: number;
}): Promise<SplScaledUiAmountConfig | undefined> => {
	if (!isTokenSpl(token) || token.owner !== TOKEN_2022_PROGRAM_ADDRESS) {
		return;
	}

	// Not the i18n-backed `safeMapNetworkIdToNetwork`: the Solana wallet worker loads this module,
	// and the i18n store would bring every language into its bundle.
	const network = mapNetworkIdToNetwork(token.network.id);

	if (isNullish(network)) {
		throw new Error(`No Solana network for ${token.network.id.description}.`);
	}

	await loadSplScaledUiAmounts({ tokenAddresses: [token.address], network, maxAgeMillis });

	const config = get(splScaledUiAmountStore)[network]?.[token.address];

	if (config === undefined) {
		throw new Error(`The scaled UI amount of ${token.address} could not be read.`);
	}

	return config ?? undefined;
};

/**
 * Whether a token's amounts are scaled: a Token-2022 mint with a scaled UI amount. Rejects when such
 * a mint cannot be read.
 */
export const isSplScaledUiAmountToken = async (token: Token): Promise<boolean> =>
	nonNullish(await loadSplScaledUiAmountConfig({ token }));

/**
 * An amount of a token as OISY shows and takes it, scaled for a mint with a scaled UI amount, as
 * the raw amount the chain and a swap provider count in. Unchanged for every other token.
 * `maxAgeMillis` is how old the multiplier may be, as for `loadSplScaledUiAmounts`.
 */
export const toSplRawAmount = async ({
	token,
	amount,
	maxAgeMillis
}: {
	token: Token;
	amount: bigint;
	maxAgeMillis?: number;
}): Promise<bigint> => {
	const config = await loadSplScaledUiAmountConfig({ token, maxAgeMillis });

	return isNullish(config)
		? amount
		: fromScaledUiAmount({
				amount,
				multiplier: scaledUiAmountMultiplier({ config }),
				decimals: config.decimals
			});
};

/**
 * A raw amount of a token, as the chain and a swap provider count it, as OISY shows it: scaled for a
 * mint with a scaled UI amount, unchanged for every other token. `maxAgeMillis` is how old the
 * multiplier may be, as for `loadSplScaledUiAmounts`.
 */
export const toSplScaledAmount = async ({
	token,
	amount,
	maxAgeMillis
}: {
	token: Token;
	amount: bigint;
	maxAgeMillis?: number;
}): Promise<bigint> => {
	const config = await loadSplScaledUiAmountConfig({ token, maxAgeMillis });

	return isNullish(config)
		? amount
		: toScaledUiAmount({
				amount,
				multiplier: scaledUiAmountMultiplier({ config }),
				decimals: config.decimals
			});
};

/**
 * A raw amount of a token as OISY shows it, with the multiplier the store holds for its mint now and
 * without reading the mint: for an amount shown again after the read, as a cached quote is.
 * `undefined` when the store holds nothing for a Token-2022 mint. Unchanged for every other token, and
 * for a mint read without a scaled UI amount.
 */
export const toStoredSplScaledAmount = ({
	token,
	amount
}: {
	token: Token;
	amount: bigint;
}): bigint | undefined => {
	if (!isTokenSpl(token) || token.owner !== TOKEN_2022_PROGRAM_ADDRESS) {
		return amount;
	}

	const network = mapNetworkIdToNetwork(token.network.id);

	const config = isNullish(network)
		? undefined
		: get(splScaledUiAmountStore)[network]?.[token.address];

	if (config === undefined) {
		return;
	}

	return isNullish(config)
		? amount
		: toScaledUiAmount({
				amount,
				multiplier: scaledUiAmountMultiplier({ config }),
				decimals: config.decimals
			});
};
