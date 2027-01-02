import {
	BTC_LARGEST_OUTPUT_VSIZE,
	BTC_MAX_FEE_RATE_MILLISATOSHIS_PER_VBYTE
} from '$btc/constants/btc.constants';
import { calculateBtcFee, payBtc } from '$btc/services/btc-open-crypto-pay.services';
import * as btcSendServices from '$btc/services/btc-send.services';
import * as btcSignServices from '$btc/services/btc-sign.services';
import * as btcUtxosService from '$btc/services/btc-utxos.service';
import type { AllUtxosStore } from '$btc/stores/all-utxos.store';
import * as allUtxosStoreLib from '$btc/stores/all-utxos.store';
import type { FeeRatePercentilesStore } from '$btc/stores/fee-rate-percentiles.store';
import * as feeRatePercentilesStoreLib from '$btc/stores/fee-rate-percentiles.store';
import type { OptionBtcAddress } from '$btc/types/address';
import type { UtxosFee } from '$btc/types/btc-send';
import * as btcPsbtUtils from '$btc/utils/btc-psbt.utils';
import { calculateFeeSatoshis } from '$btc/utils/btc-utxos.utils';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { txidStringToUint8Array } from '$icp/utils/btc.utils';
import * as backendApi from '$lib/api/backend.api';
import * as addressDerived from '$lib/derived/address.derived';
import { ProgressStepsPayment } from '$lib/enums/progress-steps';
import { fetchOpenCryptoPay } from '$lib/rest/open-crypto-pay.rest';
import { i18n } from '$lib/stores/i18n.store';
import type {
	PayableToken,
	PayableTokenWithConvertedAmount,
	ValidatedBtcPaymentData
} from '$lib/types/open-crypto-pay';
import { extractIIDelegationChain } from '$lib/utils/delegation.utils';
import { mapToSignerBitcoinNetwork } from '$lib/utils/network.utils';
import { mockUtxosFee } from '$tests/mocks/btc.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { btcSendViaBackend } from '$tests/utils/btc-env.test-utils';
import type { BitcoinDid } from '@icp-sdk/canisters/ckbtc';
import type { Psbt } from 'bitcoinjs-lib';
import { get, readable } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock('$lib/rest/open-crypto-pay.rest', () => ({
	fetchOpenCryptoPay: vi.fn()
}));

vi.mock('$btc/services/btc-send.services', () => ({
	signBtc: vi.fn()
}));

vi.mock('$lib/api/backend.api', () => ({
	addPendingBtcTransaction: vi.fn()
}));

