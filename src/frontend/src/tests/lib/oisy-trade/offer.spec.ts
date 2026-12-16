import type {
	OrderBookDepth,
	PriceLevel,
	Side,
	TradingPairInfo
} from '$declarations/oisy_trade/oisy_trade.did';
import { ZERO } from '$lib/constants/app.constants';
import {
	calculateOisyTradeMinimum,
	calculateOisyTradeOffer,
	type OisyTradeOfferRejection
} from '$lib/oisy-trade';
import fixture from '$tests/fixtures/oisy-trade/offer-calculation.json';
import { Principal } from '@dfinity/principal';
import { toNullable } from '@dfinity/utils';

interface FixtureLevel {
	price: string;
	quantity: string;
}

interface FixtureCase {
	id: string;
	description: string;
	side: string;
	sourceAmount: string;
	book?: { bids: FixtureLevel[]; asks: FixtureLevel[] };
	pair?: { minNotional?: string; maxNotional?: string };
	expect: {
		price?: string;
		quantity?: string;
		deposit?: string;
		gross?: string;
		maxSourceRelease?: string;
		reason?: string;
		minSourceAmount?: string;
	};
	expectReceive?: string;
}

const BASIS_POINTS = 10_000n;

const { pair: fixturePair, fees, book, cases } = fixture;

const baseUnit = 10n ** BigInt(fixturePair.baseDecimals);

const toLevels = (levels: FixtureLevel[]): PriceLevel[] =>
	levels.map(({ price, quantity }) => ({ price: BigInt(price), quantity: BigInt(quantity) }));

const toDepth = (source: { bids: FixtureLevel[]; asks: FixtureLevel[] }): OrderBookDepth => ({
	bids: toLevels(source.bids),
	asks: toLevels(source.asks)
});

const leg = ({ symbol, decimals }: { symbol: string; decimals: number }) => ({
	id: { ledger_id: Principal.anonymous() },
	metadata: { symbol, decimals }
});

const toPair = (overrides?: { minNotional?: string; maxNotional?: string }): TradingPairInfo => ({
	status: { Trading: null },
	base: leg({ symbol: fixturePair.baseSymbol, decimals: fixturePair.baseDecimals }),
	quote: leg({ symbol: fixturePair.quoteSymbol, decimals: fixturePair.quoteDecimals }),
	lot_size: BigInt(fixturePair.lotSize),
	tick_size: BigInt(fixturePair.tickSize),
	min_notional: BigInt(overrides?.minNotional ?? fixturePair.minNotional),
	max_notional: toNullable(
		(overrides?.maxNotional ?? fixturePair.maxNotional) === null
			? undefined
			: BigInt((overrides?.maxNotional ?? fixturePair.maxNotional) as string)
	),
	maker_fee_bps: fixturePair.makerFeeBps,
	taker_fee_bps: fixturePair.takerFeeBps
});

const toSide = (side: string): Side => (side === 'sell' ? { Sell: null } : { Buy: null });

const request = (testCase: FixtureCase) => ({
	pair: toPair(testCase.pair),
	side: toSide(testCase.side),
	sourceAmount: BigInt(testCase.sourceAmount),
	depth: toDepth(testCase.book ?? book)
});

/**
 * What the order actually clears at maker prices, walking the same snapshot: the
 * quote proceeds of a Sell, and the quote cost of a Buy. The venue matches at the
 * resting order's price, not at the incoming limit, so this is what the offer is
 * measured against.
 */
const replayFill = ({
	levels,
	quantity
}: {
	levels: PriceLevel[];
	quantity: bigint;
}): { filled: bigint; value: bigint } => {
	let remaining = quantity;
	let value = ZERO;

	for (const level of levels) {
		if (remaining <= ZERO) {
			break;
		}

		const taken = level.quantity < remaining ? level.quantity : remaining;

		value += level.price * taken;
		remaining -= taken;
	}

	return { filled: quantity - remaining, value: value / baseUnit };
};

const offerCases = (cases as FixtureCase[]).filter(({ expect: { reason } }) => !reason);

