import type { TokenId } from '$declarations/backend/backend.did';
import { LIQUIDIUM_SOL_ENABLED } from '$env/liquidium';
import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { CKSOL_IC_DATA } from '$env/tokens/tokens-icrc/tokens.icrc.ck.sol.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import {
	LIQUIDIUM_ASSET_LEDGER_CANISTER_IDS,
	LIQUIDIUM_HEALTH_AT_RISK_PERCENT,
	LIQUIDIUM_HEALTH_CRITICAL_PERCENT,
	LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES,
	LIQUIDIUM_NETWORK_ORDER,
	LIQUIDIUM_POOL_ORDER,
	LIQUIDIUM_PROVIDER_ID,
	LIQUIDIUM_SUPPORTED_ASSETS,
	type LiquidiumHealthLevel
} from '$lib/constants/liquidium.constants';
import type { BalancesData } from '$lib/stores/balances.store';
import type { CertifiedStoreData } from '$lib/stores/certified.store';
import type { LiquidiumMarket, LiquidiumPortfolio, LiquidiumReserve } from '$lib/types/liquidium';
import type { Token } from '$lib/types/token';
import { parseToken } from '$lib/utils/parse.utils';
import { findTwinToken } from '$lib/utils/token.utils';
import { assertNonNullish, isNullish, nonNullish, uint8ArrayToHexString } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import {
	Chain,
	isAssetIdentifier,
	type Pool,
	type UserPositionSummary,
	type UserReserve
} from '@liquidium/client';

// Backend `TokenId` for a Liquidium AUT record — the ck-asset ledger backing the asset.
export const liquidiumAssetTokenId = (asset: string): TokenId => {
	const ledgerCanisterId = LIQUIDIUM_ASSET_LEDGER_CANISTER_IDS[asset];

	assertNonNullish(ledgerCanisterId, `No ICRC ledger configured for Liquidium asset ${asset}`);

	return { Icrc: Principal.fromText(ledgerCanisterId) };
};

// Display token (logo/label) for a Liquidium market/reserve. Keyed by (chain, asset)
// because the same symbol maps to a different oisy token per chain: native BTC vs
// ckBTC, ERC-20 USDC/USDT vs their ck twins. ICP-chain ck assets resolve from the
// runtime token list via their twin symbol; native/ERC assets and ICP are static.
export const liquidiumMarketToken = ({
	chain,
	asset,
	tokens
}: {
	chain: string;
	asset: string;
	tokens: Token[];
}): Token | undefined => {
	if (chain === 'ICP') {
		switch (asset) {
			case 'ICP':
				return ICP_TOKEN;
			case 'BTC':
				return findTwinToken({ tokenToPair: BTC_MAINNET_TOKEN, tokens });
			case 'ETH':
				return findTwinToken({ tokenToPair: ETHEREUM_TOKEN, tokens });
			case 'USDC':
				return findTwinToken({ tokenToPair: USDC_TOKEN, tokens });
			case 'USDT':
				return findTwinToken({ tokenToPair: USDT_TOKEN, tokens });
			case 'SOL':
				return findTwinToken({ tokenToPair: SOLANA_TOKEN, tokens });
			default:
				return undefined;
		}
	}

	if (chain === 'BTC' && asset === 'BTC') {
		return BTC_MAINNET_TOKEN;
	}

	// A SOL position carries its pool's chain, `SOL`, whichever rail funded it.
	if (chain === 'SOL' && asset === 'SOL') {
		return SOLANA_TOKEN;
	}

	if (chain === 'ETH') {
		switch (asset) {
			case 'ETH':
				return ETHEREUM_TOKEN;
			case 'USDC':
				return USDC_TOKEN;
			case 'USDT':
				return USDT_TOKEN;
			default:
				return undefined;
		}
	}

	return undefined;
};

