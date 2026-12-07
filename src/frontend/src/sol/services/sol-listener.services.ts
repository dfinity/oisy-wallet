import { getIdbSolTransactions } from '$lib/api/idb-transactions.api';
import { syncWalletFromIdbCache } from '$lib/services/listener.services';
import { balancesStore } from '$lib/stores/balances.store';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
import type { GetIdbTransactionsParams } from '$lib/types/idb-transactions';
import type { TokenId } from '$lib/types/token';
import { consoleWarn } from '$lib/utils/console.utils';
import { loadSolTransactionMints } from '$sol/services/sol-transactions.services';
import { reportUnreadableSolTransactions } from '$sol/services/sol-unreadable-transactions.services';
import {
	solTransactionsStore,
	type SolCertifiedTransaction
} from '$sol/stores/sol-transactions.store';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import type {
	SolPostMessageDataResponseWallet,
	SolWalletRouting
} from '$sol/types/sol-post-message';
import type { SolResolvedTransaction, SolTransactionUi } from '$sol/types/sol-transaction';
import type { SplScaledUiAmountConfig } from '$sol/types/spl';
import { mapNetworkIdToNetwork } from '$sol/utils/network.utils';
import { solTransactionTokenAddresses } from '$sol/utils/sol-transaction-summary.utils';
import { scaledUiAmountMultiplier, toScaledUiAmount } from '$sol/utils/spl-scaled-ui-amount.utils';
import { isNullish, jsonReviver, nonNullish } from '@dfinity/utils';
import type { Nullish } from '@dfinity/zod-schemas';
import { get } from 'svelte/store';

/**
 * Removes the rows a token holds for the signatures of `transactions` under another id. A record
 * derived under its signature id supersedes the per-instruction rows of the older shape: same
 * transaction, different ids. Call it before writing `transactions` to the token.
 */
export const cleanUpStaleSolTransactions = ({
	tokenId,
	transactions
}: {
	tokenId: TokenId;
	transactions: SolTransactionUi[];
}) => {
	const incomingSignatures = new Set(transactions.map(({ signature }) => String(signature)));
	const incomingIds = new Set(transactions.map(({ id }) => `${id}`));

	const staleIds = (get(solTransactionsStore)?.[tokenId] ?? [])
		.filter(
			({ data }) => incomingSignatures.has(String(data.signature)) && !incomingIds.has(`${data.id}`)
		)
		.map(({ data: { id } }) => `${id}`);

	if (staleIds.length > 0) {
		solTransactionsStore.cleanUp({ tokenId, transactionIds: staleIds });
	}
};

const syncTokenTransactions = ({
	tokenId,
	transactions
}: {
	tokenId: TokenId;
	transactions: SolCertifiedTransaction[];
}) => {
	cleanUpStaleSolTransactions({ tokenId, transactions: transactions.map(({ data }) => data) });

	solTransactionsStore.prepend({
		tokenId,
		transactions
	});
};

/**
 * A balance of the worker as the UI states it. One with a raw amount is stated again from it with
 * what the store keeps for the mint, the worker's own read or a later one: scaled with its
 * configuration, or as the raw amount for `null`. The UI converts what the user types with that one,
 * so the balance must state the same.
 */
const toStatedBalance = ({
	balance,
	raw,
	config
}: {
	balance: bigint;
	raw: bigint | undefined;
	config: Nullish<SplScaledUiAmountConfig>;
}): bigint =>
	isNullish(raw) || config === undefined
		? balance
		: isNullish(config)
			? raw
			: toScaledUiAmount({
					amount: raw,
					multiplier: scaledUiAmountMultiplier({ config }),
					decimals: config.decimals
				});

/**
 * Writes one tick of a Solana network worker into the per-token stores: each balance to its token,
 * and each record to every token whose source returned its signature (the wallet to native SOL, an
 * associated token account to the token of its mint). A source the routing does not know, left from
 * a token list the worker has since been restarted without, is dropped. A transaction the RPC
 * refused to return is reported for the same tokens.
 */
