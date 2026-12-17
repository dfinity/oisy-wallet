import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ETH_BASE_FEE } from '$eth/constants/eth.constants';
import {
	infuraErc20Providers,
	type InfuraErc20Provider
} from '$eth/providers/infura-erc20.providers';
import type { InfuraProvider } from '$eth/providers/infura.providers';
import { InfuraGasRest } from '$eth/rest/infura.rest';
import { toErc20TransferAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import { calculateEthFee, payEth } from '$eth/services/eth-open-crypto-pay.services';
import * as feeServices from '$eth/services/fee.services';
import { getNonce } from '$eth/services/nonce.services';
import type { OptionEthAddress } from '$eth/types/address';
import type { EthFeePriorities } from '$eth/types/fee';
import * as erc20Utils from '$eth/utils/erc20.utils';
import * as ethUtils from '$eth/utils/eth.utils';
import * as evmNativeUtils from '$evm/utils/native-token.utils';
import { signTransaction } from '$lib/api/signer.api';
import { ZERO } from '$lib/constants/app.constants';
import * as addressDerived from '$lib/derived/address.derived';
import { EthFeePriority } from '$lib/enums/eth-fee-priority';
import { fetchOpenCryptoPay } from '$lib/rest/open-crypto-pay.rest';
import type {
	PayableToken,
	PayableTokenWithConvertedAmount,
	ValidatedEthPaymentData
} from '$lib/types/open-crypto-pay';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { readable } from 'svelte/store';

vi.mock('$eth/rest/infura.rest', () => ({
	InfuraGasRest: vi.fn()
}));

vi.mock('$eth/services/erc20-scaled-ui-amount.services', async (importOriginal) => ({
	...(await importOriginal()),
	toErc20TransferAmount: vi.fn()
}));

vi.mock('$eth/services/nonce.services', () => ({
	getNonce: vi.fn()
}));

vi.mock('$lib/api/signer.api', () => ({
	signTransaction: vi.fn()
}));

vi.mock('$lib/rest/open-crypto-pay.rest', () => ({
	fetchOpenCryptoPay: vi.fn()
}));

const mockProvider = {
	getFeeData: vi.fn(),
	safeEstimateGas: vi.fn(),
	estimateGas: vi.fn()
};

vi.mock('$eth/providers/infura.providers', () => ({
	infuraProviders: vi.fn(() => mockProvider)
}));

vi.mock('$eth/providers/infura-erc20-icp.providers', () => ({
	infuraErc20IcpProviders: vi.fn(() => ({ getFeeData: vi.fn() }))
}));

vi.mock('$eth/providers/infura-erc20.providers', () => ({
	InfuraErc20Provider: vi.fn(class {}),
	infuraErc20Providers: vi.fn(() => ({ getFeeData: vi.fn() }))
}));

vi.mock('$eth/providers/infura-ckerc20.providers', () => ({
	infuraCkErc20Providers: vi.fn(() => ({ getFeeData: vi.fn() }))
}));

vi.mock('$eth/providers/infura-cketh.providers', () => ({
	infuraCkETHProviders: vi.fn(() => ({ getFeeData: vi.fn() }))
}));

const mockEthFeePriorities: EthFeePriorities = {
	baseFeePerGas: 5n,
	perPriority: {
		[EthFeePriority.SLOW]: { maxFeePerGas: 12n, maxPriorityFeePerGas: 7n },
		[EthFeePriority.STANDARD]: { maxFeePerGas: 12n, maxPriorityFeePerGas: 7n },
		[EthFeePriority.FAST]: { maxFeePerGas: 12n, maxPriorityFeePerGas: 7n }
	}
};

describe('eth-open-crypto-pay.services', () => {
	describe('calculateEthFee', () => {
		const fromAddr = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		const toAddr = '0x1111111111111111111111111111111111111111';

		const mockEthAddress = (address: OptionEthAddress) => {
			vi.spyOn(addressDerived, 'ethAddress', 'get').mockReturnValue(readable(address));
		};

		const baseToken: PayableToken = {
			...ETHEREUM_TOKEN,
			tokenNetwork: 'Ethereum',
			amount: '1.5',
			minFee: 0
		} as PayableToken;

		beforeEach(() => {
			vi.clearAllMocks();

			InfuraGasRest.prototype.getSuggestedFeeData = vi.fn().mockResolvedValue({
				maxFeePerGas: 12n,
				maxPriorityFeePerGas: 7n
			});

			mockProvider.getFeeData.mockResolvedValue({
				gasPrice: null,
				maxFeePerGas: 10n,
				maxPriorityFeePerGas: 5n
			});

			mockProvider.safeEstimateGas.mockResolvedValue(21000n);
			mockProvider.estimateGas.mockResolvedValue(21000n);

			vi.spyOn(ethUtils, 'isSupportedEthTokenId').mockReturnValue(false);
			vi.spyOn(evmNativeUtils, 'isSupportedEvmNativeTokenId').mockReturnValue(false);
			vi.spyOn(erc20Utils, 'isTokenErc20').mockReturnValue(false);

			vi.spyOn(feeServices, 'getEthFeeDataWithProvider').mockResolvedValue({
				feeData: {
					maxFeePerGas: 12n,
					maxPriorityFeePerGas: 7n
				},
				priorities: mockEthFeePriorities,
				provider: mockProvider as unknown as InfuraProvider,
				params: {
					from: fromAddr,
					to: toAddr
				}
			});

			vi.spyOn(feeServices, 'getErc20FeeData').mockResolvedValue(65000n);
		});

		describe('input validation', () => {
			it('should return undefined when ethAddress is null', async () => {
				mockEthAddress(null);

				const result = await calculateEthFee(baseToken);

				expect(result).toBeUndefined();
				expect(feeServices.getEthFeeDataWithProvider).not.toHaveBeenCalled();
			});

			it('should return undefined when ethAddress is undefined', async () => {
				mockEthAddress(undefined);

				const result = await calculateEthFee(baseToken);

				expect(result).toBeUndefined();
				expect(feeServices.getEthFeeDataWithProvider).not.toHaveBeenCalled();
			});

			it('should return undefined when maxFeePerGas is null', async () => {
				mockEthAddress(fromAddr);

				vi.spyOn(feeServices, 'getEthFeeDataWithProvider').mockResolvedValue({
					feeData: {
						maxFeePerGas: null,
						maxPriorityFeePerGas: 7n
					},
					priorities: mockEthFeePriorities,
					provider: mockProvider as unknown as InfuraProvider,
					params: {
						from: fromAddr,
						to: toAddr
					}
				});

				vi.mocked(ethUtils.isSupportedEthTokenId).mockReturnValue(true);

				const result = await calculateEthFee(baseToken);

				expect(result).toBeUndefined();
			});

			it('should return undefined when gasPrice is ZERO', async () => {
				mockEthAddress(fromAddr);

				vi.spyOn(feeServices, 'getEthFeeDataWithProvider').mockResolvedValue({
					feeData: {
						maxFeePerGas: ZERO,
						maxPriorityFeePerGas: 7n
					},
					priorities: mockEthFeePriorities,
					provider: mockProvider as unknown as InfuraProvider,
					params: {
						from: fromAddr,
						to: toAddr
					}
				});

				vi.mocked(ethUtils.isSupportedEthTokenId).mockReturnValue(true);

				const result = await calculateEthFee({ ...baseToken, minFee: 0 });

				expect(result).toBeUndefined();
			});
		});

		describe('native ETH/EVM token', () => {
			it('should calculate fee for native ETH token', async () => {
				mockEthAddress(fromAddr);
				vi.mocked(ethUtils.isSupportedEthTokenId).mockReturnValue(true);
				mockProvider.safeEstimateGas.mockResolvedValue(21000n);

				const result = await calculateEthFee(baseToken);

				expect(result).toBeDefined();
				expect(result?.estimatedGasLimit).toBe(21000n);
				expect(result?.feeInWei).toBe(12n * 21000n);
				expect(result?.feeData.maxFeePerGas).toBe(12n);
			});

			it('should calculate fee for EVM native token', async () => {
				mockEthAddress(fromAddr);
				vi.mocked(evmNativeUtils.isSupportedEvmNativeTokenId).mockReturnValue(true);
				mockProvider.safeEstimateGas.mockResolvedValue(21000n);

				const result = await calculateEthFee(baseToken);

				expect(result).toBeDefined();
				expect(result?.estimatedGasLimit).toBe(21000n);
				expect(result?.feeInWei).toBe(12n * 21000n);
			});

			it('should use ETH_BASE_FEE when safeEstimateGas returns lower value', async () => {
				mockEthAddress(fromAddr);
				vi.mocked(ethUtils.isSupportedEthTokenId).mockReturnValue(true);
				mockProvider.safeEstimateGas.mockResolvedValue(10000n);

				const result = await calculateEthFee(baseToken);

				expect(result).toBeDefined();
				expect(result?.estimatedGasLimit).toBe(ETH_BASE_FEE);
				expect(result?.feeInWei).toBe(12n * ETH_BASE_FEE);
			});

			it('should include value in safeEstimateGas when token has amount', async () => {
				mockEthAddress(fromAddr);
				vi.mocked(ethUtils.isSupportedEthTokenId).mockReturnValue(true);
				const tokenWithAmount = { ...baseToken, amount: '1.5', decimals: 18 };

				await calculateEthFee(tokenWithAmount);

				expect(mockProvider.safeEstimateGas).toHaveBeenCalledWith(
					expect.objectContaining({
						value: expect.any(BigInt)
					})
				);
			});
		});

		describe('ERC20 token', () => {
			it('should calculate fee for ERC20 token', async () => {
				mockEthAddress(fromAddr);
				vi.mocked(erc20Utils.isTokenErc20).mockReturnValue(true);
				vi.mocked(feeServices.getErc20FeeData).mockResolvedValue(65000n);

				const erc20Token = {
					...baseToken,
					standard: { code: 'erc20' },
					address: '0x1234567890123456789012345678901234567890'
				} as unknown as PayableToken;

				const result = await calculateEthFee(erc20Token);

				expect(result).toBeDefined();
				expect(result?.estimatedGasLimit).toBe(65000n);
				expect(result?.feeInWei).toBe(12n * 65000n);
			});
		});
	});

	describe('payEth', () => {
		const from = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

		const mockPopulate = vi.fn();

		const token = {
			...USDC_TOKEN,
			tokenNetwork: 'Ethereum',
			amount: '1',
			minFee: 0,
			amountInUSD: 1,
			feeInUSD: 0.1,
			sumInUSD: 1.1
		} as PayableTokenWithConvertedAmount;

		const validatedData: ValidatedEthPaymentData = {
			destination: '0x1111111111111111111111111111111111111111',
			ethereumChainId: 1n,
			value: 1_000_000n,
			feeData: { maxFeePerGas: 12n, maxPriorityFeePerGas: 7n },
			estimatedGasLimit: 65_000n
		};

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(addressDerived, 'ethAddress', 'get').mockReturnValue(readable(from));

			mockPopulate.mockResolvedValue({ data: '0xerc20data' });

			vi.mocked(infuraErc20Providers).mockReturnValue({
				populateTransaction: mockPopulate
			} as unknown as InfuraErc20Provider);
			vi.mocked(getNonce).mockResolvedValue(5);
			vi.mocked(signTransaction).mockResolvedValue('0xsigned');
			vi.mocked(fetchOpenCryptoPay).mockResolvedValue(undefined);

			// What a conversion would make of the value for a token with a multiplier of four.
			vi.mocked(toErc20TransferAmount).mockResolvedValue(250_000n);
		});

		it('should transfer the raw value the payment states for an ERC-20, unchanged', async () => {
			await payEth({
				token,
				identity: mockIdentity,
				validatedData,
				progress: vi.fn(),
				quoteId: 'quote-id',
				callback: 'https://example.com/cb'
			});

			expect(toErc20TransferAmount).not.toHaveBeenCalled();

			expect(mockPopulate).toHaveBeenCalledExactlyOnceWith({
				contract: token,
				to: validatedData.destination,
				amount: 1_000_000n
			});

			expect(signTransaction).toHaveBeenCalledOnce();
		});
	});
});
