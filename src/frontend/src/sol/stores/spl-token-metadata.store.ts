import type { SolanaNetworkType } from '$sol/types/network';
import type { SplTokenAddress } from '$sol/types/spl';
import { isNullish, nonNullish } from '@dfinity/utils';
import { writable, type Readable } from 'svelte/store';

export interface SplTokenMetadata {
	name: string;
	symbol: string;
}

/**
 * Keyed by network and then by mint: the same address exists on several clusters and carries
 * different data on each, so a devnet mint must not inherit a mainnet name.
 */
export type SplTokenMetadataData = Partial<
	Record<SolanaNetworkType, Partial<Record<SplTokenAddress, SplTokenMetadata>>>
>;

interface SplTokenMetadataStore extends Readable<SplTokenMetadataData> {
	set: (params: {
		network: SolanaNetworkType;
		metadata: Partial<Record<SplTokenAddress, SplTokenMetadata>>;
	}) => void;
	reset: () => void;
}

// What the loader records for a mint that answered with nothing.
const isUnnamed = ({ name, symbol }: SplTokenMetadata): boolean => name === '' && symbol === '';

/**
 * Names a Token-2022 mint carries in its own account, for mints the wallet does not list.
 *
 * Never evicted within a session: a mint's name does not change under us, and the same unlisted
 * token turns up across many transactions. So a name, once held, stays: a read that comes back
 * without the mint's account, in the worker or in a read started before the name came in, records
 * the mint as unnamed, and must not replace the name another read found.
 */
const initSplTokenMetadataStore = (): SplTokenMetadataStore => {
	const { subscribe, update, set } = writable<SplTokenMetadataData>({});

	return {
		subscribe,
		set: ({ network, metadata }) =>
			update((state) => {
				const held = state[network] ?? {};

				const kept = Object.entries(metadata).reduce<
					Partial<Record<SplTokenAddress, SplTokenMetadata>>
				>((acc, [address, entry]) => {
					const name = held[address];

					if (isNullish(entry) || (isUnnamed(entry) && nonNullish(name) && !isUnnamed(name))) {
						return acc;
					}

					acc[address] = entry;

					return acc;
				}, {});

				return { ...state, [network]: { ...held, ...kept } };
			}),
		reset: () => set({})
	};
};

export const splTokenMetadataStore = initSplTokenMetadataStore();
