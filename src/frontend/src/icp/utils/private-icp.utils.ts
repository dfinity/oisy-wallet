import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
import type { ProgressSteps } from '$lib/types/progress-steps';
import { formatToken } from '$lib/utils/format.utils';
import type { StepId } from 'menese-shielded-icp';

export const formatPrivateIcp = (value: bigint): string =>
	formatToken({ value, unitName: ICP_TOKEN.decimals, displayDecimals: ICP_TOKEN.decimals });

const STEP_TEXT = (i18n: I18n): Record<StepId, string> => ({
	keys: i18n.private_icp.text.step_keys,
	prepare: i18n.private_icp.text.step_prepare,
	approve: i18n.private_icp.text.step_approve,
	prove: i18n.private_icp.text.step_prove,
	submit: i18n.private_icp.text.step_submit,
	confirm: i18n.private_icp.text.step_confirm
});

const STEP_ID: Record<StepId, ProgressStepsPrivateIcp> = {
	keys: ProgressStepsPrivateIcp.KEYS,
	prepare: ProgressStepsPrivateIcp.PREPARE,
	approve: ProgressStepsPrivateIcp.APPROVE,
	prove: ProgressStepsPrivateIcp.PROVE,
	submit: ProgressStepsPrivateIcp.SUBMIT,
	confirm: ProgressStepsPrivateIcp.CONFIRM
};

// The progress list of one action: the steps its quote lists, in the engine's order, after the
// common preparation. A step an action does not take (the key download once they are on the
// device, the ICP approval outside "make private") is not shown.
export const privateIcpProgressSteps = ({
	i18n,
	steps
}: {
	i18n: I18n;
	steps: StepId[];
}): ProgressSteps => {
	const text = STEP_TEXT(i18n);
	return [
		{
			step: ProgressStepsPrivateIcp.INITIALIZATION,
			text: i18n.private_icp.text.step_initialization,
			state: 'in_progress'
		},
		...steps.map((step) => ({ step: STEP_ID[step], text: text[step], state: 'next' as const }))
	];
};
