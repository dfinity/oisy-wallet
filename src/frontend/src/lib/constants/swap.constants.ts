import { CHAIN_FUSION_SWAP_ENABLED } from '$env/chain-fusion-swap.env';
import { CKSOL_ENABLED } from '$env/cksol.env';
import { ARBITRUM_MAINNET_NETWORK_ID } from '$env/networks/networks-evm/networks.evm.arbitrum.env';
import { BASE_NETWORK_ID } from '$env/networks/networks-evm/networks.evm.base.env';
import { BSC_MAINNET_NETWORK_ID } from '$env/networks/networks-evm/networks.evm.bsc.env';
import { SUPPORTED_EVM_MAINNET_NETWORK_IDS } from '$env/networks/networks-evm/networks.evm.env';
import { POLYGON_MAINNET_NETWORK_ID } from '$env/networks/networks-evm/networks.evm.polygon.env';
import { ROBINHOOD_MAINNET_NETWORK_ID } from '$env/networks/networks-evm/networks.evm.robinhood.env';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import { SOLANA_MAINNET_NETWORK_ID } from '$env/networks/networks.sol.env';
import { XRP_MAINNET_NETWORK_ID } from '$env/networks/networks.xrp.env';
import {
	NEAR_INTENTS_BTC_SWAP_ENABLED,
	NEAR_INTENTS_SWAP_ENABLED,
	NEAR_INTENTS_XRP_SWAP_ENABLED
} from '$env/rest/near-intents.env';
import { ONESEC_SWAP_ENABLED } from '$env/rest/onesec.env';
import { RIFT_EVM_NATIVE_ASSETS, RIFT_SWAP_ENABLED } from '$env/rest/rift.env';
import { ICRC_CK_TOKENS, PUBLIC_ICRC_TOKENS } from '$env/tokens/tokens-icrc/tokens.icrc.ck.env';
import {
	OISY_TRADE_LEARN_MORE_URL,
	OISY_TRADE_PROVIDER_NAME
} from '$lib/constants/oisy-trade.constants';
import { MOTION_EASE_OUT_CSS } from '$lib/constants/transition.constants';
import type { NetworkId } from '$lib/types/network';
import { SwapProvider, type ChainFusionPair, type SwapProvidersConfig } from '$lib/types/swap';
import { toChainFusionPairs } from '$lib/utils/chain-fusion-swap.utils';
import { nonNullish } from '@dfinity/utils';

export const SWAP_SLIPPAGE_PRESET_VALUES = [0.5, 1.5, 3];
export const [_, SWAP_DEFAULT_SLIPPAGE_VALUE] = SWAP_SLIPPAGE_PRESET_VALUES;
export const SWAP_SLIPPAGE_VALUE_DECIMALS = 4;

export const SWAP_SLIPPAGE_WARNING_VALUE = 7;
export const SWAP_SLIPPAGE_INVALID_VALUE = 50;
export const SWAP_SLIPPAGE_VELORA_INVALID_VALUE = 15;

export const SWAP_VALUE_DIFFERENCE_WARNING_VALUE = -1;
export const SWAP_VALUE_DIFFERENCE_ERROR_VALUE = -5;

export const ICP_SWAP_POOL_FEE = 3000n;

// An ICPSwap pool answers `quote` with this in withdraw-only mode, where it takes no swaps
// (observed 2026-12-15). The pool interface OISY pins has no `getMode`, so this text is how a
// quote tells that mode apart from a failure.
export const ICP_SWAP_POOL_WITHDRAW_ONLY_ERROR = 'Pool is in withdraw-only mode';

// In-flight balance queries during a Help pool scan. The candidate count is the pools whose both
// legs the user has enabled: 89 with only the tokens OISY ships, and up to the whole factory table
// (876 pools, measured 2026-09-22) with custom ones.
export const ICP_SWAP_SCAN_CONCURRENCY = 10;

export const SWAP_ETH_TOKEN_PLACEHOLDER = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';

