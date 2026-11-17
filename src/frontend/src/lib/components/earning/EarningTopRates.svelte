<script lang="ts">
	import EarningTopRateCard from '$lib/components/earning/EarningTopRateCard.svelte';
	import StakeContentSection from '$lib/components/stake/StakeContentSection.svelte';
	import { EARNING_TOP_RATES_COUNT } from '$lib/constants/earning.constants';
	import { earningTopRates, earningUninvestedUsd } from '$lib/derived/earning.derived';
	import { PLAUSIBLE_EVENT_SOURCE_LOCATIONS } from '$lib/enums/plausible';
	import { i18n } from '$lib/stores/i18n.store';

	let topRates = $derived($earningTopRates.slice(0, EARNING_TOP_RATES_COUNT));
</script>

{#if topRates.length > 0}
	<StakeContentSection>
		{#snippet title()}
			<h4>{$i18n.earning.text.top_rates}</h4>
		{/snippet}

		{#snippet content()}
			<div class="flex w-full flex-col">
				{#each topRates as topRate (topRate.id)}
					<EarningTopRateCard
						sourceLocation={PLAUSIBLE_EVENT_SOURCE_LOCATIONS.EARN}
						{topRate}
						uninvestedUsd={$earningUninvestedUsd}
					/>
				{/each}
			</div>
		{/snippet}
	</StakeContentSection>
{/if}
