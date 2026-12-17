import { infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import { infuraProviders } from '$eth/providers/infura.providers';
import { loadErc20ScaledUiAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import type { OptionEthAddress } from '$eth/types/address';
import type { Erc20Token } from '$eth/types/erc20';
import type { Erc4626Token } from '$eth/types/erc4626';
import { toErc20ScaledUiAmount } from '$eth/utils/erc20-scaled-ui-amount.utils';
import { isTokenErc20 } from '$eth/utils/erc20.utils';
import { isTokenErc4626 } from '$eth/utils/erc4626.utils';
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
import type { Nullish } from '@dfinity/zod-schemas';
import { get } from 'svelte/store';

// What `reloadEthereumBalance` can load: native EVM coins, ERC-20s and ERC-4626 vaults. It hands
// anything else to the ERC-20 loader, where an NFT collection fails and resets its balance.
export const isReloadableEthereumBalanceToken = (token: Token): boolean =>
	isSupportedEthTokenId(token.id) ||
	isSupportedEvmNativeTokenId(token.id) ||
	isTokenErc20(token) ||
	isTokenErc4626(token);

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

// The raw balance of each ERC-20 loaded, with the multiplier it is stated with. A token with a scaled
// UI amount is shown and typed in its scaled terms, so its balance is stored in them, and every
// reader of the balance works in them. A read for a send, a quote or the review can bring a new
// multiplier between two loads: the balance is then stated again from the raw one.
const erc20RawBalances = new Map<TokenId, { raw: bigint; multiplier: Nullish<bigint> }>();

const stateErc20Balance = ({
	tokenId,
	raw,
	multiplier
}: {
	tokenId: TokenId;
	raw: bigint;
	multiplier: Nullish<bigint>;
}) => {
	erc20RawBalances.set(tokenId, { raw, multiplier });

	balancesStore.batchSet({
		id: tokenId,
		data: {
			data: isNullish(multiplier) ? raw : toErc20ScaledUiAmount({ amount: raw, multiplier }),
			certified: false
		}
	});
};

/**
 * States every ERC-20 balance loaded again whose multiplier in `erc20ScaledUiAmountStore` is no
 * longer the one it was stated with.
 */
export const restateErc20Balances = () => {
	const multipliers = get(erc20ScaledUiAmountStore);

	erc20RawBalances.forEach(({ raw, multiplier }, tokenId) => {
		const kept = multipliers[tokenId];

		if (kept !== multiplier) {
			stateErc20Balance({ tokenId, raw, multiplier: kept });
		}
	});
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

		const [raw] = await Promise.all([
			balance({ address, contract }),
			loadErc20ScaledUiAmount({ token: contract, maxAgeMillis: 0 })
		]);

		// With the multiplier the store holds now, this load's read or one that landed while the
		// balance was read: a send converts what the user types with that one.
		stateErc20Balance({
			tokenId: contract.id,
			raw,
			multiplier: get(erc20ScaledUiAmountStore)[contract.id]
		});
	} catch (err: unknown) {
		erc20RawBalances.delete(contract.id);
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
