import type {
	Network as BitcoinNetwork,
	EcdsaKeyId,
	EthSignTransactionRequest,
	SendBtcResponse,
	SignBtcResponse
} from '$declarations/signer/signer.did';
import { SOLANA_KEY_ID } from '$env/networks/networks.sol.env';
import {
	genericSignWithEcdsa,
	getBtcAddress,
	getBtcBalance,
	getEthAddress,
	getSchnorrPublicKey,
	sendBtc,
	signBtc,
	signMessage,
	signPrehash,
	signTransaction,
	signWithSchnorr
} from '$lib/api/signer.api';
import { SignerCanister } from '$lib/canisters/signer.canister';
import { OwnCyclesShortError, SignerCanisterPaymentError } from '$lib/canisters/signer.errors';
import * as appConstants from '$lib/constants/app.constants';
import {
	trackChargedCallInsufficientAllowance,
	trackChargedCallInsufficientFunds
} from '$lib/services/allowance-analytics.services';
import {
	isAllowanceRequestInCooldown,
	reportOisyCyclesShort,
	requestAllowanceAfterInsufficientAllowance
} from '$lib/services/allowance-request.services';
import { canPayWithOwnCycles } from '$lib/services/own-cycles.services';
import { allowanceToastStore } from '$lib/stores/allowance-toast.store';
import type {
	GenericSignWithEcdsaParams,
	GetSchnorrPublicKeyParams,
	SendBtcParams,
	SignWithSchnorrParams
} from '$lib/types/api';
import type { CanisterApiFunctionParams } from '$lib/types/canister';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { Principal } from '@icp-sdk/core/principal';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

vi.mock('$lib/services/allowance-request.services', () => ({
	isAllowanceRequestInCooldown: vi.fn(),
	reportOisyCyclesShort: vi.fn(),
	requestAllowanceAfterInsufficientAllowance: vi.fn()
}));

vi.mock('$lib/services/own-cycles.services', () => ({
	canPayWithOwnCycles: vi.fn()
}));

vi.mock('$lib/services/allowance-analytics.services', () => ({
	trackChargedCallInsufficientAllowance: vi.fn(),
	trackChargedCallInsufficientFunds: vi.fn()
}));

