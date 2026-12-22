import type { BtcCertifiedTransactionsData } from '$btc/stores/btc-transactions.store';
import { ETHEREUM_TOKEN_ID, SEPOLIA_TOKEN_ID } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN_ID } from '$env/tokens/tokens.icp.env';
import { NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS } from '$env/tokens/tokens.listed.env';
import type { EthCertifiedTransactionsData } from '$eth/stores/eth-transactions.store';
import type { OptionEthAddress } from '$eth/types/address';
import { isTokenErcFungible } from '$eth/utils/erc-fungible.utils';
import { isTokenEthereumNative } from '$eth/utils/native-token.utils';
import {
	decodeErc20TransferRecipient,
	groupEthTransactionsByNetworkAndHash,
	mapEthTransactionUi
} from '$eth/utils/transactions.utils';
import type { CkEthMinterInfoData } from '$icp-eth/stores/cketh.store';
import type { OptionCertifiedMinterInfo } from '$icp-eth/types/cketh-minter';
import { toCkMinterInfoAddresses } from '$icp-eth/utils/cketh.utils';
import type { BtcStatusesData } from '$icp/stores/btc.store';
import type { CkBtcPendingUtxosData } from '$icp/stores/ckbtc-utxos.store';
import type { CkBtcMinterInfoData } from '$icp/stores/ckbtc.store';
import type { IcPendingTransactionsData } from '$icp/stores/ic-pending-transactions.store';
import type { IcCertifiedTransactionsData } from '$icp/stores/ic-transactions.store';
import type { IcrcLedgerIndexStoreData } from '$icp/stores/icrc-ledger-index.store';
import type { IcTransactionUi } from '$icp/types/ic-transaction';
import { getCkBtcPendingUtxoTransactions } from '$icp/utils/ckbtc-transactions.utils';
import { getCkEthPendingTransactions } from '$icp/utils/cketh-transactions.utils';
import { getCmcDepositAccountIdentifier } from '$icp/utils/cmc.utils';
import { normalizeTimestampToSeconds } from '$icp/utils/date.utils';
import {
	extendIcTransaction,
	getAllIcTransactions,
	getIcExtendedTransactions
} from '$icp/utils/ic-transactions.utils';
import { isTokenDip20, isTokenIc, isTokenIcp, isTokenIcrc } from '$icp/utils/icrc.utils';
import { MICRO_TRANSACTION_USD_THRESHOLD, ZERO } from '$lib/constants/app.constants';
import type { CertifiedStoreData } from '$lib/stores/certified.store';
import type { ExchangesData } from '$lib/types/exchange';
import type { NullishIdentity } from '$lib/types/identity';
import type { NetworkId } from '$lib/types/network';
import type { Token, TokenId } from '$lib/types/token';
import type { Transaction } from '$lib/types/transaction';
import type {
	AllTransactionUiWithCmp,
	AnyTransactionUi,
	AnyTransactionUiWithToken,
	EthAllTransactionUiWithCmp
} from '$lib/types/transaction-ui';
import type { KnownDestinations, TransactionsStoreCheckParams } from '$lib/types/transactions';
import { areAddressesEqual } from '$lib/utils/address.utils';
import { usdValue } from '$lib/utils/exchange.utils';
import {
	isNetworkIdBTCMainnet,
	isNetworkIdEthereum,
	isNetworkIdEvm,
	isNetworkIdICP,
	isNetworkIdSepolia,
	isNetworkIdSolana,
	isNetworkIdXRPMainnet
} from '$lib/utils/network.utils';
import { isTokenFungible } from '$lib/utils/nft.utils';
import type { SolCertifiedTransactionsData } from '$sol/stores/sol-transactions.store';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import { isTokenSpl } from '$sol/utils/spl.utils';
import type { XrpCertifiedTransactionsData } from '$xrp/stores/xrp-transactions.store';
import { isNullish, nonNullish } from '@dfinity/utils';

/**
 * Finds EVM/ETH native-token transactions that are duplicates of non-native transactions
 * sharing the same hash on the same network.
 *
 * For deposit/transfer operations, two transactions are received: the ERC token transfer
 * and the native fee payment. This identifies the native fee entries to exclude.
 */
