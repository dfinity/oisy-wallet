import { getIndexPrincipal } from '$icp/api/icrc-ledger.api';
import { icrcLedgerIndexStore } from '$icp/stores/icrc-ledger-index.store';
import type { IcToken } from '$icp/types/ic-token';
import { isTokenIcrc } from '$icp/utils/icrc.utils';
import type { NullishIdentity } from '$lib/types/identity';
import { hasNnsGovernedHistory } from '$lib/utils/transactions.utils';
import { isNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

// Not in `index-canister.services`, which the ICRC wallet worker imports: this runs on the main
// thread only, and its store and utils would otherwise be bundled into the worker as well.

/**
 * Asks each ICRC Ledger canister of the given tokens, once, which Index canister it names through
 * ICRC-106. A token's own history counts for its own sends only when it comes from that Index
 * canister, so nothing is asked for a token without one, or for a listed ck or SNS token read from
 * its listed Index canister, whose history counts anyway.
 */
export const loadLedgerNamedIndexes = ({
	tokens,
	identity
}: {
	tokens: IcToken[];
	identity: NullishIdentity;
}) => {
	if (isNullish(identity)) {
		return;
	}

	const asked = new Set(Object.keys(get(icrcLedgerIndexStore)));

	tokens.forEach((token) => {
		const { ledgerCanisterId, indexCanisterId } = token;

		if (
			!isTokenIcrc(token) ||
			isNullish(indexCanisterId) ||
			hasNnsGovernedHistory(token) ||
			asked.has(ledgerCanisterId)
		) {
			return;
		}

		asked.add(ledgerCanisterId);
		icrcLedgerIndexStore.set({ ledgerCanisterId, indexCanisterId: null });

		getIndexPrincipal({ identity, ledgerCanisterId, certified: true })
			.then((index) =>
				icrcLedgerIndexStore.set({ ledgerCanisterId, indexCanisterId: index.toText() })
			)
			.catch(() => {
				// A Ledger canister that names no Index canister, or does not answer, stays `null`: the
				// token's history then counts for no send.
			});
	});
};