describe('signer.api', () => {
	const signerCanisterMock = mock<SignerCanister>();

	const mockSignerCanisterId = 'tdxud-2yaaa-aaaad-aadiq-cai';

	const baseParams = { identity: mockIdentity };

	const network: BitcoinNetwork = { testnet: null };

	const sendBtcParams: SendBtcParams = {
		feeSatoshis: [10n],
		network,
		utxosToSpend: [
			{
				height: 1000,
				value: 1n,
				outpoint: { txid: Uint8Array.from([1, 2, 3]), vout: 1 }
			}
		],
		outputs: [{ destination_address: 'test-address', sent_satoshis: 10n }]
	};

	beforeEach(() => {
		vi.clearAllMocks();

		vi.spyOn(SignerCanister, 'create').mockResolvedValue(signerCanisterMock);
		vi.spyOn(appConstants, 'SIGNER_CANISTER_ID', 'get').mockImplementation(
			() => mockSignerCanisterId
		);
	});

	// The api caches canister instances per principal, so a fresh identity is required to observe a
	// call to `SignerCanister.create`.
	describe('signerCanister', () => {
		it('should create the canister with the signer canister id', async () => {
			const identity = Ed25519KeyIdentity.generate();

			signerCanisterMock.getEthAddress.mockResolvedValue(mockEthAddress);

			await getEthAddress({ identity });

			expect(SignerCanister.create).toHaveBeenCalledExactlyOnceWith({
				identity,
				canisterId: Principal.fromText(mockSignerCanisterId)
			});
		});

		it('should reuse the cached canister for the same identity', async () => {
			const identity = Ed25519KeyIdentity.generate();

			signerCanisterMock.getEthAddress.mockResolvedValue(mockEthAddress);

			await getEthAddress({ identity });
			await getEthAddress({ identity });

			expect(SignerCanister.create).toHaveBeenCalledOnce();
		});
	});

	describe('getBtcAddress', () => {
		const mockParams: CanisterApiFunctionParams<{ network: BitcoinNetwork }> = {
			...baseParams,
			network
		};

		beforeEach(() => {
			signerCanisterMock.getBtcAddress.mockResolvedValue(mockBtcAddress);
		});

		it('should successfully call getBtcAddress endpoint', async () => {
			const result = await getBtcAddress(mockParams);

			expect(result).toEqual(mockBtcAddress);
			expect(signerCanisterMock.getBtcAddress).toHaveBeenCalledExactlyOnceWith({ network });
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(getBtcAddress({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if getBtcAddress throws', async () => {
			signerCanisterMock.getBtcAddress.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(getBtcAddress(mockParams)).rejects.toThrow();
		});
	});

	describe('getEthAddress', () => {
		const mockParams: CanisterApiFunctionParams = baseParams;

		beforeEach(() => {
			signerCanisterMock.getEthAddress.mockResolvedValue(mockEthAddress);
		});

		it('should successfully call getEthAddress endpoint', async () => {
			const result = await getEthAddress(mockParams);

			expect(result).toEqual(mockEthAddress);
			expect(signerCanisterMock.getEthAddress).toHaveBeenCalledExactlyOnceWith();
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(getEthAddress({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if getEthAddress throws', async () => {
			signerCanisterMock.getEthAddress.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(getEthAddress(mockParams)).rejects.toThrow();
		});
	});

	describe('getBtcBalance', () => {
		const mockParams: CanisterApiFunctionParams<{
			network: BitcoinNetwork;
			minConfirmations?: number;
		}> = {
			...baseParams,
			network,
			minConfirmations: 6
		};

		beforeEach(() => {
			signerCanisterMock.getBtcBalance.mockResolvedValue(123n);
		});

		it('should successfully call getBtcBalance endpoint', async () => {
			const result = await getBtcBalance(mockParams);

			expect(result).toEqual(123n);
			expect(signerCanisterMock.getBtcBalance).toHaveBeenCalledExactlyOnceWith({
				network,
				minConfirmations: 6
			});
		});

		it('should forward an undefined minConfirmations', async () => {
			await getBtcBalance({ ...baseParams, network });

			expect(signerCanisterMock.getBtcBalance).toHaveBeenCalledExactlyOnceWith({
				network,
				minConfirmations: undefined
			});
		});

		it('should create the canister with the provided canister id', async () => {
			const identity = Ed25519KeyIdentity.generate();
			const canisterId = 'aaaaa-aa';

			await getBtcBalance({ identity, network, canisterId });

			expect(SignerCanister.create).toHaveBeenCalledExactlyOnceWith({
				identity,
				canisterId: Principal.fromText(canisterId)
			});
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(getBtcBalance({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if getBtcBalance throws', async () => {
			signerCanisterMock.getBtcBalance.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(getBtcBalance(mockParams)).rejects.toThrow();
		});
	});

	describe('signTransaction', () => {
		const transaction: EthSignTransactionRequest = {
			to: 'to',
			gas: 1n,
			value: 2n,
			max_priority_fee_per_gas: 1n,
			data: [],
			max_fee_per_gas: 5n,
			chain_id: 10n,
			nonce: 10n
		};

		const mockParams: CanisterApiFunctionParams<{ transaction: EthSignTransactionRequest }> = {
			...baseParams,
			transaction
		};

		beforeEach(() => {
			signerCanisterMock.signTransaction.mockResolvedValue('signed-transaction');
		});

		it('should successfully call signTransaction endpoint', async () => {
			const result = await signTransaction(mockParams);

			expect(result).toBe('signed-transaction');
			expect(signerCanisterMock.signTransaction).toHaveBeenCalledExactlyOnceWith({ transaction });
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(signTransaction({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if signTransaction throws', async () => {
			signerCanisterMock.signTransaction.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(signTransaction(mockParams)).rejects.toThrow();
		});
	});

	describe('signBtc', () => {
		const mockParams: CanisterApiFunctionParams<SendBtcParams> = {
			...baseParams,
			...sendBtcParams
		};

		const mockResponse: SignBtcResponse = {
			txid: 'txid',
			signed_transaction_hex: 'signed-transaction-hex'
		};

		beforeEach(() => {
			signerCanisterMock.signBtc.mockResolvedValue(mockResponse);
		});

		it('should successfully call signBtc endpoint', async () => {
			const result = await signBtc(mockParams);

			expect(result).toEqual(mockResponse);
			expect(signerCanisterMock.signBtc).toHaveBeenCalledExactlyOnceWith(sendBtcParams);
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(signBtc({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if signBtc throws', async () => {
			signerCanisterMock.signBtc.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(signBtc(mockParams)).rejects.toThrow();
		});
	});

	describe('signMessage', () => {
		const mockParams: CanisterApiFunctionParams<{ message: string }> = {
			...baseParams,
			message: 'message'
		};

		beforeEach(() => {
			signerCanisterMock.personalSign.mockResolvedValue('signed-message');
		});

		it('should successfully call personalSign endpoint', async () => {
			const result = await signMessage(mockParams);

			expect(result).toBe('signed-message');
			expect(signerCanisterMock.personalSign).toHaveBeenCalledExactlyOnceWith({
				message: 'message'
			});
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(signMessage({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if personalSign throws', async () => {
			signerCanisterMock.personalSign.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(signMessage(mockParams)).rejects.toThrow();
		});
	});

	describe('signPrehash', () => {
		const mockParams: CanisterApiFunctionParams<{ hash: string }> = {
			...baseParams,
			hash: 'hash'
		};

		beforeEach(() => {
			signerCanisterMock.signPrehash.mockResolvedValue('signed-prehash');
		});

		it('should successfully call signPrehash endpoint', async () => {
			const result = await signPrehash(mockParams);

			expect(result).toBe('signed-prehash');
			expect(signerCanisterMock.signPrehash).toHaveBeenCalledExactlyOnceWith({ hash: 'hash' });
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(signPrehash({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if signPrehash throws', async () => {
			signerCanisterMock.signPrehash.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(signPrehash(mockParams)).rejects.toThrow();
		});
	});

	describe('sendBtc', () => {
		const mockParams: CanisterApiFunctionParams<SendBtcParams> = {
			...baseParams,
			...sendBtcParams
		};

		const mockResponse: SendBtcResponse = { txid: 'txid' };

		beforeEach(() => {
			signerCanisterMock.sendBtc.mockResolvedValue(mockResponse);
		});

		it('should successfully call sendBtc endpoint', async () => {
			const result = await sendBtc(mockParams);

			expect(result).toEqual(mockResponse);
			expect(signerCanisterMock.sendBtc).toHaveBeenCalledExactlyOnceWith(sendBtcParams);
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(sendBtc({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if sendBtc throws', async () => {
			signerCanisterMock.sendBtc.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(sendBtc(mockParams)).rejects.toThrow();
		});
	});

	describe('getSchnorrPublicKey', () => {
		const rest: GetSchnorrPublicKeyParams = {
			derivationPath: ['test'],
			keyId: SOLANA_KEY_ID
		};

		const mockParams: CanisterApiFunctionParams<GetSchnorrPublicKeyParams> = {
			...baseParams,
			...rest
		};

		const mockResponse = Uint8Array.from([1, 2, 3]);

		beforeEach(() => {
			signerCanisterMock.getSchnorrPublicKey.mockResolvedValue(mockResponse);
		});

		it('should successfully call getSchnorrPublicKey endpoint', async () => {
			const result = await getSchnorrPublicKey(mockParams);

			expect(result).toEqual(mockResponse);
			expect(signerCanisterMock.getSchnorrPublicKey).toHaveBeenCalledExactlyOnceWith(rest);
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(getSchnorrPublicKey({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if getSchnorrPublicKey throws', async () => {
			signerCanisterMock.getSchnorrPublicKey.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(getSchnorrPublicKey(mockParams)).rejects.toThrow();
		});
	});

	describe('signWithSchnorr', () => {
		const rest: SignWithSchnorrParams = {
			derivationPath: ['test'],
			keyId: SOLANA_KEY_ID,
			message: Uint8Array.from([4, 5, 6])
		};

		const mockParams: CanisterApiFunctionParams<SignWithSchnorrParams> = {
			...baseParams,
			...rest
		};

		const mockResponse = Uint8Array.from([1, 2, 3]);

		beforeEach(() => {
			signerCanisterMock.signWithSchnorr.mockResolvedValue(mockResponse);
		});

		it('should successfully call signWithSchnorr endpoint', async () => {
			const result = await signWithSchnorr(mockParams);

			expect(result).toEqual(mockResponse);
			expect(signerCanisterMock.signWithSchnorr).toHaveBeenCalledExactlyOnceWith(rest);
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(signWithSchnorr({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if signWithSchnorr throws', async () => {
			signerCanisterMock.signWithSchnorr.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(signWithSchnorr(mockParams)).rejects.toThrow();
		});
	});

	describe('genericSignWithEcdsa', () => {
		const keyId: EcdsaKeyId = { curve: { secp256k1: null }, name: 'key_1' };
		const rest: GenericSignWithEcdsaParams = {
			derivationPath: ['test'],
			keyId,
			messageHash: Uint8Array.from([7, 8, 9])
		};

		const mockParams: CanisterApiFunctionParams<GenericSignWithEcdsaParams> = {
			...baseParams,
			...rest
		};

		const mockResponse = Uint8Array.from([1, 2, 3]);

		beforeEach(() => {
			signerCanisterMock.genericSignWithEcdsa.mockResolvedValue(mockResponse);
		});

		it('should successfully call genericSignWithEcdsa endpoint', async () => {
			const result = await genericSignWithEcdsa(mockParams);

			expect(result).toEqual(mockResponse);
			expect(signerCanisterMock.genericSignWithEcdsa).toHaveBeenCalledExactlyOnceWith(rest);
		});

		it('should throw an error if identity is undefined', async () => {
			await expect(genericSignWithEcdsa({ ...mockParams, identity: undefined })).rejects.toThrow();
		});

		it('should throw an error if genericSignWithEcdsa throws', async () => {
			signerCanisterMock.genericSignWithEcdsa.mockImplementation(() => {
				throw new Error('mock-error');
			});

			await expect(genericSignWithEcdsa(mockParams)).rejects.toThrow();
		});
	});

	describe('insufficient allowance', () => {
		const ledger = Principal.fromText('um5iw-rqaaa-aaaaq-qaaba-cai');

		const insufficientAllowance = () =>
			new SignerCanisterPaymentError({
				LedgerWithdrawFromError: { error: { InsufficientAllowance: { allowance: 5n } }, ledger }
			});

		const insufficientFunds = () =>
			new SignerCanisterPaymentError({
				LedgerWithdrawFromError: { error: { InsufficientFunds: { balance: 1n } }, ledger }
			});

		const signParams = { ...baseParams, message: 'test' };

		let toastSpy: MockInstance;

		beforeEach(() => {
			toastSpy = vi.spyOn(allowanceToastStore, 'set');
		});

		it('should repeat the call once after a new allowance, and return its result', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockResolvedValueOnce('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(requestAllowanceAfterInsufficientAllowance).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				allowance: 5n
			});
			expect(signerCanisterMock.personalSign).toHaveBeenCalledTimes(2);
			expect(toastSpy).not.toHaveBeenCalled();
			expect(trackChargedCallInsufficientAllowance).toHaveBeenCalledExactlyOnceWith({
				method: 'eth_personal_sign'
			});
		});

		it('should throw the error as it was, without a repeat, when no new allowance came through', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
			const err = insufficientAllowance();
			signerCanisterMock.personalSign.mockRejectedValue(err);

			await expect(signMessage(signParams)).rejects.toBe(err);

			expect(signerCanisterMock.personalSign).toHaveBeenCalledOnce();
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue' });
		});

		it('should say the call costs more than the allowance after a skipped request with no larger allowance', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('exceeded');
			const err = insufficientAllowance();
			signerCanisterMock.personalSign.mockRejectedValue(err);

			await expect(signMessage(signParams)).rejects.toBe(err);

			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'exceeded' });
		});

		it('should say the call costs more than the allowance when the repeat is refused for it again', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			const repeatErr = insufficientAllowance();
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockRejectedValueOnce(repeatErr);

			await expect(signMessage(signParams)).rejects.toBe(repeatErr);

			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'exceeded' });
			expect(trackChargedCallInsufficientAllowance).toHaveBeenCalledTimes(2);
			expect(requestAllowanceAfterInsufficientAllowance).toHaveBeenCalledOnce();
		});

		it('should throw any other failure of the repeat without a toast', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			const repeatErr = new Error('test');
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockRejectedValueOnce(repeatErr);

			await expect(signMessage(signParams)).rejects.toBe(repeatErr);

			expect(toastSpy).not.toHaveBeenCalled();
		});

		it('should repeat a Schnorr call that throws the canister error as it is', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			const signature = Uint8Array.from([1, 2, 3]);
			signerCanisterMock.signWithSchnorr
				.mockRejectedValueOnce({ PaymentError: insufficientAllowance().paymentError })
				.mockResolvedValueOnce(signature);

			await expect(
				signWithSchnorr({
					...baseParams,
					derivationPath: ['test'],
					keyId: SOLANA_KEY_ID,
					message: Uint8Array.from([4, 5, 6])
				})
			).resolves.toEqual(signature);

			expect(requestAllowanceAfterInsufficientAllowance).toHaveBeenCalledOnce();
			expect(trackChargedCallInsufficientAllowance).toHaveBeenCalledExactlyOnceWith({
				method: 'schnorr_sign'
			});
		});

		it('should pass any other payment error through without a request', async () => {
			const unavailable = new SignerCanisterPaymentError({
				LedgerWithdrawFromError: { error: { TemporarilyUnavailable: null }, ledger }
			});
			signerCanisterMock.personalSign.mockRejectedValue(unavailable);

			await expect(signMessage(signParams)).rejects.toBe(unavailable);

			expect(requestAllowanceAfterInsufficientAllowance).not.toHaveBeenCalled();
			expect(reportOisyCyclesShort).not.toHaveBeenCalled();
			expect(trackChargedCallInsufficientAllowance).not.toHaveBeenCalled();
			expect(trackChargedCallInsufficientFunds).not.toHaveBeenCalled();
		});

		it('should report OISY’s cycles as short, without a request or a repeat, when its account can’t cover the call', async () => {
			const err = insufficientFunds();
			signerCanisterMock.personalSign.mockRejectedValue(err);

			await expect(signMessage(signParams)).rejects.toBe(err);

			expect(reportOisyCyclesShort).toHaveBeenCalledOnce();
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue' });
			expect(requestAllowanceAfterInsufficientAllowance).not.toHaveBeenCalled();
			expect(signerCanisterMock.personalSign).toHaveBeenCalledOnce();
			expect(trackChargedCallInsufficientAllowance).not.toHaveBeenCalled();
			expect(trackChargedCallInsufficientFunds).toHaveBeenCalledExactlyOnceWith({
				method: 'eth_personal_sign'
			});
		});

		it('should report OISY’s cycles as short, not the call as too costly, when the repeat fails for them', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			const repeatErr = insufficientFunds();
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockRejectedValueOnce(repeatErr);

			await expect(signMessage(signParams)).rejects.toBe(repeatErr);

			expect(reportOisyCyclesShort).toHaveBeenCalledOnce();
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue' });
			expect(trackChargedCallInsufficientFunds).toHaveBeenCalledExactlyOnceWith({
				method: 'eth_personal_sign'
			});
		});

		it('should pass any other error through without a request', async () => {
			const err = new Error('test');
			signerCanisterMock.personalSign.mockRejectedValue(err);

			await expect(signMessage(signParams)).rejects.toBe(err);

			expect(requestAllowanceAfterInsufficientAllowance).not.toHaveBeenCalled();
		});

		it('should send BTC once more after a new allowance, as the refused send broadcast nothing', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			const sent: SendBtcResponse = { txid: 'txid' };
			signerCanisterMock.sendBtc
				.mockRejectedValueOnce(insufficientAllowance())
				.mockResolvedValueOnce(sent);

			await expect(sendBtc({ ...baseParams, ...sendBtcParams })).resolves.toEqual(sent);

			expect(requestAllowanceAfterInsufficientAllowance).toHaveBeenCalledOnce();
			expect(signerCanisterMock.sendBtc).toHaveBeenCalledTimes(2);
			expect(signerCanisterMock.sendBtc).toHaveBeenNthCalledWith(2, sendBtcParams);
		});

		it('should pass a BTC send’s transport error through without a request or a repeat, as it may have broadcast', async () => {
			const err = new Error('Request timed out');
			signerCanisterMock.sendBtc.mockRejectedValue(err);

			await expect(sendBtc({ ...baseParams, ...sendBtcParams })).rejects.toBe(err);

			expect(requestAllowanceAfterInsufficientAllowance).not.toHaveBeenCalled();
			expect(signerCanisterMock.sendBtc).toHaveBeenCalledOnce();
		});
	});

	describe('own cycles', () => {
		const ledger = Principal.fromText('um5iw-rqaaa-aaaaq-qaaba-cai');

		const insufficientAllowance = () =>
			new SignerCanisterPaymentError({
				LedgerWithdrawFromError: { error: { InsufficientAllowance: { allowance: 5n } }, ledger }
			});

		const insufficientFunds = () =>
			new SignerCanisterPaymentError({
				LedgerWithdrawFromError: { error: { InsufficientFunds: { balance: 1n } }, ledger }
			});

		const signParams = { ...baseParams, message: 'test' };

		const ownCyclesSignerMock = mock<SignerCanister>();

		let toastSpy: MockInstance;

		beforeEach(() => {
			toastSpy = vi.spyOn(allowanceToastStore, 'set');

			signerCanisterMock.payingWithOwnCycles.mockReturnValue(ownCyclesSignerMock);
			vi.mocked(isAllowanceRequestInCooldown).mockReturnValue(false);
			vi.mocked(canPayWithOwnCycles).mockResolvedValue(true);
		});

		it('should pay with own cycles after a refused request, and say so in the allowance-issue toast', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
			signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockResolvedValue('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(signerCanisterMock.personalSign).toHaveBeenCalledOnce();
			expect(ownCyclesSignerMock.personalSign).toHaveBeenCalledExactlyOnceWith({
				message: 'test'
			});
			expect(canPayWithOwnCycles).toHaveBeenCalledExactlyOnceWith({ identity: mockIdentity });
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue', ownCycles: true });
		});

		it('should pay with own cycles, without a toast, for a call that costs more than the allowance covers', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('exceeded');
			signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockResolvedValue('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(toastSpy).not.toHaveBeenCalled();
		});

		it('should pay with own cycles, without a toast, when the repeat with a new allowance is refused for it again', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockRejectedValueOnce(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockResolvedValue('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(signerCanisterMock.personalSign).toHaveBeenCalledTimes(2);
			expect(trackChargedCallInsufficientAllowance).toHaveBeenCalledTimes(2);
			expect(toastSpy).not.toHaveBeenCalled();
		});

		it('should pay with own cycles, without a request, when OISY’s cycles account can’t cover the call', async () => {
			signerCanisterMock.personalSign.mockRejectedValue(insufficientFunds());
			ownCyclesSignerMock.personalSign.mockResolvedValue('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(requestAllowanceAfterInsufficientAllowance).not.toHaveBeenCalled();
			expect(reportOisyCyclesShort).toHaveBeenCalledOnce();
			expect(trackChargedCallInsufficientFunds).toHaveBeenCalledExactlyOnceWith({
				method: 'eth_personal_sign'
			});
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue', ownCycles: true });
		});

		it('should pay with own cycles when the repeat with a new allowance finds OISY’s cycles account short', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockRejectedValueOnce(insufficientFunds());
			ownCyclesSignerMock.personalSign.mockResolvedValue('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(signerCanisterMock.personalSign).toHaveBeenCalledTimes(2);
			expect(reportOisyCyclesShort).toHaveBeenCalledOnce();
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue', ownCycles: true });
		});

		it('should not pay with own cycles after a granted request', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
			signerCanisterMock.personalSign
				.mockRejectedValueOnce(insufficientAllowance())
				.mockResolvedValueOnce('signed');

			await expect(signMessage(signParams)).resolves.toBe('signed');

			expect(ownCyclesSignerMock.personalSign).not.toHaveBeenCalled();
			expect(canPayWithOwnCycles).not.toHaveBeenCalled();
		});

		it('should fail as before when no approval is left', async () => {
			vi.mocked(canPayWithOwnCycles).mockResolvedValue(false);
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
			const err = insufficientAllowance();
			signerCanisterMock.personalSign.mockRejectedValue(err);

			await expect(signMessage(signParams)).rejects.toBe(err);

			expect(ownCyclesSignerMock.personalSign).not.toHaveBeenCalled();
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue' });
		});

		it('should fail with the usage-credits error when own cycles run short, and show the toast for the outcome', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
			signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockRejectedValue(insufficientFunds());

			await expect(signMessage(signParams)).rejects.toBeInstanceOf(OwnCyclesShortError);

			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue' });
		});

		describe('for the BTC balance read', () => {
			const balanceParams = { ...baseParams, network, minConfirmations: 6 };

			it('should never pay with own cycles after a refused request', async () => {
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
				const err = insufficientAllowance();
				signerCanisterMock.getBtcBalance.mockRejectedValue(err);

				await expect(getBtcBalance(balanceParams)).rejects.toBe(err);

				expect(ownCyclesSignerMock.getBtcBalance).not.toHaveBeenCalled();
				expect(canPayWithOwnCycles).not.toHaveBeenCalled();
			});

			it('should read with the allowance, not own cycles, in the cooldown', async () => {
				vi.mocked(isAllowanceRequestInCooldown).mockReturnValue(true);
				signerCanisterMock.getBtcBalance.mockResolvedValue(123n);

				await expect(getBtcBalance(balanceParams)).resolves.toBe(123n);

				expect(ownCyclesSignerMock.getBtcBalance).not.toHaveBeenCalled();
				expect(canPayWithOwnCycles).not.toHaveBeenCalled();
			});
		});

		it('should count a call that runs out of the approval with own cycles too', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
			signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockRejectedValue(insufficientAllowance());

			await expect(signMessage(signParams)).rejects.toBeInstanceOf(OwnCyclesShortError);

			expect(trackChargedCallInsufficientAllowance).toHaveBeenCalledTimes(2);
			expect(trackChargedCallInsufficientAllowance).toHaveBeenLastCalledWith({
				method: 'eth_personal_sign'
			});
		});

		it('should not count a call that runs short on the TCYCLES balance with own cycles', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
			signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockRejectedValue(insufficientFunds());

			await expect(signMessage(signParams)).rejects.toBeInstanceOf(OwnCyclesShortError);

			expect(trackChargedCallInsufficientAllowance).toHaveBeenCalledOnce();
		});

		it('should throw any other failure with own cycles as it was', async () => {
			vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('exceeded');
			const ownErr = new Error('test');
			signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
			ownCyclesSignerMock.personalSign.mockRejectedValue(ownErr);

			await expect(signMessage(signParams)).rejects.toBe(ownErr);

			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'exceeded' });
		});

		describe('in the cooldown after a refused request', () => {
			beforeEach(() => {
				vi.mocked(isAllowanceRequestInCooldown).mockReturnValue(true);
			});

			it('should try the OISY allowance first, and not pay with own cycles when it covers the call', async () => {
				signerCanisterMock.personalSign.mockResolvedValue('signed');

				await expect(signMessage(signParams)).resolves.toBe('signed');

				expect(signerCanisterMock.personalSign).toHaveBeenCalledOnce();
				expect(ownCyclesSignerMock.personalSign).not.toHaveBeenCalled();
				expect(canPayWithOwnCycles).not.toHaveBeenCalled();
			});

			it('should pay with own cycles once the OISY allowance refuses the call', async () => {
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
				signerCanisterMock.personalSign.mockRejectedValue(insufficientAllowance());
				ownCyclesSignerMock.personalSign.mockResolvedValue('signed');

				await expect(signMessage(signParams)).resolves.toBe('signed');

				expect(signerCanisterMock.personalSign).toHaveBeenCalledOnce();
				expect(ownCyclesSignerMock.personalSign).toHaveBeenCalledOnce();
			});
		});

		describe('for a call that opts out of them', () => {
			const balanceParams = { ...baseParams, network, withOwnCycles: false };

			it('should fail with the allowance error after a refused request, without reading the approval', async () => {
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
				const err = insufficientAllowance();
				signerCanisterMock.getBtcBalance.mockRejectedValue(err);

				await expect(getBtcBalance(balanceParams)).rejects.toBe(err);

				expect(requestAllowanceAfterInsufficientAllowance).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					allowance: 5n
				});
				expect(canPayWithOwnCycles).not.toHaveBeenCalled();
				expect(ownCyclesSignerMock.getBtcBalance).not.toHaveBeenCalled();
			});

			it('should fail with the allowance error for a call that costs more than the allowance covers', async () => {
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('exceeded');
				const err = insufficientAllowance();
				signerCanisterMock.getBtcBalance.mockRejectedValue(err);

				await expect(getBtcBalance(balanceParams)).rejects.toBe(err);

				expect(ownCyclesSignerMock.getBtcBalance).not.toHaveBeenCalled();
			});

			it('should still repeat the call after a granted request', async () => {
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('repeat');
				signerCanisterMock.getBtcBalance
					.mockRejectedValueOnce(insufficientAllowance())
					.mockResolvedValueOnce(123n);

				await expect(getBtcBalance(balanceParams)).resolves.toBe(123n);

				expect(signerCanisterMock.getBtcBalance).toHaveBeenCalledTimes(2);
			});

			it('should try the allowance in the cooldown after a refused request', async () => {
				vi.mocked(isAllowanceRequestInCooldown).mockReturnValue(true);
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
				signerCanisterMock.getBtcBalance.mockResolvedValue(123n);

				await expect(getBtcBalance(balanceParams)).resolves.toBe(123n);

				expect(ownCyclesSignerMock.getBtcBalance).not.toHaveBeenCalled();
				expect(canPayWithOwnCycles).not.toHaveBeenCalled();
			});

			it('should pay the balance read with own cycles when it does not opt out', async () => {
				vi.mocked(requestAllowanceAfterInsufficientAllowance).mockResolvedValue('refused');
				signerCanisterMock.getBtcBalance.mockRejectedValue(insufficientAllowance());
				ownCyclesSignerMock.getBtcBalance.mockResolvedValue(123n);

				await expect(getBtcBalance({ ...baseParams, network })).resolves.toBe(123n);

				expect(canPayWithOwnCycles).toHaveBeenCalledExactlyOnceWith({ identity: mockIdentity });
			});
		});
	});
});
