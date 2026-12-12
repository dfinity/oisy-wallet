import { infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import { infuraProviders } from '$eth/providers/infura.providers';
import { loadErc20ScaledUiAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import type { OptionEthAddress } from '$eth/types/address';
import type { Erc20Token } from '$eth/types/erc20';
import type { Erc4626Token } from '$eth/types/erc4626';
import { toErc20ScaledUiAmount } from '$eth/utils/erc20-scaled-ui-amount.utils';
import { isSupportedEthTokenId } from '$eth/utils/eth.utils';
import { isSupportedEvmNativeTokenId } from '$evm/utils/native-token.utils';
import { TRACK_COUNT_ETH_LOADING_BALANCE_ERROR } from '$lib/constants/analytics.constants';
import { ethAddress as addressStore } from '$lib/derived/address.derived';
import { trackEvent } from '$lib/services/analytics.services';
import { balancesStore } from '$lib/stores/balances.store';
import { i18n } from '$lib/stores/i18n.store';
import type { NetworkId } from '$lib/types/network';
import type { Token, TokenId } from '$lib/types/token';
import type { ResultSuccess } from '$lib/types/utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

export const reloadEthereumBalance = (token: Token): Promise<ResultSuccess> => {
	if (isSupportedEthTokenId(token.id) || isSupportedEvmNativeTokenId(token.id)) {
		return loadEthBalance({ networkId: token.network.id, tokenId: token.id });
	}

	return loadErc20Balance({ token: token as Erc20Token });
};

const loadEthBalance = async (params: {
	networkId: NetworkId;
	tokenId: TokenId;
}): Promise<ResultSuccess> => ({ success: nonNullish(await readEthBalance(params)) });

/**
 * Loads the native balance and hands it back, besides storing it.
 *
 * The store is written through `batchSet`, which only lands on the next animation frame, and not at
 * all while the tab is in the background. A caller that needs the value straight away must take it
 * from here: reading it back from the store after awaiting this still yields the previous sample.
 *
 * `undefined` when there is no address yet or the read failed, in which case the stored balance has
 * been reset.
 */
export const readEthBalance = async ({
	networkId,
	tokenId
}: {
	networkId: NetworkId;
	tokenId: TokenId;
}): Promise<bigint | undefined> => {
	const address = get(addressStore);

	const {
		init: {
			error: { loading_balance }
		}
	} = get(i18n);

	if (isNullish(address)) {
		return;
	}

	try {
		const { balance } = infuraProviders(networkId);
		const data = await balance(address);

		balancesStore.batchSet({ id: tokenId, data: { data, certified: false } });

		return data;
	} catch (err: unknown) {
		balancesStore.reset(tokenId);

		trackEvent({
			name: TRACK_COUNT_ETH_LOADING_BALANCE_ERROR,
			metadata: {
				tokenId: `${tokenId.description}`,
				networkId: `${networkId.description}`,
				error: `${err}`
			},
			warning: `${replacePlaceholders(loading_balance, {
				$symbol: `${tokenId.description}`,
				$network: `${networkId.description}`
			})} ${err}`
		});
	}
};

const loadErc20Balance = async ({
	token: contract,
	address: optionAddress
}: {
	token: Erc20Token | Erc4626Token;
	address?: OptionEthAddress;
}): Promise<ResultSuccess> => {
	const address = optionAddress ?? get(addressStore);

	const {
		init: {
			error: { loading_balance }
		}
	} = get(i18n);

	if (isNullish(address)) {
		return { success: false };
	}

	try {
		const { balance } = infuraErc20Providers(contract.network.id);

		const [rawBalance, multiplier] = await Promise.all([
			balance({ address, contract }),
			loadErc20ScaledUiAmount({ token: contract, maxAgeMillis: 0 })
		]);

		// A token with a scaled UI amount is shown and typed in its scaled terms, so its balance is
		// stored in them, and every reader of the balance works in them.
		const data = isNullish(multiplier)
			? rawBalance
			: toErc20ScaledUiAmount({ amount: rawBalance, multiplier });

		balancesStore.batchSet({ id: contract.id, data: { data, certified: false } });
	} catch (err: unknown) {
		balancesStore.reset(contract.id);

		trackEvent({
			name: TRACK_COUNT_ETH_LOADING_BALANCE_ERROR,
			metadata: {
				tokenId: `${contract.id.description}`,
				networkId: `${contract.network.id.description}`,
				error: `${err}`
			},
			warning: `${replacePlaceholders(loading_balance, {
				$symbol: contract.symbol,
				$network: contract.network.name
			})} ${err}`
		});

		return { success: false };
	}

	return { success: true };
};

export const loadEthBalances = async (tokens: Token[]): Promise<ResultSuccess> => {
	const results = await Promise.all([
		...tokens.map(({ network: { id: networkId }, id: tokenId }) =>
			loadEthBalance({ networkId, tokenId })
		)
	]);

	return { success: results.every(({ success }) => success === true) };
};

export const loadErc20Balances = async ({
	address,
	tokens
}: {
	address: OptionEthAddress;
	tokens: (Erc20Token | Erc4626Token)[];
}): Promise<ResultSuccess> => {
	const results = await Promise.all([
		...tokens.map((token) => loadErc20Balance({ token, address }))
	]);

	return { success: results.every(({ success }) => success === true) };
};