// Display token for a rail the user can actually transact on, for the modal pickers. A rail OISY
// doesn't transact on gets none, even when its token resolves for display.
export const liquidiumEnabledRailToken = ({
	chain,
	asset,
	enabledTokens
}: {
	chain: string;
	asset: string;
	enabledTokens: Token[];
}): Token | undefined => {
	if (!liquidiumSupportedRails(asset).includes(chain)) {
		return undefined;
	}

	const token = liquidiumMarketToken({ chain, asset, tokens: enabledTokens });

	return nonNullish(token) && enabledTokens.some(({ id }) => id === token.id) ? token : undefined;
};

// The id of a Liquidium pool's top rate in `earningTopRates`.
export const liquidiumTopRateId = (poolId: string): string => `${LIQUIDIUM_PROVIDER_ID}-${poolId}`;

// The supply market of `asset` on the network where the user holds the most of it, among the tokens
// they enabled; undefined when they hold none of it on any network.
export const liquidiumHeldSupplyMarket = ({
	markets,
	asset,
	enabledTokens,
	balances
}: {
	markets: LiquidiumMarket[];
	asset: string;
	enabledTokens: Token[];
	balances: CertifiedStoreData<BalancesData>;
}): LiquidiumMarket | undefined => {
	const held = markets.reduce<{ market: LiquidiumMarket; amount: number } | undefined>(
		(acc, market) => {
			if (market.asset !== asset) {
				return acc;
			}

			const token = liquidiumEnabledRailToken({
				chain: market.chain,
				asset: market.asset,
				enabledTokens
			});
			const balance = nonNullish(token) ? balances?.[token.id]?.data : undefined;

			if (isNullish(token) || isNullish(balance) || balance <= ZERO) {
				return acc;
			}

			// Rails of one asset can differ in decimals, so compare whole tokens.
			const amount = Number(balance) / 10 ** token.decimals;

			return isNullish(acc) || amount > acc.amount ? { market, amount } : acc;
		},
		undefined
	);

	return held?.market;
};

// The supply market a Liquidium top rate opens: in the rate's own pool, on the network where the user
// holds the most of its asset, or on the pool's first network the user enabled when they hold none.
// Undefined when they enabled none, so the supply dialog opens on its token picker: a rail whose
// network is off can't be supplied from.
export const liquidiumTopRateSupplyMarket = ({
	markets,
	topRateId,
	asset,
	enabledTokens,
	balances
}: {
	markets: LiquidiumMarket[];
	topRateId: string;
	asset: string;
	enabledTokens: Token[];
	balances: CertifiedStoreData<BalancesData>;
}): LiquidiumMarket | undefined => {
	const poolMarkets = markets.filter(({ poolId }) => liquidiumTopRateId(poolId) === topRateId);

	return (
		liquidiumHeldSupplyMarket({ markets: poolMarkets, asset, enabledTokens, balances }) ??
		poolMarkets.find(({ chain }) =>
			nonNullish(liquidiumEnabledRailToken({ chain, asset, enabledTokens }))
		)
	);
};

// Scaled protocol rate → percentage.
const rateToPercent = ({ rate, rateDecimals }: { rate: bigint; rateDecimals: bigint }): number =>
	(Number(rate) / 10 ** Number(rateDecimals)) * 100;

const scaledUsdToNumber = ({ value, decimals }: { value: bigint; decimals: bigint }): number =>
	Number(value) / 10 ** Number(decimals);

// Buffer-remaining health %: (1 − LTV / liquidationThreshold) × 100, clamped. From the
// bps fields, not the raw `healthFactor`, which is `null` without debt and measures distance
// to liquidation as a ratio rather than the remaining buffer this percentage shows.
export const liquidiumHealthFactorPercent = ({
	currentLtvBps,
	weightedLiquidationThresholdBps
}: {
	currentLtvBps: bigint;
	weightedLiquidationThresholdBps: bigint;
}): number => {
	const threshold = Number(weightedLiquidationThresholdBps);

	if (threshold <= 0) {
		// No threshold to compute against: healthy only when there's also no debt. Debt with a
		// missing/zero threshold is a bad/edge payload — surface it as fully at-risk rather than
		// masking it as a healthy 100%.
		return currentLtvBps > ZERO ? 0 : 100;
	}

	return Math.min(100, Math.max(0, (1 - Number(currentLtvBps) / threshold) * 100));
};

