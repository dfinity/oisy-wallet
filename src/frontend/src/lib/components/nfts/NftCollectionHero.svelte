<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import { goto } from '$app/navigation';
	import IconBack from '$lib/components/icons/IconBack.svelte';
	import IconClose from '$lib/components/icons/IconClose.svelte';
	import NftBadge from '$lib/components/nfts/NftBadge.svelte';
	import NftCollectionActionButtons from '$lib/components/nfts/NftCollectionActionButtons.svelte';
	import NftDisplayGuard from '$lib/components/nfts/NftDisplayGuard.svelte';
	import NftMetadataList from '$lib/components/nfts/NftMetadataList.svelte';
	import BgImg from '$lib/components/ui/BgImg.svelte';
	import BreadcrumbNavigation from '$lib/components/ui/BreadcrumbNavigation.svelte';
	import ExpandText from '$lib/components/ui/ExpandText.svelte';
	import SkeletonText from '$lib/components/ui/SkeletonText.svelte';
	import { PLAUSIBLE_EVENT_SOURCES } from '$lib/enums/plausible';
	import { i18n } from '$lib/stores/i18n.store';
	import { userSelectedNetworkStore } from '$lib/stores/user-selected-network.store';
	import type { Nft, NonFungibleToken } from '$lib/types/nft';
	import { nftsUrl } from '$lib/utils/nav.utils';
	import { getNftDisplayImageUrl } from '$lib/utils/nft.utils';
	import { slide } from '$lib/utils/transitions.utils';

	interface Props {
		token?: NonFungibleToken;
		nfts: Nft[];
	}

	const { token, nfts }: Props = $props();

	const assetsUrl = $derived(
		nftsUrl({
			originSelectedNetwork: $userSelectedNetworkStore
		})
	);

	const breadcrumbItems = $derived([
		{
			label: $i18n.navigation.text.nfts,
			url: nftsUrl({
				originSelectedNetwork: $userSelectedNetworkStore
			})
		}
	]);

	const parentUrl = $derived(breadcrumbItems[breadcrumbItems.length - 1]?.url);

	const firstNft = $derived(nfts?.[0]);
	const firstNftDisplayImageUrl = $derived(
		nonNullish(firstNft) ? getNftDisplayImageUrl(firstNft) : undefined
	);

	const bannerUrl = $derived(nonNullish(firstNft) ? firstNft.collection.bannerImageUrl : undefined);

	let displayImageUrl = $derived(bannerUrl ?? firstNftDisplayImageUrl);
</script>

<div class="relative overflow-hidden rounded-xl" in:slide>
	<div class="relative flex h-64 w-full">
		<button
			class="absolute top-3 right-3 z-10 flex size-8 cursor-pointer items-center justify-center rounded-full border-0 bg-black/40 p-1 transition-colors duration-200 hover:bg-black/60 [&>svg]:size-5"
			aria-label={$i18n.core.text.close}
			onclick={() => goto(assetsUrl)}
		>
			<IconClose />
		</button>

		<NftDisplayGuard
			location={{
				source: PLAUSIBLE_EVENT_SOURCES.NFT_COLLECTION,
				subSource: 'hero'
			}}
			nft={firstNft}
			type="hero-banner"
		>
			<div class="h-full w-full contain-paint">
				<BgImg imageUrl={displayImageUrl} size="cover" />
			</div>
		</NftDisplayGuard>
	</div>

	<div class="bg-primary p-4">
		<div class="flex items-center gap-2">
			<button
				class="pointer-events-auto flex text-brand-primary transition-[color,scale] duration-150 ease-out press-icon hover:text-brand-hover active:text-brand-hover"
				aria-label={$i18n.core.alt.up_one_level}
				onclick={() => goto(parentUrl)}
			>
				<IconBack />
			</button>
			<BreadcrumbNavigation items={breadcrumbItems} />
		</div>

		{#if nonNullish(token)}
			<div class="my-3 flex w-full flex-col justify-between gap-3 md:flex-row">
				<div class="flex w-full min-w-0 flex-1 items-center gap-2">
					<NftBadge {token} />
					<h1 class="min-w-0 truncate">
						{token.name}
					</h1>
				</div>

				<NftCollectionActionButtons {token} />
			</div>
		{:else}
			<span class="block max-w-40">
				<SkeletonText />
			</span>
		{/if}

		{#if nonNullish(token?.description)}
			<div class="mb-5 text-sm">
				<ExpandText maxWords={20} text={token.description} />
			</div>
		{/if}

		<NftMetadataList source={PLAUSIBLE_EVENT_SOURCES.NFT_COLLECTION} {token} />
	</div>
</div>
