import type { ActiveUserTransactionStatus } from '$declarations/backend/backend.did';
import type {
	OrderId,
	OrderRecord,
	OrderStatus,
	TradingPairInfo,
	UserTokenBalance
} from '$declarations/oisy_trade/oisy_trade.did';
import type { IcToken } from '$icp/types/ic-token';
import { getTokenFee } from '$icp/utils/token.utils';
import {
	getBalances,
	getMyOrders,
	getOrderBookDepth,
	getTradingPairs,
	withdraw
} from '$lib/api/oisy-trade.api';
import { OisyTradeError } from '$lib/canisters/oisy-trade.errors';
import { ZERO } from '$lib/constants/app.constants';
import { OISY_TRADE_SWAP_SETTLE_POLL_INTERVAL_MILLIS } from '$lib/constants/oisy-trade.constants';
import { exchanges } from '$lib/derived/exchange.derived';
import { PLAUSIBLE_EVENT_RESULT_STATUSES } from '$lib/enums/plausible';
import { ProgressStepsSwap } from '$lib/enums/progress-steps';
import {
	createActiveUserTransaction,
	updateActiveUserTransaction
} from '$lib/services/active-user-transactions.services';
import { approveAndDepositOisyTrade } from '$lib/services/oisy-trade.deposit.services';
import { placeLimitOrder } from '$lib/services/oisy-trade.services';
import { OisyTradeSwapError } from '$lib/services/swap-errors.services';
import { trackDepositWithdraw, trackLimitOrder } from '$lib/services/trading-analytics.services';
import { activeUserTransactionsStore } from '$lib/stores/active-user-transactions.store';
import { i18n } from '$lib/stores/i18n.store';
import { oisyTradeStore } from '$lib/stores/oisy-trade.store';
import {
	OISY_TRADE_EXTERNAL_REF_KEYS,
	type OisyTradeExternalRefKey,
	type OisyTradeFee,
	type OisyTradeQuote,
	type OisyTradeQuoteResult,
	type OisyTradeResolvedOrder
} from '$lib/types/oisy-trade-swap';
import { SwapProvider, type SwapMappedResult, type SwapQuoteObserver } from '$lib/types/swap';
import { consoleError } from '$lib/utils/console.utils';
import { replaceIcErrorFields } from '$lib/utils/error.utils';
import {
	toOisyTradeData,
	toOisyTradeDisplayRefs,
	toOisyTradeExternalRefs
} from '$lib/utils/oisy-trade-active-tx.utils';
import {
	findOisyTradePair,
	oisyTradeAmountObjection,
	oisyTradeObjectionMinimum,
	oisyTradeSupportedSourceTokens,
	resolveOisyTradeOrder,
	toOisyTradeCandidSide,
	toOisyTradePairTable
} from '$lib/utils/oisy-trade-swap.utils';
import { toPairView, toTradingPair, type LimitOrderSide } from '$lib/utils/oisy-trade.utils';
import { waitAndTriggerWallet } from '$lib/utils/wallet.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';
import { formatUnits } from 'ethers/utils';
import { get } from 'svelte/store';

const BASIS_POINTS = 10_000n;

/**
 * Fetches the pair table, caches it, and reports which ledgers OISY Trade can
 * quote as a source.
 *
 * Deliberately not `loadOisyTrade`, which also fetches supported tokens,
 * balances and up to five pages of order history — none of which the quote path
 * reads. The write goes through `setPairs` so it cannot clobber whatever the
 * Trading tab has loaded.
 *
 * `resolveProviderGroup` substitutes an empty set when this throws, which is the
 * correct degradation: an empty source set means the provider contributes
 * nothing and `getSupportedDestinations` returns `undefined` — no offer, no error.
 */
export const loadOisyTradeSwapPairs = async ({
	identity
}: {
	identity: Identity;
}): Promise<Set<string>> => {
	const pairs = await getTradingPairs({
		identity,
		nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity
	});

	oisyTradeStore.setPairs(pairs);

	return oisyTradeSupportedSourceTokens(toOisyTradePairTable(pairs));
};

/** The cached table, narrowed to actively-trading pairs. */
export const oisyTradeSwapPairTable = (): TradingPairInfo[] =>
	toOisyTradePairTable(get(oisyTradeStore).pairs ?? []);

// Rounded **up**, so the offer is never a base unit more than the venue will pay.
// The displayed amount is a floor the user is entitled to, and every rounding on
// the way to it has to lean the same way.
const takerFeeAmount = ({ gross, takerFeeBps }: { gross: bigint; takerFeeBps: number }): bigint =>
	(gross * BigInt(takerFeeBps) + BASIS_POINTS - 1n) / BASIS_POINTS;

/**
 * Quotes a fill-or-kill order against the live book, or the reason there is none.
 *
 * Returns `ok: false` rather than throwing on every "cannot quote" case — no
 * pair, a halted pair, an unorderable amount, a book too thin, a missing ledger
 * fee. The fan-out discards rejections anyway, but a rejection keeps a non-offer
 * out of the error analytics, where it would read as a broken provider rather than
 * an absent one.
 *
 * A depth query that *fails*, by contrast, is allowed to throw: that is a broken
 * provider and belongs in the per-provider `SWAP_OFFER` analytics, where an empty
 * result would hide it. `fetchSwapAmountsICP` settles every provider's promise
 * independently, so it costs no sibling its offer.
 *
 * The book is fetched last, after every disqualification that does not need it, so
 * an unquotable pair costs no canister call. An amount the pair alone refuses still
 * fetches it: only the book can tell whether any amount would get an offer.
 */
