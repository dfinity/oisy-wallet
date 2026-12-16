<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
	import { toDisplayedErc20Amount } from '$eth/utils/erc20-scaled-ui-amount.utils';
	import { normalizeTimestampToSeconds } from '$icp/utils/date.utils';
	import AvatarWithBadge from '$lib/components/contact/AvatarWithBadge.svelte';
	import SendContactName from '$lib/components/send/SendContactName.svelte';
	import Amount from '$lib/components/ui/Amount.svelte';
	import LogoButton from '$lib/components/ui/LogoButton.svelte';
	import { MAX_DISPLAYED_KNOWN_DESTINATION_AMOUNTS } from '$lib/constants/app.constants';
	import { currentLanguage } from '$lib/derived/i18n.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import type { Address } from '$lib/types/address';
	import type { ContactUi } from '$lib/types/contact';
	import type { KnownDestination } from '$lib/types/transactions';
	import {
		formatSecondsToNormalizedDate,
		shortenWithMiddleEllipsis
	} from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
	import { mapNetworkIdToNetwork } from '$sol/utils/network.utils';
	import { toDisplayedSplAmount } from '$sol/utils/sol-scaled-ui-amount-display.utils';
	import { isTokenSpl } from '$sol/utils/spl.utils';

	interface Props {
		destination: Address;
		amounts: KnownDestination['amounts'];
		onClick: () => void;
		contact?: ContactUi;
		timestamp?: number;
	}
	let { destination, amounts, timestamp, contact, onClick }: Props = $props();

	// we only display the first 3 amounts, and the rest is displayed as "+N more". An SPL amount of a
	// mint with a scaled UI amount shows in its scaled terms. Only this copy is scaled: the known
	// destinations keep the raw amounts the chain states.
	let amountsToDisplay = $derived(
		amounts.slice(0, MAX_DISPLAYED_KNOWN_DESTINATION_AMOUNTS).map(({ token, value }) => {
			if (!isTokenSpl(token)) {
				return { token, value };
			}

			const solanaNetwork = mapNetworkIdToNetwork(token.network.id);

			return {
				token,
				value: toDisplayedSplAmount({
					amount: value,
					tokenAddress: token.address,
					scaledUiAmounts: nonNullish(solanaNetwork)
						? $splScaledUiAmountStore[solanaNetwork]
						: undefined
				})
			};
		})
	);

	let restAmountsNumber = $derived(amounts.length - amountsToDisplay.length);

	let currentDate = $state(new Date());
</script>

<LogoButton {onClick} styleClass="group">
	{#snippet logo()}
		<div class="mr-2">
			<AvatarWithBadge
				address={destination}
				badge={{ type: 'addressType', address: destination }}
				{contact}
				variant="sm"
			/>
		</div>
	{/snippet}

	{#snippet title()}
		<span class="text-base">
			{#if isNullish(contact)}
				{shortenWithMiddleEllipsis({ text: destination })}
			{:else}
				<SendContactName address={destination} {contact} />
			{/if}
		</span>
	{/snippet}

	{#snippet description()}
		{#each amountsToDisplay as { token, value }, index (index)}
			<Amount
				amount={toDisplayedErc20Amount({
					amount: value,
					token,
					scaledUiAmounts: $erc20ScaledUiAmountStore
				})}
				decimals={token.decimals}
				symbol={token.symbol}
			/>
			{#if index < amounts.length - 1}
				&nbsp;&middot;&nbsp;
			{/if}
		{/each}

		{#if restAmountsNumber > 0}
			{replacePlaceholders($i18n.core.text.more_items, { $items: `${restAmountsNumber}` })}
		{/if}
	{/snippet}

	{#snippet descriptionEnd()}
		<div class="block group-hover:hidden">
			{#if nonNullish(timestamp)}
				{formatSecondsToNormalizedDate({
					seconds: normalizeTimestampToSeconds(timestamp),
					currentDate,
					language: $currentLanguage
				})}
			{/if}
		</div>

		<div class="hidden text-brand-primary group-hover:block">{$i18n.send.text.send_again}</div>
	{/snippet}
</LogoButton>
