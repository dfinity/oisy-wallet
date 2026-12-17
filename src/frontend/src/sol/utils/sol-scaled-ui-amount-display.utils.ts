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
 * other, and for one whose scaled UI amount has not been read. The largest amount scales too, as the
 * balances scale it: only an approval reads it as unlimited.
 */
export const toDisplayedSplAmount = ({
	amount,
	tokenAddress,
	scaledUiAmounts
}: {
	amount: bigint;
	tokenAddress: SplTokenAddress | undefined;
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): bigint => {
	const config = isNullish(tokenAddress) ? undefined : scaledUiAmounts?.[tokenAddress];

	return isNullish(config)
		? amount
		: toScaledUiAmount({
				amount,
				multiplier: scaledUiAmountMultiplier({ config }),
				decimals: config.decimals
			});
};

/**
 * What an approval grants, as OISY shows it. The largest amount stays as it is: an approval of it is
 * an unlimited one, which is what the review says of it, not a quantity.
 */
const toDisplayedSplAllowance = (params: Parameters<typeof toDisplayedSplAmount>[0]): bigint =>
	params.amount === SPL_TOKEN_MAX_AMOUNT ? params.amount : toDisplayedSplAmount(params);

const displayedChange = <T extends SolNetBalanceChange>({
	change,
	scaledUiAmounts
}: {
	change: T;
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): T => {
	const config = isNullish(change.tokenAddress)
		? undefined
		: scaledUiAmounts?.[change.tokenAddress];

	return {
		...change,
		...(nonNullish(config) && isNullish(change.decimals) && { decimals: config.decimals }),
		delta: toDisplayedSplAmount({
			amount: change.delta,
			tokenAddress: change.tokenAddress,
			scaledUiAmounts
		})
	};
};

export const toDisplayedSolInstructions = ({
	instructions,
	scaledUiAmounts
}: {
	instructions: SolInstructionSummary[];
	scaledUiAmounts: SplScaledUiAmounts | undefined;
}): SolInstructionSummary[] =>
	instructions.map(({ amount, wrapped, children, ...instruction }) => {
		const config = isNullish(instruction.tokenAddress)
			? undefined
			: scaledUiAmounts?.[instruction.tokenAddress];

		return {
			...instruction,
			...(nonNullish(amount) && {
				amount: (instruction.kind === 'approve' ? toDisplayedSplAllowance : toDisplayedSplAmount)({
					amount,
					tokenAddress: instruction.tokenAddress,
					scaledUiAmounts
				})
			}),
			// What a closed token account held, in its token.
			...(nonNullish(wrapped) && {
				wrapped: toDisplayedSplAmount({
					amount: wrapped,
					tokenAddress: instruction.tokenAddress,
					scaledUiAmounts
				})
			}),
			// A scaled amount is stated in base units of its mint's decimals, which an unchecked
			// transfer does not carry and the configuration does.
			...(nonNullish(config) &&
				isNullish(instruction.decimals) &&
				(nonNullish(amount) || nonNullish(wrapped)) && { decimals: config.decimals }),
			...(nonNullish(children) && {
				children: toDisplayedSolInstructions({ instructions: children, scaledUiAmounts })
			})
		};
	});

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
				amount: toDisplayedSplAllowance({
					amount: allowance.amount,
					tokenAddress: allowance.tokenAddress,
					scaledUiAmounts
				})
			}
		})
	}))
});
