import {
	BTC_MAX_FEE_RATE_MILLISATOSHIS_PER_VBYTE,
	CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS
} from '$btc/constants/btc.constants';
import type { BtcAddress } from '$btc/types/address';
import { BtcPrepareSendError, type UtxosFee } from '$btc/types/btc-send';
import { btcOutputVSize } from '$btc/utils/btc-psbt.utils';
import { convertNumberToSatoshis } from '$btc/utils/btc-send.utils';
import {
	btcSendMaxInputs,
	calculateUtxoSelection,
	filterAvailableUtxos
} from '$btc/utils/btc-utxos.utils';
import { getPendingTransactionUtxoOutpoints } from '$icp/utils/btc.utils';
import { getCurrentBtcFeePercentiles } from '$lib/api/backend.api';
import { ZERO } from '$lib/constants/app.constants';
import type { Amount } from '$lib/types/send';
import type { OptionString } from '$lib/types/string';
import { mapToSignerBitcoinNetwork } from '$lib/utils/network.utils';
import { isNullish } from '@dfinity/utils';
import type { BitcoinNetwork, CkBtcMinterDid } from '@icp-sdk/canisters/ckbtc';
import type { Identity } from '@icp-sdk/core/agent';

export interface BtcReviewServiceParams {
	amount: Amount;
	source: BtcAddress;
	// The recipient's address, which sizes its output in the fee. Before it is known, the fee is
	// priced for the largest output a send can pay.
	destination?: OptionString;
	// The vsizes of every output but the change, for a send with a layout of its own (a LI.FI deposit,
	// its memo and its fee): they size the fee in place of `destination`, and `amount` is what they
	// pay together.
	outputVSizes?: number[];
	allUtxos: CkBtcMinterDid.Utxo[];
	feeRateMiliSatoshisPerVByte: bigint;
}

/**
 * Selects UTXOs and calculates the fee for a BTC send on the frontend:
 * filters out pending-reserved and under-confirmed UTXOs, picks the
 * smallest-sufficient set, and returns the estimated fee.
 */
export const prepareBtcSend = ({
	amount,
	source,
	destination,
	outputVSizes,
	allUtxos,
	feeRateMiliSatoshisPerVByte
}: BtcReviewServiceParams): UtxosFee => {
	const requiredMinConfirmations = CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS;

	const pendingUtxoOutpoints = getPendingTransactionUtxoOutpoints(source);

	if (isNullish(pendingUtxoOutpoints)) {
		return {
			feeSatoshis: ZERO,
			feeRateMiliSatoshisPerVByte,
			utxos: [],
			error: BtcPrepareSendError.PendingTransactionsNotAvailable
		};
	}

	// Convert amount to satoshis
	const amountSatoshis = convertNumberToSatoshis({ amount });

	if (allUtxos.length === 0) {
		return {
			feeSatoshis: ZERO,
			feeRateMiliSatoshisPerVByte,
			utxos: [],
			// The backend's `btc_get_spendable_utxos` already leaves reserved UTXOs out, so none left
			// beside a pending send that reserves some means the funds are locked, not missing.
			error:
				pendingUtxoOutpoints.length > 0
					? BtcPrepareSendError.UtxoLocked
					: BtcPrepareSendError.InsufficientBalance
		};
	}

	// Filter UTXOs based on confirmations and exclude reserved ones
	const filteredUtxos = filterAvailableUtxos({
		utxos: allUtxos,
		options: {
			minConfirmations: requiredMinConfirmations,
			pendingUtxoOutpoints
		}
	});

	if (filteredUtxos.length === 0) {
		return {
			feeSatoshis: ZERO,
			feeRateMiliSatoshisPerVByte,
			utxos: [],
			error: BtcPrepareSendError.UtxoLocked
		};
	}

	// Select UTXOs with fee consideration
	const selection = calculateUtxoSelection({
		availableUtxos: filteredUtxos,
		amountSatoshis,
		outputVSizes: outputVSizes ?? [btcOutputVSize({ address: destination })],
		feeRateMiliSatoshisPerVByte,
		maxInputs: btcSendMaxInputs()
	});

	// Check if there were insufficient funds during UTXO selection
	if (!selection.sufficientFunds) {
		return {
			feeSatoshis: selection.feeSatoshis,
			feeRateMiliSatoshisPerVByte,
			utxos: filteredUtxos,
			error: BtcPrepareSendError.InsufficientBalanceForFee
		};
	}

	// Fee is already calculated in the selection process
	return {
		feeSatoshis: selection.feeSatoshis,
		feeRateMiliSatoshisPerVByte,
		utxos: selection.selectedUtxos
	};
};

export const getFeeRateFromPercentiles = async ({
	identity,
	network
}: {
	identity: Identity;
	network: BitcoinNetwork;
}): Promise<bigint> => {
	const mappedNetwork = mapToSignerBitcoinNetwork({ network });

	const { fee_percentiles } = await getCurrentBtcFeePercentiles({
		identity,
		network: mappedNetwork
	});

	if (isNullish(fee_percentiles) || fee_percentiles.length === 0) {
		throw new Error('No fee percentiles available - cannot calculate transaction fee');
	}

	// Use median fee percentile
	const medianIndex = Math.floor(fee_percentiles.length / 2);

	// Use median fee percentile
	const medianFeeMillisatsPerVByte = fee_percentiles[medianIndex];

	// Apply minimum and maximum limits
	const MIN_FEE_RATE = 1_000n; // 1 sat/vbyte minimum

	if (medianFeeMillisatsPerVByte < MIN_FEE_RATE) {
		return MIN_FEE_RATE;
	}

	if (medianFeeMillisatsPerVByte > BTC_MAX_FEE_RATE_MILLISATOSHIS_PER_VBYTE) {
		return BTC_MAX_FEE_RATE_MILLISATOSHIS_PER_VBYTE;
	}

	return medianFeeMillisatsPerVByte;
};
