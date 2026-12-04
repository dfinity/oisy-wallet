<script lang="ts">
	import type { StepId } from 'menese-shielded-icp';
	import { privateIcpProgressSteps } from '$icp/utils/private-icp.utils';
	import InProgressWizard from '$lib/components/ui/InProgressWizard.svelte';
	import { i18n } from '$lib/stores/i18n.store';

	interface Props {
		progressStep: string;
		// The steps the action's quote listed.
		steps: StepId[];
	}

	let { progressStep, steps }: Props = $props();

	let progressSteps = $derived(privateIcpProgressSteps({ i18n: $i18n, steps }));
</script>

<InProgressWizard {progressStep} steps={progressSteps} />
