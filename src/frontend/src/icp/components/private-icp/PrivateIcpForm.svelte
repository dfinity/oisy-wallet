<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
	import { formatPrivateIcp, isPrivateIcpRecipient } from '$icp/utils/private-icp.utils';
	import TokenInput from '$lib/components/tokens/TokenInput.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ButtonCancel from '$lib/components/ui/ButtonCancel.svelte';
	import ButtonGroup from '$lib/components/ui/ButtonGroup.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import InputText from '$lib/components/ui/InputText.svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import {
		PRIVATE_ICP_FORM,
		PRIVATE_ICP_FORM_REVIEW_BUTTON,
		PRIVATE_ICP_RECIPIENT_INPUT
	} from '$lib/constants/test-ids.constants';
	import { i18n } from '$lib/stores/i18n.store';
	import type { OptionAmount } from '$lib/types/send';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { parseToken } from '$lib/utils/parse.utils';

	interface Props {
		sendAmount: OptionAmount;
		// What the amount is taken from: the ICP balance to make private, the private balance to move out.
		available: bigint;
		// Sending privately: who to pay (a principal, as text).
		withRecipient?: boolean;
		recipient?: string;
		onCancel: () => void;
		onNext: () => void;
	}

	let {
		sendAmount = $bindable(),
		available,
		withRecipient = false,
		recipient = $bindable(),
		onCancel,
		onNext
	}: Props = $props();

	let error = $state<Error | undefined>();

	let amount = $derived(
		isNullish(sendAmount) || invalidAmount(sendAmount)
			? undefined
			: parseToken({ value: `${sendAmount}`, unitName: ICP_TOKEN.decimals })
	);

	// The amount alone, against what it is taken from. The fees depend on the account's notes and
	// are worked out by the quote on Review, which refuses an amount they do not leave room for.
	const validate = (userAmount: bigint): Error | undefined =>
		userAmount > available ? new Error($i18n.send.assertion.insufficient_funds) : undefined;

	let recipientInvalid = $derived(withRecipient && !isPrivateIcpRecipient(recipient));

	let invalid = $derived(
		isNullish(amount) || amount === ZERO || amount > available || recipientInvalid
	);
</script>

<ContentWithToolbar testId={PRIVATE_ICP_FORM}>
	{#if withRecipient}
		<div class="mb-4">
			<InputText
				name="private-icp-recipient"
				placeholder={$i18n.private_icp.text.recipient_placeholder}
				testId={PRIVATE_ICP_RECIPIENT_INPUT}
				bind:value={recipient}
			/>

			{#if nonNullish(recipient) && recipient !== '' && recipientInvalid}
				<div class="mt-2">
					<MessageBox level="error">{$i18n.private_icp.error.invalid_recipient}</MessageBox>
				</div>
			{/if}
		</div>
	{/if}

	<TokenInput
		isSelectable={false}
		onCustomErrorValidate={validate}
		revalidateKey={available}
		token={ICP_TOKEN}
		bind:amount={sendAmount}
		bind:error
	>
		{#snippet title()}{$i18n.private_icp.text.amount}{/snippet}
		{#snippet amountInfo()}{/snippet}
		{#snippet balance()}
			<span class="text-sm text-tertiary">{formatPrivateIcp(available)} ICP</span>
		{/snippet}
	</TokenInput>

	{#snippet toolbar()}
		<ButtonGroup>
			<ButtonCancel onclick={onCancel} />

			<Button disabled={invalid} onclick={onNext} testId={PRIVATE_ICP_FORM_REVIEW_BUTTON}>
				{$i18n.convert.text.review_button}
			</Button>
		</ButtonGroup>
	{/snippet}
</ContentWithToolbar>
