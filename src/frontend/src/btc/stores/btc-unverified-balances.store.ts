import type { TokenId } from '$lib/types/token';
import { writable, type Readable } from 'svelte/store';

// The BTC tokens whose balance comes from a query, because the OISY allowance can't cover the
// certified read. In memory, like the balances: a token leaves it once a certified read succeeds.
export type BtcUnverifiedBalancesData = Partial<Record<TokenId, true>>;

export interface BtcUnverifiedBalancesStore extends Readable<BtcUnverifiedBalancesData> {
	set: (params: { tokenId: TokenId; unverified: boolean }) => void;
	reset: (tokenId: TokenId) => void;
}

const initBtcUnverifiedBalancesStore = (): BtcUnverifiedBalancesStore => {
	const { subscribe, update } = writable<BtcUnverifiedBalancesData>({});

	const reset = (tokenId: TokenId) =>
		update((state) => {
			const { [tokenId]: _removed, ...rest } = state;

			return rest;
		});

	return {
		subscribe,
		set: ({ tokenId, unverified }) =>
			unverified ? update((state) => ({ ...state, [tokenId]: true })) : reset(tokenId),
		reset
	};
};

export const btcUnverifiedBalancesStore = initBtcUnverifiedBalancesStore();
