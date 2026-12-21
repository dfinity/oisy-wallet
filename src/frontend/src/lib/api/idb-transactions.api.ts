import { browser } from '$app/environment';
import type { BtcCertifiedTransactionsData } from '$btc/stores/btc-transactions.store';
import type { BtcTransactionUi } from '$btc/types/btc';
import { BTC_MAINNET_NETWORK_SYMBOL } from '$env/networks/networks.btc.env';
import { ETHEREUM_NETWORK_SYMBOL } from '$env/networks/networks.eth.env';
import { ICP_NETWORK_SYMBOL } from '$env/networks/networks.icp.env';
import { SOLANA_MAINNET_NETWORK_SYMBOL } from '$env/networks/networks.sol.env';
import type { EthCertifiedTransactionsData } from '$eth/stores/eth-transactions.store';
import type { IcCertifiedTransactionsData } from '$icp/stores/ic-transactions.store';
import type { IcTransactionUi } from '$icp/types/ic-transaction';
import type {
	GetIdbTransactionsParams,
	IdbTransactionsStoreData,
	SetIdbTransactionsParams
} from '$lib/types/idb-transactions';
import type { Transaction } from '$lib/types/transaction';
import type { SolCertifiedTransactionsData } from '$sol/stores/sol-transactions.store';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import { isNullish, nonNullish } from '@dfinity/utils';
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
// Versioned whenever the ICP top-up label changes: records cached before carry an older label, or
// none and not the memo it is read from, so every IC cache starts over once. v2 brought the label,
// v3 renamed it `transaction.label.top_up`. The old databases go at the next sign-out, with every
// other `oisy-` database (`deleteIdbAllOisyRelated`).
const idbIcTransactionsStore = idbTransactionsStore(`${ICP_NETWORK_SYMBOL.toLowerCase()}-v3`);
const idbSolTransactionsStore = idbTransactionsStore(SOLANA_MAINNET_NETWORK_SYMBOL.toLowerCase());

const toKey = ({ principal, tokenId, networkId }: GetIdbTransactionsParams): IDBValidKey[] => [
	principal.toText(),
	`${tokenId.description}`,
	`${networkId.description}`
];

export const setIdbTransactionsStore = async <T extends IdbTransactionsStoreData>({
	identity,
	tokens,
	transactionsStoreData,
	idbTransactionsStore
}: SetIdbTransactionsParams<T> & { idbTransactionsStore: UseStore }) => {
	if (isNullish(identity)) {
		return;
	}

	if (isNullish(transactionsStoreData)) {
		return;
	}

	// We don't necessarily need this function to work, it is just a cache-saving service. Useful but not critical. We can ignore errors.
	await Promise.allSettled(
		tokens.map(async ({ id: tokenId, network: { id: networkId } }) => {
			const transactions = transactionsStoreData[tokenId];

			if (isNullish(transactions)) {
				return;
			}

			const key: IDBValidKey[] = toKey({ principal: identity.getPrincipal(), tokenId, networkId });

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

export const setIdbIcTransactions = (
	params: SetIdbTransactionsParams<IcCertifiedTransactionsData>
): Promise<void> =>
	setIdbTransactionsStore({ ...params, idbTransactionsStore: idbIcTransactionsStore });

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
	params: GetIdbTransactionsParams
): Promise<IcTransactionUi[] | undefined> => get(toKey(params), idbIcTransactionsStore);

export const getIdbSolTransactions = (
	params: GetIdbTransactionsParams
): Promise<SolTransactionUi[] | undefined> => get(toKey(params), idbSolTransactionsStore);

export const clearIdbBtcTransactions = (): Promise<void> => clear(idbBtcTransactionsStore);

export const clearIdbEthTransactions = (): Promise<void> => clear(idbEthTransactionsStore);

export const clearIdbIcTransactions = (): Promise<void> => clear(idbIcTransactionsStore);

export const clearIdbSolTransactions = (): Promise<void> => clear(idbSolTransactionsStore);
