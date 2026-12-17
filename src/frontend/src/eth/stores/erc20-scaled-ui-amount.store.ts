import type { TokenId } from '$lib/types/token';
import { nonNullish } from '@dfinity/utils';
import { writable, type Readable } from 'svelte/store';

/**
 * Per token: the multiplier of an ERC-20 with a scaled UI amount (ERC-8056), with 18 decimals, or
 * `null` for a token without one. A token without an entry has not been read yet.
 */
export type Erc20ScaledUiAmountData = Partial<Record<TokenId, bigint | null>>;

interface Erc20ScaledUiAmountStore extends Readable<Erc20ScaledUiAmountData> {
	// The order of a read, taken when it begins: higher than every order taken before.
	nextRead: () => number;
	// `readAt`: when the read began, in milliseconds since the epoch, now when not given. `read`: its
	// order from `nextRead`, a new one when not given.
	set: (params: {
		tokenId: TokenId;
		multiplier: bigint | null;
		readAt?: number;
		read?: number;
	}) => void;
	reset: () => void;
	// When the read of what the store holds for a token began, in milliseconds since the epoch.
	receivedAt: (tokenId: TokenId) => number | undefined;
}

/**
 * The scaled UI amount of the ERC-20 tokens read so far. The issuer can change a multiplier at any
 * time, so the store notes when the read of each one began: a reader asks again once it is older
 * than it accepts, and every balance load brings those of the loaded tokens again. Every read it takes
 * notifies its readers, also one that changes nothing: a reader waiting for a token to be read again
 * learns that it was.
 *
 * Reads of one token can be answered in another order than they were sent. So each read takes an
 * order when it begins, and the store keeps, per token, the read whose order is highest: a read that
 * began before the one it holds changes nothing, not even the time it notes. The order decides rather
 * than that time, which two reads begun within one millisecond share.
 */
const initErc20ScaledUiAmountStore = (): Erc20ScaledUiAmountStore => {
	let data: Erc20ScaledUiAmountData = {};

	const { subscribe, set } = writable<Erc20ScaledUiAmountData>(data);

	let reads = 0;

	const nextRead = (): number => {
		reads += 1;

		return reads;
	};

	const received = new Map<TokenId, { read: number; readAt: number }>();

	return {
		subscribe,
		nextRead,
		set: ({ tokenId, multiplier, readAt = Date.now(), read = nextRead() }) => {
			const held = received.get(tokenId);

			if (nonNullish(held) && held.read > read) {
				return;
			}

			received.set(tokenId, { read, readAt });

			data = { ...data, [tokenId]: multiplier };

			set(data);
		},
		reset: () => {
			received.clear();

			data = {};

			set(data);
		},
		receivedAt: (tokenId) => received.get(tokenId)?.readAt
	};
};

export const erc20ScaledUiAmountStore = initErc20ScaledUiAmountStore();
