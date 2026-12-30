<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import { goto } from '$app/navigation';
	import BtcUnverifiedBalanceInfo from '$btc/components/tokens/BtcUnverifiedBalanceInfo.svelte';
	import { btcUnverifiedBalancesStore } from '$btc/stores/btc-unverified-balances.store';
	import EarningTopRateTag from '$lib/components/earning/EarningTopRateTag.svelte';
	import IconExpand from '$lib/components/icons/IconExpand.svelte';
	import TokenCard from '$lib/components/tokens/TokenCard.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import { TOKEN_GROUP } from '$lib/constants/test-ids.constants';
	import { SLIDE_PARAMS } from '$lib/constants/transition.constants';
	import { earningTopRateApyByTokenId } from '$lib/derived/earning.derived';
	import { showTokenCategoryFilter, tokenCategoryFilter } from '$lib/derived/settings.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { tokenGroupStore } from '$lib/stores/token-group.store';
	import { tokenListStore } from '$lib/stores/token-list.store';
	import type { CardData } from '$lib/types/token-card';
	import type { TokenUi } from '$lib/types/token-ui';
	import type { TokenUiGroup } from '$lib/types/token-ui-group';
	import { heldTopRateApy } from '$lib/utils/earning.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils.js';
	import { transactionsUrl } from '$lib/utils/nav.utils';
	import { mapHeaderData } from '$lib/utils/token-card.utils';
	import { getFilteredTokenGroup } from '$lib/utils/token-list.utils.js';
	import { filterTokensUiByCategory } from '$lib/utils/token-tag.utils';
	import { sumTokensUiUsdBalance } from '$lib/utils/tokens.utils';
	import { slide } from '$lib/utils/transitions.utils';

	interface Props {
		tokenGroup: TokenUiGroup;
	}

	let { tokenGroup }: Props = $props();

	const isExpanded: boolean = $derived(
		($tokenGroupStore ?? {})[tokenGroup.id]?.isExpanded ?? false
	);

	const hideZeros: boolean = $derived(($tokenGroupStore ?? {})[tokenGroup.id]?.hideZeros ?? true);

	const toggleIsExpanded = (toggle: boolean) =>
		tokenGroupStore.set({ id: tokenGroup.id, data: { isExpanded: toggle, hideZeros } });

	const toggleHideZeros = (toggle: boolean) =>
		tokenGroupStore.set({ id: tokenGroup.id, data: { isExpanded, hideZeros: toggle } });

	const headerData: CardData = $derived(mapHeaderData(tokenGroup));

	const showTokenInGroup = (token: TokenUi) => token.neverCollapseInTokenGroup;
	const isCkToken = (token: TokenUi) => nonNullish(token.oisyName?.prefix); // logic taken from old ck badge
	const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

	const categoryFilteredTokens: TokenUi[] = $derived(
		$showTokenCategoryFilter
			? filterTokensUiByCategory({
					tokens: tokenGroup.tokens,
					category: $tokenCategoryFilter
				})
			: tokenGroup.tokens
	);

	const filteredTokens: TokenUi[] = $derived(
		getFilteredTokenGroup({
			filter: $tokenListStore.filter,
			list: categoryFilteredTokens
		})
	);

	const totalUsdBalance: number = $derived(sumTokensUiUsdBalance(filteredTokens));

	// The best top rate among the group's tokens the user holds, all of them rather than only those a
	// search leaves: the header, and its tag, stand for the whole group.
	const topRateApy: number | undefined = $derived(
		heldTopRateApy({ tokens: tokenGroup.tokens, apyByTokenId: $earningTopRateApyByTokenId })
	);

	// eslint-disable-next-line local-rules/prefer-object-params -- This is a sort function.
	const compareTokens = (a: TokenUi, b: TokenUi): number => {
		// Highest balance first
		const usdBalanceDiff = (b.usdBalance ?? 0) - (a.usdBalance ?? 0);
		if (usdBalanceDiff !== 0) {
			return usdBalanceDiff;
		}

		// If same balance, order by showTokenInGroup (neverCollapseInTokenGroup) > CK > others
		if (showTokenInGroup(a) !== showTokenInGroup(b)) {
			return showTokenInGroup(a) ? -1 : 1;
		}
		if (isCkToken(a) !== isCkToken(b)) {
			return isCkToken(a) ? -1 : 1;
		}

		return collator.compare(a.network.name, b.network.name);
	};

	// The header's balance adds up the group's tokens, so it is unverified when any of theirs is.
	const balanceUnverified: boolean = $derived(
		tokenGroup.tokens.some(({ id }) => $btcUnverifiedBalancesStore[id] === true)
	);

	const sortedFilteredTokens: TokenUi[] = $derived([...filteredTokens].sort(compareTokens));

	// list of tokens that should display with a "show more" button for not displayed ones
	const truncatedTokens: TokenUi[] = $derived(
		sortedFilteredTokens.filter(
			(token) =>
				// Only include tokens with a balance
				(token.usdBalance ?? 0) > 0 ||
				// If the total balance is 0, show all
				totalUsdBalance === 0
		)
	);

	// Show all if hideZeros = false
	const tokensToShow: TokenUi[] = $derived(hideZeros ? truncatedTokens : sortedFilteredTokens);

	// Count tokens that are not displayed
	const notDisplayedCount: number = $derived(sortedFilteredTokens.length - tokensToShow.length);
