import type {
	OrderBookDepth,
	OrderStatus,
	TradingPairInfo,
	UserOrder,
	UserTokenBalance
} from '$declarations/oisy_trade/oisy_trade.did';
import * as icrcLedgerApi from '$icp/api/icrc-ledger.api';
import type { IcToken } from '$icp/types/ic-token';
import * as oisyTradeApi from '$lib/api/oisy-trade.api';
import { OisyTradeRequestError, OisyTradeTemporaryError } from '$lib/canisters/oisy-trade.errors';
import * as appConstants from '$lib/constants/app.constants';
import { ZERO } from '$lib/constants/app.constants';
import { OISY_TRADE_SWAP_SETTLE_POLL_INTERVAL_MILLIS } from '$lib/constants/oisy-trade.constants';
import { PLAUSIBLE_EVENT_RESULT_STATUSES } from '$lib/enums/plausible';
import { ProgressStepsSwap } from '$lib/enums/progress-steps';
import {
	createActiveUserTransaction,
	updateActiveUserTransaction
} from '$lib/services/active-user-transactions.services';
import * as analyticsServices from '$lib/services/analytics.services';
import * as oisyTradeSwapServices from '$lib/services/oisy-trade-swap.services';
import {
	fetchOisyTradeQuote,
	fetchOisyTradeSwap,
	loadOisyTradeSwapPairs,
	mapOisyTradeQuoteResult,
	oisyTradeSwapPairTable,
	settleOisyTradeSwap,
	toOisyTradeSettlementBounds
} from '$lib/services/oisy-trade-swap.services';
import { fetchSwapAmounts } from '$lib/services/swap.services';
import * as tradingAnalytics from '$lib/services/trading-analytics.services';
import { activeUserTransactionsStore } from '$lib/stores/active-user-transactions.store';
import { oisyTradeStore } from '$lib/stores/oisy-trade.store';
import { IcpSwapPoolPausedError, OisyTradeMinimumAmountError } from '$lib/types/errors';
import {
	OISY_TRADE_EXTERNAL_REF_KEYS,
	type OisyTradeResolvedOrder
} from '$lib/types/oisy-trade-swap';
import { SwapProvider, type SwapQuoteObserver } from '$lib/types/swap';
import * as consoleUtils from '$lib/utils/console.utils';
import { toOisyTradeExternalRefsMap } from '$lib/utils/oisy-trade-active-tx.utils';
import * as walletUtils from '$lib/utils/wallet.utils';
import { mockActiveUserTransaction } from '$tests/mocks/active-user-transactions.mock';
import en from '$tests/mocks/i18n.mock';
import { mockValidIcToken } from '$tests/mocks/ic-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { nonNullish } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

// The registry reads the flag at module scope, so it has to be true before
// `swap.providers` is first imported — hence `vi.hoisted` rather than a plain let.
const mockEnv = vi.hoisted(() => ({ enabled: true }));

vi.mock('$env/oisy-trade-swap', () => ({
	get OISY_TRADE_SWAP_ENABLED() {
		return mockEnv.enabled;
	},
	get oisyTradeSwapEnabled() {
		return mockEnv.enabled;
	}
}));

// The two sibling providers in the same registry. Neither should contribute to
// the fan-out assertions below, which are about OISY Trade alone.
vi.mock('$lib/api/kong_backend.api', () => ({
	kongSwapAmounts: () => Promise.reject(new Error('kong unavailable in test'))
}));

// What ICPSwap's quote fails with. A case may swap in a named reason, such as a paused pool.
const mockIcpSwap = vi.hoisted(() => ({ error: undefined as Error | undefined }));

vi.mock('$lib/services/icp-swap.services', () => ({
	icpSwapAmounts: () =>
		Promise.reject(mockIcpSwap.error ?? new Error('icpSwap unavailable in test')),
	icpSwapSupportedTokens: () => Promise.resolve(new Set<string>())
}));

// The recovery record the swap opens before it touches the canister. Mocked rather
// than driven through the backend so the assertions can be about *when* it is
// written, which is the whole point of it existing.
vi.mock('$lib/services/active-user-transactions.services', () => ({
	createActiveUserTransaction: vi.fn(),
	updateActiveUserTransaction: vi.fn()
}));

const ICP_LEDGER = 'ryjl3-tyaaa-aaaaa-aaaba-cai';
const CKUSDC_LEDGER = 'xevnm-gaaaa-aaaar-qafnq-cai';
const CKBTC_LEDGER = 'mxzaz-hqaaa-aaaar-qaada-cai';

const icToken = ({
	ledgerCanisterId,
	decimals,
	symbol,
	fee
}: {
	ledgerCanisterId: string;
	decimals: number;
	symbol: string;
	fee: bigint;
}): IcToken => ({ ...mockValidIcToken, ledgerCanisterId, decimals, symbol, fee });

// 8 dp, 10_000 e8s ledger fee.
const ICP = icToken({
	ledgerCanisterId: ICP_LEDGER,
	decimals: 8,
	symbol: 'ICP',
	fee: 10_000n
});
// 6 dp, 10_000 (0.01 ckUSDC) ledger fee.
const CKUSDC = icToken({
	ledgerCanisterId: CKUSDC_LEDGER,
	decimals: 6,
	symbol: 'ckUSDC',
	fee: 10_000n
});
const CKBTC = icToken({
	ledgerCanisterId: CKBTC_LEDGER,
	decimals: 8,
	symbol: 'ckBTC',
	fee: 10n
});

const buildPair = ({
	base,
	quote,
	halted = false,
	lotSize = 1_000_000n,
	minNotional = 1_000n,
	maxNotional = [] as [] | [bigint],
	takerFeeBps = 10
}: {
	base: IcToken;
	quote: IcToken;
	halted?: boolean;
	lotSize?: bigint;
	minNotional?: bigint;
	maxNotional?: [] | [bigint];
	takerFeeBps?: number;
}): TradingPairInfo =>
	({
		status: halted ? { Halted: null } : { Trading: null },
		base: {
			id: { ledger_id: Principal.fromText(base.ledgerCanisterId) },
			metadata: { symbol: base.symbol, decimals: base.decimals }
		},
		quote: {
			id: { ledger_id: Principal.fromText(quote.ledgerCanisterId) },
			metadata: { symbol: quote.symbol, decimals: quote.decimals }
		},
		lot_size: lotSize,
		tick_size: 1_000n,
		min_notional: minNotional,
		max_notional: maxNotional,
		maker_fee_bps: 5,
		taker_fee_bps: takerFeeBps
	}) as unknown as TradingPairInfo;

const icpUsdc = buildPair({ base: ICP, quote: CKUSDC });

// 10 ckUSDC/ICP, 5 ICP of bids and 50 ICP of asks — deep enough for every order
// quoted here, since a Buy is covered by the levels' value rather than their quantity.
const depth: OrderBookDepth = {
	bids: [{ price: 10_000_000n, quantity: 500_000_000n }],
	asks: [{ price: 10_000_000n, quantity: 5_000_000_000n }]
};

// One bid and one ask at 1.545 ckUSDC/ICP: a price at which 5 ckUSDC is not a whole
// number of 0.01 ICP lots, so a lot-floored order can fall under a 5 ckUSDC floor.
const minimumDepth: OrderBookDepth = {
	bids: [{ price: 1_545_000n, quantity: 100_000_000_000n }],
	asks: [{ price: 1_545_000n, quantity: 100_000_000_000n }]
};