describe('btc-open-crypto-pay.services', () => {
	// The fee of a payment with the one input of `mockUtxosFee`, at the given rate.
	const utxosFeeAtRate = (feeRateMiliSatoshisPerVByte: bigint): UtxosFee => ({
		...mockUtxosFee,
		feeRateMiliSatoshisPerVByte,
		feeSatoshis: calculateFeeSatoshis({
			numInputs: mockUtxosFee.utxos.length,
			outputVSizes: [BTC_LARGEST_OUTPUT_VSIZE],
			feeRateMiliSatoshisPerVByte
		})
	});

	const utxosFeeAtLimit = utxosFeeAtRate(BTC_MAX_FEE_RATE_MILLISATOSHIS_PER_VBYTE);

	const utxosFeesAboveLimit = [
		{
			title: 'one satoshi above the limit',
			utxosFee: { ...utxosFeeAtLimit, feeSatoshis: utxosFeeAtLimit.feeSatoshis + 1n }
		},
		{ title: 'at 50,000 sat/vB', utxosFee: utxosFeeAtRate(50_000_000n) }
	];

	describe('calculateBtcFee', () => {
		const mockBtcAddress = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

		const mockBtcAddressStore = (address: OptionBtcAddress) => {
			vi.spyOn(addressDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(address));
		};

		const mockFeeRateStore = (feeRate: bigint | undefined) => {
			const storeValue = feeRate !== undefined ? { feeRateFromPercentiles: feeRate } : null;
			vi.spyOn(feeRatePercentilesStoreLib, 'feeRatePercentilesStore', 'get').mockReturnValue({
				subscribe: readable(storeValue).subscribe,
				setFeeRateFromPercentiles: vi.fn(),
				reset: vi.fn()
			} as unknown as FeeRatePercentilesStore);
		};

		const mockUtxosStore = (utxos: BitcoinDid.utxo[] | undefined) => {
			const storeValue = utxos !== undefined ? { allUtxos: utxos } : null;
			vi.spyOn(allUtxosStoreLib, 'allUtxosStore', 'get').mockReturnValue({
				subscribe: readable(storeValue).subscribe,
				setAllUtxos: vi.fn(),
				reset: vi.fn()
			} as unknown as AllUtxosStore);
		};

		const baseToken: PayableToken = {
			...BTC_MAINNET_TOKEN,
			tokenNetwork: 'Bitcoin',
			amount: '0.001',
			minFee: 0
		} as PayableToken;

		const mockUtxosFee: UtxosFee = {
			feeSatoshis: 1000n,
			feeRateMiliSatoshisPerVByte: 4000n,
			utxos: []
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.spyOn(btcUtxosService, 'prepareBtcSend').mockReturnValue(mockUtxosFee);
		});

		describe('input validation', () => {
			it('should return undefined when btcAddress is null', () => {
				mockBtcAddressStore(null);
				mockFeeRateStore(1000n);
				mockUtxosStore([]);

				const result = calculateBtcFee(baseToken);

				expect(result).toBeUndefined();
				expect(btcUtxosService.prepareBtcSend).not.toHaveBeenCalled();
			});

			it('should return undefined when btcAddress is undefined', () => {
				mockBtcAddressStore(undefined);
				mockFeeRateStore(1000n);
				mockUtxosStore([]);

				const result = calculateBtcFee(baseToken);

				expect(result).toBeUndefined();
				expect(btcUtxosService.prepareBtcSend).not.toHaveBeenCalled();
			});

			it('should return undefined when feeRatePercentiles is null', () => {
				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(undefined);
				mockUtxosStore([]);

				const result = calculateBtcFee(baseToken);

				expect(result).toBeUndefined();
				expect(btcUtxosService.prepareBtcSend).not.toHaveBeenCalled();
			});

			it('should return undefined when allUtxos is null', () => {
				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(1000n);
				mockUtxosStore(undefined);

				const result = calculateBtcFee(baseToken);

				expect(result).toBeUndefined();
				expect(btcUtxosService.prepareBtcSend).not.toHaveBeenCalled();
			});
		});

		describe('fee calculation', () => {
			it('should calculate fee with store fee rate when higher than minFee', () => {
				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(2000n);
				mockUtxosStore([]);

				const result = calculateBtcFee({ ...baseToken, minFee: 1 });

				expect(result).toBeDefined();
				expect(btcUtxosService.prepareBtcSend).toHaveBeenCalledWith({
					amount: '0.001',
					source: mockBtcAddress,
					allUtxos: [],
					feeRateMiliSatoshisPerVByte: 2000n
				});
			});

			it('should calculate fee with minFee when higher than store fee rate', () => {
				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(500n);
				mockUtxosStore([]);

				const result = calculateBtcFee({ ...baseToken, minFee: 2 });

				expect(result).toBeDefined();
				expect(btcUtxosService.prepareBtcSend).toHaveBeenCalledWith({
					amount: '0.001',
					source: mockBtcAddress,
					allUtxos: [],
					feeRateMiliSatoshisPerVByte: 2000n
				});
			});

			it('should calculate fee with minFee when it is exactly the highest fee rate', () => {
				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(1000n);
				mockUtxosStore([]);

				const result = calculateBtcFee({ ...baseToken, minFee: 100 });

				expect(result).toEqual(mockUtxosFee);
				expect(btcUtxosService.prepareBtcSend).toHaveBeenCalledExactlyOnceWith({
					amount: '0.001',
					source: mockBtcAddress,
					allUtxos: [],
					feeRateMiliSatoshisPerVByte: BTC_MAX_FEE_RATE_MILLISATOSHIS_PER_VBYTE
				});
			});

			it.each([100.001, 50_000])(
				'should return undefined when minFee is above the highest fee rate (%s sat/vB)',
				(minFee) => {
					mockBtcAddressStore(mockBtcAddress);
					mockFeeRateStore(1000n);
					mockUtxosStore([]);

					expect(calculateBtcFee({ ...baseToken, minFee })).toBeUndefined();
					expect(btcUtxosService.prepareBtcSend).not.toHaveBeenCalled();
				}
			);

			it('should use zero for minFee when minFee is null', () => {
				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(1000n);
				mockUtxosStore([]);

				const tokenWithNullMinFee = { ...baseToken, minFee: null } as unknown as PayableToken;

				const result = calculateBtcFee(tokenWithNullMinFee);

				expect(result).toBeDefined();
				expect(btcUtxosService.prepareBtcSend).toHaveBeenCalledWith({
					amount: '0.001',
					source: mockBtcAddress,
					allUtxos: [],
					feeRateMiliSatoshisPerVByte: 1000n
				});
			});

			it('should pass correct utxos to prepareBtcSend', () => {
				const mockUtxos = [{ value: 100000n }, { value: 200000n }] as BitcoinDid.utxo[];

				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(1000n);
				mockUtxosStore(mockUtxos);

				calculateBtcFee(baseToken);

				expect(btcUtxosService.prepareBtcSend).toHaveBeenCalledWith(
					expect.objectContaining({
						allUtxos: mockUtxos
					})
				);
			});

			it('should return the result from prepareBtcSend', () => {
				const expectedFee: UtxosFee = {
					feeSatoshis: 5000n,
					feeRateMiliSatoshisPerVByte: 4000n,
					utxos: [{ value: 100000n }] as unknown as UtxosFee['utxos']
				};

				vi.spyOn(btcUtxosService, 'prepareBtcSend').mockReturnValue(expectedFee);

				mockBtcAddressStore(mockBtcAddress);
				mockFeeRateStore(1000n);
				mockUtxosStore([]);

				const result = calculateBtcFee(baseToken);

				expect(result).toEqual(expectedFee);
			});
		});
	});

	describe('payBtc', () => {
		const mockBtcAddress = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		const mockProgress = vi.fn();
		const mockTxid = 'abc123def456';

		const mockToken: PayableTokenWithConvertedAmount = {
			...BTC_MAINNET_TOKEN,
			tokenNetwork: 'Bitcoin',
			amount: '0.001',
			minFee: 0.0001,
			amountInUSD: 50,
			feeInUSD: 0.5,
			sumInUSD: 50.5,
			fee: {
				feeSatoshis: 1000n,
				feeRateMiliSatoshisPerVByte: 4000n,
				utxos: []
			}
		} as PayableTokenWithConvertedAmount;

		const mockValidatedData: ValidatedBtcPaymentData = {
			destination: 'bc1qbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
			satoshisAmount: 100000n,
			utxosFee: {
				feeSatoshis: 1000n,
				feeRateMiliSatoshisPerVByte: 4000n,
				utxos: []
			}
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.spyOn(addressDerived, 'btcAddressMainnet', 'get').mockReturnValue(
				readable(mockBtcAddress)
			);
			vi.mocked(btcSendServices.signBtc).mockResolvedValue({
				txid: mockTxid,
				signed_transaction_hex: 'abc123hex'
			});
			vi.mocked(fetchOpenCryptoPay).mockResolvedValue(undefined);
			vi.mocked(backendApi.addPendingBtcTransaction).mockResolvedValue({ response: true });
		});

		it('should call signBtc with correct parameters', async () => {
			const signAndFinalizeBtcPsbtSpy = vi.spyOn(btcSignServices, 'signAndFinalizeBtcPsbt');

			await payBtc({
				token: mockToken,
				identity: mockIdentity,
				validatedData: mockValidatedData,
				progress: mockProgress,
				quoteId: 'quote-123',
				callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
			});

			expect(btcSendServices.signBtc).toHaveBeenCalledWith({
				identity: mockIdentity,
				network: mockToken.network.env,
				utxosFee: mockValidatedData.utxosFee,
				satoshisAmount: mockValidatedData.satoshisAmount,
				destination: mockValidatedData.destination
			});
			expect(signAndFinalizeBtcPsbtSpy).not.toHaveBeenCalled();
		});

		it('should sign a payment whose fee is exactly at the limit', async () => {
			await payBtc({
				token: mockToken,
				identity: mockIdentity,
				validatedData: { ...mockValidatedData, utxosFee: utxosFeeAtLimit },
				progress: mockProgress,
				quoteId: 'quote-123',
				callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
			});

			expect(btcSendServices.signBtc).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ utxosFee: utxosFeeAtLimit })
			);
			expect(fetchOpenCryptoPay).toHaveBeenCalledOnce();
		});

		it.each(utxosFeesAboveLimit)(
			'should sign nothing and hand nothing off when the fee is $title',
			async ({ utxosFee }) => {
				await expect(
					payBtc({
						token: mockToken,
						identity: mockIdentity,
						validatedData: { ...mockValidatedData, utxosFee },
						progress: mockProgress,
						quoteId: 'quote-123',
						callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
					})
				).rejects.toThrow(get(i18n).send.assertion.btc_invalid_fee_calculation);

				expect(btcSendServices.signBtc).not.toHaveBeenCalled();
				expect(fetchOpenCryptoPay).not.toHaveBeenCalled();
				expect(backendApi.addPendingBtcTransaction).not.toHaveBeenCalled();
				expect(mockProgress).not.toHaveBeenCalled();
			}
		);

		it('should call progress with PAY step after signing', async () => {
			await payBtc({
				token: mockToken,
				identity: mockIdentity,
				validatedData: mockValidatedData,
				progress: mockProgress,
				quoteId: 'quote-123',
				callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
			});

			expect(mockProgress).toHaveBeenCalledWith(ProgressStepsPayment.PAY);
		});

		it('should call fetchOpenCryptoPay with correct payment URI', async () => {
			await payBtc({
				token: mockToken,
				identity: mockIdentity,
				validatedData: mockValidatedData,
				progress: mockProgress,
				quoteId: 'quote-123',
				callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
			});

			expect(fetchOpenCryptoPay).toHaveBeenCalledWith(
				'https://api.dfx.swiss/v1/lnurlp/tx/pl_test?quote=quote-123&method=Bitcoin&hex=abc123hex'
			);
		});

		it('should add pending BTC transaction when address is available', async () => {
			await payBtc({
				token: mockToken,
				identity: mockIdentity,
				validatedData: mockValidatedData,
				progress: mockProgress,
				quoteId: 'quote-123',
				callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
			});

			expect(backendApi.addPendingBtcTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: mockIdentity,
					utxos: mockValidatedData.utxosFee.utxos
				})
			);
		});

		it('should not add pending BTC transaction when address is null', async () => {
			vi.spyOn(addressDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(null));

			await payBtc({
				token: mockToken,
				identity: mockIdentity,
				validatedData: mockValidatedData,
				progress: mockProgress,
				quoteId: 'quote-123',
				callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
			});

			expect(backendApi.addPendingBtcTransaction).not.toHaveBeenCalled();
		});

		it('should propagate errors from signBtc', async () => {
			vi.mocked(btcSendServices.signBtc).mockRejectedValue(new Error('Signing failed'));

			await expect(
				payBtc({
					token: mockToken,
					identity: mockIdentity,
					validatedData: mockValidatedData,
					progress: mockProgress,
					quoteId: 'quote-123',
					callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
				})
			).rejects.toThrow('Signing failed');
		});

		it('should propagate errors from fetchOpenCryptoPay', async () => {
			vi.mocked(fetchOpenCryptoPay).mockRejectedValue(new Error('API request failed'));

			await expect(
				payBtc({
					token: mockToken,
					identity: mockIdentity,
					validatedData: mockValidatedData,
					progress: mockProgress,
					quoteId: 'quote-123',
					callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
				})
			).rejects.toThrow('API request failed');
		});

		it('should resolve when recording the pending transaction fails after the provider accepted the payment', async () => {
			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			vi.mocked(backendApi.addPendingBtcTransaction).mockRejectedValue(
				new Error('Backend unavailable')
			);

			await expect(
				payBtc({
					token: mockToken,
					identity: mockIdentity,
					validatedData: mockValidatedData,
					progress: mockProgress,
					quoteId: 'quote-123',
					callback: 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test'
				})
			).resolves.toBeUndefined();

			expect(fetchOpenCryptoPay).toHaveBeenCalledOnce();
			expect(backendApi.addPendingBtcTransaction).toHaveBeenCalledOnce();
			expect(consoleErrorSpy).toHaveBeenCalledOnce();
		});
	});

	describe('payBtc with BTC_SEND_VIA_BACKEND_ENABLED', () => {
		const mockBtcAddress = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
		const mockProgress = vi.fn();
		const callback = 'https://api.dfx.swiss/v1/lnurlp/cb/pl_test';
		const signed = {
			txid: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
			hex: '0200000000010abc',
			bytes: Uint8Array.from([2, 0])
		};
		const psbt = {} as Psbt;

		const mockToken = {
			...BTC_MAINNET_TOKEN,
			tokenNetwork: 'Bitcoin',
			amount: '0.001',
			minFee: 0.0001,
			amountInUSD: 50,
			feeInUSD: 0.5,
			sumInUSD: 50.5,
			fee: {
				feeSatoshis: 1000n,
				feeRateMiliSatoshisPerVByte: 4000n,
				utxos: []
			}
		} as PayableTokenWithConvertedAmount;

		const mockValidatedData: ValidatedBtcPaymentData = {
			destination: 'bc1qbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
			satoshisAmount: 100000n,
			utxosFee: mockUtxosFee
		};

		const params = {
			token: mockToken,
			identity: mockIdentity,
			validatedData: mockValidatedData,
			progress: mockProgress,
			quoteId: 'quote-123',
			callback
		};

		let buildBtcSendPsbtSpy: MockInstance;
		let signAndFinalizeBtcPsbtSpy: MockInstance;

		const payStepCallOrder = (): number | undefined => {
			const index = mockProgress.mock.calls.findIndex(
				([step]) => step === ProgressStepsPayment.PAY
			);

			return index === -1 ? undefined : mockProgress.mock.invocationCallOrder[index];
		};

		beforeEach(() => {
			vi.clearAllMocks();

			btcSendViaBackend.enabled = true;

			vi.spyOn(addressDerived, 'btcAddressMainnet', 'get').mockReturnValue(
				readable(mockBtcAddress)
			);
			buildBtcSendPsbtSpy = vi.spyOn(btcPsbtUtils, 'buildBtcSendPsbt').mockReturnValue(psbt);
			signAndFinalizeBtcPsbtSpy = vi
				.spyOn(btcSignServices, 'signAndFinalizeBtcPsbt')
				.mockResolvedValue(signed);
			vi.mocked(fetchOpenCryptoPay).mockResolvedValue(undefined);
			vi.mocked(backendApi.addPendingBtcTransaction).mockResolvedValue({ response: true });
		});

		it('should build the payment with the wallet as change and sign it in OISY', async () => {
			await payBtc(params);

			expect(buildBtcSendPsbtSpy).toHaveBeenCalledExactlyOnceWith({
				utxos: mockValidatedData.utxosFee.utxos,
				outputs: [
					{ destination: mockValidatedData.destination, amount: mockValidatedData.satoshisAmount }
				],
				changeAddress: mockBtcAddress,
				feeSatoshis: mockValidatedData.utxosFee.feeSatoshis,
				network: mockToken.network.env
			});
			expect(signAndFinalizeBtcPsbtSpy).toHaveBeenCalledExactlyOnceWith({
				psbt,
				identity: mockIdentity
			});
			expect(btcSendServices.signBtc).not.toHaveBeenCalled();
		});

		it('should sign a payment whose fee is exactly at the limit', async () => {
			await payBtc({
				...params,
				validatedData: { ...mockValidatedData, utxosFee: utxosFeeAtLimit }
			});

			expect(buildBtcSendPsbtSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ feeSatoshis: utxosFeeAtLimit.feeSatoshis })
			);
			expect(signAndFinalizeBtcPsbtSpy).toHaveBeenCalledOnce();
			expect(fetchOpenCryptoPay).toHaveBeenCalledOnce();
		});

		it.each(utxosFeesAboveLimit)(
			'should build, sign, reserve and hand off nothing when the fee is $title',
			async ({ utxosFee }) => {
				await expect(
					payBtc({ ...params, validatedData: { ...mockValidatedData, utxosFee } })
				).rejects.toThrow(get(i18n).send.assertion.btc_invalid_fee_calculation);

				expect(buildBtcSendPsbtSpy).not.toHaveBeenCalled();
				expect(signAndFinalizeBtcPsbtSpy).not.toHaveBeenCalled();
				expect(backendApi.addPendingBtcTransaction).not.toHaveBeenCalled();
				expect(fetchOpenCryptoPay).not.toHaveBeenCalled();
				expect(mockProgress).not.toHaveBeenCalled();
			}
		);

		it('should hand OpenCryptoPay the signed transaction', async () => {
			await payBtc(params);

			expect(fetchOpenCryptoPay).toHaveBeenCalledExactlyOnceWith(
				`https://api.dfx.swiss/v1/lnurlp/tx/pl_test?quote=quote-123&method=Bitcoin&hex=${signed.hex}`
			);
		});

		it('should reserve the inputs before the hand-off, and only then reach the PAY step', async () => {
			await payBtc(params);

			expect(backendApi.addPendingBtcTransaction).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				network: mapToSignerBitcoinNetwork({ network: mockToken.network.env }),
				txId: txidStringToUint8Array(signed.txid),
				utxos: mockValidatedData.utxosFee.utxos,
				iiDelegationChain: extractIIDelegationChain(mockIdentity)
			});

			const [reserved] = vi.mocked(backendApi.addPendingBtcTransaction).mock.invocationCallOrder;
			const [handedOff] = vi.mocked(fetchOpenCryptoPay).mock.invocationCallOrder;
			const paying = payStepCallOrder();

			expect(signAndFinalizeBtcPsbtSpy.mock.invocationCallOrder[0]).toBeLessThan(reserved);
			expect(paying).toBeGreaterThan(reserved);
			expect(handedOff).toBeGreaterThan(paying ?? Infinity);
		});

		it('should not hand the payment off when the reservation fails', async () => {
			vi.mocked(backendApi.addPendingBtcTransaction).mockRejectedValue(
				new Error('Some of the provided UTXOs are already reserved.')
			);

			await expect(payBtc(params)).rejects.toThrow(
				'Some of the provided UTXOs are already reserved.'
			);

			expect(fetchOpenCryptoPay).not.toHaveBeenCalled();
			expect(payStepCallOrder()).toBeUndefined();
		});

		it('should not hand the payment off when the reservation is rate limited', async () => {
			vi.mocked(backendApi.addPendingBtcTransaction).mockResolvedValue({
				response: true,
				rateLimitInfo: {
					endpoint: 'btc_add_pending_transaction',
					limiter: 'BTC_ADD_PENDING_TX_RATE_LIMITER'
				}
			});

			await expect(payBtc(params)).rejects.toThrow(
				get(i18n).pay.error.btc_reservation_rate_limited
			);

			expect(fetchOpenCryptoPay).not.toHaveBeenCalled();
			expect(payStepCallOrder()).toBeUndefined();
		});

		it('should reserve nothing and hand nothing off when signing fails', async () => {
			signAndFinalizeBtcPsbtSpy.mockRejectedValue(new Error('Signing failed'));

			await expect(payBtc(params)).rejects.toThrow('Signing failed');

			expect(backendApi.addPendingBtcTransaction).not.toHaveBeenCalled();
			expect(fetchOpenCryptoPay).not.toHaveBeenCalled();
		});

		it('should reject with the hand-off error, after the reservation', async () => {
			vi.mocked(fetchOpenCryptoPay).mockRejectedValue(new Error('API request failed'));

			await expect(payBtc(params)).rejects.toThrow('API request failed');

			expect(backendApi.addPendingBtcTransaction).toHaveBeenCalledOnce();
			expect(payStepCallOrder()).toBeDefined();
		});

		it('should build nothing when the wallet address is not loaded', async () => {
			vi.spyOn(addressDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(null));

			await expect(payBtc(params)).rejects.toThrow(get(i18n).send.assertion.address_unknown);

			expect(buildBtcSendPsbtSpy).not.toHaveBeenCalled();
			expect(signAndFinalizeBtcPsbtSpy).not.toHaveBeenCalled();
			expect(backendApi.addPendingBtcTransaction).not.toHaveBeenCalled();
		});
	});
});
