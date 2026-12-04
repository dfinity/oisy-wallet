<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { IncomingPayment, PendingSent, Snapshot } from 'menese-shielded-icp';
	import { formatPrivateIcp } from '$icp/utils/private-icp.utils';
	import Button from '$lib/components/ui/Button.svelte';
	import ButtonGroup from '$lib/components/ui/ButtonGroup.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import ModalValue from '$lib/components/ui/ModalValue.svelte';
	import Spinner from '$lib/components/ui/Spinner.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import {
		PRIVATE_ICP_BALANCE,
		PRIVATE_ICP_CLAIM_BUTTON,
		PRIVATE_ICP_INCOMING,
		PRIVATE_ICP_MAKE_PRIVATE_BUTTON,
		PRIVATE_ICP_MOVE_OUT_BUTTON,
		PRIVATE_ICP_OVERVIEW,
		PRIVATE_ICP_PENDING_SENT,
		PRIVATE_ICP_SEND_BUTTON,
		PRIVATE_ICP_TAKE_BACK_BUTTON
	} from '$lib/constants/test-ids.constants';
	import { i18n } from '$lib/stores/i18n.store';
	import { shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';

	interface Props {
		// Undefined while the engine opens.
		snapshot?: Snapshot;
		// Why the engine could not be opened.
		error?: string;
		onMakePrivate: () => void;
		onMoveOut: () => void;
		onSend: () => void;
		onClaim: (payment: IncomingPayment) => void;
		onTakeBack: (payment: PendingSent) => void;
	}

	let { snapshot, error, onMakePrivate, onMoveOut, onSend, onClaim, onTakeBack }: Props = $props();
</script>

<ContentWithToolbar testId={PRIVATE_ICP_OVERVIEW}>
	<p class="mb-4 text-sm text-tertiary">{$i18n.private_icp.text.description}</p>

	{#if nonNullish(error)}
		<MessageBox level="error">{error}</MessageBox>
	{:else if isNullish(snapshot)}
		<div class="flex items-center gap-2 text-sm text-tertiary">
			<Spinner inline />
			<span>{$i18n.private_icp.text.opening}</span>
		</div>
	{:else}
		<ModalValue>
			{#snippet label()}{$i18n.private_icp.text.private_balance}{/snippet}
			{#snippet mainValue()}
				<span data-tid={PRIVATE_ICP_BALANCE}>{formatPrivateIcp(snapshot.privateE8s)} ICP</span>
			{/snippet}
		</ModalValue>

		<ModalValue>
			{#snippet label()}{$i18n.private_icp.text.icp_balance}{/snippet}
			{#snippet mainValue()}{formatPrivateIcp(snapshot.publicE8s)} ICP{/snippet}
		</ModalValue>

		{#if snapshot.incoming.length > 0}
			<h4 class="mt-6 mb-2 text-sm font-bold">{$i18n.private_icp.text.payments_to_you}</h4>

			<ul class="flex flex-col gap-2" data-tid={PRIVATE_ICP_INCOMING}>
				{#each snapshot.incoming as payment (payment.id)}
					<li class="flex items-center justify-between gap-4">
						<div class="min-w-0">
							<div>{formatPrivateIcp(payment.amountE8s)} ICP</div>
							{#if nonNullish(payment.reference) && payment.reference !== ''}
								<div class="truncate text-xs text-tertiary">
									{replacePlaceholders($i18n.private_icp.text.reference, {
										$reference: payment.reference
									})}
								</div>
							{/if}
						</div>

						<Button onclick={() => onClaim(payment)} paddingSmall testId={PRIVATE_ICP_CLAIM_BUTTON}>
							{$i18n.private_icp.text.claim}
						</Button>
					</li>
				{/each}
			</ul>
		{/if}

		{#if snapshot.pendingSent.length > 0}
			<h4 class="mt-6 mb-2 text-sm font-bold">{$i18n.private_icp.text.your_unclaimed_sends}</h4>

			<ul class="flex flex-col gap-2" data-tid={PRIVATE_ICP_PENDING_SENT}>
				{#each snapshot.pendingSent as payment (payment.id)}
					<li class="flex items-center justify-between gap-4">
						<div class="min-w-0">
							<div>{formatPrivateIcp(payment.amountE8s)} ICP</div>
							<div class="truncate text-xs text-tertiary">
								{replacePlaceholders($i18n.private_icp.text.sent_to, {
									$principal: shortenWithMiddleEllipsis({ text: payment.to })
								})}
							</div>
						</div>

						<Button
							colorStyle="secondary"
							onclick={() => onTakeBack(payment)}
							paddingSmall
							testId={PRIVATE_ICP_TAKE_BACK_BUTTON}
						>
							{$i18n.private_icp.text.take_back}
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}

	{#snippet toolbar()}
		<ButtonGroup>
			<Button
				colorStyle="secondary"
				disabled={isNullish(snapshot) || snapshot.privateE8s === ZERO}
				onclick={onMoveOut}
				testId={PRIVATE_ICP_MOVE_OUT_BUTTON}
			>
				{$i18n.private_icp.text.move_out}
			</Button>

			<Button
				colorStyle="secondary"
				disabled={isNullish(snapshot) || snapshot.privateE8s === ZERO}
				onclick={onSend}
				testId={PRIVATE_ICP_SEND_BUTTON}
			>
				{$i18n.private_icp.text.send_privately}
			</Button>

			<Button
				disabled={isNullish(snapshot)}
				onclick={onMakePrivate}
				testId={PRIVATE_ICP_MAKE_PRIVATE_BUTTON}
			>
				{$i18n.private_icp.text.make_private}
			</Button>
		</ButtonGroup>
	{/snippet}
</ContentWithToolbar>
