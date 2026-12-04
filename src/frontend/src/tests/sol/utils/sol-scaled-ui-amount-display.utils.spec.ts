import { SPL_TOKEN_MAX_AMOUNT } from '$sol/constants/sol.constants';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolSimulationPreview } from '$sol/types/sol-simulation';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import {
	toDisplayedSolInstructions,
	toDisplayedSolSimulationPreview,
	toDisplayedSolTransaction,
	toDisplayedSplAmount,
	type SplScaledUiAmounts
} from '$sol/utils/sol-scaled-ui-amount-display.utils';
import { createMockSolTransactionsUi } from '$tests/mocks/sol-transactions.mock';
import { mockSolAddress, mockSolAddress2, mockSplAddress } from '$tests/mocks/sol.mock';

describe('sol-scaled-ui-amount-display.utils', () => {
	const scaled = mockSplAddress;
	const plain = mockSolAddress2;

	const scaledUiAmounts: SplScaledUiAmounts = {
		[scaled]: { multiplier: 1, newMultiplier: 10, newMultiplierEffectiveTimestamp: 0, decimals: 8 },
		[plain]: null
	};

	// The largest amount a token account can hold, at the multiplier of 10 and 8 decimals, as the
	// balances and the token program state it: 1844674407370.95507812.
	const largestScaled = 184_467_440_737_095_507_812n;

	describe('toDisplayedSplAmount', () => {
		it('should scale an amount of a mint with a scaled UI amount', () => {
			expect(toDisplayedSplAmount({ amount: 7n, tokenAddress: scaled, scaledUiAmounts })).toBe(70n);
		});

		it('should scale a change in a balance like its size', () => {
			expect(toDisplayedSplAmount({ amount: -7n, tokenAddress: scaled, scaledUiAmounts })).toBe(
				-70n
			);
		});

		it('should scale the balance of a real holder exactly', () => {
			expect(
				toDisplayedSplAmount({
					amount: 1_754_702_433n,
					tokenAddress: scaled,
					scaledUiAmounts
				})
			).toBe(17_547_024_330n);
		});

		it('should keep an amount of a mint without one, of one not read yet and of SOL', () => {
			expect(toDisplayedSplAmount({ amount: 7n, tokenAddress: plain, scaledUiAmounts })).toBe(7n);
			expect(
				toDisplayedSplAmount({
					amount: 7n,
					tokenAddress: mockSolAddress,
					scaledUiAmounts
				})
			).toBe(7n);
			expect(toDisplayedSplAmount({ amount: 7n, tokenAddress: undefined, scaledUiAmounts })).toBe(
				7n
			);
			expect(
				toDisplayedSplAmount({
					amount: 7n,
					tokenAddress: scaled,
					scaledUiAmounts: undefined
				})
			).toBe(7n);
		});

		it('should scale the largest amount as the balances scale it', () => {
			expect(
				toDisplayedSplAmount({
					amount: SPL_TOKEN_MAX_AMOUNT,
					tokenAddress: scaled,
					scaledUiAmounts
				})
			).toBe(largestScaled);
		});
	});

	describe('toDisplayedSolInstructions', () => {
		it('should scale the amounts and what a closed account held, nested lines included', () => {
			const instructions: SolInstructionSummary[] = [
				{
					kind: 'route',
					program: mockSolAddress,
					children: [
						{ kind: 'send', amount: 3n, tokenAddress: scaled, decimals: 8 },
						{ kind: 'receive', amount: 5n, tokenAddress: plain, decimals: 6 }
					]
				},
				{ kind: 'closeTokenAccount', tokenAddress: scaled, wrapped: 2n, returned: 2_039_280n },
				{ kind: 'send', amount: 1_000n }
			];

			expect(toDisplayedSolInstructions({ instructions, scaledUiAmounts })).toStrictEqual([
				{
					kind: 'route',
					program: mockSolAddress,
					children: [
						{ kind: 'send', amount: 30n, tokenAddress: scaled, decimals: 8 },
						{ kind: 'receive', amount: 5n, tokenAddress: plain, decimals: 6 }
					]
				},
				{
					kind: 'closeTokenAccount',
					tokenAddress: scaled,
					wrapped: 20n,
					returned: 2_039_280n,
					decimals: 8
				},
				{ kind: 'send', amount: 1_000n }
			]);
		});

		it('should scale a transfer of the largest amount and keep an approval of it', () => {
			const approval = { kind: 'approve' as const, tokenAddress: scaled, decimals: 8 };

			const instructions: SolInstructionSummary[] = [
				{ kind: 'send', amount: SPL_TOKEN_MAX_AMOUNT, tokenAddress: scaled, decimals: 8 },
				{ ...approval, amount: SPL_TOKEN_MAX_AMOUNT, counterparty: mockSolAddress2 },
				{ ...approval, amount: 5n, counterparty: mockSolAddress2 }
			];

			expect(toDisplayedSolInstructions({ instructions, scaledUiAmounts })).toStrictEqual([
				{ kind: 'send', amount: largestScaled, tokenAddress: scaled, decimals: 8 },
				{ ...approval, amount: SPL_TOKEN_MAX_AMOUNT, counterparty: mockSolAddress2 },
				{ ...approval, amount: 50n, counterparty: mockSolAddress2 }
			]);
		});

		// An unchecked transfer names no decimals, and the scaled amount is in base units of the
		// mint's.
		it("should give a scaled line without decimals its mint's decimals", () => {
			const instructions: SolInstructionSummary[] = [
				{ kind: 'send', amount: 3n, tokenAddress: scaled, counterparty: mockSolAddress2 },
				{ kind: 'closeTokenAccount', tokenAddress: scaled, wrapped: 2n }
			];

			expect(toDisplayedSolInstructions({ instructions, scaledUiAmounts })).toStrictEqual([
				{
					kind: 'send',
					amount: 30n,
					tokenAddress: scaled,
					decimals: 8,
					counterparty: mockSolAddress2
				},
				{ kind: 'closeTokenAccount', tokenAddress: scaled, wrapped: 20n, decimals: 8 }
			]);
		});

		it('should leave a line without decimals as it is when its mint does not scale', () => {
			const instructions: SolInstructionSummary[] = [
				{ kind: 'send', amount: 3n, tokenAddress: plain, counterparty: mockSolAddress2 },
				{ kind: 'send', amount: 3n, tokenAddress: mockSolAddress, counterparty: mockSolAddress2 }
			];

			expect(toDisplayedSolInstructions({ instructions, scaledUiAmounts })).toStrictEqual(
				instructions
			);
		});
	});

	describe('toDisplayedSolTransaction', () => {
		const [base] = createMockSolTransactionsUi(1);

		it('should scale the summary, the net changes and the instructions, and nothing else', () => {
			const transaction: SolTransactionUi = {
				...base,
				value: 3n,
				fee: 5_000n,
				summary: {
					kind: 'swap',
					spent: { tokenAddress: plain, decimals: 6, delta: -600_000_000n },
					received: { tokenAddress: scaled, decimals: 8, delta: 100_000_000n }
				},
				netChanges: [
					{ tokenAddress: plain, decimals: 6, delta: -600_000_000n },
					{ tokenAddress: scaled, decimals: 8, delta: 100_000_000n },
					{ delta: -5_000n }
				],
				instructions: [{ kind: 'receive', amount: 100_000_000n, tokenAddress: scaled, decimals: 8 }]
			};

			expect(
				toDisplayedSolTransaction({ transaction, tokenAddress: scaled, scaledUiAmounts })
			).toStrictEqual({
				...transaction,
				summary: {
					kind: 'swap',
					spent: { tokenAddress: plain, decimals: 6, delta: -600_000_000n },
					received: { tokenAddress: scaled, decimals: 8, delta: 1_000_000_000n }
				},
				netChanges: [
					{ tokenAddress: plain, decimals: 6, delta: -600_000_000n },
					{ tokenAddress: scaled, decimals: 8, delta: 1_000_000_000n },
					{ delta: -5_000n }
				],
				instructions: [
					{ kind: 'receive', amount: 1_000_000_000n, tokenAddress: scaled, decimals: 8 }
				]
			});
		});

		it('should scale the value of a record without a summary in the token of its list', () => {
			const {
				summary: _,
				netChanges: __,
				instructions: ___,
				...transaction
			} = {
				...base,
				value: 3n
			};

			expect(
				toDisplayedSolTransaction({ transaction, tokenAddress: scaled, scaledUiAmounts }).value
			).toBe(30n);
			expect(
				toDisplayedSolTransaction({ transaction, tokenAddress: undefined, scaledUiAmounts }).value
			).toBe(3n);
		});

		// A transfer to self is summarised from its instruction, and an unchecked one states no
		// decimals, while the scaled amount is in base units of the mint's.
		it("should give a scaled change without decimals its mint's decimals", () => {
			const transaction: SolTransactionUi = {
				...base,
				summary: {
					kind: 'self',
					spent: { tokenAddress: scaled, delta: -100_000_000n },
					counterparty: mockSolAddress2
				}
			};

			expect(
				toDisplayedSolTransaction({ transaction, tokenAddress: scaled, scaledUiAmounts }).summary
			).toStrictEqual({
				kind: 'self',
				spent: { tokenAddress: scaled, decimals: 8, delta: -1_000_000_000n },
				counterparty: mockSolAddress2
			});
		});

		it('should leave a change without decimals as it is when its mint does not scale', () => {
			const transaction: SolTransactionUi = {
				...base,
				summary: {
					kind: 'self',
					spent: { tokenAddress: plain, delta: -100_000_000n },
					counterparty: mockSolAddress2
				}
			};

			expect(
				toDisplayedSolTransaction({ transaction, tokenAddress: plain, scaledUiAmounts }).summary
			).toStrictEqual(transaction.summary);
		});

		it('should leave the record it is given as it is', () => {
			const transaction: SolTransactionUi = {
				...base,
				netChanges: [{ tokenAddress: scaled, decimals: 8, delta: 7n }]
			};

			toDisplayedSolTransaction({ transaction, tokenAddress: scaled, scaledUiAmounts });

			expect(transaction.netChanges).toStrictEqual([
				{ tokenAddress: scaled, decimals: 8, delta: 7n }
			]);
		});
	});

	describe('toDisplayedSolSimulationPreview', () => {
		it('should scale the token deltas and the allowances, and keep an unlimited one', () => {
			const preview: SolSimulationPreview = {
				solDelta: -5_000n,
				tokenDeltas: [
					{ account: mockSolAddress, tokenAddress: scaled, decimals: 8, delta: -100_000_000n },
					{ account: mockSolAddress2, tokenAddress: plain, decimals: 6, delta: 600_000_000n }
				],
				controlChanges: [
					{
						account: mockSolAddress,
						field: 'allowance',
						to: mockSolAddress2,
						allowance: { tokenAddress: scaled, decimals: 8, amount: 5n }
					},
					{
						account: mockSolAddress,
						field: 'delegate',
						to: mockSolAddress2,
						allowance: { tokenAddress: scaled, decimals: 8, amount: SPL_TOKEN_MAX_AMOUNT }
					},
					{ account: mockSolAddress, field: 'owner', to: mockSolAddress2 }
				]
			};

			expect(toDisplayedSolSimulationPreview({ preview, scaledUiAmounts })).toStrictEqual({
				solDelta: -5_000n,
				tokenDeltas: [
					{ account: mockSolAddress, tokenAddress: scaled, decimals: 8, delta: -1_000_000_000n },
					{ account: mockSolAddress2, tokenAddress: plain, decimals: 6, delta: 600_000_000n }
				],
				controlChanges: [
					{
						account: mockSolAddress,
						field: 'allowance',
						to: mockSolAddress2,
						allowance: { tokenAddress: scaled, decimals: 8, amount: 50n }
					},
					{
						account: mockSolAddress,
						field: 'delegate',
						to: mockSolAddress2,
						allowance: { tokenAddress: scaled, decimals: 8, amount: SPL_TOKEN_MAX_AMOUNT }
					},
					{ account: mockSolAddress, field: 'owner', to: mockSolAddress2 }
				]
			});
		});

		it('should scale a simulated credit of the largest amount', () => {
			const preview: SolSimulationPreview = {
				solDelta: -5_000n,
				tokenDeltas: [
					{
						account: mockSolAddress,
						tokenAddress: scaled,
						decimals: 8,
						delta: SPL_TOKEN_MAX_AMOUNT
					}
				],
				controlChanges: []
			};

			expect(
				toDisplayedSolSimulationPreview({ preview, scaledUiAmounts }).tokenDeltas
			).toStrictEqual([
				{ account: mockSolAddress, tokenAddress: scaled, decimals: 8, delta: largestScaled }
			]);
		});
	});
});
