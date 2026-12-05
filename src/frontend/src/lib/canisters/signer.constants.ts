import type { BitcoinAddressType, PaymentType } from '$declarations/signer/signer.did';
import { BACKEND_CANISTER_PRINCIPAL } from '$lib/constants/app.constants';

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
