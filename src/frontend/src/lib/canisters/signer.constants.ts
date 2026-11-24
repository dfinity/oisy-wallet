import type { BitcoinAddressType, PaymentType } from '$declarations/signer/signer.did';
import { BACKEND_CANISTER_PRINCIPAL } from '$lib/constants/app.constants';

export const P2WPKH: BitcoinAddressType = { P2WPKH: null };

export const SIGNER_PAYMENT_TYPE: PaymentType = {
	PatronPaysIcrc2Cycles: {
		owner: BACKEND_CANISTER_PRINCIPAL,
		subaccount: []
	}
};

// Charged to the caller's own TCYCLES, through their approval to the signer.
export const SIGNER_OWN_CYCLES_PAYMENT_TYPE: PaymentType = { CallerPaysIcrc2Cycles: null };

// What one signature costs: the signer's price of 37B, which `PER_USER_CYCLES_ALLOWANCE` in
// `src/backend/src/signer/service.rs` sizes the OISY allowance with, plus the cycles ledger's 0.1B
// fee. Real charges vary by call, so a number of signatures from it is an estimate.
export const SIGNER_CALL_ESTIMATED_CYCLES = 37_100_000_000n;
