import type { WizardStepsScanner } from '$lib/enums/wizard-steps';
import type { Nullish } from '@dfinity/zod-schemas';
import { writable, type Readable } from 'svelte/store';

type ScannerStepStoreData = Nullish<WizardStepsScanner>;

interface ScannerStepStore extends Readable<ScannerStepStoreData> {
	set: (step: WizardStepsScanner) => void;
	reset: () => void;
}

const initScannerStepStore = (): ScannerStepStore => {
	const { subscribe, set } = writable<ScannerStepStoreData>(undefined);

	return {
		subscribe,
		set: (step: WizardStepsScanner) => set(step),
		reset: () => set(undefined)
	};
};

// The step the universal scanner shows, so that a WalletConnect request can tell whether the
// scanner holds a review the user has not answered yet.
export const scannerStepStore = initScannerStepStore();
