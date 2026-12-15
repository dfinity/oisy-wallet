<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { IncomingPayment, PendingSent, Quote, StepId } from 'menese-shielded-icp';
	import { onMount } from 'svelte';
	import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
	import PrivateIcpForm from '$icp/components/private-icp/PrivateIcpForm.svelte';
	import PrivateIcpOverview from '$icp/components/private-icp/PrivateIcpOverview.svelte';
	import PrivateIcpProgress from '$icp/components/private-icp/PrivateIcpProgress.svelte';
	import PrivateIcpReview from '$icp/components/private-icp/PrivateIcpReview.svelte';
	import {
		claimPrivateIcpPayment,
		loadPrivateIcp,
		makeIcpPrivate,
		moveIcpOutOfPrivate,
		sendIcpPrivately,
		quotePrivateIcp,
		quotePrivateIcpPayment,
		takeBackPrivateIcpPayment
	} from '$icp/services/private-icp.services';
	import { privateIcpStore } from '$icp/stores/private-icp.store';
	import { formatPrivateIcp } from '$icp/utils/private-icp.utils';
	import WizardModal from '$lib/components/ui/WizardModal.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { PLAUSIBLE_EVENT_RESULT_STATUSES } from '$lib/enums/plausible';
	import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
	import { WizardStepsPrivateIcp } from '$lib/enums/wizard-steps';
	import {
		trackPrivateIcp,
		type PrivateIcpStep
	} from '$lib/services/private-icp-analytics.services';
	import { i18n } from '$lib/stores/i18n.store';
	import { toastsError, toastsShow } from '$lib/stores/toasts.store';
	import type { OptionAmount } from '$lib/types/send';
	import type { WizardStep, WizardSteps } from '$lib/types/wizard';
	import { errorDetailToString } from '$lib/utils/error.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { closeModal } from '$lib/utils/modal.utils';
	import { parseToken } from '$lib/utils/parse.utils';
	import { goToWizardStep } from '$lib/utils/wizard-modal.utils';

	type Action = 'makePrivate' | 'send' | 'moveOut' | 'claim' | 'takeBack';

	let action = $state<Action>('makePrivate');
	let sendAmount = $state<OptionAmount>();
	// Claiming or taking back: the payment, as the overview listed it (its amount net of the fee).
	let payment = $state<IncomingPayment | PendingSent | undefined>();
	let recipient = $state<string | undefined>();
	let quote = $state<Quote | undefined>();
	let quotedSteps = $state<StepId[]>([]);
	let openError = $state<string | undefined>();
	let progressStep = $state<ProgressStepsPrivateIcp>(ProgressStepsPrivateIcp.INITIALIZATION);
	let currentStep = $state<WizardStep<WizardStepsPrivateIcp> | undefined>();
	let modal = $state<WizardModal<WizardStepsPrivateIcp>>();

	let snapshot = $derived(
		nonNullish($authIdentity) ? $privateIcpStore[$authIdentity.getPrincipal().toText()] : undefined
	);

	let onPayment = $derived(action === 'claim' || action === 'takeBack');

	let amount = $derived(
		onPayment
			? (payment?.amountE8s ?? ZERO)
			: isNullish(sendAmount) || invalidAmount(sendAmount)
				? ZERO
				: parseToken({ value: `${sendAmount}`, unitName: ICP_TOKEN.decimals })
	);

	const TITLES: Record<
		Action,
		'make_private_title' | 'send_title' | 'move_out_title' | 'claim_title' | 'take_back_title'
	> = {
		makePrivate: 'make_private_title',
		send: 'send_title',
		moveOut: 'move_out_title',
		claim: 'claim_title',
		takeBack: 'take_back_title'
	};

	let actionTitle = $derived($i18n.private_icp.text[TITLES[action]]);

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
			payment = undefined;
			quote = undefined;
			progressStep = ProgressStepsPrivateIcp.INITIALIZATION;
			currentStep = undefined;
		});

	const start = (next: Action) => {
		action = next;
		sendAmount = undefined;
		recipient = undefined;
		modal?.next();
	};

	// Only the latest Review's quote counts: one that Back left behind must not replace it.
	let quotes = 0;

	// A payment's Review opens straight from the overview, so Back returns there.
	const backFromReview = () => {
		if (onPayment && nonNullish(modal)) {
			goToWizardStep({ modal, steps, stepName: WizardStepsPrivateIcp.OVERVIEW });
			return;
		}

		modal?.back();
	};

	const startPayment = ({
		next,
		row
	}: {
		next: 'claim' | 'takeBack';
		row: IncomingPayment | PendingSent;
	}) => {
		action = next;
		payment = row;
		review();
	};

	const review = () => {
		if (isNullish($authIdentity)) {
			return;
		}

		const asked = ++quotes;
		quote = undefined;

		if (onPayment && nonNullish(modal)) {
			goToWizardStep({ modal, steps, stepName: WizardStepsPrivateIcp.REVIEW });
		} else {
			modal?.next();
		}

		(action === 'claim' || action === 'takeBack'
			? quotePrivateIcpPayment({ identity: $authIdentity })
			: quotePrivateIcp({
					identity: $authIdentity,
					kind: action,
					amount,
					...(action === 'send' && { to: recipient })
				})
		)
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
				backFromReview();
			});
	};

	const confirm = async () => {
		if (isNullish($authIdentity) || isNullish(quote) || !quote.possible) {
			return;
		}

		// A private send, a claim or a take-back is never tracked: the event's time alone could tie this
		// session to its entry on the shielded ledger's public log.
		const step: PrivateIcpStep | undefined =
			action === 'makePrivate' ? 'make_private' : action === 'moveOut' ? 'move_out' : undefined;
		const params = {
			identity: $authIdentity,
			amount,
			progress: (next: ProgressStepsPrivateIcp) => (progressStep = next)
		};
		const to = recipient;
		const paymentId = payment?.id;

		// Runs the action and returns its confirmation.
		const run = async (): Promise<string> => {
			if (action === 'send' && nonNullish(to)) {
				const sent = await sendIcpPrivately({ ...params, to });
				return replacePlaceholders(
					sent.claimable ? $i18n.private_icp.text.sent_claimable : $i18n.private_icp.text.sent,
					{ $amount: formatPrivateIcp(amount), $reference: sent.reference }
				);
			}

			if (action === 'claim' && nonNullish(paymentId)) {
				await claimPrivateIcpPayment({ ...params, paymentId });
				return replacePlaceholders($i18n.private_icp.text.claimed, {
					$amount: formatPrivateIcp(amount)
				});
			}

			if (action === 'takeBack' && nonNullish(paymentId)) {
				await takeBackPrivateIcpPayment({ ...params, paymentId });
				return replacePlaceholders($i18n.private_icp.text.taken_back, {
					$amount: formatPrivateIcp(amount)
				});
			}

			if (action === 'makePrivate') {
				await makeIcpPrivate(params);
				return replacePlaceholders($i18n.private_icp.text.made_private, {
					$amount: formatPrivateIcp(amount)
				});
			}

			await moveIcpOutOfPrivate(params);
			return replacePlaceholders($i18n.private_icp.text.moved_out, {
				$amount: formatPrivateIcp(amount)
			});
		};

		quotedSteps = quote.steps;
		progressStep = ProgressStepsPrivateIcp.INITIALIZATION;
		modal?.next();

		if (nonNullish(step)) {
			trackPrivateIcp({ step, resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.EXECUTING });
		}

		try {
			const text = await run();

			progressStep = ProgressStepsPrivateIcp.DONE;

			if (nonNullish(step)) {
				trackPrivateIcp({ step, resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS });
			}

			// A send's toast carries its payment reference, which the user may want to copy.
			toastsShow({ text, level: 'success', duration: action === 'send' ? 10000 : 4000 });

			setTimeout(close, 750);
		} catch (err: unknown) {
			if (nonNullish(step)) {
				trackPrivateIcp({ step, resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR });
			}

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
				onClaim={(row) => startPayment({ next: 'claim', row })}
				onMakePrivate={() => start('makePrivate')}
				onMoveOut={() => start('moveOut')}
				onSend={() => start('send')}
				onTakeBack={(row) => startPayment({ next: 'takeBack', row })}
				{snapshot}
			/>
		{:else if currentStep?.name === WizardStepsPrivateIcp.FORM}
			<PrivateIcpForm
				available={action === 'makePrivate'
					? (snapshot?.publicE8s ?? ZERO)
					: (snapshot?.privateE8s ?? ZERO)}
				onCancel={() => modal?.back()}
				onNext={review}
				withRecipient={action === 'send'}
				bind:recipient
				bind:sendAmount
			/>
		{:else if currentStep?.name === WizardStepsPrivateIcp.REVIEW}
			<PrivateIcpReview
				{amount}
				feeFromAmount={onPayment}
				firstDeposit={action === 'makePrivate' && snapshot?.noteCount === 0}
				onBack={backFromReview}
				onConfirm={confirm}
				{quote}
				recipient={action === 'send' ? recipient : undefined}
			/>
		{:else if currentStep?.name === WizardStepsPrivateIcp.PROGRESS}
			<PrivateIcpProgress {progressStep} steps={quotedSteps} />
		{/if}
	{/key}
</WizardModal>
