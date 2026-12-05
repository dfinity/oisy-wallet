import { SIGNER_PAYMENT_SUBACCOUNT, SIGNER_PAYMENT_TYPE } from '$lib/canisters/signer.constants';
import { BACKEND_CANISTER_PRINCIPAL } from '$lib/constants/app.constants';

describe('signer.constants', () => {
	describe('SIGNER_PAYMENT_SUBACCOUNT', () => {
		it('should be subaccount 1, as the backend funds it', () => {
			const expected = new Uint8Array(32);
			expected[31] = 1;

			expect(SIGNER_PAYMENT_SUBACCOUNT).toEqual(expected);
		});
	});

	describe('SIGNER_PAYMENT_TYPE', () => {
		it('should let the backend pay from its signer-payment subaccount', () => {
			expect(SIGNER_PAYMENT_TYPE).toEqual({
				PatronPaysIcrc2Cycles: {
					owner: BACKEND_CANISTER_PRINCIPAL,
					subaccount: [SIGNER_PAYMENT_SUBACCOUNT]
				}
			});
		});
	});
});
