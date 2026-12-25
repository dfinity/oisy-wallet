import { BTC_SEND_MAX_INPUTS } from '$btc/constants/btc.constants';
import { allUtxosStore } from '$btc/stores/all-utxos.store';
import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
import { feeRatePercentilesStore } from '$btc/stores/fee-rate-percentiles.store';
import {
	btcAddressToOutputScript,
	btcOutputVSize,
	btcScriptOutputVSize,
	buildBtcScriptOutputsPsbt,
	buildBtcSendPsbt,
	finalizeSignedBtcPsbt
} from '$btc/utils/btc-psbt.utils';
import {
	btcSendMaxInputs,
	calculateFeeSatoshis,
	calculateMaxSpendableAmount,
	calculateUtxoSelection,
	estimateTransactionVSize,
	extractUtxoOutpoints,
	filterAvailableUtxos,
	filterLockedUtxos,
	isUtxosPageRefusedError,
	pickLargestUtxos,
	resetUtxosDataStores,
	type UtxoSelectionResult
} from '$btc/utils/btc-utxos.utils';
import { utxoTxIdToString } from '$icp/utils/btc.utils';
import { ZERO } from '$lib/constants/app.constants';
import { btcSendViaBackend } from '$tests/utils/btc-env.test-utils';
import { assertNonNullish } from '@dfinity/utils';
import type { CkBtcMinterDid } from '@icp-sdk/canisters/ckbtc';
import { getPublicKey, signAsync } from '@noble/secp256k1';
import { payments, Transaction, type SignerAsync } from 'bitcoinjs-lib';
import { get } from 'svelte/store';

