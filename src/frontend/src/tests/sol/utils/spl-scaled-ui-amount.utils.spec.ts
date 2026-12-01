import { ZERO } from '$lib/constants/app.constants';
import { TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import {
	fromScaledUiAmount,
	parseScaledUiAmountConfig,
	scaledUiAmountMultiplier,
	toScaledUiAmount
} from '$sol/utils/spl-scaled-ui-amount.utils';
import { address, lamports } from '@solana/kit';

describe('spl-scaled-ui-amount.utils', () => {
	const mintAccount = ({
		type = 'mint',
		extensions
	}: {
		type?: string;
		extensions?: { extension: string; state: Record<string, unknown> }[];
	}): NonNullable<SolanaParsedAccountInfo> => ({
		executable: false,
		lamports: lamports(1_461_600n),
		owner: address(TOKEN_2022_PROGRAM_ADDRESS),
		space: 82n,
		data: {
			program: 'spl-token-2022',
			space: 82n,
			parsed: { type, info: { decimals: 8, ...(extensions !== undefined && { extensions }) } }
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
				newMultiplierEffectiveTimestamp: 1_763_337_300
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

		it.each([
			{ multiplier: '0', newMultiplier: '1', newMultiplierEffectiveTimestamp: 0 },
			{ multiplier: '1', newMultiplier: '-2', newMultiplierEffectiveTimestamp: 0 },
			{ multiplier: 'x', newMultiplier: '1', newMultiplierEffectiveTimestamp: 0 },
			{ multiplier: '1', newMultiplier: '1' },
			{}
		])('should throw for a configuration it cannot read: %o', (state) => {
			expect(() => parseScaledUiAmountConfig(scaledUiAmountConfig(state))).toThrow();
		});
	});

	describe('scaledUiAmountMultiplier', () => {
		const config = { multiplier: 1, newMultiplier: 10, newMultiplierEffectiveTimestamp: 1_000 };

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
		it('should state a raw amount in the scaled terms, in base units', () => {
			expect(toScaledUiAmount({ amount: 1_754_702_433n, decimals: 8, multiplier: 10 })).toBe(
				17_547_024_330n
			);
			expect(toScaledUiAmount({ amount: 100_000_000n, decimals: 8, multiplier: 2.01169059 })).toBe(
				201_169_059n
			);
		});

		it('should round down', () => {
			expect(toScaledUiAmount({ amount: 3n, decimals: 8, multiplier: 0.5111362527152737 })).toBe(
				1n
			);
		});

		it('should scale a negative amount like its size', () => {
			expect(toScaledUiAmount({ amount: -3n, decimals: 8, multiplier: 0.5111362527152737 })).toBe(
				-1n
			);
			expect(toScaledUiAmount({ amount: -7n, decimals: 6, multiplier: 10 })).toBe(-70n);
		});

		it('should keep zero', () => {
			expect(toScaledUiAmount({ amount: ZERO, decimals: 8, multiplier: 4 })).toBe(ZERO);
		});
	});

	describe('fromScaledUiAmount', () => {
		it('should move exactly an amount the multiplier states exactly', () => {
			// The token program's own conversion divides in floating point and comes out a unit short.
			expect(fromScaledUiAmount({ amount: 100_000_000n, decimals: 8, multiplier: 10 })).toBe(
				10_000_000n
			);
			expect(fromScaledUiAmount({ amount: 1_000_000n, decimals: 6, multiplier: 10 })).toBe(
				100_000n
			);
			expect(fromScaledUiAmount({ amount: 400_000_000n, decimals: 8, multiplier: 4 })).toBe(
				100_000_000n
			);
		});

		it('should keep zero', () => {
			expect(
				fromScaledUiAmount({ amount: ZERO, decimals: 8, multiplier: 0.5111362527152737 })
			).toBe(ZERO);
		});

		it.each([10, 4, 2.0116905912345, 1.0993, 1.0012, 1.0039051234])(
			'should give back every raw amount it states at a multiplier of %s',
			(multiplier) => {
				amounts(300).forEach((raw) =>
					expect(
						fromScaledUiAmount({
							amount: toScaledUiAmount({ amount: raw, decimals: 8, multiplier }),
							decimals: 8,
							multiplier
						})
					).toBe(raw)
				);
			}
		);

		it('should never ask for more than a balance below a multiplier of one', () => {
			const multiplier = 0.5111362527152737;

			amounts(300).forEach((raw) => {
				const stated = toScaledUiAmount({ amount: raw, decimals: 8, multiplier });
				const back = fromScaledUiAmount({ amount: stated, decimals: 8, multiplier });

				expect(back).toBeLessThanOrEqual(raw);
				expect(toScaledUiAmount({ amount: back, decimals: 8, multiplier })).toBe(stated);
			});
		});

		it.each([10, 4, 2.0116905912345, 1.0993, 0.5111362527152737])(
			'should never state more than the amount typed at a multiplier of %s',
			(multiplier) => {
				amounts(300).forEach((typed) =>
					expect(
						toScaledUiAmount({
							amount: fromScaledUiAmount({ amount: typed, decimals: 8, multiplier }),
							decimals: 8,
							multiplier
						})
					).toBeLessThanOrEqual(typed)
				);
			}
		);
	});
});