export const SWAP_AMOUNTS_PERIODIC_FETCH_INTERVAL_MS = 5_000;

// Candidate dwell time: how long each provider stays in the comparison scroll.
export const SWAP_PROVIDER_CYCLE_INTERVAL_MS = 650;

// Shortest foreground comparison, from the first provider shown: two scroll turns, so fast or
// cached quotes, and one-provider pairs through the provider pool, still show more than one name
// before the winner. Slower quotes are not held further.
export const SWAP_PROVIDER_MIN_COMPARISON_MS = SWAP_PROVIDER_CYCLE_INTERVAL_MS * 2;

// A detail row that opens with the Smart Swap row fades up this much later, so the two read as
// a sequence rather than one block.
export const SWAP_DETAILS_ROW_STAGGER_MS = 60;

// Selected Text Loop spring (k=900, c=80, m=10), sampled at 33 equally spaced times.
// p(t)=1-exp(-4t)*(cos(sqrt(74)t)+4/sqrt(74)*sin(sqrt(74)t)); first p=1 at
// T=(PI-atan(sqrt(74)/4))/sqrt(74). Map [0,T] to the shared turn budget: no overshoot/tail.
export const SWAP_PROVIDER_TURN_EASING =
	'linear(0, 0.002343, 0.009184, 0.020235, 0.035208, 0.053811, 0.075752, 0.100739, 0.128485, 0.158705, 0.191118, 0.225449, 0.26143, 0.298802, 0.337312, 0.376716, 0.416781, 0.457285, 0.498013, 0.538764, 0.579348, 0.619586, 0.659311, 0.698368, 0.736612, 0.773913, 0.810151, 0.845217, 0.879016, 0.911463, 0.942482, 0.972012, 1)';

// A brief borderless confirmation, not a celebration or a minimum quote delay.
export const SWAP_PROVIDER_CONFIRMATION_MOTION = {
	duration: 250,
	// Ease each segment, not the whole clock: the squeeze must still be visible during recall.
	easing: 'linear',
	keyframes: [
		{ transform: 'scale(1)', offset: 0, easing: MOTION_EASE_OUT_CSS },
		{ transform: 'scale(1.01, 0.95)', offset: 0.35, easing: MOTION_EASE_OUT_CSS },
		{ transform: 'scale(0.995, 1.02)', offset: 0.7, easing: MOTION_EASE_OUT_CSS },
		{ transform: 'scale(1)', offset: 1 }
	]
} satisfies { duration: number; easing: string; keyframes: Keyframe[] };

// LI.FI is re-quoted at most this often for unchanged inputs, rather than on every periodic tick:
// its rate limit is tight, and a displayed quote is never signed — execution always re-quotes.
export const LIFI_QUOTE_REFRESH_INTERVAL_MS = 30_000;

// Display quote collection shares LI.FI's existing request budget. This bounds the whole
// provider round (including prerequisite lookups), not execution or deposit validity.
export const SWAP_QUOTE_TIMEOUT_MS = 10_000;

// LI.FI also aborts its supported HTTP transport; other quote APIs may only be abandoned.
export const LIFI_QUOTE_TIMEOUT_MS = SWAP_QUOTE_TIMEOUT_MS;

// Added to the gas the node estimates a LI.FI transaction at, which execution signs with: the
// route's swaps can cost more when mined than when estimated, and a transaction that runs out of
// gas still pays for it.
export const LIFI_GAS_LIMIT_BUFFER_PERCENT = 20n;

// Added to the gas the node estimates a Velora Market transaction at, which execution signs with
// instead of the limit Velora builds it with: the route can cost more when mined than when
// estimated, and a transaction that runs out of gas still pays for it.
export const VELORA_GAS_LIMIT_BUFFER_PERCENT = 20n;

// Added to LI.FI's own gas estimate for the fee the user reviews, where execution adds the buffer
// above to the node's: the node estimates the very same transaction a few percent higher (3–5 %
// for USDC → ETH on Base, on every exchange, 2026-10-21), and a review priced below execution
// refused every first attempt from an ERC-20.
export const LIFI_REVIEW_GAS_BUFFER_PERCENT = 30n;

