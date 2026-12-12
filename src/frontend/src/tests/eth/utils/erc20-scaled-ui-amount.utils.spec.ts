import { ERC20_SCALED_UI_AMOUNT_MULTIPLIER_ONE } from '$eth/constants/erc20.constants';
import {
	fromErc20ScaledUiAmount,
	toDisplayedErc20Amount,
	toErc20ScaledUiAmount
} from '$eth/utils/erc20-scaled-ui-amount.utils';
import { ZERO } from '$lib/constants/app.constants';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';

describe('erc20-scaled-ui-amount.utils', () => {
	const one = ERC20_SCALED_UI_AMOUNT_MULTIPLIER_ONE;
	const fourfold = 4n * one;
	// A multiplier with a long fraction.
	const uneven = 3_001_352_514_631_277_880n;
	// A multiplier below one, as after a reverse split.
	const half = one / 2n;

	describe('toErc20ScaledUiAmount', () => {
		it('should multiply the raw amount by the multiplier', () => {
			expect(toErc20ScaledUiAmount({ amount: 2n * one, multiplier: fourfold })).toBe(8n * one);
		});

		it('should round down', () => {
			expect(toErc20ScaledUiAmount({ amount: 1n, multiplier: half })).toBe(ZERO);
			expect(toErc20ScaledUiAmount({ amount: 3n, multiplier: half })).toBe(1n);
		});

		it('should leave an amount unchanged at a multiplier of one', () => {
			expect(toErc20ScaledUiAmount({ amount: 123_456_789n, multiplier: one })).toBe(123_456_789n);
		});

		it('should scale a negative amount like its size', () => {
			expect(toErc20ScaledUiAmount({ amount: -3n, multiplier: half })).toBe(-1n);
		});
	});

	describe('fromErc20ScaledUiAmount', () => {
		it.each([
			{ name: 'a multiplier of four', multiplier: fourfold },
			{ name: 'a multiplier with a long fraction', multiplier: uneven },
			{ name: 'a multiplier of one', multiplier: one },
			{ name: 'a multiplier below one', multiplier: half }
		])(
			'should never move more than the amount typed, with the smallest raw amount, at $name',
			({ multiplier }) => {
				[1n, 7n, 10n ** 6n, one, 123_456_789_012_345_678_901n].forEach((amount) => {
					const raw = fromErc20ScaledUiAmount({ amount, multiplier });
					const stated = toErc20ScaledUiAmount({ amount: raw, multiplier });

					expect(stated).toBeLessThanOrEqual(amount);

					if (raw > ZERO) {
						expect(toErc20ScaledUiAmount({ amount: raw - 1n, multiplier })).toBeLessThan(stated);
					}
				});
			}
		);

		it('should give back the raw amount a scaled one was stated from, at a multiplier of one or more', () => {
			[fourfold, uneven, one].forEach((multiplier) => {
				[1n, 2n, 999n, one, 15_788_827_500_000_000_000n].forEach((amount) => {
					expect(
						fromErc20ScaledUiAmount({
							amount: toErc20ScaledUiAmount({ amount, multiplier }),
							multiplier
						})
					).toBe(amount);
				});
			});
		});

		it('should take one share at four shares per unit as a quarter unit', () => {
			expect(fromErc20ScaledUiAmount({ amount: one, multiplier: fourfold })).toBe(one / 4n);
		});

		it('should state as much as it can below an amount no raw amount states', () => {
			// One unit at a multiplier of four states four units, so one unit more states three below.
			const amount = 4n * one + 3n;

			const raw = fromErc20ScaledUiAmount({ amount, multiplier: fourfold });

			expect(toErc20ScaledUiAmount({ amount: raw, multiplier: fourfold })).toBe(4n * one);
		});

		it('should take the smallest raw amount where several state the same, below a multiplier of one', () => {
			// Raw 2 and 3 both state 1 at a half.
			expect(fromErc20ScaledUiAmount({ amount: 1n, multiplier: half })).toBe(2n);
		});

		it('should move nothing for an amount of zero or below', () => {
			expect(fromErc20ScaledUiAmount({ amount: ZERO, multiplier: fourfold })).toBe(ZERO);
			expect(fromErc20ScaledUiAmount({ amount: -5n, multiplier: fourfold })).toBe(ZERO);
		});

		it('should move nothing for an amount below what one raw unit states', () => {
			expect(fromErc20ScaledUiAmount({ amount: 3n, multiplier: fourfold })).toBe(ZERO);
		});
	});

	describe('toDisplayedErc20Amount', () => {
		it('should scale an amount of a token the store holds a multiplier for', () => {
			expect(
				toDisplayedErc20Amount({
					amount: 2n,
					token: mockValidErc20Token,
					scaledUiAmounts: { [mockValidErc20Token.id]: fourfold }
				})
			).toBe(8n);
		});

		it('should leave the amount of a token read without a scaled UI amount unchanged', () => {
			expect(
				toDisplayedErc20Amount({
					amount: 2n,
					token: mockValidErc20Token,
					scaledUiAmounts: { [mockValidErc20Token.id]: null }
				})
			).toBe(2n);
		});

		it('should leave the amount of a token not read yet, or of no token, unchanged', () => {
			expect(
				toDisplayedErc20Amount({ amount: 2n, token: mockValidErc20Token, scaledUiAmounts: {} })
			).toBe(2n);
			expect(
				toDisplayedErc20Amount({
					amount: 2n,
					token: undefined,
					scaledUiAmounts: { [mockValidErc20Token.id]: fourfold }
				})
			).toBe(2n);
		});
	});
});
