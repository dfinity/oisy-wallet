import type { TokenId } from '$lib/types/token';
import { nonNullish } from '@dfinity/utils';
import { writable, type Readable } from 'svelte/store';

/**
 * Per token: the multiplier of an ERC-20 with a scaled UI amount (ERC-8056), with 18 decimals, or
 * `null` for a token without one. A token without an entry has not been read yet.
 */
export type Erc20ScaledUiAmountData = Partial<Record<TokenId, bigint | null>>;

interface Erc20ScaledUiAmountStore extends Readable<Erc20ScaledUiAmountData> {
	// `readAt`: when the read began, in milliseconds since the epoch; now when not given.
	set: (params: { tokenId: TokenId; multiplier: bigint | null; readAt?: number }) => void;
	reset: () => void;
	// When the read of what the store holds for a token began, in milliseconds since the epoch.
	receivedAt: (tokenId: TokenId) => number | undefined;
}

/**
 * The scaled UI amount of the ERC-20 tokens read so far. The issuer can change a multiplier at any
 * time, so the store notes when the read of each one began: a reader asks again once it is older
 * than it accepts, and every balance load brings those of the loaded tokens again. A read that
 * changes nothing notifies no reader.
 *
 * Reads of one token can be answered in another order than they were sent. So the store keeps, per
 * token, the read that began last: a read that began before the one it holds changes nothing, not
 * even the time it notes.
 */
const initErc20ScaledUiAmountStore = (): Erc20ScaledUiAmountStore => {
	let data: Erc20ScaledUiAmountData = {};

	const { subscribe, set } = writable<Erc20ScaledUiAmountData>(data);

	const received = new Map<TokenId, number>();

	return {
		subscribe,
		set: ({ tokenId, multiplier, readAt = Date.now() }) => {
			const held = received.get(tokenId);

			if (nonNullish(held) && held > readAt) {
				return;
			}

			received.set(tokenId, readAt);

			if (data[tokenId] === multiplier) {
				return;
			}

			data = { ...data, [tokenId]: multiplier };

			set(data);
		},
		reset: () => {
			received.clear();

			data = {};

			set(data);
		},
		receivedAt: (tokenId) => received.get(tokenId)
	};
};

export const erc20ScaledUiAmountStore = initErc20ScaledUiAmountStore();
