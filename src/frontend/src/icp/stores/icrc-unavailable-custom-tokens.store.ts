import type {
	IcrcUnavailableCustomToken,
	IcrcUnavailableTokenKey,
	IcrcUnavailableTokenStandard
} from '$icp/types/icrc-custom-token';
import { toIcrcUnavailableTokenKey as toKey } from '$icp/utils/icrc-unavailable-tokens.utils';
import { writable, type Readable } from 'svelte/store';

export interface IcrcUnavailableCustomTokensStore extends Readable<IcrcUnavailableCustomToken[]> {
	// Replaces the tokens of one standard: each standard's loader writes only what it loaded.
	set: (params: {
		standard: IcrcUnavailableTokenStandard;
		tokens: IcrcUnavailableCustomToken[];
	}) => void;
	remove: (token: IcrcUnavailableTokenKey) => void;
	isDeleted: (token: IcrcUnavailableTokenKey) => boolean;
	forgetDeleted: (token: IcrcUnavailableTokenKey) => void;
	reset: () => void;
}

// The card lists the tokens in this order, whichever loader writes last.
const STANDARDS: IcrcUnavailableTokenStandard[] = ['icrc', 'icrc7'];

const initIcrcUnavailableCustomTokensStore = (): IcrcUnavailableCustomTokensStore => {
	const { subscribe, set, update } = writable<IcrcUnavailableCustomToken[]>([]);

	// The tokens the user deleted since the page loaded (signing out reloads it). A loading round
	// writes what it computed from the saved tokens it read at its start, so a round that read them
	// before a delete would otherwise put the deleted token back, here or in the main token list.
	// Saving the token again clears its mark.
	const deletedKeys = new Set<string>();

	return {
		subscribe,

		set: ({ standard, tokens }) =>
			update((state) =>
				STANDARDS.flatMap((listedStandard) =>
					listedStandard === standard
						? tokens.filter((token) => !deletedKeys.has(toKey(token)))
						: state.filter(({ standard: tokenStandard }) => tokenStandard === listedStandard)
				)
			),

		remove: (token) => {
			deletedKeys.add(toKey(token));

			update((state) => state.filter((listedToken) => toKey(listedToken) !== toKey(token)));
		},

		isDeleted: (token) => deletedKeys.has(toKey(token)),

		forgetDeleted: (token) => {
			deletedKeys.delete(toKey(token));
		},

		reset: () => {
			deletedKeys.clear();

			set([]);
		}
	};
};

export const icrcUnavailableCustomTokensStore = initIcrcUnavailableCustomTokensStore();
