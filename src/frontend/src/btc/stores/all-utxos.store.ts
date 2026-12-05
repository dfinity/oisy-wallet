import type { Nullish } from '@dfinity/zod-schemas';
import type { BitcoinDid } from '@icp-sdk/canisters/ckbtc';
import { writable, type Readable } from 'svelte/store';

export type AllUtxosStoreData = Nullish<{
	allUtxos?: BitcoinDid.utxo[];
	// The UTXOs pending sends reserved when `AllUtxosLoader` read `allUtxos`, which the list leaves
	// out, as a key. Kept with the list, so a loader mounted again over it knows what it was read
	// with. Unset when the list was filled another way.
	reservedOutpointsKey?: string;
	// The address `AllUtxosLoader` read `allUtxos` for, so a loader of another address reads its own.
	// Unset when the list was filled another way.
	address?: string;
}>;

export interface AllUtxosStore extends Readable<AllUtxosStoreData> {
	setAllUtxos: (data: AllUtxosStoreData) => void;
	reset: () => void;
}

export const initAllUtxosStore = (): AllUtxosStore => {
	const { subscribe, set } = writable<AllUtxosStoreData>();

	return {
		subscribe,

		reset: () => {
			set(null);
		},

		setAllUtxos: (data: AllUtxosStoreData) => {
			set(data);
		}
	};
};

export const allUtxosStore = initAllUtxosStore();