export const fetchOisyTradeQuote = async ({
	identity,
	sourceToken,
	destinationToken,
	sourceAmount,
	onProviderParticipating
}: SwapQuoteObserver & {
	identity: Identity;
	sourceToken: IcToken;
	destinationToken: IcToken;
	sourceAmount: bigint;
}): Promise<OisyTradeQuoteResult> => {
	const table = oisyTradeSwapPairTable();
	const pair = findOisyTradePair({ sourceToken, destinationToken, table });

	if (isNullish(pair)) {
		return { ok: false };
	}

	const sourceLedgerFee = getTokenFee(sourceToken);
	const destinationLedgerFee = getTokenFee(destinationToken);

	if (isNullish(sourceLedgerFee) || isNullish(destinationLedgerFee)) {
		return { ok: false };
	}

	// The two objections the pair settles on its own — a Sell below one lot on a pair
	// with no floor, a Buy spending less than `min_notional`. Both are certain, so the
	// walk is skipped; the book still says what to name.
	const objection = oisyTradeAmountObjection({ sourceToken, amount: sourceAmount, pair });

	// `limit` unset takes the canister's 100 levels per side. A walk that runs out
	// of levels reports a book too thin, which is pessimistic rather than wrong on a
	// book deeper than that — and no real pair is expected to be.
	onProviderParticipating?.(SwapProvider.OISY_TRADE);

	const depth = await getOrderBookDepth({
		identity,
		request: { trading_pair: toTradingPair(pair), limit: [] },
		nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity
	});

	const pairView = toPairView(pair);

	// Both destination-denominated fees come out of what the user receives: the
	// venue withholds its taker fee from the credited transfer, and `withdraw`
	// deducts the ledger fee from the amount it pays out.
	const settle = (gross: bigint): { takerFee: bigint; receiveAmount: bigint } => {
		const takerFee = takerFeeAmount({ gross, takerFeeBps: pairView.takerFeeBps });

		return { takerFee, receiveAmount: gross - takerFee - destinationLedgerFee };
	};

	// A minimum comes from the book alone, which knows no fees. It is named only where an
	// order at `orderAmount` would leave the user something, or entering it would still be
	// refused below, for receiving nothing.
	const rejectNaming = ({
		minSourceAmount,
		orderAmount = minSourceAmount
	}: {
		minSourceAmount?: bigint;
		orderAmount?: bigint;
	}): OisyTradeQuoteResult => {
		if (isNullish(minSourceAmount) || isNullish(orderAmount)) {
			return { ok: false };
		}

		const atMinimum = resolveOisyTradeOrder({ sourceToken, amount: orderAmount, depth, pair });

		return atMinimum.ok && settle(atMinimum.gross).receiveAmount > ZERO
			? { ok: false, minSourceAmount }
			: { ok: false };
	};

	// The walk would refuse the amount anyway, but what to name still depends on the book:
	// the floor or the lot, one lot's cost where that is above a Buy's floor, or nothing
	// where no order would fill at all.
	if (nonNullish(objection)) {
		return rejectNaming(oisyTradeObjectionMinimum({ sourceToken, depth, pair }) ?? {});
	}

	const resolution = resolveOisyTradeOrder({
		sourceToken,
		amount: sourceAmount,
		depth,
		pair
	});

	if (!resolution.ok) {
		return rejectNaming(resolution);
	}

	const { order, gross } = resolution;

	const { takerFee, receiveAmount } = settle(gross);

	if (receiveAmount <= ZERO) {
		return { ok: false };
	}

	const fees: OisyTradeFee[] = [
		{
			// `icrc2_approve` and `icrc2_transfer_from` are each charged by the ledger,
			// on top of the deposited amount rather than out of it.
			labelPath: 'swap.text.oisy_trade_deposit_fee',
			fee: sourceLedgerFee * 2n,
			token: sourceToken
		},
		{
			labelPath: 'swap.text.oisy_trade_taker_fee',
			fee: takerFee,
			token: destinationToken
		},
		{
			labelPath: 'swap.text.oisy_trade_withdrawal_fee',
			fee: destinationLedgerFee,
			token: destinationToken
		}
	];

	return {
		ok: true,
		quote: {
			receiveAmount,
			swapDetails: {
				fees,
				takerFeeBps: pairView.takerFeeBps,
				minNotional: pair.min_notional,
				quoteToken: order.side === 'sell' ? destinationToken : sourceToken,
				order
			}
		}
	};
};

export const mapOisyTradeQuoteResult = ({
	quote
}: {
	quote: OisyTradeQuote;
}): SwapMappedResult => ({
	provider: SwapProvider.OISY_TRADE,
	receiveAmount: quote.receiveAmount,
	swapDetails: quote.swapDetails
});

/**
 * How a settlement attempt resolved.
 *
 * `pending` is the only non-final one: the order is still `Pending` or `Open`, so
 * nothing has been withdrawn and the caller should ask again. `unresolved` means the
 * order is gone and neither leg holds anything withdrawable — there is nothing left
 * to settle, and nothing that says how it ended.
 */
export type OisyTradeSettlementStatus = 'pending' | 'filled' | 'killed' | 'unresolved';

export interface OisyTradeSettlement {
	status: OisyTradeSettlementStatus;
	// Ledger block indices of the withdrawals this attempt paid out. Empty while
	// pending, and on a terminal outcome whose free balances were all dust.
	withdrawals: bigint[];
	// A non-dust leg this attempt could not move, because withdrawing it was refused
	// definitively rather than transiently. `status` still reports the order's true
	// outcome, so this is what tells a caller that outcome is not the whole story:
	// funds attributable to this order are still in DEX custody. Distinct from a leg
	// that held only dust, which is unwithdrawable by construction and is not owed.
	//
	// A caller that can retry must not treat the outcome as final while this is set —
	// succeeding the operation would report a swap that worked with the user's money
	// still at the venue.
	residueStranded: boolean;
}

/** A settlement attempt that is no longer `pending`, so it has a row-level reading. */
export type OisyTradeResolvedSettlement = Omit<OisyTradeSettlement, 'status'> & {
	status: Exclude<OisyTradeSettlementStatus, 'pending'>;
};

