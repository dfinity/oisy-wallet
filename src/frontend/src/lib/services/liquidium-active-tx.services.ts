import { BTC_TXID_REGEX } from '$btc/constants/btc.constants';
import type { ActiveUserTransaction } from '$declarations/backend/backend.did';
import { ETHEREUM_NETWORK, ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { infuraProviders } from '$eth/providers/infura.providers';
import type { OptionEthAddress } from '$eth/types/address';
import { liquidiumClient } from '$lib/api/liquidium.api';
import { LIQUIDIUM_REPAY_TXID_GRACE_OBSERVATIONS } from '$lib/constants/liquidium.constants';
import {
	applyActiveUserTransactionPollUpdate,
	deleteActiveUserTransaction,
	isBtcTransactionNeverLanded,
	isTransactionNeverLanded,
	reloadActiveUserTransaction
} from '$lib/services/active-user-transactions.services';
import { readEvmSourceTxOutcome } from '$lib/services/evm-source-tx.services';
import { i18n } from '$lib/stores/i18n.store';
import {
	LIQUIDIUM_EXTERNAL_REF_KEYS,
	type LiquidiumExternalRefKey
} from '$lib/types/liquidium-active-tx';
import { advanceStatus } from '$lib/utils/active-user-transactions.utils';
import { toCkSolBlockhashSlot } from '$lib/utils/chain-fusion-swap-active-tx.utils';
import { consoleError } from '$lib/utils/console.utils';
import {
	liquidiumActivityToStatus,
	toLiquidiumExternalRefsMap
} from '$lib/utils/liquidium-active-tx.utils';
import { readSolSourceTxOutcome } from '$sol/services/sol-source-tx.services';
import { SolanaNetworks } from '$sol/types/network';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import {
	ActivityFilter,
	Asset,
	Chain,
	type Activity,
	type LiquidiumClient
} from '@liquidium/client';
import { isHexString } from 'ethers/utils';
import { get } from 'svelte/store';

/**
 * How many consecutive ticks each repay row has been seen without its txid and unwritten. The repay
 * renews its row while the broadcast is pending, so the count only runs once nobody is working on
 * it. In memory, like `cycles-mint-active-tx.services`: a refresh restarts the count, which only
 * ever delays the cleanup.
 */
const repayTxidObservations = new Map<string, { updatedAtNs: bigint; count: number }>();

// Test seam — module-level state would otherwise leak between cases.
export const resetLiquidiumRepayTxidObservations = (): void => {
	repayTxidObservations.clear();
};

const recordRepayTxidObservation = ({ id, updated_at_ns }: ActiveUserTransaction): number => {
	const previous = repayTxidObservations.get(id);

	const count =
		nonNullish(previous) && previous.updatedAtNs === updated_at_ns ? previous.count + 1 : 1;

	repayTxidObservations.set(id, { updatedAtNs: updated_at_ns, count });

	return count;
};

// A repay records its row before the broadcast and adds the txid after it (see
// `executeLiquidiumRepay`). Nothing can poll a row without one, and it would lower the repay max
// for good, so once it has gone unwritten for the grace period it is deleted, as the repay deletes
// the row of a broadcast that failed.
const dropRepayWithoutTxid = async ({
	tx,
	identity
}: {
	tx: ActiveUserTransaction;
	identity: Identity;
}): Promise<void> => {
	if (recordRepayTxidObservation(tx) < LIQUIDIUM_REPAY_TXID_GRACE_OBSERVATIONS) {
		return;
	}

	// This tab's copy can be stale: a txid write whose response was lost, or a write made from
	// another tab (the txid, or a lease renewal of a broadcast still pending there), never reached
	// it. The backend's row decides, read right before the delete. Either write keeps the row, and
	// the store now holds the backend's copy for the next tick to count from. A failed read or
	// delete is retried on the next tick.
	const current = await reloadActiveUserTransaction({ identity, id: tx.id });

	if (
		nonNullish(current) &&
		(current.updated_at_ns > tx.updated_at_ns ||
			nonNullish(
				toLiquidiumExternalRefsMap(current.external_refs)[LIQUIDIUM_EXTERNAL_REF_KEYS.TXID]
			))
	) {
		repayTxidObservations.delete(tx.id);
		return;
	}

	await deleteActiveUserTransaction({ identity, id: tx.id });

	repayTxidObservations.delete(tx.id);
};

// Bridges `0x`/case differences between oisy's broadcast hash and the SDK's txid.
const normalizeTxid = (value: string): string => value.toLowerCase().replace(/^0x/, '');

// Outflows (borrow/withdraw) correlate by the receipt `id` (txid may come late); inflows
// (supply) by the unique on-chain txid.
const resolveLiquidiumActivity = async ({
	client,
	profileId,
	txid,
	outflowId
}: {
	client: LiquidiumClient;
	profileId: string;
	txid?: string;
	outflowId?: string;
}): Promise<Activity | undefined> => {
	if (nonNullish(outflowId)) {
		const response = await client.activities.getStatus({ id: outflowId, profileId });
		return response.found ? response.activity : undefined;
	}

	if (nonNullish(txid)) {
		const target = normalizeTxid(txid);
		const activities = await client.activities.list({ profileId, filter: ActivityFilter.all });
		return activities.find(({ txids }) => (txids ?? []).some((t) => normalizeTxid(t) === target));
	}

	return undefined;
};

// A repay is matched by the txid of the transfer we broadcast. An Ethereum transfer that reverted,
// or that will never be mined, moved nothing, so Liquidium never lists it, and only the chain can
// end the row: the receipt, the transfer's nonce taken by another transaction, or the network not
// knowing the transfer at all, as when its broadcast never left. A row written before the repay
// recorded the nonce is read by its receipt alone. An ICRC transfer either lands or throws at
// broadcast, and a BTC transaction cannot revert.
const isFailedEthRepay = async ({
	tx,
	refs,
	txid,
	userAddress,
	confirmedNonceByChainId
}: {
	tx: ActiveUserTransaction;
	refs: Partial<Record<LiquidiumExternalRefKey, string>>;
	txid?: string;
	userAddress: OptionEthAddress;
	confirmedNonceByChainId: Map<string, Promise<number>>;
}): Promise<boolean> => {
	if (
		!('Liquidium' in tx.data) ||
		!('Repay' in tx.data.Liquidium.action) ||
		isNullish(txid) ||
		!isHexString(txid, 32)
	) {
		return false;
	}

	const txNonce = Number(refs[LIQUIDIUM_EXTERNAL_REF_KEYS.ETH_NONCE]);

	if (Number.isInteger(txNonce) && nonNullish(userAddress)) {
		const outcome = await readEvmSourceTxOutcome({
			rowId: tx.id,
			hash: txid,
			txNonce,
			network: ETHEREUM_NETWORK,
			userAddress,
			confirmedNonceByChainId
		});

		if (outcome !== 'pending') {
			return outcome === 'reverted' || outcome === 'replaced';
		}
	} else {
		const receipt = await infuraProviders(ETHEREUM_NETWORK_ID).getTransactionReceipt(txid);

		if (nonNullish(receipt)) {
			return receipt.status === 0;
		}
	}

	return await isTransactionNeverLanded({
		id: tx.id,
		updatedAtNs: tx.updated_at_ns,
		isKnown: async () => nonNullish(await infuraProviders(ETHEREUM_NETWORK_ID).getTransaction(txid))
	});
};

// The rail is read off the chain ref, since `token` is the ckBTC ledger on both rails of the BTC pool.
// Rows written before that ref still get the check, or a repay among them would lower the repay max
// for good: in the BTC pool only the native rail's txid is a Bitcoin one, the ckBTC rail's being a
// ledger block index.
const isNativeBtcTransfer = ({
	refs,
	txid
}: {
	refs: Partial<Record<LiquidiumExternalRefKey, string>>;
	txid: string;
}): boolean => {
	const chain = refs[LIQUIDIUM_EXTERNAL_REF_KEYS.CHAIN];

	if (nonNullish(chain)) {
		return chain === Chain.BTC;
	}

	return refs[LIQUIDIUM_EXTERNAL_REF_KEYS.ASSET_SYMBOL] === Asset.BTC && BTC_TXID_REGEX.test(txid);
};

// A BTC supply or repay is written before its broadcast, whose outcome can be unclear. One that never
// reached the network is never listed by Liquidium, so it would hold its amount for good. Only those
// two: a borrow or withdraw carries the txid of Liquidium's own payout, which Liquidium broadcasts
// and settles, so the network not knowing it yet says nothing about the row (Copilot).
const isNeverLandedBtcTransfer = async ({
	tx,
	refs,
	txid
}: {
	tx: ActiveUserTransaction;
	refs: Partial<Record<LiquidiumExternalRefKey, string>>;
	txid?: string;
}): Promise<boolean> =>
	'Liquidium' in tx.data &&
	('Supply' in tx.data.Liquidium.action || 'Repay' in tx.data.Liquidium.action) &&
	nonNullish(txid) &&
	isNativeBtcTransfer({ refs, txid }) &&
	(await isBtcTransactionNeverLanded({ id: tx.id, txid, updatedAtNs: tx.updated_at_ns }));

// A native SOL supply or repay is written before its broadcast too. One whose transaction reverted, or
// whose blockhash expired before it landed, is never listed by Liquidium. Its outcome is read on the
// finalized chain, no earlier than the slot its blockhash was valid at when the row was written, so a
// lagging node or a fork that can still be replaced never fails a transfer that may still land. A row
// without that slot is left to Liquidium.
const isFailedSolTransfer = async ({
	tx,
	refs,
	txid
}: {
	tx: ActiveUserTransaction;
	refs: Partial<Record<LiquidiumExternalRefKey, string>>;
	txid?: string;
}): Promise<boolean> => {
	if (
		!('Liquidium' in tx.data) ||
		!('Supply' in tx.data.Liquidium.action || 'Repay' in tx.data.Liquidium.action) ||
		isNullish(txid) ||
		refs[LIQUIDIUM_EXTERNAL_REF_KEYS.CHAIN] !== Chain.SOL
	) {
		return false;
	}

	const blockhash = refs[LIQUIDIUM_EXTERNAL_REF_KEYS.SOL_BLOCKHASH];
	const minContextSlot = toCkSolBlockhashSlot(refs[LIQUIDIUM_EXTERNAL_REF_KEYS.SOL_BLOCKHASH_SLOT]);

	if (isNullish(blockhash) || isNullish(minContextSlot)) {
		return false;
	}

	const outcome = await readSolSourceTxOutcome({
		rowId: tx.id,
		signature: txid,
		blockhash,
		minContextSlot,
		network: SolanaNetworks.mainnet,
		finalized: true
	});

	return outcome === 'reverted' || outcome === 'expired';
};

const pollLiquidiumActiveUserTransaction = async ({
	tx,
	identity,
	client,
	userAddress,
	confirmedNonceByChainId
}: {
	tx: ActiveUserTransaction;
	identity: Identity;
	client: LiquidiumClient;
	userAddress: OptionEthAddress;
	confirmedNonceByChainId: Map<string, Promise<number>>;
}): Promise<void> => {
	try {
		const refs = toLiquidiumExternalRefsMap(tx.external_refs);
		const profileId = refs[LIQUIDIUM_EXTERNAL_REF_KEYS.PROFILE_ID];
		const txid = refs[LIQUIDIUM_EXTERNAL_REF_KEYS.TXID];
		const outflowId = refs[LIQUIDIUM_EXTERNAL_REF_KEYS.OUTFLOW_ID];

		if (isNullish(txid) && 'Liquidium' in tx.data && 'Repay' in tx.data.Liquidium.action) {
			await dropRepayWithoutTxid({ tx, identity });
			return;
		}

		repayTxidObservations.delete(tx.id);

		// Not pollable without a profile and either a txid or an outflow id.
		if (isNullish(profileId) || (isNullish(txid) && isNullish(outflowId))) {
			return;
		}

		const activity = await resolveLiquidiumActivity({ client, profileId, txid, outflowId });

		const neverLanded = isNullish(activity) && (await isNeverLandedBtcTransfer({ tx, refs, txid }));

		const candidate = nonNullish(activity)
			? liquidiumActivityToStatus(activity.status)
			: neverLanded ||
				  (await isFailedSolTransfer({ tx, refs, txid })) ||
				  (await isFailedEthRepay({ tx, refs, txid, userAddress, confirmedNonceByChainId }))
				? { Failed: null }
				: undefined;

		if (isNullish(candidate)) {
			return;
		}

		const next = advanceStatus({ current: tx.status, candidate });

		if (isNullish(next)) {
			return;
		}

		const error =
			'Failed' in candidate
				? neverLanded
					? get(i18n).send.error.btc_transaction_never_landed
					: get(i18n).liquidium.text.transaction_failed
				: undefined;

		await applyActiveUserTransactionPollUpdate({
			identity,
			tx,
			update: {
				status: next,
				...(nonNullish(error) ? { error } : {})
			}
		});
	} catch (err: unknown) {
		consoleError(err);
	}
};

export const pollLiquidiumActiveUserTransactions = async ({
	identity,
	transactions,
	userAddress,
	confirmedNonceByChainId = new Map<string, Promise<number>>()
}: {
	identity: Identity;
	transactions: ActiveUserTransaction[];
	userAddress: OptionEthAddress;
	confirmedNonceByChainId?: Map<string, Promise<number>>;
}): Promise<void> => {
	if (transactions.length === 0) {
		return;
	}

	const client = liquidiumClient({ identity });

	await Promise.all(
		transactions.map((tx) =>
			pollLiquidiumActiveUserTransaction({
				tx,
				identity,
				client,
				userAddress,
				confirmedNonceByChainId
			})
		)
	);
};
