import { isDefinitiveBtcBroadcastRefusal } from '$btc/utils/btc-send.utils';
import type { EthAddress, OptionEthAddress } from '$eth/types/address';
import { liquidiumClient } from '$lib/api/liquidium.api';
import { TRACK_COUNT_LIQUIDIUM_SUBMITTED } from '$lib/constants/analytics.constants';
import type { PLAUSIBLE_EVENT_SOURCE_LOCATIONS } from '$lib/enums/plausible';
import { ProgressStepsLiquidiumSupply } from '$lib/enums/progress-steps';
import {
	createActiveUserTransaction,
	deleteUnbroadcastActiveUserTransaction
} from '$lib/services/active-user-transactions.services';
import { trackEvent } from '$lib/services/analytics.services';
import { getOrCreateLiquidiumProfile } from '$lib/services/liquidium.services';
import { LiquidiumSolTransferRefusedError } from '$lib/types/errors';
import {
	LIQUIDIUM_EXTERNAL_REF_KEYS,
	type LiquidiumSolBlockhash
} from '$lib/types/liquidium-active-tx';
import { consoleError } from '$lib/utils/console.utils';
import {
	liquidiumTrackingMetadata,
	toLiquidiumExternalRefs
} from '$lib/utils/liquidium-active-tx.utils';
import { liquidiumAssetTokenId } from '$lib/utils/liquidium.utils';
import { assertNonNullish, isNullish, nonNullish } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import {
	SupplyAction,
	type Asset,
	type Chain,
	type EstimateInflowFeeRequest,
	type InflowFeeEstimate,
	type SupplyTarget
} from '@liquidium/client';

// Liquidium's per-inflow processing fee (`totalFee`, base units of `asset`), deducted by the
// protocol from each inflow. For SOL and ckSOL the estimate also has `minimumSendAmount`, the least
// gross transfer (amount + fee) that Liquidium credits.
//
// Liquidium quotes SOL and ckSOL per account: the quote needs the profile, the pool and what the
// inflow is for. A first supply of SOL therefore creates the profile here, when the rail is picked,
// rather than at submit as the other assets do.
export const estimateLiquidiumInflowFee = async ({
	identity,
	ethAddress,
	asset,
	chain,
	poolId,
	action
}: {
	identity: Identity;
	ethAddress: OptionEthAddress;
	asset: Asset;
	chain: Chain;
	poolId: string;
	action: SupplyAction;
}): Promise<InflowFeeEstimate> => {
	const profileId = async (): Promise<string> => {
		assertNonNullish(ethAddress, 'A SOL quote needs the Liquidium profile of the Ethereum address');

		return await getOrCreateLiquidiumProfile({ identity, ethAddress });
	};

	const accountQuote = asset === 'SOL' ? { poolId, action, profileId: await profileId() } : {};

	// `asset`/`chain` reach us as the SDK's wide enums; the protocol only ships supported pairs.
	// We type-assert to the correlated request shape at this boundary to satisfy the SDK's typing.
	return await liquidiumClient({ identity }).lending.estimateInflowFee({
		asset,
		chain,
		...accountQuote
	} as EstimateInflowFeeRequest);
};

// Broadcasts `amount` base units (gross = supply + provider fee) to the native
// target and returns the txid the AUT poller correlates on. Implemented by the
// wizard, which owns oisy's per-chain fee/UTXO machinery.
//
// A transport that knows its txid before broadcasting (BTC through the backend) calls
// `beforeBroadcast` with it, and broadcasts nothing if that rejects. Its failures are
// then `sendBtc`'s, which say whether anything can have gone out.
export type LiquidiumSupplyBroadcast = (params: {
	target: SupplyTarget;
	amount: bigint;
	beforeBroadcast: (params: {
		txid: string;
		solBlockhash?: LiquidiumSolBlockhash;
	}) => Promise<void>;
}) => Promise<string>;