// Added to the gas and the L1 data fee a refused execution carries back to the review, which
// re-prices them at the fee per gas of the moment: the retry re-quotes and re-estimates, and an
// estimate a little above the last must not refuse it again.
export const LIFI_CARRIED_FEE_HEADROOM_PERCENT = 10n;

// Added to the LI.FI fee "Max" leaves room for from a native source. The review prices the fee again,
// at a fee per gas read anew, and on Ethereum that read came out higher than the form's 4–10 s
// earlier in 39–64 % of samples, by up to 5.5 % (2026-10-22): an amount with no room above the
// form's fee could not be confirmed.
export const LIFI_MAX_FEE_HEADROOM_PERCENT = 10n;

// Added to the network fee of a Solana-source LI.FI quote's ceiling, which the form, "Max" and the
// review budget and execution's re-quote must fit. LI.FI prices the compute units anew with each
// quote, at 100,000 to 200,000 micro-lamports a unit for a limit fixed at 1.4M, and a re-quote came
// out up to 34 % above the quote displayed a moment before, 57 % above one 30 s before
// (Solana → Solana, 2026-10-29). The rent of the accounts it creates does not move.
export const LIFI_SOL_NETWORK_FEE_HEADROOM_PERCENT = 100n;

// A LI.FI row whose transaction the node refused outright is deleted, retried as a cycles mint's
// is: a few attempts, a second apart.
export const LIFI_ROW_DELETE_ATTEMPTS = 3;
export const LIFI_ROW_DELETE_RETRY_DELAY_MILLIS = 1_000;

// A LI.FI approval is waited for until mined, for up to three minutes: the allowance poll after it
// gives up within two Ethereum blocks.
export const LIFI_APPROVAL_RECEIPT_ATTEMPTS = 60;
export const LIFI_APPROVAL_RECEIPT_POLL_MILLIS = 3_000;

// An EVM swap's signed transaction is broadcast again, the same bytes, while its outcome is unknown:
// a few attempts, a second apart.
export const SWAP_BROADCAST_ATTEMPTS = 3;
export const SWAP_BROADCAST_RETRY_DELAY_MILLIS = 1_000;

// The active-transaction tick awaits each provider's poller in turn, so a stalled `/status` request
// would stall every other provider's rows.
export const LIFI_STATUS_TIMEOUT_MS = 10_000;

// The deadline of the Relay status lookup the BTC payout binding makes before signing.
export const RELAY_STATUS_TIMEOUT_MS = 10_000;

// Rift allows a keyless client one request per second and documents no higher rate for a key, so
// every request (quotes, orders and status reads alike) starts at least this long after the last.
export const RIFT_MIN_REQUEST_INTERVAL_MS = 1_000;

// How long Rift is left alone after a 429 that carries no usable `Retry-After`.
export const RIFT_DEFAULT_RETRY_AFTER_MS = 5_000;

// The deadline of a single Rift request, once the limiter has let it start. The poller reads its rows
// one after another, and the next round waits for this one, so a stalled request would stall every
// other Rift row.
export const RIFT_REQUEST_TIMEOUT_MS = 10_000;

// Rift is re-quoted at most this often for unchanged inputs, as LI.FI is, rather than on every
// periodic tick: the whole session shares one request per second with the active-transaction poller.
export const RIFT_QUOTE_REFRESH_INTERVAL_MS = 30_000;

// Rift orders read per round, least recently read first, with at most one round a tick. Every request
// starts at least a second after the last, so polling never takes all of Rift's budget of one request
// a second.
export const RIFT_MAX_ORDER_READS_PER_TICK = 3;

// LI.FI's recommended `/status` cadence: every 10 s for the first minute after the row is created,
// every 30 s until 10 minutes, then every minute.
export const LIFI_STATUS_POLL_CADENCE: { maxAgeMillis: number; intervalMillis: number }[] = [
	{ maxAgeMillis: 60_000, intervalMillis: 10_000 },
	{ maxAgeMillis: 600_000, intervalMillis: 30_000 }
];

