import { VELORA_AUGUSTUS_SELL_ABI } from '$eth/constants/velora.constants';
import { ZERO, ZERO_ETH_ADDRESS } from '$lib/constants/app.constants';
import { SWAP_ETH_TOKEN_PLACEHOLDER } from '$lib/constants/swap.constants';
import { VeloraSwapRejectedError } from '$lib/types/errors';
import {
	assertVeloraDeltaOrder,
	assertVeloraDeltaRoute,
	assertVeloraMarketTransaction,
	veloraMinimumAmount
} from '$lib/utils/velora-swap.utils';
import type { DeltaAuctionOrder, DeltaRoute, TransactionParams } from '@velora-dex/sdk';
import { Interface } from 'ethers/abi';
import { concat, dataSlice, toBeHex, zeroPadValue } from 'ethers/utils';

const WALLET = '0x5a52e96bacdabb82fd05763e25335261b270efcb';
const OTHER = '0x1111111111111111111111111111111111111111';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const AUGUSTUS = '0x6a000f20005980200259b80c5102003040001068';
const NO_METADATA = `0x${'00'.repeat(32)}`;

// The surplus cap Velora sets on OISY's Delta orders (`FeeManagerLib.CAP_SURPLUS_MASK`) and Market
// transactions (`AugustusFees.IS_CAP_SURPLUS_MASK`).
const DELTA_CAP_SURPLUS = 1n << 9n;
const AUGUSTUS_CAP_SURPLUS = 1n << 92n;

// A partner in the top 160 bits of `partnerAndFee`, where Augustus and the Delta settlement read it.
const OTHER_AS_PARTNER = BigInt(OTHER) << 96n;

const augustus = new Interface(VELORA_AUGUSTUS_SELL_ABI);

// `UniswapV3Utils`: a 96-byte entry per pool, `token0` with the top bit set when the pool sells it,
// then `token1` and the fee.
const uniswapV3Pools = (...swaps: { tokenIn: string; tokenOut: string }[]): string =>
	concat(
		swaps.map(({ tokenIn, tokenOut }) => {
			const sellsToken0 = BigInt(tokenIn) < BigInt(tokenOut);
			const [token0, token1] = sellsToken0 ? [tokenIn, tokenOut] : [tokenOut, tokenIn];

			return concat([
				toBeHex((sellsToken0 ? 1n << 255n : ZERO) | BigInt(token0), 32),
				zeroPadValue(token1, 32),
				toBeHex(500n, 32)
			]);
		})
	);

const balancerVault = new Interface([
	'function swap(tuple(bytes32 poolId, uint8 kind, address assetIn, address assetOut, uint256 amount, bytes userData) singleSwap, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds, uint256 limit, uint256 deadline)',
	'function batchSwap(uint8 kind, tuple(bytes32 poolId, uint256 assetInIndex, uint256 assetOutIndex, uint256 amount, bytes userData)[] swaps, address[] assets, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds, int256[] limits, uint256 deadline)'
]);