/**
 * The row-level reading of a settlement that has resolved: the status the AUT row
 * closes with, the reason if it failed, and the refs the attempt learned.
 *
 * Shared by both of settlement's callers — the wizard closing its own row and the
 * poller closing one whose session is gone — so the two cannot disagree about what a
 * fill or a kill means for the row. `hasOrderId` is the only thing that differs
 * between them: the wizard always has one, while for the poller its absence is what
 * says the order was never placed, which is a different failure from a kill even
 * though both come home as the source token.
 */
export const toOisyTradeSettlementRowUpdate = ({
	settlement: { status, withdrawals },
	hasOrderId
}: {
	// Never a `residueStranded` one: a row with a non-dust leg still at the venue does
	// not close, whatever its order did, so neither caller reaches this with one.
	settlement: OisyTradeResolvedSettlement;
	hasOrderId: boolean;
}): {
	status: ActiveUserTransactionStatus;
	error?: string;
	learned: Partial<Record<OisyTradeExternalRefKey, string>>;
} => {
	const { error: errorI18n } = get(i18n).swap;

	// Both legs can pay out — a Buy that crossed below its limit has its unspent reserve
	// released alongside the fill — so the ref records every block index this settlement
	// produced, not just the primary one.
	const withdrawn = withdrawals.join(',');

	return {
		status: status === 'filled' ? { Succeeded: null } : { Failed: null },
		error:
			status === 'filled'
				? undefined
				: status === 'unresolved'
					? errorI18n.oisy_trade_settlement_unresolved
					: hasOrderId
						? errorI18n.oisy_trade_order_killed
						: errorI18n.oisy_trade_order_not_placed,
		learned:
			withdrawn !== '' ? { [OISY_TRADE_EXTERNAL_REF_KEYS.WITHDRAW_BLOCK_INDEX]: withdrawn } : {}
	};
};

/**
 * Whether a failure is worth trying again, which is the only question settlement
 * asks of an error.
 *
 * `OisyTradeTemporaryError` covers `LedgerTemporarilyUnavailable`,
 * `OperationInProgress` and `CallFailed` — all transient, and
 * `OperationInProgress` is the likeliest of the three in practice, since it fires
 * whenever another deposit or withdrawal is already in flight for the same
 * `(caller, token)`. Treating one of those as final would end the operation with
 * the user's funds still in DEX custody, which is the single most damaging thing
 * this integration can do.
 */
export const isRetryableOisyTradeError = (err: unknown): boolean =>
	err instanceof OisyTradeError && err.retryable;

// The `{ token, amount, usdPrice, usdValue }` shape both Trading trackers take, from
// a base-unit amount. Mirrors what `depositOisyTrade` assembles for the Trading tab,
// so the two surfaces report the same dimensions for the same movement.
const toTradeAnalytics = ({ token, amount }: { token: IcToken; amount: bigint }) => {
	const volume = formatUnits(amount, token.decimals);
	const usdPrice = get(exchanges)?.[token.id]?.usd;

	return {
		token: token.symbol,
		amount: volume,
		usdPrice,
		usdValue: nonNullish(usdPrice) ? usdPrice * Number(volume) : undefined
	};
};

// `Pending` and `Open` are the two non-terminal states. A fill-or-kill order never
// rests, so `Open` should be unreachable — it counts as still-pending rather than
// being asserted on, since a killed FOK is `Expired` and turning an engine
// implementation detail into a stuck settlement would be the worse failure.
const isTerminalOrderStatus = (status: OrderStatus): boolean =>
	'Filled' in status || 'Expired' in status || 'Canceled' in status;

const ORDER_NOT_FOUND_REASON = 'OrderNotFound';

/**
 * The order, or `undefined` if the canister no longer knows it.
 *
 * "Not found" has two documented spellings — an empty `Ok` vec and
 * `Err: OrderNotFound` — and the did does not say whether terminal orders are
 * retained, so both are treated as the same answer and resolved from the balances.
 */
const readOisyTradeOrder = async ({
	identity,
	orderId
}: {
	identity: Identity;
	orderId: OrderId;
}): Promise<OrderRecord | undefined> => {
	const nullishIdentityErrorMessage = get(i18n).auth.error.no_internet_identity;

	try {
		const [found] = await getMyOrders({
			identity,
			nullishIdentityErrorMessage,
			args: { filter: { ById: orderId } }
		});

		return found?.order;
	} catch (err: unknown) {
		if (err instanceof OisyTradeError && err.reason === ORDER_NOT_FOUND_REASON) {
			return undefined;
		}

		throw err;
	}
};

const freeBalanceOf = ({
	balances,
	token
}: {
	balances: UserTokenBalance[];
	token: IcToken;
}): bigint =>
	balances.find(({ token: { id } }) => id.ledger_id.toText() === token.ledgerCanisterId)?.balance
		.free ?? ZERO;

/** The caller's free DEX balance of a swap's two legs, in each token's base units. */
export interface OisyTradeFreeBalances {
	source: bigint;
	destination: bigint;
}

/**
 * Reads both legs' free DEX balance.
 *
 * Taken **before the deposit** to establish what was already in custody, so
 * settlement can act on the difference rather than on the account-wide totals. A
 * user can arrive at a swap with either leg already funded from the Trading tab —
 * they may have deposited to place limit orders — and those balances are not this
 * swap's to move or to draw conclusions from.
 */
export const readOisyTradeFreeBalances = async ({
	identity,
	sourceToken,
	destinationToken
}: {
	identity: Identity;
	sourceToken: IcToken;
	destinationToken: IcToken;
}): Promise<OisyTradeFreeBalances> => {
	const balances = await getBalances({
		identity,
		nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity
	});

	return {
		source: freeBalanceOf({ balances, token: sourceToken }),
		destination: freeBalanceOf({ balances, token: destinationToken })
	};
};

