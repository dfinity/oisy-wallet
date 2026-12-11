import {
	IC_CKETH_LEDGER_CANISTER_ID,
	IC_CKETH_MINTER_CANISTER_ID
} from '$env/tokens/tokens-icrc/tokens.icrc.ck.eth.env';
import { minterInfo } from '$icp-eth/api/cketh-minter.api';
import { transactionFee } from '$icp/api/icrc-ledger.api';
import {
	LIQUIDIUM_ETH_NATIVE_OUTFLOW_LEDGER_FEES,
	LIQUIDIUM_ETH_NATIVE_OUTFLOW_MINIMUM_STEP
} from '$lib/constants/liquidium.constants';
import { fromNullable, isNullish } from '@dfinity/utils';
import { AnonymousIdentity } from '@icp-sdk/core/agent';

/**
 * The least wei a native ETH borrow or withdraw can pay out. The pool moves the amount to a payout
 * subaccount and approves the ckETH minter, paying a ckETH ledger fee each time (and, on the first
 * move, up to one more wei), and the minter refuses to burn less than its minimum withdrawal. Below
 * this, Liquidium accepts the request but the payout stays stuck in the pool.
 *
 * Rounded up to a whole 0.000001 ETH, so the form shows a readable minimum. `undefined` when the
 * minter reports no minimum.
 *
 * Read certified, as Convert reads the ckETH minimum: nothing checks it again after the form, and the
 * read (about 1.5 seconds) mostly happens while the user types the amount.
 */
export const getLiquidiumEthNativeOutflowMinimum = async (): Promise<bigint | undefined> => {
	const identity = new AnonymousIdentity();

	const [{ minimum_withdrawal_amount }, ledgerFee] = await Promise.all([
		minterInfo({ identity, minterCanisterId: IC_CKETH_MINTER_CANISTER_ID, certified: true }),
		transactionFee({ identity, ledgerCanisterId: IC_CKETH_LEDGER_CANISTER_ID, certified: true })
	]);

	const minterMinimum = fromNullable(minimum_withdrawal_amount);

	if (isNullish(minterMinimum)) {
		return undefined;
	}

	const minimum = minterMinimum + ledgerFee * LIQUIDIUM_ETH_NATIVE_OUTFLOW_LEDGER_FEES + 1n;
	const step = LIQUIDIUM_ETH_NATIVE_OUTFLOW_MINIMUM_STEP;

	return ((minimum + step - 1n) / step) * step;
};
