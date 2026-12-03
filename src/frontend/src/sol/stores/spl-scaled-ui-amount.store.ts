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
	// When the store received the configuration of a mint, in milliseconds since the epoch.
	receivedAt: (params: {
		network: SolanaNetworkType;
		address: SplTokenAddress;
	}) => number | undefined;
}

/**
 * The scaled UI amount of the Token-2022 mints read so far. A mint has the extension from its
 * creation on or never, so `null` holds for the session. A multiplier changes whenever the mint's
 * authority sets a new one, so the store notes when it received each configuration: the loader
 * reads one again once it is older than `SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS`, and each balance
 * sync brings those of the enabled tokens again.
 */
const initSplScaledUiAmountStore = (): SplScaledUiAmountStore => {
	const { subscribe, update, set } = writable<SplScaledUiAmountData>({});

	// Beside the data rather than in it: every reader of the data wants the configurations alone.
	const received = new Map<string, number>();

	const key = ({ network, address }: { network: SolanaNetworkType; address: string }): string =>
		`${network}:${address}`;

	return {
		subscribe,
		set: ({ network, configs }) => {
			const now = Date.now();

			Object.keys(configs).forEach((address) => received.set(key({ network, address }), now));

			update((state) => ({ ...state, [network]: { ...(state[network] ?? {}), ...configs } }));
		},
		reset: () => {
			received.clear();

			set({});
		},
		receivedAt: (params) => received.get(key(params))
	};
};

export const splScaledUiAmountStore = initSplScaledUiAmountStore();