export const LIFI_STATUS_POLL_SLOWEST_INTERVAL_MILLIS = 60_000;

// How long `/status` may stay unresolved (`NOT_FOUND` / `INVALID`) once the source transaction is
// confirmed before the row is failed as "outcome unknown"; far past LI.FI's slowest bridge ETAs.
export const LIFI_STATUS_UNRESOLVED_PERIOD_MILLIS = 6 * 60 * 60 * 1_000;

// The most observed time one poll can add to that window: twice the slowest poll interval, so a
// clock jump or a tab left closed can only delay the verdict, never hasten it.
export const LIFI_STATUS_UNRESOLVED_MAX_STEP_MILLIS = 2 * LIFI_STATUS_POLL_SLOWEST_INTERVAL_MILLIS;

export const NEAR_INTENTS_BLOCKCHAIN_MAP: Record<NetworkId, string> = {
	[ETHEREUM_NETWORK_ID]: 'eth',
	[ARBITRUM_MAINNET_NETWORK_ID]: 'arb',
	[BASE_NETWORK_ID]: 'base',
	[BSC_MAINNET_NETWORK_ID]: 'bsc',
	[POLYGON_MAINNET_NETWORK_ID]: 'pol',
	[ROBINHOOD_MAINNET_NETWORK_ID]: 'hood',
	[SOLANA_MAINNET_NETWORK_ID]: 'sol',
	[BTC_MAINNET_NETWORK_ID]: 'btc',
	[XRP_MAINNET_NETWORK_ID]: 'xrp'
};

// The chain name 1Click's asset ids carry, keyed by the blockchain codes above: only BNB Chain is
// named differently there (`nep141:bnb-0x….omdep.near`).
export const NEAR_INTENTS_ASSET_ID_CHAINS: Record<string, string> = {
	eth: 'eth',
	arb: 'arb',
	base: 'base',
	bsc: 'bnb',
	pol: 'pol',
	hood: 'hood',
	sol: 'sol',
	btc: 'btc',
	xrp: 'xrp'
};

