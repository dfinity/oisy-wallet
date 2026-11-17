<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import LiquidiumProviderTag from '$lib/components/liquidium/LiquidiumProviderTag.svelte';
	import TokenLogo from '$lib/components/tokens/TokenLogo.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import LogoButton from '$lib/components/ui/LogoButton.svelte';
	import OverlappedLogos from '$lib/components/ui/OverlappedLogos.svelte';
	import ProviderTag from '$lib/components/ui/ProviderTag.svelte';
	import { EARNING_TOP_RATE_MIN_UNINVESTED_USD } from '$lib/constants/earning.constants';
	import { LIQUIDIUM_PROVIDER_ID } from '$lib/constants/liquidium.constants';
	import { currentCurrency } from '$lib/derived/currency.derived';
	import { currentLanguage } from '$lib/derived/i18n.derived';
	import type { PLAUSIBLE_EVENT_SOURCE_LOCATIONS } from '$lib/enums/plausible';
	import { currencyExchangeStore } from '$lib/stores/currency-exchange.store';
	import { i18n } from '$lib/stores/i18n.store';
	import type { EarningTopRate } from '$lib/types/earning';
	import { isMobile } from '$lib/utils/device.utils';
	import { formatCurrency, formatStakeApyNumber } from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { getTokenDisplayName } from '$lib/utils/token.utils';

	interface Props {
		topRate: EarningTopRate;
		// The user's balance outside any earning position, which the yearly amount is based on.
		uninvestedUsd: number;
		// Where the row is shown, for the analytics of what it opens.
		sourceLocation: PLAUSIBLE_EVENT_SOURCE_LOCATIONS;
	}

	let { topRate, uninvestedUsd, sourceLocation }: Props = $props();

	let { token, symbol, providerId, networkIcons, networkNames, apy, earningPotentialUsd } =
		$derived(topRate);

	let formattedEarningPotential = $derived(
		formatCurrency({
			value: earningPotentialUsd,
			currency: $currentCurrency,
			exchangeRate: $currencyExchangeStore,
			language: $currentLanguage
		})
	);

	// With little outside earning positions the yearly amount would be close to zero, so the row then
	// shows only the APY. A vault's APY can also be negative, and there is nothing to earn from it.
	let showEarning = $derived(
		uninvestedUsd >= EARNING_TOP_RATE_MIN_UNINVESTED_USD && earningPotentialUsd > 0
	);

	let apyLabel = $derived(`${formatStakeApyNumber(apy)}% ${$i18n.earning.card_fields.apy}`);

	const compactLogo = isMobile();
</script>

<div class="flex w-full flex-col">
	<LogoButton onClick={() => topRate.action(sourceLocation)}>
		{#snippet logo()}
			<!-- One width for every row, so the gap to the text never depends on the number of networks:
			     the token logo (36 or 52px) plus two networks, the most a Liquidium pool has, sticking out
			     past it (22px badges overlapping by a third, the first one 18px over the logo). -->
			<span class={`relative flex sm:mr-2 ${compactLogo ? 'w-[55px]' : 'w-[71px]'}`}>
				<TokenLogo color="white" data={token} logoSize={compactLogo ? 'sm' : 'lg'} />
				{#if networkIcons.length > 0}
					<!-- The networks sit where the single network badge would, as in the Liquidium Supplied
					     section, but out of the flow; role="img" + aria-label names them, since the icon
					     alts are only URLs. -->
					<span
						class={`absolute bottom-0 ${compactLogo ? 'left-[18px]' : 'left-[34px]'}`}
						aria-label={networkNames.join(', ')}
						role="img"
					>
						<OverlappedLogos icons={networkIcons} invertColor />
					</span>
				{/if}
			</span>
		{/snippet}

		{#snippet title()}
			<span class="text-sm sm:text-lg">{symbol}</span>
		{/snippet}

		{#snippet subtitle()}
			{#if providerId === LIQUIDIUM_PROVIDER_ID}
				<LiquidiumProviderTag />
			{:else}
				<span class="hidden sm:inline-block">
					<ProviderTag name={$i18n.vaults.text.autopilot} styleClass="ml-2 mb-1" />
				</span>
			{/if}
		{/snippet}

		{#snippet description()}
			<span class="text-primary">{getTokenDisplayName(token)}</span>
		{/snippet}

		<!-- The yearly amount on top, in bold blue, and the APY below it; without the amount, the APY
		     takes the top. -->
		{#snippet titleEnd()}
			{#if showEarning && nonNullish(formattedEarningPotential)}
				<span
					class="block min-w-12 text-sm font-bold text-nowrap text-brand-primary-alt sm:text-base"
				>
					{replacePlaceholders($i18n.stake.text.potential_earning_per_year_short, {
						$amount: `+${formattedEarningPotential}`
					})}
				</span>
			{:else}
				<Badge variant="success" width="w-fit">{apyLabel}</Badge>
			{/if}
		{/snippet}

		{#snippet descriptionEnd()}
			{#if showEarning && nonNullish(formattedEarningPotential)}
				<Badge variant="success" width="w-fit">{apyLabel}</Badge>
			{/if}
		{/snippet}
	</LogoButton>
</div>