export const liquidiumHealthLevel = (healthFactorPercent: number): LiquidiumHealthLevel =>
	healthFactorPercent >= LIQUIDIUM_HEALTH_AT_RISK_PERCENT
		? 'healthy'
		: healthFactorPercent >= LIQUIDIUM_HEALTH_CRITICAL_PERCENT
			? 'at-risk'
			: 'critical';

// Opening debt per unit of borrowed principal: the protocol adds the pool's activation fee to
// the debt (SDK `getOpeningDebt`), so every cap / LTV / health check must scale by this.
export const liquidiumOpeningDebtFactor = ({
	activationFeePercent
}: Pick<LiquidiumMarket, 'activationFeePercent'>): number => 1 + (activationFeePercent ?? 0) / 100;

// Largest principal whose opening debt fits the borrowing power. Rounded to the token's
// decimals; LIQUIDIUM_BORROWING_POWER_TOLERANCE absorbs the rounding in the cap checks.
export const liquidiumMaxBorrowBaseUnits = ({
	availableBorrowsUsd,
	price,
	openingDebtFactor,
	decimals
}: {
	availableBorrowsUsd: number;
	price: number;
	openingDebtFactor: number;
	decimals: number;
}): bigint =>
	availableBorrowsUsd > 0 && price > 0 && openingDebtFactor > 0
		? parseToken({
				value: (availableBorrowsUsd / (price * openingDebtFactor)).toFixed(decimals),
				unitName: decimals
			})
		: ZERO;

// Borrow preview math (aggregate — see the FE plan "Borrow milestone").
export const liquidiumResultingLtvPercent = ({
	totalDebtUsd,
	newBorrowUsd,
	totalCollateralUsd
}: {
	totalDebtUsd: number;
	newBorrowUsd: number;
	totalCollateralUsd: number;
}): number =>
	totalCollateralUsd > 0 ? ((totalDebtUsd + newBorrowUsd) / totalCollateralUsd) * 100 : 0;

// Projected health: current health minus the new debt's marginal effect
// (− newBorrowUsd / (collateral × liquidationThreshold)), clamped [0, 100].
export const liquidiumProjectedHealthPercent = ({
	currentHealthPercent,
	newBorrowUsd,
	totalCollateralUsd,
	weightedLiquidationThresholdBps
}: {
	currentHealthPercent: number;
	newBorrowUsd: number;
	totalCollateralUsd: number;
	weightedLiquidationThresholdBps: number;
}): number => {
	const thresholdRatio = weightedLiquidationThresholdBps / 10_000;

	if (totalCollateralUsd <= 0 || thresholdRatio <= 0) {
		return 0;
	}

	const marginalPercent = (newBorrowUsd / (totalCollateralUsd * thresholdRatio)) * 100;

	return Math.min(100, Math.max(0, currentHealthPercent - marginalPercent));
};

// Free collateral USD: max(0, collateral − debt / threshold); full collateral when no debt.
// Open debt with a zero threshold (edge payload) → fully reserved.
export const liquidiumFreeCollateralUsd = ({
	totalCollateralUsd,
	totalDebtUsd,
	weightedLiquidationThresholdBps
}: {
	totalCollateralUsd: number;
	totalDebtUsd: number;
	weightedLiquidationThresholdBps: number;
}): number => {
	if (totalDebtUsd <= 0) {
		return Math.max(0, totalCollateralUsd);
	}

	const thresholdRatio = weightedLiquidationThresholdBps / 10_000;

	if (thresholdRatio <= 0) {
		return 0;
	}

	return Math.max(0, totalCollateralUsd - totalDebtUsd / thresholdRatio);
};