/**
 * What this order added to a leg's free balance: the current balance less the
 * baseline, floored at zero.
 *
 * Floored rather than signed because a baseline can go stale in the one direction
 * that matters — the user withdrawing from the Trading tab mid-flow makes it too
 * high — and a negative delta says only "less is here than before", never how much
 * of what remains is ours. Under-counting leaves funds in DEX custody where the
 * Trading tab still shows them; over-counting would withdraw someone else's
 * deposit. Erring toward the former is the whole point of the baseline.
 *
 * This is about a baseline that is merely *stale*. One that cannot be read at all
 * never reaches here: the caller declines to settle rather than passing a figure it
 * does not trust, since a substituted zero would make the delta the whole balance.
 */
const attributable = ({ current, baseline }: { current: bigint; baseline: bigint }): bigint =>
	current > baseline ? current - baseline : ZERO;

/**
 * The most this order can have credited to each leg settlement withdraws from.
 *
 * The baseline makes a delta *this flow's*, which is not the same as *this order's*: a
 * swap crosses the very book the caller's own resting orders sit on, and their proceeds
 * land on the same legs in the same round. At a zero maker fee a self-matched Buy is
 * credited exactly the reserve it spent, so the delta alone cannot tell that from an
 * order that filled for nothing — and withdrawing it hands the user their own maker
 * proceeds.
 *
 * The deposit and quantity ceilings are exact. `filledSourceRelease` is not: it is
 * walked from the quote's book snapshot, so a book that worsens before the order lands
 * leaves it high and a credit can still be drawn on within it. It bounds that draw by
 * the quoted price improvement instead of leaving it at the whole deposit; closing it
 * needs the venue to report the executed cost. See `OisyTradeOffer.maxSourceRelease`.
 */
export interface OisyTradeSettlementBounds {
	// See `OisyTradeOffer.maxSourceRelease`.
	filledSourceRelease: bigint;
	// Undefined on a Sell, deliberately and not for want of a ceiling: sweeping the bids
	// would give the symmetric one. This leg is the *primary* rather than a residue, and
	// a cap that binds leaves part of the swap's own output at the venue with nothing
	// marking it, since a filled row closes. Withdrawing too much moves the caller's own
	// money to their own wallet; withdrawing too little looks like a swap that did not
	// deliver. The cost of leaving it open is real — quote-token free balance is
	// account-wide across pairs, so any resting order of the caller's that shares the
	// quote token credits this leg — and it stands until the venue reports the executed
	// proceeds.
	filledDestinationCredit: bigint | undefined;
	// The deposit, since a killed fill-or-kill order has zero execution.
	killedSourceReturn: bigint;
}

/**
 * `quantity` is optional only because a Sell has no use for it. A Buy without one would
 * be built unbounded on the leg that most needs a ceiling, so the poller refuses such a
 * row before reaching here rather than settling it.
 */
export const toOisyTradeSettlementBounds = ({
	side,
	quantity,
	depositAmount,
	maxSourceRelease
}: {
	side: LimitOrderSide;
	quantity: bigint | undefined;
	depositAmount: bigint;
	maxSourceRelease: bigint;
}): OisyTradeSettlementBounds => ({
	filledSourceRelease: maxSourceRelease,
	filledDestinationCredit: side === 'buy' ? quantity : undefined,
	killedSourceReturn: depositAmount
});

const capped = ({ delta, cap }: { delta: bigint; cap: bigint | undefined }): bigint =>
	isNullish(cap) || delta < cap ? delta : cap;

/**
 * Withdraws an amount from a token's free DEX balance, or nothing when it is dust.
 *
 * `withdraw` refuses an `amount` at or below the ledger fee (`AmountTooSmall`), so a
 * small enough residue is permanently unwithdrawable. Skipping it silently is the
 * point rather than an omission: treating it as a failed settlement would strand the
 * entire operation on a few base units nobody can move.
 *
 * An unknown fee is deliberately *not* folded into that skip — it says nothing about
 * whether the balance is withdrawable, and skipping would let settlement report the
 * swap `filled` or `killed` with the funds still in DEX custody. Unreachable in
 * practice (`IcTokenSchema` requires `fee`, and the quote refuses a pair whose ledger
 * fees it cannot read), so it throws rather than earning its own error type.
 */
const withdrawFreeBalance = async ({
	identity,
	token,
	amount
}: {
	identity: Identity;
	token: IcToken;
	amount: bigint;
}): Promise<bigint | undefined> => {
	const fee = getTokenFee(token);

	if (isNullish(fee)) {
		throw new Error(get(i18n).trading.deposit.error.unknown_fee);
	}

	if (amount <= fee) {
		return undefined;
	}

	const { block_index } = await withdraw({
		identity,
		nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity,
		request: {
			token_id: { ledger_id: Principal.fromText(token.ledgerCanisterId) },
			amount
		}
	});

	return block_index;
};

