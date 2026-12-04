import type {
	CustomToken,
	// The backend declarations are not exporting Icrc7Token because it is structurally identical to ExtV2Token
	ExtV2Token as Icrc7Token
} from '$declarations/backend/backend.did';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import {
	ICRC7_BUILTIN_TOKENS,
	ICRC7_BUILTIN_TOKENS_INDEXED
} from '$env/tokens/tokens-icrc7/tokens.icrc7.env';
import { collectionMetadata as fetchCollectionMetadata } from '$icp/api/icrc7.api';
import { nextIcrcCustomTokensRound } from '$icp/services/icrc.services';
import { icrcUnavailableCustomTokensStore } from '$icp/stores/icrc-unavailable-custom-tokens.store';
import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
import { icrc7DefaultTokensStore } from '$icp/stores/icrc7-default-tokens.store';
import type { IcrcUnavailableCustomToken } from '$icp/types/icrc-custom-token';
import type { Icrc7CustomToken } from '$icp/types/icrc7-custom-token';
import { mapIcrc7CollectionMetadata } from '$icp/utils/icrc7.utils';
import { DEFAULT_TOKEN_TAGS } from '$lib/constants/token-tag.constants';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError, toastsShow } from '$lib/stores/toasts.store';
import type { LoadCustomTokenParams } from '$lib/types/custom-token';
import type { NullishIdentity } from '$lib/types/identity';
import type { ResultSuccess } from '$lib/types/utils';
import { mapTokenSection } from '$lib/utils/custom-token-section.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import {
	fromNullable,
	nonNullish,
	queryAndUpdate,
	type QueryAndUpdateRequestParams
} from '@dfinity/utils';
import { get } from 'svelte/store';

export const loadIcrc7Tokens = async ({
	identity
}: {
	identity: NullishIdentity;
}): Promise<void> => {
	await Promise.all([loadDefaultIcrc7Tokens(), loadCustomTokens({ identity, useCache: true })]);
};

export const loadDefaultIcrc7Tokens = (): ResultSuccess => {
	icrc7DefaultTokensStore.set(
		ICRC7_BUILTIN_TOKENS.map((token) => ({ ...token, id: parseTokenId(token.symbol) }))
	);

	return { success: true };
};

// The last certified loading round of the saved ICRC-7 collections that wrote the unavailable ones.
// The rounds take their numbers from `nextIcrcCustomTokensRound`, as the ICRC tokens' do: the load
// at sign-in fetches the saved tokens once for both.
let unavailableCollectionsCertifiedRound = 0;

export const loadCustomTokens = ({
	identity,
	useCache = false
}: Omit<LoadCustomTokenParams, 'certified'>): Promise<void> => {
	// The round of the certified request, for its error handler.
	let certifiedRound = 0;

	return queryAndUpdate<{ tokens: Icrc7CustomToken[]; round: number }>({
		request: async (params) => {
			const round = nextIcrcCustomTokensRound();

			if (params.certified) {
				certifiedRound = round;
			}

			const tokens = await loadCustomTokensWithMetadata({ ...params, useCache, round });

			return { tokens, round };
		},
		onLoad: ({ response: { tokens, round }, certified }) =>
			loadCustomTokenData({ response: tokens, certified, round }),
		onUpdateError: ({ error }) => onUpdateError({ error, round: certifiedRound }),
		identity
	});
};

type CustomTokenIcrc7Variant = Omit<CustomToken, 'token'> & { token: { Icrc7: Icrc7Token } };

const filterIcrc7CustomToken = (customToken: CustomToken): customToken is CustomTokenIcrc7Variant =>
	'Icrc7' in customToken.token;

const mapIcrc7CustomToken = async ({
	token: {
		token,
		enabled,
		version: versionNullable,
		section: sectionNullable,
		allow_external_content_source: allowExternalContentSourceNullable,
		allowed_external_content_source_urls: allowedExternalContentSourceUrlsNullable
	},
	identity,
	certified
}: { token: CustomTokenIcrc7Variant } & QueryAndUpdateRequestParams): Promise<
	Icrc7CustomToken | undefined
> => {
	const version = fromNullable(versionNullable);
	const section = fromNullable(sectionNullable);
	const mappedSection = nonNullish(section) ? mapTokenSection(section) : undefined;
	const allowExternalContentSource = fromNullable(allowExternalContentSourceNullable);
	const allowedExternalContentSourceUrls = fromNullable(allowedExternalContentSourceUrlsNullable);

	const {
		Icrc7: { canister_id: rawCanisterId }
	} = token;

	const canisterId = rawCanisterId.toString();

	const builtIn = ICRC7_BUILTIN_TOKENS_INDEXED.get(canisterId);

	if (nonNullish(builtIn)) {
		const { symbol, ...rest } = builtIn;

		return {
			...rest,
			id: parseTokenId(symbol),
			canisterId,
			symbol,
			standard: { code: 'icrc7' as const },
			category: 'custom' as const,
			tags: DEFAULT_TOKEN_TAGS,
			enabled,
			version,
			...(nonNullish(mappedSection) && {
				section: mappedSection
			}),
			allowExternalContentSource,
			allowedExternalContentSourceUrls
		};
	}

	const entries = await fetchCollectionMetadata({ canisterId, certified, identity });
	const metadata = mapIcrc7CollectionMetadata(entries);

	if (metadata === undefined) {
		return undefined;
	}

	const { symbol, ...rest } = metadata;

	return {
		decimals: 0,
		network: ICP_NETWORK,
		...rest,
		id: parseTokenId(symbol),
		canisterId,
		symbol,
		standard: { code: 'icrc7' as const },
		category: 'custom' as const,
		tags: DEFAULT_TOKEN_TAGS,
		enabled,
		version,
		...(nonNullish(mappedSection) && {
			section: mappedSection
		}),
		allowExternalContentSource,
		allowedExternalContentSourceUrls
	};
};