// Supplies `amount` (base units) of `asset`: resolve/create profile → broadcast the
// transfer → record an AUT so the modal can close before settlement.
//
// The protocol deducts its inflow fee from the inflow, so we transfer
// `amount + inflowFee` to credit the user's `amount` (the recorded position stays net).
// We only drive the transfer rail (`lending.supply` without a wallet adapter), which
// returns the flat `SupplyTarget` address oisy broadcasts to.
export const executeLiquidiumSupply = async ({
	identity,
	ethAddress,
	poolId,
	chain,
	asset,
	amount,
	inflowFee,
	displayAmount,
	sourceLocation,
	progressStep,
	broadcast,
	progress
}: {
	identity: Identity;
	ethAddress: EthAddress;
	poolId: string;
	chain: Chain;
	asset: string;
	amount: bigint;
	inflowFee: bigint;
	displayAmount: string;
	// Where the user started the supply, for the analytics.
	sourceLocation?: PLAUSIBLE_EVENT_SOURCE_LOCATIONS;
	progressStep?: string;
	broadcast: LiquidiumSupplyBroadcast;
	progress?: (step: ProgressStepsLiquidiumSupply) => void;
}): Promise<void> => {
	progress?.(ProgressStepsLiquidiumSupply.INITIALIZATION);

	const profileId = await getOrCreateLiquidiumProfile({ identity, ethAddress });

	const flow = await liquidiumClient({ identity }).lending.supply({
		profileId,
		poolId,
		chain,
		action: SupplyAction.deposit
	});

	progress?.(ProgressStepsLiquidiumSupply.TRANSFER);

	const rowData = {
		Liquidium: {
			token: liquidiumAssetTokenId(asset),
			action: { Supply: null },
			pool_id: poolId,
			amount
		}
	};

	const rowRefs = ({
		txid,
		solBlockhash
	}: {
		txid: string;
		solBlockhash?: LiquidiumSolBlockhash;
	}) =>
		toLiquidiumExternalRefs({
			[LIQUIDIUM_EXTERNAL_REF_KEYS.PROFILE_ID]: profileId,
			[LIQUIDIUM_EXTERNAL_REF_KEYS.CHAIN]: chain,
			[LIQUIDIUM_EXTERNAL_REF_KEYS.AMOUNT]: displayAmount,
			[LIQUIDIUM_EXTERNAL_REF_KEYS.ASSET_SYMBOL]: asset,
			[LIQUIDIUM_EXTERNAL_REF_KEYS.TXID]: txid,
			...(nonNullish(solBlockhash) && {
				[LIQUIDIUM_EXTERNAL_REF_KEYS.SOL_BLOCKHASH]: solBlockhash.blockhash,
				[LIQUIDIUM_EXTERNAL_REF_KEYS.SOL_BLOCKHASH_SLOT]: `${solBlockhash.slot}`
			})
		});

	// Written by `beforeBroadcast`, which only a transport that knows its txid before
	// broadcasting calls: the supply is then tracked whatever the broadcast answers.
	let rowId: string | undefined;

	const openRow = async ({
		txid,
		solBlockhash
	}: {
		txid: string;
		solBlockhash?: LiquidiumSolBlockhash;
	}) => {
		const id = crypto.randomUUID();

		try {
			await createActiveUserTransaction({
				identity,
				id,
				data: rowData,
				...(nonNullish(progressStep) ? { progressStep } : {}),
				externalRefs: rowRefs({ txid, solBlockhash })
			});
		} catch (err: unknown) {
			// Not broadcast untracked. The backend may have committed the row all the same.
			await deleteUnbroadcastActiveUserTransaction({ identity, id });

			throw err;
		}

		rowId = id;
	};

	let txid: string;

	try {
		// Gross transfer = net supply + provider inflow fee (deducted on arrival).
		txid = await broadcast({
			target: flow.target,
			amount: amount + inflowFee,
			beforeBroadcast: openRow
		});
	} catch (err: unknown) {
		// A refusal outright sent nothing. After any other failure the transfer may have gone
		// out, so its row stays until the poller settles it, and a retry cannot supply twice.
		if (
			nonNullish(rowId) &&
			(isDefinitiveBtcBroadcastRefusal(err) || err instanceof LiquidiumSolTransferRefusedError)
		) {
			await deleteUnbroadcastActiveUserTransaction({ identity, id: rowId });
		}

		throw err;
	}

	// Submitted on-chain; success/error events fire from the AUT poller once it settles.
	trackEvent({
		name: TRACK_COUNT_LIQUIDIUM_SUBMITTED,
		metadata: liquidiumTrackingMetadata({
			action: 'supply',
			token: asset,
			tokenAmount: displayAmount,
			sourceLocation
		})
	});

	progress?.(ProgressStepsLiquidiumSupply.REGISTER);

	// Point of no return: the SDK submit (a txid indexing hint) and the AUT row are
	// both best-effort and independent. Each gets its own try/catch so a failure in
	// one never skips the other — in particular a failed `flow.submit` must still
	// leave an AUT row for the poller/analytics to correlate by txid. Neither fails
	// the supply: the protocol detects the inflow on-chain regardless and positions
	// self-heal from `client.positions` (mirrors the OneSec swap flow).
	try {
		await flow.submit({ txid });
	} catch (err: unknown) {
		consoleError(err);
	}

	// Written before the broadcast when the transport could, else now.
	if (isNullish(rowId)) {
		try {
			await createActiveUserTransaction({
				identity,
				id: crypto.randomUUID(),
				data: rowData,
				...(nonNullish(progressStep) ? { progressStep } : {}),
				externalRefs: rowRefs({ txid })
			});
		} catch (err: unknown) {
			consoleError(err);
		}
	}

	progress?.(ProgressStepsLiquidiumSupply.DONE);
};