/**
 * One settlement attempt for a placed fill-or-kill order.
 *
 * Deliberately **one attempt, not a loop**: the swap wizard drives it on its own
 * short interval while the modal is open, and the background poller that takes over
 * in the next step calls it once per tick. A function that looped internally would
 * hang a poller tick on an order that never resolves.
 *
 * It takes the order id, the two tokens and the pre-deposit `baseline` as arguments
 * rather than reading them from anywhere, so that poller can pass them straight out
 * of an Active User Transaction's refs.
 *
 * A **nullish** `orderId` is the poller's case, not the wizard's: a row whose
 * `add_limit_order` never returned an id — because it was never reached, or because
 * its reply was lost. There is nothing to poll, so the balances answer instead,
 * exactly as they do for an order the canister no longer knows. Both deltas at zero
 * then reads as `unresolved`, which says only that nothing attributable is in custody
 * — not how it got that way, and not that nothing happened. A *live* order looks
 * identical from the outside, since its reserve holds no free balance, so a caller
 * that can still be racing a placement must not read `unresolved` as terminal; the
 * poller waits out its tick budget first, by which point a fill-or-kill order has
 * necessarily resolved and left a non-zero delta on one leg.
 *
 * Everything it acts on is **the difference from that baseline**, never the
 * account-wide free balance. A user can arrive at a swap with either leg already
 * funded from the Trading tab, and withdrawing the account-wide total would evacuate
 * a balance they parked there deliberately — their own funds, but not this swap's to
 * move. The same distinction decides the status: a pre-existing destination balance
 * must not let a killed order read as filled.
 *
 * That difference is necessary and **not sufficient**: it is this flow's, but not
 * necessarily this order's, so each leg is additionally taken within
 * `OisyTradeSettlementBounds`.
 *
 * The terminal action is *withdraw what this order added to both legs*: a Buy that
 * crosses below its limit price has its unspent reserve released back to free
 * balance, so even a successful swap can leave source behind. The fill / kill
 * distinction decides the reported status, never the shape of the withdrawal.
 */
export const settleOisyTradeSwap = async ({
	identity,
	orderId,
	sourceToken,
	destinationToken,
	baseline,
	bounds
}: {
	identity: Identity;
	// Absent only when no order was ever placed, or its id never came back.
	orderId?: OrderId;
	sourceToken: IcToken;
	destinationToken: IcToken;
	// Both legs' free balance as it stood before the deposit.
	baseline: OisyTradeFreeBalances;
	// The most this order can have credited to each leg. See `OisyTradeSettlementBounds`.
	bounds: OisyTradeSettlementBounds;
}): Promise<OisyTradeSettlement> => {
	const order = nonNullish(orderId) ? await readOisyTradeOrder({ identity, orderId }) : undefined;

	// A live order's reserve is locked — "funds reserved by open orders are not
	// withdrawable until the order fills or is canceled" — so there is nothing to
	// withdraw here, and asking would only fail.
	if (nonNullish(order) && !isTerminalOrderStatus(order.status)) {
		return { status: 'pending', withdrawals: [], residueStranded: false };
	}

	const current = await readOisyTradeFreeBalances({ identity, sourceToken, destinationToken });

	const sourceAdded = attributable({ current: current.source, baseline: baseline.source });
	const destinationAdded = attributable({
		current: current.destination,
		baseline: baseline.destination
	});

	// With the order still known, its status is the answer. Without it — never placed,
	// its id lost, or evicted by the canister — what this order *added* is, which is what
	// makes this correct however long a terminal order is retained: destination added
	// means it filled, source added means it did not, and neither means either the
	// withdrawal already happened or an order is still holding the reserve. Reading the
	// account-wide balance here instead would call a killed order filled for any user who
	// already held the destination token on the DEX.
	const status: OisyTradeSettlementStatus = nonNullish(order)
		? 'Filled' in order.status
			? 'filled'
			: 'killed'
		: destinationAdded > ZERO
			? 'filled'
			: sourceAdded > ZERO
				? 'killed'
				: 'unresolved';

	if (status === 'unresolved') {
		return { status, withdrawals: [], residueStranded: false };
	}

	// The leg the funds came back in, and the leg that may hold a residue. A Buy that
	// crosses below its limit has its unspent reserve released back to free balance, so
	// a *successful* swap can still leave source behind.
	const [primary, residue] =
		status === 'filled'
			? ([
					[
						destinationToken,
						capped({ delta: destinationAdded, cap: bounds.filledDestinationCredit })
					],
					[sourceToken, capped({ delta: sourceAdded, cap: bounds.filledSourceRelease })]
				] as const)
			: ([
					[sourceToken, capped({ delta: sourceAdded, cap: bounds.killedSourceReturn })],
					// A killed order has zero execution, so it never credited the destination
					// leg at all: whatever is there arrived from something else — most likely
					// another of the caller's orders filling — and none of it is this swap's to
					// move. Left at the venue rather than withdrawn, and dust-skipped below.
					[destinationToken, ZERO]
				] as const);

	// Sequential, not concurrent: the canister rejects a second withdrawal while one is
	// already in flight for the same caller (`OperationInProgress`), so two legs issued
	// together would race each other straight into it.
	//
	// The primary withdrawal is allowed to throw — it is the whole point of settling, and
	// the caller retries it. The residue splits by failure class: a *transient* failure
	// propagates too, because the caller's retry loop re-enters this function, where the
	// withdrawn primary's delta reads zero (dust-skipped) and only the residue is left —
	// the baseline arithmetic is what makes the retry idempotent. A *definitive* failure
	// is not allowed to fail the whole operation either — the smaller amount must not
	// discard a primary withdrawal that has already arrived, and the outcome it reports
	// is true regardless — but it *is* reported, through `residueStranded`. Swallowing
	// it outright, as an earlier cut did, let a caller succeed an operation with the
	// user's funds still at the venue.
	const primaryBlockIndex = await withdrawFreeBalance({
		identity,
		token: primary[0],
		amount: primary[1]
	});

	let residueStranded = false;

	const residueBlockIndex = await withdrawFreeBalance({
		identity,
		token: residue[0],
		amount: residue[1]
	}).catch((err: unknown) => {
		if (isRetryableOisyTradeError(err)) {
			throw err;
		}

		consoleError(err);
		residueStranded = true;

		return undefined;
	});

	return {
		status,
		withdrawals: [primaryBlockIndex, residueBlockIndex].filter(nonNullish),
		residueStranded
	};
};

