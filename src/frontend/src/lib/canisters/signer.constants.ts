import type { BitcoinAddressType, PaymentType } from '$declarations/signer/signer.did';
import { BACKEND_CANISTER_PRINCIPAL } from '$lib/constants/app.constants';
import type { Principal } from '@icp-sdk/core/principal';

export const P2WPKH: BitcoinAddressType = { P2WPKH: null };

// The subaccount of the backend's cycles-ledger account that pays for signer calls. It must match
// `SIGNER_PAYMENT_SUBACCOUNT` in `src/shared/src/types/signer.rs`: the backend funds that subaccount
// and grants the signer its allowances from it.
export const SIGNER_PAYMENT_SUBACCOUNT = new Uint8Array([...new Array(31).fill(0), 1]);

export const SIGNER_PAYMENT_TYPE: PaymentType = {
	PatronPaysIcrc2Cycles: {
		owner: BACKEND_CANISTER_PRINCIPAL,
		subaccount: [SIGNER_PAYMENT_SUBACCOUNT]
	}
};

// The subaccount that holds a user's reserve usage credits: the same for every user, so the frontend,
// and later the backend, can find it. Its balance is what the user's own cycles can pay, so the
// approvals on it can be as large as the ledger allows.
export const OWN_CYCLES_SUBACCOUNT: Uint8Array = (() => {
	const subaccount = new Uint8Array(32);
	subaccount.set(new TextEncoder().encode('oisy-own-cycles'));
	return subaccount;
})();

// The largest approval the cycles ledger keeps (u128): the signer may charge the reserve until it is
// used up, and the approval never needs renewing.
export const OWN_CYCLES_SIGNER_APPROVAL = 2n ** 128n - 1n;

// Charged to the caller's reserve usage credits, through its approval to the signer: "patron pays",
// with the caller's own-cycles subaccount as the patron.
export const signerOwnCyclesPaymentType = (owner: Principal): PaymentType => ({
	PatronPaysIcrc2Cycles: {
		owner,
		subaccount: [OWN_CYCLES_SUBACCOUNT]
	}
});

// What one signature costs: the signer's price of 37B, which `PER_USER_CYCLES_ALLOWANCE` in
// `src/backend/src/signer/service.rs` sizes the OISY allowance with, plus the cycles ledger's 0.1B
// fee. Real charges vary by call, so a number of signatures from it is an estimate.
export const SIGNER_CALL_ESTIMATED_CYCLES = 37_100_000_000n;
