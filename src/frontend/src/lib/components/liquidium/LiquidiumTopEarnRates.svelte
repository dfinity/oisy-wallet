<script lang="ts">
	import EarningTopRateCard from '$lib/components/earning/EarningTopRateCard.svelte';
	import LiquidiumSupplyModal from '$lib/components/liquidium/supply/LiquidiumSupplyModal.svelte';
	import StakeContentSection from '$lib/components/stake/StakeContentSection.svelte';
	import { earningUninvestedUsd, liquidiumTopEarnRates } from '$lib/derived/earning.derived';
	import { liquidiumSupplyMarkets } from '$lib/derived/liquidium.derived';
	import { modalLiquidiumSupply } from '$lib/derived/modal.derived';
	import { enabledFungibleTokens } from '$lib/derived/tokens.derived';
	import { PLAUSIBLE_EVENT_SOURCE_LOCATIONS } from '$lib/enums/plausible';
	import { balancesStore } from '$lib/stores/balances.store';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store';
	import type { EarningTopRate } from '$lib/types/earning';
	import type { LiquidiumMarket } from '$lib/types/liquidium';
	import { liquidiumHeldSupplyMarket } from '$lib/utils/liquidium.utils';

	const supplyModalId = Symbol();

	let supplyMarket = $state<LiquidiumMarket | undefined>();

	// Opens the supply dialog on the pool, on the network where the user holds the most of its asset,
	// or on its first network when they hold none. A Liquidium top rate's symbol is its pool's asset.
	const openSupply = (asset: string) => {
		supplyMarket =
			liquidiumHeldSupplyMarket({
				markets: $liquidiumSupplyMarkets,
				asset,
				enabledTokens: $enabledFungibleTokens,
				balances: $balancesStore
			}) ?? $liquidiumSupplyMarkets.find((market) => market.asset === asset);

		modalStore.openLiquidiumSupply(supplyModalId);
	};

	// On this page a row always opens the supply dialog, rather than following the supply link.
	let topEarnRates: EarningTopRate[] = $derived(
		$liquidiumTopEarnRates.map((topRate) => ({
			...topRate,
			action: () => {
				openSupply(topRate.symbol);
				return Promise.resolve();
			}
		}))
	);
</script>

{#if topEarnRates.length > 0}
	<StakeContentSection>
		{#snippet title()}
			<h4>{$i18n.liquidium.text.top_earn_rates}</h4>
		{/snippet}

		{#snippet content()}
			<div class="flex w-full flex-col">
				{#each topEarnRates as topRate (topRate.id)}
					<EarningTopRateCard
						showProvider={false}
						sourceLocation={PLAUSIBLE_EVENT_SOURCE_LOCATIONS.LIQUIDIUM}
						{topRate}
						uninvestedUsd={$earningUninvestedUsd}
					/>
				{/each}
			</div>
		{/snippet}
	</StakeContentSection>
{/if}

{#if $modalLiquidiumSupply && $modalStore?.id === supplyModalId}
	<LiquidiumSupplyModal market={supplyMarket} />
{/if}
