import { ICP_EXPLORER_URL } from '$env/explorers.env';
import type { LedgerCanisterIdText } from '$icp/types/canister';
import type {
	IcTransactionType,
	IcTransactionUi,
	IcrcTransaction
} from '$icp/types/ic-transaction';
import { getIcrcAccount } from '$icp/utils/icrc-account.utils';
import type { NullishIdentity } from '$lib/types/identity';
import {
	fromNullable,
	fromNullishNullable,
	isNullish,
	jsonReplacer,
	nonNullish
} from '@dfinity/utils';
import {
	encodeIcrcAccount,
	fromCandidAccount,
	type IcrcIndexDid
} from '@icp-sdk/canisters/ledger/icrc';

// The dashboard reads the block from the ledger and its archives, so this page exists for every
// ledger that serves ICRC-3 blocks, not only for the tokens the dashboard lists.
export const icrcTxExplorerUrl = ({
	ledgerCanisterId,
	blockIndex
}: {
	ledgerCanisterId: LedgerCanisterIdText;
	blockIndex: bigint | string;
}): string => `${ICP_EXPLORER_URL}/tokens/${ledgerCanisterId}/tx/${blockIndex}`;

// The account page reads the balance from the ledger, so it serves every ICRC ledger; it takes the
// ICRC-1 text form of the account, with or without a subaccount.
export const icrcAccountExplorerUrl = ({
	ledgerCanisterId,
	account
}: {
	ledgerCanisterId: LedgerCanisterIdText;
	account: string;
}): string => `${ICP_EXPLORER_URL}/tokens/${ledgerCanisterId}/account/${account}`;

export const mapTransactionIcrcToSelf = (tx: IcrcIndexDid.TransactionWithId): IcrcTransaction[] => {
	const { transaction, id } = tx;
	const { transfer: t } = transaction;

	const transfer = fromNullable(t);

	if (isNullish(transfer)) {
		return [
			{
				id,
				transaction
			}
		];
	}

	const { from, to } = transfer;

	const isSelfTransaction =
		encodeIcrcAccount(fromCandidAccount(from)).toLowerCase() ===
		encodeIcrcAccount(fromCandidAccount(to)).toLowerCase();

	return [
		{
			id,
			transaction: {
				...transaction,
				transferToSelf: 'send'
			}
		},
		...(isSelfTransaction
			? [
					{
						id,
						transaction: {
							...transaction,
							transferToSelf: 'receive' as const
						}
					}
				]
			: [])
	];
};

export const mapIcrcTransaction = ({
	transaction: { transaction, id },
	identity
}: {
	transaction: IcrcTransaction;
	identity: NullishIdentity;
}): IcTransactionUi => {
	const { timestamp, approve, burn, mint, transfer, transferToSelf } = transaction;

	const data =
		fromNullable(approve) ?? fromNullable(burn) ?? fromNullable(mint) ?? fromNullable(transfer);

	if (isNullish(data)) {
		throw new Error(`Unknown transaction type ${JSON.stringify(transaction, jsonReplacer)}`);
	}

	const accountIdentifier = nonNullish(identity)
		? encodeIcrcAccount(getIcrcAccount(identity.getPrincipal()))
		: undefined;

	const mapFrom = (from: string): Pick<IcTransactionUi, 'from' | 'incoming'> => ({
		from,
		incoming:
			from?.toLowerCase() !== accountIdentifier?.toLowerCase() || transferToSelf === 'receive'
	});

	const isApprove = nonNullish(fromNullable(approve));
	const isMint = nonNullish(fromNullable(mint));

	const source: Pick<IcTransactionUi, 'from' | 'incoming'> = {
		...('from' in data
			? mapFrom(encodeIcrcAccount(fromCandidAccount(data.from)))
			: isMint
				? { incoming: true }
				: {})
	};

	const type: IcTransactionType = nonNullish(fromNullable(approve))
		? 'approve'
		: nonNullish(fromNullable(burn))
			? 'burn'
			: isMint
				? 'mint'
				: source.incoming === false
					? 'send'
					: 'receive';

	const approveFee = fromNullishNullable(fromNullable(approve)?.fee);
	const transferFee = fromNullishNullable(fromNullable(transfer)?.fee);

	const value = data?.amount;
	const fee = isApprove ? approveFee : transferFee;

	const approveData = fromNullable(approve);
	const approveSpender = nonNullish(approveData)
		? encodeIcrcAccount(fromCandidAccount(approveData.spender))
		: undefined;

	const approveExpiresAt = fromNullishNullable(approveData?.expires_at);

	// An ICRC-2 `transfer_from` is indexed as a plain transfer with the spender attached. The
	// account owner did not pick the destination in that case, the spender did.
	const transferSpenderAccount = fromNullishNullable(fromNullable(transfer)?.spender);
	const transferSpender = nonNullish(transferSpenderAccount)
		? encodeIcrcAccount(fromCandidAccount(transferSpenderAccount))
		: undefined;

	// A burn can be made by an approved spender too, which then also picks its memo: on the
	// cycles ledger, the canister a `withdraw_from` deposits into.
	const burnSpenderAccount = fromNullishNullable(fromNullable(burn)?.spender);
	const burnSpender = nonNullish(burnSpenderAccount)
		? encodeIcrcAccount(fromCandidAccount(burnSpenderAccount))
		: undefined;

	return {
		id: `${id.toString()}${transferToSelf === 'receive' ? '-self' : ''}`,
		type,
		...source,
		to: 'to' in data ? encodeIcrcAccount(fromCandidAccount(data.to)) : undefined,
		...(nonNullish(value) && { value }),
		...(nonNullish(fee) && { fee }),
		timestamp,
		status: 'executed',
		...(nonNullish(approveSpender) && { approveSpender }),
		...(nonNullish(approveExpiresAt) && { approveExpiresAt }),
		...(nonNullish(transferSpender) && { transferSpender }),
		...(nonNullish(burnSpender) && { burnSpender })
	};
};
