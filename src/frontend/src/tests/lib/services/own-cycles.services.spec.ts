import { CYCLES_LEDGER_CANISTER_ID } from '$env/networks/networks.icrc.env';
import * as ownCyclesEnv from '$env/own-cycles.env';
import * as icrcLedgerApi from '$icp/api/icrc-ledger.api';
import { OWN_CYCLES_SIGNER_APPROVAL, OWN_CYCLES_SUBACCOUNT } from '$lib/canisters/signer.constants';
import { BACKEND_CANISTER_PRINCIPAL, SIGNER_CANISTER_ID, ZERO } from '$lib/constants/app.constants';
import {
	canPayWithOwnCycles,
	loadFreeAllowance,
	loadOwnCycles,
	needsSignerApproval,
	setReserve
} from '$lib/services/own-cycles.services';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import { AccountIdentifier } from '@icp-sdk/canisters/ledger/icp';
import { Principal } from '@icp-sdk/core/principal';

describe('own-cycles.services', () => {
	// The signer charges "patron pays" through an approval with the caller's ICP account identifier
	// as the spender's subaccount.
	const signerSpender = {
		owner: Principal.fromText(SIGNER_CANISTER_ID),
		subaccount: AccountIdentifier.fromPrincipal({ principal: mockPrincipal }).toUint8Array()
	};
	const reserveAccount = { owner: mockPrincipal, subaccount: OWN_CYCLES_SUBACCOUNT };
	const fee = 100_000_000n;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('loadFreeAllowance', () => {
		beforeEach(() => {
			vi.spyOn(icrcLedgerApi, 'allowance').mockResolvedValue({
				allowance: 2_430_000_000_000n,
				expires_at: []
			});
		});

		it('returns what is left of the OISY allowance', async () => {
			await expect(loadFreeAllowance({ identity: mockIdentity })).resolves.toBe(2_430_000_000_000n);
		});

		// As the backend keys it: its main account approves the signer, with the user's ICP account
		// identifier as the spender's subaccount.
		it('reads the backend’s approval to the signer for the user, with a query', async () => {
			await loadFreeAllowance({ identity: mockIdentity });

			expect(icrcLedgerApi.allowance).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				certified: false,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				owner: { owner: BACKEND_CANISTER_PRINCIPAL },
				spender: {
					owner: Principal.fromText(SIGNER_CANISTER_ID),
					subaccount: AccountIdentifier.fromPrincipal({ principal: mockPrincipal }).toUint8Array()
				}
			});
		});

		it('reads it certified when asked', async () => {
			await loadFreeAllowance({ identity: mockIdentity, certified: true });

			expect(icrcLedgerApi.allowance).toHaveBeenCalledWith(
				expect.objectContaining({ certified: true })
			);
		});

		it('throws without an identity', async () => {
			await expect(loadFreeAllowance({ identity: undefined })).rejects.toThrow();

			expect(icrcLedgerApi.allowance).not.toHaveBeenCalled();
		});
	});

	describe('loadOwnCycles', () => {
		beforeEach(() => {
			vi.spyOn(icrcLedgerApi, 'allowance').mockResolvedValue({
				allowance: OWN_CYCLES_SIGNER_APPROVAL,
				expires_at: []
			});
			vi.spyOn(icrcLedgerApi, 'balance').mockImplementation(({ subaccount }) =>
				Promise.resolve(
					subaccount === OWN_CYCLES_SUBACCOUNT ? 800_000_000_000n : 5_000_000_000_000n
				)
			);
		});

		it('returns the reserve, the ICP Cycles balance and the signer’s approval on the reserve', async () => {
			await expect(loadOwnCycles({ identity: mockIdentity })).resolves.toEqual({
				reserve: 800_000_000_000n,
				balance: 5_000_000_000_000n,
				approved: OWN_CYCLES_SIGNER_APPROVAL
			});
		});

		it('reads them from the cycles ledger with queries', async () => {
			await loadOwnCycles({ identity: mockIdentity });

			expect(icrcLedgerApi.balance).toHaveBeenCalledTimes(2);
			expect(icrcLedgerApi.balance).toHaveBeenCalledWith({
				identity: mockIdentity,
				certified: false,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				owner: mockPrincipal,
				subaccount: OWN_CYCLES_SUBACCOUNT
			});
			expect(icrcLedgerApi.balance).toHaveBeenCalledWith({
				identity: mockIdentity,
				certified: false,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				owner: mockPrincipal
			});
			expect(icrcLedgerApi.allowance).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				certified: false,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				owner: reserveAccount,
				spender: signerSpender
			});
		});

		it('reads them certified when asked', async () => {
			await loadOwnCycles({ identity: mockIdentity, certified: true });

			expect(icrcLedgerApi.allowance).toHaveBeenCalledWith(
				expect.objectContaining({ certified: true })
			);
			expect(icrcLedgerApi.balance).not.toHaveBeenCalledWith(
				expect.objectContaining({ certified: false })
			);
		});

		it('throws without an identity', async () => {
			await expect(loadOwnCycles({ identity: undefined })).rejects.toThrow();

			expect(icrcLedgerApi.allowance).not.toHaveBeenCalled();
			expect(icrcLedgerApi.balance).not.toHaveBeenCalled();
		});

		it('throws when a read fails', async () => {
			const err = new Error('Ledger unreachable');

			vi.spyOn(icrcLedgerApi, 'balance').mockRejectedValue(err);

			await expect(loadOwnCycles({ identity: mockIdentity })).rejects.toThrow(err);
		});
	});

	describe('needsSignerApproval', () => {
		it('is true for a reserve the approval left can’t cover, as the first time', () => {
			expect(needsSignerApproval({ approved: ZERO, reserve: 1n })).toBeTruthy();
		});

		it('is false once the signer is approved', () => {
			expect(
				needsSignerApproval({ approved: OWN_CYCLES_SIGNER_APPROVAL, reserve: 1_000_000_000_000n })
			).toBeFalsy();
		});

		it('is false for an empty reserve', () => {
			expect(needsSignerApproval({ approved: ZERO, reserve: ZERO })).toBeFalsy();
		});
	});

	describe('setReserve', () => {
		const approved = OWN_CYCLES_SIGNER_APPROVAL;

		beforeEach(() => {
			vi.spyOn(icrcLedgerApi, 'transfer').mockResolvedValue(1n);
			vi.spyOn(icrcLedgerApi, 'approve').mockResolvedValue(2n);
		});

		it('the first time, moves the reserve and the approval’s fee in, then approves the signer for as much as the ledger allows', async () => {
			await setReserve({
				identity: mockIdentity,
				ownCycles: { reserve: ZERO, approved: ZERO },
				reserve: 1_000_000_000_000n,
				fee
			});

			expect(icrcLedgerApi.transfer).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				to: reserveAccount,
				amount: 1_000_000_000_000n + fee
			});
			expect(icrcLedgerApi.approve).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				fromSubaccount: OWN_CYCLES_SUBACCOUNT,
				spender: signerSpender,
				amount: OWN_CYCLES_SIGNER_APPROVAL
			});
			expect(vi.mocked(icrcLedgerApi.transfer).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(icrcLedgerApi.approve).mock.invocationCallOrder[0]
			);
		});

		it('moves the difference in, without a new approval, once the signer is approved', async () => {
			await setReserve({
				identity: mockIdentity,
				ownCycles: { reserve: 500_000_000_000n, approved },
				reserve: 1_000_000_000_000n,
				fee
			});

			expect(icrcLedgerApi.transfer).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ to: reserveAccount, amount: 500_000_000_000n })
			);
			expect(icrcLedgerApi.approve).not.toHaveBeenCalled();
		});

		it('moves the difference back to the main account, less the fee it takes from the reserve', async () => {
			await setReserve({
				identity: mockIdentity,
				ownCycles: { reserve: 1_000_000_000_000n, approved },
				reserve: 400_000_000_000n,
				fee
			});

			expect(icrcLedgerApi.transfer).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				fromSubaccount: OWN_CYCLES_SUBACCOUNT,
				to: { owner: mockPrincipal },
				amount: 600_000_000_000n - fee
			});
			expect(icrcLedgerApi.approve).not.toHaveBeenCalled();
		});

		it('withdraws it all with 0, less the fee', async () => {
			await setReserve({
				identity: mockIdentity,
				ownCycles: { reserve: 800_000_000_000n, approved },
				reserve: ZERO,
				fee
			});

			expect(icrcLedgerApi.transfer).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					fromSubaccount: OWN_CYCLES_SUBACCOUNT,
					amount: 800_000_000_000n - fee
				})
			);
		});

		it('moves nothing back for a difference of one fee or less', async () => {
			await setReserve({
				identity: mockIdentity,
				ownCycles: { reserve: 1_000_000_000_000n, approved },
				reserve: 1_000_000_000_000n - fee,
				fee
			});

			expect(icrcLedgerApi.transfer).not.toHaveBeenCalled();
			expect(icrcLedgerApi.approve).not.toHaveBeenCalled();
		});

		it('throws, without approving, when the move fails', async () => {
			const err = new Error('Insufficient funds');

			vi.spyOn(icrcLedgerApi, 'transfer').mockRejectedValue(err);

			await expect(
				setReserve({
					identity: mockIdentity,
					ownCycles: { reserve: ZERO, approved: ZERO },
					reserve: 1_000_000_000_000n,
					fee
				})
			).rejects.toThrow(err);

			expect(icrcLedgerApi.approve).not.toHaveBeenCalled();
		});

		it('throws without an identity', async () => {
			await expect(
				setReserve({
					identity: undefined,
					ownCycles: { reserve: ZERO, approved: ZERO },
					reserve: 1n,
					fee
				})
			).rejects.toThrow();

			expect(icrcLedgerApi.transfer).not.toHaveBeenCalled();
		});
	});

	describe('canPayWithOwnCycles', () => {
		beforeEach(() => {
			vi.spyOn(ownCyclesEnv, 'OWN_CYCLES_ENABLED', 'get').mockReturnValue(true);
			vi.spyOn(icrcLedgerApi, 'balance').mockResolvedValue(1n);
		});

		it('is true while the reserve isn’t empty', async () => {
			await expect(canPayWithOwnCycles({ identity: mockIdentity })).resolves.toBeTruthy();

			expect(icrcLedgerApi.balance).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				certified: false,
				ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
				owner: mockPrincipal,
				subaccount: OWN_CYCLES_SUBACCOUNT
			});
		});

		it('is false with an empty reserve', async () => {
			vi.spyOn(icrcLedgerApi, 'balance').mockResolvedValue(ZERO);

			await expect(canPayWithOwnCycles({ identity: mockIdentity })).resolves.toBeFalsy();
		});

		it('is false when the reserve cannot be read', async () => {
			vi.spyOn(icrcLedgerApi, 'balance').mockRejectedValue(new Error('Ledger unreachable'));

			await expect(canPayWithOwnCycles({ identity: mockIdentity })).resolves.toBeFalsy();
		});

		it('is false, without a read, while paying with own cycles is off', async () => {
			vi.spyOn(ownCyclesEnv, 'OWN_CYCLES_ENABLED', 'get').mockReturnValue(false);

			await expect(canPayWithOwnCycles({ identity: mockIdentity })).resolves.toBeFalsy();

			expect(icrcLedgerApi.balance).not.toHaveBeenCalled();
		});

		it('is false, without a read, while signed out', async () => {
			await expect(canPayWithOwnCycles({ identity: undefined })).resolves.toBeFalsy();

			expect(icrcLedgerApi.balance).not.toHaveBeenCalled();
		});
	});
});
