import type { SolanaNetworkType } from '$sol/types/network';
import type { SplScaledUiAmountConfig, SplTokenAddress } from '$sol/types/spl';
import { nonNullish } from '@dfinity/utils';
import { writable, type Readable } from 'svelte/store';

// The longest delay a timer holds: a longer one fires at once.
const MAX_TIMER_DELAY_MILLIS = 2 ** 31 - 1;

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
 *
 * A new multiplier scheduled for later changes what the mint's amounts state at its effective time
 * while the configuration stays the same, and a reader derives an amount again only when the store
 * changes. So the store notifies its readers at that time, as a write would, and keeps the time it
 * received the configuration.
 */
const initSplScaledUiAmountStore = (): SplScaledUiAmountStore => {
	const { subscribe, update, set } = writable<SplScaledUiAmountData>({});

	// Beside the data rather than in it: every reader of the data wants the configurations alone.
	const received = new Map<string, number>();

	const switches = new Map<string, ReturnType<typeof setTimeout>>();

	const key = ({ network, address }: { network: SolanaNetworkType; address: string }): string =>
		`${network}:${address}`;

	const clearSwitch = (id: string) => {
		clearTimeout(switches.get(id));
		switches.delete(id);
	};

	const notifyAt = ({
		id,
		network,
		at
	}: {
		id: string;
		network: SolanaNetworkType;
		at: number;
	}) => {
		const delay = at - Date.now();

		if (delay <= 0) {
			return;
		}

		switches.set(
			id,
			setTimeout(
				() => {
					switches.delete(id);

					if (Date.now() < at) {
						notifyAt({ id, network, at });
						return;
					}

					update((state) => ({ ...state, [network]: { ...(state[network] ?? {}) } }));
				},
				Math.min(delay, MAX_TIMER_DELAY_MILLIS)
			)
		);
	};

	return {
		subscribe,
		set: ({ network, configs }) => {
			const now = Date.now();

			Object.entries(configs).forEach(([address, config]) => {
				const id = key({ network, address });

				received.set(id, now);

				clearSwitch(id);

				if (nonNullish(config) && config.newMultiplier !== config.multiplier) {
					notifyAt({ id, network, at: config.newMultiplierEffectiveTimestamp * 1000 });
				}
			});

			update((state) => ({ ...state, [network]: { ...(state[network] ?? {}), ...configs } }));
		},
		reset: () => {
			received.clear();

			switches.forEach((timer) => clearTimeout(timer));
			switches.clear();

			set({});
		},
		receivedAt: (params) => received.get(key(params))
	};
};

export const splScaledUiAmountStore = initSplScaledUiAmountStore();