const findDuplicateEthNativeTransactions = (
	ethTransactions: EthAllTransactionUiWithCmp[]
): Set<EthAllTransactionUiWithCmp> => {
	const groupsByNetworkAndHash = groupEthTransactionsByNetworkAndHash({
		items: ethTransactions,
		networkId: ({ token: { network } }) => network.id,
		hash: ({ transaction }) => transaction.hash
	});

	// For each group with duplicates, mark native fee entries for removal
	// only when the group also contains at least one non-native (e.g. ERC-20) transfer.
	const duplicates = new Set<EthAllTransactionUiWithCmp>();

	for (const networkMap of groupsByNetworkAndHash.values()) {
		for (const group of networkMap.values()) {
			if (group.length > 1) {
				const hasNonNative = group.some(({ token }) => !isTokenEthereumNative(token));

				if (hasNonNative) {
					for (const tx of group) {
						// Only the zero-value native entry is a duplicate: the gas/fee companion that
						// block explorers return alongside an ERC-20 transfer. A native entry that moved
						// value is a real leg — e.g. the native input of a native→token swap — and must
						// stay next to the token leg instead of being collapsed into it.
						if (isTokenEthereumNative(tx.token) && tx.transaction.value === ZERO) {
							duplicates.add(tx);
						}
					}
				}
			}
		}
	}

	return duplicates;
};

/**
 * Maps the transactions stores to a unified list of transactions with their respective token and components.
 *
 * @param tokens - The tokens to map the transactions for.
 * @param $btcTransactions - The BTC transactions store data.
 * @param $ethTransactions - The ETH transactions store data.
 * @param $ckEthMinterInfo - The CK Ethereum minter info store data.
 * @param $ethAddress - The ETH address of the user.
 * @param $icTransactions - The ICP transactions store data.
 * @param $solTransactions - The SOL transactions store data.
 * @param $btcStatuses - The BTC statuses store data.
 * @returns The unified list of transactions with their respective token and components.
 */
