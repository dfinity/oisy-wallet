import * as btcPendingSentTransactionsServices from '$btc/services/btc-pending-sent-transactions.services';
import {
	handleBtcValidationError,
	sendBtc,
	sendBtcScriptOutputs,
	signBtc,
	validateBtcSend,
	type SendBtcParams,
	type SendBtcScriptOutputsParams
} from '$btc/services/btc-send.services';
import * as btcSignServices from '$btc/services/btc-sign.services';
import * as btcUtxosService from '$btc/services/btc-utxos.service';
import {
	BtcBroadcastUnconfirmedError,
	BtcSendValidationError,
	BtcValidationError,
	type UtxosFee
} from '$btc/types/btc-send';
import * as btcPsbtUtils from '$btc/utils/btc-psbt.utils';
import { convertNumberToSatoshis } from '$btc/utils/btc-send.utils';
import * as btcUtxosUtils from '$btc/utils/btc-utxos.utils';
import * as btcUtils from '$icp/utils/btc.utils';
import * as backendAPI from '$lib/api/backend.api';
import * as signerAPI from '$lib/api/signer.api';
import { BtcBroadcastTransactionCanisterError } from '$lib/canisters/errors';
import { ZERO } from '$lib/constants/app.constants';
import { i18n } from '$lib/stores/i18n.store';
import * as toastsStore from '$lib/stores/toasts.store';
import { mapToSignerBitcoinNetwork } from '$lib/utils/network.utils';
import * as walletUtils from '$lib/utils/wallet.utils';
import { mockUtxosFee } from '$tests/mocks/btc.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { btcSendViaBackend } from '$tests/utils/btc-env.test-utils';
import { toNullable } from '@dfinity/utils';
import type { CkBtcMinterDid } from '@icp-sdk/canisters/ckbtc';
import type { Psbt } from 'bitcoinjs-lib';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

// Mock environment variables (same as btc-utxos.service.spec.ts)
vi.mock('$env/networks/networks.icrc.env', () => ({
	IC_CKBTC_MINTER_CANISTER_ID: 'rdmx6-jaaaa-aaaah-qcaiq-cai',
	BITCOIN_CANISTER_IDS: {
		'rdmx6-jaaaa-aaaah-qcaiq-cai': 'ghsi2-tqaaa-aaaan-aaaca-cai'
	}
}));

