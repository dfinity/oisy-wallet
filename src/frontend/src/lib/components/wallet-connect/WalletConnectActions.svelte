<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import ButtonGroup from '$lib/components/ui/ButtonGroup.svelte';
	import { WALLET_CONNECT_APPROVE_HOLD_MS } from '$lib/constants/wallet-connect.constants';
	import { isBusy } from '$lib/derived/busy.derived';
	import { i18n } from '$lib/stores/i18n.store';

	interface Props {
		approve?: boolean;
		approveDisabled?: boolean;
		onApprove: () => void;
		onReject: () => void;
	}

	let { approve = true, approveDisabled = false, onApprove, onReject }: Props = $props();

	// Approve can appear, or become usable, after the review has opened: once its content has loaded
	// or a confirmation box is ticked. The hold starts again each time.
	let approveAvailable = $derived(approve && !approveDisabled);

	let held = $state(WALLET_CONNECT_APPROVE_HOLD_MS > 0);

	$effect(() => {
		if (!approveAvailable || WALLET_CONNECT_APPROVE_HOLD_MS <= 0) {
			return;
		}

		held = true;

		const timer = setTimeout(() => (held = false), WALLET_CONNECT_APPROVE_HOLD_MS);

		return () => clearTimeout(timer);
	});
</script>

<ButtonGroup>
	<Button colorStyle="error" disabled={$isBusy} onclick={onReject}>{$i18n.core.text.reject}</Button>

	{#if approve}
		<Button colorStyle="success" disabled={$isBusy || approveDisabled || held} onclick={onApprove}>
			{$i18n.core.text.approve}
		</Button>
	{/if}
</ButtonGroup>
