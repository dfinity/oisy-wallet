import type { SolanaNetworkType } from '$sol/types/network';
import type { SplScaledUiAmountConfig, SplTokenAddress } from '$sol/types/spl';
import { writable, type Readable } from 'svelte/store';

/**
 * Per network and then per mint: the scaled UI amount of the mint, or `null` when it has none. A
 * mint without an entry has not been read yet.
 */
export type SplScaledUiAmountData = Partial<
	Record<SolanaNetworkType, Partial<Record<SplTokenAddress, SplScaledUiAmountConfig | null>>>
>;

interface SplScaledUiAmountStore extends Readable<SplScaledUiAmountData> {
	set: (params: {
		network: SolanaNetworkType;
		configs: Partial<Record<SplTokenAddress, SplScaledUiAmountConfig | null>>;
	}) => void;
	reset: () => void;
}

/**
 * The scaled UI amount of the Token-2022 mints read so far, kept for the session: a mint has the
 * extension from its creation on or never, and each balance sync brings the multipliers of the
 * enabled tokens again.
 */
const initSplScaledUiAmountStore = (): SplScaledUiAmountStore => {
	const { subscribe, update, set } = writable<SplScaledUiAmountData>({});

	return {
		subscribe,
		set: ({ network, configs }) =>
			update((state) => ({ ...state, [network]: { ...(state[network] ?? {}), ...configs } })),
		reset: () => set({})
	};
};

export const splScaledUiAmountStore = initSplScaledUiAmountStore();
