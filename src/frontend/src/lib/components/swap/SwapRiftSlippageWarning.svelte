<script lang="ts">
	import { getContext } from 'svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import { swapProvidersDetails } from '$lib/constants/swap.constants';
	import { SWAP_RIFT_SLIPPAGE_WARNING } from '$lib/constants/test-ids.constants';
	import { SLIDE_DURATION } from '$lib/constants/transition.constants';
	import { i18n } from '$lib/stores/i18n.store';
	import {
		SWAP_AMOUNTS_CONTEXT_KEY,
		type SwapAmountsContext
	} from '$lib/stores/swap-amounts.store';
	import { SwapProvider } from '$lib/types/swap';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { slide } from '$lib/utils/transitions.utils';

	const { store: swapAmountsStore } = getContext<SwapAmountsContext>(SWAP_AMOUNTS_CONTEXT_KEY);

	// Follows the selected offer, which a quote refresh can switch to or away from Rift.
	let isRiftOffer = $derived($swapAmountsStore?.selectedProvider?.provider === SwapProvider.RIFT);

	// Rift is the only provider without slippage protection, so any other offer keeps it.
	let hasProtectedOffer = $derived(
		($swapAmountsStore?.swaps ?? []).some(({ provider }) => provider !== SwapProvider.RIFT)
	);

	let warning = $derived(
		replacePlaceholders(
			hasProtectedOffer
				? $i18n.swap.text.no_slippage_protection_select_other
				: $i18n.swap.text.no_slippage_protection,
			{ $provider: swapProvidersDetails[SwapProvider.RIFT]?.name ?? '' }
		)
	);
</script>

{#if isRiftOffer}
	<!-- Inside the provider cell: its button keeps the gap above, this the same gap to the separator. -->
	<div class="mb-3" transition:slide={SLIDE_DURATION}>
		<MessageBox level="warning" styleClass="!mb-0" testId={SWAP_RIFT_SLIPPAGE_WARNING}>
			{warning}
		</MessageBox>
	</div>
{/if}