describe('velora-swap.utils', () => {
	describe('veloraMinimumAmount', () => {
		it.each([
			// Minimums Velora built on 2026-10-23: a Delta order and a Market transaction at 1%.
			{ amount: 41589349059580101n, slippageBasisPoints: 100, minimum: 41173455568984299n },
			{ amount: 41678164195771634n, slippageBasisPoints: 100, minimum: 41261382553813917n },
			{ amount: 900000000n, slippageBasisPoints: 50, minimum: 895500000n }
		])(
			'matches the minimum Velora signs for $amount at $slippageBasisPoints bps',
			({ amount, slippageBasisPoints, minimum }) => {
				expect(veloraMinimumAmount({ amount, slippageBasisPoints })).toBe(minimum);
			}
		);
	});

	describe('Delta', () => {
		// The route and order Velora returned on 2026-10-23 for 100 USDC to WETH on Ethereum.
		const sameChainRoute: DeltaRoute = {
			origin: {
				input: { token: { chainId: 1, address: USDC }, amount: '100000000', amountUSD: '99.95' },
				output: {
					token: { chainId: 1, address: WETH },
					amount: '41589349059580101',
					amountUSD: '99.86'
				}
			},
			destination: {
				input: {
					token: { chainId: 1, address: WETH },
					amount: '41589349059580101',
					amountUSD: '99.86'
				},
				output: {
					token: { chainId: 1, address: WETH },
					amount: '41589349059580101',
					amountUSD: '99.86'
				}
			},
			bridge: null,
			fees: {
				gas: {
					token: { chainId: 1, address: SWAP_ETH_TOKEN_PLACEHOLDER },
					amount: '307240',
					amountUSD: '0.23'
				},
				bridge: []
			}
		};

		const sameChainOrder: DeltaAuctionOrder = {
			owner: WALLET,
			beneficiary: ZERO_ETH_ADDRESS,
			srcToken: USDC,
			destToken: WETH,
			srcAmount: '100000000',
			destAmount: '41173455568984299',
			expectedAmount: '41589349059580101',
			deadline: 1792766290,
			kind: 0,
			nonce: '46044960915549323991956273295755817914487262528810318179194073118678599606439',
			permit: '0x',
			partnerAndFee: '512',
			metadata: '0x',
			bridge: {
				protocolSelector: '0x00000000',
				destinationChainId: 0,
				outputToken: ZERO_ETH_ADDRESS,
				protocolData: '0x',
				scalingFactor: 0
			}
		};

		const crossChainBridge: NonNullable<DeltaRoute['bridge']> = {
			protocol: 'Across',
			estimatedTimeMs: 2000,
			tags: ['recommended', 'best-return'],
			contractParams: {
				protocolSelector: '0x2e09f389',
				outputToken: USDC_BASE,
				scalingFactor: 0,
				protocolData: `0x${'00'.repeat(62)}6bde`
			}
		};

		// The route Velora returned on 2026-11-05 for 100 USDC on Ethereum to USDC on Base.
		const crossChainRoute: DeltaRoute = {
			origin: {
				input: { token: { chainId: 1, address: USDC }, amount: '100000000', amountUSD: '99.95' },
				output: { token: { chainId: 1, address: USDC }, amount: '99892993', amountUSD: '99.84' }
			},
			destination: {
				input: {
					token: { chainId: 8453, address: USDC_BASE },
					amount: '99879162',
					amountUSD: '99.83'
				},
				output: {
					token: { chainId: 8453, address: USDC_BASE },
					amount: '99879162',
					amountUSD: '99.83'
				}
			},
			bridge: crossChainBridge,
			fees: {
				gas: {
					token: { chainId: 1, address: SWAP_ETH_TOKEN_PLACEHOLDER },
					amount: '260000',
					amountUSD: '0.11'
				},
				bridge: [{ token: { chainId: 8453, address: USDC }, amount: '13807', amountUSD: '0.01' }]
			}
		};

		// An order for that route at 1% slippage.
		const crossChainOrder: DeltaAuctionOrder = {
			...sameChainOrder,
			destToken: USDC,
			destAmount: '98894063',
			expectedAmount: '99892993',
			bridge: { ...crossChainBridge.contractParams, destinationChainId: 8453 }
		};

		describe('assertVeloraDeltaRoute', () => {
			const params = {
				route: sameChainRoute,
				sourceTokenAddress: USDC,
				sourceChainId: 1n,
				destinationTokenAddress: WETH,
				destinationChainId: 1n,
				amount: 100000000n
			};

			it('accepts the route Velora quoted', () => {
				expect(() => assertVeloraDeltaRoute(params)).not.toThrow();
			});

			it.each([
				{ case: 'the route Velora quoted, with its bridge', route: crossChainRoute },
				{ case: 'a route without a bridge', route: { ...crossChainRoute, bridge: null } }
			])('refuses a swap to another network: $case', ({ route }) => {
				expect(() =>
					assertVeloraDeltaRoute({
						...params,
						route,
						destinationTokenAddress: USDC_BASE,
						destinationChainId: 8453n
					})
				).toThrow('goes to another network');
			});

			it.each([
				{
					case: 'another source token',
					change: { sourceTokenAddress: DAI },
					reason: 'does not sell'
				},
				{
					case: 'another source network',
					change: { sourceChainId: 8453n },
					reason: 'does not sell'
				},
				{ case: 'another amount', change: { amount: 100000001n }, reason: 'does not sell' },
				{
					case: 'another destination token',
					change: { destinationTokenAddress: DAI },
					reason: 'does not buy'
				},
				{
					case: 'another destination network',
					change: { destinationChainId: 8453n },
					reason: 'does not buy'
				},
				{
					case: 'a same-chain route that shows more than it settles',
					change: {
						route: {
							...sameChainRoute,
							origin: {
								...sameChainRoute.origin,
								output: { ...sameChainRoute.origin.output, amount: '99' }
							}
						}
					},
					reason: 'settles another amount'
				},
				{
					case: 'a same-chain route with a bridge',
					change: { route: { ...sameChainRoute, bridge: crossChainRoute.bridge } },
					reason: 'settles another amount'
				}
			])('refuses $case', ({ change, reason }) => {
				expect(() => assertVeloraDeltaRoute({ ...params, ...change })).toThrow(reason);
			});
		});

		describe('assertVeloraDeltaOrder', () => {
			const params = {
				order: sameChainOrder,
				route: sameChainRoute,
				wallet: WALLET,
				amount: 100000000n,
				permit: '0x',
				deadline: sameChainOrder.deadline
			};

			it('accepts the order Velora built, paid to its owner by a zero beneficiary', () => {
				expect(() => assertVeloraDeltaOrder(params)).not.toThrow();
			});

			it('accepts an order naming the wallet as beneficiary', () => {
				expect(() =>
					assertVeloraDeltaOrder({ ...params, order: { ...sameChainOrder, beneficiary: WALLET } })
				).not.toThrow();
			});

			it('refuses an order carrying the bridge of its cross-chain route', () => {
				expect(() =>
					assertVeloraDeltaOrder({ ...params, order: crossChainOrder, route: crossChainRoute })
				).toThrow('carries a bridge');
			});

			it.each([
				{ case: 'another owner', order: { owner: OTHER }, reason: 'not paid to the wallet' },
				{
					case: 'another beneficiary',
					order: { beneficiary: OTHER },
					reason: 'not paid to the wallet'
				},
				{ case: 'a buy order', order: { kind: 1 }, reason: 'does not sell' },
				{ case: 'another source token', order: { srcToken: DAI }, reason: 'does not sell' },
				{ case: 'another destination token', order: { destToken: DAI }, reason: 'does not sell' },
				{ case: 'another amount', order: { srcAmount: '100000001' }, reason: 'does not sell' },
				{
					case: 'a permit OISY did not sign',
					order: { permit: '0xabcd' },
					reason: 'another permit'
				},
				{
					case: 'a partner fee',
					order: { partnerAndFee: `${DELTA_CAP_SURPLUS | 1n}` },
					reason: 'takes a partner fee'
				},
				{
					case: 'the highest partner fee, paid to a partner',
					order: { partnerAndFee: `${OTHER_AS_PARTNER | DELTA_CAP_SURPLUS | 200n}` },
					reason: 'takes a partner fee'
				},
				{
					case: 'a partner without a fee',
					order: { partnerAndFee: `${OTHER_AS_PARTNER | DELTA_CAP_SURPLUS}` },
					reason: 'names a partner'
				},
				{
					case: 'a bridge on a same-chain route',
					order: { bridge: crossChainOrder.bridge },
					reason: 'carries a bridge'
				},
				{
					case: 'a partner taking the surplus',
					order: { partnerAndFee: `${DELTA_CAP_SURPLUS | (1n << 8n)}` },
					reason: 'gives a partner the surplus'
				},
				{
					case: 'an uncapped surplus',
					order: { partnerAndFee: '0' },
					reason: 'does not cap the surplus'
				},
				{
					case: 'a surplus measured from less than the route',
					order: { expectedAmount: '41589349059580100' },
					reason: 'measures the surplus from less than its route'
				},
				{
					case: 'a deadline 30 days later than asked',
					order: { deadline: sameChainOrder.deadline + 30 * 24 * 60 * 60 },
					reason: 'expires at another time'
				},
				{
					case: 'a deadline earlier than asked',
					order: { deadline: sameChainOrder.deadline - 1 },
					reason: 'expires at another time'
				}
			])('refuses $case', ({ order, reason }) => {
				expect(() =>
					assertVeloraDeltaOrder({
						...params,
						order: { ...sameChainOrder, ...order } as DeltaAuctionOrder
					})
				).toThrow(reason);
			});

			it.each([
				{ case: 'a protocol selector', bridge: { protocolSelector: '0x2e09f389' } },
				{ case: 'a destination network', bridge: { destinationChainId: 8453 } },
				{ case: 'an output token', bridge: { outputToken: USDC_BASE } },
				{ case: 'a scaling factor', bridge: { scalingFactor: -12 } },
				{ case: 'protocol data', bridge: { protocolData: '0xbeef' } }
			])('refuses an order whose bridge sets $case', ({ bridge }) => {
				expect(() =>
					assertVeloraDeltaOrder({
						...params,
						order: { ...sameChainOrder, bridge: { ...sameChainOrder.bridge, ...bridge } }
					})
				).toThrow('carries a bridge');
			});
		});
	});

	describe('assertVeloraMarketTransaction', () => {
		const amount = 100000000n;
		const minimum = 41261382553813917n;

		const swapData = {
			srcToken: USDC,
			destToken: WETH,
			fromAmount: amount,
			toAmount: minimum,
			quotedAmount: 41678164195771634n,
			metadata: NO_METADATA,
			beneficiary: ZERO_ETH_ADDRESS
		};

		// The transaction Velora built on 2026-10-23 for 100 USDC to WETH on Ethereum at 1%.
		const veloraTransaction: TransactionParams = {
			from: WALLET,
			to: AUGUSTUS,
			value: '0',
			chainId: 1,
			data: '0x876a02f60000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc20000000000000000000000000000000000000000000000000000000005f5e10000000000000000000000000000000000000000000000000000929702420fc39d00000000000000000000000000000000000000000000000000941211cbc784f244113e38121d4607bb4b10ce2d2700050000000000000000000000000190a12f000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000060800000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc200000000000000000000000000000000000000000000000000000000000000640000000000000000000000000000000000000000000000000000000000000000'
		};

		const params = {
			transaction: veloraTransaction,
			augustusAddress: AUGUSTUS,
			sourceChainId: 1n,
			srcToken: USDC,
			destToken: WETH,
			amount,
			isNativeSource: false,
			minimum,
			quotedAmount: swapData.quotedAmount,
			wallet: WALLET
		};

		const withData = (data: string): typeof params => ({
			...params,
			transaction: { ...veloraTransaction, data }
		});

		it('accepts the transaction Velora built', () => {
			expect(() => assertVeloraMarketTransaction(params)).not.toThrow();
		});

		it.each([
			{ case: 'another contract', transaction: { to: OTHER } },
			{ case: 'another network', transaction: { chainId: 8453 } },
			{ case: 'native value on a token sale', transaction: { value: '1' } }
		])('refuses a call to $case', ({ transaction }) => {
			expect(() =>
				assertVeloraMarketTransaction({
					...params,
					transaction: { ...veloraTransaction, ...transaction }
				})
			).toThrow(VeloraSwapRejectedError);
		});

		it('requires a native sale to send exactly its amount', () => {
			const data = augustus.encodeFunctionData('swapExactAmountIn', [
				OTHER,
				{ ...swapData, srcToken: SWAP_ETH_TOKEN_PLACEHOLDER },
				AUGUSTUS_CAP_SURPLUS,
				'0x',
				'0x'
			]);
			const native = {
				...withData(data),
				srcToken: SWAP_ETH_TOKEN_PLACEHOLDER,
				isNativeSource: true
			};

			expect(() =>
				assertVeloraMarketTransaction({
					...native,
					transaction: { ...native.transaction, value: `${amount}` }
				})
			).not.toThrow();
			expect(() => assertVeloraMarketTransaction(native)).toThrow(VeloraSwapRejectedError);
		});

		// Augustus tells permits apart by length: up to 256 bytes it calls the source token's `permit`,
		// exactly 352 bytes is a Permit2 transfer, and on a Uniswap V3 route any other longer one is
		// passed to the pools.
		const permits = [
			{ case: 'an ERC-2612 permit', permit: `0x${'11'.repeat(224)}` },
			{ case: 'a Permit2 permit', permit: `0x${'11'.repeat(352)}` },
			{ case: 'a 288-byte permit', permit: `0x${'11'.repeat(288)}` }
		];

		interface Sale {
			data: typeof swapData;
			fee?: bigint;
			permit?: string;
		}

		describe.each([
			{
				name: 'swapExactAmountIn',
				encode: ({ data, fee = AUGUSTUS_CAP_SURPLUS, permit = '0x' }: Sale) =>
					augustus.encodeFunctionData('swapExactAmountIn', [OTHER, data, fee, permit, '0x'])
			},
			{
				name: 'swapExactAmountInOnUniswapV2',
				encode: ({ data, fee = AUGUSTUS_CAP_SURPLUS, permit = '0x' }: Sale) =>
					augustus.encodeFunctionData('swapExactAmountInOnUniswapV2', [
						{ ...data, pools: '0x' },
						fee,
						permit
					])
			},
			{
				name: 'swapExactAmountInOnUniswapV3',
				encode: ({ data, fee = AUGUSTUS_CAP_SURPLUS, permit = '0x' }: Sale) =>
					augustus.encodeFunctionData('swapExactAmountInOnUniswapV3', [
						{
							...data,
							pools: uniswapV3Pools({ tokenIn: data.srcToken, tokenOut: data.destToken })
						},
						fee,
						permit
					])
			},
			{
				name: 'swapExactAmountInOnCurveV1',
				encode: ({ data, fee = AUGUSTUS_CAP_SURPLUS, permit = '0x' }: Sale) =>
					augustus.encodeFunctionData('swapExactAmountInOnCurveV1', [
						{ curveData: ZERO, curveAssets: ZERO, ...data },
						fee,
						permit
					])
			},
			{
				name: 'swapExactAmountInOnCurveV2',
				encode: ({ data, fee = AUGUSTUS_CAP_SURPLUS, permit = '0x' }: Sale) =>
					augustus.encodeFunctionData('swapExactAmountInOnCurveV2', [
						{ curveData: ZERO, i: ZERO, j: 1n, poolAddress: OTHER, ...data },
						fee,
						permit
					])
			}
		])('$name', ({ encode }) => {
			it('accepts a sale to the wallet', () => {
				expect(() =>
					assertVeloraMarketTransaction(withData(encode({ data: swapData })))
				).not.toThrow();
				expect(() =>
					assertVeloraMarketTransaction(
						withData(encode({ data: { ...swapData, beneficiary: WALLET } }))
					)
				).not.toThrow();
			});

			it.each([
				{ case: 'another beneficiary', change: { beneficiary: OTHER }, reason: 'not paid' },
				{ case: 'another source token', change: { srcToken: DAI }, reason: 'does not sell' },
				{ case: 'another destination token', change: { destToken: DAI }, reason: 'does not sell' },
				{ case: 'another amount', change: { fromAmount: amount + 1n }, reason: 'does not sell' }
			])('refuses $case', ({ change, reason }) => {
				expect(() =>
					assertVeloraMarketTransaction(withData(encode({ data: { ...swapData, ...change } })))
				).toThrow(reason);
			});

			it.each([
				{ case: 'a partner fee', fee: AUGUSTUS_CAP_SURPLUS | 1n, reason: 'takes a partner fee' },
				{
					// The highest fee Augustus takes, paid straight to the partner.
					case: 'the highest partner fee, paid to a partner',
					fee: OTHER_AS_PARTNER | AUGUSTUS_CAP_SURPLUS | (1n << 91n) | 200n,
					reason: 'takes a partner fee'
				},
				{
					case: 'a partner without a fee',
					fee: OTHER_AS_PARTNER | AUGUSTUS_CAP_SURPLUS,
					reason: 'names a partner'
				}
			])('refuses $case', ({ fee, reason }) => {
				expect(() =>
					assertVeloraMarketTransaction(withData(encode({ data: swapData, fee })))
				).toThrow(reason);
			});

			it('refuses a minimum below the reviewed one as exceeded slippage', () => {
				expect(() =>
					assertVeloraMarketTransaction(
						withData(encode({ data: { ...swapData, toAmount: minimum - 1n } }))
					)
				).toThrow('Slippage exceeded.');
			});

			it.each(permits)('refuses $case', ({ permit }) => {
				expect(() =>
					assertVeloraMarketTransaction(withData(encode({ data: swapData, permit })))
				).toThrow('carries a permit');
			});
		});

		describe('the surplus terms', () => {
			const selling = ({
				partnerAndFee = AUGUSTUS_CAP_SURPLUS,
				quotedAmount = swapData.quotedAmount
			}: {
				partnerAndFee?: bigint;
				quotedAmount?: bigint;
			}) =>
				withData(
					augustus.encodeFunctionData('swapExactAmountIn', [
						OTHER,
						{ ...swapData, quotedAmount },
						partnerAndFee,
						'0x',
						'0x'
					])
				);

			it('accepts a surplus measured from more than the quote', () => {
				expect(() =>
					assertVeloraMarketTransaction(selling({ quotedAmount: swapData.quotedAmount + 1n }))
				).not.toThrow();
			});

			it.each([
				{
					case: 'a partner taking the surplus',
					partnerAndFee: AUGUSTUS_CAP_SURPLUS | (1n << 95n),
					reason: 'gives a partner the surplus'
				},
				{
					case: 'a referral share of the surplus',
					partnerAndFee: AUGUSTUS_CAP_SURPLUS | (1n << 94n),
					reason: 'gives a partner the surplus'
				},
				{ case: 'an uncapped surplus', partnerAndFee: ZERO, reason: 'does not cap the surplus' },
				{
					case: 'a surplus measured from less than the quote',
					quotedAmount: swapData.quotedAmount - 1n,
					reason: 'measures the surplus from less than the quote'
				}
			])('refuses $case', ({ partnerAndFee, quotedAmount, reason }) => {
				expect(() =>
					assertVeloraMarketTransaction(selling({ partnerAndFee, quotedAmount }))
				).toThrow(reason);
			});
		});

		describe('swapExactAmountInOnBalancerV2', () => {
			const funds = {
				sender: AUGUSTUS,
				fromInternalBalance: false,
				recipient: AUGUSTUS,
				toInternalBalance: false
			};

			const single = ({ assetIn, assetOut }: { assetIn: string; assetOut: string }): string =>
				balancerVault.encodeFunctionData('swap', [
					{ poolId: NO_METADATA, kind: 0, assetIn, assetOut, amount, userData: '0x' },
					funds,
					minimum,
					1n
				]);

			const batch = ({ kind, assets }: { kind: number; assets: string[] }): string =>
				balancerVault.encodeFunctionData('batchSwap', [
					kind,
					[],
					assets,
					funds,
					assets.map(() => ZERO),
					1n
				]);

			const encode = ({
				vaultCall,
				beneficiary = WALLET,
				partnerAndFee = AUGUSTUS_CAP_SURPLUS,
				permit = '0x'
			}: {
				vaultCall: string;
				beneficiary?: string;
				partnerAndFee?: bigint;
				permit?: string;
			}): string =>
				augustus.encodeFunctionData('swapExactAmountInOnBalancerV2', [
					{
						fromAmount: amount,
						toAmount: minimum,
						quotedAmount: swapData.quotedAmount,
						metadata: NO_METADATA,
						// The approve flag rides in the top bit.
						beneficiaryAndApproveFlag: (1n << 255n) | BigInt(beneficiary)
					},
					partnerAndFee,
					permit,
					vaultCall
				]);

			it.each([
				{ case: 'a single swap', vaultCall: single({ assetIn: USDC, assetOut: WETH }) },
				{ case: 'a batch swap', vaultCall: batch({ kind: 0, assets: [USDC, DAI, WETH] }) },
				{
					case: 'a batch swap listed from the destination',
					vaultCall: batch({ kind: 1, assets: [WETH, DAI, USDC] })
				}
			])('reads the tokens of $case as Augustus does', ({ vaultCall }) => {
				expect(() => assertVeloraMarketTransaction(withData(encode({ vaultCall })))).not.toThrow();
			});

			it('reads the vault zero address as native ETH', () => {
				expect(() =>
					assertVeloraMarketTransaction({
						...withData(
							encode({ vaultCall: single({ assetIn: USDC, assetOut: ZERO_ETH_ADDRESS }) })
						),
						destToken: SWAP_ETH_TOKEN_PLACEHOLDER
					})
				).not.toThrow();
			});

			it('refuses another beneficiary', () => {
				expect(() =>
					assertVeloraMarketTransaction(
						withData(
							encode({ vaultCall: single({ assetIn: USDC, assetOut: WETH }), beneficiary: OTHER })
						)
					)
				).toThrow('not paid');
			});

			it('refuses a sale that does not cap the surplus', () => {
				expect(() =>
					assertVeloraMarketTransaction(
						withData(
							encode({ vaultCall: single({ assetIn: USDC, assetOut: WETH }), partnerAndFee: ZERO })
						)
					)
				).toThrow('does not cap the surplus');
			});

			it('refuses a vault call selling another token', () => {
				expect(() =>
					assertVeloraMarketTransaction(
						withData(encode({ vaultCall: single({ assetIn: DAI, assetOut: WETH }) }))
					)
				).toThrow('does not sell');
			});

			it('refuses a vault call Augustus does not read', () => {
				expect(() =>
					assertVeloraMarketTransaction(withData(encode({ vaultCall: '0x12345678' })))
				).toThrow('not one Augustus reads');
			});

			it.each(permits)('refuses $case', ({ permit }) => {
				expect(() =>
					assertVeloraMarketTransaction(
						withData(encode({ vaultCall: single({ assetIn: USDC, assetOut: WETH }), permit }))
					)
				).toThrow('carries a permit');
			});
		});

		describe('swapExactAmountInOnUniswapV3', () => {
			const WBTC = '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599';

			const encode = ({
				pools,
				srcToken = USDC,
				destToken = WETH
			}: {
				pools: string;
				srcToken?: string;
				destToken?: string;
			}): string =>
				augustus.encodeFunctionData('swapExactAmountInOnUniswapV3', [
					{ ...swapData, srcToken, destToken, pools },
					AUGUSTUS_CAP_SURPLUS,
					'0x'
				]);

			it('accepts pools that swap the source token for the destination token in several steps', () => {
				expect(() =>
					assertVeloraMarketTransaction(
						withData(
							encode({
								pools: uniswapV3Pools(
									{ tokenIn: USDC, tokenOut: DAI },
									{ tokenIn: DAI, tokenOut: WETH }
								)
							})
						)
					)
				).not.toThrow();
			});

			it('accepts native ETH sold or bought through the wrapped coin, which Augustus handles itself', () => {
				const selling = {
					...withData(
						encode({
							srcToken: SWAP_ETH_TOKEN_PLACEHOLDER,
							destToken: USDC,
							pools: uniswapV3Pools({ tokenIn: WETH, tokenOut: USDC })
						})
					),
					srcToken: SWAP_ETH_TOKEN_PLACEHOLDER,
					destToken: USDC,
					isNativeSource: true
				};

				expect(() =>
					assertVeloraMarketTransaction({
						...selling,
						transaction: { ...selling.transaction, value: `${amount}` }
					})
				).not.toThrow();

				expect(() =>
					assertVeloraMarketTransaction({
						...withData(
							encode({
								destToken: SWAP_ETH_TOKEN_PLACEHOLDER,
								pools: uniswapV3Pools({ tokenIn: USDC, tokenOut: WETH })
							})
						),
						destToken: SWAP_ETH_TOKEN_PLACEHOLDER
					})
				).not.toThrow();
			});

			// Transactions Velora built on 2026-12-21 for `oisy.com` on Ethereum at 1%, both through the
			// USDC/WETH pool: 0.01 ETH to USDC, and 20 USDC to ETH.
			it.each([
				{
					case: 'selling native ETH',
					srcToken: SWAP_ETH_TOKEN_PLACEHOLDER,
					destToken: USDC,
					isNativeSource: true,
					amount: 10000000000000000n,
					minimum: 14609368n,
					quotedAmount: 14756938n,
					value: '10000000000000000',
					data: '0x876a02f60000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000000000000000000000000000002386f26fc100000000000000000000000000000000000000000000000000000000000000deebd80000000000000000000000000000000000000000000000000000000000e12c4a81e08da5664e42f29b0b85d8b93f624300000000000000000000000001971d70000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000060000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc200000000000000000000000000000000000000000000000000000000000000640000000000000000000000000000000000000000000000000000000000000000'
				},
				{
					case: 'buying native ETH',
					srcToken: USDC,
					destToken: SWAP_ETH_TOKEN_PLACEHOLDER,
					isNativeSource: false,
					amount: 20000000n,
					minimum: 13414435064026198n,
					quotedAmount: 13549934408107271n,
					value: '0',
					data: '0x876a02f60000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee0000000000000000000000000000000000000000000000000000000001312d00000000000000000000000000000000000000000000000000002fa85b8cda945600000000000000000000000000000000000000000000000000302397f32005077bdb774d6e9e427b840431ca8beff57200000000000000000000000001971d70000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000060800000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc200000000000000000000000000000000000000000000000000000000000000640000000000000000000000000000000000000000000000000000000000000000'
				}
			])('accepts the transaction Velora built $case', ({ case: _, value, data, ...sale }) => {
				expect(() =>
					assertVeloraMarketTransaction({
						...params,
						...sale,
						transaction: { ...veloraTransaction, value, data }
					})
				).not.toThrow();
			});

			it.each([
				{
					case: 'start from another token than the source token',
					pools: uniswapV3Pools(
						{ tokenIn: WBTC, tokenOut: OTHER },
						{ tokenIn: OTHER, tokenOut: WETH }
					)
				},
				{
					case: 'end in another token than the destination token',
					pools: uniswapV3Pools({ tokenIn: USDC, tokenOut: DAI })
				},
				{
					case: 'do not connect',
					pools: uniswapV3Pools(
						{ tokenIn: USDC, tokenOut: DAI },
						{ tokenIn: OTHER, tokenOut: WETH }
					)
				}
			])('refuses pools that $case', ({ pools }) => {
				expect(() => assertVeloraMarketTransaction(withData(encode({ pools })))).toThrow(
					"the Uniswap V3 pools do not swap the transaction's tokens"
				);
			});

			const pool = uniswapV3Pools({ tokenIn: USDC, tokenOut: WETH });

			it.each([
				{ case: 'no pool', pools: '0x' },
				{ case: 'a cut entry', pools: dataSlice(pool, 0, 95) },
				{
					case: 'more than an address beside the direction',
					pools: concat([
						toBeHex(BigInt(dataSlice(pool, 0, 32)) | (1n << 160n), 32),
						dataSlice(pool, 32)
					])
				},
				{
					case: 'more than an address in the second token',
					pools: concat([
						dataSlice(pool, 0, 32),
						toBeHex(BigInt(dataSlice(pool, 32, 64)) | (1n << 160n), 32),
						dataSlice(pool, 64)
					])
				}
			])('refuses $case as pools it cannot read', ({ pools }) => {
				expect(() => assertVeloraMarketTransaction(withData(encode({ pools })))).toThrow(
					'the Uniswap V3 pools cannot be read'
				);
			});
		});

		describe('swapOnAugustusRFQTryBatchFill', () => {
			const rfqOrder = ({
				takerAsset = USDC,
				makerAsset = WETH
			}: {
				takerAsset?: string;
				makerAsset?: string;
			} = {}) => ({
				order: {
					nonceAndMeta: ZERO,
					expiry: ZERO,
					makerAsset,
					takerAsset,
					maker: OTHER,
					taker: AUGUSTUS,
					makerAmount: minimum,
					takerAmount: amount
				},
				signature: '0x',
				takerTokenFillAmount: amount,
				permitTakerAsset: '0x',
				permitMakerAsset: '0x'
			});

			const encode = ({
				wrapApproveDirection = 0,
				beneficiary = ZERO_ETH_ADDRESS,
				orders = [rfqOrder()],
				permit = '0x'
			}: {
				wrapApproveDirection?: number;
				beneficiary?: string;
				orders?: ReturnType<typeof rfqOrder>[];
				permit?: string;
			} = {}): string =>
				augustus.encodeFunctionData('swapOnAugustusRFQTryBatchFill', [
					{
						fromAmount: amount,
						toAmount: minimum,
						wrapApproveDirection,
						metadata: NO_METADATA,
						beneficiary
					},
					orders,
					permit
				]);

			it('accepts a fill of the reviewed tokens, with or without approval', () => {
				expect(() => assertVeloraMarketTransaction(withData(encode()))).not.toThrow();
				expect(() =>
					assertVeloraMarketTransaction(withData(encode({ wrapApproveDirection: 0b100 })))
				).not.toThrow();
			});

			it.each([
				{
					case: 'wraps native ETH',
					change: { wrapApproveDirection: 1 },
					reason: 'wraps native ETH'
				},
				{
					case: 'buys an exact amount',
					change: { wrapApproveDirection: 0b1000 },
					reason: 'buys an exact amount'
				},
				{ case: 'pays another beneficiary', change: { beneficiary: OTHER }, reason: 'not paid' },
				{
					case: 'mixes orders of other tokens',
					change: { orders: [rfqOrder(), rfqOrder({ makerAsset: DAI })] },
					reason: 'do not all trade the same tokens'
				},
				{
					case: 'sells another token',
					change: { orders: [rfqOrder({ takerAsset: DAI })] },
					reason: 'does not sell'
				},
				{ case: 'has no order', change: { orders: [] }, reason: 'do not all trade the same tokens' }
			])('refuses a fill that $case', ({ change, reason }) => {
				expect(() => assertVeloraMarketTransaction(withData(encode(change)))).toThrow(reason);
			});

			it.each(permits)('refuses a fill with $case', ({ permit }) => {
				expect(() => assertVeloraMarketTransaction(withData(encode({ permit })))).toThrow(
					'carries a permit'
				);
			});
		});

		it('refuses an Augustus function OISY does not read', () => {
			// `swapExactAmountOut`: OISY never buys an exact amount.
			expect(() => assertVeloraMarketTransaction(withData(`0x7f457675${'00'.repeat(32)}`))).toThrow(
				'an Augustus function OISY does not read'
			);
		});

		it('refuses calldata that cannot be decoded', () => {
			expect(() =>
				assertVeloraMarketTransaction(withData(`${veloraTransaction.data.slice(0, 74)}`))
			).toThrow('cannot be read');
		});
	});
});