// Solana tokens whose 1Click id names the mint only through a hash, so the id cannot be derived
// from the mint; keyed by mint, as 1Click listed them on 2026-12-22. Source: 1Click's token list
// (`GET https://1click.chaindefuser.com/v0/tokens`), each entry with `blockchain: "sol"`, the mint
// as `contractAddress` and an `assetId` of the form `nep141:sol-<hash>`. A Solana token missing
// here and without a `1cs_v1:sol:spl:<mint>` id gets no NEAR Intents offer.
export const NEAR_INTENTS_SOLANA_ASSET_IDS: Record<string, string> = {
	EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm:
		'nep141:sol-b9c68f94ec8fd160137af8cdfe5e61cd68e2afba.omft.near', // $WIF
	ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82:
		'nep141:sol-57d087fd8c460f612f8701f5499ad8b2eec5ab68.omft.near', // BOME
	'6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN':
		'nep141:sol-c58e6539c2f2e097c251f8edf11f9c03e581f8d4.omft.near', // TRUMP
	'2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv':
		'nep141:sol-0xaad74c68eecfc9f8c5bdcea614f6167048c795ef.omdep.near', // PENGU
	USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB:
		'nep141:sol-0x936420c6ae310eb29511d139991654f922456fbe.omdep.near', // USD1
	Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB:
		'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near', // USDT
	CtzPWv73Sn1dMGVU3ZtLv9yWSyUAanBni19YWDaznnkn:
		'nep141:sol-91914f13d3b54f8126a2824d71632d4b078d7403.omft.near', // xBTC
	EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v:
		'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near', // USDC
	'2Dyzu65QA9zdX1UeE7Gx71k7fiwyUK6sZdrvJ7auq5wm':
		'nep141:sol-df27d7abcc1c656d4ac3b1399bbfbba1994e6d8c.omft.near', // TURBO
	AXCp86262ZPfpcV9bmtmtnzmJSL5sD99mCVJD4GR9vS:
		'nep141:sol-1f00bb36e75cfc8e1274c1507cc3054f5b3f3ce1.omft.near', // PUBLIC
	J3NKxxXZcnNiMjKw9hYb2K4LUxgwB6t1FtPtQVsv3KFr:
		'nep141:sol-c634d063ceff771aff0c972ec396fd915a6bbd0e.omft.near', // SPX
	'3tMdx4g4grCgqHjELqALfTPnZnG1BLwsPntD3tGREgvp':
		'nep141:sol-2dc7b64e5dd3c717fc85abaf51cdcd4b18687f09.omft.near', // sUSDC
	'5EBsGgVTubrd7ShJgE89k6nC2bnLzqGCjXb2ejrhtdBK':
		'nep141:sol-0xa69aa1bcb03a369e338156a8718ad60271145803.omdep.near', // kV-gtSOLb
	FUAfBo2jgks6gB4Z4LfZkqSZgzNucisEHqnNebaRxM1P:
		'nep141:sol-d600e625449a4d9380eaf5e3265e54c90d34e260.omft.near', // MELANIA
	EJZJpNa4tDZ3kYdcRZgaAtaKm3fLJ5akmyPkCaKmfWvd:
		'nep141:sol-bb27241c87aa401cc963c360c175dd7ca7035873.omft.near', // LOUD
	'6UtY9iTZMQQ5QZVrbzFnNaJntV7oySm9k97mvwnuZcxr':
		'nep141:sol-0x4629c2e57ccb57f0a21e04f5b5449ef251932cec.omdep.near', // NEARKAT
	'415bGhU9GtBPPnbtz9csVfcEvFSkVMWJKxQQYAggCUBQ':
		'nep141:sol-0xa1f9a1925e2dd108b1abc3248a567e69fa7ae4e8.omdep.near' // wNEARKAT
};

export const NEAR_INTENTS_QUOTE_DEADLINE_MS = 3 * 60 * 1000;

// The 1Click deadline is the time by which the deposit must arrive; on expiry the swap
// refunds minus a fee. BTC deposits confirm in tens of minutes, so the window must
// comfortably cover slow blocks. EVM and SOL keep the short deadline above because their
// deposits land in seconds and shorter deadlines mean fresher quotes.
export const NEAR_INTENTS_BTC_QUOTE_DEADLINE_MS = 60 * 60 * 1000;

export const OISY_DOCS_SWAP_WIDTHDRAW_FROM_ICPSWAP_LINK =
	'https://docs.oisy.com/using-oisy-wallet/how-tos/swapping-tokens#manually-withdraw-funds-from-icpswap';

export const NEAR_INTENTS_TOS_LINK =
	'https://docs.near-intents.org/security-compliance/terms-of-service';

export const SWAP_MODE = 'all';
export const SWAP_MODE_MARKET = 'market';
export const SWAP_SIDE = 'SELL';