describe('btc-send.services', () => {
	const defaultParams = {
		onProgress: () => {},
		utxosFee: mockUtxosFee,
		network: 'mainnet',
		source: 'address',
		destination: 'address',
		identity: mockIdentity,
		amount: 10
	} as SendBtcParams;
	const txid = 'txid;';
	const error = new Error('test error');

	beforeEach(() => {});

	describe('handleBtcValidationError', () => {
		let spyToastsError: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();
			spyToastsError = vi.spyOn(toastsStore, 'toastsError').mockReturnValue(Symbol('toast'));
		});

		it('should not toast for AuthenticationRequired', () => {
			handleBtcValidationError({
				err: new BtcValidationError(BtcSendValidationError.AuthenticationRequired)
			});

			expect(spyToastsError).not.toHaveBeenCalled();
		});

		it.each([
			{ type: BtcSendValidationError.NoNetworkId, text: get(i18n).send.error.no_btc_network_id },
			{
				type: BtcSendValidationError.InvalidDestination,
				text: get(i18n).send.assertion.destination_address_invalid
			},
			{ type: BtcSendValidationError.InvalidAmount, text: get(i18n).send.assertion.amount_invalid },
			{
				type: BtcSendValidationError.UtxoFeeMissing,
				text: get(i18n).send.assertion.utxos_fee_missing
			},
			{
				type: BtcSendValidationError.TokenUndefined,
				text: get(i18n).tokens.error.unexpected_undefined
			},
			{
				type: BtcSendValidationError.InsufficientBalance,
				text: get(i18n).send.assertion.btc_insufficient_balance
			},
			{
				type: BtcSendValidationError.InsufficientBalanceForFee,
				text: get(i18n).send.assertion.btc_insufficient_balance_for_fee
			},
			{
				type: BtcSendValidationError.InvalidUtxoData,
				text: get(i18n).send.assertion.btc_invalid_utxo_data
			},
			{ type: BtcSendValidationError.UtxoLocked, text: get(i18n).send.assertion.btc_utxo_locked },
			{
				type: BtcSendValidationError.InvalidFeeCalculation,
				text: get(i18n).send.assertion.btc_invalid_fee_calculation
			},
			{
				type: BtcSendValidationError.MinimumBalance,
				text: get(i18n).send.assertion.minimum_btc_amount
			},
			{
				type: BtcSendValidationError.PendingTransactionsNotAvailable,
				text: get(i18n).send.assertion.pending_transactions_not_available
			}
		])('should toast the mapped message for $type', ({ type, text }) => {
			handleBtcValidationError({ err: new BtcValidationError(type) });

			expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text }
			});
		});

		it('should toast the unexpected error with err for an unmapped type', () => {
			const err = new BtcValidationError('unknown_error_type' as BtcSendValidationError);

			handleBtcValidationError({ err });

			expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text: get(i18n).send.error.unexpected },
				err
			});
		});
	});

	describe('signBtc', () => {
		const signParams = {
			utxosFee: mockUtxosFee,
			network: 'mainnet' as const,
			identity: mockIdentity,
			satoshisAmount: 1_000n,
			destination: 'address'
		};
		const signed = { txid, signed_transaction_hex: 'hex' };

		let allowSigningSpy: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			allowSigningSpy = vi.spyOn(backendAPI, 'allowSigning').mockResolvedValue({
				response: { status: { Skipped: null }, allowed_cycles: 1_000_000_000_000n }
			});
		});

		it('should renew the signing allowance before the signer signs', async () => {
			const signBtcApiSpy = vi.spyOn(signerAPI, 'signBtc').mockResolvedValue(signed);

			await expect(signBtc(signParams)).resolves.toEqual(signed);

			expect(allowSigningSpy).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				iiDelegationChain: []
			});
			expect(allowSigningSpy.mock.invocationCallOrder[0]).toBeLessThan(
				signBtcApiSpy.mock.invocationCallOrder[0]
			);
		});

		it('should still sign when renewing the signing allowance fails', async () => {
			allowSigningSpy.mockRejectedValue(error);
			const signBtcApiSpy = vi.spyOn(signerAPI, 'signBtc').mockResolvedValue(signed);

			await expect(signBtc(signParams)).resolves.toEqual(signed);

			expect(signBtcApiSpy).toHaveBeenCalledOnce();
		});
	});

	describe('sendBtc', () => {
		let allowSigningSpy: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			allowSigningSpy = vi.spyOn(backendAPI, 'allowSigning').mockResolvedValue({
				response: { status: { Skipped: null }, allowed_cycles: 1_000_000_000_000n }
			});
		});

		it('should renew the signing allowance before the signer sends', async () => {
			vi.spyOn(backendAPI, 'addPendingBtcTransaction').mockResolvedValue({ response: true });
			const sendBtcApiSpy = vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });

			await sendBtc(defaultParams);

			expect(allowSigningSpy).toHaveBeenCalledExactlyOnceWith({
				identity: defaultParams.identity,
				iiDelegationChain: []
			});
			expect(allowSigningSpy.mock.invocationCallOrder[0]).toBeLessThan(
				sendBtcApiSpy.mock.invocationCallOrder[0]
			);
		});

		it('should still send when renewing the signing allowance fails', async () => {
			allowSigningSpy.mockRejectedValue(error);
			vi.spyOn(backendAPI, 'addPendingBtcTransaction').mockResolvedValue({ response: true });
			const sendBtcApiSpy = vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });

			await expect(sendBtc(defaultParams)).resolves.toBe(txid);

			expect(sendBtcApiSpy).toHaveBeenCalledOnce();
		});

		it('should call all required functions', async () => {
			const addPendingBtcTransactionSpy = vi
				.spyOn(backendAPI, 'addPendingBtcTransaction')
				.mockResolvedValue({ response: true });
			const sendBtcApiSpy = vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });
			const txidStringToUint8ArraySpy = vi
				.spyOn(btcUtils, 'txidStringToUint8Array')
				.mockReturnValue(new Uint8Array());
			const onProgressSpy = vi.spyOn(defaultParams, 'onProgress');

			const result = await sendBtc(defaultParams);

			expect(result).toBe(txid);

			expect(onProgressSpy).toHaveBeenCalled();

			expect(sendBtcApiSpy).toHaveBeenCalledExactlyOnceWith({
				identity: defaultParams.identity,
				network: mapToSignerBitcoinNetwork({ network: defaultParams.network }),
				feeSatoshis: toNullable(defaultParams.utxosFee.feeSatoshis),
				utxosToSpend: defaultParams.utxosFee.utxos,
				outputs: [
					{
						destination_address: defaultParams.destination,
						sent_satoshis: convertNumberToSatoshis({ amount: defaultParams.amount })
					}
				]
			});

			expect(onProgressSpy).toHaveBeenCalled();

			expect(txidStringToUint8ArraySpy).toHaveBeenCalledWith(txid);

			expect(addPendingBtcTransactionSpy).toHaveBeenCalledExactlyOnceWith({
				identity: defaultParams.identity,
				network: mapToSignerBitcoinNetwork({ network: defaultParams.network }),
				txId: new Uint8Array(),
				utxos: defaultParams.utxosFee.utxos,
				iiDelegationChain: []
			});
		});

		it('should throw if signer sendBtc throws', async () => {
			vi.spyOn(signerAPI, 'sendBtc').mockImplementation(async () => {
				await Promise.resolve();
				throw error;
			});

			const res = sendBtc(defaultParams);

			await expect(res).rejects.toThrow(error);
		});

		it('should hand the txid over on broadcast, before the pending-transaction bookkeeping', async () => {
			const addPendingBtcTransactionSpy = vi
				.spyOn(backendAPI, 'addPendingBtcTransaction')
				.mockResolvedValue({ response: true });
			vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });

			const onBroadcast = vi.fn(() => {
				expect(addPendingBtcTransactionSpy).not.toHaveBeenCalled();
			});

			await sendBtc({ ...defaultParams, onBroadcast });

			expect(onBroadcast).toHaveBeenCalledExactlyOnceWith({ txid });
			expect(addPendingBtcTransactionSpy).toHaveBeenCalledOnce();
		});

		// The bookkeeping protects this flow's own invariants — the spent UTXOs are
		// recorded as pending — so a failing callback must not derail it.
		it('should not let a throwing onBroadcast skip the bookkeeping', async () => {
			const addPendingBtcTransactionSpy = vi
				.spyOn(backendAPI, 'addPendingBtcTransaction')
				.mockResolvedValue({ response: true });
			vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });

			const result = await sendBtc({
				...defaultParams,
				onBroadcast: () => {
					throw error;
				}
			});

			expect(result).toBe(txid);
			expect(addPendingBtcTransactionSpy).toHaveBeenCalledOnce();
		});

		it('should throw if backend addPendingBtcTransaction throws', async () => {
			vi.spyOn(backendAPI, 'addPendingBtcTransaction').mockImplementation(async () => {
				await Promise.resolve();
				throw error;
			});

			const res = sendBtc(defaultParams);

			await expect(res).rejects.toThrow(error);
		});
	});

	describe('sendBtc through the backend', () => {
		const signed = { txid: 'signed-txid', hex: '0001', bytes: Uint8Array.from([0, 1]) };
		const psbt = {} as Psbt;

		let buildBtcSendPsbtSpy: MockInstance;
		let signAndFinalizeBtcPsbtSpy: MockInstance;
		let broadcastBtcTransactionSpy: MockInstance;
		let signerSendBtcSpy: MockInstance;
		let addPendingBtcTransactionSpy: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			btcSendViaBackend.enabled = true;

			buildBtcSendPsbtSpy = vi.spyOn(btcPsbtUtils, 'buildBtcSendPsbt').mockReturnValue(psbt);
			signAndFinalizeBtcPsbtSpy = vi
				.spyOn(btcSignServices, 'signAndFinalizeBtcPsbt')
				.mockResolvedValue(signed);
			broadcastBtcTransactionSpy = vi
				.spyOn(backendAPI, 'broadcastBtcTransaction')
				.mockResolvedValue({ txid: Uint8Array.from([1]) });
			signerSendBtcSpy = vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });
			addPendingBtcTransactionSpy = vi
				.spyOn(backendAPI, 'addPendingBtcTransaction')
				.mockResolvedValue({ response: true });
		});

		it('should build, sign and broadcast through the backend, and record nothing after', async () => {
			const onProgress = vi.fn();

			const result = await sendBtc({ ...defaultParams, onProgress });

			expect(result).toBe(signed.txid);
			expect(buildBtcSendPsbtSpy).toHaveBeenCalledExactlyOnceWith({
				utxos: defaultParams.utxosFee.utxos,
				outputs: [
					{
						destination: defaultParams.destination,
						amount: convertNumberToSatoshis({ amount: defaultParams.amount })
					}
				],
				changeAddress: defaultParams.source,
				feeSatoshis: defaultParams.utxosFee.feeSatoshis,
				network: defaultParams.network
			});
			expect(signAndFinalizeBtcPsbtSpy).toHaveBeenCalledExactlyOnceWith({
				psbt,
				identity: defaultParams.identity
			});
			expect(broadcastBtcTransactionSpy).toHaveBeenCalledExactlyOnceWith({
				identity: defaultParams.identity,
				network: mapToSignerBitcoinNetwork({ network: defaultParams.network }),
				transaction: signed.bytes,
				iiDelegationChain: []
			});
			expect(onProgress).toHaveBeenCalledTimes(2);
			expect(signerSendBtcSpy).not.toHaveBeenCalled();
			expect(addPendingBtcTransactionSpy).not.toHaveBeenCalled();
		});

		it('should keep the Chain Fusion Signer with the flag off', async () => {
			btcSendViaBackend.enabled = false;

			const result = await sendBtc(defaultParams);

			expect(result).toBe(txid);
			expect(signerSendBtcSpy).toHaveBeenCalledOnce();
			expect(addPendingBtcTransactionSpy).toHaveBeenCalledOnce();
			expect(broadcastBtcTransactionSpy).not.toHaveBeenCalled();
			expect(signAndFinalizeBtcPsbtSpy).not.toHaveBeenCalled();
		});

		it('should run beforeBroadcast with the txid, after signing and before the broadcast', async () => {
			const beforeBroadcast = vi.fn(() => {
				expect(signAndFinalizeBtcPsbtSpy).toHaveBeenCalledOnce();
				expect(broadcastBtcTransactionSpy).not.toHaveBeenCalled();

				return Promise.resolve();
			});
			const onBroadcast = vi.fn();

			await sendBtc({ ...defaultParams, beforeBroadcast, onBroadcast });

			expect(beforeBroadcast).toHaveBeenCalledExactlyOnceWith({ txid: signed.txid });
			expect(onBroadcast).toHaveBeenCalledExactlyOnceWith({ txid: signed.txid });
		});

		it('should broadcast nothing when beforeBroadcast rejects', async () => {
			const beforeBroadcast = vi.fn().mockRejectedValue(error);

			await expect(sendBtc({ ...defaultParams, beforeBroadcast })).rejects.toThrow(error);

			expect(broadcastBtcTransactionSpy).not.toHaveBeenCalled();
		});

		it('should reject with the backend typed answer, and not call onBroadcast', async () => {
			const refusal = new BtcBroadcastTransactionCanisterError(
				{ FeeTooLow: null },
				'btc_broadcast_transaction: FeeTooLow'
			);
			broadcastBtcTransactionSpy.mockRejectedValue(refusal);
			const onBroadcast = vi.fn();

			await expect(sendBtc({ ...defaultParams, onBroadcast })).rejects.toBe(refusal);

			expect(onBroadcast).not.toHaveBeenCalled();
		});

		it('should reject as unconfirmed when the broadcast fails with no typed answer', async () => {
			broadcastBtcTransactionSpy.mockRejectedValue(error);

			const res = sendBtc(defaultParams);

			await expect(res).rejects.toBeInstanceOf(BtcBroadcastUnconfirmedError);
			await expect(res).rejects.toHaveProperty('cause', error);
		});

		it('should resolve once broadcast though the progress callback throws after it', async () => {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			const waitAndTriggerWalletSpy = vi
				.spyOn(walletUtils, 'waitAndTriggerWallet')
				.mockResolvedValue(undefined);
			const onProgress = vi
				.fn()
				.mockImplementationOnce(() => undefined)
				.mockImplementationOnce(() => {
					throw error;
				});

			const result = await sendBtc({ ...defaultParams, onProgress });

			expect(result).toBe(signed.txid);
			expect(broadcastBtcTransactionSpy).toHaveBeenCalledOnce();
			expect(onProgress).toHaveBeenCalledTimes(2);
			expect(waitAndTriggerWalletSpy).toHaveBeenCalledOnce();
		});

		it('should resolve once broadcast, whatever onBroadcast and the wallet refresh do', async () => {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			vi.spyOn(walletUtils, 'waitAndTriggerWallet').mockRejectedValue(error);

			const result = await sendBtc({
				...defaultParams,
				onBroadcast: () => {
					throw error;
				}
			});

			expect(result).toBe(signed.txid);
		});
	});

	describe('sendBtcScriptOutputs', () => {
		const signed = { txid: 'signed-txid', hex: '0001', bytes: Uint8Array.from([0, 1]) };
		const psbt = {} as Psbt;

		const { destination: _destination, amount: _amount, ...commonParams } = defaultParams;

		const params: SendBtcScriptOutputsParams = {
			...commonParams,
			layout: {
				outputs: [
					{ script: Uint8Array.from([0x00, 0x14, ...new Array(20).fill(1)]), value: 997_500n },
					{ script: Uint8Array.from([0x6a, 0x01, 0x05]), value: ZERO },
					{ script: Uint8Array.from([0x00, 0x14, ...new Array(20).fill(2)]), value: 2_500n }
				],
				changeIndex: 2,
				sequence: 0xfffffffd
			}
		};

		let buildBtcScriptOutputsPsbtSpy: MockInstance;
		let buildBtcSendPsbtSpy: MockInstance;
		let signAndFinalizeBtcPsbtSpy: MockInstance;
		let broadcastBtcTransactionSpy: MockInstance;
		let signerSendBtcSpy: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			btcSendViaBackend.enabled = true;

			buildBtcScriptOutputsPsbtSpy = vi
				.spyOn(btcPsbtUtils, 'buildBtcScriptOutputsPsbt')
				.mockReturnValue(psbt);
			buildBtcSendPsbtSpy = vi.spyOn(btcPsbtUtils, 'buildBtcSendPsbt');
			signAndFinalizeBtcPsbtSpy = vi
				.spyOn(btcSignServices, 'signAndFinalizeBtcPsbt')
				.mockResolvedValue(signed);
			broadcastBtcTransactionSpy = vi
				.spyOn(backendAPI, 'broadcastBtcTransaction')
				.mockResolvedValue({ txid: Uint8Array.from([1]) });
			signerSendBtcSpy = vi.spyOn(signerAPI, 'sendBtc').mockResolvedValue({ txid });
			vi.spyOn(walletUtils, 'waitAndTriggerWallet').mockResolvedValue(undefined);
		});

		it('should build the layout around the change, sign it and broadcast it through the backend', async () => {
			const onProgress = vi.fn();

			const result = await sendBtcScriptOutputs({ ...params, onProgress });

			expect(result).toBe(signed.txid);
			expect(buildBtcScriptOutputsPsbtSpy).toHaveBeenCalledExactlyOnceWith({
				utxos: params.utxosFee.utxos,
				outputs: params.layout.outputs,
				changeIndex: params.layout.changeIndex,
				changeAddress: params.source,
				feeSatoshis: params.utxosFee.feeSatoshis,
				network: params.network,
				sequence: params.layout.sequence
			});
			expect(buildBtcSendPsbtSpy).not.toHaveBeenCalled();
			expect(signAndFinalizeBtcPsbtSpy).toHaveBeenCalledExactlyOnceWith({
				psbt,
				identity: params.identity
			});
			expect(broadcastBtcTransactionSpy).toHaveBeenCalledExactlyOnceWith({
				identity: params.identity,
				network: mapToSignerBitcoinNetwork({ network: params.network }),
				transaction: signed.bytes,
				iiDelegationChain: []
			});
			expect(onProgress).toHaveBeenCalledTimes(2);
		});

		it('should refuse with the flag off, before building or signing anything', async () => {
			btcSendViaBackend.enabled = false;

			await expect(sendBtcScriptOutputs(params)).rejects.toThrow(
				'A BTC send with script outputs is broadcast through the backend only'
			);

			expect(buildBtcScriptOutputsPsbtSpy).not.toHaveBeenCalled();
			expect(signAndFinalizeBtcPsbtSpy).not.toHaveBeenCalled();
			expect(signerSendBtcSpy).not.toHaveBeenCalled();
		});

		it('should run beforeBroadcast with the txid, after signing and before the broadcast', async () => {
			const beforeBroadcast = vi.fn(() => {
				expect(signAndFinalizeBtcPsbtSpy).toHaveBeenCalledOnce();
				expect(broadcastBtcTransactionSpy).not.toHaveBeenCalled();

				return Promise.resolve();
			});

			await sendBtcScriptOutputs({ ...params, beforeBroadcast });

			expect(beforeBroadcast).toHaveBeenCalledExactlyOnceWith({ txid: signed.txid });
			expect(broadcastBtcTransactionSpy).toHaveBeenCalledOnce();
		});

		it('should broadcast nothing when beforeBroadcast rejects', async () => {
			const beforeBroadcast = vi.fn().mockRejectedValue(error);

			await expect(sendBtcScriptOutputs({ ...params, beforeBroadcast })).rejects.toThrow(error);

			expect(broadcastBtcTransactionSpy).not.toHaveBeenCalled();
		});

		it("should reject with the backend's typed answer, or as unconfirmed without one", async () => {
			const refusal = new BtcBroadcastTransactionCanisterError(
				{ FeeTooLow: null },
				'btc_broadcast_transaction: FeeTooLow'
			);
			broadcastBtcTransactionSpy.mockRejectedValueOnce(refusal).mockRejectedValueOnce(error);

			await expect(sendBtcScriptOutputs(params)).rejects.toBe(refusal);
			await expect(sendBtcScriptOutputs(params)).rejects.toBeInstanceOf(
				BtcBroadcastUnconfirmedError
			);
		});
	});

	describe('validateUtxosForSend', () => {
		const validUtxo: CkBtcMinterDid.Utxo = {
			height: 100,
			value: 100000n,
			outpoint: {
				txid: Uint8Array.from([1, 2, 3, 4, 5]),
				vout: 0
			}
		};

		// 1 input + 2 outputs = 141 vB, at 4 sat/vByte = 564 satoshis.
		const validUtxosFee: UtxosFee = {
			feeSatoshis: 564n,
			feeRateMiliSatoshisPerVByte: 4000n,
			utxos: [validUtxo]
		};

		// A P2WPKH recipient: its output is the 31 vB `validUtxosFee` is priced for.
		const p2wpkhDestination = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

		const defaultValidateParams = {
			utxosFee: validUtxosFee,
			source: 'bc1qt0nkp96r7p95xfacyp98pww2eu64yzuf78l4a2wy0sttt83hux4q6u2nl7',
			destination: p2wpkhDestination,
			amount: 0.0001,
			network: 'mainnet' as const,
			identity: mockIdentity
		};

		beforeEach(() => {
			// Reset all mocks first
			vi.clearAllMocks();

			// Then set up default mocks
			vi.spyOn(
				btcPendingSentTransactionsServices,
				'loadBtcPendingSentTransactions'
			).mockResolvedValue({ success: true });
			vi.spyOn(btcUtils, 'getPendingTransactionUtxoOutpoints').mockReturnValue([]);
			vi.spyOn(btcUtxosUtils, 'extractUtxoOutpoints').mockReturnValue(['txid1:0', 'txid2:0']);
		});

		it('should pass validation for valid UTXOs and parameters', async () => {
			await expect(validateBtcSend(defaultValidateParams)).resolves.not.toThrow();
		});

		it('should throw InvalidAmount error when amount is invalid', async () => {
			const params = {
				...defaultValidateParams,
				amount: -1 // Invalid negative amount
			};

			await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

			try {
				await validateBtcSend(params);
			} catch (error) {
				expect(error).toBeInstanceOf(BtcValidationError);
				expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InvalidAmount);
			}
		});

		it('should throw InsufficientBalance error when UTXOs array is empty', async () => {
			const params = {
				...defaultValidateParams,
				utxosFee: { ...validUtxosFee, utxos: [] }
			};

			await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

			try {
				await validateBtcSend(params);
			} catch (error) {
				expect(error).toBeInstanceOf(BtcValidationError);
				expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InsufficientBalance);
			}
		});

		describe('InvalidUtxoData validation', () => {
			it('should throw InvalidUtxoData error when UTXO has no txid', async () => {
				const invalidUtxo = {
					...validUtxo,
					outpoint: { ...validUtxo.outpoint, txid: Uint8Array.from([]) }
				};
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, utxos: [invalidUtxo] }
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error) {
					expect(error).toBeInstanceOf(BtcValidationError);
					expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InvalidUtxoData);
				}
			});

			it('should throw InvalidUtxoData error when UTXO has undefined vout', async () => {
				const invalidUtxo = {
					...validUtxo,
					outpoint: { ...validUtxo.outpoint, vout: undefined as unknown as number }
				};
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, utxos: [invalidUtxo] }
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error) {
					expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InvalidUtxoData);
				}
			});

			it('should throw InvalidUtxoData error when UTXO has zero or negative value', async () => {
				const invalidUtxo = { ...validUtxo, value: ZERO };
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, utxos: [invalidUtxo] }
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error) {
					expect(error).toBeInstanceOf(BtcValidationError);
					expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InvalidUtxoData);
				}
			});

			it('should throw InvalidUtxoData error when UTXO has negative height', async () => {
				const invalidUtxo = { ...validUtxo, height: -1 };
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, utxos: [invalidUtxo] }
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error) {
					expect(error).toBeInstanceOf(BtcValidationError);
					expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InvalidUtxoData);
				}
			});

			it('should throw InvalidUtxoData error when UTXO outpoint is missing', async () => {
				const invalidUtxo = {
					...validUtxo,
					outpoint: undefined as unknown as typeof validUtxo.outpoint
				};
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, utxos: [invalidUtxo] }
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error) {
					expect(error).toBeInstanceOf(BtcValidationError);
					expect((error as BtcValidationError).type).toBe(BtcSendValidationError.InvalidUtxoData);
				}
			});
		});

		it('should throw UtxoLocked error when a UTXO outpoint is reserved by a pending tx', async () => {
			vi.spyOn(btcUtils, 'getPendingTransactionUtxoOutpoints').mockReturnValue(['txid1:0']);
			vi.spyOn(btcUtxosUtils, 'extractUtxoOutpoints').mockReturnValue(['txid1:0']);

			await expect(validateBtcSend(defaultValidateParams)).rejects.toThrow(BtcValidationError);

			try {
				await validateBtcSend(defaultValidateParams);
			} catch (error: unknown) {
				expect((error as BtcValidationError).type).toBe(BtcSendValidationError.UtxoLocked);
			}
		});

		it('should not throw UtxoLocked when a reserved outpoint shares a txid but differs in vout', async () => {
			// A previous send reserved (txid1, vout=0); the new selection picks (txid1, vout=1)
			// — that is a different outpoint and must remain spendable.
			vi.spyOn(btcUtils, 'getPendingTransactionUtxoOutpoints').mockReturnValue(['txid1:0']);
			vi.spyOn(btcUtxosUtils, 'extractUtxoOutpoints').mockReturnValue(['txid1:1']);

			await expect(validateBtcSend(defaultValidateParams)).resolves.not.toThrow();
		});

		it('should throw PendingTransactionsNotAvailable when the backend rate-limits the reload, even with pending transactions loaded before', async () => {
			// `getPendingTransactionUtxoOutpoints` still returns the reservations loaded before, none.
			vi.spyOn(
				btcPendingSentTransactionsServices,
				'loadBtcPendingSentTransactions'
			).mockResolvedValue({ success: false, rateLimited: true });

			const validation = validateBtcSend(defaultValidateParams);

			await expect(validation).rejects.toBeInstanceOf(BtcValidationError);
			await expect(validation).rejects.toHaveProperty(
				'type',
				BtcSendValidationError.PendingTransactionsNotAvailable
			);
		});

		describe('InvalidFeeCalculation validation', () => {
			it('should throw InvalidFeeCalculation error when fee is too low', async () => {
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, feeSatoshis: 100n } // Very low fee
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error: unknown) {
					expect((error as BtcValidationError).type).toBe(
						BtcSendValidationError.InvalidFeeCalculation
					);
				}
			});

			it('should throw InvalidFeeCalculation error when fee is too high', async () => {
				const params = {
					...defaultValidateParams,
					utxosFee: { ...validUtxosFee, feeSatoshis: 50000n } // Very high fee
				};

				await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

				try {
					await validateBtcSend(params);
				} catch (error: unknown) {
					expect((error as BtcValidationError).type).toBe(
						BtcSendValidationError.InvalidFeeCalculation
					);
				}
			});
		});

		describe('recipient', () => {
			const p2trDestination = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';

			// Above the 10% tolerance for a P2WPKH recipient (564 sats, so at most 620) but within it
			// for a P2TR one (1 input + 43 + 31 = 153 vB at 4 sat/vB = 612 sats, so at most 673).
			const feePricedForALargerOutput = { ...validUtxosFee, feeSatoshis: 650n };

			it.each([
				// The P2WPKH recipient above on testnet: the same witness program, which its output
				// script alone would pay on mainnet.
				'tb1qar0srrr7xfkvy5l643lydnw9re59gtzzy00gkn',
				'not-an-address'
			])(
				'should refuse the recipient %s before anything else is checked or loaded',
				async (destination) => {
					await expect(
						validateBtcSend({ ...defaultValidateParams, destination })
					).rejects.toMatchObject({ type: BtcSendValidationError.InvalidDestination });

					expect(
						btcPendingSentTransactionsServices.loadBtcPendingSentTransactions
					).not.toHaveBeenCalled();
				}
			);

			it('should check the fee against the recipient output, sized from its script', async () => {
				await expect(
					validateBtcSend({
						...defaultValidateParams,
						destination: p2trDestination,
						utxosFee: feePricedForALargerOutput
					})
				).resolves.not.toThrow();

				await expect(
					validateBtcSend({ ...defaultValidateParams, utxosFee: feePricedForALargerOutput })
				).rejects.toMatchObject({ type: BtcSendValidationError.InvalidFeeCalculation });
			});

			it('should check the fee against the largest output when the recipient is not known', async () => {
				await expect(
					validateBtcSend({
						...defaultValidateParams,
						destination: undefined,
						utxosFee: feePricedForALargerOutput
					})
				).resolves.not.toThrow();
			});
		});

		describe('a layout of outputs', () => {
			// A LI.FI LayerSwap layout: a P2TR deposit, an 18-byte memo and a P2WPKH fee output.
			// 1 input + 43 + 29 + 31 + change (31) = 213 vB, at 4 sat/vB = 852 sats.
			const outputVSizes = [43, 29, 31];
			const feePricedForTheLayout = { ...validUtxosFee, feeSatoshis: 852n };

			it('should check the fee against every output of the layout', async () => {
				await expect(
					validateBtcSend({
						...defaultValidateParams,
						destination: undefined,
						outputVSizes,
						utxosFee: feePricedForTheLayout
					})
				).resolves.not.toThrow();
			});

			it('should refuse the fee of a layout checked against one output', async () => {
				await expect(
					validateBtcSend({
						...defaultValidateParams,
						destination: undefined,
						utxosFee: feePricedForTheLayout
					})
				).rejects.toMatchObject({ type: BtcSendValidationError.InvalidFeeCalculation });
			});

			it('should refuse the fee of one output checked against the layout', async () => {
				await expect(
					validateBtcSend({ ...defaultValidateParams, destination: undefined, outputVSizes })
				).rejects.toMatchObject({ type: BtcSendValidationError.InvalidFeeCalculation });
			});
		});

		it('should throw InsufficientBalanceForFee error when UTXOs have insufficient funds', async () => {
			const params = {
				...defaultValidateParams,
				amount: 1, // 1 BTC = 100,000,000 satoshis, but UTXO only has 100,000
				// 141 vB at 1 sat/vByte = 141 satoshis, a valid fee for this selection
				utxosFee: {
					...validUtxosFee,
					feeSatoshis: 141n,
					feeRateMiliSatoshisPerVByte: 1000n
				}
			};

			await expect(validateBtcSend(params)).rejects.toThrow(BtcValidationError);

			try {
				await validateBtcSend(params);
			} catch (error: unknown) {
				expect((error as BtcValidationError).type).toBe(
					BtcSendValidationError.InsufficientBalanceForFee
				);
			}
		});

		it('should accept fee within tolerance range', async () => {
			const expectedFee = 564n;
			const toleranceRange = expectedFee / 10n; // 56 satoshis

			// Test fee at upper tolerance boundary
			const paramsUpperBound = {
				...defaultValidateParams,
				utxosFee: { ...validUtxosFee, feeSatoshis: expectedFee + toleranceRange } // 620
			};

			await expect(validateBtcSend(paramsUpperBound)).resolves.not.toThrow();

			// Test fee at lower tolerance boundary
			const paramsLowerBound = {
				...defaultValidateParams,
				utxosFee: { ...validUtxosFee, feeSatoshis: expectedFee - toleranceRange } // 508
			};

			await expect(validateBtcSend(paramsLowerBound)).resolves.not.toThrow();
		});

		it('should handle multiple UTXOs correctly', async () => {
			const utxo2: CkBtcMinterDid.Utxo = {
				height: 200,
				value: 50000n,
				outpoint: {
					txid: Uint8Array.from([6, 7, 8, 9, 10]),
					vout: 1
				}
			};

			const params = {
				...defaultValidateParams,
				utxosFee: {
					...validUtxosFee,
					// 2 inputs + 2 outputs = 209 vB, at 3 sat/vByte = 627 satoshis
					feeSatoshis: 627n,
					feeRateMiliSatoshisPerVByte: 3000n,
					utxos: [validUtxo, utxo2]
				}
			};

			await expect(validateBtcSend(params)).resolves.not.toThrow();
		});

		it('should not re-sample the fee rate', async () => {
			const getFeeRateFromPercentilesSpy = vi.spyOn(btcUtxosService, 'getFeeRateFromPercentiles');

			await validateBtcSend(defaultValidateParams);

			expect(getFeeRateFromPercentilesSpy).not.toHaveBeenCalled();
		});

		it('should accept a fee the mempool has since moved away from', async () => {
			// The percentile median that priced this fee shifts within a minute of ordinary
			// mempool movement, and near the 1 sat/vByte floor one slot of drift already
			// exceeds the tolerance. The fee is judged against the rate it was quoted at, so
			// the send survives the drift instead of failing on the confirmation step.
			vi.spyOn(btcUtxosService, 'getFeeRateFromPercentiles').mockResolvedValue(1000n);

			const params = {
				...defaultValidateParams,
				utxosFee: {
					...validUtxosFee,
					feeSatoshis: 181n,
					feeRateMiliSatoshisPerVByte: 1284n
				}
			};

			await expect(validateBtcSend(params)).resolves.not.toThrow();
		});

		it('should validate exact fee tolerance boundaries', async () => {
			const expectedFee = 564n;
			const toleranceRange = expectedFee / 10n; // 56 satoshis

			// Test fee just outside tolerance (should fail)
			const paramsOutsideUpper = {
				...defaultValidateParams,
				utxosFee: { ...validUtxosFee, feeSatoshis: expectedFee + toleranceRange + 1n } // 621
			};

			await expect(validateBtcSend(paramsOutsideUpper)).rejects.toThrow(BtcValidationError);

			const paramsOutsideLower = {
				...defaultValidateParams,
				utxosFee: { ...validUtxosFee, feeSatoshis: expectedFee - toleranceRange - 1n } // 507
			};

			await expect(validateBtcSend(paramsOutsideLower)).rejects.toThrow(BtcValidationError);

			// Test fee exactly at tolerance boundary (should pass)
			const paramsExactUpper = {
				...defaultValidateParams,
				utxosFee: { ...validUtxosFee, feeSatoshis: expectedFee + toleranceRange } // 620
			};

			await expect(validateBtcSend(paramsExactUpper)).resolves.not.toThrow();
		});
	});
});