describe('btc-utxos.utils', () => {
	// value (8) + script length (1) + `OP_0 <20 bytes>` (22)
	const P2WPKH_OUTPUT_VSIZE = 31;

	const createMockUtxo = ({
		value,
		height = 10,
		txid = new Uint8Array([1, 2, 3, 4]),
		vout = 0
	}: {
		value: number;
		height?: number;
		txid?: Uint8Array;
		vout?: number;
	}): CkBtcMinterDid.Utxo => ({
		value: BigInt(value),
		height,
		outpoint: {
			txid,
			vout
		}
	});

	describe('utxoTxIdToString', () => {
		it('should convert Uint8Array to hex string with byte reversal', () => {
			const txid = new Uint8Array([1, 2, 3, 4]);
			const result = utxoTxIdToString(txid);

			expect(result).toBe('04030201');
		});

		it('should convert number array to hex string with byte reversal', () => {
			const txid = Uint8Array.from([1, 2, 3, 4]);
			const result = utxoTxIdToString(txid);

			expect(result).toBe('04030201');
		});

		it('should handle empty array', () => {
			const txid = new Uint8Array([]);
			const result = utxoTxIdToString(txid);

			expect(result).toBe('');
		});
	});

	describe('extractUtxoOutpoints', () => {
		it('should extract outpoint keys (txid + vout) from UTXOs', () => {
			const utxos = [
				createMockUtxo({ value: 100_000, txid: new Uint8Array([1, 2, 3, 4]), vout: 0 }),
				createMockUtxo({ value: 200_000, txid: new Uint8Array([5, 6, 7, 8]), vout: 3 })
			];

			const result = extractUtxoOutpoints(utxos);

			expect(result).toEqual(['04030201:0', '08070605:3']);
		});

		it('should distinguish UTXOs sharing a txid by their vout', () => {
			const utxos = [
				createMockUtxo({ value: 100_000, txid: new Uint8Array([1, 2, 3, 4]), vout: 0 }),
				createMockUtxo({ value: 200_000, txid: new Uint8Array([1, 2, 3, 4]), vout: 1 })
			];

			expect(extractUtxoOutpoints(utxos)).toEqual(['04030201:0', '04030201:1']);
		});

		it('should return empty array for empty input', () => {
			const result = extractUtxoOutpoints([]);

			expect(result).toEqual([]);
		});
	});

	describe('calculateFeeSatoshis', () => {
		it('should price the recipient and change outputs at the given rate', () => {
			// 1 input + 2 outputs = 141 vB, at 4 sat/vByte
			expect(
				calculateFeeSatoshis({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					numInputs: 1,
					feeRateMiliSatoshisPerVByte: 4000n
				})
			).toEqual(564n);

			// 2 inputs + 2 outputs = 209 vB, at 3 sat/vByte
			expect(
				calculateFeeSatoshis({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					numInputs: 2,
					feeRateMiliSatoshisPerVByte: 3000n
				})
			).toEqual(627n);
		});

		it('should round up so the transaction is never priced below the rate', () => {
			// 141 vB at 1.234 sat/vByte = 173.9 satoshis
			expect(
				calculateFeeSatoshis({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					numInputs: 1,
					feeRateMiliSatoshisPerVByte: 1234n
				})
			).toEqual(174n);
		});

		it('should agree with the fee the selection reports', () => {
			const feeRateMiliSatoshisPerVByte = 2500n;
			const { selectedUtxos, feeSatoshis } = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: [createMockUtxo({ value: 100_000 })],
				amountSatoshis: 10_000n,
				feeRateMiliSatoshisPerVByte
			});

			expect(feeSatoshis).toEqual(
				calculateFeeSatoshis({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					numInputs: selectedUtxos.length,
					feeRateMiliSatoshisPerVByte
				})
			);
		});
	});

	describe('estimateTransactionVSize', () => {
		it('should add the recipient output to the inputs and the P2WPKH change output', () => {
			// Base (11) + inputs (2 * 68) + recipient (31) + change (31) = 209
			expect(estimateTransactionVSize({ numInputs: 2, outputVSizes: [P2WPKH_OUTPUT_VSIZE] })).toBe(
				209
			);
		});

		it('should size a P2TR recipient output 12 vbytes larger than a P2WPKH one', () => {
			// Base (11) + input (68) + recipient (43) + change (31) = 153
			expect(estimateTransactionVSize({ numInputs: 1, outputVSizes: [43] })).toBe(153);
			expect(estimateTransactionVSize({ numInputs: 1, outputVSizes: [P2WPKH_OUTPUT_VSIZE] })).toBe(
				141
			);
		});

		it('should handle no inputs', () => {
			// Base (11) + recipient (31) + change (31) = 73
			expect(estimateTransactionVSize({ numInputs: 0, outputVSizes: [P2WPKH_OUTPUT_VSIZE] })).toBe(
				73
			);
		});

		it('should handle a large number of inputs', () => {
			// Base (11) + inputs (10 * 68) + recipient (31) + change (31) = 753
			expect(estimateTransactionVSize({ numInputs: 10, outputVSizes: [P2WPKH_OUTPUT_VSIZE] })).toBe(
				753
			);
		});

		it.each([
			// Base (11) + input (68) + P2TR deposit (43) + 18-byte memo (29) + fee (31) + change (31)
			{ bridge: 'LayerSwap', outputVSizes: [43, 29, 31], vsize: 213 },
			// Base (11) + input (68) + P2WPKH deposit (31) + 10-byte memo (21) + fee (31) + change (31)
			{ bridge: 'NEAR Intents', outputVSizes: [31, 21, 31], vsize: 193 }
		])('should add every output of a LI.FI $bridge layout', ({ outputVSizes, vsize }) => {
			expect(estimateTransactionVSize({ numInputs: 1, outputVSizes })).toBe(vsize);
		});
	});

	describe('calculateUtxoSelection', () => {
		const utxos = [
			createMockUtxo({ value: 100_000 }),
			createMockUtxo({ value: 300_000 }),
			createMockUtxo({ value: 200_000 })
		];

		it('should select UTXOs considering transaction fees', () => {
			const result = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: utxos,
				amountSatoshis: 250_000n,
				feeRateMiliSatoshisPerVByte: 10000n
			});

			expect(result.selectedUtxos.length).toBeGreaterThan(0);
			expect(result.totalInputValue).toBeGreaterThan(250_000n);
			expect(result.changeAmount).toBeGreaterThanOrEqual(ZERO);
			expect(result.sufficientFunds).toBeTruthy();
			expect(result.feeSatoshis).toBeGreaterThan(ZERO);
		});

		it('should select the smallest UTXO that covers amount + fee', () => {
			const result = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: utxos,
				amountSatoshis: 100_000n,
				feeRateMiliSatoshisPerVByte: 1000n
			});

			// fee(1 input) = 141 sats; needed = 100_141. Candidates >= 100_141: 200_000 and 300_000.
			// Smallest sufficient is 200_000.
			expect(result.selectedUtxos).toHaveLength(1);
			expect(result.selectedUtxos[0].value).toBe(200_000n);
			expect(result.sufficientFunds).toBeTruthy();
			expect(result.feeSatoshis).toBeGreaterThan(ZERO);
		});

		it('should calculate correct change amount', () => {
			const result = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: [createMockUtxo({ value: 500_000 })],
				amountSatoshis: 100_000n,
				feeRateMiliSatoshisPerVByte: 1000n
			});

			// With 1 sat/vbyte and estimated tx size of 141 bytes, fee = 141 sats
			// Change = 500_000 - 100_000 - 141 = 399_859
			expect(result.changeAmount).toBe(399_859n);
			expect(result.sufficientFunds).toBeTruthy();
			expect(result.feeSatoshis).toBe(141n);
		});

		it('should return empty result when no UTXOs available', () => {
			const result = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: [],
				amountSatoshis: 100_000n,
				feeRateMiliSatoshisPerVByte: 10000n
			});

			expect(result.selectedUtxos).toHaveLength(0);
			expect(result.totalInputValue).toBe(ZERO);
			expect(result.changeAmount).toBe(ZERO);
			expect(result.sufficientFunds).toBeFalsy();
			expect(result.feeSatoshis).toBe(ZERO);
		});

		it('should return insufficient funds when not enough UTXOs', () => {
			const smallUtxos = [createMockUtxo({ value: 1000 })];

			const result = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: smallUtxos,
				amountSatoshis: 900n,
				feeRateMiliSatoshisPerVByte: 100000n // High fee rate will make it insufficient
			});

			expect(result.sufficientFunds).toBeFalsy();
			expect(result.feeSatoshis).toBeGreaterThan(ZERO); // Should have calculated fee even when insufficient
			// With 1 input and 2 outputs, tx size = 11 + 1*68 + 2*31 = 141 bytes
			// Fee = 141 * 100 = 14100 satoshis
			expect(result.feeSatoshis).toBe(14100n);
		});

		it('should handle 0n fee rate', () => {
			const result = calculateUtxoSelection({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				availableUtxos: [createMockUtxo({ value: 100_000 })],
				amountSatoshis: 50_000n,
				feeRateMiliSatoshisPerVByte: ZERO
			});

			expect(result.changeAmount).toBe(50_000n); // No fees
			expect(result.sufficientFunds).toBeTruthy();
			expect(result.feeSatoshis).toBe(ZERO);
		});
	});

	describe('calculateUtxoSelection — algorithm scenarios', () => {
		// Fee reference at feeRateMiliSatoshisPerVByte = 1000n (1 sat/vbyte):
		//   1 input : 11 + 1×68 + 2×31 = 141 sats
		//   2 inputs: 11 + 2×68 + 2×31 = 209 sats
		//   3 inputs: 11 + 3×68 + 2×31 = 277 sats

		const FEE_RATE = 1000n;
		const FEE_1_INPUT = 141n;
		const FEE_2_INPUTS = 209n;
		const FEE_3_INPUTS = 277n;

		describe('single-input selection', () => {
			it('picks the smallest UTXO that alone covers amount + fee when several candidates qualify', () => {
				// Mirrors user example: [4,2,6,40,8,12,43] → send 10 → pick 12
				const utxos = [
					createMockUtxo({ value: 400_000 }),
					createMockUtxo({ value: 200_000 }),
					createMockUtxo({ value: 600_000 }),
					createMockUtxo({ value: 4_000_000 }),
					createMockUtxo({ value: 800_000 }),
					createMockUtxo({ value: 1_200_000 }),
					createMockUtxo({ value: 4_300_000 })
				];

				// needed = 1_000_000 + 141 = 1_000_141
				// Candidates ≥ 1_000_141: 1_200_000, 4_000_000, 4_300_000 → pick 1_200_000
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 1_000_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(1);
				expect(result.selectedUtxos[0].value).toBe(1_200_000n);
				expect(result.feeSatoshis).toBe(FEE_1_INPUT);
				expect(result.changeAmount).toBe(1_200_000n - 1_000_000n - FEE_1_INPUT);
				expect(result.sufficientFunds).toBeTruthy();
			});

			it('picks the UTXO that exactly covers amount + fee (zero change)', () => {
				// 100_000 + 141 = 100_141 → UTXO of exactly 100_141 should be selected
				const utxos = [
					createMockUtxo({ value: 200_000 }),
					createMockUtxo({ value: 100_141 }),
					createMockUtxo({ value: 500_000 })
				];

				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 100_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(1);
				expect(result.selectedUtxos[0].value).toBe(100_141n);
				expect(result.changeAmount).toBe(ZERO);
				expect(result.feeSatoshis).toBe(FEE_1_INPUT);
				expect(result.sufficientFunds).toBeTruthy();
			});

			it('is insufficient when the only UTXO is 1 sat below amount + fee', () => {
				// 100_000 + 141 = 100_141; UTXO = 100_140 → cannot satisfy
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: [createMockUtxo({ value: 100_140 })],
					amountSatoshis: 100_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.sufficientFunds).toBeFalsy();
				expect(result.changeAmount).toBe(ZERO);
			});
		});

		describe('two-input selection (restart after picking largest)', () => {
			it('picks smallest sufficient UTXO on the second pass, not the next-largest', () => {
				// Mirrors user example: [3,7,2,6,1] → send 10 → pick [7, 3] not [7, 6]
				// Scaled: send 999_791 so that amount + fee(2) = 1_000_000 exactly
				const utxos = [
					createMockUtxo({ value: 300_000 }),
					createMockUtxo({ value: 700_000 }),
					createMockUtxo({ value: 200_000 }),
					createMockUtxo({ value: 600_000 }),
					createMockUtxo({ value: 100_000 })
				];

				// Pass 1: needed = 999_791 + 141 = 999_932 → no single UTXO qualifies → pick largest (700_000)
				// Pass 2: needed = 999_791 + 209 − 700_000 = 300_000 → candidates ≥ 300_000: {300_000, 600_000} → pick 300_000
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 999_791n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(2);
				expect(result.selectedUtxos[0].value).toBe(700_000n);
				expect(result.selectedUtxos[1].value).toBe(300_000n);
				expect(result.feeSatoshis).toBe(FEE_2_INPUTS);
				expect(result.changeAmount).toBe(ZERO);
				expect(result.sufficientFunds).toBeTruthy();
			});

			it('produces less change than a largest-first approach would', () => {
				// [700k, 600k, 300k] → amount chosen so largest-first would pick [700k, 600k]
				// but smallest-sufficient restart gives [700k, 300k]
				const utxos = [
					createMockUtxo({ value: 700_000 }),
					createMockUtxo({ value: 600_000 }),
					createMockUtxo({ value: 300_000 })
				];

				// Pass 1: needed = 999_791 + 141 = 999_932 → no UTXO qualifies → pick 700_000
				// Pass 2: needed = 999_791 + 209 − 700_000 = 300_000 → pick 300_000 (not 600_000)
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 999_791n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(2);
				expect(result.selectedUtxos[1].value).toBe(300_000n); // smallest sufficient, not 600_000
				expect(result.changeAmount).toBe(ZERO);
				expect(result.sufficientFunds).toBeTruthy();
			});
		});

		describe('three-input selection', () => {
			it('restarts the smallest-sufficient search after each largest-UTXO pick', () => {
				const utxos = [
					createMockUtxo({ value: 400_000 }),
					createMockUtxo({ value: 350_000 }),
					createMockUtxo({ value: 300_000 }),
					createMockUtxo({ value: 200_000 }),
					createMockUtxo({ value: 100_000 })
				];

				// Pass 1: needed = 900_000 + 141 = 900_141 → no UTXO qualifies → pick 400_000
				// Pass 2: needed = 900_000 + 209 − 400_000 = 500_209 → no UTXO qualifies → pick 350_000
				// Pass 3: needed = 900_000 + 277 − 750_000 = 150_277 → candidates ≥ 150_277: {300_000, 200_000} → pick 200_000
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 900_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(3);
				expect(result.selectedUtxos[0].value).toBe(400_000n);
				expect(result.selectedUtxos[1].value).toBe(350_000n);
				expect(result.selectedUtxos[2].value).toBe(200_000n); // not 300_000
				expect(result.feeSatoshis).toBe(FEE_3_INPUTS);
				expect(result.changeAmount).toBe(950_000n - 900_000n - FEE_3_INPUTS); // 49_723
				expect(result.sufficientFunds).toBeTruthy();
			});
		});

		describe('fee grows with each additional input', () => {
			it('accounts for the higher fee when a second input is required', () => {
				// Single UTXO of 600_000 is enough for amount 500_000 + fee(1) = 500_141.
				// But here the largest UTXO is 300_000 which is below the needed 500_141,
				// forcing a second pick — at which point fee(2) = 209 applies.
				const utxos = [createMockUtxo({ value: 300_000 }), createMockUtxo({ value: 250_000 })];

				// Pass 1: needed = 500_000 + 141 = 500_141 → no UTXO qualifies → pick 300_000
				// Pass 2: needed = 500_000 + 209 − 300_000 = 200_209 → 250_000 ≥ 200_209 → pick 250_000
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 500_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(2);
				expect(result.feeSatoshis).toBe(FEE_2_INPUTS);
				expect(result.changeAmount).toBe(550_000n - 500_000n - FEE_2_INPUTS); // 49_791
				expect(result.sufficientFunds).toBeTruthy();
			});
		});

		describe('UTXOs with equal values', () => {
			it('selects one UTXO when any single one covers amount + fee', () => {
				const utxos = [
					createMockUtxo({ value: 500_000, vout: 0 }),
					createMockUtxo({ value: 500_000, vout: 1 }),
					createMockUtxo({ value: 500_000, vout: 2 })
				];

				// needed = 450_000 + 141 = 450_141 → 500_000 qualifies → pick one
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 450_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.selectedUtxos).toHaveLength(1);
				expect(result.selectedUtxos[0].value).toBe(500_000n);
				expect(result.sufficientFunds).toBeTruthy();
			});
		});

		describe('insufficient funds', () => {
			it('returns all available UTXOs when total is still not enough', () => {
				const utxos = [createMockUtxo({ value: 100_000 }), createMockUtxo({ value: 50_000 })];

				// 100_000 + 50_000 = 150_000 < 200_000 + 141
				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 200_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.sufficientFunds).toBeFalsy();
				expect(result.selectedUtxos).toHaveLength(2);
				expect(result.changeAmount).toBe(ZERO);
			});

			it('is insufficient when the total exactly covers amount but not amount + fee', () => {
				// total = 200_000, amount = 200_000, fee(2) = 209 → 200_000 < 200_209
				const utxos = [
					createMockUtxo({ value: 100_000 }),
					createMockUtxo({ value: 100_000, vout: 1 })
				];

				const result = calculateUtxoSelection({
					outputVSizes: [P2WPKH_OUTPUT_VSIZE],
					availableUtxos: utxos,
					amountSatoshis: 200_000n,
					feeRateMiliSatoshisPerVByte: FEE_RATE
				});

				expect(result.sufficientFunds).toBeFalsy();
			});
		});
	});

	describe('filterLockedUtxos', () => {
		const utxos = [
			createMockUtxo({
				value: 100_000,
				txid: new Uint8Array([1, 2, 3, 4]),
				vout: 0
			}),
			createMockUtxo({
				value: 200_000,
				txid: new Uint8Array([5, 6, 7, 8]),
				vout: 0
			}),
			createMockUtxo({
				value: 300_000,
				txid: new Uint8Array([9, 10, 11, 12]),
				vout: 0
			})
		];

		it('should filter out reserved UTXOs by outpoint', () => {
			const pendingUtxoOutpoints = ['04030201:0', '0c0b0a09:0'];

			const result = filterLockedUtxos({
				utxos,
				pendingUtxoOutpoints
			});

			expect(result).toHaveLength(1);
			expect(result[0].value).toBe(200_000n);
		});

		it('should keep UTXOs that share a txid with a reserved outpoint but differ in vout', () => {
			const sharedTxidUtxos = [
				createMockUtxo({ value: 100_000, txid: new Uint8Array([1, 2, 3, 4]), vout: 0 }),
				createMockUtxo({ value: 200_000, txid: new Uint8Array([1, 2, 3, 4]), vout: 1 }),
				createMockUtxo({ value: 300_000, txid: new Uint8Array([1, 2, 3, 4]), vout: 2 })
			];

			// Only vout=0 is reserved; vouts 1 and 2 must remain spendable.
			const result = filterLockedUtxos({
				utxos: sharedTxidUtxos,
				pendingUtxoOutpoints: ['04030201:0']
			});

			expect(result.map((u) => u.outpoint.vout)).toEqual([1, 2]);
		});

		it('should return all UTXOs when no pending transactions', () => {
			const result = filterLockedUtxos({
				utxos,
				pendingUtxoOutpoints: []
			});

			expect(result).toHaveLength(3);
		});

		it('should handle empty UTXO array', () => {
			const result = filterLockedUtxos({
				utxos: [],
				pendingUtxoOutpoints: ['04030201:0']
			});

			expect(result).toEqual([]);
		});
	});

	describe('filterAvailableUtxos', () => {
		const utxos = [
			createMockUtxo({ value: 100_000, height: 0 }), // Unconfirmed
			createMockUtxo({ value: 200_000, height: 3 }), // Low confirmations
			createMockUtxo({ value: 300_000, height: 10 }), // Good
			createMockUtxo({
				value: 400_000,
				height: 15,
				txid: new Uint8Array([5, 6, 7, 8]),
				vout: 0
			}), // Good but might be reserved
			createMockUtxo({
				value: 500_000,
				height: 20,
				txid: new Uint8Array([9, 10, 11, 12]),
				vout: 0
			}) // Good
		];

		it('should filter UTXOs by minimum confirmations', () => {
			const result = filterAvailableUtxos({
				utxos,
				options: {
					minConfirmations: 6,
					pendingUtxoOutpoints: []
				}
			});

			expect(result).toHaveLength(3);
			expect(result.map((u) => Number(u.value))).toEqual([300_000, 400_000, 500_000]);
		});

		it('should filter out unconfirmed transactions (height 0)', () => {
			const result = filterAvailableUtxos({
				utxos,
				options: {
					minConfirmations: 1,
					pendingUtxoOutpoints: []
				}
			});

			// Should exclude the unconfirmed one (height 0)
			expect(result).toHaveLength(4);
			expect(result.every((utxo) => utxo.height > 0)).toBeTruthy();
		});

		it('should filter out reserved UTXOs', () => {
			const pendingUtxoOutpoints = ['08070605:0'];

			const result = filterAvailableUtxos({
				utxos,
				options: {
					minConfirmations: 6,
					pendingUtxoOutpoints
				}
			});

			expect(result).toHaveLength(2);
			expect(result.map((u) => Number(u.value))).toEqual([300_000, 500_000]);
		});

		it('should keep UTXOs sharing a txid with a reserved outpoint but a different vout', () => {
			const sharedTxidUtxos = [
				createMockUtxo({
					value: 400_000,
					height: 15,
					txid: new Uint8Array([5, 6, 7, 8]),
					vout: 0
				}),
				createMockUtxo({
					value: 600_000,
					height: 18,
					txid: new Uint8Array([5, 6, 7, 8]),
					vout: 1
				})
			];

			const result = filterAvailableUtxos({
				utxos: sharedTxidUtxos,
				options: {
					minConfirmations: 6,
					pendingUtxoOutpoints: ['08070605:0']
				}
			});

			expect(result).toHaveLength(1);
			expect(result[0].value).toBe(600_000n);
			expect(result[0].outpoint.vout).toBe(1);
		});

		it('should apply both confirmation and lock filters', () => {
			const pendingUtxoOutpoints = ['0c0b0a09:0'];

			const result = filterAvailableUtxos({
				utxos,
				options: {
					minConfirmations: 10,
					pendingUtxoOutpoints
				}
			});

			// Should only have the 300_000 and 400_000 UTXOs (height >= 10, not reserved)
			expect(result).toHaveLength(2);
			expect(result.map((u) => Number(u.value))).toEqual([300_000, 400_000]);
		});

		it('should handle empty UTXO array', () => {
			const result = filterAvailableUtxos({
				utxos: [],
				options: {
					minConfirmations: 1,
					pendingUtxoOutpoints: []
				}
			});

			expect(result).toEqual([]);
		});
	});

	describe('pickLargestUtxos', () => {
		it('should return every UTXO in its order when there are no more than the limit', () => {
			const utxos = [
				createMockUtxo({ value: 1_000, vout: 0 }),
				createMockUtxo({ value: 5_000, vout: 1 }),
				createMockUtxo({ value: 3_000, vout: 2 })
			];

			expect(pickLargestUtxos({ utxos, limit: 3 })).toEqual(utxos);
			expect(pickLargestUtxos({ utxos, limit: 10 })).toEqual(utxos);
		});

		it('should keep the largest UTXOs, largest first, when there are more than the limit', () => {
			const utxos = [
				createMockUtxo({ value: 294, vout: 0 }),
				createMockUtxo({ value: 5_000, vout: 1 }),
				createMockUtxo({ value: 294, vout: 2 }),
				createMockUtxo({ value: 70_000, vout: 3 }),
				createMockUtxo({ value: 1_000, vout: 4 })
			];

			const result = pickLargestUtxos({ utxos, limit: 3 });

			expect(result.map(({ value }) => value)).toEqual([70_000n, 5_000n, 1_000n]);
			expect(result.map(({ outpoint: { vout } }) => vout)).toEqual([3, 1, 4]);
		});

		it('should not reorder the list it is given', () => {
			const utxos = [
				createMockUtxo({ value: 294, vout: 0 }),
				createMockUtxo({ value: 5_000, vout: 1 })
			];

			pickLargestUtxos({ utxos, limit: 1 });

			expect(utxos.map(({ outpoint: { vout } }) => vout)).toEqual([0, 1]);
		});

		it('should return nothing for no UTXOs', () => {
			expect(pickLargestUtxos({ utxos: [], limit: 3 })).toEqual([]);
		});
	});

	describe('calculateMaxSpendableAmount', () => {
		const feeRateMiliSatoshisPerVByte = 1_000n;

		it('should spend every available UTXO minus the fee for that many inputs', () => {
			const utxos = [
				createMockUtxo({ value: 100_000 }),
				createMockUtxo({ value: 200_000, txid: new Uint8Array([5, 6, 7, 8]) })
			];

			const result = calculateMaxSpendableAmount({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				utxos,
				pendingUtxoOutpoints: [],
				feeRateMiliSatoshisPerVByte
			});

			expect(result).toBe(
				300_000n -
					calculateFeeSatoshis({
						outputVSizes: [P2WPKH_OUTPUT_VSIZE],
						numInputs: 2,
						feeRateMiliSatoshisPerVByte
					})
			);
		});

		// Regression: the wallet balance is read at 1 confirmation but a send selects from 6, so
		// offering the balance quoted a "Max" the selection then rejected for want of funds.
		it('should exclude UTXOs below the confirmation floor a send selects from', () => {
			const utxos = [
				createMockUtxo({ value: 1_000, height: 10 }),
				createMockUtxo({ value: 40_000, height: 3, txid: new Uint8Array([5, 6, 7, 8]) })
			];

			const result = calculateMaxSpendableAmount({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				utxos,
				pendingUtxoOutpoints: [],
				feeRateMiliSatoshisPerVByte
			});

			expect(result).toBe(
				1_000n -
					calculateFeeSatoshis({
						outputVSizes: [P2WPKH_OUTPUT_VSIZE],
						numInputs: 1,
						feeRateMiliSatoshisPerVByte
					})
			);
		});

		it('should exclude UTXOs reserved by a pending transaction', () => {
			const utxos = [
				createMockUtxo({ value: 100_000 }),
				createMockUtxo({ value: 200_000, txid: new Uint8Array([5, 6, 7, 8]) })
			];

			const result = calculateMaxSpendableAmount({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				utxos,
				pendingUtxoOutpoints: ['08070605:0'],
				feeRateMiliSatoshisPerVByte
			});

			expect(result).toBe(
				100_000n -
					calculateFeeSatoshis({
						outputVSizes: [P2WPKH_OUTPUT_VSIZE],
						numInputs: 1,
						feeRateMiliSatoshisPerVByte
					})
			);
		});

		it('should return zero when nothing is available', () => {
			const result = calculateMaxSpendableAmount({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				utxos: [createMockUtxo({ value: 100_000, height: 0 })],
				pendingUtxoOutpoints: [],
				feeRateMiliSatoshisPerVByte
			});

			expect(result).toBe(ZERO);
		});

		it('should return zero rather than a negative amount when the fee exceeds the funds', () => {
			const result = calculateMaxSpendableAmount({
				outputVSizes: [P2WPKH_OUTPUT_VSIZE],
				utxos: [createMockUtxo({ value: 1 })],
				pendingUtxoOutpoints: [],
				feeRateMiliSatoshisPerVByte
			});

			expect(result).toBe(ZERO);
		});
	});

	describe('calculateUtxoSelection with fees', () => {
		it('should calculate fee correctly', () => {
			const selection: UtxoSelectionResult = {
				selectedUtxos: [createMockUtxo({ value: 500_000 })],
				totalInputValue: 500_000n,
				changeAmount: 300_000n,
				sufficientFunds: true,
				feeSatoshis: 50_000n
			};
			const amountSatoshis = 150_000n;

			// Fee = totalInput - (amount + change) = 500_000 - (150_000 + 300_000) = 50_000
			const calculatedFee = selection.totalInputValue - (amountSatoshis + selection.changeAmount);

			expect(calculatedFee).toBe(50_000n);
			expect(selection.feeSatoshis).toBe(50_000n);
		});

		it('should handle ZERO change amount', () => {
			const selection: UtxoSelectionResult = {
				selectedUtxos: [createMockUtxo({ value: 200_000 })],
				totalInputValue: 200_000n,
				changeAmount: ZERO,
				sufficientFunds: true,
				feeSatoshis: 20_000n
			};
			const amountSatoshis = 180_000n;

			// Fee = 200_000 - (180_000 + 0) = 20_000
			const calculatedFee = selection.totalInputValue - (amountSatoshis + selection.changeAmount);

			expect(calculatedFee).toBe(20_000n);
			expect(selection.feeSatoshis).toBe(20_000n);
		});

		it('should handle multiple UTXOs in selection', () => {
			const selection: UtxoSelectionResult = {
				selectedUtxos: [createMockUtxo({ value: 300_000 }), createMockUtxo({ value: 200_000 })],
				totalInputValue: 500_000n,
				changeAmount: 100_000n,
				sufficientFunds: true,
				feeSatoshis: 50_000n
			};
			const amountSatoshis = 350_000n;

			// Fee = 500_000 - (350_000 + 100_000) = 50_000
			const calculatedFee = selection.totalInputValue - (amountSatoshis + selection.changeAmount);

			expect(calculatedFee).toBe(50_000n);
			expect(selection.feeSatoshis).toBe(50_000n);
		});

		it('should return ZERO when no fee is applied', () => {
			const selection: UtxoSelectionResult = {
				selectedUtxos: [createMockUtxo({ value: 100_000 })],
				totalInputValue: 100_000n,
				changeAmount: 30_000n,
				sufficientFunds: true,
				feeSatoshis: ZERO
			};
			const amountSatoshis = 70_000n;

			// Fee = 100_000 - (70_000 + 30_000) = 0
			const calculatedFee = selection.totalInputValue - (amountSatoshis + selection.changeAmount);

			expect(calculatedFee).toBe(ZERO);
			expect(selection.feeSatoshis).toBe(ZERO);
		});
	});

	describe('sizing by the recipient output', () => {
		// One mainnet address per script type a send can pay.
		const recipients = [
			{ type: 'P2PKH', address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' },
			{ type: 'P2SH', address: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy' },
			{ type: 'P2WPKH', address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' },
			{
				type: 'P2WSH',
				address: 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'
			},
			{
				type: 'P2TR',
				address: 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'
			}
		];

		const minFeeRate = 1_000n;

		describe('the fee at 1 sat/vB', () => {
			// Private key 1: its public key is the secp256k1 generator point.
			const privateKey = Uint8Array.from([...Array(31).fill(0), 1]);
			const publicKey = Buffer.from(getPublicKey(privateKey));
			const { address: walletAddress } = payments.p2wpkh({ pubkey: publicKey });

			const signer: SignerAsync = {
				publicKey,
				sign: async (hash: Buffer): Promise<Buffer> =>
					Buffer.from((await signAsync(Uint8Array.from(hash), privateKey)).toCompactRawBytes())
			};

			// The vsize of the signed transaction the backend path builds, with a change output, as
			// the fee prices one.
			const builtVSize = async ({
				numInputs,
				destination
			}: {
				numInputs: number;
				destination: string;
			}): Promise<number> => {
				assertNonNullish(walletAddress);

				const psbt = buildBtcSendPsbt({
					utxos: Array.from({ length: numInputs }, (_, index) =>
						createMockUtxo({ value: 50_000, txid: new Uint8Array(32).fill(index + 1) })
					),
					outputs: [{ destination, amount: 10_000n }],
					changeAddress: walletAddress,
					feeSatoshis: 1_000n,
					network: 'mainnet'
				});

				await Promise.all(psbt.txInputs.map((_, index) => psbt.signInputAsync(index, signer)));

				const { hex } = finalizeSignedBtcPsbt({ psbt });

				return Transaction.fromHex(hex).virtualSize();
			};

			it.each(
				recipients.flatMap((recipient) => [1, 3].map((numInputs) => ({ ...recipient, numInputs })))
			)(
				'should cover the built transaction for a $type recipient with $numInputs input(s)',
				async ({ address, numInputs }) => {
					const vsize = await builtVSize({ numInputs, destination: address });

					const feeSatoshis = calculateFeeSatoshis({
						numInputs,
						outputVSizes: [btcOutputVSize({ address })],
						feeRateMiliSatoshisPerVByte: minFeeRate
					});

					expect(feeSatoshis).toBeGreaterThanOrEqual(BigInt(vsize));
				}
			);

			// A live LI.FI LayerSwap quote's kept outputs (2026-11-13): a P2TR deposit, an 18-byte memo
			// and LI.FI's fee.
			const lifiOutputs = [
				{
					script: btcAddressToOutputScript({
						address: 'bc1plxa9q77gz9r33g8pd4c2ygzezchjffuedtzdrkclyceseyw8v80qasmquf',
						network: 'mainnet'
					}),
					value: 997_500n
				},
				{
					script: Uint8Array.from(Buffer.from('6a12313731363366323b3d7c6c6966693df52ece', 'hex')),
					value: ZERO
				},
				{
					script: btcAddressToOutputScript({
						address: 'bc1qn2cstnjlvhxf60j3ujeyq0h0rqc7kklap8j94g',
						network: 'mainnet'
					}),
					value: 2_500n
				}
			];

			const lifiOutputVSizes = lifiOutputs.map(({ script }) => btcScriptOutputVSize(script));

			const builtLifiVSize = async (numInputs: number): Promise<number> => {
				assertNonNullish(walletAddress);

				const psbt = buildBtcScriptOutputsPsbt({
					utxos: Array.from({ length: numInputs }, (_, index) =>
						createMockUtxo({ value: 1_100_000, txid: new Uint8Array(32).fill(index + 1) })
					),
					outputs: lifiOutputs,
					changeIndex: 2,
					changeAddress: walletAddress,
					feeSatoshis: 1_000n,
					network: 'mainnet',
					sequence: 0xfffffffd
				});

				await Promise.all(psbt.txInputs.map((_, index) => psbt.signInputAsync(index, signer)));

				const { hex } = finalizeSignedBtcPsbt({ psbt });

				return Transaction.fromHex(hex).virtualSize();
			};

			it.each([1, 3])(
				"should cover a built LI.FI layout with %s input(s), from its outputs' scripts",
				async (numInputs) => {
					const vsize = await builtLifiVSize(numInputs);

					const feeSatoshis = calculateFeeSatoshis({
						numInputs,
						outputVSizes: lifiOutputVSizes,
						feeRateMiliSatoshisPerVByte: minFeeRate
					});

					expect(feeSatoshis).toBeGreaterThanOrEqual(BigInt(vsize));
				}
			);

			it('should not cover a LI.FI layout priced as one largest output', async () => {
				const vsize = await builtLifiVSize(1);

				const feeSatoshis = calculateFeeSatoshis({
					numInputs: 1,
					outputVSizes: [btcOutputVSize({ address: undefined })],
					feeRateMiliSatoshisPerVByte: minFeeRate
				});

				expect(feeSatoshis).toBeLessThan(BigInt(vsize));
			});

			// Regression: every output was priced as P2WPKH, so a send to a 34-byte script was quoted
			// below 1 sat/vB, which the backend's fee floor refuses and nodes do not relay.
			it.each(recipients.filter(({ type }) => type === 'P2WSH' || type === 'P2TR'))(
				'should not have covered a $type recipient when priced as P2WPKH',
				async ({ address }) => {
					const vsize = await builtVSize({ numInputs: 1, destination: address });

					const feeSatoshis = calculateFeeSatoshis({
						numInputs: 1,
						outputVSizes: [P2WPKH_OUTPUT_VSIZE],
						feeRateMiliSatoshisPerVByte: minFeeRate
					});

					expect(feeSatoshis).toBeLessThan(BigInt(vsize));
				}
			);
		});

		describe('Max', () => {
			const utxos = [createMockUtxo({ value: 10_000 })];

			const maxFor = (recipientOutputVSize: number): bigint =>
				calculateMaxSpendableAmount({
					utxos,
					pendingUtxoOutpoints: [],
					outputVSizes: [recipientOutputVSize],
					feeRateMiliSatoshisPerVByte: minFeeRate
				});

			const selectable = ({
				amountSatoshis,
				outputVSizes
			}: {
				amountSatoshis: bigint;
				outputVSizes: number[];
			}): boolean =>
				calculateUtxoSelection({
					availableUtxos: utxos,
					amountSatoshis,
					outputVSizes,
					feeRateMiliSatoshisPerVByte: minFeeRate
				}).sufficientFunds;

			it.each(recipients)(
				'should offer a Max the selection accepts for a $type recipient',
				({ address }) => {
					const recipientOutputVSize = btcOutputVSize({ address });

					expect(
						selectable({
							amountSatoshis: maxFor(recipientOutputVSize),
							outputVSizes: [recipientOutputVSize]
						})
					).toBeTruthy();
				}
			);

			it.each(recipients)(
				'should offer a Max without a recipient that the selection accepts for a $type one',
				({ address }) => {
					const maxWithoutRecipient = maxFor(btcOutputVSize({ address: undefined }));

					expect(maxWithoutRecipient).toBe(10_000n - 153n);
					expect(
						selectable({
							amountSatoshis: maxWithoutRecipient,
							outputVSizes: [btcOutputVSize({ address })]
						})
					).toBeTruthy();
				}
			);

			it('should offer a Max for a layout of outputs that the selection accepts for it', () => {
				// A P2TR deposit, an 18-byte memo and a P2WPKH fee: 213 vbytes with change.
				const outputVSizes = [43, 29, 31];

				const max = calculateMaxSpendableAmount({
					utxos,
					pendingUtxoOutpoints: [],
					outputVSizes,
					feeRateMiliSatoshisPerVByte: minFeeRate
				});

				expect(max).toBe(10_000n - 213n);
				expect(selectable({ amountSatoshis: max, outputVSizes })).toBeTruthy();
				expect(selectable({ amountSatoshis: max + 1n, outputVSizes })).toBeFalsy();
			});

			// Regression: with one 10 000-sat UTXO at 1 sat/vB, Max offered 9 859 sats (two P2WPKH
			// outputs), which a P2TR-aware selection, needing 153 sats of fee, refuses.
			it('should not offer a P2WPKH-priced Max for a P2TR recipient', () => {
				const p2trOutputVSize = btcOutputVSize({
					address: 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'
				});

				expect(maxFor(P2WPKH_OUTPUT_VSIZE)).toBe(9_859n);
				expect(selectable({ amountSatoshis: 9_859n, outputVSizes: [p2trOutputVSize] })).toBeFalsy();
				expect(maxFor(p2trOutputVSize)).toBe(9_847n);
			});
		});
	});

	describe('the send input cap', () => {
		const rate = 1000n;
		const outputVSizes = [31];
		const fee = (numInputs: number) =>
			calculateFeeSatoshis({ numInputs, outputVSizes, feeRateMiliSatoshisPerVByte: rate });
		const utxos = ({ count, value, from = 0 }: { count: number; value: number; from?: number }) =>
			Array.from({ length: count }, (_, i) =>
				createMockUtxo({ value, txid: Uint8Array.from([7, (from + i) % 256, (from + i) >> 8]) })
			);

		it('should cap every send, with the flag off or on', () => {
			expect(btcSendMaxInputs()).toBe(BTC_SEND_MAX_INPUTS);

			btcSendViaBackend.enabled = true;

			expect(btcSendMaxInputs()).toBe(BTC_SEND_MAX_INPUTS);
		});

		it('should select up to the cap, and refuse funds that need one input more', () => {
			const availableUtxos = utxos({ count: BTC_SEND_MAX_INPUTS + 1, value: 10_000 });
			const atCap = BigInt(BTC_SEND_MAX_INPUTS) * 10_000n - fee(BTC_SEND_MAX_INPUTS);
			const select = ({
				amountSatoshis,
				maxInputs
			}: {
				amountSatoshis: bigint;
				maxInputs?: number;
			}) =>
				calculateUtxoSelection({
					availableUtxos,
					amountSatoshis,
					outputVSizes,
					feeRateMiliSatoshisPerVByte: rate,
					maxInputs
				});

			const fits = select({ amountSatoshis: atCap, maxInputs: BTC_SEND_MAX_INPUTS });

			expect(fits.sufficientFunds).toBeTruthy();
			expect(fits.selectedUtxos).toHaveLength(BTC_SEND_MAX_INPUTS);

			expect(
				select({ amountSatoshis: atCap + 1n, maxInputs: BTC_SEND_MAX_INPUTS }).sufficientFunds
			).toBeFalsy();
			expect(select({ amountSatoshis: atCap + 1n }).sufficientFunds).toBeTruthy();
		});

		it('should offer as Max what the largest inputs within the cap carry, and the selection accept it', () => {
			const large = utxos({ count: BTC_SEND_MAX_INPUTS, value: 10_000 });
			const small = utxos({ count: 50, value: 1_000, from: BTC_SEND_MAX_INPUTS });
			const all = [...small, ...large];

			const max = calculateMaxSpendableAmount({
				utxos: all,
				pendingUtxoOutpoints: [],
				outputVSizes,
				feeRateMiliSatoshisPerVByte: rate,
				maxInputs: BTC_SEND_MAX_INPUTS
			});

			expect(max).toBe(BigInt(BTC_SEND_MAX_INPUTS) * 10_000n - fee(BTC_SEND_MAX_INPUTS));
			expect(
				calculateUtxoSelection({
					availableUtxos: all,
					amountSatoshis: max,
					outputVSizes,
					feeRateMiliSatoshisPerVByte: rate,
					maxInputs: BTC_SEND_MAX_INPUTS
				}).sufficientFunds
			).toBeTruthy();

			expect(
				calculateMaxSpendableAmount({
					utxos: all,
					pendingUtxoOutpoints: [],
					outputVSizes,
					feeRateMiliSatoshisPerVByte: rate
				})
			).toBe(BigInt(BTC_SEND_MAX_INPUTS) * 10_000n + 50n * 1_000n - fee(all.length));
		});
	});

	describe('isUtxosPageRefusedError', () => {
		// The reject of `bitcoin_get_utxos_query`, as the agent's error message carries it.
		const rejected = (variant: string): Error =>
			new Error(
				`The replica returned a rejection error:\n  Reject code: 5\n  Reject text: get_utxos_query failed: ${variant}\n`
			);

		it('should be true for a page token whose snapshot the canister no longer keeps', () => {
			expect(
				isUtxosPageRefusedError(rejected('UnknownTipBlockHash { tip_block_hash: [1, 2] }'))
			).toBeTruthy();
		});

		it('should be true for a page token the canister cannot read', () => {
			expect(
				isUtxosPageRefusedError(rejected('MalformedPage { err: "Could not parse page" }'))
			).toBeTruthy();
		});

		it('should be false for any other failure', () => {
			expect(
				isUtxosPageRefusedError(rejected('MinConfirmationsTooLarge { given: 7, max: 6 }'))
			).toBeFalsy();
			expect(isUtxosPageRefusedError(new Error('Failed to fetch'))).toBeFalsy();
		});

		it('should be false for a value that is not an error', () => {
			expect(isUtxosPageRefusedError('UnknownTipBlockHash')).toBeFalsy();
			expect(isUtxosPageRefusedError(undefined)).toBeFalsy();
		});
	});

	describe('resetUtxosDataStores', () => {
		beforeEach(() => {
			allUtxosStore.reset();
			feeRatePercentilesStore.reset();
			btcPendingSentTransactionsStore.reset();
		});

		it('should reset all UTXO-related stores', () => {
			allUtxosStore.setAllUtxos({
				allUtxos: [createMockUtxo({ value: 100_000 })]
			});
			feeRatePercentilesStore.setFeeRateFromPercentiles({
				feeRateFromPercentiles: 5000n
			});
			btcPendingSentTransactionsStore.setPendingTransactions({
				address: 'test-address',
				pendingTransactions: []
			});

			expect(get(allUtxosStore)?.allUtxos).toBeDefined();
			expect(get(feeRatePercentilesStore)?.feeRateFromPercentiles).toBeDefined();
			expect(get(btcPendingSentTransactionsStore)['test-address']).toBeDefined();

			resetUtxosDataStores();

			expect(get(allUtxosStore)).toBeNull();
			expect(get(feeRatePercentilesStore)).toBeNull();
			expect(get(btcPendingSentTransactionsStore)).toEqual({});
		});
	});
});
