import { getCanisterExistence } from '$icp/api/canister-state.api';
import { metadata } from '$icp/api/icrc-ledger.api';
import { collectionMetadata } from '$icp/api/icrc7.api';
import type { LedgerCanisterIdText } from '$icp/types/canister';
import type { IcrcCanisterStatus } from '$icp/types/icrc-custom-token';
import { mapIcrc7CollectionMetadata } from '$icp/utils/icrc7.utils';
import type { CanisterIdText } from '$lib/types/canister';
import { nonNullish } from '@dfinity/utils';
import { mapTokenMetadata } from '@icp-sdk/canisters/ledger/icrc';
import {
	CertifiedRejectErrorCode,
	RejectError,
	ReplicaRejectCode,
	UncertifiedRejectUpdateErrorCode,
	type Identity
} from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';

// IC error codes of a rejected call, as numbered in the `ErrorCode` enum of the IC (`ic-error-types`).
// Nothing runs there: the canister does not exist (IC0301), or it has no code installed (IC0537).
const MISSING_ERROR_CODES = ['IC0301', 'IC0537'];
// The canister cannot answer for now: it is out of cycles (IC0207), or stopped (IC0508) or stopping (IC0509).
const NOT_RESPONDING_ERROR_CODES = ['IC0207', 'IC0508', 'IC0509'];

const toRejectStatus = ({
	rejectCode,
	rejectErrorCode
}: {
	rejectCode: ReplicaRejectCode;
	rejectErrorCode: string | undefined;
}): IcrcCanisterStatus => {
	if (nonNullish(rejectErrorCode) && MISSING_ERROR_CODES.includes(rejectErrorCode)) {
		return { status: 'missing' };
	}

	if (
		rejectCode === ReplicaRejectCode.SysTransient ||
		(nonNullish(rejectErrorCode) && NOT_RESPONDING_ERROR_CODES.includes(rejectErrorCode))
	) {
		return { status: 'not_responding' };
	}

	return { status: 'error', ...(nonNullish(rejectErrorCode) && { errorCode: rejectErrorCode }) };
};

/**
 * Asks the canister of a token OISY could not load for what loading the token needs, and tells from
 * the outcome whether something runs there and whether it answers. `hasMetadata` makes the call,
 * certified: the answer stands next to the option to delete the token, and a query answer comes from
 * one replica.
 */
const checkCanisterStatus = async ({
	identity,
	canisterId,
	hasMetadata
}: {
	identity: Identity;
	canisterId: CanisterIdText;
	hasMetadata: () => Promise<boolean>;
}): Promise<IcrcCanisterStatus> => {
	try {
		// An answer without what a token needs still leaves the token unavailable, so "responds now"
		// would be wrong for it.
		return (await hasMetadata()) ? { status: 'responding' } : { status: 'error' };
	} catch (err: unknown) {
		if (err instanceof RejectError) {
			const { code } = err;

			if (
				code instanceof CertifiedRejectErrorCode ||
				code instanceof UncertifiedRejectUpdateErrorCode
			) {
				return toRejectStatus(code);
			}
		}

		// No replica answered, or no subnet hosts the canister: its existence tells the two apart.
		const existence = await getCanisterExistence({
			identity,
			canisterId: Principal.fromText(canisterId)
		});

		return { status: existence === 'not_found' ? 'missing' : 'not_responding' };
	}
};

// The collection metadata call that loading an ICRC-7 collection makes, with its name and symbol.
export const checkIcrc7CollectionStatus = ({
	identity,
	canisterId
}: {
	identity: Identity;
	canisterId: CanisterIdText;
}): Promise<IcrcCanisterStatus> =>
	checkCanisterStatus({
		identity,
		canisterId,
		hasMetadata: async () =>
			nonNullish(
				mapIcrc7CollectionMetadata(
					await collectionMetadata({ identity, canisterId, certified: true })
				)
			)
	});

// The metadata call that loading an ICRC-1/ICRC-2 token makes, with the name, symbol, decimals and fee.
export const checkIcrcLedgerStatus = ({
	identity,
	ledgerCanisterId
}: {
	identity: Identity;
	ledgerCanisterId: LedgerCanisterIdText;
}): Promise<IcrcCanisterStatus> =>
	checkCanisterStatus({
		identity,
		canisterId: ledgerCanisterId,
		hasMetadata: async () =>
			nonNullish(mapTokenMetadata(await metadata({ identity, ledgerCanisterId, certified: true })))
	});
