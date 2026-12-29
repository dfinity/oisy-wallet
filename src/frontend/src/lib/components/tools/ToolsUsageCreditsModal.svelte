<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { IcToken } from '$icp/types/ic-token';
	import { getTokenFee } from '$icp/utils/token.utils';
	import MaxBalanceButton from '$lib/components/common/MaxBalanceButton.svelte';
	import ConvertAmountDisplay from '$lib/components/convert/ConvertAmountDisplay.svelte';
	import FeeDisplay from '$lib/components/fee/FeeDisplay.svelte';
	import TokenInput from '$lib/components/tokens/TokenInput.svelte';
	import TokenInputAmountExchange from '$lib/components/tokens/TokenInputAmountExchange.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ButtonBack from '$lib/components/ui/ButtonBack.svelte';
	import ButtonCancel from '$lib/components/ui/ButtonCancel.svelte';
	import ButtonGroup from '$lib/components/ui/ButtonGroup.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import WizardModal from '$lib/components/ui/WizardModal.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import {
		TOOLS_USAGE_CREDITS_MODAL,
		TOOLS_USAGE_CREDITS_REVIEW_BUTTON,
		TOOLS_USAGE_CREDITS_SET_BUTTON
	} from '$lib/constants/test-ids.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { exchanges } from '$lib/derived/exchange.derived';
	import { WizardStepsUsageCredits } from '$lib/enums/wizard-steps';
	import {
		needsSignerApproval,
		setReserve,
		type OwnCycles
	} from '$lib/services/own-cycles.services';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store';
	import { toastsError, toastsShow } from '$lib/stores/toasts.store';
	import type { OptionAmount } from '$lib/types/send';
	import type { DisplayUnit } from '$lib/types/swap';
	import type { WizardStep, WizardSteps } from '$lib/types/wizard';
	import { isDesktop } from '$lib/utils/device.utils';
	import { formatToken } from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { tryParseToken } from '$lib/utils/parse.utils';

	interface Props {
		// The TCYCLES token, enabled or not: its symbol, decimals and ledger fee.
		token: IcToken;
		// The reserve usage credits, the ICP Cycles balance and the signer's approval on the reserve, as
		// the card read them.
		ownCycles: OwnCycles;
		// Called when the change fails, so the card reads them again before the user retries.
		onError: () => void;
	}

	let { token, ownCycles, onError }: Props = $props();

	const format = (value: bigint): string =>
		formatToken({ value, unitName: token.decimals, displayDecimals: token.decimals });

	// The amount is the new reserve, not one added to it: 0 withdraws it all. It starts at the reserve
	// as read, seeded once, as the card doesn't read while the modal is open.
	// svelte-ignore state_referenced_locally
	let amount = $state<OptionAmount>(
		ownCycles.reserve > ZERO ? format(ownCycles.reserve) : undefined
	);
	let amountSetToMax = $state(false);
	let setting = $state(false);

	let exchangeValueUnit = $state<DisplayUnit>('usd');
	let inputUnit = $derived<DisplayUnit>(exchangeValueUnit === 'token' ? 'usd' : 'token');

	let exchangeRate = $derived($exchanges?.[token.id]?.usd);

	// The cycles ledger's fee for one call.
	let fee = $derived(getTokenFee(token) ?? ZERO);

	let parsedAmount = $derived(
		nonNullish(amount) && !invalidAmount(amount)
			? tryParseToken({ value: `${amount}`, unitName: token.decimals })
			: undefined
	);

	// The first time, the signer is approved on the reserve too, a second fee, paid from the reserve
	// and so moved in with the rest.
	const approvalFee = (reserve: bigint): bigint =>
		needsSignerApproval({ approved: ownCycles.approved, reserve }) ? fee : ZERO;

	// Whether cycles move in from the ICP Cycles balance: for a new reserve above the current one, and,
	// while the signer isn't approved yet, for one less than a fee below it, as the approval's fee
	// moves in with it.
	const movesIn = (reserve: bigint): boolean => reserve + approvalFee(reserve) > ownCycles.reserve;

	// What leaves the ICP Cycles balance when cycles move in, fees included.
	const added = (reserve: bigint): bigint =>
		reserve + approvalFee(reserve) - ownCycles.reserve + fee;

	// What the change costs: one fee per ledger call, one until a change is entered. A withdrawal of
	// one fee or less moves nothing.
	let totalFee = $derived.by(() => {
		if (isNullish(parsedAmount) || parsedAmount === ownCycles.reserve) {
			return fee;
		}

		const target = parsedAmount + approvalFee(parsedAmount);
		const moves = target > ownCycles.reserve || ownCycles.reserve - target > fee;

		return (moves ? fee : ZERO) + approvalFee(parsedAmount);
	});

	// The input's own check runs 300 ms after typing stops, so Review checks the balance itself.
	let invalid = $derived(
		isNullish(parsedAmount) ||
			parsedAmount === ownCycles.reserve ||
			(movesIn(parsedAmount) && added(parsedAmount) > ownCycles.balance)
	);

	const validateAmount = (userAmount: bigint): Error | undefined =>
		!movesIn(userAmount)
			? undefined
			: userAmount - ownCycles.reserve > ownCycles.balance
				? new Error($i18n.send.assertion.insufficient_funds)
				: added(userAmount) > ownCycles.balance
					? new Error($i18n.fee.assertion.insufficient_funds_for_fee)
					: undefined;

	// A balance no larger than the transfer fee cannot increase the reserve.
	let maxFee = $derived.by(() => {
		const total = ownCycles.reserve + ownCycles.balance;
		const available =
			ownCycles.reserve + (ownCycles.balance > fee ? ownCycles.balance - fee : ZERO);
		const signerFee = approvalFee(available);
		const withApproval = available > signerFee ? available - signerFee : ZERO;
		const withoutApproval = available < ownCycles.approved ? available : ownCycles.approved;
		const maximum = withApproval > withoutApproval ? withApproval : withoutApproval;

		return total - maximum;
	});

	let currentStep = $state<WizardStep<WizardStepsUsageCredits> | undefined>();
	let modal = $state<WizardModal<WizardStepsUsageCredits>>();

	let steps = $derived<WizardSteps<WizardStepsUsageCredits>>([
		{ name: WizardStepsUsageCredits.SET, title: $i18n.usage_credits.text.add_title },
		{ name: WizardStepsUsageCredits.REVIEW, title: $i18n.convert.text.review }
	]);

	const close = () => modalStore.close();

	const set = async () => {
		if (isNullish(parsedAmount) || invalid) {
			return;
		}

		setting = true;

		try {
			// A difference of one fee or less doesn't move, so the toast names the reserve it leaves.
			const reserve = await setReserve({
				identity: $authIdentity,
				reserve: parsedAmount,
				fee
			});

			toastsShow({
				text: replacePlaceholders($i18n.usage_credits.text.added, {
					$amount: format(reserve),
					$token: token.symbol
				}),
				level: 'success',
				duration: 4000
			});

			close();
		} catch (err: unknown) {
			toastsError({ msg: { text: $i18n.usage_credits.error.add }, err });

			onError();
		} finally {
			setting = false;
		}
	};