describe('calculateOisyTradeOffer', () => {
	describe('the worked examples', () => {
		it.each(cases as FixtureCase[])('$id — $description', (testCase) => {
			const result = calculateOisyTradeOffer(request(testCase));

			const { reason, minSourceAmount } = testCase.expect;

			if (reason) {
				expect(result).toEqual({
					ok: false,
					reason,
					...(minSourceAmount && { minSourceAmount: BigInt(minSourceAmount) })
				});

				return;
			}

			expect(result).toEqual({
				ok: true,
				offer: {
					price: BigInt(testCase.expect.price as string),
					quantity: BigInt(testCase.expect.quantity as string),
					deposit: BigInt(testCase.expect.deposit as string),
					gross: BigInt(testCase.expect.gross as string),
					maxSourceRelease: BigInt(testCase.expect.maxSourceRelease as string)
				}
			});
		});
	});

	describe('the offer is a floor the venue cannot undercut', () => {
		it.each(offerCases)('$id fills in full and clears at least the offer', (testCase) => {
			const result = calculateOisyTradeOffer(request(testCase));

			assert(result.ok);

			const { price, quantity, deposit, gross, maxSourceRelease } = result.offer;
			const depth = toDepth(testCase.book ?? book);

			if (testCase.side === 'sell') {
				// Only levels at or above the limit may match a Sell.
				const crossing = depth.bids.filter((level) => level.price >= price);
				const { filled, value } = replayFill({ levels: crossing, quantity });

				expect(filled).toBe(quantity);
				expect(value).toBeGreaterThanOrEqual(gross);
				// A Sell reserves the quantity and a full fill transfers all of it, so the
				// venue has nothing of the source leg left to hand back.
				expect(maxSourceRelease).toBe(ZERO);

				return;
			}

			// A Buy receives exactly the quantity it ordered, and can only match levels
			// at or below its limit — so the offer holds iff the book supplies it there.
			const crossing = depth.asks.filter((level) => level.price <= price);
			const { filled, value } = replayFill({ levels: crossing, quantity });

			expect(filled).toBe(quantity);
			expect(gross).toBe(quantity);
			// The reserve is taken at the limit price, so the real cost cannot exceed it.
			expect(value).toBeLessThanOrEqual(deposit);
			// And the reserve the venue releases is precisely the part the fill did not
			// spend — the bound settlement withdraws the source residue within.
			expect(maxSourceRelease).toBe(deposit - value);
		});
	});

	describe('the deposit never exceeds what the caller typed', () => {
		it.each(offerCases)('$id', (testCase) => {
			const result = calculateOisyTradeOffer(request(testCase));

			assert(result.ok);

			expect(result.offer.deposit).toBeLessThanOrEqual(BigInt(testCase.sourceAmount));
			expect(result.offer.quantity % BigInt(fixturePair.lotSize)).toBe(ZERO);
		});
	});

	describe('malformed input is not a rejection', () => {
		const sell = { ...request(offerCases[0]), side: toSide('sell') };

		it('throws on a non-positive lot size', () => {
			expect(() =>
				calculateOisyTradeOffer({
					...sell,
					pair: { ...sell.pair, lot_size: ZERO }
				})
			).toThrow(/non-positive lot size/);
		});

		it('throws on a non-positive price level', () => {
			expect(() =>
				calculateOisyTradeOffer({
					...sell,
					depth: { bids: [{ price: ZERO, quantity: 10_000_000_000n }], asks: [] }
				})
			).toThrow(/non-positive price/);
		});
	});

	describe('rejections', () => {
		it('rejects a non-positive source amount', () => {
			const result = calculateOisyTradeOffer({ ...request(offerCases[0]), sourceAmount: ZERO });

			expect(result).toEqual({
				ok: false,
				reason: 'below_lot' satisfies OisyTradeOfferRejection
			});
		});

		it('does not floor a Buy level down before accumulating its value', () => {
			// Two asks each worth half a quote unit: individually they floor to nothing,
			// together they cover a spend of one. Reducing each level to quote units
			// before summing would report `no_liquidity` on a book that can fill.
			const base = request(offerCases[3]);
			const result = calculateOisyTradeOffer({
				...base,
				pair: { ...base.pair, lot_size: 1n },
				sourceAmount: 1n,
				depth: {
					bids: [],
					asks: [
						{ price: 5_000_000n, quantity: 10n },
						{ price: 5_000_000n, quantity: 10n }
					]
				}
			});

			assert(result.ok);

			expect(result.offer).toEqual({
				price: 5_000_000n,
				quantity: 20n,
				deposit: 1n,
				gross: 20n,
				maxSourceRelease: ZERO
			});
		});
	});

	describe('a Buy that clears the minimum but not once floored onto the lot grid', () => {
		// A 0.01 ICP lot, a 5 USDT floor, and one ask at 1.545 USDT. Spending exactly 5 USDT
		// buys 3.23 ICP, an order worth 4.99035 USDT — under the floor.
		const base = request(offerCases[3]);
		const buyAt = (sourceAmount: bigint) =>
			calculateOisyTradeOffer({
				...base,
				pair: { ...base.pair, lot_size: 1_000_000n, min_notional: 5_000_000n },
				sourceAmount,
				depth: { bids: [], asks: [{ price: 1_545_000n, quantity: 100_000_000_000n }] }
			});

		it('rejects the spend and names the smallest one that clears the floor', () => {
			expect(buyAt(5_000_000n)).toEqual({
				ok: false,
				reason: 'below_min_notional' satisfies OisyTradeOfferRejection,
				// 3.24 ICP at 1.545 USDT.
				minSourceAmount: 5_005_800n
			});
		});

		it('offers at exactly that spend', () => {
			const result = buyAt(5_005_800n);

			assert(result.ok);

			expect(result.offer.quantity).toBe(324_000_000n);
			expect(result.offer.deposit).toBe(5_005_800n);
		});

		it('rejects one unit less, naming the same amount', () => {
			expect(buyAt(5_005_799n)).toEqual({
				ok: false,
				reason: 'below_min_notional',
				minSourceAmount: 5_005_800n
			});
		});
	});

	describe('a Buy whose minimum lies past the level the typed spend stops at', () => {
		// A 0.01 ICP lot and a 5 USDT floor. 5 USDT stops at the 1.545 level, but the 3.24 ICP
		// that clears the floor there would cost 5.0058 USDT, more than these two levels hold.
		const base = request(offerCases[3]);
		const pair = { ...base.pair, lot_size: 1_000_000n, min_notional: 5_000_000n };
		const shallow = [
			{ price: 1_540_000n, quantity: 100_000_000n },
			{ price: 1_545_000n, quantity: 224_000_000n }
		];
		const buyAt = ({ sourceAmount, asks }: { sourceAmount: bigint; asks: PriceLevel[] }) =>
			calculateOisyTradeOffer({ ...base, pair, sourceAmount, depth: { bids: [], asks } });

		it('names no amount when no level can fill an order worth the floor', () => {
			expect(buyAt({ sourceAmount: 5_000_000n, asks: shallow })).toEqual({
				ok: false,
				reason: 'below_min_notional' satisfies OisyTradeOfferRejection
			});
		});

		it('names the amount the next level needs, which then gets an offer', () => {
			// At 1.55 USDT the floor needs 3.23 ICP, for 5.0065 USDT.
			const asks = [...shallow, { price: 1_550_000n, quantity: 100_000_000_000n }];

			expect(buyAt({ sourceAmount: 5_000_000n, asks })).toEqual({
				ok: false,
				reason: 'below_min_notional',
				minSourceAmount: 5_006_500n
			});

			assert(buyAt({ sourceAmount: 5_006_500n, asks }).ok);

			expect(buyAt({ sourceAmount: 5_006_499n, asks })).toEqual({
				ok: false,
				reason: 'below_min_notional',
				minSourceAmount: 5_006_500n
			});
		});
	});

	describe('a Buy refused in the gap a level boundary leaves', () => {
		// A 0.01 ICP lot and a 5 USDT floor. 3.34 ICP at 1.50 USDT is worth 5.01 USDT, so
		// spending 5.01 fills. Spending 5.011 reaches the 1.51 level, where it buys only
		// 3.31 ICP, worth 4.9981 USDT.
		const base = request(offerCases[3]);
		const pair = { ...base.pair, lot_size: 1_000_000n, min_notional: 5_000_000n };
		const asks = [
			{ price: 1_500_000n, quantity: 334_000_000n },
			{ price: 1_510_000n, quantity: 100_000_000_000n }
		];
		const buyAt = (sourceAmount: bigint) =>
			calculateOisyTradeOffer({ ...base, pair, sourceAmount, depth: { bids: [], asks } });

		it('names the minimum for an amount below it', () => {
			expect(buyAt(5_000_000n)).toEqual({
				ok: false,
				reason: 'below_min_notional' satisfies OisyTradeOfferRejection,
				minSourceAmount: 5_010_000n
			});

			assert(buyAt(5_010_000n).ok);
		});

		it('names no minimum for an amount above it, which the refusal would contradict', () => {
			expect(buyAt(5_011_000n)).toEqual({ ok: false, reason: 'below_min_notional' });
		});
	});

	describe('a Sell under the floor or one lot', () => {
		// A 0.01 ICP lot and a 5 USDT floor, as above. Selling 1 ICP clears the lot but is
		// worth 1.545 USDT; the floor needs 3.24 ICP at that bid.
		const base = request(offerCases[0]);
		const sellAt = ({ sourceAmount, bids }: { sourceAmount: bigint; bids: PriceLevel[] }) =>
			calculateOisyTradeOffer({
				...base,
				pair: { ...base.pair, lot_size: 1_000_000n, min_notional: 5_000_000n },
				sourceAmount,
				depth: { bids, asks: [] }
			});
		const oneBid = [{ price: 1_545_000n, quantity: 100_000_000_000n }];

		it('names the smallest Sell the bids take for an amount under the floor', () => {
			expect(sellAt({ sourceAmount: 100_000_000n, bids: oneBid })).toEqual({
				ok: false,
				reason: 'below_min_notional' satisfies OisyTradeOfferRejection,
				minSourceAmount: 324_000_000n
			});
		});

		it('names the same amount for a Sell below one lot', () => {
			expect(sellAt({ sourceAmount: 500_000n, bids: oneBid })).toEqual({
				ok: false,
				reason: 'below_lot' satisfies OisyTradeOfferRejection,
				minSourceAmount: 324_000_000n
			});
		});

		it('offers at exactly that amount, and not one lot less', () => {
			assert(sellAt({ sourceAmount: 324_000_000n, bids: oneBid }).ok);

			expect(sellAt({ sourceAmount: 323_999_999n, bids: oneBid })).toEqual({
				ok: false,
				reason: 'below_min_notional',
				minSourceAmount: 324_000_000n
			});
		});

		it('takes the lower price a larger Sell reaches deeper in the book', () => {
			// 1 ICP bid at 2 USDT cannot hold the 2.5 ICP the floor needs there, and selling
			// more reaches the 1 USDT level, where the floor needs 5 ICP.
			const bids = [
				{ price: 2_000_000n, quantity: 100_000_000n },
				{ price: 1_000_000n, quantity: 100_000_000_000n }
			];

			expect(sellAt({ sourceAmount: 100_000_000n, bids })).toEqual({
				ok: false,
				reason: 'below_min_notional',
				minSourceAmount: 500_000_000n
			});

			assert(sellAt({ sourceAmount: 500_000_000n, bids }).ok);

			expect(sellAt({ sourceAmount: 499_000_000n, bids }).ok).toBeFalsy();
		});

		it('names no amount when the bids cannot fill an order worth the floor', () => {
			expect(
				sellAt({
					sourceAmount: 100_000_000n,
					bids: [{ price: 1_000_000n, quantity: 100_000_000n }]
				})
			).toEqual({ ok: false, reason: 'below_min_notional' });
		});
	});

	describe('a Buy that cannot afford one lot', () => {
		// A pair where one lot is worth far more than the 5 USDT floor: a 0.01 lot of an
		// 8-decimal base at about 100,000 USDT. The best ask holds only half a lot, so one
		// lot reaches the next, dearer level.
		const base = request(offerCases[3]);
		const asks = [
			{ price: 100_000_000_000n, quantity: 500_000n },
			{ price: 100_100_000_000n, quantity: 100_000_000n }
		];
		const buyAt = (sourceAmount: bigint) =>
			calculateOisyTradeOffer({
				...base,
				pair: { ...base.pair, lot_size: 1_000_000n, min_notional: 5_000_000n },
				sourceAmount,
				depth: { bids: [], asks }
			});

		it('names what one lot costs at the level it reaches', () => {
			// 10 USDT clears the floor but buys no lot. One lot at the second level's
			// 100,100 USDT costs 1,001 USDT.
			expect(buyAt(10_000_000n)).toEqual({
				ok: false,
				reason: 'below_lot' satisfies OisyTradeOfferRejection,
				minSourceAmount: 1_001_000_000n
			});
		});

		it('offers at exactly that spend, and not one unit less', () => {
			const result = buyAt(1_001_000_000n);

			assert(result.ok);

			expect(result.offer.quantity).toBe(1_000_000n);
			expect(buyAt(1_000_999_999n)).toEqual({
				ok: false,
				reason: 'below_lot',
				minSourceAmount: 1_001_000_000n
			});
		});
	});
});