/**
 * Settles in the foreground, retrying until the order reaches a terminal state.
 *
 * The modal stays open for this, which a fill-or-kill order can afford: it is decided
 * in the matching round that follows its acceptance, so the wait is a poll or two
 * rather than the minutes a bridge or a ck mint takes. Keeping the flow in one
 * session is also what makes the account-wide balance baseline sound — no second
 * OISY Trade swap can start while this one still has funds in custody, so none can
 * mistake this order's un-withdrawn output for its own starting balance.
 *
 * Unbounded on retryable failures: a ledger having a bad minute, or a concurrent
 * operation on the same token, is a reason to ask again, never a reason to stop with
 * the user's funds at the venue. Anything else ends the swap. A residue this attempt
 * could not move does *not* keep the loop spinning — the primary has arrived, so the
 * user is done waiting, and the row is left non-terminal for the poller to finish.
 */
const settleUntilTerminal = async (params: {
	identity: Identity;
	orderId: OrderId;
	sourceToken: IcToken;
	destinationToken: IcToken;
	baseline: OisyTradeFreeBalances;
	bounds: OisyTradeSettlementBounds;
}): Promise<OisyTradeResolvedSettlement> => {
	for (;;) {
		try {
			const settlement = await settleOisyTradeSwap(params);
			const { status } = settlement;

			if (status !== 'pending') {
				return { ...settlement, status };
			}
		} catch (err: unknown) {
			if (!isRetryableOisyTradeError(err)) {
				throw err;
			}
		}

		await new Promise((resolve) =>
			setTimeout(resolve, OISY_TRADE_SWAP_SETTLE_POLL_INTERVAL_MILLIS)
		);
	}
};

/**
 * Recovers a deposit whose order the canister refused to accept.
 *
 * Only the source leg: no order ever existed, so nothing has touched the
 * destination. And only what the deposit added — the delta from the pre-deposit
 * baseline, so a concurrent Trading-tab withdrawal cannot make it over-draw a
 * balance the user moved themselves — capped at `depositAmount`, since the deposit
 * is the only credit this flow produced and anything beyond it arrived from
 * elsewhere, most easily one of the caller's own orders filling meanwhile.
 *
 * Retries transient failures unbounded, exactly like `settleUntilTerminal` and
 * for the same reason: giving up on a ledger's bad minute would end the flow with
 * the funds still in DEX custody and nothing watching them. The balances are
 * re-read on every attempt so a retry acts on what is actually there.
 */
const recoverOisyTradeDeposit = async (params: {
	identity: Identity;
	sourceToken: IcToken;
	destinationToken: IcToken;
	baseline: OisyTradeFreeBalances;
	depositAmount: bigint;
}): Promise<void> => {
	const { identity, sourceToken, baseline, depositAmount } = params;

	for (;;) {
		try {
			const current = await readOisyTradeFreeBalances(params);

			await withdrawFreeBalance({
				identity,
				token: sourceToken,
				amount: capped({
					delta: attributable({ current: current.source, baseline: baseline.source }),
					cap: depositAmount
				})
			});

			return;
		} catch (err: unknown) {
			if (!isRetryableOisyTradeError(err)) {
				throw err;
			}
		}

		await new Promise((resolve) =>
			setTimeout(resolve, OISY_TRADE_SWAP_SETTLE_POLL_INTERVAL_MILLIS)
		);
	}
};

/**
 * Executes a reviewed OISY Trade offer: open the recovery record, approve, deposit,
 * place the fill-or-kill order, then settle it — all in one session, with the modal
 * open until the funds are back in the wallet.
 *
 * The price and quantity come from the reviewed quote and are never re-derived. The
 * book moves, and re-resolving them here would silently change what the user agreed
 * to between Review and submit.
 *
 * **Settlement stays in the foreground, unlike every other tracked provider**, and a
 * fill-or-kill order is what makes that affordable: it is decided in the matching
 * round after acceptance, so the whole flow is seconds rather than the minutes a
 * bridge takes or the hours a ck mint can. Two things follow, and both are the reason
 * for the choice. The account-wide balance baseline stays sound, because no second
 * OISY Trade swap can begin while this one still has funds in custody and mistake
 * this order's output for its own starting balance. And the poller stops being the
 * mechanism every swap depends on, becoming the recovery path for a session that
 * died — which is all the Active User Transaction row is for here.
 *
 * Throws an `OisyTradeSwapError` for every outcome where the destination token did
 * not arrive: the row failing to open (before anything moves), a killed order and a
 * refused one (both only once the source is back in the wallet), an unresolved
 * settlement, and a failed deposit recovery. The typed error is what lets the wizard
 * present each as the expected outcome it is rather than an unexpected failure.
 */
