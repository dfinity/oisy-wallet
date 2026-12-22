import { browser } from '$app/environment';
import type { BtcCertifiedTransactionsData } from '$btc/stores/btc-transactions.store';
import type { BtcTransactionUi } from '$btc/types/btc';
import { BTC_MAINNET_NETWORK_SYMBOL } from '$env/networks/networks.btc.env';
import { ETHEREUM_NETWORK_SYMBOL } from '$env/networks/networks.eth.env';
import { ICP_NETWORK_SYMBOL } from '$env/networks/networks.icp.env';
import { SOLANA_MAINNET_NETWORK_SYMBOL } from '$env/networks/networks.sol.env';
import type { EthCertifiedTransactionsData } from '$eth/stores/eth-transactions.store';
import type {
	IcCertifiedTransaction,
	IcCertifiedTransactionsData
} from '$icp/stores/ic-transactions.store';
import type { IcToken } from '$icp/types/ic-token';
import type { IcTransactionUi } from '$icp/types/ic-transaction';
import { isTokenIc } from '$icp/utils/icrc.utils';
import type {
	GetIdbIcTransactionsParams,
	GetIdbTransactionsParams,
	IdbTransactionsStoreData,
	SetIdbTransactionsParams
} from '$lib/types/idb-transactions';
import type { Token } from '$lib/types/token';
import type { Transaction } from '$lib/types/transaction';
import type { SolCertifiedTransactionsData } from '$sol/stores/sol-transactions.store';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { Principal } from '@icp-sdk/core/principal';
import { clear, createStore, get, set as idbSet, type UseStore } from 'idb-keyval';

// There is no IndexedDB in SSG. Since this initialization occurs at the module's root, SvelteKit would encounter an error during the dapp bundling process, specifically a "ReferenceError [Error]: indexedDB is not defined". Therefore, the object for bundling on NodeJS side.
const idbTransactionsStore = (key: string): UseStore =>
	browser
		? createStore(`oisy-${key}-transactions`, `${key}-transactions`)
		: ({} as unknown as UseStore);

const idbBtcTransactionsStore = idbTransactionsStore(BTC_MAINNET_NETWORK_SYMBOL.toLowerCase());
// Versioned once the backend copy of the history holds only transactions that succeeded: records
// cached before can include failed ones, so every ETH cache starts over once and refills from that
// copy and the explorer. The old database goes at the next sign-out, with every other `oisy-`
// database (`deleteIdbAllOisyRelated`).
const idbEthTransactionsStore = idbTransactionsStore(`${ETHEREUM_NETWORK_SYMBOL.toLowerCase()}-v2`);
// Versioned whenever records cached before can no longer be read as they are, so every IC cache
// starts over once. v2 brought the ICP top-up label (records before carry none and not the memo it
// is read from), v3 renamed it `transaction.label.top_up`, v4 keys each history by the Ledger and
// Index canister it was loaded from instead of the token symbol, so no record saved under a symbol
// is read again. v5 holds only records a certified answer confirmed, so every record is read back
// as certified; records saved before can include rows only a single node stated. The old databases
// go at the next sign-out, with every other `oisy-` database (`deleteIdbAllOisyRelated`).
const idbIcTransactionsStore = idbTransactionsStore(`${ICP_NETWORK_SYMBOL.toLowerCase()}-v5`);
const idbSolTransactionsStore = idbTransactionsStore(SOLANA_MAINNET_NETWORK_SYMBOL.toLowerCase());

const toKey = ({ principal, tokenId, networkId }: GetIdbTransactionsParams): IDBValidKey[] => [
	principal.toText(),
	`${tokenId.description}`,
	`${networkId.description}`
];

// An IC history belongs to the canister it is read from, not to the token's symbol: its Index
// canister, or the Ledger alone for a token that has none. A token whose Index canister changes, or
// another token with the same symbol, then never gets rows loaded from another canister.
const toIcKey = ({
	principal,
	ledgerCanisterId,
	indexCanisterId,
	networkId
}: GetIdbIcTransactionsParams): IDBValidKey[] => [
	principal.toText(),
	ledgerCanisterId,
	...(nonNullish(indexCanisterId) ? [indexCanisterId] : []),
	`${networkId.description}`
];

interface IdbTransactionsKeyParams<Tk extends Token> {
	principal: Principal;
	token: Tk;
}

const toTokenKey = ({
	principal,
	token: {
		id: tokenId,
		network: { id: networkId }
	}
}: IdbTransactionsKeyParams<Token>): IDBValidKey[] => toKey({ principal, tokenId, networkId });

const toIcTokenKey = ({
	principal,
	token: {
		ledgerCanisterId,
		indexCanisterId,
		network: { id: networkId }
	}
}: IdbTransactionsKeyParams<IcToken>): IDBValidKey[] =>
	toIcKey({ principal, ledgerCanisterId, indexCanisterId, networkId });

export const setIdbTransactionsStore = async <
	T extends IdbTransactionsStoreData,
	Tk extends Token = Token
