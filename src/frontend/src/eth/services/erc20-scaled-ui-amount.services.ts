import { infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import type { EthAddress } from '$eth/types/address';
import {
	fromErc20ScaledUiAmount,
	toErc20ScaledUiAmount
} from '$eth/utils/erc20-scaled-ui-amount.utils';
import { isTokenErc20 } from '$eth/utils/erc20.utils';
import { WALLET_TIMER_INTERVAL_MILLIS, ZERO } from '$lib/constants/app.constants';
import { i18n } from '$lib/stores/i18n.store';
import type { Token, TokenId } from '$lib/types/token';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

/**
 * Whether the store's entry for a token was read within `maxAgeMillis`, by default the balance
 * refresh interval: `loadErc20ScaledUiAmount` serves a multiplier read since without reading again.
 */
export const isErc20ScaledUiAmountFresh = ({
	tokenId,
	maxAgeMillis = WALLET_TIMER_INTERVAL_MILLIS
}: {
	tokenId: TokenId;
	maxAgeMillis?: number;
}): boolean => {
	const receivedAt = erc20ScaledUiAmountStore.receivedAt(tokenId);

	return nonNullish(receivedAt) && Date.now() - receivedAt < maxAgeMillis;
};

/**
 * The multiplier of an ERC-20 with a scaled UI amount (ERC-8056), with 18 decimals, or `undefined`
 * for every other token. Whether a token has one is asked once; its multiplier is read again once
 * the one in `erc20ScaledUiAmountStore` is older than `maxAgeMillis`, by default the balance refresh
 * interval: pass `0` for a read right before signing. Of reads that overlap, the one that began last
 * counts, also for the calls of the others. Rejects when the token cannot be read, rather than
 * counting it as unscaled.
 */
export const loadErc20ScaledUiAmount = async ({
	token,
	maxAgeMillis = WALLET_TIMER_INTERVAL_MILLIS
}: {
	token: Token;
	maxAgeMillis?: number;
}): Promise<bigint | undefined> => {
	if (!isTokenErc20(token)) {
		return;
	}

	const {
		id: tokenId,
		address,
		network: { id: networkId }
	} = token;

	const held = get(erc20ScaledUiAmountStore)[tokenId];

	if (held === null) {
		return;
	}

	if (nonNullish(held) && isErc20ScaledUiAmountFresh({ tokenId, maxAgeMillis })) {
		return held;
	}

	const { supportsScaledUiAmount, uiMultiplier } = infuraErc20Providers(networkId);

	if (isNullish(held) && !(await supportsScaledUiAmount({ address }))) {
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: null });
		return;
	}

	// When the read begins rather than when it answers: reads can answer out of order. Its order tells
	// apart two reads begun within one millisecond, which share the time.
	const readAt = Date.now();
	const read = erc20ScaledUiAmountStore.nextRead();

	const multiplier = await uiMultiplier({ address });

	// A multiplier of zero would state every amount as none, and send nothing for any amount typed.
	// The message can reach a toast, so it is the user's language; the contract is the cause.
	if (multiplier <= ZERO) {
		throw new Error(
			replacePlaceholders(get(i18n).send.error.scaled_ui_amount_unreadable, {
				$symbol: token.symbol
			}),
			{ cause: address }
		);
	}

	erc20ScaledUiAmountStore.set({ tokenId, multiplier, readAt, read });

	// A read that began later can have answered first: the store then kept its multiplier, the newer.
	return get(erc20ScaledUiAmountStore)[tokenId] ?? undefined;
};

/**
 * Whether a token's amounts are scaled: an ERC-20 with a scaled UI amount. Rejects when such a token
 * cannot be read.
 */
export const isErc20ScaledUiAmountToken = async (token: Token): Promise<boolean> =>
	nonNullish(await loadErc20ScaledUiAmount({ token }));

const recordTokensRead = new Set<TokenId>();

/**
 * Reads the multiplier of an ERC-20 a record names that no balance load reads, as it is not enabled.
 * Once per token: a list of records names one token many times. A token that cannot be read stays
 * unread, and a record states no amount of it.
 */