// Projected health after removing `withdrawUsd` of collateral: (1 − ltv / threshold) × 100,
// clamped. Threshold held constant (v1 approximation; canister is the final gate).
export const liquidiumProjectedHealthAfterWithdrawPercent = ({
	totalCollateralUsd,
	totalDebtUsd,
	withdrawUsd,
	weightedLiquidationThresholdBps
}: {
	totalCollateralUsd: number;
	totalDebtUsd: number;
	withdrawUsd: number;
	weightedLiquidationThresholdBps: number;
}): number => {
	if (totalDebtUsd <= 0) {
		return 100;
	}

	const remainingCollateralUsd = totalCollateralUsd - withdrawUsd;
	const thresholdRatio = weightedLiquidationThresholdBps / 10_000;

	if (remainingCollateralUsd <= 0 || thresholdRatio <= 0) {
		return 0;
	}

	const resultingLtv = totalDebtUsd / remainingCollateralUsd;

	return Math.min(100, Math.max(0, (1 - resultingLtv / thresholdRatio) * 100));
};

// Projected health after repaying `repayUsd` of debt: (1 − ltv / threshold) × 100,
// clamped. Repaying only reduces debt, so health moves toward 100% (fully cleared → 100%).
// Threshold held constant (v1 approximation, conservative for repay; canister is the final gate).
export const liquidiumProjectedHealthAfterRepayPercent = ({
	totalCollateralUsd,
	totalDebtUsd,
	repayUsd,
	weightedLiquidationThresholdBps
}: {
	totalCollateralUsd: number;
	totalDebtUsd: number;
	repayUsd: number;
	weightedLiquidationThresholdBps: number;
}): number => {
	const remainingDebtUsd = Math.max(0, totalDebtUsd - repayUsd);

	if (remainingDebtUsd <= 0) {
		return 100;
	}

	const thresholdRatio = weightedLiquidationThresholdBps / 10_000;

	if (totalCollateralUsd <= 0 || thresholdRatio <= 0) {
		return 0;
	}

	const resultingLtv = remainingDebtUsd / totalCollateralUsd;

	return Math.min(100, Math.max(0, (1 - resultingLtv / thresholdRatio) * 100));
};

const isUnderSupplyCap = ({ totalSupply, supplyCap }: Pool): boolean =>
	isNullish(supplyCap) || totalSupply < supplyCap;

export const mapLiquidiumMarket = (pool: Pool): LiquidiumMarket => ({
	poolId: pool.id,
	asset: pool.asset,
	chain: pool.chain,
	// The SDK's estimated APYs, compounded as the protocol does. The pool's `lendingRate` and
	// `borrowingRate` are APRs, and the rates show as APY next to Harvest's compounded APYs.
	supplyApy: rateToPercent({ rate: pool.estimatedLendingApy, rateDecimals: pool.rateDecimals }),
	borrowApy: rateToPercent({ rate: pool.estimatedBorrowingApy, rateDecimals: pool.rateDecimals }),
	// pool.maxLtv is basis points (the SDK uses it directly as `maxAllowedLtvBps`), not the
	// rate scale — convert to a 0–1 ratio.
	maxLtv: Number(pool.maxLtv) / 10_000,
	// Also basis points: the SDK adds `amount × activationFee / 10_000` to the opening debt.
	activationFeePercent: Number(pool.activationFee) / 100,
	frozen: pool.frozen,
	available: !pool.frozen && isUnderSupplyCap(pool)
});