export const mapAllTransactionsUi = ({
	tokens,
	$btcTransactions,
	$ethTransactions,
	$ckEthMinterInfo,
	$ckBtcMinterInfoStore,
	$ethAddress,
	$solTransactions,
	$xrpTransactions,
	$btcStatuses,
	$icTransactionsStore,
	$ckBtcPendingUtxosStore,
	$icPendingTransactionsStore
}: {
	tokens: Token[];
	$btcTransactions: BtcCertifiedTransactionsData;
	$ethTransactions: EthCertifiedTransactionsData;
	$ckEthMinterInfo: CertifiedStoreData<CkEthMinterInfoData>;
	$ckBtcMinterInfoStore: CertifiedStoreData<CkBtcMinterInfoData>;
	$ethAddress: OptionEthAddress;
	$solTransactions: SolCertifiedTransactionsData;
	$xrpTransactions?: XrpCertifiedTransactionsData;
	$btcStatuses: CertifiedStoreData<BtcStatusesData>;
	$icTransactionsStore: IcCertifiedTransactionsData;
	$ckBtcPendingUtxosStore: CertifiedStoreData<CkBtcPendingUtxosData>;
	$icPendingTransactionsStore: CertifiedStoreData<IcPendingTransactionsData>;
}): AllTransactionUiWithCmp[] => {
	const ckEthMinterInfoAddressesMainnet = toCkMinterInfoAddresses(
		$ckEthMinterInfo?.[ETHEREUM_TOKEN_ID]
	);

	const ckEthMinterInfoAddressesSepolia = toCkMinterInfoAddresses(
		$ckEthMinterInfo?.[SEPOLIA_TOKEN_ID]
	);

	// Collected separately to scope deduplication only to ETH/EVM transactions.
	const ethTransactions: EthAllTransactionUiWithCmp[] = [];

	const allTransactions = tokens.reduce<AllTransactionUiWithCmp[]>((acc, token) => {
		const {
			id: tokenId,
			network: { id: networkId }
		} = token;

		if (isNetworkIdBTCMainnet(networkId)) {
			if (isNullish($btcTransactions)) {
				return acc;
			}

			return [
				...acc,
				...($btcTransactions[tokenId] ?? []).map(({ data: transaction }) => ({
					transaction,
					token,
					component: 'bitcoin' as const
				}))
			];
		}

		if (isNetworkIdEthereum(networkId) || isNetworkIdEvm(networkId)) {
			const isSepoliaNetwork = isNetworkIdSepolia(networkId);

			const mapped = ($ethTransactions?.[tokenId] ?? []).map(({ data: transaction }) => ({
				transaction: mapEthTransactionUi({
					transaction,
					ckMinterInfoAddresses: isSepoliaNetwork
						? ckEthMinterInfoAddressesSepolia
						: ckEthMinterInfoAddressesMainnet,
					ethAddress: $ethAddress
				}),
				token,
				component: 'ethereum' as const
			}));

			ethTransactions.push(...mapped);

			return [...acc, ...mapped];
		}

		if (isNetworkIdICP(networkId)) {
			const $icTransactions = getAllIcTransactions({
				token,
				icTransactionsStore: $icTransactionsStore,
				btcStatusesStore: $btcStatuses,
				ckBtcMinterInfoStore: $ckBtcMinterInfoStore,
				ckBtcPendingUtxosStore: $ckBtcPendingUtxosStore,
				icPendingTransactionsStore: $icPendingTransactionsStore,
				ckEthPendingTransactions: getCkEthPendingTransactions({
					token,
					icPendingTransactionsStore: $icPendingTransactionsStore
				}),
				ckBtcPendingUtxoTransactions: getCkBtcPendingUtxoTransactions({
					token,
					ckBtcPendingUtxosStore: $ckBtcPendingUtxosStore,
					ckBtcMinterInfoStore: $ckBtcMinterInfoStore
				}),
				icExtendedTransactions: getIcExtendedTransactions({
					token,
					icTransactionsStore: $icTransactionsStore,
					btcStatusesStore: $btcStatuses
				})
			});

			if (isNullish($icTransactions)) {
				return acc;
			}

			return [
				...acc,
				...($icTransactions ?? []).map((transaction) => ({
					transaction: extendIcTransaction({
						transaction,
						token,
						btcStatuses: $btcStatuses?.[tokenId] ?? undefined
					}).data,
					token,
					component: 'ic' as const
				}))
			];
		}

		if (isNetworkIdSolana(networkId)) {
			if (isNullish($solTransactions)) {
				return acc;
			}

			return [
				...acc,
				...($solTransactions[tokenId] ?? []).map(({ data: transaction }) => ({
					transaction,
					token,
					component: 'solana' as const
				}))
			];
		}

		if (isNetworkIdXRPMainnet(networkId)) {
			if (isNullish($xrpTransactions)) {
				return acc;
			}

			return [
				...acc,
				...($xrpTransactions[tokenId] ?? []).map(({ data: transaction }) => ({
					transaction,
					token,
					component: 'xrp' as const
				}))
			];
		}

		return acc;
	}, []);

	// Remove native ETH/EVM transactions that duplicate an ERC token transfer on the same network and hash.
	const duplicates = findDuplicateEthNativeTransactions(ethTransactions);

	const withoutEthDuplicates =
		duplicates.size > 0
			? allTransactions.filter((tx) => !duplicates.has(tx as EthAllTransactionUiWithCmp))
			: allTransactions;

	return dropDuplicateSolTransactions(withoutEthDuplicates);
};

/**
 * One Solana record per signature lives in the store of every token the transaction touched, and
 * the merged list keeps one row per token it moved.
 *
 * A swap is deliberately two rows, one per side, because each carries its own token's icon and
 * balance change and a user scanning for a token wants to find it on the row that names it. What
 * gets dropped is the rest: the tokens a transaction merely brushed, where a send that opened an
 * account would otherwise appear again under SOL for the rent alone.
 */
