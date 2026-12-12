<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { Snapshot } from 'menese-shielded-icp';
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
		PRIVATE_ICP_MAKE_PRIVATE_BUTTON,
		PRIVATE_ICP_MOVE_OUT_BUTTON,
		PRIVATE_ICP_OVERVIEW,
		PRIVATE_ICP_SEND_BUTTON
	} from '$lib/constants/test-ids.constants';
	import { i18n } from '$lib/stores/i18n.store';

	interface Props {
		// Undefined while the engine opens.
		snapshot?: Snapshot;
		// Why the engine could not be opened.
		error?: string;
		onMakePrivate: () => void;
		onMoveOut: () => void;
		onSend: () => void;
	}

	let { snapshot, error, onMakePrivate, onMoveOut, onSend }: Props = $props();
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