</script>

{#snippet endActions()}
	<span class="flex items-center gap-3">
		{#if balanceUnverified}
			<BtcUnverifiedBalanceInfo styleClass="text-tertiary" />
		{/if}
		{#if nonNullish(topRateApy)}
			<EarningTopRateTag apy={topRateApy} />
		{/if}
	</span>
{/snippet}

{#snippet unverifiedBalanceInfo()}
	<BtcUnverifiedBalanceInfo styleClass="text-tertiary" />
{/snippet}

<div class="group-card flex flex-col" class:bg-primary={isExpanded} class:expanded={isExpanded}>
	<div
		class="group-header transition-colors duration-150 ease-out"
		class:hover:bg-primary={!isExpanded}
	>
		<TokenCard
			data={{
				...headerData,
				tokenCount: filteredTokens.length,
				networks: sortedFilteredTokens.map((t) => t.network)
			}}
			endAction={nonNullish(topRateApy) || balanceUnverified ? endActions : undefined}
			expanded={isExpanded}
			onClick={() => toggleIsExpanded(!isExpanded)}
			testIdPrefix={TOKEN_GROUP}
		/>
	</div>

	{#if isExpanded}
		<div class="ml-0 flex flex-col gap-1.5 p-2 md:ml-16" transition:slide={SLIDE_PARAMS}>
			{#each tokensToShow as token (token.id)}
				<div
					class="flex overflow-hidden rounded-lg bg-secondary transition-colors duration-150 ease-out hover:bg-brand-subtle-10"
					transition:slide={SLIDE_PARAMS}
				>
					<TokenCard
						asNetwork
						data={token}
						endAction={$btcUnverifiedBalancesStore[token.id] === true
							? unverifiedBalanceInfo
							: undefined}
						onClick={() => goto(transactionsUrl({ token }))}
					/>
				</div>
			{/each}

			{#if notDisplayedCount > 0 || !hideZeros}
				<Button
					link
					onclick={() => toggleHideZeros(!hideZeros)}
					styleClass="font-normal text-sm justify-start py-2"
				>
					{hideZeros
						? replacePlaceholders($i18n.tokens.text.show_more_networks, {
								$number: `${notDisplayedCount}`
							})
						: $i18n.tokens.text.hide_more_networks}
					<IconExpand expanded={!hideZeros} />
				</Button>
			{/if}
		</div>
	{/if}
</div>

<style lang="scss">
	.group-card {
		// Follow the list's rounded clip, so the hover outline keeps its corners.
		border-radius: inherit;
		transition: box-shadow 0.15s ease-out;
	}

	// Expanded, the header opens and closes the whole card, so hovering it outlines the card,
	// sub-tokens included. A fill would not do: on the white card, the 10 % blue row hover is
	// the colour of the page behind it. Inset, because the list clips each card.
	@media (hover: hover) {
		.group-card.expanded:has(> .group-header:hover) {
			box-shadow: inset 0 0 0 1px var(--color-border-brand-subtle-30);
		}
	}
</style>