export const swapProvidersDetails: Partial<Record<SwapProvider, SwapProvidersConfig>> = {
	[SwapProvider.CHAIN_FUSION]: {
		website: 'https://internetcomputer.org/chainfusion',
		name: 'Chain Fusion',
		// TODO: replace with a real logo
		logo: '/images/dapps/chain-fusion-logo.svg'
	},
	[SwapProvider.VELORA]: {
		website: 'https://app.velora.xyz/',
		name: 'Velora',
		logo: '/images/dapps/velora-logo.svg'
	},
	...(NEAR_INTENTS_SWAP_ENABLED
		? {
				[SwapProvider.NEAR_INTENTS]: {
					website: 'https://near-intents.org/',
					name: 'NEAR Intents',
					logo: '/images/dapps/near-intents-logo.svg'
				}
			}
		: {}),
	// Unconditional, unlike the flag-gated entry above: `ActiveUserTransactionItem`
	// resolves a row's provider name through this map, and an AUT row outlives a flag
	// rollback — a gated entry would leave historical rows nameless. `website` is the
	// docs page rather than an external venue, because this is the one in-house
	// provider, and it is where the Trading tab and deposit flow already point.
	[SwapProvider.OISY_TRADE]: {
		website: OISY_TRADE_LEARN_MORE_URL,
		name: OISY_TRADE_PROVIDER_NAME,
		logo: '/images/dapps/oisy-trade-logo.svg'
	},
	// Unconditional for the same reason as OISY Trade: a LI.FI active-transaction row outlives a
	// flag rollback, and `ActiveUserTransactionItem` names it through this map.
	[SwapProvider.LIFI]: {
		website: 'https://li.fi',
		name: 'LI.FI',
		logo: '/images/dapps/lifi-logo.svg'
	},
	// Unconditional for the same reason as OISY Trade: a 1Sec active-transaction row outlives its
	// swaps being switched off, and `ActiveUserTransactionItem` names it through this map.
	[SwapProvider.ONE_SEC]: {
		website: 'https://1sec.to/',
		name: '1Sec',
		logo: '/images/dapps/onesec-logo.svg'
	},
	// Unconditional for the same reason as LI.FI.
	[SwapProvider.RIFT]: {
		website: 'https://rift.trade',
		name: 'Rift',
		logo: '/images/dapps/rift-logo.webp'
	}
};

const SUPPORTED_CROSS_SWAP_EVM_NETWORK_IDS = [
	ETHEREUM_NETWORK_ID,
	...SUPPORTED_EVM_MAINNET_NETWORK_IDS
];

const SUPPORTED_CROSS_SWAP_SOL_NETWORK_IDS = [SOLANA_MAINNET_NETWORK_ID];

const SUPPORTED_CROSS_SWAP_NETWORK_IDS = [
	...SUPPORTED_CROSS_SWAP_EVM_NETWORK_IDS,
	...SUPPORTED_CROSS_SWAP_SOL_NETWORK_IDS
];

export const CHAIN_FUSION_PAIRS: ChainFusionPair[] = toChainFusionPairs([
	...ICRC_CK_TOKENS,
	...PUBLIC_ICRC_TOKENS
]);

// EVM networks supported by OneSec for ICP bridging
export const ONESEC_EVM_NETWORK_IDS = [
	ETHEREUM_NETWORK_ID,
	BASE_NETWORK_ID,
	ARBITRUM_MAINNET_NETWORK_ID
];

const CHAIN_FUSION_EVM_NETWORK_IDS = CHAIN_FUSION_SWAP_ENABLED ? [ETHEREUM_NETWORK_ID] : [];

// Bitcoin reaches ICP through Chain Fusion: ck conversion is its route into the ICP
// side of the swap universe, and no DEX in the list quotes a BTC pair.
const CHAIN_FUSION_BTC_NETWORK_IDS: NetworkId[] = CHAIN_FUSION_SWAP_ENABLED
	? [BTC_MAINNET_NETWORK_ID]
	: [];

// Solana and ckSOL reach each other through Chain Fusion, behind the ckSOL flag.
const CHAIN_FUSION_SOL_NETWORK_IDS: NetworkId[] =
	CHAIN_FUSION_SWAP_ENABLED && CKSOL_ENABLED ? [SOLANA_MAINNET_NETWORK_ID] : [];

// NEAR Intents bridges BTC mainnet to and from every EVM and Solana chain in its map.
const NEAR_INTENTS_BTC_NETWORK_IDS: NetworkId[] = NEAR_INTENTS_BTC_SWAP_ENABLED
	? [BTC_MAINNET_NETWORK_ID]
	: [];

// NEAR Intents bridges XRP mainnet to and from every EVM, Solana and Bitcoin chain in its map, and
// is XRP's only provider.
const NEAR_INTENTS_XRP_NETWORK_IDS: NetworkId[] = NEAR_INTENTS_XRP_SWAP_ENABLED
	? [XRP_MAINNET_NETWORK_ID]
	: [];

