import type { CustomToken } from '$declarations/backend/backend.did';
import { listCustomTokens } from '$lib/api/backend.api';
import { getIdbAllCustomTokens, setIdbAllCustomTokens } from '$lib/api/idb-tokens.api';
import { isCustomTokensRefreshSuperseded } from '$lib/services/custom-tokens-refresh.services';
import { backendCustomTokens } from '$lib/stores/backend-custom-tokens.store';
import { i18n } from '$lib/stores/i18n.store';
import type { NullishIdentity } from '$lib/types/identity';
import { consoleError } from '$lib/utils/console.utils';
import { assertNever, fromNullable, isNullish, nonNullish, toNullable } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import { get } from 'svelte/store';

interface LoadCustomTokensFromBackendParams {
	identity: NullishIdentity;
	certified: boolean;
	// A failed IDB write rejects the load unless this is set: then the write runs in the background, a
	// failure is only logged, and the list the backend returned is used anyway.
	ignoreCacheWriteError?: boolean;
	// The refresh the load belongs to: its rows are not published, nor its list cached, once a later
	// refresh is accepted.
	refresh?: number;
}

type LoadCustomTokensParams = LoadCustomTokensFromBackendParams & {
	useCache?: boolean;
};

// The highest refresh that started a cache write. IndexedDB runs the writes in the order they are
// created, and a write starts before its list is accepted, so a refresh writes only while it is not
// superseded and no later refresh has started a write: the cache keeps the newest list.
let lastCacheWriteRefresh = 0;

const claimCacheWrite = (refresh: number | undefined): boolean => {
	if (isNullish(refresh)) {
		return true;
	}

	if (refresh < lastCacheWriteRefresh || isCustomTokensRefreshSuperseded(refresh)) {
		return false;
	}

	lastCacheWriteRefresh = refresh;

	return true;
};

const loadCustomTokensFromBackend = async ({
	identity,
	certified,
	ignoreCacheWriteError = false,
	refresh
}: LoadCustomTokensFromBackendParams): Promise<CustomToken[]> => {
	const tokens = await listCustomTokens({
		identity,
		nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity
	});

	try {
		// Caching the custom tokens in the IDB if update call
		if (certified && tokens.length > 0 && claimCacheWrite(refresh)) {
			const cacheWrite = setIdbAllCustomTokens({ identity, tokens });

			if (ignoreCacheWriteError) {
				cacheWrite.catch((err: unknown) => consoleError('Caching the custom tokens failed:', err));
			} else {
				await cacheWrite;
			}
		}
	} finally {
		// Published as the request settles, also when the write fails: until then `queryAndUpdate`
		// still accepts a cached answer, which would replace rows published before that point.
		if (!isCustomTokensRefreshSuperseded(refresh)) {
			backendCustomTokens.set(tokens);
		}
	}

	return tokens;
};

export const loadNetworkCustomTokens = async ({
	identity,
	certified,
	useCache = false,
	ignoreCacheWriteError,
	refresh
}: LoadCustomTokensParams): Promise<CustomToken[]> => {
	if (isNullish(identity)) {
		return [];
	}

	if (useCache && !certified) {
		const cachedTokens = await getIdbAllCustomTokens(identity.getPrincipal());

		if (nonNullish(cachedTokens)) {
			// Principals are saved as Uint8Array in the IDB, so we need to parse them back to Principal
			const parsePrincipal = (token: CustomToken): CustomToken => {
				if ('Icrc' in token.token) {
					const { ledger_id: rawLedgerId, index_id: rawIndexId } = token.token.Icrc;

					const ledgerId = Principal.from(rawLedgerId);
					const indexId = nonNullish(fromNullable(rawIndexId))
						? Principal.from(fromNullable(rawIndexId))
						: undefined;

					return {
						...token,
						token: {
							Icrc: {
								ledger_id: ledgerId,
								index_id: toNullable(indexId)
							}
						}
					};
				}

				if ('ExtV2' in token.token) {
					const { canister_id: rawCanisterId } = token.token.ExtV2;

					const canisterId = Principal.from(rawCanisterId);

					return {
						...token,
						token: {
							ExtV2: {
								canister_id: canisterId
							}
						}
					};
				}

				if ('Dip721' in token.token) {
					const { canister_id: rawCanisterId } = token.token.Dip721;

					const canisterId = Principal.from(rawCanisterId);

					return {
						...token,
						token: {
							Dip721: {
								canister_id: canisterId
							}
						}
					};
				}

				if ('IcPunks' in token.token) {
					const { canister_id: rawCanisterId } = token.token.IcPunks;

					const canisterId = Principal.from(rawCanisterId);

					return {
						...token,
						token: {
							IcPunks: {
								canister_id: canisterId
							}
						}
					};
				}

				if ('Icrc7' in token.token) {
					const { canister_id: rawCanisterId } = token.token.Icrc7;

					const canisterId = Principal.from(rawCanisterId);

					return {
						...token,
						token: {
							Icrc7: {
								canister_id: canisterId
							}
						}
					};
				}

				if (
					'Erc20' in token.token ||
					'Erc721' in token.token ||
					'Erc1155' in token.token ||
					'Erc4626' in token.token ||
					'SplMainnet' in token.token ||
					'SplDevnet' in token.token
				) {
					return token;
				}

				assertNever(token.token, `Unexpected token type: ${token.token}`);
			};

			return cachedTokens.map(parsePrincipal);
		}
	}

	return await loadCustomTokensFromBackend({
		identity,
		certified,
		ignoreCacheWriteError,
		refresh
	});
};