describe('calculateOisyTradeMinimum', () => {
	// A 0.01 lot of an 8-decimal base and a 5 USDT floor.
	const base = request(offerCases[0]);
	const pair = { ...base.pair, lot_size: 1_000_000n, min_notional: 5_000_000n };
	const level = (price: bigint) => [{ price, quantity: 100_000_000_000n }];

	it('says the floor sets the minimum when one lot is worth less', () => {
		expect(
			calculateOisyTradeMinimum({
				pair,
				side: toSide('buy'),
				depth: { bids: [], asks: level(1_545_000n) }
			})
		).toEqual({ sourceAmount: 5_005_800n, oneLot: false });
		expect(
			calculateOisyTradeMinimum({
				pair,
				side: toSide('sell'),
				depth: { bids: level(1_545_000n), asks: [] }
			})
		).toEqual({ sourceAmount: 324_000_000n, oneLot: false });
	});

	it('says one lot is the minimum when one lot already clears the floor', () => {
		// One lot at 1,000 USDT is worth 10 USDT.
		expect(
			calculateOisyTradeMinimum({
				pair,
				side: toSide('buy'),
				depth: { bids: [], asks: level(1_000_000_000n) }
			})
		).toEqual({ sourceAmount: 10_000_000n, oneLot: true });
		expect(
			calculateOisyTradeMinimum({
				pair,
				side: toSide('sell'),
				depth: { bids: level(1_000_000_000n), asks: [] }
			})
		).toEqual({ sourceAmount: 1_000_000n, oneLot: true });
	});

	it('names nothing when the book cannot fill an order worth the floor', () => {
		expect(
			calculateOisyTradeMinimum({ pair, side: toSide('buy'), depth: { bids: [], asks: [] } })
		).toBeUndefined();
	});

	describe('with a ceiling one lot can exceed', () => {
		// A 6 USDT ceiling: one lot at 1,000 USDT is worth 10 USDT, over it.
		const capped = { ...pair, max_notional: toNullable(6_000_000n) };

		it('names nothing when the smallest order on every level is over the ceiling', () => {
			expect(
				calculateOisyTradeMinimum({
					pair: capped,
					side: toSide('buy'),
					depth: { bids: [], asks: level(1_000_000_000n) }
				})
			).toBeUndefined();
			expect(
				calculateOisyTradeMinimum({
					pair: capped,
					side: toSide('sell'),
					depth: { bids: level(1_000_000_000n), asks: [] }
				})
			).toBeUndefined();
		});

		it('moves on to a lower bid where the smallest sell fits under the ceiling', () => {
			// One lot at 1,000 USDT is over the ceiling; past it, two lots at 300 USDT are worth
			// exactly 6 USDT.
			const bids = [
				{ price: 1_000_000_000n, quantity: 1_000_000n },
				{ price: 300_000_000n, quantity: 100_000_000_000n }
			];

			expect(
				calculateOisyTradeMinimum({ pair: capped, side: toSide('sell'), depth: { bids, asks: [] } })
			).toEqual({ sourceAmount: 2_000_000n, oneLot: false });

			assert(
				calculateOisyTradeOffer({
					pair: capped,
					side: toSide('sell'),
					sourceAmount: 2_000_000n,
					depth: { bids, asks: [] }
				}).ok
			);
		});

		it('names no amount when refusing a buy as too small, rather than one over the ceiling', () => {
			expect(
				calculateOisyTradeOffer({
					pair: capped,
					side: toSide('buy'),
					sourceAmount: 3_000_000n,
					depth: { bids: [], asks: level(1_000_000_000n) }
				})
			).toEqual({ ok: false, reason: 'below_lot' });
		});
	});

	it('throws on a non-positive lot size', () => {
		expect(() =>
			calculateOisyTradeMinimum({
				pair: { ...pair, lot_size: ZERO },
				side: toSide('buy'),
				depth: { bids: [], asks: level(1_545_000n) }
			})
		).toThrow(/non-positive lot size/);
	});
});

describe('the offer-calculation fixture', () => {
	it('declares receive amounts consistent with its own fees', () => {
		const takerFeeBps = BigInt(fixturePair.takerFeeBps);

		offerCases.forEach(({ id, side, expect: expected, expectReceive }) => {
			const gross = BigInt(expected.gross as string);
			// Rounded up, so the quoted amount is never a base unit optimistic.
			const takerFee = (gross * takerFeeBps + BASIS_POINTS - 1n) / BASIS_POINTS;
			const ledgerFee = BigInt(side === 'sell' ? fees.quoteLedgerFee : fees.baseLedgerFee);

			expect(gross - takerFee - ledgerFee, `case ${id}`).toBe(BigInt(expectReceive as string));
		});
	});
});
