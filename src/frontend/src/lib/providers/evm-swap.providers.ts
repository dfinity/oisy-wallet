import { CHAIN_FUSION_SWAP_ENABLED } from '$env/chain-fusion-swap.env';
import { SUPPORTED_EVM_MAINNET_NETWORK_IDS } from '$env/networks/networks-evm/networks.evm.env';
import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { LIFI_SWAP_ENABLED } from '$env/rest/lifi.env';
import { NEAR_INTENTS_SWAP_ENABLED } from '$env/rest/near-intents.env';
import { ONESEC_SWAP_ENABLED } from '$env/rest/onesec.env';
import { RIFT_SWAP_ENABLED } from '$env/rest/rift.env';
import { CHAIN_FUSION_PAIRS, ONESEC_EVM_NETWORK_IDS } from '$lib/constants/swap.constants';
import { fetchChainFusionEvmQuote } from '$lib/services/chain-fusion-swap.services';
import { fetchLifiSwapQuote } from '$lib/services/lifi-swap.services';
import {
	fetchNearIntentsSwapQuote,
	nearIntentsSupportedTokens
} from '$lib/services/near-intents.services';
import { fetchOneSecEvmToIcpQuote } from '$lib/services/onesec-swap.services';
import {
	fetchRiftEvmSwapQuote,
	riftEvmSupportedDestinations
} from '$lib/services/rift-swap.services';
import { fetchVeloraSwapAmount } from '$lib/services/velora-swap.services';
import { SwapProvider, type EvmQuoteParams, type EvmSwapProviderConfig } from '$lib/types/swap';
import {
	chainFusionCompatibleDestinations,
	chainFusionSupportedSourceTokens
} from '$lib/utils/chain-fusion-swap.utils';
import { buildLifiSupportedDestinations } from '$lib/utils/lifi-swap.utils';
import { buildNearIntentsSupportedDestinations } from '$lib/utils/near-intents-swap.utils';
import {
	oneSecCompatibleDestinations,
	oneSecEvmSupportedTokens
} from '$lib/utils/onesec-swap.utils';
import { buildSymmetricSupportedDestinations } from '$lib/utils/swap-providers.utils';

const symmetricEvmDestinations = buildSymmetricSupportedDestinations('evm');
const nearIntentsEvmDestinations = buildNearIntentsSupportedDestinations('evm');

export const evmSwapProviders: EvmSwapProviderConfig[] = [
	{
		key: SwapProvider.VELORA,
		getQuote: fetchVeloraSwapAmount,
		isEnabled: true,
		getSupportedDestinations: symmetricEvmDestinations
	},
	...(NEAR_INTENTS_SWAP_ENABLED
		? [
				{
					key: SwapProvider.NEAR_INTENTS,
					getQuote: fetchNearIntentsSwapQuote,
					isEnabled: NEAR_INTENTS_SWAP_ENABLED,
					getSupportedTokens: () =>
						nearIntentsSupportedTokens({
							networkIds: [ETHEREUM_NETWORK_ID, ...SUPPORTED_EVM_MAINNET_NETWORK_IDS]
						}),
					getSupportedDestinations: nearIntentsEvmDestinations
				}
			]
		: []),
	...(ONESEC_SWAP_ENABLED
		? [
				{
					key: SwapProvider.ONE_SEC,
					getQuote: fetchOneSecEvmToIcpQuote,
					isEnabled: ONESEC_SWAP_ENABLED,
					getSupportedTokens: () =>
						oneSecEvmSupportedTokens({ networkIds: ONESEC_EVM_NETWORK_IDS }),
					getSupportedDestinations: ({ sourceToken }) =>
						oneSecCompatibleDestinations({
							sourceToken,
							networkIds: ONESEC_EVM_NETWORK_IDS
						})
				} satisfies EvmSwapProviderConfig
			]
		: []),
	...(CHAIN_FUSION_SWAP_ENABLED
		? [
				{
					key: SwapProvider.CHAIN_FUSION,
					getQuote: fetchChainFusionEvmQuote,
					isEnabled: CHAIN_FUSION_SWAP_ENABLED,
					getSupportedTokens: () =>
						Promise.resolve(
							chainFusionSupportedSourceTokens({ category: 'evm', pairs: CHAIN_FUSION_PAIRS })
						),
					getSupportedDestinations: ({ sourceToken }) =>
						chainFusionCompatibleDestinations({ sourceToken, pairs: CHAIN_FUSION_PAIRS })
				} satisfies EvmSwapProviderConfig
			]
		: []),
	// No source list, like Velora: LI.FI covers practically every token on its chains, and a pair it
	// has no route for gets no quote.
	...(LIFI_SWAP_ENABLED
		? [
				{
					key: SwapProvider.LIFI,
					getQuote: fetchLifiSwapQuote,
					isEnabled: LIFI_SWAP_ENABLED,
					getSupportedDestinations: buildLifiSupportedDestinations('evm')
				} satisfies EvmSwapProviderConfig
			]
		: []),
	// To native BTC and to any EVM token, with no source list either: any token on a network Rift is
	// asked about may get an offer, and one it has no route for gets none.
	...(RIFT_SWAP_ENABLED
		? [
				{
					key: SwapProvider.RIFT,
					// Read when called: Rift's service imports `swap.services`, which imports this registry.
					getQuote: (params: EvmQuoteParams) => fetchRiftEvmSwapQuote(params),
					isEnabled: RIFT_SWAP_ENABLED,
					getSupportedDestinations: (params) => riftEvmSupportedDestinations(params)
				} satisfies EvmSwapProviderConfig
			]
		: [])
];