const loadCustomTokensWithMetadata = async ({
	tokens,
	round,
	...params
}: LoadCustomTokenParams & { round: number }): Promise<Icrc7CustomToken[]> => {
	const { identity, certified } = params;

	const customTokens = (tokens ?? (await loadNetworkCustomTokens(params))).filter(
		filterIcrc7CustomToken
	);

	const results = await Promise.allSettled(
		customTokens.map((token) => mapIcrc7CustomToken({ token, identity, certified }))
	);

	// A saved collection that fails to load, or whose metadata lacks a name or symbol, never reaches
	// the token list, so it is kept here for the user to delete. A built-in collection doesn't load
	// its metadata, so it is never one of them.
	const unavailableCollections = customTokens.reduce<IcrcUnavailableCustomToken[]>(
		(acc, customToken, index) => {
			const result = results[index];

			if (result.status === 'fulfilled' && nonNullish(result.value)) {
				return acc;
			}

			return [
				...acc,
				{ standard: 'icrc7', canisterId: customToken.token.Icrc7.canister_id.toText(), customToken }
			];
		},
		[]
	);

	// Only a certified answer may offer a collection for deletion: a query answer only shows the
	// collections sooner. A certified round of an older load can finish after a newer one and must
	// not replace it.
	if (certified && round > unavailableCollectionsCertifiedRound) {
		unavailableCollectionsCertifiedRound = round;

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc7', tokens: unavailableCollections });
	}

	// A certified round that started later already wrote what it found: an older round, query or
	// certified, must not undo it by dropping a collection. `loadCustomTokenData` checks the same
	// right before it writes the loaded collections.
	const outdated = round < unavailableCollectionsCertifiedRound;

	return results.reduce<Icrc7CustomToken[]>((acc, result, index) => {
		if (result.status === 'fulfilled') {
			return nonNullish(result.value) ? [...acc, result.value] : acc;
		}

		if (outdated) {
			return acc;
		}

		const { enabled, token } = customTokens[index];

		const canisterId = token.Icrc7.canister_id.toText();

		icrc7CustomTokensStore.resetByIdentifier(canisterId);

		// To avoid polluting the screen, the warning shows only after the update call, and not for a
		// collection the user turned off or deleted while this round was running.
		if (
			enabled &&
			certified &&
			!icrcUnavailableCustomTokensStore.isDeleted({ standard: 'icrc7', canisterId })
		) {
			toastsShow({
				text: replacePlaceholders(get(i18n).init.error.icrc7_collection_loading, {
					$canisterId: canisterId
				}),
				level: 'warn'
			});
		}

		return acc;
	}, []);
};

const loadCustomTokenData = ({
	response: tokens,
	certified,
	round
}: {
	certified: boolean;
	response: Icrc7CustomToken[];
	round: number;
}) => {
	// Checked here, right before the write: a certified round that started later can finish while
	// this round hands its collections over, and this round must not write its own data over it.
	if (round < unavailableCollectionsCertifiedRound) {
		return;
	}

	// A round that read the saved collections before a delete would otherwise put the deleted
	// collection back.
	icrc7CustomTokensStore.setAll(
		tokens
			.filter(
				({ canisterId }) =>
					!icrcUnavailableCustomTokensStore.isDeleted({ standard: 'icrc7', canisterId })
			)
			.map((token) => ({ data: token, certified }))
	);
};

const onUpdateError = ({ error: err, round }: { error: unknown; round: number }) => {
	// A certified round that started later already wrote what it found: an older round's failure must
	// not clear it.
	if (round < unavailableCollectionsCertifiedRound) {
		return;
	}

	icrc7CustomTokensStore.resetAll();

	toastsError({
		msg: { text: get(i18n).init.error.icrc7_custom_tokens },
		err
	});
};

/**
 * `icrcRound` is the number the caller took with `nextIcrcCustomTokensRound` before it fetched
 * `tokens`.
 */
export const processCustomTokens = async ({
	icrcRound,
	...params
}: LoadCustomTokenParams & { icrcRound: number }): Promise<void> => {
	try {
		const response = await loadCustomTokensWithMetadata({ ...params, round: icrcRound });

		loadCustomTokenData({ response, certified: params.certified, round: icrcRound });
	} catch (err) {
		if (params.certified) {
			onUpdateError({ error: err, round: icrcRound });
		}
	}
};