const dropDuplicateSolTransactions = (
	transactions: AllTransactionUiWithCmp[]
): AllTransactionUiWithCmp[] => {
	const groups = transactions.reduce<Map<string, AllTransactionUiWithCmp[]>>((acc, entry) => {
		if (entry.component !== 'solana') {
			return acc;
		}

		// Keyed by signature, which is what makes two rows the same transaction. The id is the
		// signature for a record this redesign derived, but a record cached before it carries a
		// per-instruction id, and grouping on that would leave its duplicates in place.
		const key = String((entry.transaction as SolTransactionUi).signature ?? entry.transaction.id);
		const group = acc.get(key);

		if (nonNullish(group)) {
			group.push(entry);
		} else {
			acc.set(key, [entry]);
		}

		return acc;
	}, new Map());

	const drop = new Set<AllTransactionUiWithCmp>();

	groups.forEach((group) => {
		if (group.length < 2) {
			return;
		}

		const [{ transaction }] = group;
		const { summary } = transaction as SolTransactionUi;

		// The tokens the transaction is about: both sides of a swap, the single side of everything
		// else. A token outside this set was only brushed, and its row would describe nothing.
		const stated = [summary?.spent, summary?.received].filter(nonNullish);

		// A transaction OISY could not reduce still moved what it moved, and it earns a row per
		// token exactly as a swap does. Without this it kept one row, arbitrarily the first, which
		// said "Interaction" over an amount belonging to whichever token happened to come first.
		//
		// The net of a token that only paid the fee is zero, so the fee alone never earns a row.
		const subjects =
			stated.length > 0
				? stated
				: ((transaction as SolTransactionUi).netChanges ?? []).filter(
						({ delta }) => delta !== ZERO
					);

		// One row per subject, matched to the token that names it. A subject the merged list has no
		// row for simply yields none.
		const kept = subjects.reduce<AllTransactionUiWithCmp[]>((acc, { tokenAddress }) => {
			const match = group.find(
				(entry) =>
					!acc.includes(entry) &&
					(isNullish(tokenAddress)
						? !isTokenSpl(entry.token)
						: isTokenSpl(entry.token) && entry.token.address === tokenAddress)
			);

			return nonNullish(match) ? [...acc, match] : acc;
		}, []);

		const survivors = kept.length > 0 ? kept : [group[0]];

		group.forEach((entry) => {
			if (!survivors.includes(entry)) {
				drop.add(entry);
			}
		});
	});

	return drop.size > 0 ? transactions.filter((entry) => !drop.has(entry)) : transactions;
};

// When using this filter function in combination with an infinite loader we need to make sure that the transactions are filtered while loading and not right before displaying them.
export const filterReceivedMicroTransactions = ({
	transactions,
	exchanges
}: {
	transactions: AllTransactionUiWithCmp[];
	exchanges: ExchangesData;
}): AllTransactionUiWithCmp[] =>
	transactions.filter((transactionUI) => {
		const { transaction } = transactionUI;
		return !(transaction.type === 'receive' && isMicroTransaction({ transactionUI, exchanges }));
	});

export const getReceivedMicroTransactions = ({
	transactions,
	exchanges
}: {
	transactions: AllTransactionUiWithCmp[];
	exchanges: ExchangesData;
}): AllTransactionUiWithCmp[] =>
	transactions.filter((transactionUI) => {
		const { transaction } = transactionUI;
		return transaction.type === 'receive' && isMicroTransaction({ transactionUI, exchanges });
	});

const isMicroTransaction = ({
	transactionUI,
	exchanges
}: {
	transactionUI: AllTransactionUiWithCmp;
	exchanges: ExchangesData;
}) => {
	const { token, transaction } = transactionUI;
	if (nonNullish(transaction.value)) {
		const exchangeRate = exchanges?.[token.id]?.usd;
		if (nonNullish(exchangeRate)) {
			const usdAmount = usdValue({
				decimals: token.decimals,
				balance: transaction.value,
				exchangeRate
			});
			return usdAmount < MICRO_TRANSACTION_USD_THRESHOLD;
		}
	}

	return false;
};

// Ranks transaction types for the same-timestamp tie-breaker in `sortTransactions`: the received
// leg of a pair sorts above the sent one; any other type keeps a stable position after them.
const sameTimestampTypeRank = (type: AnyTransactionUi['type']): number => {
	if (type === 'receive') {
		return 0;
	}

	if (type === 'send') {
		return 1;
	}

	return 2;
};

export const sortTransactions = ({
	transactionA: { timestamp: timestampA, type: typeA },
	transactionB: { timestamp: timestampB, type: typeB }
}: {
	transactionA: AnyTransactionUi;
	transactionB: AnyTransactionUi;
}): number => {
	if (nonNullish(timestampA) && nonNullish(timestampB)) {
		const bySeconds =
			Number(normalizeTimestampToSeconds(timestampB)) -
			Number(normalizeTimestampToSeconds(timestampA));

		// The two legs of one operation (a swap, or a self-transfer) share the same block timestamp
		// and tie here. Break the tie deterministically — received leg above the sent one — so these
		// pairs render consistently instead of in an arbitrary insertion order.
		return bySeconds !== 0
			? bySeconds
			: sameTimestampTypeRank(typeA) - sameTimestampTypeRank(typeB);
	}

	if (nonNullish(timestampA)) {
		return -1;
	}

	return nonNullish(timestampB) ? 1 : 0;
};

