import type { Event } from '$declarations/xtc_ledger/xtc_ledger.did';
import type { Dip20TransactionWithId } from '$icp/types/api';
import type { icpTransactionTypes } from '$lib/schema/transaction.schema';
import type { TransactionId, TransactionType } from '$lib/types/transaction';
import type { IcpIndexDid } from '@icp-sdk/canisters/ledger/icp';
import type { IcrcIndexDid } from '@icp-sdk/canisters/ledger/icrc';

export interface IcTransactionAddOnsInfo {
	transferToSelf?: 'send' | 'receive';
}

export type IcpTransaction = {
	transaction: IcpIndexDid.Transaction & IcTransactionAddOnsInfo;
} & Pick<IcpIndexDid.TransactionWithId, 'id'>;
export type IcrcTransaction = {
	transaction: IcrcIndexDid.Transaction & IcTransactionAddOnsInfo;
} & Pick<IcrcIndexDid.TransactionWithId, 'id'>;
export type Dip20Transaction = { transaction: Event & IcTransactionAddOnsInfo } & Pick<
	Dip20TransactionWithId,
	'id'
>;

export type IcTransaction = IcpTransaction | IcrcTransaction;

export type IcTransactionType = Extract<
	TransactionType,
	(typeof icpTransactionTypes.options)[number]
>;

export type IcTransactionIdText = string;

export type IcTransactionStatus = 'executed' | 'pending' | 'reimbursed' | 'failed';

export interface IcTransactionUi {
	id: TransactionId;
	type: IcTransactionType;
	// e.g. BTC Received
	typeLabel?: string;
	fee?: bigint;
	from?: string;
	// e.g. From: BTC Network
	fromLabel?: string;
	fromExplorerUrl?: string;
	to?: string;
	// e.g. To: BTC Network
	toLabel?: string;
	toExplorerUrl?: string;
	incoming?: boolean;
	value?: bigint;
	timestamp?: bigint;
	status: IcTransactionStatus;
	txExplorerUrl?: string;
	// The transaction on the twin network behind a conversion, e.g. the Solana transaction that
	// swept a deposit the ckSOL minter converted.
	twinTransaction?: { id: string; explorerUrl?: string };
	tokenId?: bigint;
	approveSpender?: string;
	approveSpenderExplorerUrl?: string;
	approveExpiresAt?: bigint;
	// Set when the transfer was pulled by an approved spender (ICRC-2 `transfer_from`) instead of
	// being initiated by the account owner.
	transferSpender?: string;
	// Set when the burn was made by an approved spender (e.g. the cycles ledger's `withdraw_from`)
	// instead of by the account owner.
	burnSpender?: string;
}
