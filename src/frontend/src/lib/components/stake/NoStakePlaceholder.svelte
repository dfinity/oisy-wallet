<script lang="ts">
	import { notEmptyString } from '@dfinity/utils';
	import noEarningBanner from '$lib/assets/earning/no-earning-banner.svg';
	import Img from '$lib/components/ui/Img.svelte';
	import { EARNING_NO_POSITION_PLACEHOLDER } from '$lib/constants/test-ids.constants';
	import { currentCurrency } from '$lib/derived/currency.derived';
	import { highestApyEarning, highestEarningPotentialUsd } from '$lib/derived/earning.derived';
	import { currentLanguage } from '$lib/derived/i18n.derived';
	import { currencyExchangeStore } from '$lib/stores/currency-exchange.store';
	import { i18n } from '$lib/stores/i18n.store';
	import { formatCurrency } from '$lib/utils/format.utils';

	interface Props {
		hideDescription?: boolean;
		// With the top rates below it: a small image beside the text, no description, and less room.
		compact?: boolean;
	}

	let { hideDescription = false, compact = false }: Props = $props();

	const USD_AMOUNT_THRESHOLD = 20;
</script>

<div
	class={compact
		? 'flex items-center justify-center gap-8 px-6 py-2.5'
		: 'flex flex-col items-center gap-3 px-6 py-4 sm:gap-5 sm:py-10'}
	data-tid={EARNING_NO_POSITION_PLACEHOLDER}
>
	<!-- When compact, a bit smaller than the two text lines beside it (63px, and 71px from sm). -->
	<Img
		alt={$i18n.stake.alt.placeholder_image}
		src={noEarningBanner}
		styleClass={compact ? 'size-14 shrink-0 sm:size-16' : 'h-16 w-16 sm:h-auto sm:w-auto'}
	/>

	<div class={`flex flex-col gap-2 ${compact ? 'items-start' : 'items-center'}`}>
		{#if notEmptyString($i18n.stake.text.title_empty_1)}
			<h5>{$i18n.stake.text.title_empty_1}</h5>
		{/if}
		<h5 class="text-brand-primary">
			{#if $highestEarningPotentialUsd >= USD_AMOUNT_THRESHOLD}
				<span class="text-2xl font-bold sm:text-4xl">
					{formatCurrency({
						value: $highestEarningPotentialUsd,
						currency: $currentCurrency,
						exchangeRate: $currencyExchangeStore,
						language: $currentLanguage
					})}
				</span>
				{$i18n.stake.text.title_empty_2_usd}
			{:else}
				<span class="text-2xl font-bold sm:text-4xl">{$highestApyEarning}%</span>
				{$i18n.stake.text.title_empty_2_apy}
			{/if}
		</h5>
		{#if notEmptyString($i18n.stake.text.title_empty_3)}
			<h5>{$i18n.stake.text.title_empty_3}</h5>
		{/if}
	</div>
	{#if !hideDescription && !compact}
		<span class="text-tertiary">{$i18n.stake.text.description_empty}</span>
	{/if}
</div>
