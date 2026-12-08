<script lang="ts">
	import { goto } from '$app/navigation';
	import { anyLendBorrowProviderEnabled } from '$env/lend-borrow';
	import { erc4626CustomTokensLoading } from '$eth/derived/erc4626.derived';
	import { allVaults } from '$eth/derived/vaults.derived';
	import { isTokenHarvestAutopilot } from '$eth/utils/harvest-autopilots.utils';
	import EarningTopRateCard from '$lib/components/earning/EarningTopRateCard.svelte';
	import EarningsListSkeletons from '$lib/components/earning/EarningsListSkeletons.svelte';
	import LiquidiumPositionCard from '$lib/components/liquidium/LiquidiumPositionCard.svelte';
	import NoStakePlaceholder from '$lib/components/stake/NoStakePlaceholder.svelte';
	import VaultCard from '$lib/components/vaults/VaultCard.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { EARNING_TOP_RATES_COUNT } from '$lib/constants/earning.constants';
	import { AppPath, VAULT_PARAM } from '$lib/constants/routes.constants';
	import { earningTopRates, earningUninvestedUsd } from '$lib/derived/earning.derived';
	import { HARVEST_AUTOPILOT_PROVIDER_ID } from '$lib/derived/harvest-autopilot-earning.derived';
	import { liquidiumPortfolio, liquidiumPortfolioLoading } from '$lib/derived/liquidium.derived';
	import { pseudoNetworkChainFusion, selectedNetwork } from '$lib/derived/network.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { tokenListStore } from '$lib/stores/token-list.store';
	import { transactionsUrl } from '$lib/utils/nav.utils';
	import { showTokenFilteredBySelectedNetwork } from '$lib/utils/network.utils';
	import { getFilteredTokenGroup } from '$lib/utils/token-list.utils';
	import { filterEnabledToken } from '$lib/utils/token.utils';
	import { doesTokenMatchFilter } from '$lib/utils/tokens.utils';
	import { fade } from '$lib/utils/transitions.utils';

	let loading = $derived($erc4626CustomTokensLoading || $liquidiumPortfolioLoading);

	let filteredVaults = $derived(
		$allVaults.filter(
			({ token }) =>
				(token.usdBalance ?? 0) > 0 &&
				(isTokenHarvestAutopilot(token) || filterEnabledToken(token)) &&
				showTokenFilteredBySelectedNetwork({
					token,
					$selectedNetwork,
					$pseudoNetworkChainFusion
				})
		)
	);

	let filter = $derived($tokenListStore.filter);

	let vaultsToDisplay = $derived.by(() => {
		if (filter === '') {
			return filteredVaults;
		}

		const matchingTokens = getFilteredTokenGroup({
			filter,
			list: filteredVaults.map(({ token }) => token)
		});

		const matchingTokenIds = new Set(matchingTokens.map(({ id }) => id));

		return filteredVaults.filter(({ token }) => matchingTokenIds.has(token.id));
	});

	// Liquidium supply positions sit alongside the vault stakes (grouped by type, each card
	// carrying its own provider tag). Gated by the lend & borrow provider flags.
	let supplyReserves = $derived(
		anyLendBorrowProviderEnabled
			? ($liquidiumPortfolio?.reserves ?? []).filter(({ deposited }) => deposited > ZERO)
			: []
	);

	let supplyReservesToDisplay = $derived(
		filter === ''
			? supplyReserves
			: supplyReserves.filter(({ asset }) => asset.toLowerCase().includes(filter.toLowerCase()))
	);

	// The best top rates the user has no position in yet, under their positions. The search filters
	// them by token like the positions, among all of them rather than only the best ones. An Autopilot
	// rate follows the selected network like the vault positions; a Liquidium rate, which spans
	// several networks, shows on any of them like the Liquidium positions.
	let topRatesToDisplay = $derived(
		$earningTopRates
			.filter(
				({ hasPosition, providerId, symbol, token }) =>
					!hasPosition &&
					(providerId !== HARVEST_AUTOPILOT_PROVIDER_ID ||
						showTokenFilteredBySelectedNetwork({
							token,
							$selectedNetwork,
							$pseudoNetworkChainFusion
						})) &&
					(filter === '' ||
						symbol.toLowerCase().includes(filter.toLowerCase()) ||
						doesTokenMatchFilter({ token, filter }))
			)
			.slice(0, EARNING_TOP_RATES_COUNT)
	);

	// One combined list sorted by USD value (highest first), so Autopilot stakes and Liquidium
	// supplies interleave by size rather than sitting in separate groups.
	let positionsToDisplay = $derived(
		[
			...vaultsToDisplay.map((vault) => ({
				kind: 'vault' as const,
				id: vault.token.id,
				usdValue: vault.token.usdBalance ?? 0,
				vault
			})),
			...supplyReservesToDisplay.map((reserve) => ({
				kind: 'liquidium' as const,
				id: reserve.poolId,
				usdValue: reserve.suppliedUsd,
				reserve
			}))
		].sort((a, b) => b.usdValue - a.usdValue)
	);
</script>

<EarningsListSkeletons {loading}>
	<div class="flex flex-col gap-3">
		{#if positionsToDisplay.length === 0}
			<NoStakePlaceholder compact={topRatesToDisplay.length > 0} />
		{:else}
			{#each positionsToDisplay as position (position.id)}
				<div class="overflow-hidden rounded-xl" transition:fade>
					{#if position.kind === 'vault'}
						<VaultCard
							data={position.vault}
							onClick={() =>
								goto(
									isTokenHarvestAutopilot(position.vault.token)
										? `${AppPath.EarnAutopilot}?${VAULT_PARAM}=${position.vault.token.address}`
										: transactionsUrl({ token: position.vault.token })
								)}
						/>
					{:else}
						<LiquidiumPositionCard reserve={position.reserve} />
					{/if}
				</div>
			{/each}
		{/if}

		{#if topRatesToDisplay.length > 0}
			<h4 class="mt-3">{$i18n.earning.text.top_rates}</h4>

			{#each topRatesToDisplay as topRate (topRate.id)}
				<div class="overflow-hidden rounded-xl" transition:fade>
					<EarningTopRateCard {topRate} uninvestedUsd={$earningUninvestedUsd} />
				</div>
			{/each}
		{/if}
	</div>
</EarningsListSkeletons>
