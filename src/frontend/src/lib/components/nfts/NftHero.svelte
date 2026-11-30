<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import type { NavigationTarget } from '@sveltejs/kit';
	import { afterNavigate, goto } from '$app/navigation';
	import IconBack from '$lib/components/icons/IconBack.svelte';
	import IconClose from '$lib/components/icons/IconClose.svelte';
	import NetworkLogo from '$lib/components/networks/NetworkLogo.svelte';
	import NftActionButtons from '$lib/components/nfts/NftActionButtons.svelte';
	import NftBadge from '$lib/components/nfts/NftBadge.svelte';
	import NftDisplayGuard from '$lib/components/nfts/NftDisplayGuard.svelte';
	import NftMetadataList from '$lib/components/nfts/NftMetadataList.svelte';
	import BgImg from '$lib/components/ui/BgImg.svelte';
	import BreadcrumbNavigation from '$lib/components/ui/BreadcrumbNavigation.svelte';
	import ExpandText from '$lib/components/ui/ExpandText.svelte';
	import Img from '$lib/components/ui/Img.svelte';
	import SkeletonText from '$lib/components/ui/SkeletonText.svelte';
	import { PLAUSIBLE_EVENT_SOURCES } from '$lib/enums/plausible';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store.js';
	import { userSelectedNetworkStore } from '$lib/stores/user-selected-network.store';
	import type { Nft, NonFungibleToken } from '$lib/types/nft';
	import { back, nftsUrl } from '$lib/utils/nav.utils';
	import { getNftDisplayImageUrl, getNftDisplayName } from '$lib/utils/nft.utils';
	import { fade } from '$lib/utils/transitions.utils';

	interface Props {
		token?: NonFungibleToken;
		nft?: Nft;
	}

	const { token, nft }: Props = $props();

	let fromRoute = $state<NavigationTarget | null | undefined>();

	afterNavigate(({ from }) => {
		fromRoute = from;
	});

	const breadcrumbItems = $derived([
		{
			label: $i18n.navigation.text.nfts,
			url: nftsUrl({
				originSelectedNetwork: $userSelectedNetworkStore
			})
		},
		...(nonNullish(nft) && nonNullish(nft.collection.name)
			? [
					{
						label: nft.collection.name,
						url: nftsUrl({ collection: nft?.collection })
					}
				]
			: [])
	]);

	const parentUrl = $derived(breadcrumbItems[breadcrumbItems.length - 1]?.url);

	const normalizedNftName = $derived(nonNullish(nft) ? getNftDisplayName(nft) : undefined);

	let nftDisplayImageUrl = $derived(nonNullish(nft) ? getNftDisplayImageUrl(nft) : undefined);
</script>

<div class="relative overflow-hidden rounded-xl" in:fade>
	<div class="relative h-64 w-full overflow-hidden">
		<button
			class="absolute top-3 right-3 z-10 flex size-8 cursor-pointer items-center justify-center rounded-full border-0 bg-black/40 p-1 transition-colors duration-200 hover:bg-black/60 [&>svg]:size-5"
			aria-label={$i18n.core.text.close}
			onclick={() => back({ pop: nonNullish(fromRoute) })}
		>
			<IconClose />
		</button>

		<div class="absolute h-full w-full contain-paint">
			<NftDisplayGuard
				location={{
					source: PLAUSIBLE_EVENT_SOURCES.NFT_PAGE,
					subSource: 'hero'
				}}
				{nft}
				showMessage={false}
				type="hero-banner"
			>
				<BgImg imageUrl={nftDisplayImageUrl} size="cover" styleClass=" blur" />
			</NftDisplayGuard>
		</div>

		{#if nonNullish(nft) && nonNullish(nftDisplayImageUrl)}
			<div class="absolute flex h-full w-full items-center justify-center text-center">
				<div class="relative flex h-[90%] overflow-hidden rounded-xl border-2 border-off-white">
					<NftDisplayGuard
						location={{
							source: PLAUSIBLE_EVENT_SOURCES.NFT_PAGE,
							subSource: 'hero'
						}}
						{nft}
						type="nft-display"
					>
						<button
							class="block h-auto w-auto border-0"
							onclick={() =>
								modalStore.openNftFullscreenDisplay({
									id: Symbol('nft-fullscreen-display'),
									data: nft
								})}
						>
							<Img src={nftDisplayImageUrl} styleClass="max-h-full max-w-full w-full" />
						</button>
					</NftDisplayGuard>
					<span class="absolute right-0 bottom-0 m-2.5">
						<NetworkLogo color="white" network={nft.collection.network} size="xs" />
					</span>
				</div>
			</div>
		{/if}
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

		{#if nonNullish(normalizedNftName)}
			<div class="my-3 flex w-full flex-col justify-between gap-3 md:flex-row">
				<div class="flex w-full min-w-0 flex-1 items-center gap-2">
					<NftBadge {token} />
					<h1 class="min-w-0 truncate">
						{normalizedNftName}
					</h1>
				</div>

				{#if nonNullish(nft)}
					<NftActionButtons />
				{/if}
			</div>
		{:else}
			<span class="block max-w-80">
				<SkeletonText />
			</span>
		{/if}

		{#if nonNullish(nft?.description)}
			<div class="mb-5 text-sm">
				<ExpandText maxWords={20} text={nft.description} />
			</div>
		{/if}

		<NftMetadataList {nft} source={PLAUSIBLE_EVENT_SOURCES.NFT_PAGE} />
	</div>
</div>
