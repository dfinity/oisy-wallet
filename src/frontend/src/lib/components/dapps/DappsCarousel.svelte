<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { untrack } from 'svelte';
	import { dAppDescriptions } from '$env/dapp-descriptions.env';
	import { rewardCampaigns, FEATURED_REWARD_CAROUSEL_SLIDE_ID } from '$env/reward-campaigns.env';
	import type { RewardCampaignDescription } from '$env/types/env-reward';
	import { addUserHiddenDappId } from '$lib/api/backend.api';
	import Carousel from '$lib/components/carousel/Carousel.svelte';
	import DappsCarouselSlide from '$lib/components/dapps/DappsCarouselSlide.svelte';
	import { lendBorrowProvidersConfig } from '$lib/config/lend-borrow.config';
	import { EARNING_TOP_RATE_HIGHLIGHT_MIN_APY } from '$lib/constants/earning.constants';
	import {
		LIQUIDIUM_PROVIDER_ID,
		LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID,
		LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS
	} from '$lib/constants/liquidium.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { earningTopRates } from '$lib/derived/earning.derived';
	import { liquidiumPortfolioLoading } from '$lib/derived/liquidium.derived';
	import {
		userProfileLoaded,
		userProfileVersion,
		userSettings
	} from '$lib/derived/user-profile.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { userProfileStore } from '$lib/stores/user-profile.store';
	import type {
		CarouselSlideOisyDappDescription,
		OisyDappDescription
	} from '$lib/types/dapp-description';
	import type { EarningTopRate } from '$lib/types/earning';
	import { LendBorrowProvider } from '$lib/types/lend-borrow';
	import { filterCarouselDapps } from '$lib/utils/dapps.utils';
	import { emit } from '$lib/utils/events.utils';
	import { formatStakeApyNumber } from '$lib/utils/format.utils';
	import { replaceOisyPlaceholders, replacePlaceholders } from '$lib/utils/i18n.utils';

	interface Props {
		styleClass?: string;
		wrapperStyleClass?: string;
	}

	let { styleClass, wrapperStyleClass }: Props = $props();

	const liquidium = lendBorrowProvidersConfig[LendBorrowProvider.LIQUIDIUM];

	// Only a Liquidium top rate from EARNING_TOP_RATE_HIGHLIGHT_MIN_APY makes a card.
	const isCardTopRate = ({ providerId, apy }: EarningTopRate): boolean =>
		providerId === LIQUIDIUM_PROVIDER_ID && apy >= EARNING_TOP_RATE_HIGHLIGHT_MIN_APY;

	// The carousel takes its cards once, when it shows, so it waits for Liquidium's rates and takes
	// Liquidium's best top rate as it is then.
	let liquidiumTopRateTaken = $state(false);
	let liquidiumTopRate = $state<EarningTopRate | undefined>();

	$effect(() => {
		if (liquidiumTopRateTaken || $liquidiumPortfolioLoading) {
			return;
		}

		liquidiumTopRate = untrack(() => $earningTopRates.find(isCardTopRate));
		liquidiumTopRateTaken = true;
	});

	// A slow Liquidium must not hold back the other cards: past this wait, the carousel shows without
	// the Liquidium card, and a later answer no longer adds it. The wait starts once the user's profile
	// has loaded: Liquidium starts loading only then, while the desktop carousel is there before.
	$effect(() => {
		if (!$userProfileLoaded) {
			return;
		}

		const timer = setTimeout(() => {
			liquidiumTopRateTaken = true;
		}, LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS);

		return () => clearTimeout(timer);
	});

	let liquidiumTopRateSlide = $derived(
		nonNullish(liquidiumTopRate)
			? ({
					id: LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID,
					carousel: {
						text: replacePlaceholders($i18n.carousel.text.liquidium_top_rate_title, {
							$apy: `${formatStakeApyNumber(liquidiumTopRate.apy)}%`,
							$token: liquidiumTopRate.symbol
						}),
						callToAction: replacePlaceholders($i18n.carousel.text.liquidium_top_rate_cta, {
							$token: liquidiumTopRate.symbol
						})
					},
					logo: liquidium.logo,
					name: liquidium.name
				} as CarouselSlideOisyDappDescription)
			: undefined
	);

	// It may happen that the user's settings are refreshed before having been updated.
	// But for that small instant of time, we could still show the dApp.
	// To avoid this glitch, we store the dApp id in a temporary array, and we add it to the hidden dApps ids.
	let temporaryHiddenDappsIds = $state<OisyDappDescription['id'][]>([]);

	let hiddenDappsIds = $derived([
		...($userSettings?.dapp.dapp_carousel.hidden_dapp_ids ?? []),
		...temporaryHiddenDappsIds
	]);

	const featuredAirdrop: RewardCampaignDescription | undefined = rewardCampaigns.find(
		({ id }) => id === FEATURED_REWARD_CAROUSEL_SLIDE_ID
	);

	let featureAirdropSlide = $derived(
		nonNullish(featuredAirdrop)
			? ({
					id: featuredAirdrop.id,
					carousel: {
						text: replaceOisyPlaceholders($i18n.rewards.text.carousel_slide_title),
						callToAction: $i18n.rewards.text.carousel_slide_cta
					},
					logo: featuredAirdrop.logo,
					name: featuredAirdrop.title
				} as CarouselSlideOisyDappDescription)
			: undefined
	);

	/*
	 TODO: rename and adjust DappsCarousel for different data sources (not only dApps descriptions).
	 1. The component now displays data from difference sources - featured airdrop, Liquidium's top rate and dApps
	 2. We need to update all the related namings to something general.
	 3. Create a single slide data type that can be used for airdrop, dApps, and all further cases.
	 4. Adjust DappsCarouselSlide accordingly.
	 */
	let carouselSlides = $derived([
		...(nonNullish(featureAirdropSlide) ? [featureAirdropSlide] : []),
		...(nonNullish(liquidiumTopRateSlide) ? [liquidiumTopRateSlide] : []),
		...dAppDescriptions
	]);

	let dappsCarouselSlides = $derived(
		filterCarouselDapps({ dAppDescriptions: carouselSlides, hiddenDappsIds })
	);

	let carousel = $state<Carousel>();

	// A later Liquidium answer can take the card's pool out of the top rates, e.g. once it knows the
	// user's borrows, or drop its rate below the card's minimum. The card then leaves the carousel the
	// way a closed card does, but is not hidden for good.
	$effect(() => {
		if (
			isNullish(liquidiumTopRate) ||
			$earningTopRates.some(
				(topRate) => topRate.id === liquidiumTopRate?.id && isCardTopRate(topRate)
			)
		) {
			return;
		}

		untrack(() => {
			const idx = dappsCarouselSlides.findIndex(
				({ id }) => id === LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID
			);

			liquidiumTopRate = undefined;

			if (idx !== -1) {
				carousel?.removeSlide(idx);
			}
		});
	});

	const closeSlide = async (dappId: CarouselSlideOisyDappDescription['id']) => {
		if (isNullish(carousel)) {
			return;
		}

		const idx = dappsCarouselSlides.findIndex(({ id }) => id === dappId);

		temporaryHiddenDappsIds = [...temporaryHiddenDappsIds, dappId];
		hiddenDappsIds = [...hiddenDappsIds, dappId];

		// All the slides, not only the dApps: a card left out here would lose its element while the
		// carousel keeps showing its (then empty) place.
		dappsCarouselSlides = filterCarouselDapps({ dAppDescriptions: carouselSlides, hiddenDappsIds });

		if (idx !== -1) {
			carousel.removeSlide(idx);
		}

		if (isNullish($authIdentity)) {
			return;
		}

		if (isNullish($userProfileStore)) {
			return;
		}

		await addUserHiddenDappId({
			dappId,
			identity: $authIdentity,
			currentUserVersion: $userProfileVersion
		});

		emit({ message: 'oisyRefreshUserProfile' });
	};
</script>

{#if $userProfileLoaded && liquidiumTopRateTaken && nonNullish(dappsCarouselSlides) && dappsCarouselSlides.length > 0}
	<div class={wrapperStyleClass ?? ''}>
		<!-- To align controls section with slide text - 100% - logo width (4rem) - margin logo-text (1rem) -->
		<Carousel
			bind:this={carousel}
			controlsWidthStyleClass="w-[calc(100%-5rem)]"
			styleClass={`w-full ${styleClass ?? ''}`}
		>
			{#each dappsCarouselSlides as dappsCarouselSlide (dappsCarouselSlide.id)}
				<DappsCarouselSlide
					airdrop={nonNullish(featuredAirdrop) && featuredAirdrop.id === dappsCarouselSlide.id
						? featuredAirdrop
						: undefined}
					{dappsCarouselSlide}
					onCloseCarouselSlide={closeSlide}
					onOpen={dappsCarouselSlide.id === LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID
						? () => liquidiumTopRate?.action() ?? Promise.resolve()
						: undefined}
				/>
			{/each}
		</Carousel>
	</div>
{/if}
