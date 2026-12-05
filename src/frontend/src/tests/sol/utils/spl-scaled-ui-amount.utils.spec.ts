import { ZERO } from '$lib/constants/app.constants';
import { SPL_TOKEN_MAX_AMOUNT, TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import {
	fromScaledUiAmount,
	parseScaledUiAmountConfig,
	scaledUiAmountMultiplier,
	toScaledUiAmount
} from '$sol/utils/spl-scaled-ui-amount.utils';
import { address, lamports, type Base64EncodedBytes } from '@solana/kit';

describe('spl-scaled-ui-amount.utils', () => {
	// The tokenized stocks' decimals.
	const decimals = 8;

	const mintAccount = ({
		type = 'mint',
		extensions,
		mintDecimals = decimals
	}: {
		type?: string;
		extensions?: { extension: string; state?: Record<string, unknown> }[];
		// `null` leaves them out.
		mintDecimals?: number | null;
	}): NonNullable<SolanaParsedAccountInfo> => ({
		executable: false,
		lamports: lamports(1_461_600n),
		owner: address(TOKEN_2022_PROGRAM_ADDRESS),
		space: 82n,
		data: {
			program: 'spl-token-2022',
			space: 82n,
			parsed: {
				type,
				info: {
					...(mintDecimals !== null && { decimals: mintDecimals }),
					...(extensions !== undefined && { extensions })
				}
			}
		}
	});

	const scaledUiAmountConfig = (state: Record<string, unknown>) =>
		mintAccount({ extensions: [{ extension: 'scaledUiAmountConfig', state }] });

	// A fixed walk over amounts from one raw unit to about ten thousand tokens, so a failure
	// reproduces.
	const amounts = (count: number): bigint[] =>
		Array.from({ length: count }, (_, index) =>
			BigInt((index * 7_919 + 1) ** 2 % 1_000_000_000_007)
		);

	describe('parseScaledUiAmountConfig', () => {
		it('should read the multipliers and the effective time the RPC prints', () => {
			expect(
				parseScaledUiAmountConfig(
					scaledUiAmountConfig({
						authority: 'S7vYFFWH6BjJyEsdrPQpqpYTqLTrPRK6KW3VwsJuRaS',
						multiplier: '1',
						newMultiplier: '10',
						newMultiplierEffectiveTimestamp: 1_763_337_300
					})
				)
			).toStrictEqual({
				multiplier: 1,
				newMultiplier: 10,
				newMultiplierEffectiveTimestamp: 1_763_337_300,
				decimals: 8
			});
		});

		it('should return undefined for a mint without the extension', () => {
			expect(parseScaledUiAmountConfig(mintAccount({}))).toBeUndefined();
			expect(
				parseScaledUiAmountConfig(
					mintAccount({ extensions: [{ extension: 'tokenMetadata', state: { symbol: 'X' } }] })
				)
			).toBeUndefined();
		});

		it('should return undefined for an account that is not a mint', () => {
			expect(
				parseScaledUiAmountConfig(
					mintAccount({
						type: 'account',
						extensions: [
							{
								extension: 'scaledUiAmountConfig',
								state: { multiplier: '10', newMultiplier: '10', newMultiplierEffectiveTimestamp: 0 }
							}
						]
					})
				)
			).toBeUndefined();
		});

		it('should throw for an account the RPC did not parse', () => {
			expect(() =>
				parseScaledUiAmountConfig({
					...mintAccount({}),
					data: ['' as Base64EncodedBytes, 'base64']
				})
			).toThrow('Unreadable scaled UI amount configuration.');
		});

		it('should throw for the extension without its state', () => {
			expect(() =>
				parseScaledUiAmountConfig(
					mintAccount({ extensions: [{ extension: 'scaledUiAmountConfig' }] })
				)
			).toThrow('Unreadable scaled UI amount configuration.');
		});

		it.each([
			{ multiplier: '0', newMultiplier: '1', newMultiplierEffectiveTimestamp: 0 },
			{ multiplier: '1', newMultiplier: '-2', newMultiplierEffectiveTimestamp: 0 },
			{ multiplier: 'x', newMultiplier: '1', newMultiplierEffectiveTimestamp: 0 },
			{ multiplier: '1', newMultiplier: '1' },
			{}
		])('should throw for a configuration it cannot read: %o', (state) => {
			expect(() => parseScaledUiAmountConfig(scaledUiAmountConfig(state))).toThrow();
		});

		// The largest multiplier under which the largest amount, 2^64 as a double, stays finite.
		const largestMultiplier = Number.MAX_VALUE / 2 ** 64;

		it.each(['multiplier', 'newMultiplier'])(
			'should throw for a %s under which the largest amount overflows',
			(field) => {
				expect(() =>
					parseScaledUiAmountConfig(
						scaledUiAmountConfig({
							multiplier: '1',
							newMultiplier: '1',
							newMultiplierEffectiveTimestamp: 0,
							[field]: `${largestMultiplier * 2}`
						})
					)
				).toThrow('Unreadable scaled UI amount configuration.');
			}
		);

		it('should read the largest multiplier under which every amount scales, and state every amount with it', () => {
			const config = parseScaledUiAmountConfig(
				scaledUiAmountConfig({
					multiplier: `${largestMultiplier}`,
					newMultiplier: `${largestMultiplier}`,
					newMultiplierEffectiveTimestamp: 0
				})
			);

			expect(config?.multiplier).toBe(largestMultiplier);

			expect(
				toScaledUiAmount({ amount: SPL_TOKEN_MAX_AMOUNT, multiplier: largestMultiplier, decimals })
			).toBeGreaterThan(SPL_TOKEN_MAX_AMOUNT);
		});

		it.each([null, -1, 2.5, 256])(
			'should throw for a mint whose decimals it cannot read: %s',
			(mintDecimals) => {
				expect(() =>
					parseScaledUiAmountConfig(
						mintAccount({
							mintDecimals,
							extensions: [
								{
									extension: 'scaledUiAmountConfig',
									state: {
										multiplier: '1',
										newMultiplier: '10',
										newMultiplierEffectiveTimestamp: 0
									}
								}
							]
						})
					)
				).toThrow('Unreadable scaled UI amount configuration.');
			}
		);
	});

	describe('scaledUiAmountMultiplier', () => {
		const config = {
			multiplier: 1,
			newMultiplier: 10,
			newMultiplierEffectiveTimestamp: 1_000,
			decimals
		};

		it('should keep the multiplier before the new one takes effect', () => {
			expect(scaledUiAmountMultiplier({ config, nowSeconds: 999.5 })).toBe(1);
		});

		it('should take the new multiplier from its effective time on', () => {
			expect(scaledUiAmountMultiplier({ config, nowSeconds: 1_000 })).toBe(10);
			expect(scaledUiAmountMultiplier({ config, nowSeconds: 2_000 })).toBe(10);
		});

		it('should use the current time by default', () => {
			expect(
				scaledUiAmountMultiplier({
					config: { ...config, newMultiplierEffectiveTimestamp: Date.now() / 1000 + 60 }
				})
			).toBe(1);
		});
	});

	describe('toScaledUiAmount', () => {
		it.each([Number.NaN, -1, 2.5, 256])('should refuse %s decimals', (mintDecimals) => {
			expect(() =>
				toScaledUiAmount({ amount: 7n, multiplier: 10, decimals: mintDecimals })
			).toThrow(RangeError);
		});

		it('should state a raw amount in the scaled terms, in base units', () => {
			expect(toScaledUiAmount({ amount: 1_754_702_433n, multiplier: 10, decimals })).toBe(
				17_547_024_330n
			);
			expect(toScaledUiAmount({ amount: 100_000_000n, multiplier: 2.01169059, decimals })).toBe(
				201_169_059n
			);
		});

		it('should round down', () => {
			expect(toScaledUiAmount({ amount: 3n, multiplier: 0.5111362527152737, decimals })).toBe(1n);
		});

		it('should scale a negative amount like its size', () => {
			expect(toScaledUiAmount({ amount: -3n, multiplier: 0.5111362527152737, decimals })).toBe(-1n);
			expect(toScaledUiAmount({ amount: -7n, multiplier: 10, decimals })).toBe(-70n);
		});

		it('should keep zero', () => {
			expect(toScaledUiAmount({ amount: ZERO, multiplier: 4, decimals })).toBe(ZERO);
		});

		it('should state an amount as the token program prints it past 2^52 base units', () => {
			// The product is 9,007,199,254,756,830 base units, and the program prints 90071992.54756831.
			expect(
				toScaledUiAmount({ amount: 8_193_577_053_358_346n, multiplier: 1.0993, decimals: 8 })
			).toBe(9_007_199_254_756_831n);
		});

		it.each([0, 6, 8, 9, 18])(
			'should state the product itself below 2^52 base units, at %s decimals',
			(mintDecimals) => {
				[10, 4, 2.0116905912345, 1.0993, 1.0012, 0.5111362527152737].forEach((multiplier) =>
					// Up to just below 2^52 base units of scaled amount.
					Array.from({ length: 200 }, (_, index) =>
						BigInt(Math.floor(((2 ** 52 - 1) / multiplier) * ((index + 1) / 200)))
					).forEach((raw) => {
						const product = BigInt(Math.trunc(Number(raw) * multiplier));

						expect(toScaledUiAmount({ amount: raw, multiplier, decimals: mintDecimals })).toBe(
							product
						);
					})
				);
			}
		);
	});

	describe('fromScaledUiAmount', () => {
		it('should move exactly an amount the multiplier states exactly', () => {
			// The token program's own conversion divides in floating point and comes out a unit short.
			expect(fromScaledUiAmount({ amount: 100_000_000n, multiplier: 10, decimals })).toBe(
				10_000_000n
			);
			expect(fromScaledUiAmount({ amount: 1_000_000n, multiplier: 10, decimals })).toBe(100_000n);
			expect(fromScaledUiAmount({ amount: 400_000_000n, multiplier: 4, decimals })).toBe(
				100_000_000n
			);
		});

		it('should keep zero', () => {
			expect(fromScaledUiAmount({ amount: ZERO, multiplier: 0.5111362527152737, decimals })).toBe(
				ZERO
			);
		});

		it.each([10, 4, 2.0116905912345, 1.0993, 1.0012, 1.0039051234])(
			'should give back every raw amount it states at a multiplier of %s',
			(multiplier) => {
				amounts(300).forEach((raw) =>
					expect(
						fromScaledUiAmount({
							amount: toScaledUiAmount({ amount: raw, multiplier, decimals }),
							multiplier,
							decimals
						})
					).toBe(raw)
				);
			}
		);

		it('should never ask for more than a balance below a multiplier of one', () => {
			const multiplier = 0.5111362527152737;

			amounts(300).forEach((raw) => {
				const stated = toScaledUiAmount({ amount: raw, multiplier, decimals });
				const back = fromScaledUiAmount({ amount: stated, multiplier, decimals });

				expect(back).toBeLessThanOrEqual(raw);
				expect(toScaledUiAmount({ amount: back, multiplier, decimals })).toBe(stated);
			});
		});

		it.each([10, 4, 2.0116905912345, 1.0993, 0.5111362527152737])(
			'should never state more than the amount typed at a multiplier of %s',
			(multiplier) => {
				amounts(300).forEach((typed) =>
					expect(
						toScaledUiAmount({
							amount: fromScaledUiAmount({ amount: typed, multiplier, decimals }),
							multiplier,
							decimals
						})
					).toBeLessThanOrEqual(typed)
				);
			}
		);

		it('should never state more than typed as the token program prints it past 2^52 base units', () => {
			// One raw unit more states 9,007,199,254,756,831, which the program prints as 90071992.54756831.
			const back = fromScaledUiAmount({
				amount: 9_007_199_254_756_830n,
				multiplier: 1.0993,
				decimals: 8
			});

			expect(back).toBe(8_193_577_053_358_344n);
			expect(toScaledUiAmount({ amount: back, multiplier: 1.0993, decimals: 8 })).toBe(
				9_007_199_254_756_828n
			);
		});

		it('should state at most the amount typed where floating point counts in steps wider than one unit', () => {
			const multiplier = 1.0993;

			const back = fromScaledUiAmount({
				amount: 17_000_000_000_000_001_025n,
				multiplier,
				decimals
			});

			// Scaled amounts this large come in steps of 2,048: this is the most one states within it.
			expect(toScaledUiAmount({ amount: back, multiplier, decimals })).toBe(
				17_000_000_000_000_000_000n
			);
		});

		it.each([10, 1.0993, 0.5111362527152737])(
			'should stay within what a token account holds at a multiplier of %s',
			(multiplier) => {
				const whole = toScaledUiAmount({ amount: SPL_TOKEN_MAX_AMOUNT, multiplier, decimals });

				[whole, whole * 2n].forEach((typed) => {
					const back = fromScaledUiAmount({ amount: typed, multiplier, decimals });

					expect(back).toBeLessThanOrEqual(SPL_TOKEN_MAX_AMOUNT);
					expect(toScaledUiAmount({ amount: back, multiplier, decimals })).toBe(whole);
				});
			}
		);

		it.each([10, 2.0116905912345, 1.0993, 0.5111362527152737, 0.001])(
			'should never state more than typed nor leave the range, across it, at a multiplier of %s',
			(multiplier) => {
				// Each power of two up to past the range, with an offset so that no amount is round.
				const typedAmounts = Array.from(
					{ length: 70 },
					(_, exponent) => (1n << BigInt(exponent)) + 1_025n
				);

				typedAmounts.forEach((typed) => {
					const back = fromScaledUiAmount({ amount: typed, multiplier, decimals });
					const stated = toScaledUiAmount({ amount: back, multiplier, decimals });

					expect(back).toBeLessThanOrEqual(SPL_TOKEN_MAX_AMOUNT);
					expect(stated).toBeLessThanOrEqual(typed);
					// The first raw amount that states it.
					expect(
						back === ZERO || toScaledUiAmount({ amount: back - 1n, multiplier, decimals }) < stated
					).toBeTruthy();
				});
			}
		);
	});
});
