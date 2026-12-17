import {
	SUPPORTED_EVM_NETWORKS,
	SUPPORTED_EVM_NETWORKS_CHAIN_IDS
} from '$env/networks/networks-evm/networks.evm.env';
import {
	SUPPORTED_ETHEREUM_NETWORKS,
	SUPPORTED_ETHEREUM_NETWORKS_CHAIN_IDS
} from '$env/networks/networks.eth.env';
import { EVM_ERC20_TOKENS } from '$env/tokens/tokens-evm/tokens.erc20.env';
import {
	ADDITIONAL_ERC20_TOKENS,
	ERC20_CONTRACTS,
	ERC20_TWIN_TOKENS
} from '$env/tokens/tokens.erc20.env';
import { ETHEREUM_DEFAULT_DECIMALS } from '$env/tokens/tokens.eth.env';
import { infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc20DefaultTokensStore } from '$eth/stores/erc20-default-tokens.store';
import type { Erc20ContractAddress } from '$eth/types/address';
import type { Erc20Contract, Erc20Metadata, Erc20Token } from '$eth/types/erc20';
import type { Erc20CustomToken } from '$eth/types/erc20-custom-token';
import type { EthereumNetwork } from '$eth/types/network';
import { mapErc20Token } from '$eth/utils/erc20.utils';
import { DEFAULT_TOKEN_TAGS } from '$lib/constants/token-tag.constants';
import { isCustomTokensRefreshSuperseded } from '$lib/services/custom-tokens-refresh.services';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError, toastsErrorNoTrace } from '$lib/stores/toasts.store';
import type { LoadCustomTokenParams, ProcessCustomTokenParams } from '$lib/types/custom-token';
import type { NullishIdentity } from '$lib/types/identity';
import type { NetworkId } from '$lib/types/network';
import type { ResultSuccess } from '$lib/types/utils';
import { consoleError } from '$lib/utils/console.utils';
import { isSameCustomTokenList, parseCustomTokenId } from '$lib/utils/custom-token.utils';
import { getCodebaseTokenIconPath } from '$lib/utils/tokens.utils';
import { assertNonNullish, fromNullable, nonNullish, queryAndUpdate } from '@dfinity/utils';
import { get } from 'svelte/store';

export const loadErc20Tokens = async ({
	identity
}: {
	identity: NullishIdentity;
}): Promise<void> => {
	await Promise.all([loadDefaultErc20Tokens(), loadCustomTokens({ identity, useCache: true })]);
};

const ALL_DEFAULT_ERC20_TOKENS = [
	...ERC20_TWIN_TOKENS,
	...EVM_ERC20_TOKENS,
	...ADDITIONAL_ERC20_TOKENS
];

// TODO(GIX-2740): use environment static metadata
export const loadDefaultErc20Tokens = async (): Promise<ResultSuccess> => {
	try {
		type ContractData = Erc20Contract &
			Erc20Metadata & { network: EthereumNetwork } & Pick<Erc20Token, 'category'> &
			Partial<Pick<Erc20Token, 'id'>>;

		const loadKnownContracts = (): Promise<ContractData>[] =>
			ERC20_CONTRACTS.map(async ({ network, ...contract }): Promise<ContractData> => ({
				...contract,
				network,
				category: 'default',
				...(await infuraErc20Providers(network.id).metadata(contract))
			}));

		const contracts = await Promise.all(loadKnownContracts());
		// `metadataOnly` tokens are curated metadata, not shown tokens: they are kept
		// out of the visible store here but stay in `ALL_DEFAULT_ERC20_TOKENS` so the
		// manual-import enrichment lookup below still resolves them.
		erc20DefaultTokensStore.set(
			[...ALL_DEFAULT_ERC20_TOKENS, ...contracts.map(mapErc20Token)].filter(
				({ metadataOnly }) => !metadataOnly
			)
		);
	} catch (err: unknown) {
		erc20DefaultTokensStore.reset();

		toastsErrorNoTrace({
			msg: { text: get(i18n).init.error.erc20_contracts },
			err
		});

		return { success: false };
	}

	return { success: true };
};

export const loadCustomTokens = ({
	identity,
	useCache = false
}: Omit<LoadCustomTokenParams, 'certified'>): Promise<void> =>
	queryAndUpdate<Erc20CustomToken[]>({
		request: (params) => loadCustomTokensWithMetadata({ ...params, useCache }),
		onLoad: loadCustomTokenData,
		onUpdateError,
		identity
	});

