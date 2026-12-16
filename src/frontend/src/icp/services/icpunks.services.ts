import type {
	CustomToken,
	// The backend declarations are not exporting IcPunksToken because it is structurally identical to ExtV2Token
	ExtV2Token as IcPunksToken
} from '$declarations/backend/backend.did';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import {
	IC_PUNKS_BUILTIN_TOKENS,
	IC_PUNKS_BUILTIN_TOKENS_INDEXED
} from '$env/tokens/tokens-icpunks/tokens.icpunks.env';
import { collectionMetadata } from '$icp/api/icpunks.api';
import { icPunksCustomTokensStore } from '$icp/stores/icpunks-custom-tokens.store';
import { icPunksDefaultTokensStore } from '$icp/stores/icpunks-default-tokens.store';
import type { IcPunksCustomToken } from '$icp/types/icpunks-custom-token';
import { DEFAULT_TOKEN_TAGS } from '$lib/constants/token-tag.constants';
import { isCustomTokensRefreshSuperseded } from '$lib/services/custom-tokens-refresh.services';
import { mapBackendTokens } from '$lib/services/load-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
import type { LoadCustomTokenParams } from '$lib/types/custom-token';
import type { NullishIdentity } from '$lib/types/identity';
import type { ResultSuccess } from '$lib/types/utils';
import { mapTokenSection } from '$lib/utils/custom-token-section.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import {
	fromNullable,
	nonNullish,
	queryAndUpdate,
	type QueryAndUpdateRequestParams
} from '@dfinity/utils';
import { get } from 'svelte/store';

export const loadIcPunksTokens = async ({
	identity
}: {
	identity: NullishIdentity;
}): Promise<void> => {
	await Promise.all([loadDefaultIcPunksTokens(), loadCustomTokens({ identity, useCache: true })]);
};

export const loadDefaultIcPunksTokens = (): ResultSuccess => {
	icPunksDefaultTokensStore.set(
		IC_PUNKS_BUILTIN_TOKENS.map((token) => ({ ...token, id: parseTokenId(token.symbol) }))
	);

	return { success: true };
};

export const loadCustomTokens = ({
	identity,
	useCache = false,
	tokens,
	refresh
}: Omit<LoadCustomTokenParams, 'certified'>): Promise<void> =>
	queryAndUpdate<IcPunksCustomToken[]>({
		request: (params) => loadCustomTokensWithMetadata({ ...params, useCache, tokens, refresh }),
		onLoad: (params) => {
			if (isCustomTokensRefreshSuperseded(refresh)) {
				return;
			}

			loadCustomTokenData(params);
		},
		onUpdateError: (params) => {
			if (isCustomTokensRefreshSuperseded(refresh)) {
				return;
			}

			onUpdateError(params);
		},
		identity
	});

type CustomTokenIcPunksVariant = Omit<CustomToken, 'token'> & { token: { IcPunks: IcPunksToken } };

const filterIcPunksCustomToken = (
	customToken: CustomToken
): customToken is CustomTokenIcPunksVariant => 'IcPunks' in customToken.token;

const mapIcPunksCustomToken = async ({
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
}: { token: CustomTokenIcPunksVariant } & QueryAndUpdateRequestParams): Promise<
	IcPunksCustomToken | undefined
> => {
	const version = fromNullable(versionNullable);
	const section = fromNullable(sectionNullable);
	const mappedSection = nonNullish(section) ? mapTokenSection(section) : undefined;
	const allowExternalContentSource = fromNullable(allowExternalContentSourceNullable);
	const allowedExternalContentSourceUrls = fromNullable(allowedExternalContentSourceUrlsNullable);

	const {
		IcPunks: { canister_id: rawCanisterId }
	} = token;

	const canisterId = rawCanisterId.toString();

	const { symbol, ...rest } =
		IC_PUNKS_BUILTIN_TOKENS_INDEXED.get(canisterId) ??
		(await collectionMetadata({
			canisterId,
			certified,
			identity
		}));

	return {
		decimals: 0,
		network: ICP_NETWORK,
		...rest,
		id: parseTokenId(symbol),
		canisterId,
		symbol,
		standard: { code: 'icpunks' as const },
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

const loadCustomTokensWithMetadata = async (
	params: LoadCustomTokenParams
): Promise<IcPunksCustomToken[]> =>
	await mapBackendTokens<CustomTokenIcPunksVariant, IcPunksCustomToken>({
		...params,
		filterCustomToken: filterIcPunksCustomToken,
		mapCustomToken: mapIcPunksCustomToken,
		errorMsg: get(i18n).init.error.icpunks_custom_tokens
	});

const loadCustomTokenData = ({
	response: tokens,
	certified
}: {
	certified: boolean;
	response: IcPunksCustomToken[];
}) => {
	icPunksCustomTokensStore.setAll(tokens.map((token) => ({ data: token, certified })));
};

const onUpdateError = ({ error: err }: { error: unknown }) => {
	icPunksCustomTokensStore.resetAll();

	toastsError({
		msg: { text: get(i18n).init.error.icpunks_custom_tokens },
		err
	});
};

export const processCustomTokens = async (params: LoadCustomTokenParams): Promise<void> => {
	try {
		const response = await loadCustomTokensWithMetadata(params);

		if (isCustomTokensRefreshSuperseded(params.refresh)) {
			return;
		}

		loadCustomTokenData({ response, certified: params.certified });
	} catch (err) {
		if (params.certified && !isCustomTokensRefreshSuperseded(params.refresh)) {
			onUpdateError({ error: err });
		}
	}
};
