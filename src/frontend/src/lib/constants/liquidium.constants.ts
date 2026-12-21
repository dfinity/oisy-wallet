import { ICP_LEDGER_CANISTER_ID } from '$env/networks/networks.icp.env';
import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { IC_CKBTC_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import {
	IC_CKUSDC_LEDGER_CANISTER_ID,
	IC_CKUSDT_LEDGER_CANISTER_ID
} from '$env/tokens/tokens-icrc/tokens.icrc.ck.erc20.env';
import { IC_CKETH_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.eth.env';
import { IC_CKSOL_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.sol.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ACTIVE_USER_TRANSACTIONS_POLL_INTERVAL_MILLIS } from '$lib/constants/app.constants';
import type { OptionCanisterIdText } from '$lib/types/canister';
import type { Token } from '$lib/types/token';

// Provider id for the earning-provider registry.
export const LIQUIDIUM_PROVIDER_ID = 'liquidium';

// Id of the carousel card with Liquidium's best top rate; a closed card stays hidden by this id.
export const LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID = 'liquidium-top-rate';

// How long the carousel waits for Liquidium's rates before it shows without the Liquidium card.
export const LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS = 3_000;

// Partner id the Liquidium SDK attributes OISY's API requests and inflows/outflows to. Liquidium
// allowlists it on their side, so it must stay exactly this value.
export const LIQUIDIUM_PARTNER_ID = 'oisy';

// Liquidium's lending canister (profiles and pools) and the canister that gives a pool account its
// Ethereum deposit address. The Liquidium client gets them too, so OISY's own certified reads and the
// client's reads always reach the same canisters.
export const LIQUIDIUM_LENDING_CANISTER_ID = 'hyk4r-jqaaa-aaaar-qb4ca-cai';
export const LIQUIDIUM_ETH_DEPOSIT_CANISTER_ID = 'z5jz7-nyaaa-aaaar-qb6pq-cai';

// Advertised v1 asset set, for the Earn-card Networks/Assets icon rows only (a static
// marketing summary, distinct from the live per-market display token which is resolved
// by (chain, asset) via `liquidiumMarketToken`).
export const LIQUIDIUM_ADVERTISED_TOKENS: Token[] = [
	BTC_MAINNET_TOKEN,
	ETHEREUM_TOKEN,
	USDC_TOKEN,
	USDT_TOKEN,
	ICP_TOKEN,
	SOLANA_TOKEN
];

// How the account instructions Liquidium takes as signed text messages begin: creating an account,
// linking or unlinking a wallet, setting a payout address, borrowing and withdrawing
// (`Liquidium: …`), and withdrawing a recovery balance. Liquidium checks a signature against the
// text it builds from the request, so a signature over a text that begins any other way is of no
// use to it.
export const LIQUIDIUM_ACCOUNT_MESSAGE_PREFIXES: readonly string[] = [
	'Liquidium:',
	'I want to withdraw assets from pool'
];

// Pool assets OISY offers rails for. Other pools Liquidium lists stay out of the Markets list and
// the pickers. SOL joins them behind `LIQUIDIUM_SOL_ENABLED` (see `isLiquidiumAssetSupported`).
export const LIQUIDIUM_SUPPORTED_ASSETS: string[] = ['BTC', 'ETH', 'ICP', 'USDC', 'USDT'];

// A native SOL borrow or withdraw leaves the pool as ckSOL and reaches Solana through the ckSOL
// minter, paying the ckSOL ledger fee this many times on the way. Liquidium refuses one below the
// minter's minimum withdrawal plus these fees.
export const LIQUIDIUM_SOL_NATIVE_OUTFLOW_LEDGER_FEES = 2n;

// A native ETH borrow or withdraw leaves the pool as ckETH and reaches Ethereum through the ckETH
// minter, paying the ckETH ledger fee this many times on the way, and the pool's first move can
// lose one more wei. The minter refuses less than its minimum withdrawal, leaving the payout stuck
// in the pool, so the forms ask for at least the minimum plus these costs.
export const LIQUIDIUM_ETH_NATIVE_OUTFLOW_LEDGER_FEES = 2n;

// The native ETH minimum is rounded up to this many wei (0.000001 ETH), so it reads as 0.005005 ETH
// rather than 0.005004000000000001 ETH.
export const LIQUIDIUM_ETH_NATIVE_OUTFLOW_MINIMUM_STEP = 1_000_000_000_000n;

// Display order for the Markets list and the withdraw/repay pickers, applied as a stable sort on
// top of the order Liquidium returns (see `orderLiquidiumRails`). Primary key: the lending pool,
// by asset symbol. Assets not listed keep their received order, after the listed ones.
export const LIQUIDIUM_POOL_ORDER: string[] = ['BTC', 'ETH', 'ICP', 'USDC', 'USDT', 'SOL'];

// Transfer-network order, the final tiebreaker after "native rail first" — so extra networks
// slot in predictably if the protocol adds them.
export const LIQUIDIUM_NETWORK_ORDER: string[] = ['BTC', 'ETH', 'ICP'];

// ck-ledger backing each asset, for the AUT's backend `TokenId`. Keyed by symbol: the
// ck twin is the same regardless of transfer chain (native BTC and ckBTC both settle on
// the ckBTC ledger); ICP maps to its own ledger.
export const LIQUIDIUM_ASSET_LEDGER_CANISTER_IDS: Record<string, OptionCanisterIdText> = {
	BTC: IC_CKBTC_LEDGER_CANISTER_ID,
	ETH: IC_CKETH_LEDGER_CANISTER_ID,
	USDC: IC_CKUSDC_LEDGER_CANISTER_ID,
	USDT: IC_CKUSDT_LEDGER_CANISTER_ID,
	ICP: ICP_LEDGER_CANISTER_ID,
	SOL: IC_CKSOL_LEDGER_CANISTER_ID
};

// The first byte of the subaccount of a pool that Liquidium credits an inflow to a profile with:
// what the inflow is for. Laid out by the Liquidium client, which OISY's own supply and repay go
// through.
export const LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES = {
	supply: 1,
	repay: 2
};

// Display bands — Liquidium publishes no discrete cut-offs, so oisy picks its own
// (spec → Open question #7).
export const LIQUIDIUM_HEALTH_AT_RISK_PERCENT = 50;
export const LIQUIDIUM_HEALTH_CRITICAL_PERCENT = 15;

export type LiquidiumHealthLevel = 'healthy' | 'at-risk' | 'critical';

// Relative tolerance on the borrowing-power cap so a "Max" amount (rounded to the
// token's decimals) doesn't trip its own limit.
export const LIQUIDIUM_BORROWING_POWER_TOLERANCE = 1e-6;

// Withdraw free-collateral cap tolerance, so a "Max" amount doesn't flag itself.
export const LIQUIDIUM_WITHDRAW_CAP_TOLERANCE = 1e-6;

// Refresh cadence for markets + positions while the provider page is visible.
export const LIQUIDIUM_POLL_INTERVAL_MILLIS = 30_000;

// How long a repay's AUT may go without its txid and without a write before the poller deletes it,
// counted in the poller's own ticks (see `OISY_TRADE_SWAP_SETTLE_GRACE_OBSERVATIONS` for why not in
// wall time). The repay records its row before the broadcast, renews it while the broadcast is
// pending (`LIQUIDIUM_REPAY_LEASE_RENEWAL_MILLIS`) and adds the txid right after it, so a row left
// alone this long has nobody left to add one: its tab closed, or the write failed.
//
// Ten minutes: many renewals long, so a few lost ones do not end a broadcast's claim. Not much
// longer, since until then a repay that was never sent keeps lowering the repay max.
export const LIQUIDIUM_REPAY_TXID_GRACE_PERIOD_MILLIS = 10 * 60 * 1000;

export const LIQUIDIUM_REPAY_TXID_GRACE_OBSERVATIONS = Math.ceil(
	LIQUIDIUM_REPAY_TXID_GRACE_PERIOD_MILLIS / ACTIVE_USER_TRANSACTIONS_POLL_INTERVAL_MILLIS
);

// How often a repay renews its row while its broadcast is pending, so the poller does not take it
// for abandoned: nothing bounds how long a broadcast can take. Well inside the grace period above.
export const LIQUIDIUM_REPAY_LEASE_RENEWAL_MILLIS = 60_000;
