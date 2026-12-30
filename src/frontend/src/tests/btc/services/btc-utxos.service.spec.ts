// Hoisted holder for values used/assigned inside the vi.mock factory
interface TxEntry {
	txid: unknown;
	utxos?: Array<{ value: bigint; outpoint: { txid: unknown; vout: number } }>;
}
type StoreValue = Record<string, { certified: true; data: Array<TxEntry> | null }>;

interface SetPendingTransactionsParams {
	address: string;
	pendingTransactions: Array<TxEntry>;
}

interface SetPendingTransactionsErrorParams {
	address: string;
}

const mockStoreApi = vi.hoisted(() => ({
	setStoreValue: (_v: StoreValue) => {},
	setPendingTransactions: (_params: SetPendingTransactionsParams) => {},
	setPendingTransactionsError: (_params: SetPendingTransactionsErrorParams) => {},
	reset: () => {}
}));

// Mock the btcPendingSentTransactionsStore BEFORE importing the module under test
vi.mock('$btc/stores/btc-pending-sent-transactions.store', async () => {
	const { writable } = await import('svelte/store');
	const store = writable<StoreValue>({});
	// Assign through the hoisted holder instead of touching top-level variables
	mockStoreApi.setStoreValue = (v: StoreValue) => store.set(v);
	mockStoreApi.setPendingTransactions = ({
		address,
		pendingTransactions
	}: SetPendingTransactionsParams) => {
		store.update((current) => ({
			...current,
			[address]: { certified: true, data: pendingTransactions }
		}));
	};
	mockStoreApi.setPendingTransactionsError = ({ address }: SetPendingTransactionsErrorParams) => {
		store.update((current) => ({
			...current,
			[address]: { certified: true, data: null }
		}));
	};
	mockStoreApi.reset = () => store.set({});

	return {
		btcPendingSentTransactionsStore: {
			...store,
			setPendingTransactions: mockStoreApi.setPendingTransactions,
			setPendingTransactionsError: mockStoreApi.setPendingTransactionsError,
			reset: mockStoreApi.reset
		}
	};
});

// Mock the loadBtcPendingSentTransactions function
vi.mock('$btc/services/btc-pending-sent-transactions.services', () => ({
	loadBtcPendingSentTransactions: vi.fn().mockResolvedValue({ success: true })
}));

import { BTC_LARGEST_OUTPUT_VSIZE, BTC_SEND_MAX_INPUTS } from '$btc/constants/btc.constants';
import { getFeeRateFromPercentiles, prepareBtcSend } from '$btc/services/btc-utxos.service';
import type { BtcAddress } from '$btc/types/address';
import { BtcPrepareSendError } from '$btc/types/btc-send';
import { calculateFeeSatoshis } from '$btc/utils/btc-utxos.utils';
import * as backendApi from '$lib/api/backend.api';
import { ZERO } from '$lib/constants/app.constants';
import type { Amount } from '$lib/types/send';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { btcSendViaBackend } from '$tests/utils/btc-env.test-utils';
import type { BitcoinNetwork, CkBtcMinterDid } from '@icp-sdk/canisters/ckbtc';

// Mock environment variables
vi.mock('$env/networks/networks.icrc.env', () => ({
	IC_CKBTC_MINTER_CANISTER_ID: 'rdmx6-jaaaa-aaaah-qcaiq-cai',
	BITCOIN_CANISTER_IDS: {
		'rdmx6-jaaaa-aaaah-qcaiq-cai': 'ghsi2-tqaaa-aaaan-aaaca-cai'
	}
}));

