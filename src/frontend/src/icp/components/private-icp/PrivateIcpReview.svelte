<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { Quote } from 'menese-shielded-icp';
	import { formatPrivateIcp } from '$icp/utils/private-icp.utils';
	import Button from '$lib/components/ui/Button.svelte';
	import ButtonBack from '$lib/components/ui/ButtonBack.svelte';
	import ButtonGroup from '$lib/components/ui/ButtonGroup.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import ModalValue from '$lib/components/ui/ModalValue.svelte';
	import Spinner from '$lib/components/ui/Spinner.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import {
		PRIVATE_ICP_REVIEW,
		PRIVATE_ICP_REVIEW_BACK_BUTTON,
		PRIVATE_ICP_REVIEW_CONFIRM_BUTTON
	} from '$lib/constants/test-ids.constants';
	import { i18n } from '$lib/stores/i18n.store';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';

	interface Props {
		amount: bigint;
		// Undefined while the quote is on its way: Confirm waits for it.
		quote?: Quote;
		// The account's first deposit also makes a second, 1 e8s note.
		firstDeposit?: boolean;
		// Sending privately: who is paid.
		recipient?: string;
		// Claiming or taking back a payment: the fee comes out of the payment, and `amount` is what
		// arrives (the engine reports payments net of it).
		feeFromAmount?: boolean;
		onBack: () => void;
		onConfirm: () => void;
	}

	let {
		amount,
		quote,
		firstDeposit = false,
		recipient,
		feeFromAmount = false,
		onBack,
		onConfirm
	}: Props = $props();

	// Every other action takes its fees on top of the amount, so the amount is also what arrives.
	let shownAmount = $derived(
		!feeFromAmount ? amount : nonNullish(quote) ? amount + quote.privateFeesE8s : undefined
	);
	let youReceive = $derived(nonNullish(quote) ? amount : undefined);
</script>

<ContentWithToolbar testId={PRIVATE_ICP_REVIEW}>
	{#if nonNullish(recipient)}
		<ModalValue>
			{#snippet label()}{$i18n.private_icp.text.recipient}{/snippet}
			{#snippet mainValue()}<span class="break-all">{recipient}</span>{/snippet}
		</ModalValue>
	{/if}

	{#if nonNullish(shownAmount)}
		<ModalValue>
			{#snippet label()}{feeFromAmount
					? $i18n.private_icp.text.payment
					: $i18n.private_icp.text.amount}{/snippet}
			{#snippet mainValue()}{formatPrivateIcp(shownAmount)} ICP{/snippet}
		</ModalValue>
	{/if}

	{#if isNullish(quote)}
		<div class="mt-4 flex items-center gap-2 text-sm text-tertiary"><Spinner inline /></div>
	{:else}
		{#if quote.publicFeesE8s > ZERO}
			<ModalValue>
				{#snippet label()}{$i18n.private_icp.text.network_fees}{/snippet}
				{#snippet mainValue()}{formatPrivateIcp(quote.publicFeesE8s)} ICP{/snippet}
			</ModalValue>
		{/if}

		{#if quote.privateFeesE8s > ZERO}
			<ModalValue>
				{#snippet label()}{$i18n.private_icp.text.private_fees}{/snippet}
				{#snippet mainValue()}{formatPrivateIcp(quote.privateFeesE8s)} ICP{/snippet}
			</ModalValue>
		{/if}

		{#if nonNullish(youReceive)}
			<ModalValue>
				{#snippet label()}{nonNullish(recipient)
						? $i18n.private_icp.text.they_receive
						: $i18n.private_icp.text.you_receive}{/snippet}
				{#snippet mainValue()}{formatPrivateIcp(youReceive)} ICP{/snippet}
			</ModalValue>
		{/if}

		{#if quote.claimable}
			<div class="mt-4">
				<MessageBox level="info">{$i18n.private_icp.text.claimable_note}</MessageBox>
			</div>
		{/if}

		{#if firstDeposit}
			<div class="mt-4">
				<MessageBox level="info">{$i18n.private_icp.text.first_deposit}</MessageBox>
			</div>
		{/if}

		{#if !quote.possible}
			<div class="mt-4">
				<MessageBox level="error">
					{replacePlaceholders($i18n.private_icp.error.not_possible, {
						$reason: quote.reason ?? ''
					})}
				</MessageBox>
			</div>
		{/if}
	{/if}

	{#snippet toolbar()}
		<ButtonGroup>
			<ButtonBack onclick={onBack} testId={PRIVATE_ICP_REVIEW_BACK_BUTTON} />

			<Button
				disabled={isNullish(quote) || !quote.possible}
				onclick={onConfirm}
				testId={PRIVATE_ICP_REVIEW_CONFIRM_BUTTON}
			>
				{$i18n.private_icp.text.confirm}
			</Button>
		</ButtonGroup>
	{/snippet}
</ContentWithToolbar>