export const syncWallet = ({
	data,
	routing: { network, nativeTokenId, splTokenIds, sourceTokens }
}: {
	data: SolPostMessageDataResponseWallet;
	routing: SolWalletRouting;
}) => {
	const {
		wallet: {
			balances: { sol, spl, scaledUiAmounts, rawAmounts },
			newTransactions,
			transactionsScaledUiAmounts,
			transactionsTokenMetadata,
			unreadableTransactions = [],
			transactionsUnavailable
		}
	} = data;

	const solanaNetwork = mapNetworkIdToNetwork(network.id);

	// The names the worker read for the mints its records mention, which only its own store holds.
	if (nonNullish(solanaNetwork) && nonNullish(transactionsTokenMetadata)) {
		splTokenMetadataStore.set({ network: solanaNetwork, metadata: transactionsTokenMetadata });
	}

	// What the worker read for the mints its records mention, which only its own store holds. As for
	// every read, the store keeps it only where it holds none of a later slot.
	if (nonNullish(solanaNetwork) && nonNullish(transactionsScaledUiAmounts)) {
		splScaledUiAmountStore.set({ network: solanaNetwork, reads: transactionsScaledUiAmounts });
	}

	// Written before the balances, which are stated with what the store then keeps.
	if (nonNullish(solanaNetwork) && nonNullish(scaledUiAmounts)) {
		splScaledUiAmountStore.set({ network: solanaNetwork, reads: scaledUiAmounts });
	}

	const kept = isNullish(solanaNetwork) ? undefined : get(splScaledUiAmountStore)[solanaNetwork];

	balancesStore.batchSet({ id: nativeTokenId, data: { data: sol, certified: false } });

	Object.entries(spl).forEach(([mint, balance]) => {
		const tokenId = splTokenIds.get(mint);

		// A balance the worker could not read is absent: the token keeps the balance it last had.
		if (nonNullish(tokenId) && nonNullish(balance)) {
			balancesStore.batchSet({
				id: tokenId,
				data: {
					data: toStatedBalance({ balance, raw: rawAmounts?.[mint], config: kept?.[mint] }),
					certified: false
				}
			});
		}
	});

	// The lists keep what they hold, and a token whose history never loaded keeps loading: an empty
	// list would tell the user the token has no history at all.
	if (transactionsUnavailable === true) {
		return;
	}

	const resolved: SolResolvedTransaction[] = JSON.parse(newTransactions, jsonReviver);

	const tokenIdOfSource = (source: SolResolvedTransaction['sources'][number]) => {
		const mint = sourceTokens.get(source);

		if (mint === undefined) {
			return;
		}

		return isNullish(mint) ? nativeTokenId : splTokenIds.get(mint);
	};

	const tokenIdsOfSources = (sources: SolResolvedTransaction['sources']): TokenId[] => [
		...new Set(sources.map(tokenIdOfSource).filter(nonNullish))
	];

	const transactionsByToken = resolved.reduce((acc, { transaction, sources }) => {
		tokenIdsOfSources(sources).forEach((tokenId) =>
			acc.set(tokenId, [...(acc.get(tokenId) ?? []), { data: transaction, certified: false }])
		);

		return acc;
	}, new Map<TokenId, SolCertifiedTransaction[]>());

	// Every token of the network gets its list, even an empty one: a token without an entry in the
	// store is still loading, and would stay so.
	[nativeTokenId, ...splTokenIds.values()].forEach((tokenId) =>
		syncTokenTransactions({ tokenId, transactions: transactionsByToken.get(tokenId) ?? [] })
	);

	if (unreadableTransactions.length > 0) {
		reportUnreadableSolTransactions({
			transactions: unreadableTransactions.map(({ sources, ...unreadable }) => ({
				...unreadable,
				network,
				tokenIds: tokenIdsOfSources(sources)
			}))
		});
	}
};

export const syncWalletError = ({
	tokenId,
	error: err,
	hideToast = false
}: {
	tokenId: TokenId;
	error: unknown;
	hideToast?: boolean;
}) => {
	const errorText = get(i18n).init.error.sol_wallet_error;

	balancesStore.reset(tokenId);
	solTransactionsStore.reset(tokenId);

	if (hideToast) {
		consoleWarn(`${errorText}:`, err);
		return;
	}

	toastsError({
		msg: { text: errorText },
		err
	});
};

// A record without a summary was not derived from chain data: earlier versions cached the backend
// copy, which cannot carry what a row is shown from. A self-transfer of a token without its decimals
// was derived before they were read from the token balances, and states its amount in the wrong
// ones. Both are left out, and the next load that reaches their signature derives them again.
//
// The records kept reach the activity without the main thread reading their mints, so their names
// and scaled UI amounts are read here too, in the background: the cache is not held up for them.
const getIdbDerivedSolTransactions = async (params: GetIdbTransactionsParams) => {
	const transactions = (await getIdbSolTransactions(params))?.filter(
		({ summary }) =>
			nonNullish(summary) &&
			!(
				summary.kind === 'self' &&
				nonNullish(summary.spent?.tokenAddress) &&
				isNullish(summary.spent?.decimals)
			)
	);

	const network = mapNetworkIdToNetwork(params.networkId);

	const tokenAddresses = (transactions ?? []).flatMap((transaction) =>
		solTransactionTokenAddresses(transaction)
	);

	if (nonNullish(network) && tokenAddresses.length > 0) {
		loadSolTransactionMints({ tokenAddresses, network }).catch((err: unknown) =>
			consoleWarn('Could not read the Solana tokens of cached records', err)
		);
	}

	return transactions;
};

export const syncWalletFromCache = (params: Omit<GetIdbTransactionsParams, 'principal'>) =>
	syncWalletFromIdbCache({
		...params,
		getIdbTransactions: getIdbDerivedSolTransactions,
		transactionsStore: solTransactionsStore
	});