export const fetchOisyTradeSwap = async ({
	identity,
	progress,
	swapId,
	sourceToken,
	destinationToken,
	order,
	usdSourceValue,
	enableDestinationToken
}: {
	identity: Identity;
	progress: (step: ProgressStepsSwap) => void;
	// The row's id, generated by the caller like every other tracked swap's.
	swapId: string;
	sourceToken: IcToken;
	destinationToken: IcToken;
	// The order the quote resolved and the user reviewed.
	order: OisyTradeResolvedOrder;
	// Passed in rather than re-derived, as Chain Fusion's does, so the row's USD
	// snapshot is the same figure the wizard sent with `swap_submitted` for this swap.
	usdSourceValue?: string;
	enableDestinationToken?: () => Promise<void>;
}): Promise<void> => {
	const { swap: swapI18n } = get(i18n);

	// A swap-placed order genuinely *is* a deposit and a limit order, so both Trading
	// funnels fire alongside the swap funnel's own events in `SwapIcpWizard`. Omitting
	// them would leave a hole in the Trading funnel exactly proportional to how well
	// this provider does in Swap.
	const [baseToken, quoteToken] =
		order.side === 'sell' ? [sourceToken, destinationToken] : [destinationToken, sourceToken];

	const depositAnalytics = toTradeAnalytics({
		token: sourceToken,
		amount: order.depositAmount
	});

	const orderAnalytics = {
		action: 'create' as const,
		base: baseToken.symbol,
		quote: quoteToken.symbol,
		side: order.side,
		orderType: 'FOK' as const,
		baseAmount: formatUnits(order.quantity, baseToken.decimals),
		price: formatUnits(order.price, quoteToken.decimals)
	};

	progress(ProgressStepsSwap.APPROVE);

	// Read before anything moves, so settlement can tell this order's funds apart from
	// whatever the user already had on the DEX. It has to precede the deposit
	// specifically: the deposit itself credits the source leg, and a baseline taken
	// after it would make a killed order's returned reserve look like someone else's
	// balance and be left behind. It goes into the row below, which is where the poller
	// reads it back from in a later session.
	const baseline = await readOisyTradeFreeBalances({
		identity,
		sourceToken,
		destinationToken
	});

	const data = toOisyTradeData({
		side: order.side,
		sourceToken,
		destinationToken,
		amount: order.depositAmount
	});

	if (isNullish(data)) {
		throw new OisyTradeSwapError(swapI18n.error.oisy_trade_not_trackable, 'not_trackable');
	}

	// Everything fixed at creation, so the row already describes the operation before
	// the first canister call can fail halfway through it.
	let refs: Partial<Record<OisyTradeExternalRefKey, string>> = {
		...toOisyTradeDisplayRefs({
			sourceToken,
			destinationToken,
			amount: depositAnalytics.amount,
			usdSourceValue
		}),
		[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_PRICE]: `${order.price}`,
		[OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_QUANTITY]: `${order.quantity}`,
		[OISY_TRADE_EXTERNAL_REF_KEYS.MAX_SOURCE_RELEASE]: `${order.maxSourceRelease}`,
		[OISY_TRADE_EXTERNAL_REF_KEYS.BASELINE_SOURCE_FREE]: `${baseline.source}`,
		[OISY_TRADE_EXTERNAL_REF_KEYS.BASELINE_DEST_FREE]: `${baseline.destination}`
	};

	// **This inverts every other provider's rule.** OneSec, Velora, NEAR Intents and
	// Chain Fusion all open their row best-effort and never let a failure here surface
	// as a swap failure, because for them the row only *observes* a settlement that will
	// happen anyway. Here it is the recovery record: an OISY Trade swap parks the user's
	// funds in the DEX's custody mid-flow, and the row is what tells a later session
	// which token to pull back out. Proceeding without one is exactly the stranded-funds
	// case it exists to prevent — so this is not caught, and nothing has moved yet when
	// it throws.
	try {
		await createActiveUserTransaction({
			identity,
			id: swapId,
			data,
			externalRefs: toOisyTradeExternalRefs(refs)
		});
	} catch (err: unknown) {
		consoleError(err);

		throw new OisyTradeSwapError(swapI18n.error.oisy_trade_not_trackable, 'not_trackable');
	}

	// Learned-mid-flow refs are written with the status they belong to, and swallowed on
	// failure: the funds have already moved, so ending the swap over a bookkeeping write
	// would be the worse outcome. The poller re-derives every fact it acts on from the
	// canister's own balances, so a lost ref costs precision, never correctness — with
	// one exception, guarded in `pollOisyTradeActiveUserTransactions`: a row is only ever
	// *deleted* when it is still `Pending` and holds neither pointer.
	//
	// That exception is why every write carries the highest status reached so far, not
	// just the one it advances to. A lost `Executing` write would otherwise leave a
	// funded row `Pending` with no deposit ref — exactly the delete signature — and the
	// backend accepts a same-status update, so re-sending it repairs the loss for free.
	let rowStatus: ActiveUserTransactionStatus | undefined;

	const advanceRow = async ({
		status,
		error,
		learned = {},
		outcomeReported = false
	}: {
		status?: ActiveUserTransactionStatus;
		error?: string;
		learned?: Partial<Record<OisyTradeExternalRefKey, string>>;
		outcomeReported?: boolean;
	}): Promise<void> => {
		refs = { ...refs, ...learned };
		rowStatus = status ?? rowStatus;

		try {
			await updateActiveUserTransaction({
				identity,
				id: swapId,
				...(nonNullish(rowStatus) ? { status: rowStatus } : {}),
				...(nonNullish(error) ? { error } : {}),
				externalRefs: toOisyTradeExternalRefs(refs),
				...(outcomeReported ? { outcomeReportedByCaller: true } : {})
			});
		} catch (err: unknown) {
			consoleError(err);
		}
	};

	trackDepositWithdraw({
		direction: 'deposit',
		resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.EXECUTING,
		...depositAnalytics
	});

	let depositBlockIndex: bigint;

	try {
		depositBlockIndex = await approveAndDepositOisyTrade({
			identity,
			token: sourceToken,
			amount: order.depositAmount,
			onApproved: () => progress(ProgressStepsSwap.SWAP)
		});
	} catch (err: unknown) {
		trackDepositWithdraw({
			direction: 'deposit',
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR,
			...depositAnalytics,
			error: replaceIcErrorFields(err)
		});

		// The row stays `Pending` with no deposit ref, which is what the poller reads as
		// "never started" — nothing moved, so it deletes the row rather than reporting a
		// failure about funds that never left the wallet.
		throw err;
	}

	trackDepositWithdraw({
		direction: 'deposit',
		resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS,
		...depositAnalytics
	});

	// The funds are in DEX custody from here on, which is what `Executing` records.
	await advanceRow({
		status: { Executing: null },
		learned: {
			[OISY_TRADE_EXTERNAL_REF_KEYS.DEPOSIT_BLOCK_INDEX]: `${depositBlockIndex}`
		}
	});

	trackLimitOrder({
		resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.EXECUTING,
		...orderAnalytics
	});

	let orderId: OrderId;

	try {
		orderId = await placeLimitOrder({
			identity,
			request: {
				pair: order.pair,
				side: toOisyTradeCandidSide(order.side),
				quantity: order.quantity,
				price: order.price,
				// Always fill-or-kill. A swap is a single atomic "this amount, now, or not at
				// all" — it has no resting semantics, no cancel button and no order row the
				// user is expected to babysit. `GoodTilCanceled` stays the Limit Order flow's.
				time_in_force: [{ FillOrKill: null }]
			}
		});
	} catch (err: unknown) {
		trackLimitOrder({
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR,
			...orderAnalytics,
			error: replaceIcErrorFields(err)
		});

		// An `OisyTradeError` is the canister replying with an `Err` — the order was
		// definitively not accepted, so the deposit sits in free balance with no
		// order reserving it. Recover it before surfacing the failure: rethrowing
		// here would return the wizard to Review with the funds still in DEX
		// custody, and a retry would deposit again — with a fresh baseline that
		// classifies the first deposit as a pre-existing holding no later
		// settlement would ever sweep. Recovery beats re-submitting even for a
		// `retryable` rejection: the reviewed FOK price goes stale, and Review is
		// where a fresh quote comes from.
		//
		// Anything else is ambiguous — the call may have reached the canister and
		// only the reply been lost, so an order may exist with the reserve locked
		// and no id to poll it by. Withdrawing here could race that live order, so
		// the error is rethrown and the row is left as it is: `Executing`, with a
		// deposit ref and no order id, which is precisely the signature the poller
		// resolves once the grace period has passed.
		if (err instanceof OisyTradeError) {
			try {
				await recoverOisyTradeDeposit({
					identity,
					sourceToken,
					destinationToken,
					baseline,
					depositAmount: order.depositAmount
				});
			} catch (recoveryErr: unknown) {
				consoleError(recoveryErr);

				// The one error raised while funds are still in DEX custody, which is why
				// its message points at the Trading tab, where the balance shows. The row
				// is deliberately left non-terminal: it now carries a deposit ref and no
				// order id, so the poller retries this same withdrawal for as long as the
				// balance is there. That is exactly what opening the row early bought.
				//
				// The wizard reports this outcome itself — nothing else would until the
				// poller finished the row, which may be a later session or never — so the
				// row's side effects are claimed now, exactly as on the stranded path below,
				// or the loader would count the same swap a second time when the poller
				// eventually closes it.
				activeUserTransactionsStore.markTerminalSideEffectsApplied({ ids: [swapId] });

				throw new OisyTradeSwapError(swapI18n.error.oisy_trade_recovery_failed, 'recovery_failed');
			}

			// The funds came back as the source token and there is nothing left to settle,
			// so the row is closed here rather than left for the poller to re-derive.
			await advanceRow({
				status: { Failed: null },
				error: swapI18n.error.oisy_trade_order_not_placed
			});

			// Never enable — or reach the UPDATE_UI step for — a destination token that
			// never arrived; refresh so the recovered balance is visible.
			await waitAndTriggerWallet();

			throw new OisyTradeSwapError(swapI18n.error.oisy_trade_order_not_placed, 'not_placed');
		}

		throw err;
	}

	trackLimitOrder({
		resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS,
		...orderAnalytics
	});

	await advanceRow({
		learned: { [OISY_TRADE_EXTERNAL_REF_KEYS.ORDER_ID]: orderId }
	});

	progress(ProgressStepsSwap.WITHDRAW);

	const settlement = await settleUntilTerminal({
		identity,
		orderId,
		sourceToken,
		destinationToken,
		baseline,
		bounds: toOisyTradeSettlementBounds(order)
	});

	// This session reports the outcome itself — the wizard fires the swap funnel's
	// success or error event, as it does for every foreground provider — so the row's
	// terminal side effects are claimed here to stop the Active User Transactions loader
	// firing a second one for the same swap. A row the poller finishes instead was never
	// claimed, so the loader still reports that one.
	//
	// Claimed **before** the write, not after: `updateActiveUserTransaction` upserts the
	// row into the store before it resolves, and the loader's terminal-side-effects
	// `$effect` flushes on that upsert — so a claim made afterwards loses the race and
	// the swap is counted twice. Claiming is idempotent and only ever suppresses, so
	// making it early costs nothing.
	//
	// Claimed on the stranded path too, even though that row stays non-terminal: this
	// session has already reported the outcome, so the loader must stay quiet about it
	// whenever the poller eventually closes it.
	activeUserTransactionsStore.markTerminalSideEffectsApplied({ ids: [swapId] });

	// The row's job is done the moment this session finishes the operation, so the
	// foreground closes it rather than leaving a resolved row for the poller to
	// rediscover. The one exception is a leg the settlement could not move: that row
	// stays non-terminal on purpose, because the poller retrying the residue is the only
	// thing that will bring it home.
	if (!settlement.residueStranded) {
		const { status, error, learned } = toOisyTradeSettlementRowUpdate({
			settlement,
			hasOrderId: true
		});

		// Reported by this session, as claimed above: the write must leave no marker for a later load,
		// whichever account the store holds by now.
		await advanceRow({ status, error, learned, outcomeReported: true });
	}

	// Nothing was withdrawn and nothing says how the order ended, so there is no
	// wallet change to refresh and no destination token to enable.
	if (settlement.status === 'unresolved') {
		throw new OisyTradeSwapError(swapI18n.error.oisy_trade_settlement_unresolved, 'unresolved');
	}

	// A killed order's funds came back as the *source* token: refresh the wallet so the
	// recovered balance is visible, but never enable — and never reach the UPDATE_UI
	// step for — a destination token the user did not receive.
	if (settlement.status === 'killed') {
		await waitAndTriggerWallet();

		throw new OisyTradeSwapError(swapI18n.error.oisy_trade_order_killed, 'killed');
	}

	progress(ProgressStepsSwap.UPDATE_UI);

	await enableDestinationToken?.();
	await waitAndTriggerWallet();
};