export const safeLoadMetadata = async ({
	networkId,
	address
}: {
	networkId: NetworkId;
	address: Erc20ContractAddress;
}) => {
	try {
		// TODO(GIX-2740): check if metadata for address already loaded in store and reuse - using Infura is not a certified call anyway
		return await infuraErc20Providers(networkId).metadata({ address });
	} catch (err: unknown) {
		consoleError(
			`Error loading metadata for custom ERC20 token ${address} on network ${networkId.description}`,
			err
		);
	}
};

const loadCustomTokensWithMetadata = async ({
	tokens,
	...params
}: LoadCustomTokenParams): Promise<Erc20CustomToken[]> => {
	const loadCustomContracts = async (): Promise<Erc20CustomToken[]> => {
		const erc20CustomTokens = tokens ?? (await loadNetworkCustomTokens(params));

		const [existingTokens, nonExistingTokens] = erc20CustomTokens.reduce<
			[Erc20CustomToken[], Erc20CustomToken[]]
		>(
			(
				[accExisting, accNonExisting],
				{
					token,
					enabled,
					version: versionNullable,
					allow_external_content_source: allowExternalContentSourceNullable
				}
			) => {
				if (!('Erc20' in token)) {
					return [accExisting, accNonExisting];
				}

				if (
					![...SUPPORTED_ETHEREUM_NETWORKS_CHAIN_IDS, ...SUPPORTED_EVM_NETWORKS_CHAIN_IDS].includes(
						token.Erc20.chain_id
					)
				) {
					return [accExisting, accNonExisting];
				}

				const version = fromNullable(versionNullable);
				const allowExternalContentSource = fromNullable(allowExternalContentSourceNullable);

				const {
					Erc20: { token_address: tokenAddress, chain_id: tokenChainId }
				} = token;

				const existingToken = ALL_DEFAULT_ERC20_TOKENS.find(
					({ address, network: { chainId } }) =>
						tokenAddress.toLowerCase() === address.toLowerCase() && tokenChainId === chainId
				);

				if (nonNullish(existingToken)) {
					accExisting.push({ ...existingToken, enabled, version });

					return [accExisting, accNonExisting];
				}

				const network = [...SUPPORTED_ETHEREUM_NETWORKS, ...SUPPORTED_EVM_NETWORKS].find(
					({ chainId }) => tokenChainId === chainId
				);

				// This should not happen because we filter the chain_id in the previous filter, but we need it to be type safe
				assertNonNullish(
					network,
					`Inconsistency in network data: no network found for chainId ${tokenChainId} in custom token, even though it is in the environment`
				);

				const newToken: Erc20CustomToken = {
					id: parseCustomTokenId({
						identifier: tokenAddress,
						chainId: network.chainId,
						standard: 'erc20'
					}),
					name: tokenAddress,
					address: tokenAddress,
					network,
					symbol: tokenAddress,
					decimals: ETHEREUM_DEFAULT_DECIMALS,
					standard: { code: 'erc20' as const },
					category: 'custom' as const,
					tags: DEFAULT_TOKEN_TAGS,
					enabled,
					version,
					allowExternalContentSource
				};

				accNonExisting.push(newToken);

				return [accExisting, accNonExisting];
			},
			[[], []]
		);

		const customTokens: Erc20CustomToken[] = await nonExistingTokens.reduce<
			Promise<Erc20CustomToken[]>
		>(async (acc, token) => {
			const {
				network: { id: networkId },
				address
			} = token;

			const icon = getCodebaseTokenIconPath({ token });

			const metadata = await safeLoadMetadata({ networkId, address });

			return nonNullish(metadata) ? [...(await acc), { ...token, icon, ...metadata }] : acc;
		}, Promise.resolve([]));

		return [...existingTokens, ...customTokens];
	};

	return await loadCustomContracts();
};

const loadCustomTokenData = ({
	response: tokens,
	certified
}: {
	certified: boolean;
	response: Erc20CustomToken[];
}) => {
	erc20CustomTokensStore.setAll(tokens.map((token) => ({ data: token, certified })));
};

const onUpdateError = ({ error: err }: { error: unknown }) => {
	erc20CustomTokensStore.resetAll();

	toastsError({
		msg: { text: get(i18n).init.error.erc20_custom_tokens },
		err
	});
};

// ERC20 metadata is fetched from third-party APIs (Infura) that don't depend on
// the IC certified flag. On the certified round we reuse the query round's response
// to avoid redundant HTTP calls — only the store's certified tag is updated.
// Only for the list it was built from: the query round's list can be the cached one.
let lastCustomTokensResponse:
	{ tokens: ProcessCustomTokenParams['tokens']; response: Erc20CustomToken[] } | undefined;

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
