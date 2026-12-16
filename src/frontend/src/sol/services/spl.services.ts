import { SOLANA_DEVNET_NETWORK, SOLANA_MAINNET_NETWORK } from '$env/networks/networks.sol.env';
import { SOLANA_DEFAULT_DECIMALS } from '$env/tokens/tokens.sol.env';
import { SPL_TOKENS } from '$env/tokens/tokens.spl.env';
import { DEFAULT_TOKEN_TAGS } from '$lib/constants/token-tag.constants';
import { isCustomTokensRefreshSuperseded } from '$lib/services/custom-tokens-refresh.services';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
import type { LoadCustomTokenParams, ProcessCustomTokenParams } from '$lib/types/custom-token';
import type { NullishIdentity } from '$lib/types/identity';
import type { TokenMetadata } from '$lib/types/token';
import type { ResultSuccess } from '$lib/types/utils';
import { consoleWarn } from '$lib/utils/console.utils';
import { isSameCustomTokenList, parseCustomTokenId } from '$lib/utils/custom-token.utils';
import { hardenMetadata } from '$lib/utils/metadata.utils';
import { getCodebaseTokenIconPath } from '$lib/utils/tokens.utils';
import { getTokenInfo } from '$sol/api/solana.api';
import { splMetadata } from '$sol/rest/quicknode.rest';
import { splCustomTokensStore } from '$sol/stores/spl-custom-tokens.store';
import { splDefaultTokensStore } from '$sol/stores/spl-default-tokens.store';
import type { SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type { SplCustomToken } from '$sol/types/spl-custom-token';
import { safeMapNetworkIdToNetwork } from '$sol/utils/safe-network.utils';
import { fromNullable, isNullish, nonNullish, queryAndUpdate } from '@dfinity/utils';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { get } from 'svelte/store';

export const loadSplTokens = async ({ identity }: { identity: NullishIdentity }): Promise<void> => {
	await Promise.all([loadDefaultSplTokens(), loadCustomTokens({ identity, useCache: true })]);
};

export const loadDefaultSplTokens = (): ResultSuccess => {
	try {
		splDefaultTokensStore.set(SPL_TOKENS);
	} catch (err: unknown) {
		splDefaultTokensStore.reset();

		toastsError({
			msg: { text: get(i18n).init.error.spl_tokens },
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
	queryAndUpdate<SplCustomToken[]>({
		request: (params) => loadCustomTokensWithMetadata({ ...params, useCache }),
		onLoad: loadCustomTokenData,
		onUpdateError,
		identity
	});

const loadCustomTokensWithMetadata = async ({
	tokens,
	...params
}: LoadCustomTokenParams): Promise<SplCustomToken[]> => {
	const loadCustomContracts = async (): Promise<SplCustomToken[]> => {
		const splCustomTokens = tokens ?? (await loadNetworkCustomTokens(params));

		const [existingTokens, nonExistingTokens] = splCustomTokens.reduce<
			[SplCustomToken[], SplCustomToken[]]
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
				if (!('SplMainnet' in token || 'SplDevnet' in token)) {
					return [accExisting, accNonExisting];
				}

				const version = fromNullable(versionNullable);
				const allowExternalContentSource = fromNullable(allowExternalContentSourceNullable);

				const {
					network: tokenNetwork,
					symbol,
					decimals,
					token_address: tokenAddress
				} = 'SplDevnet' in token
					? { ...token.SplDevnet, network: SOLANA_DEVNET_NETWORK }
					: { ...token.SplMainnet, network: SOLANA_MAINNET_NETWORK };

				const existingToken = SPL_TOKENS.find(
					({ address, network: { id: networkId } }) =>
						address === tokenAddress && networkId === tokenNetwork.id
				);

				if (nonNullish(existingToken)) {
					return [[...accExisting, { ...existingToken, enabled, version }], accNonExisting];
				}

				const newToken: SplCustomToken = {
					id: parseCustomTokenId({
						identifier: tokenAddress,
						chainId: tokenNetwork.chainId,
						standard: 'spl'
					}),
					name: tokenAddress,
					address: tokenAddress,
					// TODO: save this value to the backend too
					owner: TOKEN_PROGRAM_ADDRESS,
					network: tokenNetwork,
					symbol: fromNullable(symbol) ?? '',
					decimals: fromNullable(decimals) ?? SOLANA_DEFAULT_DECIMALS,
					standard: { code: 'spl' as const },
					category: 'custom' as const,
					tags: DEFAULT_TOKEN_TAGS,
					enabled,
					version,
					allowExternalContentSource
				};

				return [accExisting, [...accNonExisting, newToken]];
			},
			[[], []]
		);

		const customTokens: SplCustomToken[] = await nonExistingTokens.reduce<
			Promise<SplCustomToken[]>
		>(async (acc, { symbol: oldSymbol, name: oldName, ...token }) => {
			const { network, address, icon } = token;

			const solNetwork = safeMapNetworkIdToNetwork(network.id);

			const {
				owner,
				symbol: infoSymbol,
				name: infoName,
				...rest
			} = await getTokenInfo({ address, network: solNetwork });

			if (isNullish(owner)) {
				return acc;
			}

			const {
				symbol: metadataSymbol,
				name: metadataName,
				...metadata
			} = (await getSplMetadata({ address, network: solNetwork })) ?? {};

			const symbol = infoSymbol ?? metadataSymbol ?? oldSymbol;
			const name = infoName ?? metadataName ?? oldName;

			if (isNullish(symbol) || isNullish(name)) {
				return acc;
			}

			const baseToken: SplCustomToken = {
				...token,
				owner,
				symbol,
				name,
				...rest
			};

			const newToken: SplCustomToken = {
				...baseToken,
				icon: icon ?? getCodebaseTokenIconPath({ token: baseToken }),
				...(nonNullish(metadata) ? hardenMetadata(metadata) : {})
			};

			return [...(await acc), newToken];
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
	response: SplCustomToken[];
}) => {
	splCustomTokensStore.setAll(tokens.map((token) => ({ data: token, certified })));
};

const onUpdateError = ({ error: err }: { error: unknown }) => {
	splCustomTokensStore.resetAll();

	toastsError({
		msg: { text: get(i18n).init.error.spl_custom_tokens },
		err
	});
};

// SPL metadata is fetched from Solana RPCs / QuickNode and doesn't depend on the IC certified flag.
// On the certified round we reuse the query round's response to skip redundant HTTP calls.
// Only for the list it was built from: the query round's list can be the cached one.
let lastCustomTokensResponse:
	{ tokens: ProcessCustomTokenParams['tokens']; response: SplCustomToken[] } | undefined;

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

export const getSplMetadata = async ({
	address,
	network
}: {
	address: SolAddress;
	network: SolanaNetworkType;
}): Promise<Partial<Omit<TokenMetadata, 'decimals'>> | undefined> => {
	try {
		const metadataResult = await splMetadata({ tokenAddress: address, network });

		if (isNullish(metadataResult)) {
			return;
		}

		const {
			result: {
				content: {
					metadata: { name, symbol },
					links: { image: icon }
				}
			}
		} = metadataResult;

		return {
			name,
			symbol,
			icon
		};
	} catch (err: unknown) {
		// We care only for development purposes.
		consoleWarn(`Failed to fetch SPL metadata for token ${address} on ${network} network`, err);
	}
};
