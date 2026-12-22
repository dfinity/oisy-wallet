import type {
	SwapAmountsReply,
	SwapAmountsTxReply
} from '$declarations/kong_backend/kong_backend.did';
import { ARBITRUM_MAINNET_NETWORK } from '$env/networks/networks-evm/networks.evm.arbitrum.env';
import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { BSC_MAINNET_NETWORK } from '$env/networks/networks-evm/networks.evm.bsc.env';
import { POLYGON_MAINNET_NETWORK } from '$env/networks/networks-evm/networks.evm.polygon.env';
import { ROBINHOOD_MAINNET_NETWORK } from '$env/networks/networks-evm/networks.evm.robinhood.env';
import { BTC_MAINNET_NETWORK } from '$env/networks/networks.btc.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { ICP_NETWORK, ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import { SOLANA_DEVNET_NETWORK, SOLANA_MAINNET_NETWORK } from '$env/networks/networks.sol.env';
import { BTC_TOKEN_GROUP } from '$env/tokens/groups/groups.btc.env';
import { ETH_TOKEN_GROUP } from '$env/tokens/groups/groups.eth.env';
import { USDC_TOKEN_GROUP } from '$env/tokens/groups/groups.usdc.env';
import { USDC_TOKEN as ETHEREUM_USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDC_TOKEN as ARBITRUM_USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-arbitrum/tokens-erc20/tokens.usdc.env';
import { ARBITRUM_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-arbitrum/tokens.eth.env';
import { CBBTC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc20/tokens.cbbtc.env';
import { USDC_TOKEN as BASE_USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc20/tokens.usdc.env';
import { BAUTOPILOT_USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc4626/tokens.bautopilot_usdc.env';
import { BASE_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens.eth.env';
import { USDC_TOKEN as BSC_USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-bsc/tokens-bep20/tokens.usdc.env';
import { USDC_TOKEN as POLYGON_USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-polygon/tokens-erc20/tokens.usdc.env';
import { ROBINHOOD_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-robinhood/tokens.eth.env';
import { USDC_TOKEN } from '$env/tokens/tokens-spl/tokens.usdc.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_SYMBOL, ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import type { Erc20Token } from '$eth/types/erc20';
import type { IcToken } from '$icp/types/ic-token';
import type { IcTokenToggleable } from '$icp/types/ic-token-toggleable';
import { ZERO } from '$lib/constants/app.constants';
import {
	SUPPORTED_CROSS_SWAP_NETWORKS,
	SWAP_DEFAULT_SLIPPAGE_VALUE,
	SWAP_ETH_TOKEN_PLACEHOLDER,
	SWAP_SLIPPAGE_INVALID_VALUE,
	SWAP_SLIPPAGE_VELORA_INVALID_VALUE,
	SWAP_SLIPPAGE_WARNING_VALUE
} from '$lib/constants/swap.constants';
import { Languages } from '$lib/enums/languages';
import { SwapError } from '$lib/services/swap-errors.services';
import type {
	SwapSupportedTokensData,
	SwapSupportedTokensInfo
} from '$lib/stores/swap-supported-tokens.store';
import type { NearIntentsToken } from '$lib/types/near-intents';
import type { Network } from '$lib/types/network';
import {
	SwapErrorCodes,
	SwapProvider,
	VeloraSwapTypes,
	type DeltaSwapResponse,
	type ICPSwapResult
} from '$lib/types/swap';
import type { Token } from '$lib/types/token';
import { formatToken } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { loadSwapSlippage, saveSwapSlippage } from '$lib/utils/swap-slippage-storage.utils';
import { nativeSwapTokenIdentifier } from '$lib/utils/swap-tokens-filter.utils';
import {
	buildNearIntentsQuoteRequest,
	calculateSlippage,
	calculateSwapGainUsd,
	calculateValueDifference,
	canPayWithToken,
	findNearIntentsAsset,
	formatReceiveOutMinimum,
	formatSwapSlippageShort,
	geSwapEthTokenAddress,
	getKongIcTokenIdentifier,
	getLiquidityFees,
	getListedReceiveShortcuts,
	getListedReceiveTokens,
	getNetworkFee,
	getReceiveNetworkIds,
	getReceiveShortcutDetails,
	getReceiveShortcuts,
	getReceiveSwapTokens,
	getSwapMoveTokenTitle,
	getSwapRoute,
	getSwapSlippageInvalidValue,
	getSwapSlippageStatus,
	getWithdrawableToken,
	isNearIntentsAssetOfToken,
	isSwapError,
	keepSwapSlippage,
	mapIcpSwapResult,
	mapKongSwapResult,
	mapNearIntentsQuoteResult,
	mapVeloraMarketSwapResult,
	mapVeloraSwapResult,
	nearIntentsQuoteRejectedMessage,
	resolveNearIntentsBlockchain,
	resolveNearIntentsSwapAssets,
	slippagePercentToBasisPoints,
	sortSwapListTokens
} from '$lib/utils/swap.utils';
import { parseNetworkId } from '$lib/validation/network.validation';
import { parseTokenId } from '$lib/validation/token.validation';
import type { SplToken } from '$sol/types/spl';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockValidIcToken } from '$tests/mocks/ic-tokens.mock';
import {
	mockNearIntentsQuoteResponse,
	mockNearIntentsTokens
} from '$tests/mocks/near-intents.mock';
import { mockSwapProviders, mockVeloraMarketProvider } from '$tests/mocks/swap.mocks';
import { mockTokens } from '$tests/mocks/tokens.mock';
import {
	mockVeloraCrossChainSwapResponse,
	mockVeloraDeltaSwapResponse
} from '$tests/mocks/velora.mock';
import type { OptimalRate, SwapSide } from '@velora-dex/sdk';

describe('swap utils', () => {
	const ICP_LP_FEE = 4271n;
	const ICP_GAS_FEE = ZERO;

	const ETH_LP_FEE = 4267n;
	const ETH_GAS_FEE = 10000n;

	const transactions: SwapAmountsTxReply[] = [
		{
			gas_fee: ICP_GAS_FEE,
			lp_fee: ICP_LP_FEE,
			pay_address: 'ryjl3-tyaaa-aaaaa-aaaba-cai',
			pay_amount: 52334806n,
			pay_chain: 'IC',
			pay_symbol: 'ICP',
			pool_symbol: 'ICP_ckUSDT',
			price: 5.43339933,
			receive_address: 'cngnf-vqaaa-aaaar-qag4q-cai',
			receive_amount: 2843559n,
			receive_chain: 'IC',
			receive_symbol: ICP_SYMBOL
		},
		{
			gas_fee: ETH_GAS_FEE,
			lp_fee: ETH_LP_FEE,
			pay_address: 'cngnf-vqaaa-aaaar-qag4q-cai',
			pay_amount: 2843559n,
			pay_chain: 'IC',
			pay_symbol: 'ckUSDT',
			pool_symbol: 'ckUSDC_ckUSDT',
			price: 0.99554432,
			receive_address: 'xevnm-gaaaa-aaaar-qafnq-cai',
			receive_amount: 2830889n,
			receive_chain: 'IC',
			receive_symbol: 'ETH'
		}
	];

	describe('getSwapRoute', () => {
		it('should return a list of token symbols', () => {
			const route = getSwapRoute(transactions);

			expect(route).includes(ICP_SYMBOL);
			expect(route).includes('ETH');
		});

		it('should return an empty list', () => {
			const route = getSwapRoute([]);

			expect(route).toHaveLength(0);
		});
	});

	describe('getLiquidityFees', () => {
		it('should return a list of liquidity fees', () => {
			const liquidityFees = getLiquidityFees({ transactions, tokens: mockTokens });

			expect(liquidityFees).toHaveLength(2);

			expect(liquidityFees[0].fee).toBe(ICP_LP_FEE);
			expect(liquidityFees[0].token).toBe(ICP_TOKEN);

			expect(liquidityFees[1].fee).toBe(ETH_LP_FEE);
			expect(liquidityFees[1].token).toBe(ETHEREUM_TOKEN);
		});

		it('should return an empty list if no transactions are provided', () => {
			const liquidityFees = getLiquidityFees({ transactions: [], tokens: mockTokens });

			expect(liquidityFees).toHaveLength(0);
		});

		it('should return a subset if token cannot be found', () => {
			const liquidityFees = getLiquidityFees({ transactions, tokens: [ICP_TOKEN] });

			expect(liquidityFees).toHaveLength(1);

			expect(liquidityFees[0].fee).toBe(ICP_LP_FEE);
			expect(liquidityFees[0].token).toBe(ICP_TOKEN);
		});
	});

	describe('getNetworkFee', () => {
		it('should return the network fee', () => {
			const networkFee = getNetworkFee({ transactions, tokens: mockTokens });

			expect(networkFee).toBeDefined();
			expect(networkFee?.fee).toBe(ICP_GAS_FEE + ETH_GAS_FEE);
			expect(networkFee?.token).toBe(ETHEREUM_TOKEN);
		});

		it('should return undefined if no transactions are provided', () => {
			const networkFee = getNetworkFee({ transactions: [], tokens: mockTokens });

			expect(networkFee).toBeUndefined();
		});

		it('should return undefined if token cannot be found', () => {
			const networkFee = getNetworkFee({ transactions, tokens: [] });

			expect(networkFee).toBeUndefined();
		});
	});

	describe('getKongIcTokenIdentifier', () => {
		it('returns correct kong token identifier for IC token', () => {
			expect(getKongIcTokenIdentifier(mockValidIcToken)).toBe(
				`IC.${mockValidIcToken.ledgerCanisterId}`
			);
		});

		it('returns empty string for non-IC token', () => {
			expect(getKongIcTokenIdentifier(BTC_MAINNET_TOKEN)).toBe('');
		});
	});

	describe('mapIcpSwapResult', () => {
		const baseSwap: ICPSwapResult = {
			receiveAmount: 1000n
		};

		const mockDestToken: IcToken = {
			...mockValidIcToken,
			fee: 10n
		};

		it('should return mapped result with valid numeric slippage as string', () => {
			const result = mapIcpSwapResult({
				swap: baseSwap,
				slippage: '0.5',
				destToken: mockDestToken
			});

			expect(result.provider).toBe(SwapProvider.ICP_SWAP);

			assert(result.provider === SwapProvider.ICP_SWAP);

			expect(result.receiveAmount).toBe(990n);
			expect(result.receiveOutMinimum).toBe(
				calculateSlippage({ quoteAmount: 1000n, slippagePercentage: 0.5 })
			);
			expect(result.swapDetails).toBe(baseSwap);
		});

		it('should return mapped result with numeric slippage', () => {
			const result = mapIcpSwapResult({
				swap: baseSwap,
				slippage: 0.3,
				destToken: mockDestToken
			});

			assert(result.provider === SwapProvider.ICP_SWAP);

			expect(result.receiveAmount).toBe(990n);
			expect(result.receiveOutMinimum).toBe(
				calculateSlippage({ quoteAmount: 1000n, slippagePercentage: 0.3 })
			);
		});

		it('should fallback to default slippage if value is NaN', () => {
			const result = mapIcpSwapResult({
				swap: baseSwap,
				slippage: 'string',
				destToken: mockDestToken
			});

			assert(result.provider === SwapProvider.ICP_SWAP);

			expect(result.receiveOutMinimum).toBe(
				calculateSlippage({
					quoteAmount: 1000n,
					slippagePercentage: SWAP_DEFAULT_SLIPPAGE_VALUE
				})
			);
		});

		it('should fallback to default slippage if empty string is passed', () => {
			const result = mapIcpSwapResult({
				swap: baseSwap,
				slippage: '',
				destToken: mockDestToken
			});

			assert(result.provider === SwapProvider.ICP_SWAP);

			expect(result.receiveOutMinimum).toBe(
				calculateSlippage({
					quoteAmount: 1000n,
					slippagePercentage: SWAP_DEFAULT_SLIPPAGE_VALUE
				})
			);
		});

		it('should return 0 when receiveAmount is less than transfer fee', () => {
			const result = mapIcpSwapResult({
				swap: { receiveAmount: 5n },
				slippage: '0.5',
				destToken: { ...mockDestToken, fee: 10n }
			});

			expect(result.receiveAmount).toBe(ZERO);
		});

		it('should calculate NET amount correctly for typical swap', () => {
			const result = mapIcpSwapResult({
				swap: { receiveAmount: 1000000n },
				slippage: '0.5',
				destToken: { ...mockDestToken, fee: 10000n }
			});

			expect(result.receiveAmount).toBe(990000n);
		});

		it('should handle zero transfer fee', () => {
			const result = mapIcpSwapResult({
				swap: { receiveAmount: 1000n },
				slippage: '0.5',
				destToken: { ...mockDestToken, fee: ZERO }
			});

			expect(result.receiveAmount).toBe(1000n);
		});
	});

	describe('mapKongSwapResult', () => {
		const tokens = mockTokens;
		const swap: SwapAmountsReply = {
			slippage: 0.3,
			receive_amount: 2000n,
			txs: [],
			receive_chain: 'icp',
			mid_price: 1.0,
			pay_amount: 1000n,
			receive_symbol: 'BBB',
			pay_symbol: 'AAA',
			receive_address: 'address1',
			pay_address: 'address2',
			price: 1.0,
			pay_chain: 'icp'
		};

		it('should return mapped kong swap result', () => {
			const result = mapKongSwapResult({ swap, tokens });

			expect(result.provider).toBe(SwapProvider.KONG_SWAP);

			assert(result.provider === SwapProvider.KONG_SWAP);

			expect(result.slippage).toBe(0.3);
			expect(result.receiveAmount).toBe(2000n);
			expect(result.swapDetails).toBe(swap);
		});
	});

	describe('calculateSlippage', () => {
		it('returns exact same amount for 0% slippage', () => {
			expect(calculateSlippage({ quoteAmount: 1000n, slippagePercentage: 0 })).toBe(1000n);
		});

		it('reduces amount correctly for 0.5% slippage', () => {
			expect(calculateSlippage({ quoteAmount: 10000n, slippagePercentage: 0.5 })).toBe(9950n);
		});

		it('reduces amount correctly for 1.23% slippage (rounded down)', () => {
			expect(calculateSlippage({ quoteAmount: 10000n, slippagePercentage: 1.23 })).toBe(9877n);
		});

		it('handles high precision decimals by rounding down the factor', () => {
			expect(calculateSlippage({ quoteAmount: 10000n, slippagePercentage: 0.001 })).toBe(9999n);
		});

		it('returns 0 for full slippage (100%)', () => {
			expect(calculateSlippage({ quoteAmount: 12345n, slippagePercentage: 100 })).toBe(ZERO);
		});
	});

	describe('getSwapSlippageInvalidValue', () => {
		it('allows the wider ICP limit for an ICP source', () => {
			expect(getSwapSlippageInvalidValue(ICP_NETWORK_ID)).toBe(SWAP_SLIPPAGE_INVALID_VALUE);
		});

		it.each([ETHEREUM_NETWORK.id, SOLANA_MAINNET_NETWORK.id, BTC_MAINNET_TOKEN.network.id])(
			'applies the Velora limit to %s',
			(networkId) => {
				expect(getSwapSlippageInvalidValue(networkId)).toBe(SWAP_SLIPPAGE_VELORA_INVALID_VALUE);
			}
		);

		it('applies the Velora limit before a source is chosen', () => {
			expect(getSwapSlippageInvalidValue(undefined)).toBe(SWAP_SLIPPAGE_VELORA_INVALID_VALUE);
		});
	});

	describe('getSwapSlippageStatus', () => {
		const maxSlippageInvalidValue = SWAP_SLIPPAGE_VELORA_INVALID_VALUE;

		it.each(['0.5', '1.5', 3, '6.9999'])('accepts %s', (slippageValue) => {
			expect(getSwapSlippageStatus({ slippageValue, maxSlippageInvalidValue })).toBe('valid');
		});

		it.each([`${SWAP_SLIPPAGE_WARNING_VALUE}`, SWAP_SLIPPAGE_WARNING_VALUE, '14.9999'])(
			'warns about %s',
			(slippageValue) => {
				expect(getSwapSlippageStatus({ slippageValue, maxSlippageInvalidValue })).toBe('warning');
			}
		);

		it.each([
			undefined,
			'',
			'0',
			0,
			'-1',
			`${SWAP_SLIPPAGE_VELORA_INVALID_VALUE}`,
			SWAP_SLIPPAGE_VELORA_INVALID_VALUE,
			`${SWAP_SLIPPAGE_INVALID_VALUE}`,
			'abc'
		])('refuses %s', (slippageValue) => {
			expect(getSwapSlippageStatus({ slippageValue, maxSlippageInvalidValue })).toBe('invalid');
		});
	});

	describe('formatSwapSlippageShort', () => {
		it.each([
			{ value: 1.5, expected: '1.5' },
			{ value: 3, expected: '3' },
			{ value: 12.3456, expected: '12.34' },
			{ value: 0.29, expected: '0.29' },
			{ value: 49.996, expected: '49.99' },
			{ value: 14.9999, expected: '14.99' }
		])('cuts $value to $expected', ({ value, expected }) => {
			expect(formatSwapSlippageShort(value)).toBe(expected);
		});

		it('keeps a value below 0.01 rather than showing 0', () => {
			expect(formatSwapSlippageShort(0.004)).toBe('0.004');
		});

		it('shows 0 as 0', () => {
			expect(formatSwapSlippageShort(0)).toBe('0');
		});
	});

	describe('keepSwapSlippage', () => {
		beforeEach(() => {
			sessionStorage.clear();
		});

		it('keeps a value every source network accepts', () => {
			keepSwapSlippage('8');

			expect(loadSwapSlippage()).toBe(8);
		});

		// The next swap may start from Ethereum, where 30 % is refused.
		it('does not keep a value that only an ICP source accepts', () => {
			saveSwapSlippage('8');

			keepSwapSlippage('30');

			expect(loadSwapSlippage()).toBe(8);
		});

		it('keeps the last accepted value when the new one is refused', () => {
			saveSwapSlippage('8');

			keepSwapSlippage('60');

			expect(loadSwapSlippage()).toBe(8);
		});
	});

	describe('slippagePercentToBasisPoints', () => {
		it('converts whole and fractional percentages to basis points', () => {
			expect(slippagePercentToBasisPoints(1)).toBe(100);
			expect(slippagePercentToBasisPoints('0.5')).toBe(50);
			expect(slippagePercentToBasisPoints(1.5)).toBe(150);
		});

		it('floors fractional basis points instead of rounding them up', () => {
			expect(slippagePercentToBasisPoints(1.005)).toBe(100);
			expect(slippagePercentToBasisPoints('1.0099')).toBe(100);
		});

		it('floors values finer than the slippage input allows instead of rounding them up', () => {
			// The invariant must hold even for a value that bypassed the input's decimal limit
			expect(slippagePercentToBasisPoints('1.0051')).toBe(100);
			expect(slippagePercentToBasisPoints(0.123456)).toBe(12);
		});

		it('survives IEEE-754 noise in the percent conversion', () => {
			// 0.29 * 100 === 28.999999999999996 — a bare floor would drop a whole basis point
			expect(slippagePercentToBasisPoints('0.29')).toBe(29);
			expect(slippagePercentToBasisPoints(0.29)).toBe(29);
		});

		it('takes the absolute value of a negative slippage', () => {
			expect(slippagePercentToBasisPoints(-1.005)).toBe(100);
			expect(slippagePercentToBasisPoints('-0.29')).toBe(29);
		});

		it('returns 0 for zero slippage', () => {
			expect(slippagePercentToBasisPoints(0)).toBe(0);
		});
	});

	describe('formatReceiveOutMinimum', () => {
		it('formats valid number slippage', () => {
			const result = formatReceiveOutMinimum({
				slippageValue: 5,
				receiveAmount: 1000n,
				decimals: 2
			});

			const expectedMinimum = calculateSlippage({
				quoteAmount: 1000n,
				slippagePercentage: 5
			});

			const expectedFormatted = formatToken({
				value: expectedMinimum,
				unitName: 2,
				displayDecimals: 2
			});

			expect(result).toBe(expectedFormatted);
		});

		it('formats valid string slippage', () => {
			const result = formatReceiveOutMinimum({
				slippageValue: '1',
				receiveAmount: 1000n,
				decimals: 2
			});

			const expectedMinimum = calculateSlippage({
				quoteAmount: 1000n,
				slippagePercentage: 1
			});

			const expectedFormatted = formatToken({
				value: expectedMinimum,
				unitName: 2,
				displayDecimals: 2
			});

			expect(result).toBe(expectedFormatted);
		});

		it('returns null for empty slippage string', () => {
			const result = formatReceiveOutMinimum({
				slippageValue: '',
				receiveAmount: 1000n,
				decimals: 2
			});

			expect(result).toBeUndefined();
		});

		it('returns null for undefined slippage', () => {
			const result = formatReceiveOutMinimum({
				slippageValue: undefined,
				receiveAmount: 1000n,
				decimals: 2
			});

			expect(result).toBeUndefined();
		});
	});

	describe('mapVeloraSwapResult', () => {
		it('should map a same-chain DeltaPrice result correctly', () => {
			const mockDeltaSwap: DeltaSwapResponse = {
				...mockVeloraDeltaSwapResponse
			};

			const result = mapVeloraSwapResult(mockDeltaSwap);

			expect(result.provider).toBe(SwapProvider.VELORA);
			expect(result.receiveAmount).toBe(900000000n);
			expect(result.swapDetails).toBe(mockDeltaSwap.delta);
			expect(result.type).toBe(VeloraSwapTypes.DELTA);
		});

		it('should read the destination step of a cross-chain route, not the origin one', () => {
			const mockCrossChainSwap: DeltaSwapResponse = {
				...mockVeloraCrossChainSwapResponse
			};

			const result = mapVeloraSwapResult(mockCrossChainSwap);

			// The origin step is denominated in the 18-decimal source token; only the destination
			// step carries the amount in the 6-decimal destination token.
			expect(result.receiveAmount).toBe(99976241n);
			expect(result.swapDetails).toBe(mockCrossChainSwap.delta);
			expect(result.type).toBe(VeloraSwapTypes.DELTA);
		});
	});

	describe('mapVeloraMarketSwapResult', () => {
		it('should map OptimalRate result correctly', () => {
			const mockOptimalRate: OptimalRate = {
				blockNumber: 12345678,
				network: 1,
				srcToken: '0x123',
				srcDecimals: 18,
				srcAmount: '1000',
				srcUSD: '1000.0',
				destToken: '0x456',
				destDecimals: 6,
				destAmount: '950',
				destUSD: '0',
				bestRoute: [],
				gasCostUSD: '25.0',
				gasCost: '100000',
				side: 'SELL' as SwapSide,
				contractMethod: 'swapExactTokensForTokens',
				tokenTransferProxy: '0xproxy123',
				contractAddress: '0xcontract456',
				partner: 'ZeroPartner',
				partnerFee: 0,
				hmac: 'zero1234',
				version: '6.2' as OptimalRate['version']
			};

			const result = mapVeloraMarketSwapResult(mockOptimalRate);

			expect(result.provider).toBe(SwapProvider.VELORA);
			expect(result.receiveAmount).toBe(950n);
			expect(result.swapDetails).toBe(mockOptimalRate);
			expect(result.type).toBe(VeloraSwapTypes.MARKET);
		});
	});

	describe('geSwapEthTokenAddress', () => {
		it('should return placeholder for default Ethereum token', () => {
			const result = geSwapEthTokenAddress(ETHEREUM_TOKEN as Erc20Token);

			expect(result).toBe(SWAP_ETH_TOKEN_PLACEHOLDER);
		});

		it('should return token address for ERC20 token', () => {
			const mockErc20Token = {
				...mockValidErc20Token,
				address: '0x1234567890abcdef'
			};

			const result = geSwapEthTokenAddress(mockErc20Token);

			expect(result).toBe('0x1234567890abcdef');
		});

		it('should return address for ERC20 token with different address format', () => {
			const mockErc20Token = {
				...mockValidErc20Token,
				address: '0xA0b86a33E6441038e7BC67766E6C6E57AF9E9C'
			};

			const result = geSwapEthTokenAddress(mockErc20Token);

			expect(result).toBe('0xA0b86a33E6441038e7BC67766E6C6E57AF9E9C');
		});
	});

	describe('isSwapError', () => {
		it('should return true if error is instance of SwapError', () => {
			const error = new SwapError(SwapErrorCodes.DEPOSIT_FAILED, 'Deposit failed');

			expect(isSwapError(error)).toBeTruthy();
		});

		it('should return false if error is not instance of SwapError', () => {
			const error = new Error('Generic error');

			expect(isSwapError(error)).toBeFalsy();
		});

		it('should return false for non-error values', () => {
			expect(isSwapError(null)).toBeFalsy();
			expect(isSwapError(undefined)).toBeFalsy();
			expect(isSwapError('string')).toBeFalsy();
			expect(isSwapError({ code: 'deposit_error' })).toBeFalsy();
		});
	});

	describe('nearIntentsQuoteRejectedMessage', () => {
		it.each([
			SwapErrorCodes.NEAR_INTENTS_QUOTE_UNVERIFIED,
			SwapErrorCodes.NEAR_INTENTS_QUOTE_EXPIRED,
			SwapErrorCodes.NEAR_INTENTS_QUOTE_SLIPPAGE,
			SwapErrorCodes.NEAR_INTENTS_QUOTE_DEPOSIT_MEMO
		])('should return the message of a %s error', (code) => {
			const error = new SwapError(code, 'No funds were sent.');

			expect(nearIntentsQuoteRejectedMessage(error)).toBe('No funds were sent.');
		});

		it('should return undefined for another swap error', () => {
			const error = new SwapError(SwapErrorCodes.DEPOSIT_FAILED, 'Deposit failed');

			expect(nearIntentsQuoteRejectedMessage(error)).toBeUndefined();
		});

		it('should return undefined if error is not instance of SwapError', () => {
			const error = new Error('No funds were sent.');

			expect(nearIntentsQuoteRejectedMessage(error)).toBeUndefined();
		});
	});

	describe('getWithdrawableToken', () => {
		const sourceToken = {
			ledgerCanisterId: 'source-ledger-id',
			name: 'Source Token'
		} as IcTokenToggleable;

		const destinationToken = {
			ledgerCanisterId: 'destination-ledger-id',
			name: 'Destination Token'
		} as IcTokenToggleable;

		it('should return sourceToken if tokenAddress matches sourceToken.ledgerCanisterId', () => {
			const result = getWithdrawableToken({
				tokenAddress: 'source-ledger-id',
				sourceToken,
				destinationToken
			});

			expect(result).toBe(sourceToken);
		});

		it('should return destinationToken if tokenAddress matches destinationToken.ledgerCanisterId', () => {
			const result = getWithdrawableToken({
				tokenAddress: 'destination-ledger-id',
				sourceToken,
				destinationToken
			});

			expect(result).toBe(destinationToken);
		});

		it('should throw an error if tokenAddress matches neither', () => {
			expect(() =>
				getWithdrawableToken({
					tokenAddress: 'unknown-ledger-id',
					sourceToken,
					destinationToken
				})
			).toThrow('Unknown token address');
		});
	});

	describe('calculateValueDifference', () => {
		it('should return positive percentage when received value is higher than paid', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 110,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBe(10);
		});

		it('should return negative percentage when received value is lower than paid', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 90,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBe(-10);
		});

		it('should return zero when paid and received values are equal', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 100,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBe(0);
		});

		it('should calculate correctly with different exchange rates', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 50,
				sourceTokenExchangeRate: 2, // paid value = 200
				destinationTokenExchangeRate: 3 // received value = 150
			});

			// (150 - 200) / 200 * 100 = -25
			expect(result).toBe(-25);
		});

		it('should return undefined when swapAmount is undefined', () => {
			const result = calculateValueDifference({
				swapAmount: undefined,
				receiveAmount: 100,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when receiveAmount is undefined', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: undefined,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when sourceTokenExchangeRate is undefined', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 100,
				sourceTokenExchangeRate: undefined,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when destinationTokenExchangeRate is undefined', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 100,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: undefined
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when paid value is zero', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 100,
				sourceTokenExchangeRate: 0, // paid value will be 0
				destinationTokenExchangeRate: 1
			});

			expect(result).toBeUndefined();
		});

		it('should handle string swapAmount correctly', () => {
			const result = calculateValueDifference({
				swapAmount: '100',
				receiveAmount: 110,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBe(10);
		});

		it('should calculate high precision percentages correctly', () => {
			const result = calculateValueDifference({
				swapAmount: 100,
				receiveAmount: 100.5,
				sourceTokenExchangeRate: 1,
				destinationTokenExchangeRate: 1
			});

			expect(result).toBe(0.5);
		});

		it('should return undefined when all values are undefined', () => {
			const result = calculateValueDifference({
				swapAmount: undefined,
				receiveAmount: undefined,
				sourceTokenExchangeRate: undefined,
				destinationTokenExchangeRate: undefined
			});

			expect(result).toBeUndefined();
		});
	});

	describe('calculateSwapGainUsd', () => {
		const [icpSwap, kongSwap] = mockSwapProviders;

		it('values the gain of the selected offer over the lowest one', () => {
			expect(
				calculateSwapGainUsd({
					swaps: [kongSwap, icpSwap],
					selectedProvider: kongSwap,
					decimals: 8,
					exchangeRate: 2
				})
			).toBe(20);
		});

		it('measures against the lowest of all offers, not the next best', () => {
			expect(
				calculateSwapGainUsd({
					swaps: [kongSwap, icpSwap, mockVeloraMarketProvider],
					selectedProvider: kongSwap,
					decimals: 8,
					exchangeRate: 2
				})
			).toBe(22);
		});

		it('values a manually selected offer that is not the best', () => {
			expect(
				calculateSwapGainUsd({
					swaps: [kongSwap, icpSwap, mockVeloraMarketProvider],
					selectedProvider: icpSwap,
					decimals: 8,
					exchangeRate: 2
				})
			).toBe(2);
		});

		it.each([
			{ case: 'a single offer', swaps: [kongSwap], selectedProvider: kongSwap, exchangeRate: 2 },
			{
				case: 'no exchange rate',
				swaps: [kongSwap, icpSwap],
				selectedProvider: kongSwap,
				exchangeRate: undefined
			},
			{
				case: 'the lowest offer selected',
				swaps: [kongSwap, icpSwap],
				selectedProvider: icpSwap,
				exchangeRate: 2
			}
		])('returns undefined for $case', ({ swaps, selectedProvider, exchangeRate }) => {
			expect(
				calculateSwapGainUsd({ swaps, selectedProvider, decimals: 8, exchangeRate })
			).toBeUndefined();
		});
	});

	describe('mapNearIntentsQuoteResult', () => {
		it('should map quote response to SwapMappedResult', () => {
			const result = mapNearIntentsQuoteResult(mockNearIntentsQuoteResponse);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: BigInt(Math.floor(Number(mockNearIntentsQuoteResponse.quote.amountOut))),
				receiveOutMinimum: BigInt(
					Math.floor(Number(mockNearIntentsQuoteResponse.quote.minAmountOut ?? '0'))
				),
				swapDetails: mockNearIntentsQuoteResponse
			});
		});

		it('should set receiveOutMinimum to undefined when minAmountOut is absent', () => {
			const quoteWithoutMin = {
				...mockNearIntentsQuoteResponse,
				quote: { ...mockNearIntentsQuoteResponse.quote, minAmountOut: undefined }
			};

			const result = mapNearIntentsQuoteResult(quoteWithoutMin);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: BigInt(Math.floor(Number(mockNearIntentsQuoteResponse.quote.amountOut))),
				receiveOutMinimum: undefined,
				swapDetails: quoteWithoutMin
			});
		});

		it('should floor decimal amountOut and minAmountOut', () => {
			const quoteWithDecimals = {
				...mockNearIntentsQuoteResponse,
				quote: {
					...mockNearIntentsQuoteResponse.quote,
					amountOut: '900000.7',
					minAmountOut: '891000.9'
				}
			};

			const result = mapNearIntentsQuoteResult(quoteWithDecimals);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: 900000n,
				receiveOutMinimum: 891000n,
				swapDetails: quoteWithDecimals
			});
		});

		it('should keep amounts above Number.MAX_SAFE_INTEGER exact', () => {
			const quoteWithLargeAmounts = {
				...mockNearIntentsQuoteResponse,
				quote: {
					...mockNearIntentsQuoteResponse.quote,
					amountOut: '900000000000000099',
					minAmountOut: '891000000000000099'
				}
			};

			const result = mapNearIntentsQuoteResult(quoteWithLargeAmounts);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: 900000000000000099n,
				receiveOutMinimum: 891000000000000099n,
				swapDetails: quoteWithLargeAmounts
			});
		});

		it('should floor decimal amounts above Number.MAX_SAFE_INTEGER exactly', () => {
			const quoteWithLargeDecimals = {
				...mockNearIntentsQuoteResponse,
				quote: {
					...mockNearIntentsQuoteResponse.quote,
					amountOut: '900000000000000099.7',
					minAmountOut: '891000000000000099.9'
				}
			};

			const result = mapNearIntentsQuoteResult(quoteWithLargeDecimals);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: 900000000000000099n,
				receiveOutMinimum: 891000000000000099n,
				swapDetails: quoteWithLargeDecimals
			});
		});
	});

	describe('resolveNearIntentsBlockchain', () => {
		it('should resolve Ethereum network to eth', () => {
			expect(resolveNearIntentsBlockchain(ETHEREUM_NETWORK.id)).toBe('eth');
		});

		it('should resolve Arbitrum network to arb', () => {
			expect(resolveNearIntentsBlockchain(ARBITRUM_MAINNET_NETWORK.id)).toBe('arb');
		});

		it('should resolve Solana mainnet network to sol', () => {
			expect(resolveNearIntentsBlockchain(SOLANA_MAINNET_NETWORK.id)).toBe('sol');
		});

		it('should resolve Robinhood Chain to hood', () => {
			expect(resolveNearIntentsBlockchain(ROBINHOOD_MAINNET_NETWORK.id)).toBe('hood');
		});

		it('should return undefined for unsupported network', () => {
			expect(resolveNearIntentsBlockchain(parseNetworkId('UNSUPPORTED'))).toBeUndefined();
		});
	});

	describe('findNearIntentsAsset', () => {
		it('should find an ERC20 token by contract address', () => {
			const token: Erc20Token = {
				...mockValidErc20Token,
				address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
			};

			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token,
				blockchain: 'eth'
			});

			expect(result).toStrictEqual(mockNearIntentsTokens[0]);
		});

		it('should find a native token by symbol', () => {
			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token: ETHEREUM_TOKEN,
				blockchain: 'eth'
			});

			expect(result).toStrictEqual(mockNearIntentsTokens[1]);
		});

		// Robinhood's native asset and Ethereum's are both `ETH` with no contract address, so the
		// blockchain code is the only thing separating them. A wrong code in
		// `NEAR_INTENTS_BLOCKCHAIN_MAP` would not fail loudly — it would resolve to the other
		// chain's asset and quote a swap from the wrong chain entirely.
		it('should find the Robinhood native token rather than the identically named Ethereum one', () => {
			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token: ROBINHOOD_ETH_TOKEN,
				blockchain: 'hood'
			});

			expect(result?.assetId).toBe('nep141:hood.omft.near');
			expect(result?.blockchain).toBe('hood');
		});

		it('should not match the Robinhood token against another chain', () => {
			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token: ROBINHOOD_ETH_TOKEN,
				blockchain: 'arb'
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when no matching token is found', () => {
			const token: Erc20Token = {
				...mockValidErc20Token,
				address: '0xUnknownAddress'
			};

			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token,
				blockchain: 'eth'
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when blockchain does not match', () => {
			const token: Erc20Token = {
				...mockValidErc20Token,
				address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
			};

			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token,
				blockchain: 'arb'
			});

			expect(result).toBeUndefined();
		});

		it('should find an SPL token by contract address', () => {
			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token: USDC_TOKEN,
				blockchain: 'sol'
			});

			expect(result).toStrictEqual(mockNearIntentsTokens[5]);
		});

		it('should find native SOL token by symbol', () => {
			const result = findNearIntentsAsset({
				tokens: mockNearIntentsTokens,
				token: SOLANA_TOKEN,
				blockchain: 'sol'
			});

			expect(result).toStrictEqual(mockNearIntentsTokens[4]);
		});

		describe('asset id bound to the token', () => {
			const baseUsdc: NearIntentsToken = {
				assetId: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
				decimals: 6,
				blockchain: 'base',
				symbol: 'USDC',
				price: 1.0,
				priceUpdatedAt: '2026-12-21T00:00:00.000Z',
				contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
			};

			it('should find an ERC-20 token by the id that names its chain and contract', () => {
				expect(
					findNearIntentsAsset({ tokens: [baseUsdc], token: BASE_USDC_TOKEN, blockchain: 'base' })
				).toStrictEqual(baseUsdc);
			});

			it.each([
				{
					description: 'the same token on another chain',
					assetId: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near'
				},
				{
					description: 'another token on the same chain',
					assetId: 'nep141:base-0x4200000000000000000000000000000000000006.omft.near'
				},
				{
					description: 'the native coin of the same chain',
					assetId: 'nep141:base.omft.near'
				},
				{
					description: 'another token in the 1cs_v1 form',
					assetId: '1cs_v1:base:erc20:0x4200000000000000000000000000000000000006'
				}
			])('should not find an ERC-20 token whose entry names $description', ({ assetId }) => {
				expect(
					findNearIntentsAsset({
						tokens: [{ ...baseUsdc, assetId }],
						token: BASE_USDC_TOKEN,
						blockchain: 'base'
					})
				).toBeUndefined();
			});

			it('should skip an entry naming another asset and take the next one bound to the token', () => {
				const other = {
					...baseUsdc,
					assetId: 'nep141:base-0x4200000000000000000000000000000000000006.omft.near'
				};

				expect(
					findNearIntentsAsset({
						tokens: [other, baseUsdc],
						token: BASE_USDC_TOKEN,
						blockchain: 'base'
					})
				).toStrictEqual(baseUsdc);
			});

			it('should not find an ERC-20 token through a native entry with the same symbol', () => {
				expect(
					findNearIntentsAsset({
						tokens: [{ ...baseUsdc, contractAddress: null, assetId: 'nep141:base.omft.near' }],
						token: BASE_USDC_TOKEN,
						blockchain: 'base'
					})
				).toBeUndefined();
			});

			it('should not find an ERC-4626 vault share through a native entry with its symbol', () => {
				expect(
					findNearIntentsAsset({
						tokens: [
							{
								...baseUsdc,
								symbol: BAUTOPILOT_USDC_TOKEN.symbol,
								contractAddress: null,
								assetId: 'nep141:base.omft.near'
							}
						],
						token: BAUTOPILOT_USDC_TOKEN,
						blockchain: 'base'
					})
				).toBeUndefined();
			});

			it('should not find a native token whose entry names the native coin of another chain', () => {
				expect(
					findNearIntentsAsset({
						tokens: [{ ...mockNearIntentsTokens[7], assetId: 'nep141:eth.omft.near' }],
						token: ROBINHOOD_ETH_TOKEN,
						blockchain: 'hood'
					})
				).toBeUndefined();
			});

			it('should find a BNB Chain token by its id, which names the chain bnb', () => {
				const bscUsdc: NearIntentsToken = {
					...baseUsdc,
					blockchain: 'bsc',
					assetId: 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near',
					contractAddress: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
				};

				expect(
					findNearIntentsAsset({ tokens: [bscUsdc], token: BSC_USDC_TOKEN, blockchain: 'bsc' })
				).toStrictEqual(bscUsdc);
			});

			it('should find a BNB Chain token by the older id the wallet keeps as its alias', () => {
				const bscUsdc: NearIntentsToken = {
					...baseUsdc,
					blockchain: 'bsc',
					assetId: 'nep245:v2_1.omni.hot.tg:56_2w93GqMcEmQFDru84j3HZZWt557r',
					contractAddress: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
				};

				expect(
					findNearIntentsAsset({ tokens: [bscUsdc], token: BSC_USDC_TOKEN, blockchain: 'bsc' })
				).toStrictEqual(bscUsdc);
			});

			it('should find an SPL token by its id in the 1cs_v1 form', () => {
				const solUsdc: NearIntentsToken = {
					...mockNearIntentsTokens[5],
					assetId: `1cs_v1:sol:spl:${USDC_TOKEN.address}`
				};

				expect(
					findNearIntentsAsset({ tokens: [solUsdc], token: USDC_TOKEN, blockchain: 'sol' })
				).toStrictEqual(solUsdc);
			});

			it('should not find an SPL token whose entry names the hashed id of another mint', () => {
				expect(
					findNearIntentsAsset({
						tokens: [
							{
								...mockNearIntentsTokens[5],
								assetId: 'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near'
							}
						],
						token: USDC_TOKEN,
						blockchain: 'sol'
					})
				).toBeUndefined();
			});

			it('should not find an SPL token whose mint differs only in case', () => {
				expect(
					findNearIntentsAsset({
						tokens: [
							{
								...mockNearIntentsTokens[5],
								assetId: `1cs_v1:sol:spl:${USDC_TOKEN.address.toLowerCase()}`
							}
						],
						token: USDC_TOKEN,
						blockchain: 'sol'
					})
				).toBeUndefined();
			});
		});
	});

	describe('isNearIntentsAssetOfToken', () => {
		it('should ignore the case of an EVM contract in the id', () => {
			expect(
				isNearIntentsAssetOfToken({
					assetId: 'nep141:base-0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913.omft.near',
					token: BASE_USDC_TOKEN,
					blockchain: 'base'
				})
			).toBeTruthy();
		});

		it.each([
			{ token: BTC_MAINNET_TOKEN, blockchain: 'btc', assetId: 'nep141:btc.omft.near' },
			{ token: BTC_MAINNET_TOKEN, blockchain: 'btc', assetId: '1cs_v1:btc:native:coin' },
			{ token: SOLANA_TOKEN, blockchain: 'sol', assetId: 'nep141:sol.omft.near' },
			{ token: ARBITRUM_ETH_TOKEN, blockchain: 'arb', assetId: 'nep141:arb.omft.near' }
		])(
			'should bind the native coin of $blockchain to $assetId',
			({ token, blockchain, assetId }) => {
				expect(isNearIntentsAssetOfToken({ assetId, token, blockchain })).toBeTruthy();
			}
		);

		it('should bind nothing on a blockchain it has no chain name for', () => {
			expect(
				isNearIntentsAssetOfToken({
					assetId: 'nep141:op-0x0b2c639c533813f4aa9d7837caf62653d097ff85.omft.near',
					token: BASE_USDC_TOKEN,
					blockchain: 'op'
				})
			).toBeFalsy();
		});
	});

	describe('resolveNearIntentsSwapAssets', () => {
		const sourceToken: Erc20Token = {
			...mockValidErc20Token,
			network: ETHEREUM_NETWORK,
			address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
		};

		const destinationToken: Erc20Token = {
			...mockValidErc20Token,
			network: ARBITRUM_MAINNET_NETWORK,
			address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831'
		};

		it('should resolve both source and destination assets', () => {
			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens,
				sourceToken,
				destinationToken
			});

			expect(result).toStrictEqual({
				srcAsset: mockNearIntentsTokens[0],
				destAsset: mockNearIntentsTokens[2]
			});
		});

		it('should return undefined when source blockchain is unsupported', () => {
			const unsupportedSource: Erc20Token = {
				...sourceToken,
				network: { ...sourceToken.network, id: parseNetworkId('UNSUPPORTED') }
			};

			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens,
				sourceToken: unsupportedSource,
				destinationToken
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when destination blockchain is unsupported', () => {
			const unsupportedDest: Erc20Token = {
				...destinationToken,
				network: { ...destinationToken.network, id: parseNetworkId('UNSUPPORTED') }
			};

			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens,
				sourceToken,
				destinationToken: unsupportedDest
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when source token is not found in NEAR tokens', () => {
			const unknownSource: Erc20Token = {
				...sourceToken,
				address: '0xUnknownAddress'
			};

			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens,
				sourceToken: unknownSource,
				destinationToken
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when destination token is not found in NEAR tokens', () => {
			const unknownDest: Erc20Token = {
				...destinationToken,
				address: '0xUnknownAddress'
			};

			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens,
				sourceToken,
				destinationToken: unknownDest
			});

			expect(result).toBeUndefined();
		});

		it('should resolve nothing when the list names another asset for the destination token', () => {
			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens.map((token, index) =>
					index === 2
						? {
								...token,
								assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near'
							}
						: token
				),
				sourceToken,
				destinationToken
			});

			expect(result).toBeUndefined();
		});

		it('should resolve cross-chain EVM to Solana swap assets', () => {
			const solDestinationToken: SplToken = USDC_TOKEN;

			const result = resolveNearIntentsSwapAssets({
				nearTokens: mockNearIntentsTokens,
				sourceToken,
				destinationToken: solDestinationToken
			});

			expect(result).toStrictEqual({
				srcAsset: mockNearIntentsTokens[0],
				destAsset: mockNearIntentsTokens[5]
			});
		});
	});

	describe('buildNearIntentsQuoteRequest', () => {
		const [srcAsset, , destAsset] = mockNearIntentsTokens;

		it('should build a quote request with all required fields', () => {
			const result = buildNearIntentsQuoteRequest({
				slippageTolerance: 150,
				srcAsset,
				destAsset,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				deadlineMs: 180_000
			});

			expect(result).toStrictEqual({
				dry: false,
				swapType: 'EXACT_INPUT',
				slippageTolerance: 150,
				originAsset: srcAsset.assetId,
				depositType: 'ORIGIN_CHAIN',
				destinationAsset: destAsset.assetId,
				amount: '1000000',
				recipient: mockEthAddress,
				recipientType: 'DESTINATION_CHAIN',
				refundTo: mockEthAddress,
				refundType: 'ORIGIN_CHAIN',
				deadline: expect.any(String)
			});
		});

		it('should use separate recipientAddress when provided', () => {
			const recipientAddress = '7q6RDbnn2SWnvews2qYCCAMCZzntDLM8scJfUEBmEMf1';

			const result = buildNearIntentsQuoteRequest({
				slippageTolerance: 150,
				srcAsset,
				destAsset,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				recipientAddress,
				deadlineMs: 180_000
			});

			expect(result.recipient).toBe(recipientAddress);
			expect(result.refundTo).toBe(mockEthAddress);
		});

		// Regression: threading a recipient equal to the user's own address is a no-op at
		// the request level, so pre-existing same-address-space pairs keep their exact
		// payload now that the fan-out always resolves a recipient.
		it('should build the same request whether the user address is passed as recipient or omitted', () => {
			const params = {
				slippageTolerance: 150,
				srcAsset,
				destAsset,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				deadlineMs: 180_000
			};

			const withoutRecipient = buildNearIntentsQuoteRequest(params);
			const withRecipient = buildNearIntentsQuoteRequest({
				...params,
				recipientAddress: mockEthAddress
			});

			// The deadline is clock-dependent, so it is pinned before comparing.
			expect({ ...withRecipient, deadline: withoutRecipient.deadline }).toStrictEqual(
				withoutRecipient
			);
		});

		it('should set deadline as ISO string in the future', () => {
			const before = Date.now();

			const result = buildNearIntentsQuoteRequest({
				slippageTolerance: 100,
				srcAsset,
				destAsset,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				deadlineMs: 180_000
			});

			const deadlineTime = new Date(result.deadline).getTime();

			expect(deadlineTime).toBeGreaterThanOrEqual(before + 180_000);
		});
	});

	describe('canPayWithToken', () => {
		const enabledToken = { ...mockValidIcToken, enabled: true };
		const inactiveToken = { ...mockValidIcToken, enabled: false };

		it('should allow an enabled token with a balance', () => {
			expect(canPayWithToken({ ...enabledToken, balance: 1n })).toBeTruthy();
		});

		it('should not allow a token with a balance of zero', () => {
			expect(canPayWithToken({ ...enabledToken, balance: ZERO })).toBeFalsy();
		});

		it('should allow an enabled token whose balance is not loaded yet', () => {
			expect(canPayWithToken({ ...enabledToken, balance: undefined })).toBeTruthy();
			expect(canPayWithToken({ ...enabledToken, balance: null })).toBeTruthy();
		});

		it('should allow a token that cannot be disabled while its balance loads', () => {
			expect(canPayWithToken({ ...ICP_TOKEN, balance: undefined })).toBeTruthy();
		});

		it('should not allow an inactive token, whatever its balance', () => {
			expect(canPayWithToken({ ...inactiveToken, balance: 1n })).toBeFalsy();
			expect(canPayWithToken({ ...inactiveToken, balance: ZERO })).toBeFalsy();
			expect(canPayWithToken({ ...inactiveToken, balance: undefined })).toBeFalsy();
			expect(canPayWithToken({ ...inactiveToken, balance: null })).toBeFalsy();
		});
	});

	describe('the receive list', () => {
		// The providers' reach, per category: `all` with a list keeps exactly the listed tokens.
		const listed = (ids: string[]): SwapSupportedTokensInfo => ({
			coverage: 'all',
			supportedTokenIds: new Set(ids)
		});

		const nothing = listed([]);

		const supportedData = (evmIds: string[]): SwapSupportedTokensData => ({
			icp: nothing,
			evm: listed(evmIds),
			sol: nothing,
			btc: nothing,
			xrp: nothing
		});

		const baseEthIdentifier = nativeSwapTokenIdentifier({
			networkId: BASE_ETH_TOKEN.network.id,
			symbol: BASE_ETH_TOKEN.symbol
		});

		const networks = [ETHEREUM_NETWORK, ARBITRUM_MAINNET_NETWORK, BASE_NETWORK];

		const tokens = [BASE_USDC_TOKEN, BASE_ETH_TOKEN, ARBITRUM_USDC_TOKEN, ETHEREUM_TOKEN].map(
			(token) => ({ ...token, enabled: true })
		);

		describe('getReceiveNetworkIds', () => {
			it('should keep to the static pre-filter while the providers have not answered', () => {
				expect(
					getReceiveNetworkIds({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: undefined,
						networks,
						tokens
					})
				).toEqual(SUPPORTED_CROSS_SWAP_NETWORKS[BASE_NETWORK.id]);
			});

			it('should keep the networks with a token the providers reach', () => {
				expect(
					getReceiveNetworkIds({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: supportedData([ARBITRUM_USDC_TOKEN.address.toLowerCase()]),
						networks,
						tokens
					})
				).toEqual([ARBITRUM_MAINNET_NETWORK.id]);
			});

			it('should keep every reached network for a pay network with no pre-filter', () => {
				const sourceToken = {
					...BASE_USDC_TOKEN,
					network: { ...BASE_NETWORK, id: parseNetworkId('NotPreFiltered') }
				};

				expect(
					getReceiveNetworkIds({
						sourceToken,
						supportedData: supportedData([
							ARBITRUM_USDC_TOKEN.address.toLowerCase(),
							baseEthIdentifier
						]),
						networks,
						tokens
					})
				).toEqual([ARBITRUM_MAINNET_NETWORK.id, BASE_NETWORK.id]);
			});
		});

		describe('getReceiveSwapTokens', () => {
			it.each([[ARBITRUM_USDC_TOKEN.address.toLowerCase()], []].map((ids) => ({ ids })))(
				'should match the picker given the same network constraint ($ids)',
				({ ids }) => {
					const params = {
						sourceToken: BASE_USDC_TOKEN,
						supportedData: supportedData(ids),
						networks,
						tokens
					};
					const constraint = new Set(getReceiveNetworkIds(params));
					const activeNetworks = networks.filter(
						({ id }) => constraint.size === 0 || constraint.has(id)
					);

					expect(
						getReceiveSwapTokens({
							...params,
							networks: activeNetworks,
							networksAreConstrained: true
						})
					).toEqual(getReceiveSwapTokens(params));
				}
			);

			it('should offer the tokens the providers reach, the pay token left out', () => {
				expect(
					getReceiveSwapTokens({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: supportedData([
							BASE_USDC_TOKEN.address.toLowerCase(),
							baseEthIdentifier,
							ARBITRUM_USDC_TOKEN.address.toLowerCase()
						]),
						networks,
						tokens
					}).map(({ id }) => id)
				).toEqual([BASE_ETH_TOKEN.id, ARBITRUM_USDC_TOKEN.id]);
			});

			it('should leave out a reached token on a network that is not a swap network', () => {
				const sourceToken = {
					...BASE_USDC_TOKEN,
					network: { ...BASE_NETWORK, id: ARBITRUM_MAINNET_NETWORK.id }
				};

				expect(
					getReceiveSwapTokens({
						sourceToken,
						supportedData: supportedData([
							ARBITRUM_USDC_TOKEN.address.toLowerCase(),
							baseEthIdentifier
						]),
						// Base is not a swap network here, so nothing on it can be received.
						networks: [ETHEREUM_NETWORK, ARBITRUM_MAINNET_NETWORK],
						tokens
					}).map(({ id }) => id)
				).toEqual([ARBITRUM_USDC_TOKEN.id]);
			});

			it('should offer every token before the providers have answered, the pay token left out', () => {
				expect(
					getReceiveSwapTokens({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: undefined,
						networks,
						tokens
					}).map(({ id }) => id)
				).toEqual([BASE_ETH_TOKEN.id, ARBITRUM_USDC_TOKEN.id, ETHEREUM_TOKEN.id]);
			});

			it('should keep to the swap networks before the providers have answered', () => {
				expect(
					getReceiveSwapTokens({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: undefined,
						// Ethereum is in the pre-filter, but not a swap network here.
						networks: [ARBITRUM_MAINNET_NETWORK, BASE_NETWORK],
						tokens
					}).map(({ id }) => id)
				).toEqual([BASE_ETH_TOKEN.id, ARBITRUM_USDC_TOKEN.id]);
			});

			it('should offer nothing when the providers reach nothing', () => {
				expect(
					getReceiveSwapTokens({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: supportedData([]),
						networks,
						tokens
					})
				).toEqual([]);
			});
		});

		describe('getReceiveShortcuts', () => {
			// Chain order: Bitcoin, Ethereum, Internet Computer, then A to Z.
			const chainOrder = [
				BTC_MAINNET_NETWORK,
				ETHEREUM_NETWORK,
				ICP_NETWORK,
				ARBITRUM_MAINNET_NETWORK,
				BASE_NETWORK,
				BSC_MAINNET_NETWORK,
				POLYGON_MAINNET_NETWORK,
				SOLANA_MAINNET_NETWORK
			];

			const icToken = ({ symbol, groupData }: Pick<Token, 'symbol' | 'groupData'>): Token => ({
				...mockValidIcToken,
				id: parseTokenId(symbol),
				symbol,
				groupData
			});

			const ckBtc = icToken({ symbol: 'ckBTC', groupData: BTC_TOKEN_GROUP });
			const ckEth = icToken({ symbol: 'ckETH', groupData: ETH_TOKEN_GROUP });
			const ckUsdc = icToken({ symbol: 'ckUSDC', groupData: USDC_TOKEN_GROUP });
			const toshi = {
				...CBBTC_TOKEN,
				id: parseTokenId('TOSHI'),
				symbol: 'TOSHI',
				groupData: undefined
			};

			const SOLANA_USDC_TOKEN = USDC_TOKEN;

			const ids = (tokens: Token[] | undefined) => tokens?.map(({ id }) => id);

			it('should offer all three for USDC on Base, its other networks in chain order', () => {
				const { sameNetwork, otherNetwork, anyToken } = getReceiveShortcuts({
					sourceToken: BASE_USDC_TOKEN,
					// In the list's order, not chain order.
					tokens: [
						BASE_ETH_TOKEN,
						SOLANA_USDC_TOKEN,
						CBBTC_TOKEN,
						POLYGON_USDC_TOKEN,
						ETHEREUM_TOKEN,
						BSC_USDC_TOKEN,
						ETHEREUM_USDC_TOKEN,
						ARBITRUM_USDC_TOKEN
					],
					networks: chainOrder
				});

				expect(sameNetwork?.network).toBe(BASE_NETWORK);
				expect(ids(sameNetwork?.tokens)).toEqual([BASE_ETH_TOKEN.id, CBBTC_TOKEN.id]);

				expect(otherNetwork?.group).toBe(USDC_TOKEN_GROUP);
				expect(ids(otherNetwork?.tokens)).toEqual([
					ETHEREUM_USDC_TOKEN.id,
					ARBITRUM_USDC_TOKEN.id,
					BSC_USDC_TOKEN.id,
					POLYGON_USDC_TOKEN.id,
					SOLANA_USDC_TOKEN.id
				]);

				expect(anyToken).toEqual({ tokens: 8, networks: 6 });
			});

			it('should offer no other network for a token in no group', () => {
				const { sameNetwork, otherNetwork, anyToken } = getReceiveShortcuts({
					sourceToken: toshi,
					tokens: [BASE_USDC_TOKEN, ETHEREUM_TOKEN],
					networks: chainOrder
				});

				expect(ids(sameNetwork?.tokens)).toEqual([BASE_USDC_TOKEN.id]);
				expect(otherNetwork).toBeUndefined();
				expect(anyToken).toEqual({ tokens: 2, networks: 2 });
			});

			it('should offer only BTC on another network when ckBTC is all BTC reaches', () => {
				const shortcuts = getReceiveShortcuts({
					sourceToken: BTC_MAINNET_TOKEN,
					tokens: [ckBtc],
					networks: chainOrder
				});

				expect(shortcuts).toEqual({ otherNetwork: { group: BTC_TOKEN_GROUP, tokens: [ckBtc] } });
			});

			it('should name the group for ckUSDC and leave out Any token when the two cover all', () => {
				const shortcuts = getReceiveShortcuts({
					sourceToken: ckUsdc,
					tokens: [ckBtc, ckEth, BASE_USDC_TOKEN, ETHEREUM_USDC_TOKEN, ARBITRUM_USDC_TOKEN],
					networks: chainOrder
				});

				expect(ids(shortcuts.sameNetwork?.tokens)).toEqual([ckBtc.id, ckEth.id]);
				expect(shortcuts.otherNetwork?.group).toBe(USDC_TOKEN_GROUP);
				expect(ids(shortcuts.otherNetwork?.tokens)).toEqual([
					ETHEREUM_USDC_TOKEN.id,
					ARBITRUM_USDC_TOKEN.id,
					BASE_USDC_TOKEN.id
				]);
				expect(shortcuts.anyToken).toBeUndefined();
			});

			it('should count a wrapped token as another token, not as ETH on another network', () => {
				const weth = {
					...CBBTC_TOKEN,
					id: parseTokenId('WETH'),
					symbol: 'WETH',
					groupData: undefined
				};

				const { otherNetwork, anyToken } = getReceiveShortcuts({
					sourceToken: ETHEREUM_TOKEN,
					tokens: [BASE_ETH_TOKEN, weth, ckEth, ARBITRUM_ETH_TOKEN, ETHEREUM_USDC_TOKEN],
					networks: chainOrder
				});

				expect(ids(otherNetwork?.tokens)).toEqual([
					ckEth.id,
					ARBITRUM_ETH_TOKEN.id,
					BASE_ETH_TOKEN.id
				]);
				expect(anyToken).toEqual({ tokens: 5, networks: 4 });
			});

			it('should offer nothing when the list offers nothing', () => {
				expect(
					getReceiveShortcuts({ sourceToken: BASE_USDC_TOKEN, tokens: [], networks: chainOrder })
				).toEqual({});
			});

			it('should put a network chain order does not know last', () => {
				const { otherNetwork } = getReceiveShortcuts({
					sourceToken: BASE_USDC_TOKEN,
					tokens: [SOLANA_USDC_TOKEN, ARBITRUM_USDC_TOKEN],
					networks: [ARBITRUM_MAINNET_NETWORK]
				});

				expect(ids(otherNetwork?.tokens)).toEqual([ARBITRUM_USDC_TOKEN.id, SOLANA_USDC_TOKEN.id]);
			});
		});

		describe('getSwapMoveTokenTitle', () => {
			it("should name the pay token's group", () => {
				expect(
					getSwapMoveTokenTitle({
						i18n: en,
						sourceToken: { ...mockValidIcToken, symbol: 'ckUSDC', groupData: USDC_TOKEN_GROUP }
					})
				).toBe('Move USDC to');
			});
		});

		const SOLANA_USDC_TOKEN_FOR_LIST = USDC_TOKEN;

		describe('getListedReceiveTokens', () => {
			it('should leave out what the list hides on all networks: testnet tokens', () => {
				const devnetUsdc = {
					...SOLANA_USDC_TOKEN_FOR_LIST,
					id: parseTokenId('DevnetUSDC'),
					network: SOLANA_DEVNET_NETWORK,
					enabled: true
				};

				expect(
					getListedReceiveTokens({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: undefined,
						networks: [BASE_NETWORK, SOLANA_MAINNET_NETWORK, SOLANA_DEVNET_NETWORK],
						tokens: [...tokens, devnetUsdc]
					}).map(({ id }) => id)
				).toEqual([BASE_ETH_TOKEN.id]);
			});
		});

		describe('getListedReceiveShortcuts', () => {
			it('should offer nothing until the providers have answered', () => {
				expect(
					getListedReceiveShortcuts({
						sourceToken: BASE_USDC_TOKEN,
						supportedData: undefined,
						swapNetworks: networks,
						chainNetworks: networks,
						tokens,
						$balances: {},
						$stakeBalances: {},
						$exchanges: {},
						$tokensToPin: []
					})
				).toBeUndefined();
			});
		});

		describe('getReceiveShortcutDetails', () => {
			const details = ({
				sourceToken = BASE_USDC_TOKEN,
				otherNetworkProviders,
				...shortcuts
			}: Parameters<typeof getReceiveShortcutDetails>[0]['shortcuts'] & {
				sourceToken?: Token;
				otherNetworkProviders?: SwapProvider[];
			}) =>
				getReceiveShortcutDetails({
					shortcuts,
					i18n: en,
					language: Languages.ENGLISH,
					sourceToken,
					otherNetworkProviders
				});

			const usdcOn = (network: Network): Token => ({
				...BASE_USDC_TOKEN,
				id: parseTokenId(`USDC-${String(network.id.description)}`),
				network
			});

			it('should name up to three tokens on the network, then how many more', () => {
				expect(
					details({
						sameNetwork: {
							network: BASE_NETWORK,
							tokens: [
								BASE_ETH_TOKEN,
								CBBTC_TOKEN,
								BASE_USDC_TOKEN,
								ETHEREUM_TOKEN,
								ETHEREUM_USDC_TOKEN
							]
						}
					}).sameNetwork
				).toBe(
					`ETH, cbBTC, USDC, and ${replacePlaceholders(en.swap.text.receive_shortcut_more, { $count: '2' })}`
				);

				expect(
					details({ sameNetwork: { network: BASE_NETWORK, tokens: [BASE_ETH_TOKEN, CBBTC_TOKEN] } })
						.sameNetwork
				).toBe('ETH and cbBTC');
			});

			it('should name up to two networks, each once, then how many more', () => {
				expect(
					details({
						otherNetwork: {
							group: USDC_TOKEN_GROUP,
							tokens: [
								usdcOn(ETHEREUM_NETWORK),
								// A second token on one network still counts the network once.
								{ ...usdcOn(ETHEREUM_NETWORK), id: parseTokenId('USDC-ETH-2') },
								usdcOn(ARBITRUM_MAINNET_NETWORK),
								usdcOn(BSC_MAINNET_NETWORK)
							]
						}
					}).otherNetwork
				).toBe(
					`Ethereum, Arbitrum, and ${replacePlaceholders(en.swap.text.receive_shortcut_more, { $count: '1' })}`
				);
			});

			describe('with one token on another network, what taking it does', () => {
				const ckBtc = { ...mockValidIcToken, symbol: 'ckBTC', groupData: BTC_TOKEN_GROUP };
				const ckUsdc = { ...mockValidIcToken, symbol: 'ckUSDC', groupData: USDC_TOKEN_GROUP };

				it('should convert to the ck twin through Chain Fusion', () => {
					expect(
						details({
							otherNetwork: { group: BTC_TOKEN_GROUP, tokens: [ckBtc] },
							sourceToken: BTC_MAINNET_TOKEN,
							otherNetworkProviders: [SwapProvider.CHAIN_FUSION]
						}).otherNetwork
					).toBe(
						replacePlaceholders(en.swap.text.receive_shortcut_convert, {
							$from: 'BTC',
							$to: 'ckBTC'
						})
					);
				});

				it('should convert a ck token back to its twin, before 1Sec', () => {
					expect(
						details({
							otherNetwork: { group: USDC_TOKEN_GROUP, tokens: [ETHEREUM_USDC_TOKEN] },
							sourceToken: ckUsdc,
							otherNetworkProviders: [SwapProvider.ONE_SEC, SwapProvider.CHAIN_FUSION]
						}).otherNetwork
					).toBe(
						replacePlaceholders(en.swap.text.receive_shortcut_convert_back, {
							$from: 'ckUSDC',
							$to: 'USDC'
						})
					);
				});

				it('should bridge back through 1Sec', () => {
					expect(
						details({
							otherNetwork: { group: USDC_TOKEN_GROUP, tokens: [ckUsdc] },
							otherNetworkProviders: [SwapProvider.ONE_SEC]
						}).otherNetwork
					).toBe(
						replacePlaceholders(en.swap.text.receive_shortcut_bridge_back, {
							$symbol: 'ckUSDC',
							$network: ICP_NETWORK.name
						})
					);
				});

				it('should move it otherwise', () => {
					expect(
						details({
							otherNetwork: { group: USDC_TOKEN_GROUP, tokens: [usdcOn(SOLANA_MAINNET_NETWORK)] }
						}).otherNetwork
					).toBe(
						replacePlaceholders(en.swap.text.receive_shortcut_move, {
							$symbol: 'USDC',
							$network: SOLANA_MAINNET_NETWORK.name
						})
					);
				});
			});

			it.each([
				{
					anyToken: { tokens: 9, networks: 6 },
					expected: replacePlaceholders(en.swap.text.receive_shortcut_any_token_count, {
						$tokens: '9',
						$networks: '6'
					})
				},
				{
					anyToken: { tokens: 3, networks: 1 },
					expected: replacePlaceholders(en.swap.text.receive_shortcut_any_token_count_one, {
						$tokens: '3'
					})
				},
				{
					anyToken: { tokens: 1, networks: 1 },
					expected: en.swap.text.receive_shortcut_any_token_count_single
				}
			])(
				'should count $anyToken.tokens tokens on $anyToken.networks networks',
				({ anyToken, expected }) => {
					expect(details({ anyToken }).anyToken).toBe(expected);
				}
			);

			it('should leave out the lines of shortcuts that are not offered', () => {
				expect(details({})).toEqual({});
			});
		});

		describe('sortSwapListTokens', () => {
			it('should put the active tokens first, by value, then the inactive ones by symbol', () => {
				const sorted = sortSwapListTokens({
					tokens: [
						{ ...ETHEREUM_TOKEN, enabled: false },
						{ ...BASE_USDC_TOKEN, enabled: true, usdBalance: 1 },
						{ ...ARBITRUM_USDC_TOKEN, enabled: false },
						{ ...BASE_ETH_TOKEN, enabled: true, usdBalance: 10 }
					],
					$tokensToPin: [],
					$networksToPin: []
				});

				expect(sorted.map(({ id }) => id)).toEqual([
					BASE_ETH_TOKEN.id,
					BASE_USDC_TOKEN.id,
					ETHEREUM_TOKEN.id,
					ARBITRUM_USDC_TOKEN.id
				]);
			});
		});
	});
});