</script>

<!-- With fiat values, as the send shows its amounts. -->
{#snippet limitRow(value: bigint, title: string)}
	<ConvertAmountDisplay amount={format(value)} {exchangeRate} symbol={token.symbol}>
		{#snippet label()}{title}{/snippet}
	</ConvertAmountDisplay>
{/snippet}

{#snippet feeRow()}
	<FeeDisplay decimals={token.decimals} {exchangeRate} feeAmount={totalFee} symbol={token.symbol}>
		{#snippet label()}{$i18n.fee.text.fee}{/snippet}
	</FeeDisplay>
{/snippet}

<WizardModal
	bind:this={modal}
	disablePointerEvents={setting}
	onClose={close}
	{steps}
	testId={TOOLS_USAGE_CREDITS_MODAL}
	bind:currentStep
>
	{#snippet title()}{currentStep?.title ?? ''}{/snippet}

	{#key currentStep?.name}
		{#if currentStep?.name === WizardStepsUsageCredits.REVIEW && nonNullish(parsedAmount)}
			<ContentWithToolbar>
				{@render limitRow(ownCycles.reserve, $i18n.usage_credits.text.own_credits_after)}
				{@render limitRow(parsedAmount, $i18n.usage_credits.text.new_limit)}
				{@render feeRow()}

				{#snippet toolbar()}
					<ButtonGroup>
						<ButtonBack disabled={setting} onclick={() => modal?.back()} />

						<Button
							disabled={invalid || setting}
							loading={setting}
							onclick={set}
							testId={TOOLS_USAGE_CREDITS_SET_BUTTON}
						>
							{$i18n.usage_credits.text.set}
						</Button>
					</ButtonGroup>
				{/snippet}
			</ContentWithToolbar>
		{:else}
			<ContentWithToolbar>
				<p class="mb-6 text-sm text-tertiary">{$i18n.usage_credits.text.add_description}</p>

				<div class="mb-6">
					<TokenInput
						autofocus={isDesktop()}
						displayUnit={inputUnit}
						{exchangeRate}
						isSelectable={false}
						onCustomErrorValidate={validateAmount}
						{token}
						bind:amount
						bind:amountSetToMax
					>
						{#snippet title()}{$i18n.usage_credits.text.new_limit}{/snippet}

						{#snippet amountInfo()}
							<div class="text-tertiary">
								<TokenInputAmountExchange
									{amount}
									{exchangeRate}
									{token}
									bind:displayUnit={exchangeValueUnit}
								/>
							</div>
						{/snippet}

						{#snippet balance()}
							<MaxBalanceButton
								balance={ownCycles.reserve + ownCycles.balance}
								fee={maxFee}
								{token}
								bind:amount
								bind:amountSetToMax
							/>
						{/snippet}
					</TokenInput>
				</div>

				{@render limitRow(ownCycles.reserve, $i18n.usage_credits.text.own_credits_after)}
				{@render feeRow()}

				{#snippet toolbar()}
					<ButtonGroup>
						<ButtonCancel onclick={close} />

						<Button
							disabled={invalid}
							onclick={() => modal?.next()}
							testId={TOOLS_USAGE_CREDITS_REVIEW_BUTTON}
						>
							{$i18n.convert.text.review_button}
						</Button>
					</ButtonGroup>
				{/snippet}
			</ContentWithToolbar>
		{/if}
	{/key}
</WizardModal>
