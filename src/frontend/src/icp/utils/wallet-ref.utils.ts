import type {
	PostMessageCommon,
	PostMessageDataRequestDip20,
	PostMessageDataRequestIcp,
	PostMessageDataRequestIcrc
} from '$lib/types/post-message';
import { isNullish } from '@dfinity/utils';

/**
 * Resolves the message `ref` used to disambiguate wallet workers running as a singleton.
 *
 * ICRC and ICP tokens are keyed on their Ledger canister ID and, if they have one, their Index
 * canister ID: a token whose Index canister changed keeps its Ledger canister, and its wallet must
 * not accept a reply loaded from the previous Index canister. DIP-20 tokens fall back to their
 * single canister ID. Extracted as a concrete-union helper because `in`-narrowing does not resolve
 * cleanly on the generic `PostMessageDataRequest` type parameter.
 */
export const walletDataRef = (
	data: PostMessageDataRequestIcrc | PostMessageDataRequestIcp | PostMessageDataRequestDip20
): PostMessageCommon['ref'] => {
	if ('ledgerCanisterId' in data) {
		const { ledgerCanisterId, indexCanisterId } = data;

		return isNullish(indexCanisterId) ? ledgerCanisterId : `${ledgerCanisterId}:${indexCanisterId}`;
	}

	return data.canisterId;
};