export const isTransactionsStoreInitialized = ({
	transactionsStoreData,
	tokens
}: TransactionsStoreCheckParams): boolean =>
	tokens.every(({ id }) => transactionsStoreData?.[id] !== undefined);

export const isTransactionsStoreNotInitialized = (params: TransactionsStoreCheckParams): boolean =>
	!isTransactionsStoreInitialized(params);

export const isTransactionsStoreEmpty = ({
	transactionsStoreData,
	tokens
}: TransactionsStoreCheckParams): boolean =>
	tokens.every(
		({ id }) => isNullish(transactionsStoreData?.[id]) || transactionsStoreData?.[id]?.length === 0
	);

export const areTransactionsStoresLoading = (
	transactionsStores: TransactionsStoreCheckParams[]
): boolean => {
	const { someNullish, someNotInitialized, allEmpty } = transactionsStores.reduce<{
		someNullish: boolean;
		someNotInitialized: boolean;
		allEmpty: boolean;
	}>(
		({ someNullish, someNotInitialized, allEmpty }, { transactionsStoreData, tokens }) => ({
			someNullish: someNullish || isNullish(transactionsStoreData),
			someNotInitialized:
				someNotInitialized || isTransactionsStoreNotInitialized({ transactionsStoreData, tokens }),
			allEmpty: allEmpty && isTransactionsStoreEmpty({ transactionsStoreData, tokens })
		}),
		{ someNullish: false, someNotInitialized: false, allEmpty: true }
	);

	return (someNullish || someNotInitialized) && allEmpty;
};

export const areTransactionsStoresLoaded = (
	transactionsStores: TransactionsStoreCheckParams[]
): boolean =>
	transactionsStores.length > 0 &&
	transactionsStores.every((transactionsStore) =>
		isTransactionsStoreInitialized(transactionsStore)
	);

/**
 * Drops the transfers an approved spender pulled (ICRC-2 `transfer_from`). Such a transfer debits
 * the account like a send, but the owner never picked the destination, the spender did. Swaps and
 * dApp deposits work that way, so their pool or backend accounts must not be offered as previously
 * used destinations in the send flow.
 *
 * Only IC transactions carry the information: the index exposes the spender on the transfer itself.
 * An EVM ERC-20 `transferFrom` has the same shape; `getEthKnownDestinations` leaves it out by
 * counting only the token sends the wallet signed.
 */
const excludeSpenderInitiated = (
	transactions: AnyTransactionUiWithToken[]
): AnyTransactionUiWithToken[] =>
	transactions.filter(
		(transaction) => !('transferSpender' in transaction && nonNullish(transaction.transferSpender))
	);

export const getKnownDestinations = (
	transactions: AnyTransactionUiWithToken[]
): KnownDestinations =>
	excludeSpenderInitiated(transactions).reduce<KnownDestinations>(
		(acc, { timestamp, value, to, type, token }) =>
			nonNullish(to) && type === 'send' && nonNullish(value) && value > ZERO
				? {
						...acc,
						...(Array.isArray(to) ? to : [to]).reduce(
							(innerAcc, address) => ({
								...innerAcc,
								[address]: {
									amounts: [
										...(nonNullish(acc[address]) ? acc[address].amounts : []),
										{ value, token }
									],
									timestamp:
										nonNullish(acc[address]?.timestamp) && nonNullish(timestamp)
											? Math.max(Number(acc[address].timestamp), Number(timestamp))
											: nonNullish(timestamp)
												? Number(timestamp)
												: acc[address].timestamp,
									address
								}
							}),
							{}
						)
					}
				: acc,
		{}
	);

/**
 * The transactions the wallet sent on one network, by hash.
 *
 * They are read from the history of the network's coin, where a row from the wallet is a transaction
 * the wallet signed. A token's history cannot tell: it is the transfer log the token contract writes.
 */
const getWalletSentTransactions = ({
	transactions,
	tokenById,
	ethAddress,
	networkId
}: {
	transactions: EthCertifiedTransactionsData;
	tokenById: Map<TokenId, Token>;
	ethAddress: OptionEthAddress;
	networkId: NetworkId;
}): Map<string, Transaction> =>
	Object.getOwnPropertySymbols(transactions ?? {}).reduce<Map<string, Transaction>>(
		(acc, tokenId) => {
			const token = tokenById.get(tokenId as TokenId);

			if (nonNullish(token) && token.network.id === networkId && isTokenEthereumNative(token)) {
				(transactions?.[tokenId as TokenId] ?? []).forEach(({ data: transaction }) => {
					const { hash, from } = transaction;

					if (
						nonNullish(hash) &&
						areAddressesEqual({ address1: from, address2: ethAddress, addressType: 'Eth' })
					) {
						acc.set(hash, transaction);
					}
				});
			}

			return acc;
		},
		new Map()
	);