export const loadErc20ScaledUiAmountForRecord = (token: Token) => {
	if (
		!isTokenErc20(token) ||
		get(erc20ScaledUiAmountStore)[token.id] !== undefined ||
		recordTokensRead.has(token.id)
	) {
		return;
	}

	recordTokensRead.add(token.id);

	loadErc20ScaledUiAmount({ token }).catch(() => {
		// Left unread: its amounts are not stated, rather than stated raw.
	});
};

/**
 * An amount of a token as OISY shows and takes it, scaled for an ERC-20 with a scaled UI amount, as
 * the raw amount the chain and a swap provider count in. Unchanged for every other token.
 * `maxAgeMillis` is how old the multiplier may be, as for `loadErc20ScaledUiAmount`.
 */
export const toErc20RawAmount = async ({
	token,
	amount,
	maxAgeMillis
}: {
	token: Token;
	amount: bigint;
	maxAgeMillis?: number;
}): Promise<bigint> => {
	const multiplier = await loadErc20ScaledUiAmount({ token, maxAgeMillis });

	return isNullish(multiplier) ? amount : fromErc20ScaledUiAmount({ amount, multiplier });
};

/**
 * A raw amount of a token, as the chain and a swap provider count it, as OISY shows it: scaled for an
 * ERC-20 with a scaled UI amount, unchanged for every other token. `maxAgeMillis` is how old the
 * multiplier may be, as for `loadErc20ScaledUiAmount`.
 */
export const toErc20ScaledAmount = async ({
	token,
	amount,
	maxAgeMillis
}: {
	token: Token;
	amount: bigint;
	maxAgeMillis?: number;
}): Promise<bigint> => {
	const multiplier = await loadErc20ScaledUiAmount({ token, maxAgeMillis });

	return isNullish(multiplier) ? amount : toErc20ScaledUiAmount({ amount, multiplier });
};

/**
 * A raw amount of a token as OISY shows it, with the multiplier the store holds for it now and
 * without reading the token: for an amount shown again after the read, as a cached quote is.
 * `undefined` when the store holds nothing for an ERC-20. Unchanged for every other token, and for
 * an ERC-20 read without a scaled UI amount.
 */
export const toStoredErc20ScaledAmount = ({
	token,
	amount
}: {
	token: Token;
	amount: bigint;
}): bigint | undefined => {
	if (!isTokenErc20(token)) {
		return amount;
	}

	const multiplier = get(erc20ScaledUiAmountStore)[token.id];

	if (multiplier === undefined) {
		return;
	}

	return multiplier === null ? amount : toErc20ScaledUiAmount({ amount, multiplier });
};

/**
 * The raw amount a transfer of `amount` moves.
 *
 * An ERC-20 with a scaled UI amount is shown and typed in its scaled terms, so the amount is
 * converted with the multiplier read from the token now, never with one held from before. The whole
 * balance shown, when above zero, is sent as the whole raw balance: converted back, it could leave a
 * unit behind. A positive amount below what one raw unit is worth is refused: it would move none of
 * the token, for the fee.
 */
export const toErc20TransferAmount = async ({
	token,
	amount,
	from
}: {
	token: Token;
	amount: bigint;
	from: EthAddress;
}): Promise<bigint> => {
	const multiplier = await loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });

	if (isNullish(multiplier) || !isTokenErc20(token)) {
		return amount;
	}

	const balance = await infuraErc20Providers(token.network.id).balance({
		contract: token,
		address: from
	});

	const currentMultiplier = get(erc20ScaledUiAmountStore)[token.id] ?? multiplier;

	if (
		amount > ZERO &&
		amount === toErc20ScaledUiAmount({ amount: balance, multiplier: currentMultiplier })
	) {
		return balance;
	}

	const transferAmount = fromErc20ScaledUiAmount({ amount, multiplier: currentMultiplier });

	// A check on what the user typed rather than a failure, so the user reads it, in their language.
	if (transferAmount === ZERO && amount > ZERO) {
		throw new Error(get(i18n).send.assertion.amount_invalid);
	}

	return transferAmount;
};
