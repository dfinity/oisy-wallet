import { SPL_TOKEN_MAX_AMOUNT } from '$sol/constants/sol.constants';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolSimulationPreview } from '$sol/types/sol-simulation';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import type { SolNetBalanceChange } from '$sol/types/sol-transaction-summary';
import type { SplScaledUiAmountConfig, SplTokenAddress } from '$sol/types/spl';
import { scaledUiAmountMultiplier, toScaledUiAmount } from '$sol/utils/spl-scaled-ui-amount.utils';
import { isNullish, nonNullish } from '@dfinity/utils';

/**
 * These copy what the chain states, in raw amounts, into what OISY shows: the scaled amount of
 * each mint with a scaled UI amount. They are for display only. A record keeps its raw amounts
 * wherever it is stored, and a check reads the raw ones, so that no rounding of a scaled amount
 * can turn a movement into none.
 */
export type SplScaledUiAmounts = Partial<Record<SplTokenAddress, SplScaledUiAmountConfig | null>>;

/**
 * An amount of a mint as OISY shows it: scaled for a mint with a scaled UI amount, unchanged for any
 * other, and for one whose scaled UI amount has not been read.
 *
 * The largest amount stays as it is: an approval of it is an unlimited one, which is what the review
 * says of it, not a quantity.
 */
export const toDisplayedSplAmount = ({
	amount,
	tokenAddress,
	decimals,
	scaledUiAmounts
}: {
	amount: bigint;
	tokenAddress: SplTokenAddress | undefined;
	decimals: number | undefined;
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): bigint => {
	const config = isNullish(tokenAddress) ? undefined : scaledUiAmounts?.[tokenAddress];

	return isNullish(config) || amount === SPL_TOKEN_MAX_AMOUNT
		? amount
		: // In base units, the scaled amount does not depend on where the decimal point goes: a line
			// that carries no decimals is scaled all the same.
			toScaledUiAmount({
				amount,
				decimals: decimals ?? 0,
				multiplier: scaledUiAmountMultiplier({ config })
			});
};

const displayedChange = <T extends SolNetBalanceChange>({
	change,
	scaledUiAmounts
}: {
	change: T;
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): T => ({
	...change,
	delta: toDisplayedSplAmount({
		amount: change.delta,
		tokenAddress: change.tokenAddress,
		decimals: change.decimals,
		scaledUiAmounts
	})
});

export const toDisplayedSolInstructions = ({
	instructions,
	scaledUiAmounts
}: {
	instructions: SolInstructionSummary[];
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): SolInstructionSummary[] =>
	instructions.map(({ amount, wrapped, children, ...instruction }) => ({
		...instruction,
		...(nonNullish(amount) && {
			amount: toDisplayedSplAmount({
				amount,
				tokenAddress: instruction.tokenAddress,
				decimals: instruction.decimals,
				scaledUiAmounts
			})
		}),
		// What a closed token account held, in its token.
		...(nonNullish(wrapped) && {
			wrapped: toDisplayedSplAmount({
				amount: wrapped,
				tokenAddress: instruction.tokenAddress,
				decimals: instruction.decimals,
				scaledUiAmounts
			})
		}),
		...(nonNullish(children) && {
			children: toDisplayedSolInstructions({ instructions: children, scaledUiAmounts })
		})
	}));

/**
 * A record as the activity shows it. `tokenAddress` is the mint of the token whose list holds it,
 * which the value of a record from before the summary was introduced is counted in.
 */
export const toDisplayedSolTransaction = ({
	transaction,
	tokenAddress,
	scaledUiAmounts
}: {
	transaction: SolTransactionUi;
	tokenAddress: SplTokenAddress | undefined;
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): SolTransactionUi => {
	const { value, summary, netChanges, instructions } = transaction;

	return {
		...transaction,
		...(nonNullish(value) &&
			isNullish(summary) && {
				value: toDisplayedSplAmount({
					amount: value,
					tokenAddress,
					// A record of that shape carries no decimals.
					decimals: undefined,
					scaledUiAmounts
				})
			}),
		...(nonNullish(summary) && {
			summary: {
				...summary,
				...(nonNullish(summary.spent) && {
					spent: displayedChange({ change: summary.spent, scaledUiAmounts })
				}),
				...(nonNullish(summary.received) && {
					received: displayedChange({ change: summary.received, scaledUiAmounts })
				})
			}
		}),
		...(nonNullish(netChanges) && {
			netChanges: netChanges.map((change) => displayedChange({ change, scaledUiAmounts }))
		}),
		...(nonNullish(instructions) && {
			instructions: toDisplayedSolInstructions({ instructions, scaledUiAmounts })
		})
	};
};

/**
 * A simulation preview as the review shows it: the token deltas and the allowances, scaled.
 */
export const toDisplayedSolSimulationPreview = ({
	preview,
	scaledUiAmounts
}: {
	preview: SolSimulationPreview;
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): SolSimulationPreview => ({
	...preview,
	tokenDeltas: preview.tokenDeltas.map((change) => displayedChange({ change, scaledUiAmounts })),
	controlChanges: preview.controlChanges.map(({ allowance, ...change }) => ({
		...change,
		...(nonNullish(allowance) && {
			allowance: {
				...allowance,
				amount: toDisplayedSplAmount({
					amount: allowance.amount,
					tokenAddress: allowance.tokenAddress,
					decimals: allowance.decimals,
					scaledUiAmounts
				})
			}
		})
	}))
});
