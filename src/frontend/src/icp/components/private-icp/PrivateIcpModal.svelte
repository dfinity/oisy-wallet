<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { Quote, StepId } from 'menese-shielded-icp';
	import { onMount } from 'svelte';
	import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
	import PrivateIcpForm from '$icp/components/private-icp/PrivateIcpForm.svelte';
	import PrivateIcpOverview from '$icp/components/private-icp/PrivateIcpOverview.svelte';
	import PrivateIcpProgress from '$icp/components/private-icp/PrivateIcpProgress.svelte';
	import PrivateIcpReview from '$icp/components/private-icp/PrivateIcpReview.svelte';
	import {
		loadPrivateIcp,
		makeIcpPrivate,
		moveIcpOutOfPrivate,
		quotePrivateIcp
	} from '$icp/services/private-icp.services';
	import { privateIcpStore } from '$icp/stores/private-icp.store';
	import { formatPrivateIcp } from '$icp/utils/private-icp.utils';
	import WizardModal from '$lib/components/ui/WizardModal.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { PLAUSIBLE_EVENT_RESULT_STATUSES } from '$lib/enums/plausible';
	import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
	import { WizardStepsPrivateIcp } from '$lib/enums/wizard-steps';
	import { trackPrivateIcp } from '$lib/services/private-icp-analytics.services';
	import { i18n } from '$lib/stores/i18n.store';
	import { toastsError, toastsShow } from '$lib/stores/toasts.store';
	import type { OptionAmount } from '$lib/types/send';
	import type { WizardStep, WizardSteps } from '$lib/types/wizard';
	import { errorDetailToString } from '$lib/utils/error.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { closeModal } from '$lib/utils/modal.utils';
	import { parseToken } from '$lib/utils/parse.utils';

	type Action = 'makePrivate' | 'moveOut';

	let action = $state<Action>('makePrivate');
	let sendAmount = $state<OptionAmount>();
	let quote = $state<Quote | undefined>();
	let quotedSteps = $state<StepId[]>([]);
	let openError = $state<string | undefined>();
	let progressStep = $state<ProgressStepsPrivateIcp>(ProgressStepsPrivateIcp.INITIALIZATION);
	let currentStep = $state<WizardStep<WizardStepsPrivateIcp> | undefined>();
	let modal = $state<WizardModal<WizardStepsPrivateIcp>>();

	let snapshot = $derived(
		nonNullish($authIdentity) ? $privateIcpStore[$authIdentity.getPrincipal().toText()] : undefined
	);

	let amount = $derived(
		isNullish(sendAmount) || invalidAmount(sendAmount)
			? ZERO
			: parseToken({ value: `${sendAmount}`, unitName: ICP_TOKEN.decimals })
	);

	let actionTitle = $derived(
		action === 'makePrivate'
			? $i18n.private_icp.text.make_private_title
			: $i18n.private_icp.text.move_out_title
	);

	let steps = $derived<WizardSteps<WizardStepsPrivateIcp>>([
		{ name: WizardStepsPrivateIcp.OVERVIEW, title: $i18n.private_icp.text.title },
		{ name: WizardStepsPrivateIcp.FORM, title: actionTitle },
		{ name: WizardStepsPrivateIcp.REVIEW, title: $i18n.private_icp.text.review_title },
		{ name: WizardStepsPrivateIcp.PROGRESS, title: actionTitle }
	]);

	const reasonOf = (err: unknown): string => errorDetailToString(err) ?? '';

	const load = async () => {
		if (isNullish($authIdentity)) {
			return;
		}

		openError = undefined;

		try {
			await loadPrivateIcp({ identity: $authIdentity });
		} catch (err: unknown) {
			openError = replacePlaceholders($i18n.private_icp.error.open_failed, {
				$reason: reasonOf(err)
			});
		}
	};

	onMount(() => {
		trackPrivateIcp({ step: 'open' });
		load();
	});

	const close = () =>
		closeModal(() => {
			sendAmount = undefined;
			quote = undefined;
			progressStep = ProgressStepsPrivateIcp.INITIALIZATION;
			currentStep = undefined;
		});

	const start = (next: Action) => {
		action = next;
		sendAmount = undefined;
		modal?.next();
	};

	// Only the latest Review's quote counts: one that Back left behind must not replace it.
	let quotes = 0;

	const review = () => {
		if (isNullish($authIdentity)) {
			return;
		}

		const asked = ++quotes;
		quote = undefined;
		modal?.next();

		quotePrivateIcp({ identity: $authIdentity, kind: action, amount })
			.then((answer) => {
				if (asked === quotes) {
					quote = answer;
				}
			})
			.catch((err: unknown) => {
				toastsError({
					msg: {
						text: replacePlaceholders($i18n.private_icp.error.failed, { $reason: reasonOf(err) })
					},
					err
				});
				modal?.back();
			});
	};

	const confirm = async () => {
		if (isNullish($authIdentity) || isNullish(quote) || !quote.possible) {
			return;
		}

		const step = action === 'makePrivate' ? 'make_private' : 'move_out';
		const params = {
			identity: $authIdentity,
			amount,
			progress: (next: ProgressStepsPrivateIcp) => (progressStep = next)
		};

		quotedSteps = quote.steps;
		progressStep = ProgressStepsPrivateIcp.INITIALIZATION;
		modal?.next();

		trackPrivateIcp({ step, resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.EXECUTING });

		try {
			await (action === 'makePrivate' ? makeIcpPrivate(params) : moveIcpOutOfPrivate(params));

			progressStep = ProgressStepsPrivateIcp.DONE;

			trackPrivateIcp({ step, resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS });

			toastsShow({
				text: replacePlaceholders(
					action === 'makePrivate'
						? $i18n.private_icp.text.made_private
						: $i18n.private_icp.text.moved_out,
					{ $amount: formatPrivateIcp(amount) }
				),
				level: 'success',
				duration: 4000
			});

			setTimeout(close, 750);
		} catch (err: unknown) {
			trackPrivateIcp({ step, resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR });

			// The engine's message says whether anything moved; Review is where to try again.
			toastsError({
				msg: {
					text: replacePlaceholders($i18n.private_icp.error.failed, { $reason: reasonOf(err) })
				},
				err
			});

			modal?.back();
		}
	};
