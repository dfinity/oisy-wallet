import type { CustomToken as BackendCustomToken } from '$declarations/backend/backend.did';
import type { IcToken } from '$icp/types/ic-token';
import type { CanisterIdText } from '$lib/types/canister';
import type { CustomToken } from '$lib/types/custom-token';
import type { TokenStandardCode } from '$lib/types/token';
import type { Nullish } from '@dfinity/zod-schemas';

export type IcrcCustomToken = CustomToken<IcToken>;

export type OptionIcrcCustomToken = Nullish<IcrcCustomToken>;

// ICRC-1/ICRC-2 ledgers ('icrc') and ICRC-7 collections ('icrc7').
export type IcrcUnavailableTokenStandard = Extract<TokenStandardCode, 'icrc' | 'icrc7'>;

// A saved token of an ICRC standard that OISY skips or cannot load, kept with its saved entry so the
// user can delete it.
export interface IcrcUnavailableCustomToken {
	standard: IcrcUnavailableTokenStandard;
	// The ledger canister of an ICRC-1/ICRC-2 token, the collection canister of an ICRC-7 one.
	canisterId: CanisterIdText;
	// The symbol and name of a token OISY lists or once listed. An imported token has neither.
	symbol?: string;
	name?: string;
	customToken: BackendCustomToken;
}

// What identifies a saved token: a canister could hold a ledger and a collection.
export type IcrcUnavailableTokenKey = Pick<IcrcUnavailableCustomToken, 'standard' | 'canisterId'>;

// What the canister of an unavailable token answers when the Help page checks it.
export type IcrcCanisterStatus =
	// `missing`: no canister at this ID, or one without code.
	| { status: 'responding' | 'missing' | 'not_responding' }
	// The IC error code (e.g. IC0536), when the replica names one.
	| { status: 'error'; errorCode?: string };