// Transfer rails a pool asset supports: its native/ERC chain plus the ICP (ck-ledger)
// rail where the protocol offers one. A single lending pool is shared across rails (e.g.
// ETH/USDC and ICP/ckUSDC settle in the same USDC pool), so this is a per-asset transfer
// choice, not separate pools. Derived from the SDK's own identifier guard so it stays
// correct if the protocol adds pairs; none for an unsupported asset.
export const liquidiumSupportedRails = (asset: string): string[] =>
	isLiquidiumAssetSupported(asset)
		? Object.values(Chain).filter((chain) => isAssetIdentifier({ chain, asset }))
		: [];

// SOL needs ckSOL in the build as well as its flag: ckSOL exists on staging, beta and production
// only, and `CKSOL_ENABLED` can remove it. Read at call time, so specs can switch it.
const isLiquidiumAssetSupported = (asset: string): boolean =>
	LIQUIDIUM_SUPPORTED_ASSETS.includes(asset) ||
	(asset === 'SOL' && LIQUIDIUM_SOL_ENABLED && nonNullish(CKSOL_IC_DATA));

// Expands one pool into a market per supported transfer rail (`market.chain` is the rail,
// not the pool's backing chain). Both rails of an asset carry identical pool economics
// (APY / LTV / availability) and share `poolId`; they differ only by transfer chain, which
// drives the display token, the supply/repay transfer rail and the borrow/withdraw
// delivery chain. Holdings stay per-pool — this expansion is for the market/entry surface only.
export const mapLiquidiumMarketRails = (pool: Pool): LiquidiumMarket[] => {
	const base = mapLiquidiumMarket(pool);

	return liquidiumSupportedRails(pool.asset).map((chain) => ({ ...base, chain }));
};

// The ck (non-native) rail is the ICP-chain rail of a non-ICP asset; every other rail is native.
const isNativeRail = ({ chain, asset }: { chain: string; asset: string }): boolean =>
	chain !== 'ICP' || asset === 'ICP';

// Stable display order for a list of Liquidium rail entries (markets or position reserves),
// layered on the order Liquidium returns:
//  1. pool, by asset, per LIQUIDIUM_POOL_ORDER — unlisted assets keep their received order, last;
//  2. native rail before the ck rail within a pool (BTC before ckBTC, USDC before ckUSDC);
//  3. transfer-network order (LIQUIDIUM_NETWORK_ORDER) as the final tiebreaker.
// Entries that tie on every key keep their received order (Array.sort is stable). Shared by the
// Markets list and the withdraw/repay pickers so positions and markets order identically.
export const orderLiquidiumRails = <T extends { asset: string; chain: string }>(
	entries: T[]
): T[] => {
	// Unlisted assets rank after the listed ones, keeping their first-seen (received) order so
	// each pool's rails stay grouped.
	const receivedAssets = [...new Set(entries.map(({ asset }) => asset))];

	const poolRank = (asset: string): number => {
		const known = LIQUIDIUM_POOL_ORDER.indexOf(asset);
		return known >= 0 ? known : LIQUIDIUM_POOL_ORDER.length + receivedAssets.indexOf(asset);
	};

	const networkRank = (chain: string): number => {
		const known = LIQUIDIUM_NETWORK_ORDER.indexOf(chain);
		return known >= 0 ? known : LIQUIDIUM_NETWORK_ORDER.length;
	};

	return [...entries].sort(
		(a, b) =>
			poolRank(a.asset) - poolRank(b.asset) ||
			Number(isNativeRail(b)) - Number(isNativeRail(a)) ||
			networkRank(a.chain) - networkRank(b.chain)
	);
};