describe('oisy-trade-swap.services', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		oisyTradeStore.reset();
	});

	describe('loadOisyTradeSwapPairs', () => {
		it('caches the table and reports both legs as quotable sources', async () => {
			vi.spyOn(oisyTradeApi, 'getTradingPairs').mockResolvedValue([icpUsdc]);

			const supported = await loadOisyTradeSwapPairs({ identity: mockIdentity });

			expect(supported).toEqual(new Set([ICP_LEDGER, CKUSDC_LEDGER]));
			expect(oisyTradeSwapPairTable()).toEqual([icpUsdc]);
		});

		it('excludes halted pairs from the supported set', async () => {
			vi.spyOn(oisyTradeApi, 'getTradingPairs').mockResolvedValue([
				buildPair({ base: ICP, quote: CKUSDC, halted: true })
			]);

			const supported = await loadOisyTradeSwapPairs({ identity: mockIdentity });

			expect(supported).toEqual(new Set());
		});

		it('writes pairs without clobbering what the Trading tab loaded', async () => {
			// `set` replaces all four fields; the swap loader must not wipe the
			// balances and orders the Trading tab put there.
			const balances = [{ marker: 'balances' }] as unknown as never;
			const orders = [{ marker: 'orders' }] as unknown as never;
			oisyTradeStore.set({
				pairs: undefined,
				supportedTokens: undefined,
				balances,
				orders
			});

			vi.spyOn(oisyTradeApi, 'getTradingPairs').mockResolvedValue([icpUsdc]);

			await loadOisyTradeSwapPairs({ identity: mockIdentity });

			expect(get(oisyTradeStore).balances).toBe(balances);
			expect(get(oisyTradeStore).orders).toBe(orders);
			expect(get(oisyTradeStore).pairs).toEqual([icpUsdc]);
		});
	});

	describe('fetchOisyTradeQuote', () => {
		const mockDepth = () => vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue(depth);

		const quote = (
			params: SwapQuoteObserver & {
				sourceToken: IcToken;
				destinationToken: IcToken;
				sourceAmount: bigint;
			}
		) => fetchOisyTradeQuote({ identity: mockIdentity, ...params });

		beforeEach(() => {
			oisyTradeStore.setPairs([icpUsdc]);
			mockDepth();
		});

		it('reports order-book pricing when it asks the book, and not for an unpaired token', async () => {
			const onProviderParticipating = vi.fn();
			const spy = mockDepth();
			await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 200_000_000n,
				onProviderParticipating
			});

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.OISY_TRADE);

			onProviderParticipating.mockClear();
			await quote({
				sourceToken: ICP,
				destinationToken: CKBTC,
				sourceAmount: 200_000_000n,
				onProviderParticipating
			});

			expect(onProviderParticipating).not.toHaveBeenCalled();
			expect(spy).toHaveBeenCalledOnce();
		});

		it('quotes a sell, netting both destination-denominated fees off the fill', async () => {
			// 2 ICP at 10 ckUSDC/ICP → 20 ckUSDC gross (20_000_000 at 6 dp).
			// Taker 10 bps = 20_000; withdrawal ledger fee = 10_000.
			const result = await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 200_000_000n
			});

			assert(result.ok);

			expect(result.quote.receiveAmount).toBe(20_000_000n - 20_000n - 10_000n);
			expect(result.quote.swapDetails.order.side).toBe('sell');
			expect(result.quote.swapDetails.order.depositAmount).toBe(200_000_000n);
			expect(result.quote.swapDetails.order.price).toBe(10_000_000n);
		});

		it('quotes a buy in the other direction', async () => {
			// 2 ckUSDC at 10 ckUSDC/ICP buys 0.2 ICP → 20_000_000 gross (8 dp).
			// Taker 10 bps = 20_000; withdrawal ledger fee = 10_000.
			const result = await quote({
				sourceToken: CKUSDC,
				destinationToken: ICP,
				sourceAmount: 2_000_000n
			});

			assert(result.ok);

			expect(result.quote.receiveAmount).toBe(20_000_000n - 20_000n - 10_000n);
			expect(result.quote.swapDetails.order.side).toBe('buy');
			// The reserve at the limit price, which is the whole typed spend here.
			expect(result.quote.swapDetails.order.depositAmount).toBe(2_000_000n);
		});

		it('asks for the pair it is quoting, at the canister default depth', async () => {
			const spy = mockDepth();

			await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 200_000_000n
			});

			expect(spy).toHaveBeenCalledOnce();

			const [[{ request }]] = spy.mock.calls;

			expect(request.limit).toEqual([]);
			expect(request.trading_pair.base.toText()).toBe(ICP_LEDGER);
			expect(request.trading_pair.quote.toText()).toBe(CKUSDC_LEDGER);
		});

		it('itemizes the three fees in their own tokens and never sums them', async () => {
			const result = await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 200_000_000n
			});

			assert(result.ok);

			expect(result.quote.swapDetails.fees).toEqual([
				// Two source ledger fees — approve and transfer_from — paid on top.
				{ labelPath: 'swap.text.oisy_trade_deposit_fee', fee: 20_000n, token: ICP },
				{ labelPath: 'swap.text.oisy_trade_taker_fee', fee: 20_000n, token: CKUSDC },
				{ labelPath: 'swap.text.oisy_trade_withdrawal_fee', fee: 10_000n, token: CKUSDC }
			]);
		});

		// The displayed amount is a floor the user is entitled to, so a fee that does
		// not divide evenly rounds against us rather than for us.
		//
		// Reaching the remainder takes a deliberately chosen price. On the shipped grid
		// a price is a multiple of `tick_size` and a quantity a multiple of `lot_size`,
		// which forces the gross to a round figure whose fee usually divides exactly —
		// so most plausible-looking numbers here would pass under a floor too, and
		// assert nothing. This price carries a trailing tick to leave a remainder.
		it('rounds the taker fee up so the offer is never a base unit optimistic', async () => {
			// One lot of ICP at a tick-aligned 100.001 ckUSDC grosses 1_000_010, and the
			// pair's 10 bps of that is 1000.01 exactly — the fraction a floor would drop.
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({
				bids: [{ price: 100_001_000n, quantity: 500_000_000n }],
				asks: []
			});

			const result = await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 1_000_000n
			});

			assert(result.ok);

			// A floor would charge 1_000 and hand the user a base unit the venue keeps.
			expect(result.quote.swapDetails.fees[1].fee).toBe(1_001n);
			// And the extra unit reaches the offer, rather than stopping at the fee list.
			expect(result.quote.receiveAmount).toBe(1_000_010n - 1_001n - 10_000n);
		});

		it('carries the taker rate and the pair floor for the sheet', async () => {
			const result = await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 200_000_000n
			});

			assert(result.ok);

			expect(result.quote.swapDetails.takerFeeBps).toBe(10);
			expect(result.quote.swapDetails.minNotional).toBe(1_000n);
			// The quote leg is the destination on a sell.
			expect(result.quote.swapDetails.quoteToken).toBe(CKUSDC);
		});

		it('rejects a halted pair without a reason to name', async () => {
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, halted: true })]);

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 200_000_000n
				})
			).resolves.toEqual({ ok: false });
		});

		it('rejects tokens that share no pair', async () => {
			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKBTC,
					sourceAmount: 200_000_000n
				})
			).resolves.toEqual({ ok: false });
		});

		it('rejects every quote while the pair table has not loaded', async () => {
			oisyTradeStore.reset();

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 200_000_000n
				})
			).resolves.toEqual({ ok: false });
		});

		it('names one lot as the minimum for a sell below it, when one lot clears the floor', async () => {
			// One 0.01 ICP lot at 10 ckUSDC is worth 0.1 ckUSDC, over the 0.001 ckUSDC floor.
			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 100_000n
				})
			).resolves.toEqual({ ok: false, minSourceAmount: 1_000_000n });
		});

		it('names the smallest sell the bids take when a sell is under the floor', async () => {
			// 1 ICP at 1.545 is worth 1.545 ckUSDC; the 5 ckUSDC floor needs 3.24 ICP.
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 5_000_000n })]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue(minimumDepth);

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 100_000_000n
				})
			).resolves.toEqual({ ok: false, minSourceAmount: 324_000_000n });
		});

		it('rejects an order the book cannot absorb', async () => {
			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 600_000_000n
				})
			).resolves.toEqual({ ok: false });
		});

		it('names the smallest amount when a buy misses the floor once rounded to lots', async () => {
			// 5 ckUSDC at 1.545 buys 3.23 ICP, worth 4.99035 ckUSDC: under the 5 ckUSDC
			// floor. 3.24 ICP clears it, for 5.0058 ckUSDC.
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 5_000_000n })]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue(minimumDepth);

			await expect(
				quote({
					sourceToken: CKUSDC,
					destinationToken: ICP,
					sourceAmount: 5_000_000n
				})
			).resolves.toEqual({ ok: false, minSourceAmount: 5_005_800n });
		});

		it('rejects a quote whose fees would swallow the whole fill', async () => {
			// One lot of ICP against a 0.001 ckUSDC/ICP book grosses 10 units — three
			// orders of magnitude under the 10_000 withdrawal ledger fee. Needs a pair
			// with no notional floor, or the floor would reject it first.
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: ZERO })]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({
				bids: [{ price: 1_000n, quantity: 500_000_000n }],
				asks: []
			});

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 1_000_000n
				})
			).resolves.toEqual({ ok: false });
		});

		it('rejects a quote when a ledger fee is unknown', async () => {
			const feeless = { ...CKUSDC, fee: undefined } as unknown as IcToken;

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: feeless,
					sourceAmount: 200_000_000n
				})
			).resolves.toEqual({ ok: false });
		});

		// The cheap disqualifications come first so an unquotable pair costs no
		// canister call — the quote runs on every keystroke and every 5s tick.
		it('does not fetch the book for a pair it cannot quote', async () => {
			const spy = mockDepth();

			await quote({
				sourceToken: ICP,
				destinationToken: CKBTC,
				sourceAmount: 200_000_000n
			});

			expect(spy).not.toHaveBeenCalled();
		});

		// An amount the pair alone refuses still asks the book: no book could rescue a
		// Sell that floors to zero quantity, but only the book can tell whether any amount
		// would get an offer, and so whether the lot is worth naming.
		it('names one lot for a sell below one lot on a pair with no floor', async () => {
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: ZERO })]);
			const spy = mockDepth();

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 100_000n
				})
			).resolves.toEqual({ ok: false, minSourceAmount: 1_000_000n });

			expect(spy).toHaveBeenCalledOnce();
		});

		it('names no lot for a sell below one lot when no bid could take it', async () => {
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: ZERO })]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({ bids: [], asks: [] });

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 100_000n
				})
			).resolves.toEqual({ ok: false });
		});

		// With a floor, only the bids' prices tell whether one lot or more is the minimum.
		it('fetches the book for a sell below one lot on a pair with a floor', async () => {
			const spy = mockDepth();

			await quote({
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 100_000n
			});

			expect(spy).toHaveBeenCalledOnce();
		});

		// A spend under `min_notional` cannot clear the floor at any price: the order's
		// notional is its reserve, and the reserve never exceeds the spend. Only the book
		// can tell whether one lot costs more than the floor.
		it('asks the book for a buy under the pair floor, and names the floor when it is the minimum', async () => {
			// One 0.01 ICP lot at 10 ckUSDC costs 0.1 ckUSDC, far under the 5 ckUSDC floor.
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 5_000_000n })]);
			const spy = mockDepth();

			await expect(
				quote({
					sourceToken: CKUSDC,
					destinationToken: ICP,
					sourceAmount: 3_000_000n
				})
			).resolves.toEqual({ ok: false, minSourceAmount: 5_000_000n });

			expect(spy).toHaveBeenCalledOnce();
		});

		// Naming the floor would promise an offer that no amount gets.
		it('names no floor for a buy under it when the book could fill no order', async () => {
			// No asks at all.
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 5_000_000n })]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({ bids: [], asks: [] });

			await expect(
				quote({ sourceToken: CKUSDC, destinationToken: ICP, sourceAmount: 3_000_000n })
			).resolves.toEqual({ ok: false });

			// One 0.01 ICP lot at 1,000 ckUSDC/ICP costs 10 ckUSDC, over the 6 ckUSDC ceiling.
			oisyTradeStore.setPairs([
				buildPair({
					base: ICP,
					quote: CKUSDC,
					minNotional: 5_000_000n,
					maxNotional: [6_000_000n]
				})
			]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({
				bids: [],
				asks: [{ price: 1_000_000_000n, quantity: 100_000_000_000n }]
			});

			await expect(
				quote({ sourceToken: CKUSDC, destinationToken: ICP, sourceAmount: 3_000_000n })
			).resolves.toEqual({ ok: false });
		});

		it('names what one lot costs for a buy under the floor when a lot costs more', async () => {
			// One 0.01 ICP lot at 1,000 ckUSDC/ICP costs 10 ckUSDC, over the 5 ckUSDC floor.
			oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 5_000_000n })]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({
				bids: [],
				asks: [{ price: 1_000_000_000n, quantity: 100_000_000_000n }]
			});

			await expect(
				quote({
					sourceToken: CKUSDC,
					destinationToken: ICP,
					sourceAmount: 3_000_000n
				})
			).resolves.toEqual({ ok: false, minSourceAmount: 10_000_000n });
		});

		// The book knows no fees: an order at the minimum can leave the user nothing once
		// the taker fee and the ledger fee are taken, and is then refused like any other.
		describe('a minimum that nets nothing after fees', () => {
			it('names no buy minimum whose order receives no more than the fees', async () => {
				// One 0.0001 ICP lot at 10 ckUSDC/ICP costs the 0.001 ckUSDC floor and buys
				// 10,000 e8s: −10 e8s after the 10 bps taker fee and the 10,000 e8s ledger fee.
				oisyTradeStore.setPairs([
					buildPair({ base: ICP, quote: CKUSDC, lotSize: 10_000n, minNotional: 1_000n })
				]);

				await expect(
					quote({ sourceToken: CKUSDC, destinationToken: ICP, sourceAmount: 500n })
				).resolves.toEqual({ ok: false });
			});

			it('names no sell minimum whose order receives no more than the fees', async () => {
				// One 0.01 ICP lot at 1 ckUSDC/ICP fills 0.01 ckUSDC: −10 units after the
				// taker fee and the 10,000-unit ledger fee. Refused below one lot, as a
				// rejection, since the pair has a floor.
				oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 1_000n })]);
				vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({
					bids: [{ price: 1_000_000n, quantity: 500_000_000n }],
					asks: []
				});

				await expect(
					quote({ sourceToken: ICP, destinationToken: CKUSDC, sourceAmount: 100_000n })
				).resolves.toEqual({ ok: false });
			});

			it('still names a minimum whose order receives something', async () => {
				oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 1_000n })]);
				vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue({
					bids: [{ price: 10_000_000n, quantity: 500_000_000n }],
					asks: []
				});

				await expect(
					quote({ sourceToken: ICP, destinationToken: CKUSDC, sourceAmount: 100_000n })
				).resolves.toEqual({ ok: false, minSourceAmount: 1_000_000n });
			});
		});

		// A failing depth query is a broken provider, not an absent one: it belongs in
		// the per-provider `SWAP_OFFER` error analytics, which an empty result hides.
		it('propagates a depth query failure rather than reporting no offer', async () => {
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockRejectedValue(new Error('depth down'));

			await expect(
				quote({
					sourceToken: ICP,
					destinationToken: CKUSDC,
					sourceAmount: 200_000_000n
				})
			).rejects.toThrow('depth down');
		});
	});

	// `fetchSwapAmountsICP` maps provider results by key in an inline if/else
	// chain. A registered provider whose key is missing from that chain quotes
	// successfully and is then discarded with `mapped` left `undefined` — no
	// error, no offer, nothing in the logs. This is the single most likely way
	// for the integration to look broken for no reason, so the branch is pinned.
	describe('fetchSwapAmountsICP mapping branch', () => {
		const fanOutParams = {
			identity: mockIdentity,
			tokens: [],
			slippage: 0.5,
			userEthAddress: undefined,
			userSolAddress: undefined,
			userBtcAddress: undefined,
			userXrpAddress: undefined
		};

		beforeEach(() => {
			oisyTradeStore.setPairs([icpUsdc]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue(depth);
		});

		it.each([true, false])(
			'only reports eligible OISY Trade pricing through the ICRC-2 gate (%s)',
			async (isSourceTokenIcrc2) => {
				const onProviderParticipating = vi.fn();
				await fetchSwapAmounts({
					...fanOutParams,
					sourceToken: ICP,
					destinationToken: CKUSDC,
					amount: 2,
					isSourceTokenIcrc2,
					onProviderParticipating
				});

				expect(
					onProviderParticipating.mock.calls.some(
						([provider]) => provider === SwapProvider.OISY_TRADE
					)
				).toBe(isSourceTokenIcrc2);
				// The existing fan-out still queries providers before its offer-mapping gate.
				expect(oisyTradeApi.getOrderBookDepth).toHaveBeenCalledOnce();
			}
		);

		it('carries an OISY Trade quote through the fan-out into the results', async () => {
			const results = await fetchSwapAmounts({
				...fanOutParams,
				sourceToken: ICP,
				destinationToken: CKUSDC,
				amount: 2,
				isSourceTokenIcrc2: true
			});

			const offer = results.find(({ provider }) => provider === SwapProvider.OISY_TRADE);

			expect(offer).toBeDefined();
			expect(offer?.receiveAmount).toBe(20_000_000n - 20_000n - 10_000n);
		});

		it('drops the offer when the source ledger has no ICRC-2', async () => {
			// The deposit leg is `icrc2_approve` + `icrc2_transfer_from`, so a source
			// without ICRC-2 cannot be deposited at all.
			const results = await fetchSwapAmounts({
				...fanOutParams,
				sourceToken: ICP,
				destinationToken: CKUSDC,
				amount: 2,
				isSourceTokenIcrc2: false
			});

			expect(results.find(({ provider }) => provider === SwapProvider.OISY_TRADE)).toBeUndefined();
		});

		it('contributes nothing when the pair table is empty', async () => {
			oisyTradeStore.reset();

			const results = await fetchSwapAmounts({
				...fanOutParams,
				sourceToken: ICP,
				destinationToken: CKUSDC,
				amount: 2,
				isSourceTokenIcrc2: true
			});

			expect(results.find(({ provider }) => provider === SwapProvider.OISY_TRADE)).toBeUndefined();
		});

		// Every `getQuote` is called inside a `.map()` whose array only afterwards
		// reaches `Promise.allSettled`, so a *synchronous* throw would escape the
		// settling and reject the entire fan-out — losing ICPSwap's and KongSwap's
		// offers along with OISY Trade's. Now that the quote awaits the order book it
		// is an async function like its two siblings, which turns any throw inside it
		// into a rejected promise the settling absorbs. This pins that: the registry
		// entry no longer carries a `try/catch`, and it must not need one again.
		it('contains a quote failure rather than rejecting the fan-out', async () => {
			vi.spyOn(oisyTradeSwapServices, 'fetchOisyTradeQuote').mockImplementation(() => {
				throw new Error('synchronous quote failure');
			});

			await expect(
				fetchSwapAmounts({
					...fanOutParams,
					sourceToken: ICP,
					destinationToken: CKUSDC,
					amount: 2,
					isSourceTokenIcrc2: true
				})
			).resolves.toEqual([]);
		});

		describe('a buy that misses the floor once rounded to lots', () => {
			const buyParams = {
				...fanOutParams,
				sourceToken: CKUSDC,
				destinationToken: ICP,
				amount: 5
			};

			beforeEach(() => {
				oisyTradeStore.setPairs([buildPair({ base: ICP, quote: CKUSDC, minNotional: 5_000_000n })]);
				vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue(minimumDepth);
			});

			it('names the OISY Trade minimum when nothing else is offered', async () => {
				await expect(fetchSwapAmounts({ ...buyParams, isSourceTokenIcrc2: true })).rejects.toEqual(
					new OisyTradeMinimumAmountError(5_005_800n)
				);
			});

			it('keeps the minimum out of the error analytics', async () => {
				const trackEventSpy = vi.spyOn(analyticsServices, 'trackEvent');

				await expect(
					fetchSwapAmounts({ ...buyParams, isSourceTokenIcrc2: true })
				).rejects.toBeInstanceOf(OisyTradeMinimumAmountError);

				// ICPSwap's failure is tracked, so the spy does see the fan-out.
				expect(trackEventSpy).toHaveBeenCalledWith(
					expect.objectContaining({
						metadata: expect.objectContaining({ event_subcontext: SwapProvider.ICP_SWAP })
					})
				);
				expect(trackEventSpy).not.toHaveBeenCalledWith(
					expect.objectContaining({
						metadata: expect.objectContaining({ event_subcontext: SwapProvider.OISY_TRADE })
					})
				);
			});

			it('does not name the minimum for a source without ICRC-2, which OISY Trade cannot take', async () => {
				await expect(
					fetchSwapAmounts({ ...buyParams, isSourceTokenIcrc2: false })
				).resolves.toEqual([]);
			});

			// The minimum says a swap is possible for a larger amount; the pause says only
			// that one pool takes none.
			describe('with a paused ICPSwap pool', () => {
				beforeEach(() => {
					mockIcpSwap.error = new IcpSwapPoolPausedError();
				});

				afterEach(() => {
					mockIcpSwap.error = undefined;
				});

				it('names the OISY Trade minimum rather than the pause', async () => {
					await expect(
						fetchSwapAmounts({ ...buyParams, isSourceTokenIcrc2: true })
					).rejects.toEqual(new OisyTradeMinimumAmountError(5_005_800n));
				});

				it('still names the pause when OISY Trade has no minimum to name', async () => {
					oisyTradeStore.reset();

					await expect(
						fetchSwapAmounts({ ...buyParams, isSourceTokenIcrc2: true })
					).rejects.toBeInstanceOf(IcpSwapPoolPausedError);
				});
			});
		});
	});

	describe('mapOisyTradeQuoteResult', () => {
		it('tags the mapped offer with the OISY Trade provider', async () => {
			oisyTradeStore.setPairs([icpUsdc]);
			vi.spyOn(oisyTradeApi, 'getOrderBookDepth').mockResolvedValue(depth);

			const result = await fetchOisyTradeQuote({
				identity: mockIdentity,
				sourceToken: ICP,
				destinationToken: CKUSDC,
				sourceAmount: 200_000_000n
			});

			assert(result.ok);

			const mapped = mapOisyTradeQuoteResult({ quote: result.quote });

			expect(mapped.provider).toBe(SwapProvider.OISY_TRADE);
			expect(mapped.receiveAmount).toBe(result.quote.receiveAmount);
			// No `receiveOutMinimum`: fill-or-kill has no slippage semantics.
			expect(mapped).not.toHaveProperty('receiveOutMinimum');
		});
	});

	describe('settleOisyTradeSwap', () => {
		const ORDER_ID = 'order-1';

		// A zero baseline means nothing was on the DEX before the deposit, so everything
		// free is this order's and the assertions below read as plain balances. The
		// pre-existing-balance cases pass their own. The bounds are likewise wide enough for
		// every credit here, so these cases stay about the withdrawal rather than the
		// ceilings — which have their own.
		const settleParams = {
			identity: mockIdentity,
			orderId: ORDER_ID,
			sourceToken: ICP,
			destinationToken: CKUSDC,
			baseline: { source: ZERO, destination: ZERO },
			bounds: {
				filledSourceRelease: 200_000_000n,
				filledDestinationCredit: undefined,
				killedSourceReturn: 200_000_000n
			}
		};

		const userOrder = (status: OrderStatus) =>
			[{ id: ORDER_ID, order: { status }, pair: {} }] as unknown as UserOrder[];

		const balance = ({ token, free }: { token: IcToken; free: bigint }) =>
			({
				token: { id: { ledger_id: Principal.fromText(token.ledgerCanisterId) } },
				balance: { free, reserved: ZERO }
			}) as unknown as UserTokenBalance;

		const mockBalances = ({ source, destination }: { source: bigint; destination: bigint }) =>
			vi
				.spyOn(oisyTradeApi, 'getBalances')
				.mockResolvedValue([
					balance({ token: ICP, free: source }),
					balance({ token: CKUSDC, free: destination })
				]);

		const mockWithdraw = () =>
			vi.spyOn(oisyTradeApi, 'withdraw').mockResolvedValue({ block_index: 42n });

		const ledgerOf = (call: { request: { token_id: { ledger_id: Principal } } }) =>
			call.request.token_id.ledger_id.toText();

		// A live order's reserve is locked — "funds reserved by open orders are not
		// withdrawable until the order fills or is canceled" — so asking would only fail.
		it.each([['Pending'], ['Open']])(
			'withdraws nothing while the order is %s',
			async (state: string) => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(
					userOrder({ [state]: null } as unknown as OrderStatus)
				);
				const balances = mockBalances({ source: ZERO, destination: ZERO });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap(settleParams);

				expect(settlement).toEqual({ status: 'pending', withdrawals: [], residueStranded: false });
				expect(withdrawSpy).not.toHaveBeenCalled();
				// Not even read: a pending order settles nothing, so the balances are moot.
				expect(balances).not.toHaveBeenCalled();
			}
		);

		it('withdraws the destination token on a filled order', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			mockBalances({ source: ZERO, destination: 2_000_000n });
			const withdrawSpy = mockWithdraw();

			const settlement = await settleOisyTradeSwap(settleParams);

			expect(settlement.status).toBe('filled');
			expect(settlement.withdrawals).toEqual([42n]);
			expect(withdrawSpy).toHaveBeenCalledOnce();
			expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(CKUSDC_LEDGER);
		});

		// A killed order is a *failed swap whose funds came back* — the source token, not
		// the destination, and the whole reason the error is raised only after this ran.
		it.each([['Expired'], ['Canceled']])(
			'withdraws the source token back on a %s order',
			async (state: string) => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(
					userOrder({ [state]: null } as unknown as OrderStatus)
				);
				mockBalances({ source: 200_000_000n, destination: ZERO });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap(settleParams);

				expect(settlement.status).toBe('killed');
				expect(withdrawSpy).toHaveBeenCalledOnce();
				expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(ICP_LEDGER);
			}
		);

		// A Buy that crosses below its limit price has the unspent reserve released back to
		// free balance, so a *successful* swap still has source to sweep.
		it('sweeps a source residue alongside the destination on a fill', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			mockBalances({ source: 200_000_000n, destination: 2_000_000n });
			const withdrawSpy = mockWithdraw();

			const settlement = await settleOisyTradeSwap(settleParams);

			expect(settlement.withdrawals).toHaveLength(2);
			expect(withdrawSpy).toHaveBeenCalledTimes(2);
			// Destination first: it is what the user is waiting for.
			expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(CKUSDC_LEDGER);
			expect(ledgerOf(withdrawSpy.mock.calls[1][0])).toBe(ICP_LEDGER);
		});

		// `withdraw` refuses an amount at or below the ledger fee (`AmountTooSmall`), so a
		// residue that small can never be moved. Retrying it would strand the settlement.
		it('skips a dust residue instead of failing the settlement', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			// ICP's ledger fee is 10_000; a residue at the fee is unwithdrawable.
			mockBalances({ source: 10_000n, destination: 2_000_000n });
			const withdrawSpy = mockWithdraw();

			const settlement = await settleOisyTradeSwap(settleParams);

			expect(settlement.status).toBe('filled');
			expect(withdrawSpy).toHaveBeenCalledOnce();
			expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(CKUSDC_LEDGER);
		});

		// The residue is the smaller amount by construction; letting a *definitive*
		// failure of it fail the settlement would strand an operation whose funds have
		// already arrived — and the reported outcome is true regardless.
		it('does not let a definitive residue withdrawal failure block the primary one', async () => {
			const consoleErrorSpy = vi
				.spyOn(consoleUtils, 'consoleError')
				.mockImplementation(() => undefined);

			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			mockBalances({ source: 200_000_000n, destination: 2_000_000n });
			const residueError = new Error('residue withdrawal failed');
			vi.spyOn(oisyTradeApi, 'withdraw')
				.mockResolvedValueOnce({ block_index: 42n })
				.mockRejectedValueOnce(residueError);

			const settlement = await settleOisyTradeSwap(settleParams);

			expect(settlement.status).toBe('filled');
			expect(settlement.withdrawals).toEqual([42n]);
			// Reported, not merely logged. The order's outcome is true, but it is not the
			// whole story: a leg of it is still at the venue, and a caller that succeeded
			// the operation on `status` alone would tell the user their swap worked with
			// their funds still there.
			expect(settlement.residueStranded).toBeTruthy();
			expect(consoleErrorSpy).toHaveBeenCalledWith(residueError);
		});

		// Dust is not owed: `withdraw` refuses an amount at or below the ledger fee, so a
		// small enough residue is unwithdrawable by construction. Conflating it with a
		// refused withdrawal would leave every dusty settlement permanently unfinished.
		it('does not report dust as a stranded residue', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			// A source residue at the ledger fee exactly, so it is skipped rather than moved.
			mockBalances({ source: ICP.fee, destination: 2_000_000n });
			const withdrawSpy = vi
				.spyOn(oisyTradeApi, 'withdraw')
				.mockResolvedValue({ block_index: 42n });

			const settlement = await settleOisyTradeSwap(settleParams);

			expect(settlement.status).toBe('filled');
			expect(settlement.residueStranded).toBeFalsy();
			expect(withdrawSpy).toHaveBeenCalledOnce();
		});

		// A transient residue failure propagates instead: the caller's retry loop
		// re-enters the settlement, where the withdrawn primary's delta reads zero and
		// only the residue is left to take. Swallowing it would report success with
		// funds silently left in DEX custody.
		it('propagates a retryable residue withdrawal failure to the caller', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			mockBalances({ source: 200_000_000n, destination: 2_000_000n });
			vi.spyOn(oisyTradeApi, 'withdraw')
				.mockResolvedValueOnce({ block_index: 42n })
				.mockRejectedValueOnce(
					new OisyTradeTemporaryError({ message: 'busy', reason: 'OperationInProgress' })
				);

			await expect(settleOisyTradeSwap(settleParams)).rejects.toThrow('busy');
		});

		// A user can arrive at a swap with either leg already funded from the Trading tab —
		// they may have deposited there to place limit orders. Those balances are their own
		// funds, but not this swap's to move or to draw conclusions from.
		describe('a pre-existing DEX balance', () => {
			it('withdraws only what this order added, leaving the rest on the DEX', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
				// 100 ckUSDT parked from the Trading tab, plus 2 credited by this fill.
				mockBalances({ source: 50_000_000n, destination: 102_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					baseline: { source: 50_000_000n, destination: 100_000_000n }
				});

				expect(settlement.status).toBe('filled');
				// The fill only, not the 100 that was already there.
				expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 2_000_000n })
					})
				);
				expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(CKUSDC_LEDGER);
			});

			// The dangerous half: with the order gone, the classification falls back to the
			// balances. Reading the account-wide total would call this killed order filled
			// purely because the user happened to hold the destination token already.
			it('does not let a held destination balance report a killed order as filled', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([]);
				// The source came back (the kill), and the destination holding is untouched.
				mockBalances({ source: 200_000_000n, destination: 100_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					baseline: { source: ZERO, destination: 100_000_000n }
				});

				expect(settlement.status).toBe('killed');
				expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 200_000_000n })
					})
				);
				expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(ICP_LEDGER);
			});

			// Nothing of ours on either leg, so there is nothing to settle and nothing that
			// says how it ended — even though both legs hold plenty.
			it('reports unresolved when a vanished order added nothing to either leg', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([]);
				mockBalances({ source: 50_000_000n, destination: 100_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					baseline: { source: 50_000_000n, destination: 100_000_000n }
				});

				expect(settlement).toEqual({
					status: 'unresolved',
					withdrawals: [],
					residueStranded: false
				});
				expect(withdrawSpy).not.toHaveBeenCalled();
			});

			// A baseline can only go stale in one direction — the user withdrawing from the
			// Trading tab mid-flow makes it too high — and the delta is floored at zero
			// rather than going negative. That leaves the fill on the DEX, where the Trading
			// tab still shows it; the alternative reading would withdraw someone else's
			// deposit, which is the outcome the baseline exists to prevent.
			it('withdraws nothing rather than over-claiming when the baseline is stale', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
				mockBalances({ source: ZERO, destination: 2_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					baseline: { source: ZERO, destination: 100_000_000n }
				});

				expect(settlement).toEqual({ status: 'filled', withdrawals: [], residueStranded: false });
				expect(withdrawSpy).not.toHaveBeenCalled();
			});
		});

		// The baseline makes a delta this *flow's*, which is not the same as this *order's*.
		// A swap crosses the same book the caller's own resting orders sit on, so those
		// orders fill against it and their proceeds land on the same leg, in the same
		// settling round — and at a zero maker fee they come to exactly the reserve the
		// order spent. So the residue leg is additionally capped at what the order can
		// possibly have released.
		describe('a credit the order did not make', () => {
			// The incident that found this (staging, 2026-09-08): a Buy of 2.94 ICP reserving
			// 9.996 ckUSDT crossed two of the caller's own asks. It filled at 9.4542, released
			// 0.5418 — and was credited the 9.4542 back as the maker, so the delta read the
			// entire pay amount and settlement withdrew it. Only the release was ever the
			// order's.
			it('withdraws only the reserve the venue could release', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
				mockBalances({ source: 9_996_000n, destination: 2_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					bounds: { ...settleParams.bounds, filledSourceRelease: 541_800n }
				});

				expect(settlement.status).toBe('filled');
				expect(withdrawSpy).toHaveBeenCalledTimes(2);
				expect(withdrawSpy.mock.calls[1][0]).toEqual(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 541_800n })
					})
				);
				// The rest stays at the venue, where the Trading tab shows it — not stranded,
				// because it was never owed.
				expect(settlement.residueStranded).toBeFalsy();
			});

			// A Sell reserves the quantity itself and a full fill transfers every base unit of
			// it, so there is nothing to release: a source credit on a filled Sell can only
			// have come from somewhere else.
			it('withdraws no source residue when the order could release nothing', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
				mockBalances({ source: 300_000_000n, destination: 2_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					bounds: { ...settleParams.bounds, filledSourceRelease: ZERO }
				});

				expect(settlement.status).toBe('filled');
				expect(withdrawSpy).toHaveBeenCalledOnce();
				expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(CKUSDC_LEDGER);
			});

			// Zero execution, so the unreserve is the deposit and nothing more.
			it('withdraws a killed order’s source back only up to the deposit', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Expired: null }));
				mockBalances({ source: 500_000_000n, destination: ZERO });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					bounds: { ...settleParams.bounds, killedSourceReturn: 300_000_000n }
				});

				expect(settlement.status).toBe('killed');
				expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 300_000_000n })
					})
				);
			});

			it('withdraws a filled Buy’s destination only up to the quantity', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
				mockBalances({ source: ZERO, destination: 5_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap({
					...settleParams,
					bounds: { ...settleParams.bounds, filledDestinationCredit: 2_000_000n }
				});

				expect(settlement.status).toBe('filled');
				expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 2_000_000n })
					})
				);
			});

			// Maker prices, so the proceeds can exceed what the quote promised.
			it('withdraws a filled Sell’s whole destination credit', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
				mockBalances({ source: ZERO, destination: 5_000_000n });
				const withdrawSpy = mockWithdraw();

				await settleOisyTradeSwap({
					...settleParams,
					bounds: { ...settleParams.bounds, filledDestinationCredit: undefined }
				});

				expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 5_000_000n })
					})
				);
			});

			// A killed order has zero execution, so it never credited the destination leg at
			// all. Whatever is there arrived from something else and is not this swap's to
			// move — the mirror of the source cap on the other outcome.
			it('leaves a killed order’s destination credit at the venue', async () => {
				vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Expired: null }));
				mockBalances({ source: 200_000_000n, destination: 5_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap(settleParams);

				expect(settlement.status).toBe('killed');
				expect(withdrawSpy).toHaveBeenCalledOnce();
				expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(ICP_LEDGER);
				expect(settlement.residueStranded).toBeFalsy();
			});
		});

		// An unknown ledger fee says nothing about whether the balance is withdrawable, so
		// it must not share the dust skip: skipping would report the swap settled with the
		// funds still in DEX custody. `IcTokenSchema` requires `fee`, so reaching this at
		// all means constructing a token without one.
		it('fails rather than skipping the withdrawal when the ledger fee is unknown', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue(userOrder({ Filled: null }));
			mockBalances({ source: ZERO, destination: 2_000_000n });
			const withdrawSpy = mockWithdraw();

			const feeless = { ...CKUSDC, fee: undefined } as unknown as IcToken;

			await expect(
				settleOisyTradeSwap({ ...settleParams, destinationToken: feeless })
			).rejects.toThrow(en.trading.deposit.error.unknown_fee);

			expect(withdrawSpy).not.toHaveBeenCalled();
		});

		// "Not found" has two documented spellings and the did never says whether terminal
		// orders are retained, so both resolve from the balances instead — which is what
		// keeps settlement correct either way.
		it.each([
			{
				label: 'an empty result',
				mockOrders: () => vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([])
			},
			{
				label: 'an OrderNotFound error',
				mockOrders: () =>
					vi
						.spyOn(oisyTradeApi, 'getMyOrders')
						.mockRejectedValue(
							new OisyTradeRequestError({ message: 'gone', reason: 'OrderNotFound' })
						)
			}
		])(
			'resolves a fill from the balances when the order reads as $label',
			async ({ mockOrders }) => {
				mockOrders();
				mockBalances({ source: ZERO, destination: 2_000_000n });
				const withdrawSpy = mockWithdraw();

				const settlement = await settleOisyTradeSwap(settleParams);

				expect(settlement.status).toBe('filled');
				expect(ledgerOf(withdrawSpy.mock.calls[0][0])).toBe(CKUSDC_LEDGER);
			}
		);

		it('resolves a kill from the balances when the order is gone', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([]);
			mockBalances({ source: 200_000_000n, destination: ZERO });
			mockWithdraw();

			const { status } = await settleOisyTradeSwap(settleParams);

			expect(status).toBe('killed');
		});

		it('reports an unresolved settlement when nothing is left in custody', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([]);
			mockBalances({ source: ZERO, destination: ZERO });
			const withdrawSpy = mockWithdraw();

			const settlement = await settleOisyTradeSwap(settleParams);

			expect(settlement).toEqual({ status: 'unresolved', withdrawals: [], residueStranded: false });
			expect(withdrawSpy).not.toHaveBeenCalled();
		});

		// Any other canister error is the caller's to handle, not something to swallow into
		// a "nothing to settle" answer.
		it('propagates an order read failure that is not a missing order', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockRejectedValue(
				new OisyTradeTemporaryError({ message: 'busy', reason: 'OperationInProgress' })
			);

			await expect(settleOisyTradeSwap(settleParams)).rejects.toThrow('busy');
		});
	});

	describe('toOisyTradeSettlementBounds', () => {
		const facts = { quantity: 300_000_000n, depositAmount: 9_792_000n, maxSourceRelease: 541_800n };

		it('bounds a Buy on every leg but a Sell’s destination', () => {
			expect(toOisyTradeSettlementBounds({ side: 'buy', ...facts })).toEqual({
				filledSourceRelease: 541_800n,
				filledDestinationCredit: 300_000_000n,
				killedSourceReturn: 9_792_000n
			});

			expect(toOisyTradeSettlementBounds({ side: 'sell', ...facts })).toEqual({
				filledSourceRelease: 541_800n,
				filledDestinationCredit: undefined,
				killedSourceReturn: 9_792_000n
			});
		});

		// The builder invents no ceiling it was not given. Only a Sell reaches it this way:
		// the poller refuses a Buy row whose quantity ref will not parse.
		it('leaves a Buy’s destination unbounded without a quantity', () => {
			expect(
				toOisyTradeSettlementBounds({ side: 'buy', ...facts, quantity: undefined })
					.filledDestinationCredit
			).toBeUndefined();
		});
	});

	describe('fetchOisyTradeSwap', () => {
		// Distinctive values, so the assertions below prove these were carried through from
		// the reviewed quote rather than re-derived from the amount and the pair.
		const sellOrder: OisyTradeResolvedOrder = {
			side: 'sell',
			pair: {
				base: Principal.fromText(ICP_LEDGER),
				quote: Principal.fromText(CKUSDC_LEDGER)
			},
			price: 1_234_000n,
			quantity: 300_000_000n,
			depositAmount: 300_000_000n,
			// A Sell reserves the quantity itself and a full fill transfers all of it, so
			// there is never a source release to withdraw back.
			maxSourceRelease: ZERO
		};

		// A Buy spends the quote token, so the deposit is the order's reserve at the limit
		// price — `price × quantity / 10^baseDecimals` — not the typed amount. It reserves
		// at that limit and fills at the book's, so part of the reserve can come back.
		const buyOrder: OisyTradeResolvedOrder = {
			...sellOrder,
			side: 'buy',
			depositAmount: 3_702_000n,
			maxSourceRelease: 41_000n
		};

		const swapParams = {
			identity: mockIdentity,
			swapId: 'swap-1',
			sourceToken: ICP,
			destinationToken: CKUSDC,
			order: sellOrder
		};

		let approveSpy: MockInstance;
		let depositSpy: MockInstance;
		let addLimitOrderSpy: MockInstance;

		// The refs of the nth row write, keyed — `updateActiveUserTransaction` replaces the
		// whole array each time, so a write is only correct if it carries everything learned
		// so far, not just what it added.
		const rowRefs = (index: number): Partial<Record<string, string>> =>
			toOisyTradeExternalRefsMap(
				vi.mocked(updateActiveUserTransaction).mock.calls[index]?.[0].externalRefs ?? []
			);

		beforeEach(() => {
			vi.mocked(createActiveUserTransaction).mockReset();
			vi.mocked(updateActiveUserTransaction).mockReset();

			vi.spyOn(appConstants, 'OISY_TRADE_CANISTER_ID', 'get').mockImplementation(() => 'aaaaa-aa');

			approveSpy = vi.spyOn(icrcLedgerApi, 'approve').mockResolvedValue(1n);
			depositSpy = vi.spyOn(oisyTradeApi, 'deposit').mockResolvedValue({ block_index: 7n });
			addLimitOrderSpy = vi.spyOn(oisyTradeApi, 'addLimitOrder').mockResolvedValue('order-1');

			vi.spyOn(walletUtils, 'waitAndTriggerWallet').mockResolvedValue(undefined);

			// Filled and credited, which is the happy path every test below starts from.
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([
				{ id: 'order-1', order: { status: { Filled: null } }, pair: {} }
			] as unknown as UserOrder[]);
			// The first read is the pre-deposit baseline — nothing on the DEX yet — and
			// every read after it sees what the fill credited. Returning the credited
			// balance to the baseline read as well would make it look like a holding the
			// user already had, and settlement would correctly leave it alone.
			vi.spyOn(oisyTradeApi, 'getBalances')
				.mockResolvedValueOnce([])
				.mockResolvedValue([
					{
						token: { id: { ledger_id: Principal.fromText(CKUSDC_LEDGER) } },
						balance: { free: 2_000_000n, reserved: ZERO }
					}
				] as unknown as UserTokenBalance[]);
			vi.spyOn(oisyTradeApi, 'withdraw').mockResolvedValue({ block_index: 42n });
		});

		const run = (params = {}) =>
			fetchOisyTradeSwap({ ...swapParams, progress: vi.fn(), ...params });

		// `mockResolvedValueOnce` queues survive re-spying, so a test supplying its own
		// sequence of balance reads has to clear the one `beforeEach` queued — otherwise
		// its first value lands on the baseline read and everything shifts by one.
		const resetBalanceReads = () => {
			const spy = vi.spyOn(oisyTradeApi, 'getBalances');
			spy.mockReset();

			return spy;
		};

		// Ordering, not just presence. Every other provider opens its row once the funds
		// have irreversibly left the wallet, because for them the only thing left to do is
		// watch. Here the row *is* the recovery record: it is what tells a later session
		// which token to pull back out of DEX custody, so it has to exist before the
		// deposit that puts it there.
		it('opens the recovery record before the first canister call', async () => {
			const calls: string[] = [];

			vi.mocked(createActiveUserTransaction).mockImplementation(() => {
				calls.push('createRow');

				return Promise.resolve(mockActiveUserTransaction);
			});
			approveSpy.mockImplementation(() => {
				calls.push('approve');

				return Promise.resolve(1n);
			});
			depositSpy.mockImplementation(() => {
				calls.push('deposit');

				return Promise.resolve({ block_index: 7n });
			});

			await run();

			expect(calls).toEqual(['createRow', 'approve', 'deposit']);
		});

		// The one place this integration inverts every other provider's rule, which open
		// their rows best-effort and never surface a tracking failure as a swap failure.
		// Proceeding without the record is exactly the stranded-funds case it prevents.
		it('aborts without depositing when the recovery record cannot be opened', async () => {
			vi.mocked(createActiveUserTransaction).mockRejectedValue(new Error('backend down'));
			vi.spyOn(consoleUtils, 'consoleError').mockImplementation(() => undefined);

			await expect(run()).rejects.toMatchObject({
				name: 'OisyTradeSwapError',
				kind: 'not_trackable',
				message: en.swap.error.oisy_trade_not_trackable
			});

			expect(approveSpy).not.toHaveBeenCalled();
			expect(depositSpy).not.toHaveBeenCalled();
		});

		// The order parameters and the baseline are fixed at creation: the poller reads
		// them back in a later session, where the book has moved and the account-wide
		// balance no longer says what this order put there.
		it('snapshots the reviewed order and the pre-deposit baseline onto the row', async () => {
			resetBalanceReads().mockResolvedValue([
				{
					token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
					balance: { free: 50_000_000n, reserved: ZERO }
				}
			] as unknown as UserTokenBalance[]);

			await run();

			expect(createActiveUserTransaction).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					id: 'swap-1',
					data: {
						OisyTrade: {
							side: { Sell: null },
							source_token: { Icrc: Principal.fromText(ICP_LEDGER) },
							dest_token: { Icrc: Principal.fromText(CKUSDC_LEDGER) },
							amount: sellOrder.depositAmount
						}
					}
				})
			);

			const refs = toOisyTradeExternalRefsMap(
				vi.mocked(createActiveUserTransaction).mock.calls[0][0].externalRefs
			);

			expect(refs).toEqual(
				expect.objectContaining({
					[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_PRICE]: `${sellOrder.price}`,
					[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_QUANTITY]: `${sellOrder.quantity}`,
					[OISY_TRADE_EXTERNAL_REF_KEYS.BASELINE_SOURCE_FREE]: '50000000',
					[OISY_TRADE_EXTERNAL_REF_KEYS.BASELINE_DEST_FREE]: '0',
					[OISY_TRADE_EXTERNAL_REF_KEYS.SOURCE_TOKEN_SYMBOL]: ICP.symbol,
					[OISY_TRADE_EXTERNAL_REF_KEYS.DESTINATION_TOKEN_SYMBOL]: CKUSDC.symbol
				})
			);
			// No settlement pointer exists yet, and the poller tells an abandoned row from a
			// stalled one by exactly their absence.
			expect(refs[OISY_TRADE_EXTERNAL_REF_KEYS.DEPOSIT_BLOCK_INDEX]).toBeUndefined();
			expect(refs[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_ID]).toBeUndefined();
		});

		// Taken from the caller rather than re-derived here, as Chain Fusion's is, so the
		// row's USD snapshot is the same figure the wizard sent with `swap_submitted` for
		// this swap. Deriving it twice made the two disagree.
		it('snapshots the USD value the caller passed in', async () => {
			await fetchOisyTradeSwap({
				...swapParams,
				progress: () => undefined,
				usdSourceValue: '42.5'
			});

			expect(
				toOisyTradeExternalRefsMap(
					vi.mocked(createActiveUserTransaction).mock.calls[0][0].externalRefs
				)[OISY_TRADE_EXTERNAL_REF_KEYS.USD_SOURCE_VALUE]
			).toBe('42.5');
		});

		it('records the deposit and then the order id as it learns them', async () => {
			await run();

			// The funds are in DEX custody from the deposit onwards, which is what
			// `Executing` records — and the poller matches on non-terminal, not on `Pending`.
			expect(vi.mocked(updateActiveUserTransaction).mock.calls[0][0]).toEqual(
				expect.objectContaining({ id: 'swap-1', status: { Executing: null } })
			);
			expect(rowRefs(0)[OISY_TRADE_EXTERNAL_REF_KEYS.DEPOSIT_BLOCK_INDEX]).toBe('7');
			expect(rowRefs(0)[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_ID]).toBeUndefined();

			expect(rowRefs(1)[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_ID]).toBe('order-1');
			// Carried forward, not replaced: the update writes the whole ref array.
			expect(rowRefs(1)[OISY_TRADE_EXTERNAL_REF_KEYS.DEPOSIT_BLOCK_INDEX]).toBe('7');
		});

		// This session settles the swap, so it closes its own row rather than leaving a
		// resolved one for the poller to rediscover — and claims the row's terminal side
		// effects, because the wizard fires the swap funnel's event itself. Without that
		// claim the Active User Transactions loader would report the same swap a second
		// time.
		it('closes its own row and claims its terminal side effects', async () => {
			const markSpy = vi.spyOn(activeUserTransactionsStore, 'markTerminalSideEffectsApplied');

			await run();

			expect(vi.mocked(updateActiveUserTransaction).mock.calls.at(-1)?.[0]).toEqual(
				expect.objectContaining({ id: 'swap-1', status: { Succeeded: null } })
			);
			expect(markSpy).toHaveBeenCalledExactlyOnceWith({ ids: ['swap-1'] });
		});

		// The claim lands under whichever account the store holds, which an account switch during
		// settlement can change. The write itself says the outcome is reported here, so it leaves no
		// marker for a later load of the swap's own account to report from.
		it('closes its row with a write whose outcome it reports itself', async () => {
			await run();

			expect(vi.mocked(updateActiveUserTransaction).mock.calls.at(-1)?.[0]).toEqual(
				expect.objectContaining({ status: { Succeeded: null }, outcomeReportedByCaller: true })
			);
			expect(vi.mocked(updateActiveUserTransaction).mock.calls[0][0]).not.toHaveProperty(
				'outcomeReportedByCaller'
			);
		});

		// The claim has to land *before* the terminal write, not after it.
		// `updateActiveUserTransaction` upserts the row into the store before it resolves,
		// and the loader's terminal-side-effects `$effect` flushes on that upsert — so a
		// claim made afterwards loses the race and the loader reports the swap a second
		// time. Asserted on ordering rather than on the claim's presence, because the bug
		// this guards is invisible to a presence check.
		it('claims the row before the write that closes it', async () => {
			const order: string[] = [];

			vi.spyOn(activeUserTransactionsStore, 'markTerminalSideEffectsApplied').mockImplementation(
				() => {
					order.push('claim');
				}
			);
			vi.mocked(updateActiveUserTransaction).mockImplementation(({ status }) => {
				order.push(nonNullish(status) && 'Succeeded' in status ? 'close' : 'write');

				return Promise.resolve();
			});

			await run();

			expect(order.indexOf('claim')).toBeLessThan(order.indexOf('close'));
		});

		// A row is only ever *deleted* when it is still `Pending` and holds no deposit ref.
		// A lost `Executing` write would leave a funded row in exactly that state, so every
		// later write re-sends the highest status reached and repairs it — the backend
		// accepts a same-status update.
		it('repairs a lost Executing write with the next one', async () => {
			vi.spyOn(consoleUtils, 'consoleError').mockImplementation(() => undefined);
			vi.mocked(updateActiveUserTransaction)
				.mockRejectedValueOnce(new Error('backend blip'))
				.mockResolvedValue();

			await run();

			expect(vi.mocked(updateActiveUserTransaction).mock.calls[1][0]).toEqual(
				expect.objectContaining({ id: 'swap-1', status: { Executing: null } })
			);
			expect(rowRefs(1)[OISY_TRADE_EXTERNAL_REF_KEYS.DEPOSIT_BLOCK_INDEX]).toBe('7');
			expect(rowRefs(1)[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_ID]).toBe('order-1');
		});

		// Settlement stays in this session, which is what a fill-or-kill order affords and
		// what keeps two OISY Trade swaps from overlapping on the venue's shared free
		// balance. The modal is open until the funds are back in the wallet.
		it('settles in session rather than handing off to the row', async () => {
			const getMyOrdersSpy = vi.spyOn(oisyTradeApi, 'getMyOrders');
			const withdrawSpy = vi.spyOn(oisyTradeApi, 'withdraw');

			await run();

			expect(getMyOrdersSpy).toHaveBeenCalled();
			expect(withdrawSpy).toHaveBeenCalled();
		});

		it('submits a fill-or-kill order at the reviewed price and quantity', async () => {
			await run();

			expect(addLimitOrderSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					request: {
						pair: sellOrder.pair,
						side: { Sell: null },
						quantity: sellOrder.quantity,
						price: sellOrder.price,
						time_in_force: [{ FillOrKill: null }]
					}
				})
			);
		});

		it('deposits exactly the ordered quantity on a sell', async () => {
			await run();

			expect(depositSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					request: expect.objectContaining({ amount: sellOrder.quantity })
				})
			);
			// The allowance has to cover the `icrc2_transfer_from` fee on top of the amount.
			expect(approveSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ amount: sellOrder.quantity + ICP.fee })
			);
		});

		// The unorderable slice of the typed amount never leaves the wallet: the user pays
		// slightly less than they typed rather than receiving less than they were quoted.
		it('deposits the order reserve rather than the typed amount on a buy', async () => {
			await run({ order: buyOrder });

			expect(depositSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					request: expect.objectContaining({ amount: buyOrder.depositAmount })
				})
			);
			// Snapshotted from the reviewed offer, because the book it was derived from has
			// moved by the time a later session settles this row.
			expect(
				toOisyTradeExternalRefsMap(
					vi.mocked(createActiveUserTransaction).mock.calls[0][0].externalRefs
				)[OISY_TRADE_EXTERNAL_REF_KEYS.MAX_SOURCE_RELEASE]
			).toBe(`${buyOrder.maxSourceRelease}`);
		});

		// End to end: the reviewed order is what bounds settlement, not the balance read.
		it('withdraws a filled Buy’s destination within the reviewed quantity', async () => {
			resetBalanceReads()
				.mockResolvedValueOnce([])
				.mockResolvedValue([
					{
						token: { id: { ledger_id: Principal.fromText(CKUSDC_LEDGER) } },
						balance: { free: buyOrder.quantity * 2n, reserved: ZERO }
					}
				] as unknown as UserTokenBalance[]);
			const withdrawSpy = vi
				.spyOn(oisyTradeApi, 'withdraw')
				.mockResolvedValue({ block_index: 42n });

			await run({ order: buyOrder });

			expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					request: expect.objectContaining({ amount: buyOrder.quantity })
				})
			);
		});

		it('walks the progress steps and enables the destination token', async () => {
			const progress = vi.fn();
			const enableDestinationToken = vi.fn().mockResolvedValue(undefined);

			await run({ progress, enableDestinationToken });

			// The withdraw step is the flow's own: settlement runs in session, with the modal
			// open until the destination token is back in the wallet.
			expect(progress.mock.calls.flat()).toEqual([
				ProgressStepsSwap.APPROVE,
				ProgressStepsSwap.SWAP,
				ProgressStepsSwap.WITHDRAW,
				ProgressStepsSwap.UPDATE_UI
			]);
			// Enabled on arrival, since the balance is already there by the time this runs.
			expect(enableDestinationToken).toHaveBeenCalledOnce();
		});

		// A swap-placed order genuinely is a deposit and a limit order, so dropping either
		// event would leave a hole in the Trading funnel proportional to Swap's success.
		it('fires both Trading funnels alongside the swap', async () => {
			const depositSpyTracker = vi.spyOn(tradingAnalytics, 'trackDepositWithdraw');
			const orderSpyTracker = vi.spyOn(tradingAnalytics, 'trackLimitOrder');

			await run();

			expect(depositSpyTracker).toHaveBeenCalledWith(
				expect.objectContaining({
					direction: 'deposit',
					resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS,
					token: ICP.symbol
				})
			);
			expect(orderSpyTracker).toHaveBeenCalledWith(
				expect.objectContaining({
					action: 'create',
					orderType: 'FOK',
					side: 'sell',
					resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS
				})
			);
		});

		// Ordering, not just presence: the deposit credits the source leg, so a baseline
		// taken after it would make a killed order's returned reserve look like a balance
		// the user already had and leave it on the DEX.
		it('reads the balance baseline before depositing', async () => {
			const calls: string[] = [];

			resetBalanceReads().mockImplementation(() => {
				calls.push('getBalances');

				return Promise.resolve([
					{
						token: { id: { ledger_id: Principal.fromText(CKUSDC_LEDGER) } },
						balance: { free: 2_000_000n, reserved: ZERO }
					}
				] as unknown as UserTokenBalance[]);
			});
			depositSpy.mockImplementation(() => {
				calls.push('deposit');

				return Promise.resolve({ block_index: 7n });
			});

			await run();

			expect(calls[0]).toBe('getBalances');
			expect(calls.indexOf('deposit')).toBeGreaterThan(0);
		});

		// The row is left `Pending` with neither pointer, which is precisely what the poller
		// reads as "never started": nothing moved, so it deletes the row rather than
		// reporting a failure about funds that never left the wallet.
		it('never places an order when the deposit fails, and marks the row with nothing', async () => {
			depositSpy.mockRejectedValue(new Error('deposit failed'));

			await expect(run()).rejects.toThrow('deposit failed');

			expect(addLimitOrderSpy).not.toHaveBeenCalled();
			expect(updateActiveUserTransaction).not.toHaveBeenCalled();
		});

		// The one case unlike every other provider: the swap failed, but the funds came
		// back. The error is raised only *after* the source token has been withdrawn, so
		// the user is never told the swap failed while their money is still in someone
		// else's custody.
		it('withdraws the source back before reporting a killed order', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([
				{ id: 'order-1', order: { status: { Expired: null } }, pair: {} }
			] as unknown as UserOrder[]);
			const withdrawSpy = vi
				.spyOn(oisyTradeApi, 'withdraw')
				.mockResolvedValue({ block_index: 42n });
			// Baseline first (nothing held), then the source the kill released back.
			resetBalanceReads()
				.mockResolvedValueOnce([])
				.mockResolvedValue([
					{
						token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
						balance: { free: 300_000_000n, reserved: ZERO }
					}
				] as unknown as UserTokenBalance[]);

			const progress = vi.fn();
			const enableDestinationToken = vi.fn();
			const walletSpy = vi.spyOn(walletUtils, 'waitAndTriggerWallet');

			await expect(run({ progress, enableDestinationToken })).rejects.toMatchObject({
				name: 'OisyTradeSwapError',
				kind: 'killed',
				message: en.swap.error.oisy_trade_order_killed
			});

			expect(withdrawSpy).toHaveBeenCalledOnce();
			expect(withdrawSpy.mock.calls[0][0].request.token_id.ledger_id.toText()).toBe(ICP_LEDGER);
			// The recovered balance is refreshed, but the destination token never arrived:
			// nothing enables it and the progress bar never reaches the final step.
			expect(walletSpy).toHaveBeenCalledOnce();
			expect(enableDestinationToken).not.toHaveBeenCalled();
			expect(progress).not.toHaveBeenCalledWith(ProgressStepsSwap.UPDATE_UI);
			// And this session closes its own row, so the loader reports nothing twice.
			expect(vi.mocked(updateActiveUserTransaction).mock.calls.at(-1)?.[0]).toEqual(
				expect.objectContaining({
					status: { Failed: null },
					error: en.swap.error.oisy_trade_order_killed
				})
			);
		});

		// Nothing left in custody and nothing that says how the order ended: the error asks
		// the user to check the Trading tab, and since nothing was withdrawn there is no
		// wallet change to refresh and no destination token to enable.
		it('reports an unresolved settlement without refreshing or enabling anything', async () => {
			vi.spyOn(oisyTradeApi, 'getMyOrders').mockResolvedValue([]);
			resetBalanceReads().mockResolvedValue([]);
			const walletSpy = vi.spyOn(walletUtils, 'waitAndTriggerWallet');
			const enableDestinationToken = vi.fn();

			await expect(run({ enableDestinationToken })).rejects.toMatchObject({
				name: 'OisyTradeSwapError',
				kind: 'unresolved',
				message: en.swap.error.oisy_trade_settlement_unresolved
			});

			expect(walletSpy).not.toHaveBeenCalled();
			expect(enableDestinationToken).not.toHaveBeenCalled();
		});

		// The hybrid seam. The primary arrived, so the user is done waiting and the modal
		// reports success — but a leg this attempt could not move is still owed, so the row
		// stays non-terminal and unclaimed for the poller to finish. That is the only thing
		// the Active User Transaction row still settles.
		it('leaves the row to the poller when a leg is still owed', async () => {
			const consoleErrorSpy = vi
				.spyOn(consoleUtils, 'consoleError')
				.mockImplementation(() => undefined);
			const markSpy = vi.spyOn(activeUserTransactionsStore, 'markTerminalSideEffectsApplied');

			// A filled Buy whose price improvement released part of the source reserve. The
			// balance holds more than that, as it would if another of the caller's orders had
			// filled meanwhile, so what is attempted is the release the offer bounded —
			// `buyOrder.maxSourceRelease`, above the ledger fee and so genuinely owed.
			resetBalanceReads()
				.mockResolvedValueOnce([])
				.mockResolvedValue([
					{
						token: { id: { ledger_id: Principal.fromText(CKUSDC_LEDGER) } },
						balance: { free: 2_000_000n, reserved: ZERO }
					},
					{
						token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
						balance: { free: 100_000_000n, reserved: ZERO }
					}
				] as unknown as UserTokenBalance[]);
			const residueError = new OisyTradeRequestError({
				message: 'ledger blew up',
				reason: 'InternalError'
			});
			vi.spyOn(oisyTradeApi, 'withdraw')
				.mockResolvedValueOnce({ block_index: 42n })
				.mockRejectedValue(residueError);

			// The destination arrived, so the swap itself succeeded.
			await expect(run({ order: buyOrder })).resolves.toBeUndefined();

			expect(consoleErrorSpy).toHaveBeenCalledWith(residueError);
			// No terminal write: the row is the poller's to finish, because retrying the
			// residue is the only thing that will bring it home. Every write this flow made
			// stayed `Executing` — each one re-sends the highest status reached, so there
			// are several, and none of them closed the row.
			expect(
				vi
					.mocked(updateActiveUserTransaction)
					.mock.calls.map(([{ status }]) => status)
					.filter(nonNullish)
					.every((status) => 'Executing' in status)
			).toBeTruthy();
			// Claimed all the same. This session has already reported the outcome — the
			// destination arrived and the wizard fires its own success event — so the loader
			// must stay quiet when the poller eventually closes the row, or the same swap is
			// counted twice.
			expect(markSpy).toHaveBeenCalledWith({ ids: ['swap-1'] });
		});

		// The canister replying with an `Err` means the order was definitively not
		// accepted: the deposit sits in free balance with no order reserving it, and
		// rethrowing would return the wizard to Review with the funds still in DEX
		// custody — where a retry's fresh baseline would classify them as a holding no
		// later settlement sweeps.
		describe('an order the canister rejected', () => {
			beforeEach(() => {
				addLimitOrderSpy.mockRejectedValue(
					new OisyTradeRequestError({ message: 'off grid', reason: 'InvalidQuantity' })
				);

				// Baseline first — the user already holds some source on the DEX — then
				// what the deposit added on top of it.
				resetBalanceReads()
					.mockResolvedValueOnce([
						{
							token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
							balance: { free: 50_000_000n, reserved: ZERO }
						}
					] as unknown as UserTokenBalance[])
					.mockResolvedValue([
						{
							token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
							balance: { free: 350_000_000n, reserved: ZERO }
						}
					] as unknown as UserTokenBalance[]);
			});

			it('recovers the deposit before reporting the rejection', async () => {
				const withdrawSpy = vi.spyOn(oisyTradeApi, 'withdraw');
				const walletSpy = vi.spyOn(walletUtils, 'waitAndTriggerWallet');
				const getMyOrdersSpy = vi.spyOn(oisyTradeApi, 'getMyOrders');
				const enableDestinationToken = vi.fn();
				const progress = vi.fn();

				await expect(run({ progress, enableDestinationToken })).rejects.toMatchObject({
					name: 'OisyTradeSwapError',
					kind: 'not_placed',
					message: en.swap.error.oisy_trade_order_not_placed
				});

				// Only what the deposit added — never the account-wide free balance, part
				// of which the user funded from the Trading tab.
				expect(withdrawSpy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						request: expect.objectContaining({ amount: 300_000_000n })
					})
				);
				expect(withdrawSpy.mock.calls[0][0].request.token_id.ledger_id.toText()).toBe(ICP_LEDGER);

				// No order exists, so there is nothing to settle; the recovered source
				// balance is refreshed, and the destination token the user never received
				// is neither enabled nor reached in the progress bar.
				expect(getMyOrdersSpy).not.toHaveBeenCalled();
				expect(walletSpy).toHaveBeenCalledOnce();
				expect(enableDestinationToken).not.toHaveBeenCalled();
				expect(progress.mock.calls.flat()).toEqual([
					ProgressStepsSwap.APPROVE,
					ProgressStepsSwap.SWAP
				]);
			});

			// Nothing is left to settle once the deposit is back, so the row is closed here
			// rather than left for the poller to re-derive from balances that no longer
			// hold anything.
			it('closes the row as failed once the deposit is recovered', async () => {
				await expect(run()).rejects.toMatchObject({ kind: 'not_placed' });

				expect(vi.mocked(updateActiveUserTransaction).mock.calls.at(-1)?.[0]).toEqual(
					expect.objectContaining({
						id: 'swap-1',
						status: { Failed: null },
						error: en.swap.error.oisy_trade_order_not_placed
					})
				);
			});

			it('reports a failed recovery pointing at the Trading tab', async () => {
				const recoveryError = new OisyTradeRequestError({
					message: 'nope',
					reason: 'InsufficientBalance'
				});
				vi.spyOn(oisyTradeApi, 'withdraw').mockRejectedValue(recoveryError);
				const consoleErrorSpy = vi
					.spyOn(consoleUtils, 'consoleError')
					.mockImplementation(() => undefined);
				const walletSpy = vi.spyOn(walletUtils, 'waitAndTriggerWallet');
				const markSpy = vi.spyOn(activeUserTransactionsStore, 'markTerminalSideEffectsApplied');

				await expect(run()).rejects.toMatchObject({
					name: 'OisyTradeSwapError',
					kind: 'recovery_failed',
					message: en.swap.error.oisy_trade_recovery_failed
				});

				// The funds are still in DEX custody, so there is no wallet change to show.
				expect(walletSpy).not.toHaveBeenCalled();
				expect(consoleErrorSpy).toHaveBeenCalledWith(recoveryError);
				// The wizard has reported this outcome, so the row's side effects are claimed
				// even though it stays open — otherwise the loader would count the same swap
				// again when the poller eventually closes it.
				expect(markSpy).toHaveBeenCalledExactlyOnceWith({ ids: ['swap-1'] });
				// And the row is deliberately left non-terminal — a deposit ref, no order id
				// — which is the signature the poller retries this same withdrawal from.
				// Terminalizing it here would strand the balance with nothing watching it.
				expect(
					vi
						.mocked(updateActiveUserTransaction)
						.mock.calls.map(([{ status }]) => status)
						.filter(nonNullish)
				).toEqual([{ Executing: null }]);
			});
		});

		// A failure that is not the canister's `Err` reply is ambiguous — the call may
		// have landed and only the reply been lost, so an order may exist with the
		// reserve locked. Withdrawing here could race that live order, so the error
		// propagates untouched and the row is left as the poller's stalled-deposit case:
		// `Executing`, with a deposit ref and no order id.
		it('rethrows an ambiguous placement failure without touching the deposit', async () => {
			addLimitOrderSpy.mockRejectedValue(new Error('reply lost'));
			const withdrawSpy = vi.spyOn(oisyTradeApi, 'withdraw');
			const walletSpy = vi.spyOn(walletUtils, 'waitAndTriggerWallet');

			await expect(run()).rejects.toThrow('reply lost');

			expect(withdrawSpy).not.toHaveBeenCalled();
			expect(walletSpy).not.toHaveBeenCalled();

			expect(updateActiveUserTransaction).toHaveBeenCalledOnce();
			expect(rowRefs(0)[OISY_TRADE_EXTERNAL_REF_KEYS.DEPOSIT_BLOCK_INDEX]).toBe('7');
			expect(rowRefs(0)[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_ID]).toBeUndefined();
		});

		// The only loop left in the foreground: settlement's belongs to the poller now, but
		// the deposit recovery has no row driving it — it has to finish inside the flow
		// that started it, or the wizard reports a rejection with the funds still out.
		describe('retrying the deposit recovery', () => {
			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			// The recovery withdrawal honours the same retry policy as settlement, and for
			// the same reason: giving up on a transient failure would end the flow with
			// the funds still in DEX custody and nothing watching them.
			it('retries a retryable recovery failure after a rejected order', async () => {
				addLimitOrderSpy.mockRejectedValue(
					new OisyTradeRequestError({ message: 'off grid', reason: 'InvalidQuantity' })
				);
				resetBalanceReads()
					.mockResolvedValueOnce([])
					.mockResolvedValue([
						{
							token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
							balance: { free: 300_000_000n, reserved: ZERO }
						}
					] as unknown as UserTokenBalance[]);
				const withdrawSpy = vi
					.spyOn(oisyTradeApi, 'withdraw')
					.mockRejectedValueOnce(
						new OisyTradeTemporaryError({ message: 'busy', reason: 'OperationInProgress' })
					)
					.mockResolvedValue({ block_index: 42n });

				const promise = run();
				// The flow rejects while the timers below advance, which would otherwise
				// fire as an unhandled rejection; the assertion re-awaits the same promise.
				promise.catch(() => undefined);

				// The retry's sleep is scheduled deep in a promise chain, so a single
				// advance can complete before the timer even exists. `vi.waitFor` advances
				// the fake timers by `interval` on every check, which reaches it
				// deterministically — provided each step covers the whole poll interval.
				await vi.waitFor(() => expect(withdrawSpy).toHaveBeenCalledTimes(2), {
					interval: OISY_TRADE_SWAP_SETTLE_POLL_INTERVAL_MILLIS,
					timeout: 4 * OISY_TRADE_SWAP_SETTLE_POLL_INTERVAL_MILLIS
				});

				await expect(promise).rejects.toMatchObject({
					name: 'OisyTradeSwapError',
					kind: 'not_placed'
				});
			});

			// No timer advance: a non-retryable failure ends the recovery on the first
			// attempt, which is exactly the difference from the test above.
			it('gives up on a recovery failure that is not retryable', async () => {
				addLimitOrderSpy.mockRejectedValue(
					new OisyTradeRequestError({ message: 'off grid', reason: 'InvalidQuantity' })
				);
				vi.spyOn(consoleUtils, 'consoleError').mockImplementation(() => undefined);
				resetBalanceReads()
					.mockResolvedValueOnce([])
					.mockResolvedValue([
						{
							token: { id: { ledger_id: Principal.fromText(ICP_LEDGER) } },
							balance: { free: 300_000_000n, reserved: ZERO }
						}
					] as unknown as UserTokenBalance[]);
				const withdrawSpy = vi
					.spyOn(oisyTradeApi, 'withdraw')
					.mockRejectedValue(
						new OisyTradeRequestError({ message: 'nope', reason: 'InsufficientBalance' })
					);

				await expect(run()).rejects.toMatchObject({ kind: 'recovery_failed' });

				expect(withdrawSpy).toHaveBeenCalledOnce();
			});
		});
	});
});
