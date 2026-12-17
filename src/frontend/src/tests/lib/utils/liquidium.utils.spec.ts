import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { IC_CKSOL_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.sol.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import type { LiquidiumMarket, LiquidiumPortfolio, LiquidiumReserve } from '$lib/types/liquidium';
import type { Token } from '$lib/types/token';
import {
	encodeLiquidiumInflowSubaccount,
	isLiquidiumInflowSubaccount,
	liquidiumAssetTokenId,
	liquidiumBorrowingPowerPotentialUsd,
	liquidiumBorrowInterestUsd,
	liquidiumEnabledRailToken,
	liquidiumFreeCollateralUsd,
	liquidiumHealthFactorPercent,
	liquidiumHealthLevel,
	liquidiumHeldSupplyMarket,
	liquidiumMarketToken,
	liquidiumMaxBorrowBaseUnits,
	liquidiumMaxLtv,
	liquidiumMaxSupplyApy,
	liquidiumMinBorrowApy,
	liquidiumNetInterestUsd,
	liquidiumOpeningDebtFactor,
	liquidiumProjectedHealthAfterRepayPercent,
	liquidiumProjectedHealthAfterWithdrawPercent,
	liquidiumProjectedHealthPercent,
	liquidiumReserveRails,
	liquidiumResultingLtvPercent,
	liquidiumSupplyInterestUsd,
	liquidiumSupportedRails,
	liquidiumTopRateId,
	liquidiumTopRateSupplyMarket,
	mapLiquidiumMarket,
	mapLiquidiumMarketRails,
	mapLiquidiumPortfolio,
	mapLiquidiumReserve,
	orderLiquidiumRails
} from '$lib/utils/liquidium.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockValidIcCkToken } from '$tests/mocks/ic-tokens.mock';
import {
	mockLiquidiumProfileId,
	mockLiquidiumRepaySubaccount,
	mockLiquidiumSupplySubaccount
} from '$tests/mocks/liquidium-inflow.mock';
import { nonNullish } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import {
	HEALTH_FACTOR_DECIMALS,
	HEALTH_FACTOR_SCALE,
	type Pool,
	type Position,
	type UserPositionSummary,
	type UserReserve
} from '@liquidium/client';

// SOL needs its flag and ckSOL in the build. Specs run as a local build, which has no ckSOL, so
// the specs that need SOL switch ckSOL on.
const solSupport = vi.hoisted(() => ({ flag: true, cksol: false }));

vi.mock(import('$env/liquidium'), async (importOriginal) => ({
	...(await importOriginal()),
	get LIQUIDIUM_SOL_ENABLED() {
		return solSupport.flag;
	}
}));

vi.mock(import('$env/tokens/tokens-icrc/tokens.icrc.ck.sol.env'), async (importOriginal) => {
	const actual = await importOriginal();

	return {
		...actual,
		get CKSOL_IC_DATA() {
			return solSupport.cksol
				? {
						ledgerCanisterId: actual.IC_CKSOL_LEDGER_CANISTER_ID,
						minterCanisterId: actual.IC_CKSOL_MINTER_CANISTER_ID
					}
				: undefined;
		}
	};
});

const withSol = () => {
	solSupport.cksol = true;
};

const ckSolToken = {
	...mockValidIcCkToken,
	id: parseTokenId('ckSOL'),
	symbol: 'ckSOL',
	network: ICP_TOKEN.network
} as Token;

// rateDecimals = 2 keeps the scaled rate fixtures readable (5n → 5%).
const buildPool = (overrides: Partial<Pool> = {}): Pool => ({
	id: 'pool-btc',
	asset: 'BTC',
	displayName: 'Bitcoin',
	chain: 'BTC',
	decimals: 8n,
	frozen: false,
	totalSupply: ZERO,
	totalDebt: ZERO,
	availableLiquidity: ZERO,
	maxLtv: ZERO,
	liquidationThreshold: ZERO,
	liquidationBonus: ZERO,
	protocolLiquidationFee: ZERO,
	reserveFactor: ZERO,
	activationFee: ZERO,
	rateDecimals: 2n,
	lendingRate: 5n,
	estimatedLendingApy: 5n,
	borrowingRate: 9n,
	estimatedBorrowingApy: 9n,
	utilizationRate: ZERO,
	baseRate: ZERO,
	optimalUtilizationRate: ZERO,
	rateSlopeBefore: ZERO,
	rateSlopeAfter: ZERO,
	lendingIndex: ZERO,
	borrowIndex: ZERO,
	sameAssetBorrowing: false,
	sameAssetBorrowingDustThreshold: ZERO,
	...overrides
});

const buildPosition = (overrides: Partial<Position> = {}): Position => ({
	poolId: 'pool-btc',
	asset: 'BTC',
	deposited: 100_000_000n,
	depositedDecimals: 8n,
	borrowed: ZERO,
	borrowedDecimals: 8n,
	earnedInterest: ZERO,
	debtInterest: ZERO,
	lastUpdate: ZERO,
	...overrides
});

// healthFactor is scaled by HEALTH_FACTOR_SCALE: 60% → 0.6 * HEALTH_FACTOR_SCALE.
const scaledHealth = (percent: bigint): bigint => (percent * HEALTH_FACTOR_SCALE) / 100n;

describe('liquidium.utils', () => {
	beforeEach(() => {
		solSupport.flag = true;
		solSupport.cksol = false;
	});

	describe('liquidiumAssetTokenId', () => {
		it('keys a SOL row by the ckSOL ledger, whichever rail funded it', () => {
			expect(liquidiumAssetTokenId('SOL')).toEqual({
				Icrc: Principal.fromText(IC_CKSOL_LEDGER_CANISTER_ID)
			});
		});
	});

	describe('mapLiquidiumMarket', () => {
		it('maps rates to percentages and reports availability', () => {
			expect(mapLiquidiumMarket(buildPool())).toEqual({
				poolId: 'pool-btc',
				asset: 'BTC',
				chain: 'BTC',
				supplyApy: expect.closeTo(5),
				borrowApy: expect.closeTo(9),
				maxLtv: expect.closeTo(0),
				activationFeePercent: 0,
				frozen: false,
				available: true
			});
		});

		it('shows the APYs, not the APRs', () => {
			// 4.81% APR compounds to about 4.93% APY.
			const market = mapLiquidiumMarket(
				buildPool({
					rateDecimals: 4n,
					lendingRate: 481n,
					estimatedLendingApy: 493n,
					borrowingRate: 800n,
					estimatedBorrowingApy: 833n
				})
			);

			expect(market.supplyApy).toBeCloseTo(4.93);
			expect(market.borrowApy).toBeCloseTo(8.33);
		});

		it('maps maxLtv from basis points to a 0–1 ratio', () => {
			// maxLtv is basis points: 7000 / 10_000 = 0.7.
			expect(mapLiquidiumMarket(buildPool({ maxLtv: 7000n })).maxLtv).toBeCloseTo(0.7);
		});

		it('maps activationFee from basis points to a percentage', () => {
			// activationFee is basis points: 50 / 100 = 0.5%.
			expect(
				mapLiquidiumMarket(buildPool({ activationFee: 50n })).activationFeePercent
			).toBeCloseTo(0.5);
		});

		it('is unavailable when frozen', () => {
			expect(mapLiquidiumMarket(buildPool({ frozen: true })).available).toBeFalsy();
		});

		it('is unavailable at or above the supply cap', () => {
			expect(
				mapLiquidiumMarket(buildPool({ totalSupply: 100n, supplyCap: 100n })).available
			).toBeFalsy();
			expect(
				mapLiquidiumMarket(buildPool({ totalSupply: 50n, supplyCap: 100n })).available
			).toBeTruthy();
		});
	});

	describe('liquidiumSupportedRails', () => {
		it('offers the native + ICP (ck) rails for BTC', () => {
			expect(liquidiumSupportedRails('BTC')).toEqual(['BTC', 'ICP']);
		});

		it('offers the ERC-20 + ICP (ck) rails for the stablecoins', () => {
			expect(liquidiumSupportedRails('USDC')).toEqual(['ETH', 'ICP']);
			expect(liquidiumSupportedRails('USDT')).toEqual(['ETH', 'ICP']);
		});

		it('offers the native + ICP (ck) rails for ETH', () => {
			expect(liquidiumSupportedRails('ETH')).toEqual(['ETH', 'ICP']);
		});

		it('offers only the ICP rail for ICP', () => {
			expect(liquidiumSupportedRails('ICP')).toEqual(['ICP']);
		});

		it('offers no rails for SOL without ckSOL in the build', () => {
			expect(liquidiumSupportedRails('SOL')).toEqual([]);
		});

		it('offers the native + ICP (ck) rails for SOL', () => {
			withSol();

			expect(liquidiumSupportedRails('SOL')).toEqual(['SOL', 'ICP']);
		});

		it('offers no rails for SOL with its flag off', () => {
			withSol();
			solSupport.flag = false;

			expect(liquidiumSupportedRails('SOL')).toEqual([]);
		});
	});

	describe('mapLiquidiumMarketRails', () => {
		it('expands a pool into one market per transfer rail, sharing pool economics + poolId', () => {
			const markets = mapLiquidiumMarketRails(buildPool());

			expect(markets.map(({ chain }) => chain)).toEqual(['BTC', 'ICP']);
			expect(
				markets.every(({ poolId, asset }) => poolId === 'pool-btc' && asset === 'BTC')
			).toBeTruthy();
			// Same pool → identical rates/availability across rails; only the transfer chain differs.
			expect(markets[0].supplyApy).toBe(markets[1].supplyApy);
			expect(markets[0].available).toBe(markets[1].available);
		});

		it('leaves a single-rail asset (ICP) as one market', () => {
			const markets = mapLiquidiumMarketRails(
				buildPool({ id: 'pool-icp', asset: 'ICP', chain: 'ICP' })
			);

			expect(markets).toHaveLength(1);
			expect(markets[0].chain).toBe('ICP');
		});

		it('maps no markets for the SOL pool without ckSOL in the build', () => {
			expect(
				mapLiquidiumMarketRails(buildPool({ id: 'pool-sol', asset: 'SOL', chain: 'SOL' }))
			).toEqual([]);
		});

		it('maps the SOL pool to a native SOL and a ckSOL market', () => {
			withSol();

			const markets = mapLiquidiumMarketRails(
				buildPool({ id: 'pool-sol', asset: 'SOL', chain: 'SOL' })
			);

			expect(markets).toHaveLength(2);
			expect(markets[0]).toMatchObject({ poolId: 'pool-sol', asset: 'SOL', chain: 'SOL' });
			expect(markets[1]).toMatchObject({ poolId: 'pool-sol', asset: 'SOL', chain: 'ICP' });
		});
	});

	describe('liquidiumReserveRails', () => {
		const buildReserve = (overrides: Partial<LiquidiumReserve> = {}): LiquidiumReserve => ({
			poolId: 'pool-usdc',
			asset: 'USDC',
			chain: 'ETH',
			supplyApy: 5,
			borrowApy: 9,
			deposited: 1_000n,
			depositedDecimals: 6,
			borrowed: ZERO,
			borrowedDecimals: 6,
			suppliedUsd: 1000,
			borrowedUsd: 0,
			...overrides
		});

		it('expands a position into one entry per transfer rail, keeping poolId + balances', () => {
			const rails = liquidiumReserveRails(buildReserve());

			expect(rails.map(({ chain }) => chain)).toEqual(['ETH', 'ICP']);
			// Same pool balance across rails; only the transfer chain differs.
			expect(
				rails.every(
					({ poolId, asset, deposited }) =>
						poolId === 'pool-usdc' && asset === 'USDC' && deposited === 1_000n
				)
			).toBeTruthy();
		});

		it('offers the native + ck (ICP) rails for BTC', () => {
			expect(
				liquidiumReserveRails(buildReserve({ poolId: 'pool-btc', asset: 'BTC' })).map(
					({ chain }) => chain
				)
			).toEqual(['BTC', 'ICP']);
		});

		it('leaves a single-rail position (ICP) as one entry', () => {
			const rails = liquidiumReserveRails(
				buildReserve({ poolId: 'pool-icp', asset: 'ICP', chain: 'ICP' })
			);

			expect(rails).toHaveLength(1);
			expect(rails[0].chain).toBe('ICP');
		});

		it('falls back to the native chain when no rails are configured for the asset', () => {
			// An asset the SDK guard does not recognize yields no supported rails; the position must
			// still be withdrawable/repayable on its own (native) chain rather than vanishing.
			const rails = liquidiumReserveRails(
				buildReserve({ poolId: 'pool-foo', asset: 'FOO', chain: 'ETH' })
			);

			expect(rails).toHaveLength(1);
			expect(rails[0].chain).toBe('ETH');
		});

		it('keeps a SOL position on its own chain only without ckSOL in the build', () => {
			const rails = liquidiumReserveRails(
				buildReserve({ poolId: 'pool-sol', asset: 'SOL', chain: 'SOL' })
			);

			expect(rails).toHaveLength(1);
			expect(rails[0].chain).toBe('SOL');
		});

		it('offers a SOL position on its native and ckSOL rails', () => {
			withSol();

			const rails = liquidiumReserveRails(
				buildReserve({ poolId: 'pool-sol', asset: 'SOL', chain: 'SOL' })
			);

			expect(rails.map(({ chain }) => chain)).toEqual(['SOL', 'ICP']);
		});
	});

	describe('orderLiquidiumRails', () => {
		const buildMarket = (overrides: Partial<LiquidiumMarket> = {}): LiquidiumMarket => ({
			poolId: 'pool-btc',
			asset: 'BTC',
			chain: 'BTC',
			supplyApy: 5,
			borrowApy: 9,
			frozen: false,
			available: true,
			...overrides
		});

		// Display token per market, keyed `${asset}-${chain}` (ckBTC = BTC-ICP, native ICP = ICP-ICP).
		const nativeBtc = buildMarket();
		const ckBtc = buildMarket({ chain: 'ICP' });
		const eth = buildMarket({ poolId: 'pool-eth', asset: 'ETH', chain: 'ETH' });
		const usdc = buildMarket({ poolId: 'pool-usdc', asset: 'USDC', chain: 'ETH' });
		const ckUsdc = buildMarket({ poolId: 'pool-usdc', asset: 'USDC', chain: 'ICP' });
		const usdt = buildMarket({ poolId: 'pool-usdt', asset: 'USDT', chain: 'ETH' });
		const ckUsdt = buildMarket({ poolId: 'pool-usdt', asset: 'USDT', chain: 'ICP' });
		const icp = buildMarket({ poolId: 'pool-icp', asset: 'ICP', chain: 'ICP' });

		const keys = (markets: LiquidiumMarket[]): string[] =>
			markets.map(({ asset, chain }) => `${asset}-${chain}`);

		it('sorts by pool then native rail first, placing ICP after the ETH pool', () => {
			// Received in a scrambled pool order to prove the sort re-orders it.
			const markets = [usdc, ckUsdc, ckBtc, nativeBtc, usdt, ckUsdt, icp, eth];

			expect(keys(orderLiquidiumRails(markets))).toEqual([
				'BTC-BTC',
				'BTC-ICP',
				'ETH-ETH',
				'ICP-ICP',
				'USDC-ETH',
				'USDC-ICP',
				'USDT-ETH',
				'USDT-ICP'
			]);
		});

		it('puts the native rail before its ck rail within a pool', () => {
			expect(keys(orderLiquidiumRails([ckBtc, nativeBtc]))).toEqual(['BTC-BTC', 'BTC-ICP']);
			expect(keys(orderLiquidiumRails([ckUsdc, usdc]))).toEqual(['USDC-ETH', 'USDC-ICP']);
		});

		it('breaks ties between same-pool native rails by network order', () => {
			// Two native rails (neither is the ICP ck rail) → decided by LIQUIDIUM_NETWORK_ORDER.
			const btcOnEth = buildMarket({ chain: 'ETH' });

			expect(keys(orderLiquidiumRails([btcOnEth, nativeBtc]))).toEqual(['BTC-BTC', 'BTC-ETH']);
		});

		it('keeps assets outside the pool order last, in their received order and grouped', () => {
			const fooEth = buildMarket({ poolId: 'pool-foo', asset: 'FOO', chain: 'ETH' });
			const fooIcp = buildMarket({ poolId: 'pool-foo', asset: 'FOO', chain: 'ICP' });
			const barEth = buildMarket({ poolId: 'pool-bar', asset: 'BAR', chain: 'ETH' });

			expect(keys(orderLiquidiumRails([barEth, fooEth, nativeBtc, fooIcp, icp]))).toEqual([
				'BTC-BTC',
				'ICP-ICP',
				'BAR-ETH',
				'FOO-ETH',
				'FOO-ICP'
			]);
		});

		it('does not mutate the input array', () => {
			const markets = [icp, nativeBtc];
			orderLiquidiumRails(markets);

			expect(keys(markets)).toEqual(['ICP-ICP', 'BTC-BTC']);
		});

		it('handles an empty list', () => {
			expect(orderLiquidiumRails([])).toEqual([]);
		});

		it('orders position reserves the same way (generic over asset + chain)', () => {
			// Same sort drives the withdraw/repay pickers: reserve-shaped entries order by pool then
			// native rail first, identically to the markets above.
			const reserves = [
				{ poolId: 'pool-usdc', asset: 'USDC', chain: 'ICP' },
				{ poolId: 'pool-btc', asset: 'BTC', chain: 'ICP' },
				{ poolId: 'pool-btc', asset: 'BTC', chain: 'BTC' },
				{ poolId: 'pool-usdc', asset: 'USDC', chain: 'ETH' }
			];

			expect(orderLiquidiumRails(reserves).map(({ asset, chain }) => `${asset}-${chain}`)).toEqual([
				'BTC-BTC',
				'BTC-ICP',
				'USDC-ETH',
				'USDC-ICP'
			]);
		});
	});

	describe('liquidiumMaxSupplyApy', () => {
		it('returns the best APY across available pools, ignoring unavailable ones', () => {
			const markets = [
				mapLiquidiumMarket(buildPool({ id: 'a', estimatedLendingApy: 3n })),
				mapLiquidiumMarket(buildPool({ id: 'b', estimatedLendingApy: 7n })),
				mapLiquidiumMarket(buildPool({ id: 'c', estimatedLendingApy: 9n, frozen: true }))
			];

			expect(liquidiumMaxSupplyApy(markets)).toBeCloseTo(7);
		});

		it('returns 0 when there are no markets', () => {
			expect(liquidiumMaxSupplyApy([])).toBe(0);
		});
	});

	describe('liquidiumMinBorrowApy', () => {
		it('returns the lowest borrow APY across available pools, ignoring unavailable ones', () => {
			const markets = [
				mapLiquidiumMarket(buildPool({ id: 'a', estimatedBorrowingApy: 9n })),
				mapLiquidiumMarket(buildPool({ id: 'b', estimatedBorrowingApy: 4n })),
				mapLiquidiumMarket(buildPool({ id: 'c', estimatedBorrowingApy: 1n, frozen: true }))
			];

			expect(liquidiumMinBorrowApy(markets)).toBeCloseTo(4);
		});

		it('returns 0 when there are no markets', () => {
			expect(liquidiumMinBorrowApy([])).toBe(0);
		});
	});

	describe('liquidiumMaxLtv', () => {
		it('returns the highest maxLtv across available pools, ignoring unavailable ones', () => {
			const markets = [
				mapLiquidiumMarket(buildPool({ id: 'a', maxLtv: 5000n })),
				mapLiquidiumMarket(buildPool({ id: 'b', maxLtv: 7000n })),
				mapLiquidiumMarket(buildPool({ id: 'c', maxLtv: 9000n, frozen: true }))
			];

			expect(liquidiumMaxLtv(markets)).toBeCloseTo(0.7);
		});

		it('returns 0 when there are no markets', () => {
			expect(liquidiumMaxLtv([])).toBe(0);
		});
	});

	describe('liquidiumBorrowingPowerPotentialUsd', () => {
		it('adds idle-wallet potential to the already-available borrowing power', () => {
			expect(
				liquidiumBorrowingPowerPotentialUsd({
					availableBorrowsUsd: 1500,
					walletBalanceUsd: 10_000,
					maxLtv: 0.7
				})
			).toBeCloseTo(1500 + 10_000 * 0.7);
		});

		it('is just the wallet potential when there is no supplied collateral', () => {
			expect(
				liquidiumBorrowingPowerPotentialUsd({
					availableBorrowsUsd: 0,
					walletBalanceUsd: 2000,
					maxLtv: 0.5
				})
			).toBeCloseTo(1000);
		});

		it('floors a negative wallet balance at 0', () => {
			expect(
				liquidiumBorrowingPowerPotentialUsd({
					availableBorrowsUsd: 300,
					walletBalanceUsd: -50,
					maxLtv: 0.7
				})
			).toBe(300);
		});
	});

	describe('liquidiumHealthFactorPercent', () => {
		it('is (1 − LTV / liquidationThreshold) × 100', () => {
			// LTV 40%, liquidation threshold 80% → 50%.
			expect(
				liquidiumHealthFactorPercent({
					currentLtvBps: 4_000n,
					weightedLiquidationThresholdBps: 8_000n
				})
			).toBeCloseTo(50);
		});

		it('is 100 with no debt (LTV 0)', () => {
			expect(
				liquidiumHealthFactorPercent({
					currentLtvBps: ZERO,
					weightedLiquidationThresholdBps: 8_000n
				})
			).toBe(100);
		});

		it('is 100 when there are no positions (zero debt and zero threshold)', () => {
			expect(
				liquidiumHealthFactorPercent({ currentLtvBps: ZERO, weightedLiquidationThresholdBps: ZERO })
			).toBe(100);
		});

		it('is 0 when there is debt but no threshold (bad/edge payload)', () => {
			expect(
				liquidiumHealthFactorPercent({
					currentLtvBps: 4_000n,
					weightedLiquidationThresholdBps: ZERO
				})
			).toBe(0);
		});

		it('clamps to 0 at/above the liquidation threshold', () => {
			expect(
				liquidiumHealthFactorPercent({
					currentLtvBps: 8_000n,
					weightedLiquidationThresholdBps: 8_000n
				})
			).toBe(0);
		});
	});

	describe('liquidiumHealthLevel', () => {
		it.each([
			{ percent: 100, level: 'healthy' },
			{ percent: 50, level: 'healthy' },
			{ percent: 49.9, level: 'at-risk' },
			{ percent: 15, level: 'at-risk' },
			{ percent: 14.9, level: 'critical' },
			{ percent: 0, level: 'critical' }
		])('classifies $percent% as $level', ({ percent, level }) => {
			expect(liquidiumHealthLevel(percent)).toBe(level);
		});
	});

	describe('liquidiumOpeningDebtFactor', () => {
		it('is 1 when the pool charges no activation fee', () => {
			expect(liquidiumOpeningDebtFactor({})).toBe(1);
			expect(liquidiumOpeningDebtFactor({ activationFeePercent: 0 })).toBe(1);
		});

		it('adds the activation fee to each unit of principal', () => {
			expect(liquidiumOpeningDebtFactor({ activationFeePercent: 0.45 })).toBeCloseTo(1.0045);
		});
	});

	describe('liquidiumMaxBorrowBaseUnits', () => {
		const params = { availableBorrowsUsd: 100_000, price: 50_000, decimals: 8 };

		it('divides the borrowing power by the price without a fee', () => {
			expect(liquidiumMaxBorrowBaseUnits({ ...params, openingDebtFactor: 1 })).toBe(200_000_000n);
		});

		it('shrinks the principal so principal plus fee fits the borrowing power', () => {
			// 2 / 1.0045 = 1.991040318566… → rounded to 8 decimals.
			expect(liquidiumMaxBorrowBaseUnits({ ...params, openingDebtFactor: 1.0045 })).toBe(
				199_104_032n
			);
		});

		it('is zero without borrowing power or price', () => {
			expect(
				liquidiumMaxBorrowBaseUnits({ ...params, availableBorrowsUsd: 0, openingDebtFactor: 1 })
			).toBe(ZERO);
			expect(liquidiumMaxBorrowBaseUnits({ ...params, price: 0, openingDebtFactor: 1 })).toBe(ZERO);
		});
	});

	describe('liquidiumResultingLtvPercent', () => {
		it('is (totalDebt + newBorrow) / totalCollateral × 100', () => {
			expect(
				liquidiumResultingLtvPercent({
					totalDebtUsd: 0,
					newBorrowUsd: 20_000,
					totalCollateralUsd: 67_170
				})
			).toBeCloseTo(29.77, 1);
		});

		it('includes existing debt', () => {
			expect(
				liquidiumResultingLtvPercent({
					totalDebtUsd: 10_000,
					newBorrowUsd: 10_000,
					totalCollateralUsd: 100_000
				})
			).toBeCloseTo(20);
		});

		it('is 0 with no collateral', () => {
			expect(
				liquidiumResultingLtvPercent({ totalDebtUsd: 0, newBorrowUsd: 100, totalCollateralUsd: 0 })
			).toBe(0);
		});
	});

	describe('liquidiumProjectedHealthPercent', () => {
		it('returns the current health unchanged for a zero borrow', () => {
			expect(
				liquidiumProjectedHealthPercent({
					currentHealthPercent: 100,
					newBorrowUsd: 0,
					totalCollateralUsd: 67_170,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(100);
		});

		it('subtracts the marginal effect of the new debt (anchored on current health)', () => {
			// No debt (100%), borrow $20k against $67,170 collateral at 80% threshold:
			// 100 − (20000 / (67170 × 0.8)) × 100 ≈ 62.8%.
			expect(
				liquidiumProjectedHealthPercent({
					currentHealthPercent: 100,
					newBorrowUsd: 20_000,
					totalCollateralUsd: 67_170,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBeCloseTo(62.78, 1);
		});

		it('clamps to 0 when the borrow would exhaust the buffer', () => {
			expect(
				liquidiumProjectedHealthPercent({
					currentHealthPercent: 100,
					newBorrowUsd: 100_000,
					totalCollateralUsd: 67_170,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(0);
		});

		it('is 0 with no collateral or a zero threshold', () => {
			expect(
				liquidiumProjectedHealthPercent({
					currentHealthPercent: 100,
					newBorrowUsd: 0,
					totalCollateralUsd: 0,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(0);
			expect(
				liquidiumProjectedHealthPercent({
					currentHealthPercent: 100,
					newBorrowUsd: 0,
					totalCollateralUsd: 100,
					weightedLiquidationThresholdBps: 0
				})
			).toBe(0);
		});
	});

	describe('liquidiumFreeCollateralUsd', () => {
		it('returns the full collateral when there is no debt', () => {
			expect(
				liquidiumFreeCollateralUsd({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 0,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(100_000);
		});

		it('subtracts the collateral pledged to debt at the liquidation threshold', () => {
			// debt $20k at 0.8 → reserved 25k → free 75k.
			expect(
				liquidiumFreeCollateralUsd({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 20_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBeCloseTo(75_000, 5);
		});

		it('clamps to 0 and treats debt with a zero threshold as fully reserved', () => {
			expect(
				liquidiumFreeCollateralUsd({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 90_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(0);
			expect(
				liquidiumFreeCollateralUsd({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 10_000,
					weightedLiquidationThresholdBps: 0
				})
			).toBe(0);
		});
	});

	describe('liquidiumProjectedHealthAfterWithdrawPercent', () => {
		it('stays at 100 when there is no debt', () => {
			expect(
				liquidiumProjectedHealthAfterWithdrawPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 0,
					withdrawUsd: 50_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(100);
		});

		it('reproduces the current health for a zero withdraw', () => {
			// ltv 20k/100k = 0.2; health = (1 − 0.2/0.8)×100 = 75.
			expect(
				liquidiumProjectedHealthAfterWithdrawPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 20_000,
					withdrawUsd: 0,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBeCloseTo(75, 5);
		});

		it('lowers health as collateral is removed', () => {
			// remaining 50k; ltv 20k/50k = 0.4; health = (1 − 0.4/0.8)×100 = 50.
			expect(
				liquidiumProjectedHealthAfterWithdrawPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 20_000,
					withdrawUsd: 50_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBeCloseTo(50, 5);
		});

		it('is 0 when the withdraw removes all (or more than all) collateral', () => {
			expect(
				liquidiumProjectedHealthAfterWithdrawPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 20_000,
					withdrawUsd: 100_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(0);
		});
	});

	describe('liquidiumProjectedHealthAfterRepayPercent', () => {
		it('reproduces the current health for a zero repay', () => {
			// ltv 40k/100k = 0.4; health = (1 − 0.4/0.8)×100 = 50.
			expect(
				liquidiumProjectedHealthAfterRepayPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 40_000,
					repayUsd: 0,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBeCloseTo(50, 5);
		});

		it('improves health as debt is repaid', () => {
			// remaining 20k; ltv 20k/100k = 0.2; health = (1 − 0.2/0.8)×100 = 75.
			expect(
				liquidiumProjectedHealthAfterRepayPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 40_000,
					repayUsd: 20_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBeCloseTo(75, 5);
		});

		it('returns 100 when the debt is fully cleared', () => {
			expect(
				liquidiumProjectedHealthAfterRepayPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 40_000,
					repayUsd: 40_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(100);
		});

		it('returns 100 when repaying more than the outstanding debt', () => {
			expect(
				liquidiumProjectedHealthAfterRepayPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 40_000,
					repayUsd: 50_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(100);
		});

		it('is 0 when debt remains but there is no collateral or threshold', () => {
			expect(
				liquidiumProjectedHealthAfterRepayPercent({
					totalCollateralUsd: 0,
					totalDebtUsd: 40_000,
					repayUsd: 10_000,
					weightedLiquidationThresholdBps: 8_000
				})
			).toBe(0);
		});

		it('is 0 when debt remains but the liquidation threshold is zero', () => {
			expect(
				liquidiumProjectedHealthAfterRepayPercent({
					totalCollateralUsd: 100_000,
					totalDebtUsd: 40_000,
					repayUsd: 10_000,
					weightedLiquidationThresholdBps: 0
				})
			).toBe(0);
		});
	});

	describe('mapLiquidiumReserve', () => {
		it('maps a reserve to oisy units (USD numbers, base-unit amounts kept)', () => {
			const reserve: UserReserve = {
				position: buildPosition({ borrowed: 5_000n, borrowedDecimals: 6n }),
				pool: buildPool(),
				priceUsd: 60_000,
				suppliedUsd: 6_000_000n,
				borrowedUsd: 30_000n,
				usdDecimals: 2n
			};

			expect(mapLiquidiumReserve(reserve)).toEqual({
				poolId: 'pool-btc',
				asset: 'BTC',
				chain: 'BTC',
				supplyApy: expect.closeTo(5),
				borrowApy: expect.closeTo(9),
				deposited: 100_000_000n,
				depositedDecimals: 8,
				borrowed: 5_000n,
				borrowedDecimals: 6,
				debtInterest: ZERO,
				suppliedUsd: 60_000,
				borrowedUsd: expect.closeTo(300)
			});
		});

		it('shows the APYs, not the APRs', () => {
			const reserve: UserReserve = {
				position: buildPosition(),
				pool: buildPool({
					rateDecimals: 4n,
					lendingRate: 481n,
					estimatedLendingApy: 493n,
					borrowingRate: 800n,
					estimatedBorrowingApy: 833n
				}),
				priceUsd: 60_000,
				suppliedUsd: ZERO,
				borrowedUsd: ZERO,
				usdDecimals: 2n
			};

			const { supplyApy, borrowApy } = mapLiquidiumReserve(reserve);

			expect(supplyApy).toBeCloseTo(4.93);
			expect(borrowApy).toBeCloseTo(8.33);
		});

		it("takes the debt's USD value from the SDK as reported, without adding the interest", () => {
			const reserve: UserReserve = {
				position: buildPosition({ borrowed: 5_000n, borrowedDecimals: 6n, debtInterest: 1_000n }),
				pool: buildPool(),
				priceUsd: 60_000,
				suppliedUsd: ZERO,
				// Deliberately off `borrowed × priceUsd` (300) so the assertion shows the SDK's figure is
				// mapped as is rather than recomputed; `debtInterest` (0.001 × 60k = 60) is not added.
				borrowedUsd: 30_012n,
				usdDecimals: 2n
			};

			const { borrowedUsd, debtInterest } = mapLiquidiumReserve(reserve);

			expect(borrowedUsd).toBeCloseTo(300.12);
			expect(debtInterest).toBe(1_000n);
		});
	});

	describe('liquidiumNetInterestUsd', () => {
		const buildReserve = (overrides: Partial<LiquidiumReserve>): LiquidiumReserve => ({
			poolId: 'p',
			asset: 'BTC',
			chain: 'BTC',
			supplyApy: 0,
			borrowApy: 0,
			deposited: ZERO,
			depositedDecimals: 8,
			borrowed: ZERO,
			borrowedDecimals: 8,
			suppliedUsd: 0,
			borrowedUsd: 0,
			...overrides
		});

		const buildPortfolio = (reserves: LiquidiumReserve[]): LiquidiumPortfolio => ({
			reserves,
			totalSuppliedUsd: 0,
			totalBorrowedUsd: 0,
			netValueUsd: 0,
			availableBorrowsUsd: 0,
			weightedLiquidationThresholdBps: 8000,
			healthFactorPercent: 100
		});

		it('is 0 when there is no portfolio', () => {
			expect(liquidiumNetInterestUsd(null)).toBe(0);
		});

		it('is 0 when there are no reserves', () => {
			expect(liquidiumNetInterestUsd(buildPortfolio([]))).toBe(0);
		});

		it('sums supply yield net of borrow cost across reserves', () => {
			expect(
				liquidiumNetInterestUsd(
					buildPortfolio([
						buildReserve({ suppliedUsd: 1000, supplyApy: 5 }),
						buildReserve({ suppliedUsd: 2000, supplyApy: 3, borrowedUsd: 500, borrowApy: 8 })
					])
				)
			).toBeCloseTo((1000 * 5 + 2000 * 3 - 500 * 8) / 100);
		});
	});

	describe('liquidiumBorrowInterestUsd', () => {
		const buildReserve = (overrides: Partial<LiquidiumReserve>): LiquidiumReserve => ({
			poolId: 'p',
			asset: 'BTC',
			chain: 'BTC',
			supplyApy: 0,
			borrowApy: 0,
			deposited: ZERO,
			depositedDecimals: 8,
			borrowed: ZERO,
			borrowedDecimals: 8,
			suppliedUsd: 0,
			borrowedUsd: 0,
			...overrides
		});

		const buildPortfolio = (reserves: LiquidiumReserve[]): LiquidiumPortfolio => ({
			reserves,
			totalSuppliedUsd: 0,
			totalBorrowedUsd: 0,
			netValueUsd: 0,
			availableBorrowsUsd: 0,
			weightedLiquidationThresholdBps: 8000,
			healthFactorPercent: 100
		});

		it('is 0 when there is no portfolio', () => {
			expect(liquidiumBorrowInterestUsd(null)).toBe(0);
		});

		it('is 0 when there are no reserves', () => {
			expect(liquidiumBorrowInterestUsd(buildPortfolio([]))).toBe(0);
		});

		it('sums borrow cost across reserves, ignoring supplies', () => {
			expect(
				liquidiumBorrowInterestUsd(
					buildPortfolio([
						buildReserve({ suppliedUsd: 1000, supplyApy: 5 }),
						buildReserve({ borrowedUsd: 2000, borrowApy: 8 }),
						buildReserve({ borrowedUsd: 500, borrowApy: 10 })
					])
				)
			).toBeCloseTo((2000 * 8 + 500 * 10) / 100);
		});
	});

	describe('liquidiumSupplyInterestUsd', () => {
		const buildReserve = (overrides: Partial<LiquidiumReserve>): LiquidiumReserve => ({
			poolId: 'p',
			asset: 'BTC',
			chain: 'BTC',
			supplyApy: 0,
			borrowApy: 0,
			deposited: ZERO,
			depositedDecimals: 8,
			borrowed: ZERO,
			borrowedDecimals: 8,
			suppliedUsd: 0,
			borrowedUsd: 0,
			...overrides
		});

		const buildPortfolio = (reserves: LiquidiumReserve[]): LiquidiumPortfolio => ({
			reserves,
			totalSuppliedUsd: 0,
			totalBorrowedUsd: 0,
			netValueUsd: 0,
			availableBorrowsUsd: 0,
			weightedLiquidationThresholdBps: 8000,
			healthFactorPercent: 100
		});

		it('is 0 when there is no portfolio', () => {
			expect(liquidiumSupplyInterestUsd(null)).toBe(0);
		});

		it('is 0 when there are no reserves', () => {
			expect(liquidiumSupplyInterestUsd(buildPortfolio([]))).toBe(0);
		});

		it('sums supply earnings across reserves, ignoring borrows', () => {
			expect(
				liquidiumSupplyInterestUsd(
					buildPortfolio([
						buildReserve({ suppliedUsd: 1000, supplyApy: 5 }),
						buildReserve({ suppliedUsd: 2000, supplyApy: 3 }),
						buildReserve({ borrowedUsd: 500, borrowApy: 10 })
					])
				)
			).toBeCloseTo((1000 * 5 + 2000 * 3) / 100);
		});
	});

	describe('mapLiquidiumPortfolio', () => {
		it('maps summary aggregates and reserves', () => {
			const summary: UserPositionSummary = {
				totalCollateralUsd: 10_000n,
				totalDebtUsd: 4_000n,
				availableBorrowsUsd: 2_000n,
				netWorthUsd: 6_000n,
				usdDecimals: 2n,
				currentLtvBps: 4_000n,
				weightedMaxLtvBps: 6_000n,
				weightedLiquidationThresholdBps: 8_000n,
				healthFactor: scaledHealth(60n),
				healthFactorDecimals: HEALTH_FACTOR_DECIMALS
			};

			const portfolio = mapLiquidiumPortfolio({
				reserves: [
					{
						position: buildPosition(),
						pool: buildPool(),
						priceUsd: 60_000,
						suppliedUsd: 6_000_000n,
						borrowedUsd: ZERO,
						usdDecimals: 2n
					}
				],
				summary
			});

			expect(portfolio.totalSuppliedUsd).toBe(100);
			expect(portfolio.totalBorrowedUsd).toBe(40);
			expect(portfolio.netValueUsd).toBe(60);
			expect(portfolio.availableBorrowsUsd).toBe(20);
			// Health is derived from the bps fields: (1 − 4000/8000) × 100 = 50%.
			expect(portfolio.healthFactorPercent).toBeCloseTo(50);
			expect(portfolio.reserves).toHaveLength(1);
		});
	});

	describe('liquidiumMarketToken', () => {
		it('resolves native BTC on the BTC chain', () => {
			expect(liquidiumMarketToken({ chain: 'BTC', asset: 'BTC', tokens: [] })).toBe(
				BTC_MAINNET_TOKEN
			);
		});

		it('resolves ERC-20 stablecoins on the ETH chain', () => {
			expect(liquidiumMarketToken({ chain: 'ETH', asset: 'USDC', tokens: [] })).toBe(USDC_TOKEN);
			expect(liquidiumMarketToken({ chain: 'ETH', asset: 'USDT', tokens: [] })).toBe(USDT_TOKEN);
		});

		it('resolves native ICP on the ICP chain', () => {
			expect(liquidiumMarketToken({ chain: 'ICP', asset: 'ICP', tokens: [] })).toBe(ICP_TOKEN);
		});

		it('does not collapse a ck asset onto its native/ERC token — needs the twin from the list', () => {
			// The same symbol on the ICP chain is a ck twin, never the native BTC / ERC-20 token; with
			// no twin in the list it resolves to nothing rather than the wrong (native/ERC) token.
			expect(liquidiumMarketToken({ chain: 'ICP', asset: 'BTC', tokens: [] })).toBeUndefined();
			expect(liquidiumMarketToken({ chain: 'ICP', asset: 'USDC', tokens: [] })).toBeUndefined();
			expect(liquidiumMarketToken({ chain: 'ICP', asset: 'ETH', tokens: [] })).toBeUndefined();
		});

		it('resolves native ETH on the ETH chain', () => {
			expect(liquidiumMarketToken({ chain: 'ETH', asset: 'ETH', tokens: [] })).toBe(ETHEREUM_TOKEN);
		});

		it('returns undefined for an unsupported (chain, asset) pair', () => {
			expect(liquidiumMarketToken({ chain: 'BTC', asset: 'USDC', tokens: [] })).toBeUndefined();
			expect(liquidiumMarketToken({ chain: 'SOL', asset: 'USDC', tokens: [] })).toBeUndefined();
		});

		it('resolves native SOL on the SOL chain, which a SOL position carries', () => {
			expect(liquidiumMarketToken({ chain: 'SOL', asset: 'SOL', tokens: [] })).toBe(SOLANA_TOKEN);
		});

		it('resolves ckSOL on the ICP chain from its twin in the list', () => {
			expect(liquidiumMarketToken({ chain: 'ICP', asset: 'SOL', tokens: [ckSolToken] })).toBe(
				ckSolToken
			);
			expect(liquidiumMarketToken({ chain: 'ICP', asset: 'SOL', tokens: [] })).toBeUndefined();
		});
	});

	describe('liquidiumEnabledRailToken', () => {
		const ckBtcToken = {
			...mockValidIcCkToken,
			id: parseTokenId('ckBTC'),
			symbol: 'ckBTC',
			network: ICP_TOKEN.network
		} as Token;

		it('resolves a native rail whose token is enabled', () => {
			expect(
				liquidiumEnabledRailToken({
					chain: 'BTC',
					asset: 'BTC',
					enabledTokens: [BTC_MAINNET_TOKEN]
				})
			).toBe(BTC_MAINNET_TOKEN);
		});

		it('resolves the ckETH rail from the enabled twin', () => {
			const ckEthToken = {
				...mockValidIcCkToken,
				id: parseTokenId('ckETH'),
				symbol: 'ckETH',
				network: ICP_TOKEN.network
			} as Token;

			expect(
				liquidiumEnabledRailToken({ chain: 'ICP', asset: 'ETH', enabledTokens: [ckEthToken] })
			).toBe(ckEthToken);
		});

		it('resolves a ck rail from the enabled twin', () => {
			expect(
				liquidiumEnabledRailToken({ chain: 'ICP', asset: 'BTC', enabledTokens: [ckBtcToken] })
			).toBe(ckBtcToken);
		});

		it('resolves the ICP rail from the enabled list', () => {
			// In the app ICP is always in that list: it is not toggleable, so `filterEnabledTokens`
			// always keeps it and the ICP network cannot be switched off.
			expect(
				liquidiumEnabledRailToken({ chain: 'ICP', asset: 'ICP', enabledTokens: [ICP_TOKEN] })
			).toBe(ICP_TOKEN);
		});

		it('rejects the rails that `liquidiumMarketToken` resolves statically', () => {
			// The whole point of the id check: these come back from env config whatever list is passed,
			// so membership is the only thing that can rule them out. Uniform — ICP included.
			expect(
				liquidiumEnabledRailToken({ chain: 'BTC', asset: 'BTC', enabledTokens: [] })
			).toBeUndefined();
			expect(
				liquidiumEnabledRailToken({ chain: 'ETH', asset: 'USDC', enabledTokens: [] })
			).toBeUndefined();
			expect(
				liquidiumEnabledRailToken({ chain: 'ETH', asset: 'USDT', enabledTokens: [] })
			).toBeUndefined();
			expect(
				liquidiumEnabledRailToken({ chain: 'ICP', asset: 'ICP', enabledTokens: [] })
			).toBeUndefined();
		});

		it('rejects a ck rail whose twin is not enabled', () => {
			expect(
				liquidiumEnabledRailToken({
					chain: 'ICP',
					asset: 'BTC',
					enabledTokens: [BTC_MAINNET_TOKEN]
				})
			).toBeUndefined();
		});

		it('rejects an unsupported (chain, asset) pair', () => {
			expect(
				liquidiumEnabledRailToken({
					chain: 'SOL',
					asset: 'SOL',
					enabledTokens: [BTC_MAINNET_TOKEN]
				})
			).toBeUndefined();
		});

		it('resolves the ckSOL rail from the enabled twin when SOL is supported', () => {
			withSol();

			expect(
				liquidiumEnabledRailToken({ chain: 'ICP', asset: 'SOL', enabledTokens: [ckSolToken] })
			).toBe(ckSolToken);
		});

		it('rejects the ckSOL rail without ckSOL in the build', () => {
			expect(
				liquidiumEnabledRailToken({ chain: 'ICP', asset: 'SOL', enabledTokens: [ckSolToken] })
			).toBeUndefined();
		});

		it('resolves the native SOL rail when SOL is supported and Solana enabled', () => {
			withSol();

			expect(
				liquidiumEnabledRailToken({ chain: 'SOL', asset: 'SOL', enabledTokens: [SOLANA_TOKEN] })
			).toBe(SOLANA_TOKEN);
		});

		it('rejects the native SOL rail with Solana disabled', () => {
			withSol();

			expect(
				liquidiumEnabledRailToken({ chain: 'SOL', asset: 'SOL', enabledTokens: [ckSolToken] })
			).toBeUndefined();
		});
	});

	describe('liquidiumHeldSupplyMarket', () => {
		const ckUsdtToken = {
			...mockValidIcCkToken,
			id: parseTokenId('ckUSDT'),
			symbol: 'ckUSDT',
			decimals: 6,
			network: ICP_TOKEN.network
		} as Token;

		const usdtMarket = (chain: string): LiquidiumMarket => ({
			poolId: 'pool-usdt',
			asset: 'USDT',
			chain,
			supplyApy: 6.5,
			borrowApy: 9,
			frozen: false,
			available: true
		});

		const btcMarket: LiquidiumMarket = { ...usdtMarket('BTC'), poolId: 'pool-btc', asset: 'BTC' };

		const markets = [usdtMarket('ETH'), usdtMarket('ICP'), btcMarket];

		const balances = ({ usdt, ckUsdt }: { usdt?: bigint; ckUsdt?: bigint }) => ({
			...(nonNullish(usdt) ? { [USDT_TOKEN.id]: { data: usdt, certified: true } } : {}),
			...(nonNullish(ckUsdt) ? { [ckUsdtToken.id]: { data: ckUsdt, certified: true } } : {}),
			[BTC_MAINNET_TOKEN.id]: { data: 100_000_000_000n, certified: true }
		});

		const enabledTokens = [USDT_TOKEN, ckUsdtToken, BTC_MAINNET_TOKEN];

		it('picks the network where the user holds the most of the asset', () => {
			expect(
				liquidiumHeldSupplyMarket({
					markets,
					asset: 'USDT',
					enabledTokens,
					balances: balances({ usdt: 1_000_000n, ckUsdt: 2_000_000n })
				})
			).toEqual(usdtMarket('ICP'));

			expect(
				liquidiumHeldSupplyMarket({
					markets,
					asset: 'USDT',
					enabledTokens,
					balances: balances({ usdt: 3_000_000n, ckUsdt: 2_000_000n })
				})
			).toEqual(usdtMarket('ETH'));
		});

		it('ignores a network whose token is not enabled', () => {
			expect(
				liquidiumHeldSupplyMarket({
					markets,
					asset: 'USDT',
					enabledTokens: [USDT_TOKEN],
					balances: balances({ usdt: 1_000_000n, ckUsdt: 2_000_000n })
				})
			).toEqual(usdtMarket('ETH'));
		});

		it('returns undefined when the user holds none of the asset', () => {
			expect(
				liquidiumHeldSupplyMarket({
					markets,
					asset: 'USDT',
					enabledTokens,
					balances: balances({ usdt: ZERO })
				})
			).toBeUndefined();

			expect(
				liquidiumHeldSupplyMarket({ markets, asset: 'USDT', enabledTokens, balances: undefined })
			).toBeUndefined();
		});
	});

	describe('liquidiumTopRateId', () => {
		it("names a pool's top rate after the provider and the pool", () => {
			expect(liquidiumTopRateId('pool-usdt')).toBe('liquidium-pool-usdt');
		});
	});

	describe('liquidiumTopRateSupplyMarket', () => {
		const pool = ({ poolId, chain }: { poolId: string; chain: string }): LiquidiumMarket => ({
			poolId,
			asset: 'USDT',
			chain,
			supplyApy: 6.5,
			borrowApy: 9,
			frozen: false,
			available: true
		});

		// Two pools of the same asset, on the same networks.
		const markets = [
			pool({ poolId: 'pool-a', chain: 'ETH' }),
			pool({ poolId: 'pool-b', chain: 'ETH' }),
			pool({ poolId: 'pool-b', chain: 'ICP' })
		];

		const held = { [USDT_TOKEN.id]: { data: 1_000_000n, certified: true } };

		it("opens the rate's own pool on the network where the user holds its asset", () => {
			expect(
				liquidiumTopRateSupplyMarket({
					markets,
					topRateId: liquidiumTopRateId('pool-b'),
					asset: 'USDT',
					enabledTokens: [USDT_TOKEN],
					balances: held
				})
			).toEqual(pool({ poolId: 'pool-b', chain: 'ETH' }));
		});

		it("opens the pool's first enabled network when the user holds none of its asset", () => {
			const ckUsdtToken = {
				...mockValidIcCkToken,
				id: parseTokenId('ckUSDT'),
				symbol: 'ckUSDT',
				decimals: 6,
				network: ICP_TOKEN.network
			} as Token;

			// Ethereum is off: the pool's first network can't be supplied from, its ICP one can.
			expect(
				liquidiumTopRateSupplyMarket({
					markets,
					topRateId: liquidiumTopRateId('pool-b'),
					asset: 'USDT',
					enabledTokens: [ckUsdtToken],
					balances: undefined
				})
			).toEqual(pool({ poolId: 'pool-b', chain: 'ICP' }));
		});

		it("opens no network when none of the pool's networks is enabled", () => {
			expect(
				liquidiumTopRateSupplyMarket({
					markets,
					topRateId: liquidiumTopRateId('pool-b'),
					asset: 'USDT',
					enabledTokens: [],
					balances: undefined
				})
			).toBeUndefined();
		});

		it('opens nothing for a pool without supply markets', () => {
			expect(
				liquidiumTopRateSupplyMarket({
					markets,
					topRateId: liquidiumTopRateId('pool-c'),
					asset: 'USDT',
					enabledTokens: [USDT_TOKEN],
					balances: held
				})
			).toBeUndefined();
		});
	});

	describe('encodeLiquidiumInflowSubaccount', () => {
		it.each([
			{ kind: 'a supply', purpose: 1, expected: mockLiquidiumSupplySubaccount },
			{ kind: 'a repayment', purpose: 2, expected: mockLiquidiumRepaySubaccount }
		])('should lay out the subaccount of $kind to the profile', ({ purpose, expected }) => {
			expect(
				encodeLiquidiumInflowSubaccount({ purpose, profileId: mockLiquidiumProfileId })
			).toEqual(expected);
		});

		it('should lay out no subaccount for a principal that does not fit', () => {
			expect(
				encodeLiquidiumInflowSubaccount({
					purpose: 1,
					profileId: Principal.fromUint8Array(new Uint8Array(30))
				})
			).toBeUndefined();
		});
	});

	describe('isLiquidiumInflowSubaccount', () => {
		const withByte = ({ index, value }: { index: number; value: number }): Uint8Array => {
			const subaccount = Uint8Array.from(mockLiquidiumSupplySubaccount);

			subaccount[index] = value;

			return subaccount;
		};

		it.each([
			{ purpose: 'a supply', subaccount: mockLiquidiumSupplySubaccount },
			{ purpose: 'a repayment', subaccount: mockLiquidiumRepaySubaccount }
		])('should recognise the subaccount of $purpose to the profile', ({ subaccount }) => {
			expect(
				isLiquidiumInflowSubaccount({ subaccount, profileId: mockLiquidiumProfileId })
			).toBeTruthy();
		});

		it('should not recognise the subaccount of another profile', () => {
			expect(
				isLiquidiumInflowSubaccount({
					subaccount: mockLiquidiumSupplySubaccount,
					profileId: Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai')
				})
			).toBeFalsy();
		});

		it.each([
			{ kind: 'another purpose', subaccount: withByte({ index: 0, value: 3 }) },
			{
				kind: 'a byte between the purpose and the length',
				subaccount: withByte({ index: 1, value: 1 })
			},
			{ kind: 'another length', subaccount: withByte({ index: 2, value: 16 }) },
			{ kind: 'a byte after the principal', subaccount: withByte({ index: 31, value: 1 }) },
			{ kind: 'the default subaccount', subaccount: new Uint8Array(32) }
		])('should not recognise a subaccount with $kind', ({ subaccount }) => {
			expect(
				isLiquidiumInflowSubaccount({ subaccount, profileId: mockLiquidiumProfileId })
			).toBeFalsy();
		});
	});
});