// Rift bridges BTC mainnet to and from the EVM networks it is asked about.
const RIFT_EVM_NETWORK_IDS: NetworkId[] = RIFT_SWAP_ENABLED
	? SUPPORTED_CROSS_SWAP_EVM_NETWORK_IDS.filter((id) => nonNullish(RIFT_EVM_NATIVE_ASSETS[id]))
	: [];

const ICP_PAIRED_EVM_NETWORK_IDS: NetworkId[] = [
	...new Set<NetworkId>([
		...(ONESEC_SWAP_ENABLED ? ONESEC_EVM_NETWORK_IDS : []),
		...CHAIN_FUSION_EVM_NETWORK_IDS
	])
];

const withIcpIfPaired = (networkId: NetworkId): NetworkId[] => [
	...(ICP_PAIRED_EVM_NETWORK_IDS.includes(networkId) ? [ICP_NETWORK_ID] : []),
	...SUPPORTED_CROSS_SWAP_NETWORK_IDS,
	...new Set<NetworkId>([
		...NEAR_INTENTS_BTC_NETWORK_IDS,
		...(RIFT_EVM_NETWORK_IDS.includes(networkId) ? [BTC_MAINNET_NETWORK_ID] : [])
	]),
	...NEAR_INTENTS_XRP_NETWORK_IDS
];

export const SUPPORTED_CROSS_SWAP_NETWORKS: Record<NetworkId, NetworkId[]> = {
	[ICP_NETWORK_ID]: [
		ICP_NETWORK_ID,
		...ICP_PAIRED_EVM_NETWORK_IDS,
		...CHAIN_FUSION_BTC_NETWORK_IDS,
		...CHAIN_FUSION_SOL_NETWORK_IDS
	],
	[BTC_MAINNET_NETWORK_ID]: [
		...(CHAIN_FUSION_BTC_NETWORK_IDS.length > 0 ? [ICP_NETWORK_ID] : []),
		...new Set<NetworkId>([
			...(NEAR_INTENTS_BTC_SWAP_ENABLED
				? [...SUPPORTED_CROSS_SWAP_NETWORK_IDS, ...NEAR_INTENTS_XRP_NETWORK_IDS]
				: []),
			...RIFT_EVM_NETWORK_IDS
		])
	],
	[ETHEREUM_NETWORK_ID]: withIcpIfPaired(ETHEREUM_NETWORK_ID),
	[ARBITRUM_MAINNET_NETWORK_ID]: withIcpIfPaired(ARBITRUM_MAINNET_NETWORK_ID),
	[BSC_MAINNET_NETWORK_ID]: withIcpIfPaired(BSC_MAINNET_NETWORK_ID),
	[POLYGON_MAINNET_NETWORK_ID]: withIcpIfPaired(POLYGON_MAINNET_NETWORK_ID),
	[BASE_NETWORK_ID]: withIcpIfPaired(BASE_NETWORK_ID),
	[ROBINHOOD_MAINNET_NETWORK_ID]: withIcpIfPaired(ROBINHOOD_MAINNET_NETWORK_ID),
	[SOLANA_MAINNET_NETWORK_ID]: [
		...(CHAIN_FUSION_SOL_NETWORK_IDS.length > 0 ? [ICP_NETWORK_ID] : []),
		...SUPPORTED_CROSS_SWAP_NETWORK_IDS,
		...NEAR_INTENTS_BTC_NETWORK_IDS,
		...NEAR_INTENTS_XRP_NETWORK_IDS
	],
	// Absent rather than empty while the flag is off, so a lookup reads as it does without XRP.
	...(NEAR_INTENTS_XRP_SWAP_ENABLED
		? {
				[XRP_MAINNET_NETWORK_ID]: [
					...SUPPORTED_CROSS_SWAP_NETWORK_IDS,
					...NEAR_INTENTS_BTC_NETWORK_IDS
				]
			}
		: {})
};