/**
 * Whether a token transfer is a send the wallet signed: its transaction is one the wallet sent to the
 * token contract, calling `transfer` with the same recipient.
 *
 * A token contract can log a transfer from the user in a transaction someone else sent, or log an
 * extra one inside the user's own. Neither is a destination the user picked. The amount is not
 * compared: a token that takes a fee on transfer logs less than the call names.
 */
const isWalletSignedTokenSend = ({
	transaction: { hash, to },
	token,
	walletSentTransactions
}: {
	transaction: Transaction;
	token: Token;
	walletSentTransactions: Map<string, Transaction>;
}): boolean => {
	if (!isTokenErcFungible(token) || isNullish(hash)) {
		return false;
	}

	const walletSentTransaction = walletSentTransactions.get(hash);

	return (
		nonNullish(walletSentTransaction) &&
		areAddressesEqual({
			address1: walletSentTransaction.to,
			address2: token.address,
			addressType: 'Eth'
		}) &&
		areAddressesEqual({
			address1: decodeErc20TransferRecipient(walletSentTransaction.data),
			address2: to,
			addressType: 'Eth'
		})
	);
};

/**
 * The known destinations of the loaded Ethereum and EVM transactions on one network.
 *
 * Only sends of the network's coin and of fungible tokens count, not NFT transfers: collections
 * are added to the wallet without the user picking them, and a collection's contract writes its
 * own transfer history, so it can list a transfer from the user that the user never made.
 *
 * Sends of the network's coin count as they are. A token send counts only when the wallet signed it
 * (see `isWalletSignedTokenSend`), so neither a token contract nor a spender the user approved can
 * make an address look used before. A token send whose transaction is not in the loaded coin
 * history does not count either, until that history is loaded.
 *
 * Without the ckETH minter info, which tells the minter's own transfers apart, the history is not
 * read, and every destination counts as unknown.
 */
export const getEthKnownDestinations = ({
	transactions,
	ckMinterInfo,
	ethAddress,
	tokens,
	networkId
}: {
	transactions: EthCertifiedTransactionsData;
	ckMinterInfo: OptionCertifiedMinterInfo;
	ethAddress: OptionEthAddress;
	tokens: Token[];
	networkId: NetworkId;
}): KnownDestinations => {
	const ckMinterInfoAddresses = toCkMinterInfoAddresses(ckMinterInfo);

	if (ckMinterInfoAddresses.length === 0) {
		return {};
	}

	const tokenById = new Map(tokens.map((token) => [token.id, token]));

	const walletSentTransactions = getWalletSentTransactions({
		transactions,
		tokenById,
		ethAddress,
		networkId
	});

	const mappedTransactions: AnyTransactionUiWithToken[] = [];
	Object.getOwnPropertySymbols(transactions ?? {}).forEach((tokenId) => {
		const token = tokenById.get(tokenId as TokenId);

		if (nonNullish(token) && token.network.id === networkId && isTokenFungible(token)) {
			(transactions?.[tokenId as TokenId] ?? []).forEach(({ data: transaction }) => {
				if (
					!isTokenEthereumNative(token) &&
					!isWalletSignedTokenSend({ transaction, token, walletSentTransactions })
				) {
					return;
				}

				mappedTransactions.push({
					...mapEthTransactionUi({
						transaction,
						ckMinterInfoAddresses,
						ethAddress
					}),
					token
				});
			});
		}
	});

	return getKnownDestinations(mappedTransactions);
};

export const hasNnsGovernedHistory = (token: Token): boolean =>
	isTokenIc(token) &&
	nonNullish(token.indexCanisterId) &&
	NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS.get(token.ledgerCanisterId) === token.indexCanisterId;