>({
	identity,
	tokens,
	transactionsStoreData,
	idbTransactionsStore,
	toTokenKey: toStoreKey = toTokenKey
}: Omit<SetIdbTransactionsParams<T>, 'tokens'> & {
	tokens: Tk[];
	idbTransactionsStore: UseStore;
	toTokenKey?: (params: IdbTransactionsKeyParams<Tk>) => IDBValidKey[];
}) => {
	if (isNullish(identity)) {
		return;
	}

	if (isNullish(transactionsStoreData)) {
		return;
	}

	// We don't necessarily need this function to work, it is just a cache-saving service. Useful but not critical. We can ignore errors.
	await Promise.allSettled(
		tokens.map(async (token) => {
			const transactions = transactionsStoreData[token.id];

			if (isNullish(transactions)) {
				return;
			}

			const key: IDBValidKey[] = toStoreKey({ principal: identity.getPrincipal(), token });

			await idbSet(
				key,
				transactions.map((transaction) => ('data' in transaction ? transaction.data : transaction)),
				idbTransactionsStore
			);
		})
	);
};

export const setIdbBtcTransactions = (
	params: SetIdbTransactionsParams<BtcCertifiedTransactionsData>
): Promise<void> =>
	setIdbTransactionsStore({ ...params, idbTransactionsStore: idbBtcTransactionsStore });

export const setIdbEthTransactions = (
	params: SetIdbTransactionsParams<EthCertifiedTransactionsData>
): Promise<void> =>
	setIdbTransactionsStore({ ...params, idbTransactionsStore: idbEthTransactionsStore });

/**
 * The history after a reload goes on below the oldest saved transaction, so the saved ones must not
 * skip a page whose certified answer is missing: they stop at the first transaction not certified
 * below a certified one. The ones at the top not certified yet are left out, as the worker loads the
 * newest page again after a reload.
 */
const toCertifiedRange = (transactions: IcCertifiedTransaction[]): IcCertifiedTransaction[] => {
	const start = transactions.findIndex(({ certified }) => certified);

	if (start === -1) {
		return [];
	}

	const end = transactions.findIndex(({ certified }, index) => index > start && !certified);

	return transactions.slice(start, end === -1 ? undefined : end);
};

export const setIdbIcTransactions = ({
	tokens,
	transactionsStoreData,
	...params
}: SetIdbTransactionsParams<IcCertifiedTransactionsData>): Promise<void> => {
	const icTokens = tokens.filter(isTokenIc);

	return setIdbTransactionsStore({
		...params,
		tokens: icTokens,
		transactionsStoreData: nonNullish(transactionsStoreData)
			? icTokens.reduce<NonNullable<IcCertifiedTransactionsData>>((acc, { id }) => {
					const transactions = transactionsStoreData[id];

					return {
						...acc,
						[id]: nonNullish(transactions) ? toCertifiedRange(transactions) : transactions
					};
				}, {})
			: transactionsStoreData,
		idbTransactionsStore: idbIcTransactionsStore,
		toTokenKey: toIcTokenKey
	});
};

export const setIdbSolTransactions = (
	params: SetIdbTransactionsParams<SolCertifiedTransactionsData>
): Promise<void> =>
	setIdbTransactionsStore({ ...params, idbTransactionsStore: idbSolTransactionsStore });

export const getIdbBtcTransactions = (
	params: GetIdbTransactionsParams
): Promise<BtcTransactionUi[] | undefined> => get(toKey(params), idbBtcTransactionsStore);

// Only the session that sent a transaction waits for its receipt. A pending row restored after a
// reload has nothing to resolve it, and the history leaves out a transaction that reverted, so it
// would stay pending. It is left out instead: a send shows again once it is mined and listed.
// A row the send flow added carries a `pendingTimestamp` until the explorer's row replaces it,
// whatever block number the provider gave it: none, 0 for a missing one, or the block it was
// already mined in. Block 0 is the genesis block and holds no user transaction.
export const getIdbEthTransactions = async (
	params: GetIdbTransactionsParams
): Promise<Transaction[] | undefined> =>
	(await get<Transaction[]>(toKey(params), idbEthTransactionsStore))?.filter(
		({ blockNumber, pendingTimestamp }) =>
			isNullish(pendingTimestamp) && nonNullish(blockNumber) && blockNumber > 0
	);

export const getIdbIcTransactions = (
	params: GetIdbIcTransactionsParams
): Promise<IcTransactionUi[] | undefined> => get(toIcKey(params), idbIcTransactionsStore);

export const getIdbSolTransactions = (
	params: GetIdbTransactionsParams
): Promise<SolTransactionUi[] | undefined> => get(toKey(params), idbSolTransactionsStore);

export const clearIdbBtcTransactions = (): Promise<void> => clear(idbBtcTransactionsStore);

export const clearIdbEthTransactions = (): Promise<void> => clear(idbEthTransactionsStore);

export const clearIdbIcTransactions = (): Promise<void> => clear(idbIcTransactionsStore);

export const clearIdbSolTransactions = (): Promise<void> => clear(idbSolTransactionsStore);
