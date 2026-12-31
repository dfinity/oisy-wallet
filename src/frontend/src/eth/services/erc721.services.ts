import type { CustomToken, ErcToken } from '$declarations/backend/backend.did';
import { SUPPORTED_EVM_NETWORKS } from '$env/networks/networks-evm/networks.evm.env';
import { SUPPORTED_ETHEREUM_NETWORKS } from '$env/networks/networks.eth.env';
import { alchemyProviders } from '$eth/providers/alchemy.providers';
import { infuraErc721Providers } from '$eth/providers/infura-erc721.providers';
import { erc721CustomTokensStore } from '$eth/stores/erc721-custom-tokens.store';
import type { Erc721ContractAddress } from '$eth/types/erc721';
import type { Erc721CustomToken } from '$eth/types/erc721-custom-token';
import { DEFAULT_TOKEN_TAGS } from '$lib/constants/token-tag.constants';
import {
	PLAUSIBLE_EVENTS,
	PLAUSIBLE_EVENT_CONTEXTS,
	PLAUSIBLE_EVENT_SUBCONTEXT_NFT
} from '$lib/enums/plausible';
import { trackEvent } from '$lib/services/analytics.services';
import { isCustomTokensRefreshSuperseded } from '$lib/services/custom-tokens-refresh.services';
import { mapBackendTokens } from '$lib/services/load-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
import type { LoadCustomTokenParams, ProcessCustomTokenParams } from '$lib/types/custom-token';
import type { NetworkId } from '$lib/types/network';
import { mapTokenSection } from '$lib/utils/custom-token-section.utils';
import { isSameCustomTokenList, parseCustomTokenId } from '$lib/utils/custom-token.utils';
import { assertNonNullish, fromNullable, isNullish, nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

export const isInterfaceErc721 = async ({
	networkId,
	address
}: {
	networkId: NetworkId;
	address: Erc721ContractAddress['address'];
}): Promise<boolean> => {
	const { isInterfaceErc721 } = infuraErc721Providers(networkId);

	return await isInterfaceErc721({ address });
};

/**
 * Whether `approve(address,uint256)` on this contract approves one of its NFTs rather than an
 * allowance of a token. The call is the same in both standards, and a contract can be both, such as
 * an ERC-404 token or an NFT collection that also answers `decimals()`: the second argument is then a
 * token ID, and the approval hands over that NFT with whatever is tied to it.
 *
 * True when the contract names an owner for the second argument read as a token ID. The owner alone
 * decides: such contracts refuse to approve a token ID that has no owner, so an ERC-165 lookup would
 * add nothing but a second answer that can fail to arrive. Rejects when the contract's answer did
 * not arrive, so that a caller holds the approval rather than state it as an amount.
 */
export const isErc721Approval = async ({
	networkId,
	address,
	tokenId
}: {
	networkId: NetworkId;
	address: Erc721ContractAddress['address'];
	tokenId: bigint;
}): Promise<boolean> => {
	const { hasOwner } = infuraErc721Providers(networkId);

	return await hasOwner({ address, tokenId });
};

const safeLoadMetadata = async ({
	networkId,
	address
}: {
	networkId: NetworkId;
	address: Erc721ContractAddress['address'];
}) => {
	try {
		const { getContractMetadata } = alchemyProviders(networkId);

		return await getContractMetadata(address);
	} catch (err: unknown) {
		trackEvent({
			name: PLAUSIBLE_EVENTS.LOAD_CUSTOM_TOKENS,
			metadata: {
				event_context: PLAUSIBLE_EVENT_CONTEXTS.NFT,
				event_subcontext: PLAUSIBLE_EVENT_SUBCONTEXT_NFT.ERC721,
				token_address: address,
				token_network: `${networkId.description}`
			},
			warning: `Error loading metadata for custom ERC721 token ${address} on network ${networkId.description}. ${err}`
		});
	}
};

type CustomTokenErc721Variant = Omit<CustomToken, 'token'> & { token: { Erc721: ErcToken } };

const filterErc721CustomToken = (
	customToken: CustomToken
): customToken is CustomTokenErc721Variant => 'Erc721' in customToken.token;

const mapErc721CustomToken = async ({
	token: {
		token,
		enabled,
		version: versionNullable,
		section: sectionNullable,
		allow_external_content_source: allowExternalContentSourceNullable,
		allowed_external_content_source_urls: allowedExternalContentSourceUrlsNullable
	}
}: {
	token: CustomTokenErc721Variant;
}): Promise<Erc721CustomToken | undefined> => {
	const version = fromNullable(versionNullable);
	const section = fromNullable(sectionNullable);
	const mappedSection = nonNullish(section) ? mapTokenSection(section) : undefined;
	const allowExternalContentSource = fromNullable(allowExternalContentSourceNullable);
	const allowedExternalContentSourceUrls = fromNullable(allowedExternalContentSourceUrlsNullable);

	const {
		Erc721: { token_address: tokenAddress, chain_id: tokenChainId }
	} = token;

	const network = [...SUPPORTED_ETHEREUM_NETWORKS, ...SUPPORTED_EVM_NETWORKS].find(
		({ chainId }) => tokenChainId === chainId
	);

	// This should not happen because we filter the chain_id in the previous filter, but we need it to be type safe
	assertNonNullish(
		network,
		`Inconsistency in network data: no network found for chainId ${tokenChainId} in custom token, even though it is in the environment`
	);

	const metadata = await safeLoadMetadata({ networkId: network.id, address: tokenAddress });

	if (isNullish(metadata)) {
		return;
	}

	return {
		...{
			id: parseCustomTokenId({
				identifier: tokenAddress,
				chainId: network.chainId,
				standard: 'erc721'
			}),
			name: tokenAddress,
			address: tokenAddress,
			network,
			symbol: metadata.symbol ?? '', // The symbol is used with the amount, no issue with having it empty for NFTs
			decimals: 0, // Erc721 contracts don't have decimals, but to avoid unexpected behavior, we set it to 0
			standard: { code: 'erc721' as const },
			category: 'custom' as const,
			tags: DEFAULT_TOKEN_TAGS,
			enabled,
			version,
			...(nonNullish(mappedSection) && {
				section: mappedSection
			}),
			allowExternalContentSource,
			allowedExternalContentSourceUrls
		},
		...metadata
	};
};

const loadCustomTokensWithMetadata = async (
	params: LoadCustomTokenParams
): Promise<Erc721CustomToken[]> =>
	await mapBackendTokens<CustomTokenErc721Variant, Erc721CustomToken>({
		...params,
		filterCustomToken: filterErc721CustomToken,
		mapCustomToken: mapErc721CustomToken,
		errorMsg: get(i18n).init.error.erc721_custom_tokens
	});

const loadCustomTokenData = ({
	response: tokens,
	certified
}: {
	certified: boolean;
	response: Erc721CustomToken[];
}) => {
	erc721CustomTokensStore.setAll(tokens.map((token) => ({ data: token, certified })));
};

const onUpdateError = ({ error: err }: { error: unknown }) => {
	erc721CustomTokensStore.resetAll();

	toastsError({
		msg: { text: get(i18n).init.error.erc721_custom_tokens },
		err
	});
};

// ERC721 metadata is fetched from Alchemy and doesn't depend on the IC certified flag.
// On the certified round we reuse the query round's response to skip redundant HTTP calls.
// Only for the list it was built from: the query round's list can be the cached one.
let lastCustomTokensResponse:
	{ tokens: ProcessCustomTokenParams['tokens']; response: Erc721CustomToken[] } | undefined;

export const processCustomTokens = async ({
	certified,
	reuseQueryResponse = true,
	...rest
}: ProcessCustomTokenParams): Promise<void> => {
	try {
		if (
			reuseQueryResponse &&
			certified &&
			nonNullish(lastCustomTokensResponse) &&
			isSameCustomTokenList({ a: lastCustomTokensResponse.tokens, b: rest.tokens })
		) {
			if (!isCustomTokensRefreshSuperseded(rest.refresh)) {
				loadCustomTokenData({ response: lastCustomTokensResponse.response, certified });
			}

			return;
		}

		const response = await loadCustomTokensWithMetadata({ ...rest, certified });

		// A superseded run leaves the kept response, like the store, to the newest refresh.
		if (isCustomTokensRefreshSuperseded(rest.refresh)) {
			return;
		}

		if (reuseQueryResponse) {
			lastCustomTokensResponse = { tokens: rest.tokens, response };
		}

		loadCustomTokenData({ response, certified });
	} catch (err: unknown) {
		if (isCustomTokensRefreshSuperseded(rest.refresh)) {
			return;
		}

		if (reuseQueryResponse) {
			lastCustomTokensResponse = undefined;
		}

		if (certified) {
			onUpdateError({ error: err });
		}
	}
};