describe('btc-utxos.service', () => {
	const mockBtcAddress: BtcAddress = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
	const mockNetwork: BitcoinNetwork = 'mainnet';
	const mockAmount: Amount = 0.001;
	const mockFeeRateFromPercentiles = 5000n;

	const mockUtxo: CkBtcMinterDid.Utxo = {
		value: 500000n,
		height: 100,
		outpoint: {
			txid: new Uint8Array([1, 2, 3, 4]),
			vout: 0
		}
	};

	const mockAllUtxos = [mockUtxo];

	const mockFeePercentiles = {
		fee_percentiles: BigUint64Array.from([1000n, 2000n, 5000n, 10000n, 20000n])
	};

	const defaultParams = {
		amount: mockAmount,
		source: mockBtcAddress,
		allUtxos: mockAllUtxos,
		feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles
	};

	beforeEach(() => {
		vi.clearAllMocks();
		// Initialize the pending transactions store with empty data for the test address
		mockStoreApi.setStoreValue({
			[mockBtcAddress]: { certified: true as const, data: [] }
		});
	});

	describe('prepareBtcSend', () => {
		it('should successfully prepare transaction UTXOs', () => {
			const result = prepareBtcSend(defaultParams);

			expect(result).toEqual({
				feeSatoshis: expect.any(BigInt),
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: expect.any(Array),
				error: undefined
			});
			expect(result.feeSatoshis).toBeGreaterThan(ZERO);
			expect(result.utxos.length).toBeGreaterThan(0);
		});

		it('should return error when no available UTXOs found', () => {
			const result = prepareBtcSend({
				...defaultParams,
				allUtxos: []
			});

			expect(result).toEqual({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: [],
				error: BtcPrepareSendError.InsufficientBalance
			});
		});

		it('should return error when pending transactions store is not initialized', () => {
			// Set store to empty state (no address data)
			mockStoreApi.setStoreValue({});

			const result = prepareBtcSend(defaultParams);

			expect(result).toEqual({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: [],
				error: BtcPrepareSendError.PendingTransactionsNotAvailable
			});
		});

		it('should return error when pending transactions data is null for address', () => {
			// Set store with null data for the address (simulating failed backend call)
			mockStoreApi.setStoreValue({
				[mockBtcAddress]: { certified: true as const, data: null }
			});

			const result = prepareBtcSend(defaultParams);

			expect(result).toEqual({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: [],
				error: BtcPrepareSendError.PendingTransactionsNotAvailable
			});
		});

		it('should successfully prepare transaction when pending transactions store is properly initialized', () => {
			// Ensure store is properly initialized with empty pending transactions
			mockStoreApi.setStoreValue({
				[mockBtcAddress]: { certified: true as const, data: [] }
			});

			const result = prepareBtcSend(defaultParams);

			expect(result).toEqual({
				feeSatoshis: expect.any(BigInt),
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: expect.any(Array),
				error: undefined
			});
			expect(result.feeSatoshis).toBeGreaterThan(ZERO);
			expect(result.utxos.length).toBeGreaterThan(0);
		});

		it('should successfully prepare transaction with existing pending transactions', () => {
			// Initialize store with some pending transactions that have UTXOs
			const mockPendingTransaction = {
				txid: new Uint8Array([99, 100, 101, 102]), // This is the pending transaction ID
				utxos: [
					{
						value: 300000n,
						outpoint: {
							txid: new Uint8Array([200, 201, 202, 203]), // This is the UTXO transaction ID that will be checked
							vout: 0
						}
					}
				]
			};

			mockStoreApi.setStoreValue({
				[mockBtcAddress]: {
					certified: true as const,
					data: [mockPendingTransaction]
				}
			});

			const result = prepareBtcSend(defaultParams);

			expect(result).toEqual({
				feeSatoshis: expect.any(BigInt),
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: expect.any(Array),
				error: undefined
			});
			expect(result.feeSatoshis).toBeGreaterThan(ZERO);
			expect(result.utxos.length).toBeGreaterThan(0);
		});

		it('should keep a UTXO available when only a different vout of the same parent tx is reserved', () => {
			// Two UTXOs share the same parent txid but differ in vout. The pending
			// tx reserves vout=0; vout=1 must remain spendable.
			const sharedTxid = new Uint8Array([10, 20, 30, 40]);
			const reservedUtxo: CkBtcMinterDid.Utxo = {
				value: 200_000n,
				height: 100,
				outpoint: { txid: sharedTxid, vout: 0 }
			};
			const spendableUtxo: CkBtcMinterDid.Utxo = {
				value: 500_000n,
				height: 100,
				outpoint: { txid: sharedTxid, vout: 1 }
			};

			mockStoreApi.setStoreValue({
				[mockBtcAddress]: {
					certified: true as const,
					data: [
						{
							txid: new Uint8Array([99]),
							utxos: [{ value: 200_000n, outpoint: { txid: sharedTxid, vout: 0 } }]
						}
					]
				}
			});

			const result = prepareBtcSend({
				...defaultParams,
				allUtxos: [reservedUtxo, spendableUtxo]
			});

			expect(result.error).toBeUndefined();
			expect(result.utxos).toHaveLength(1);
			expect(result.utxos[0].outpoint.vout).toBe(1);
			expect(result.utxos[0].value).toBe(500_000n);
		});

		it('should return UtxoLocked when every available UTXO is reserved by pending transactions', () => {
			const txidA = new Uint8Array([1, 2, 3, 4]);
			const txidB = new Uint8Array([5, 6, 7, 8]);
			const utxoA: CkBtcMinterDid.Utxo = {
				value: 200_000n,
				height: 100,
				outpoint: { txid: txidA, vout: 0 }
			};
			const utxoB: CkBtcMinterDid.Utxo = {
				value: 300_000n,
				height: 100,
				outpoint: { txid: txidB, vout: 0 }
			};

			mockStoreApi.setStoreValue({
				[mockBtcAddress]: {
					certified: true as const,
					data: [
						{
							txid: new Uint8Array([99]),
							utxos: [
								{ value: 200_000n, outpoint: { txid: txidA, vout: 0 } },
								{ value: 300_000n, outpoint: { txid: txidB, vout: 0 } }
							]
						}
					]
				}
			});

			const result = prepareBtcSend({
				...defaultParams,
				allUtxos: [utxoA, utxoB]
			});

			expect(result).toEqual({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: [],
				error: BtcPrepareSendError.UtxoLocked
			});
		});

		// The backend's `btc_get_spendable_utxos` leaves reserved UTXOs out, so a wallet whose every
		// UTXO a pending send reserves gets none at all, beside that send.
		it('should return UtxoLocked when there are no UTXOs and pending transactions reserve some', () => {
			mockStoreApi.setStoreValue({
				[mockBtcAddress]: {
					certified: true as const,
					data: [
						{
							txid: new Uint8Array([99]),
							utxos: [
								{ value: 500_000n, outpoint: { txid: new Uint8Array([1, 2, 3, 4]), vout: 0 } }
							]
						}
					]
				}
			});

			const result = prepareBtcSend({ ...defaultParams, allUtxos: [] });

			expect(result).toEqual({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: [],
				error: BtcPrepareSendError.UtxoLocked
			});
		});

		it('should refuse, with the flag off or on, an amount that needs more inputs than the cap', () => {
			const utxos: CkBtcMinterDid.Utxo[] = Array.from(
				{ length: BTC_SEND_MAX_INPUTS + 1 },
				(_, i) => ({
					value: 10_000n,
					height: 100,
					outpoint: { txid: Uint8Array.from([3, i]), vout: 0 }
				})
			);
			// One satoshi more than the cap's inputs carry, at this rate and for the largest output.
			const amount =
				Number(
					BigInt(BTC_SEND_MAX_INPUTS) * 10_000n -
						calculateFeeSatoshis({
							numInputs: BTC_SEND_MAX_INPUTS,
							outputVSizes: [BTC_LARGEST_OUTPUT_VSIZE],
							feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles
						}) +
						1n
				) / 100_000_000;

			expect(prepareBtcSend({ ...defaultParams, allUtxos: utxos, amount }).error).toBe(
				BtcPrepareSendError.InsufficientBalanceForFee
			);

			btcSendViaBackend.enabled = true;

			expect(prepareBtcSend({ ...defaultParams, allUtxos: utxos, amount }).error).toBe(
				BtcPrepareSendError.InsufficientBalanceForFee
			);
		});

		it('should return UtxoLocked error when all UTXOs are filtered out by confirmations', () => {
			const unconfirmedUtxo: CkBtcMinterDid.Utxo = {
				value: 500000n,
				height: 0,
				outpoint: {
					txid: new Uint8Array([1, 2, 3, 4]),
					vout: 0
				}
			};

			const result = prepareBtcSend({
				...defaultParams,
				allUtxos: [unconfirmedUtxo]
			});

			expect(result).toEqual({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: mockFeeRateFromPercentiles,
				utxos: [],
				error: BtcPrepareSendError.UtxoLocked
			});
		});

		it('should handle insufficient balance for fee scenario', () => {
			// Mock a scenario where there are UTXOs but insufficient balance for fee
			const smallUtxo: CkBtcMinterDid.Utxo = {
				value: 10000n, // Small UTXO value
				height: 100,
				outpoint: {
					txid: new Uint8Array([1, 2, 3, 4]),
					vout: 0
				}
			};

			// Large amount that would require more than available
			const largeAmount = 0.09; // 9,000,000 satoshis, larger than 10,000 satoshi UTXO
			const params = {
				...defaultParams,
				amount: largeAmount,
				allUtxos: [smallUtxo]
			};

			const result = prepareBtcSend(params);

			expect(result.error).toBe(BtcPrepareSendError.InsufficientBalanceForFee);
		});

		it('should handle multiple UTXOs correctly', () => {
			const mockUtxo2: CkBtcMinterDid.Utxo = {
				value: 300000n,
				height: 101,
				outpoint: {
					txid: new Uint8Array([5, 6, 7, 8]),
					vout: 1
				}
			};

			const result = prepareBtcSend({
				...defaultParams,
				allUtxos: [mockUtxo, mockUtxo2]
			});

			expect(result.utxos.length).toBeGreaterThanOrEqual(1);
			expect(result.feeSatoshis).toBeGreaterThan(ZERO);
			expect(result.error).toBeUndefined();
		});

		// 1 input + recipient + P2WPKH change, at 5 sat/vB.
		it.each([
			{ recipient: 'a P2WPKH recipient', destination: mockBtcAddress, feeSatoshis: 141n * 5n },
			{
				recipient: 'a P2TR recipient',
				destination: 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0',
				feeSatoshis: 153n * 5n
			},
			{ recipient: 'no recipient yet', destination: undefined, feeSatoshis: 153n * 5n }
		])(
			'should size the recipient output in the fee for $recipient',
			({ destination, feeSatoshis }) => {
				const result = prepareBtcSend({ ...defaultParams, destination });

				expect(result.feeSatoshis).toBe(feeSatoshis);
				expect(result.utxos).toHaveLength(1);
			}
		);

		it('should size every output of a layout in the fee, in place of the recipient', () => {
			// 1 input + a P2TR deposit (43) + an 18-byte memo (29) + a P2WPKH fee (31) + change (31)
			// = 213 vB, at 5 sat/vB.
			const result = prepareBtcSend({
				...defaultParams,
				destination: mockBtcAddress,
				outputVSizes: [43, 29, 31]
			});

			expect(result.feeSatoshis).toBe(213n * 5n);
			expect(result.utxos).toHaveLength(1);
		});
	});

	describe('getFeeRateFromPercentiles', () => {
		it('should throw error when no fee percentiles are available', async () => {
			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue({
				fee_percentiles: BigUint64Array.from([])
			});

			await expect(
				getFeeRateFromPercentiles({
					identity: mockIdentity,
					network: mockNetwork
				})
			).rejects.toThrow('No fee percentiles available - cannot calculate transaction fee');
		});

		it('should throw error when fee percentiles is null', async () => {
			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue({
				fee_percentiles: null as unknown as BigUint64Array
			});

			await expect(
				getFeeRateFromPercentiles({
					identity: mockIdentity,
					network: mockNetwork
				})
			).rejects.toThrow('No fee percentiles available - cannot calculate transaction fee');
		});

		it('should return minimum fee rate when calculated fee is too low', async () => {
			// Very low fees in millisats that should trigger minimum fee rate
			const lowFeePercentiles = {
				fee_percentiles: BigUint64Array.from([100n, 200n, 500n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(lowFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// Should apply minimum fee rate of 1000n millisats/vbyte (median 200n millisats < 1000n, so minimum applies)
			expect(result).toBe(1_000n);
		});

		it('should return capped fee rate when calculated fee is too high', async () => {
			// Very high fees in millisats that should trigger maximum fee rate cap
			const highFeePercentiles = {
				fee_percentiles: BigUint64Array.from([200_000n, 300_000n, 500_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(highFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// Should cap at maximum fee rate of 100_000n millisats/vbyte (median 300_000n > 100_000n, so cap applies)
			expect(result).toBe(100_000n);
		});

		it('should correctly convert from millisats to sats using median', async () => {
			// Fee percentiles in millisats per vbyte - median should be 6000n millisats
			const feePercentiles = {
				fee_percentiles: BigUint64Array.from([2_000n, 4_000n, 6_000n, 8_000n, 10_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(feePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// Median of [2_000n, 4_000n, 6_000n, 8_000n, 10_000n] is 6_000n millisats
			expect(result).toBe(6_000n);
		});

		it('should handle odd number of fee percentiles correctly', async () => {
			// Odd number of percentiles - median should be middle element
			const oddFeePercentiles = {
				fee_percentiles: BigUint64Array.from([3_000n, 5_000n, 7_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(oddFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// Median of [3_000n, 5_000n, 7_000n] is 5_000n millisats
			expect(result).toBe(5_000n);
		});

		it('should handle even number of fee percentiles correctly', async () => {
			// Even number of percentiles - should take middle element (index 1 for length 4)
			const evenFeePercentiles = {
				fee_percentiles: BigUint64Array.from([2_000n, 4_000n, 6_000n, 8_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(evenFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// Math.floor(4 / 2) = 2, so percentiles[2] = 6_000n millisats
			expect(result).toBe(6_000n);
		});

		it('should handle single fee percentile correctly', async () => {
			// Single percentile - should use that value as median
			const singleFeePercentile = {
				fee_percentiles: BigUint64Array.from([5_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(singleFeePercentile);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// Single value 5_000n millisats
			expect(result).toBe(5_000n);
		});

		it('should handle zero fee percentile with minimum fallback', async () => {
			// Zero fee that should trigger minimum fee rate
			const zeroFeePercentiles = {
				fee_percentiles: BigUint64Array.from([ZERO])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(zeroFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// 0n millisats, should apply minimum of 1_000n millisats/vbyte
			expect(result).toBe(1_000n);
		});

		it('should handle boundary case at minimum fee rate threshold', async () => {
			// Exactly 1_000n millisats/vbyte (should not trigger minimum)
			const boundaryFeePercentiles = {
				fee_percentiles: BigUint64Array.from([1_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(boundaryFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// 1_000n millisats/vbyte, should not trigger minimum fallback
			expect(result).toBe(1_000n);
		});

		it('should handle boundary case at maximum fee rate threshold', async () => {
			// Exactly 100_000n millisats/vbyte (should not trigger cap)
			const boundaryFeePercentiles = {
				fee_percentiles: BigUint64Array.from([100_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(boundaryFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// 100_000n millisats/vbyte, should not trigger cap
			expect(result).toBe(100_000n);
		});

		it('should handle testnet network correctly', async () => {
			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(mockFeePercentiles);

			await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: 'testnet'
			});

			expect(backendApi.getCurrentBtcFeePercentiles).toHaveBeenCalledWith({
				identity: mockIdentity,
				network: { testnet: null }
			});
		});

		it('should handle regtest network correctly', async () => {
			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(mockFeePercentiles);

			await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: 'regtest'
			});

			expect(backendApi.getCurrentBtcFeePercentiles).toHaveBeenCalledWith({
				identity: mockIdentity,
				network: { regtest: null }
			});
		});

		it('should propagate errors from backend API', async () => {
			const apiError = new Error('Backend API error');

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockRejectedValue(apiError);

			await expect(
				getFeeRateFromPercentiles({
					identity: mockIdentity,
					network: mockNetwork
				})
			).rejects.toThrow('Backend API error');
		});

		it('should handle very small non-zero fee that rounds to zero', async () => {
			// Fee smaller than 1_000n millisats will trigger minimum
			const smallFeePercentiles = {
				fee_percentiles: BigUint64Array.from([999n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(smallFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// 999n millisats < 1_000n, should apply minimum of 1_000n millisats/vbyte
			expect(result).toBe(1_000n);
		});

		it('should handle fee rate just above maximum threshold', async () => {
			// Fee just above 100_000n millisats should be capped
			const aboveMaxFeePercentiles = {
				fee_percentiles: BigUint64Array.from([100_001n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(aboveMaxFeePercentiles);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// 100_001n millisats > 100_000n, should be capped to 100_000n millisats/vbyte
			expect(result).toBe(100_000n);
		});

		it('should handle fee rate significantly above maximum threshold', async () => {
			// Fee significantly above maximum should be capped
			const wayAboveMaxFeePercentiles = {
				fee_percentiles: BigUint64Array.from([500_000n])
			};

			vi.spyOn(backendApi, 'getCurrentBtcFeePercentiles').mockResolvedValue(
				wayAboveMaxFeePercentiles
			);

			const result = await getFeeRateFromPercentiles({
				identity: mockIdentity,
				network: mockNetwork
			});

			// 500_000n millisats > 100_000n, should be capped to 100_000n millisats/vbyte
			expect(result).toBe(100_000n);
		});
	});
});
