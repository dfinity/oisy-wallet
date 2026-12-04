import { formatPrivateIcp, privateIcpProgressSteps } from '$icp/utils/private-icp.utils';
import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
import en from '$tests/mocks/i18n.mock';

describe('private-icp.utils', () => {
	describe('formatPrivateIcp', () => {
		it('formats e8s as ICP', () => {
			expect(formatPrivateIcp(150_000_000n)).toBe('1.5');
			expect(formatPrivateIcp(1n)).toBe('0.00000001');
		});
	});

	describe('privateIcpProgressSteps', () => {
		it('lists the preparation, then the quoted steps in order', () => {
			const steps = privateIcpProgressSteps({ i18n: en, steps: ['keys', 'prove', 'submit'] });

			expect(steps.map(({ step }) => step)).toEqual([
				ProgressStepsPrivateIcp.INITIALIZATION,
				ProgressStepsPrivateIcp.KEYS,
				ProgressStepsPrivateIcp.PROVE,
				ProgressStepsPrivateIcp.SUBMIT
			]);
			expect(steps[1].text).toBe(en.private_icp.text.step_keys);
		});

		it('leaves out the steps an action does not take', () => {
			const steps = privateIcpProgressSteps({ i18n: en, steps: ['prove', 'submit', 'confirm'] });

			expect(steps.map(({ step }) => step)).not.toContain(ProgressStepsPrivateIcp.KEYS);
			expect(steps.map(({ step }) => step)).not.toContain(ProgressStepsPrivateIcp.APPROVE);
		});
	});
});