// The history comes from where the token's ledger says: the DIP20 token canister itself, or the
// Index canister the ICRC Ledger canister names. Whoever controls that ledger can move the token
// anyway, so trusting that history for sends of the same token adds nothing.
const hasLedgerNamedHistory = ({
	token,
	ledgerIndexes
}: {
	token: Token;
	ledgerIndexes: IcrcLedgerIndexStoreData;
}): boolean =>
	isTokenDip20(token) ||
	(isTokenIcrc(token) &&
		nonNullish(token.indexCanisterId) &&
		ledgerIndexes[token.ledgerCanisterId] === token.indexCanisterId);

/**
 * The known destinations of the loaded IC transactions that count for a send of the given token.
 *
 * ICP keeps its own history: an ICP send does not make an address known for a send of another
 * token, nor the other way round. Among the other tokens, the history of a ck or SNS token OISY
 * lists counts for all of them, with the ledger and index OISY lists for it. The history of any
 * other token counts only for sends of that token, and only when it comes from where its ledger
 * says; otherwise whoever controls the index could list a send the user never made. In every case
 * only certified transactions count, the ones a subnet as a whole answered for, never a single node.
 */
export const getIcKnownDestinations = ({
	transactions,
	tokens,
	token: sendToken,
	identity,
	ledgerIndexes
}: {
	transactions: IcCertifiedTransactionsData;
	tokens: Token[];
	token: Token;
	identity: NullishIdentity;
	ledgerIndexes: IcrcLedgerIndexStoreData;
}): KnownDestinations => {
	const isIcpToken = isTokenIcp(sendToken);
	const { [ICP_TOKEN_ID]: icpTransactions, ...icCkTransactionsStore } = transactions ?? {};
	const icpTransactionsStore = { [ICP_TOKEN_ID]: icpTransactions ?? [] };

	const tokenById = new Map(tokens.map((token) => [token.id, token]));

	// A mint sends its ICP to the CMC's deposit account for the user. ICP sent
	// there any other way carries no mint memo, is never minted, and cannot be
	// recovered through OISY, so the account is never offered as, or counted as,
	// a familiar destination.
	const cyclesMintDepositAccountIdentifier = nonNullish(identity)
		? getCmcDepositAccountIdentifier(identity.getPrincipal()).toLowerCase()
		: undefined;

	const mappedTransactions: AnyTransactionUiWithToken[] = [];

	Object.getOwnPropertySymbols(isIcpToken ? icpTransactionsStore : icCkTransactionsStore).forEach(
		(tokenId) => {
			const token = tokenById.get(tokenId as TokenId);

			if (
				nonNullish(token) &&
				(isIcpToken ||
					hasNnsGovernedHistory(token) ||
					(token.id === sendToken.id && hasLedgerNamedHistory({ token, ledgerIndexes })))
			) {
				(transactions?.[tokenId as TokenId] ?? []).forEach(({ data, certified }) => {
					if (!certified) {
						return;
					}

					if (
						nonNullish(cyclesMintDepositAccountIdentifier) &&
						data.to?.toLowerCase() === cyclesMintDepositAccountIdentifier
					) {
						return;
					}

					// A canister top-up pays into the CMC's deposit account for that canister,
					// which differs per canister, so it is told by its memo, as its label
					// records. ICP sent there without the memo is never topped up.
					if (data.typeLabel === 'transaction.label.top_up') {
						return;
					}

					mappedTransactions.push({
						...data,
						token
					});
				});
			}
		}
	);

	return getKnownDestinations(mappedTransactions);
};

/**
 * Finds the oldest of a list of transactions.
 *
 * A transaction store is assembled from several sources at once: a page the wallet worker
 * delivers, the local cache, and the pages loaded on demand as the user scrolls. Nothing keeps
 * the result sorted, so the last entry is not necessarily the oldest one. Callers page from
 * whatever this returns, and a cursor that is not the oldest asks again for history the store
 * already holds, which leaves everything behind it out of reach.
 *
 * @param transactions - The list of transactions to search through.
 * @returns The oldest transaction, by the same ordering the lists render with, or undefined when
 *   there is none.
 */
export const findOldestTransaction = <T extends IcTransactionUi | SolTransactionUi>(
	transactions: T[]
): T | undefined =>
	// One pass rather than a sorted copy: this runs on every page of every chain, and the lists it
	// walks are the whole loaded history. Taking the entry that would sort last, ties included,
	// keeps it identical to sorting.
	transactions.reduce<T | undefined>(
		(oldest, transaction) =>
			isNullish(oldest) ||
			sortTransactions({ transactionA: transaction, transactionB: oldest }) >= 0
				? transaction
				: oldest,
		undefined
	);