</script>

<WizardModal
	bind:this={modal}
	disablePointerEvents={currentStep?.name === WizardStepsPrivateIcp.PROGRESS}
	onClose={close}
	{steps}
	bind:currentStep
>
	{#snippet title()}{currentStep?.title ?? ''}{/snippet}

	{#key currentStep?.name}
		{#if currentStep?.name === WizardStepsPrivateIcp.OVERVIEW}
			<PrivateIcpOverview
				error={openError}
				onMakePrivate={() => start('makePrivate')}
				onMoveOut={() => start('moveOut')}
				{snapshot}
			/>
		{:else if currentStep?.name === WizardStepsPrivateIcp.FORM}
			<PrivateIcpForm
				available={action === 'makePrivate'
					? (snapshot?.publicE8s ?? ZERO)
					: (snapshot?.privateE8s ?? ZERO)}
				onCancel={() => modal?.back()}
				onNext={review}
				bind:sendAmount
			/>
		{:else if currentStep?.name === WizardStepsPrivateIcp.REVIEW}
			<PrivateIcpReview
				{amount}
				firstDeposit={action === 'makePrivate' && snapshot?.noteCount === 0}
				onBack={() => modal?.back()}
				onConfirm={confirm}
				{quote}
			/>
		{:else if currentStep?.name === WizardStepsPrivateIcp.PROGRESS}
			<PrivateIcpProgress {progressStep} steps={quotedSteps} />
		{/if}
	{/key}
</WizardModal>