export const mapLiquidiumReserve = ({
	position,
	pool,
	suppliedUsd,
	borrowedUsd,
	usdDecimals
}: UserReserve): LiquidiumReserve => ({
	poolId: position.poolId,
	asset: position.asset,
	chain: pool.chain,
	// APYs, not APRs, as in `mapLiquidiumMarket`.
	supplyApy: rateToPercent({ rate: pool.estimatedLendingApy, rateDecimals: pool.rateDecimals }),
	borrowApy: rateToPercent({ rate: pool.estimatedBorrowingApy, rateDecimals: pool.rateDecimals }),
	deposited: position.deposited,
	depositedDecimals: Number(position.depositedDecimals),
	borrowed: position.borrowed,
	borrowedDecimals: Number(position.borrowedDecimals),
	debtInterest: position.debtInterest,
	suppliedUsd: scaledUsdToNumber({ value: suppliedUsd, decimals: usdDecimals }),
	borrowedUsd: scaledUsdToNumber({ value: borrowedUsd, decimals: usdDecimals })
});

// Expands one position into an entry per supported transfer rail, so the withdraw/repay
// pickers can offer both the native rail and the ICP (ck-ledger) rail for the same pool
// balance — the position-surface counterpart of `mapLiquidiumMarketRails`. The entries share
// `poolId` and all position economics (deposited / borrowed / USD); they differ only by
// `chain`, which drives the display token, the repay transfer rail and the withdraw delivery
// chain. A single-rail asset (ICP) yields one unchanged entry. Kept picker-only — the mapped
// portfolio reserves stay one-per-pool so dashboard rows and USD totals never double-count.
export const liquidiumReserveRails = (reserve: LiquidiumReserve): LiquidiumReserve[] => {
	// Fall back to the reserve's own (native) chain if the SDK guard reports no rails for the
	// asset, so a position can never silently drop out of the withdraw/repay picker. Rail
	// display order is applied downstream by `orderLiquidiumRails`, not here.
	const rails = liquidiumSupportedRails(reserve.asset);

	return (rails.length > 0 ? rails : [reserve.chain]).map((chain) => ({ ...reserve, chain }));
};

export const mapLiquidiumPortfolio = ({
	reserves,
	summary
}: {
	reserves: UserReserve[];
	summary: UserPositionSummary;
}): LiquidiumPortfolio => ({
	reserves: reserves.map(mapLiquidiumReserve),
	totalSuppliedUsd: scaledUsdToNumber({
		value: summary.totalCollateralUsd,
		decimals: summary.usdDecimals
	}),
	totalBorrowedUsd: scaledUsdToNumber({
		value: summary.totalDebtUsd,
		decimals: summary.usdDecimals
	}),
	netValueUsd: scaledUsdToNumber({ value: summary.netWorthUsd, decimals: summary.usdDecimals }),
	availableBorrowsUsd: scaledUsdToNumber({
		value: summary.availableBorrowsUsd,
		decimals: summary.usdDecimals
	}),
	weightedLiquidationThresholdBps: Number(summary.weightedLiquidationThresholdBps),
	healthFactorPercent: liquidiumHealthFactorPercent({
		currentLtvBps: summary.currentLtvBps,
		weightedLiquidationThresholdBps: summary.weightedLiquidationThresholdBps
	})
});

// Best supply APY across enterable pools; 0 when none.
export const liquidiumMaxSupplyApy = (markets: LiquidiumMarket[]): number =>
	markets.reduce(
		(max, { supplyApy, available }) => (available ? Math.max(max, supplyApy) : max),
		0
	);

// Lowest borrow APY across enterable pools (Borrow card "from" badge); 0 when none.
export const liquidiumMinBorrowApy = (markets: LiquidiumMarket[]): number => {
	const rates = markets.filter(({ available }) => available).map(({ borrowApy }) => borrowApy);

	return rates.length > 0 ? Math.min(...rates) : 0;
};

// Best (highest) max-LTV ratio across enterable pools; 0 when none.
export const liquidiumMaxLtv = (markets: LiquidiumMarket[]): number =>
	markets.reduce((max, { maxLtv, available }) => (available ? Math.max(max, maxLtv ?? 0) : max), 0);

