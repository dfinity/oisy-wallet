import type { IndexCanisterIdText, LedgerCanisterIdText } from '$icp/types/canister';
import { writable, type Readable } from 'svelte/store';

/**
 * The Index canister each asked ICRC Ledger canister names through ICRC-106, by Ledger canister:
 * `null` while it is asked, or when the Ledger canister names none or cannot be asked.
 */
export type IcrcLedgerIndexStoreData = Record<LedgerCanisterIdText, IndexCanisterIdText | null>;

interface SetIcrcLedgerIndexParams {
	ledgerCanisterId: LedgerCanisterIdText;
	indexCanisterId: IndexCanisterIdText | null;
}

export interface IcrcLedgerIndexStore extends Readable<IcrcLedgerIndexStoreData> {
	set: (params: SetIcrcLedgerIndexParams) => void;
}

const initIcrcLedgerIndexStore = (): IcrcLedgerIndexStore => {
	const { subscribe, update } = writable<IcrcLedgerIndexStoreData>({});

	return {
		subscribe,
		set: ({ ledgerCanisterId, indexCanisterId }: SetIcrcLedgerIndexParams) =>
			update((state) => ({
				...state,
				[ledgerCanisterId]: indexCanisterId
			}))
	};
};

export const icrcLedgerIndexStore = initIcrcLedgerIndexStore();
