import type {
	OrderBookDepth,
	Side,
	TradingPairInfo
} from '$declarations/oisy_trade/oisy_trade.did';

/**
 * What a quote needs: the pair, which way round, how much the caller is spending,
 * and the book to answer against.
 *
 * Shaped as the request record a future `quote_swap` endpoint on `oisy_trade` would
 * take, minus `depth` — the canister would read the book itself rather than being
 * handed it. See the README for why that difference is the point.
 */
export interface OisyTradeOfferRequest {
	pair: TradingPairInfo;
	/** The venue's own variant, so this module never invents a side vocabulary. */
	side: Side;
	/**
	 * What the caller is spending, in **source**-token smallest units: base units on
	 * a Sell, quote units on a Buy.
	 */
	sourceAmount: bigint;
	/** A price-aggregated snapshot: `bids` price-descending, `asks` price-ascending. */
	depth: OrderBookDepth;
}

/** What the smallest order needs: the request without an amount. */
export type OisyTradeMinimumRequest = Omit<OisyTradeOfferRequest, 'sourceAmount'>;

/** The smallest order the book would fill, for one side of a pair. */
export interface OisyTradeMinimum {
	/** In **source**-token smallest units: base units on a Sell, quote units on a Buy. */
	sourceAmount: bigint;
	/**
	 * Whether one lot is the whole minimum: a single lot already clears `min_notional` at
	 * the price the minimum is found at, so the floor plays no part in it.
	 */
	oneLot: boolean;
}

/**
 * Why no order is offerable. Venue vocabulary, deliberately not the Swap form's
 * `FieldErrorKind` — the mapping onto that lives in the swap adapter.
 */
export type OisyTradeOfferRejection =
	/** The opposite side is empty, or too thin to fill the order outright. */
	| 'no_liquidity'
	/** The orderable quantity floors to zero: the amount does not buy one lot. */
	| 'below_lot'
	/** Gross notional under the pair's floor. */
	| 'below_min_notional'
	/** Gross notional over the pair's ceiling. */
	| 'above_max_notional';

/** A fill-or-kill order the book is certain to fill, and what it is certain to produce. */
export interface OisyTradeOffer {
	/**
	 * Limit price, in quote smallest units per one whole base token. Always a price
	 * read off the book, so it is a valid `tick_size` multiple by construction.
	 */
	price: bigint;
	/** Order quantity, in base smallest units, a multiple of `lot_size`. */
	quantity: bigint;
	/**
	 * What the order reserves, in **source**-token smallest units — the quantity on a
	 * Sell, the reserve at the limit price on a Buy. Never more than `sourceAmount`,
	 * so the unorderable remainder stays with the caller.
	 */
	deposit: bigint;
	/**
	 * The **minimum** the order produces, in **destination**-token smallest units,
	 * before the taker fee and any ledger fee. Fills use maker prices, so the real
	 * proceeds of a Sell can exceed this; a Buy receives exactly this many base
	 * tokens and gets the unspent reserve back.
	 */
	gross: bigint;
	/**
	 * The **most** of `deposit` the venue can return on the source leg, in
	 * source-token smallest units: zero for a Sell, and for a Buy the reserve at the
	 * limit price less what the book charges at its own prices.
	 *
	 * An upper bound **for the snapshot it was walked from**, not for the fill. The
	 * order is placed later, at the same limit price but against whatever the book has
	 * become: if the cheap asks are gone by then the fill costs more and releases less,
	 * while this figure stays where it was. So it is a ceiling that can go stale high,
	 * and settlement drawing a source credit within it can still take that much of a
	 * credit the order did not make — the caller's own resting orders filling being the
	 * likeliest source of one, on the very book a swap crosses.
	 *
	 * That bounds the mis-attribution rather than removing it: without this the whole
	 * account-wide delta is withdrawn, which at a zero maker fee is the entire deposit.
	 * Removing it needs the venue to report the order's executed cost, or to quote and
	 * place atomically; a mutable book snapshot cannot establish it.
	 */
	maxSourceRelease: bigint;
}

export type OisyTradeOfferResult =
	| { ok: true; offer: OisyTradeOffer }
	| {
			ok: false;
			reason: OisyTradeOfferRejection;
			/**
			 * The smallest `sourceAmount` the book would take, when the amount was refused
			 * as too small and the book can say what would do:
			 *
			 * - on a Buy's `below_lot` or `below_min_notional`, in quote smallest units, at
			 *   the asks' own prices: enough for at least one lot, and to clear the floor. A
			 *   spend at or above `min_notional` can still miss the floor, because the
			 *   quantity is floored onto the lot grid and the notional with it;
			 * - on a Sell's `below_lot` or `below_min_notional`, in base smallest units, at
			 *   the bids' own prices: at least one lot, and enough to clear the floor.
			 */
			minSourceAmount?: bigint;
	  };