// Estimated total borrowing power in USD: the power still available from already-supplied
// collateral, plus what idle wallet assets could unlock if supplied. Deliberately an
// over-approximation (all fungibles, best max-LTV) mirroring the Earn page's earning
// potential — the protocol remains the real gate on any actual borrow.
export const liquidiumBorrowingPowerPotentialUsd = ({
	availableBorrowsUsd,
	walletBalanceUsd,
	maxLtv
}: {
	availableBorrowsUsd: number;
	walletBalanceUsd: number;
	maxLtv: number;
}): number => availableBorrowsUsd + Math.max(0, walletBalanceUsd) * maxLtv;

// Yearly borrow interest in USD (Σ borrowedUsd·borrowApy / 100); 0 when no positions.
export const liquidiumBorrowInterestUsd = (portfolio: LiquidiumPortfolio | null): number =>
	(portfolio?.reserves ?? []).reduce(
		(acc, { borrowedUsd, borrowApy }) => acc + (borrowedUsd * borrowApy) / 100,
		0
	);

// Yearly supply interest in USD (Σ suppliedUsd·supplyApy / 100); 0 when no positions.
export const liquidiumSupplyInterestUsd = (portfolio: LiquidiumPortfolio | null): number =>
	(portfolio?.reserves ?? []).reduce(
		(acc, { suppliedUsd, supplyApy }) => acc + (suppliedUsd * supplyApy) / 100,
		0
	);

// Net yearly interest in USD (Σ suppliedUsd·supplyApy − Σ borrowedUsd·borrowApy, /100); 0 when no positions.
export const liquidiumNetInterestUsd = (portfolio: LiquidiumPortfolio | null): number =>
	(portfolio?.reserves ?? []).reduce(
		(acc, { suppliedUsd, supplyApy, borrowedUsd, borrowApy }) =>
			acc + (suppliedUsd * supplyApy - borrowedUsd * borrowApy) / 100,
		0
	);

// A subaccount is 32 bytes, and the profile's principal starts at its fourth.
const LIQUIDIUM_INFLOW_SUBACCOUNT_LENGTH = 32;
const LIQUIDIUM_INFLOW_PRINCIPAL_OFFSET = 3;

/**
 * The subaccount of a Liquidium pool that credits what reaches the pool to the given profile, for
 * the given purpose, or `undefined` when the profile's principal does not fit.
 *
 * The Liquidium client lays it out as what the inflow is for in the first byte, the length of the
 * profile's principal in the third, the principal from the fourth byte and zeros after it.
 */
export const encodeLiquidiumInflowSubaccount = ({
	purpose,
	profileId
}: {
	purpose: number;
	profileId: Principal;
}): Uint8Array | undefined => {
	const principal = profileId.toUint8Array();

	if (principal.length > LIQUIDIUM_INFLOW_SUBACCOUNT_LENGTH - LIQUIDIUM_INFLOW_PRINCIPAL_OFFSET) {
		return;
	}

	const subaccount = new Uint8Array(LIQUIDIUM_INFLOW_SUBACCOUNT_LENGTH);

	subaccount[0] = purpose;
	subaccount[LIQUIDIUM_INFLOW_PRINCIPAL_OFFSET - 1] = principal.length;
	subaccount.set(principal, LIQUIDIUM_INFLOW_PRINCIPAL_OFFSET);

	return subaccount;
};

/**
 * Whether a subaccount of a Liquidium pool is the one that credits what reaches the pool to the
 * given profile, as a supply or as a repayment. Any other subaccount, including one that names the
 * profile with bytes after it, is not.
 */
export const isLiquidiumInflowSubaccount = ({
	subaccount,
	profileId
}: {
	subaccount: Uint8Array;
	profileId: Principal;
}): boolean =>
	Object.values(LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES).some((purpose) => {
		const expected = encodeLiquidiumInflowSubaccount({ purpose, profileId });

		return (
			nonNullish(expected) && uint8ArrayToHexString(expected) === uint8ArrayToHexString(subaccount)
		);
	});
