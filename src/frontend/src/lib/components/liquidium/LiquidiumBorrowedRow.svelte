<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import EarningYearlyAmount from '$lib/components/earning/EarningYearlyAmount.svelte';
	import TokenLogo from '$lib/components/tokens/TokenLogo.svelte';
	import LogoButton from '$lib/components/ui/LogoButton.svelte';
	import OverlappedLogos from '$lib/components/ui/OverlappedLogos.svelte';
	import { currentCurrency } from '$lib/derived/currency.derived';
	import { currentLanguage } from '$lib/derived/i18n.derived';
	import {
		liquidiumAssetNetworkIcons,
		liquidiumAssetNetworkNames
	} from '$lib/derived/liquidium.derived';
	import { tokens } from '$lib/derived/tokens.derived';
	import { currencyExchangeStore } from '$lib/stores/currency-exchange.store';
	import { i18n } from '$lib/stores/i18n.store';
	import type { LiquidiumReserve } from '$lib/types/liquidium';
	import { isMobile } from '$lib/utils/device.utils';
	import { formatCurrency, formatStakeApyNumber, formatToken } from '$lib/utils/format.utils';
	import { liquidiumMarketToken } from '$lib/utils/liquidium.utils';
	import { getTokenDisplayName } from '$lib/utils/token.utils';

	interface Props {
		reserve: LiquidiumReserve;
	}

	let { reserve }: Props = $props();

	let token = $derived(
		liquidiumMarketToken({ chain: reserve.chain, asset: reserve.asset, tokens: $tokens })
	);

	// Icons for every rail the asset trades on (e.g. USDC → Ethereum + ICP), not just this row's chain.
	let networkIcons = $derived($liquidiumAssetNetworkIcons[reserve.asset] ?? []);

	// Matching rail names, exposed as the accessible label for the icon-only line-up.
	let networkNames = $derived($liquidiumAssetNetworkNames[reserve.asset] ?? []);

	let borrowedAmount = $derived(
		formatToken({ value: reserve.borrowed, unitName: reserve.borrowedDecimals })
	);

	// Yearly cost at the current borrow APR.
	let currentlyPaying = $derived((reserve.borrowedUsd * reserve.borrowApy) / 100);

	let borrowedValue = $derived(
		formatCurrency({
			value: reserve.borrowedUsd,
			currency: $currentCurrency,
			exchangeRate: $currencyExchangeStore,
			language: $currentLanguage
		})
	);
</script>

<LogoButton hover={false}>
	{#snippet logo()}
		<span class="flex items-end sm:mr-2">
			{#if nonNullish(token)}
				<TokenLogo color="white" data={token} logoSize={isMobile() ? 'sm' : 'lg'} />
			{/if}
			{#if networkIcons.length > 0}
				<!-- Start the rail line-up where the single network badge used to sit (bottom-right of
				     the logo): pull the first icon back onto the logo by its width less the badge's 4px
				     offset, then let the rest extend to the right. role="img" + aria-label exposes the
				     rail names to assistive tech, since the icon alts are only URLs. -->
				<span class="-ml-[18px]" aria-label={networkNames.join(', ')} role="img">
					<OverlappedLogos icons={networkIcons} invertColor />
				</span>
			{/if}
		</span>
	{/snippet}

	{#snippet title()}
		<span class="text-sm font-normal sm:text-base">
			<span class="font-bold">{reserve.asset}</span>
			{#if nonNullish(token)}
				· {borrowedAmount} {reserve.asset}
			{/if}
		</span>
	{/snippet}

	{#snippet description()}
		{#if nonNullish(token)}
			<span class="text-primary">{getTokenDisplayName(token)}</span>
		{/if}
	{/snippet}

	{#snippet titleEnd()}
		<span class="text-error-primary">{borrowedValue}</span>
	{/snippet}

	{#snippet descriptionEnd()}
		<EarningYearlyAmount showAsError showMinusSign showWithShortenedLabel value={currentlyPaying}>
			{formatStakeApyNumber(reserve.borrowApy)}% {$i18n.liquidium.text.apy_suffix} ·
		</EarningYearlyAmount>
	{/snippet}
</LogoButton>
