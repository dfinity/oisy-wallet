import type { Transaction } from '$lib/types/transaction';

// https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-normal-transactions-by-address
export interface EtherscanProviderTransaction {
	blockNumber: string;
	timeStamp: string;
	hash: string;
	nonce: string;
	blockHash: string;
	transactionIndex: string;
	from: string;
	to: string;
	value: string;
	gas: string;
	gasPrice: string;
	isError: string;
	txreceipt_status: string;
	input: string;
	contractAddress: string;
	cumulativeGasUsed: string;
	gasUsed: string;
	confirmations: string;
	methodId: string;
	functionName: string;
}

// https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-internal-transactions-by-address
export interface EtherscanProviderInternalTransaction {
	blockNumber: string;
	timeStamp: string;
	hash: string;
	from: string;
	to: string;
	value: string;
	contractAddress: string;
	input: string;
	type: string;
	gas: string;
	gasUsed: string;
	traceId: string;
	isError: string;
	errCode: string;
}

// https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-erc20-token-transfer-events-by-address
export interface EtherscanProviderTokenTransferTransaction {
	blockNumber: string;
	timeStamp: string;
	hash: string;
	nonce: string;
	blockHash: string;
	from: string;
	contractAddress: string;
	to: string;
	value: string;
	tokenName: string;
	tokenSymbol: string;
	tokenDecimal: string;
	transactionIndex: string;
	gas: string;
	gasPrice: string;
	gasUsed: string;
	cumulativeGasUsed: string;
	input: string;
	confirmations: string;
}

// https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-erc721-token-transfer-events-by-address
export interface EtherscanProviderErc721TokenTransferTransaction {
	blockNumber: string;
	timeStamp: string;
	hash: string;
	nonce: string;
	blockHash: string;
	from: string;
	contractAddress: string;
	to: string;
	tokenID: string;
	tokenName: string;
	tokenSymbol: string;
	tokenDecimal: string;
	transactionIndex: string;
	gas: string;
	gasPrice: string;
	gasUsed: string;
	cumulativeGasUsed: string;
	input: string;
	confirmations: string;
}

// https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-erc1155-token-transfer-events-by-address
export interface EtherscanProviderErc1155TokenTransferTransaction {
	blockNumber: string;
	timeStamp: string;
	hash: string;
	nonce: string;
	blockHash: string;
	from: string;
	contractAddress: string;
	to: string;
	tokenID: string;
	tokenValue: string;
	tokenName: string;
	tokenSymbol: string;
	transactionIndex: string;
	gas: string;
	gasPrice: string;
	gasUsed: string;
	cumulativeGasUsed: string;
	input: string;
	confirmations: string;
}

// The two lists Etherscan keeps of an address's native history, named by the action that reads each:
// the transactions the address sent or received, and the transfers contracts made to or from it.
export type EtherscanHistoryAction = 'txlist' | 'txlistinternal';

/**
 * Where the native history read from Etherscan resumes. It is owned by the pager: pass back the
 * cursor of a page to get the next one, never one rebuilt from what a store holds.
 */
export interface EtherscanHistoryCursor {
	// For each list still being read, the highest block its next request asks for. Every row the list
	// holds above that block has been read. A list that came back with no rows is left out.
	endBlocks: Partial<Record<EtherscanHistoryAction, number>>;
	// Rows already read but not returned yet, because they are not above the cut.
	pending: Transaction[];
}

export interface EtherscanHistoryPage {
	// Newest first.
	transactions: Transaction[];
	// Absent once both lists have been read to their end: there is no next page.
	cursor?: EtherscanHistoryCursor;
	// The newest block either list answered with, failed rows included. Absent when neither answered
	// with a row.
	newestBlock?: number;
}
