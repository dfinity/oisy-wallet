import { WizardStepsScanner } from '$lib/enums/wizard-steps';
import { scannerStepStore } from '$lib/stores/scanner.store';
import { get } from 'svelte/store';

describe('scanner.store', () => {
	describe('scannerStepStore', () => {
		beforeEach(() => {
			scannerStepStore.reset();
		});

		it('should start without a step', () => {
			expect(get(scannerStepStore)).toBeUndefined();
		});

		it('should hold the step it is set to', () => {
			scannerStepStore.set(WizardStepsScanner.PAY);

			expect(get(scannerStepStore)).toBe(WizardStepsScanner.PAY);

			scannerStepStore.set(WizardStepsScanner.SCAN);

			expect(get(scannerStepStore)).toBe(WizardStepsScanner.SCAN);
		});

		it('should drop the step on reset', () => {
			scannerStepStore.set(WizardStepsScanner.WALLET_CONNECT_REVIEW);

			scannerStepStore.reset();

			expect(get(scannerStepStore)).toBeUndefined();
		});
	});
});
