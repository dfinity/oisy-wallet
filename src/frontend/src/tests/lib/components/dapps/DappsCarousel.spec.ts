import type { Settings, UserProfile } from '$declarations/backend/backend.did';
import * as dapps from '$env/dapp-descriptions.env';
import * as rewards from '$env/reward-campaigns.env';
import {
	FEATURED_REWARD_CAROUSEL_SLIDE_ID,
	SPRINKLES_SEASON_1_EPISODE_6_ID
} from '$env/reward-campaigns.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import DappsCarousel from '$lib/components/dapps/DappsCarousel.svelte';
import {
	LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID,
	LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS
} from '$lib/constants/liquidium.constants';
import { CAROUSEL_CONTAINER } from '$lib/constants/test-ids.constants';
import * as earningDerived from '$lib/derived/earning.derived';
import { liquidiumStore } from '$lib/stores/liquidium.store';
import { userProfileStore } from '$lib/stores/user-profile.store';
import type { EarningTopRate } from '$lib/types/earning';
import { formatStakeApyNumber } from '$lib/utils/format.utils';
import { replaceOisyPlaceholders, replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockDappsDescriptions } from '$tests/mocks/dapps.mock';
import en from '$tests/mocks/i18n.mock';
import { mockUserProfile, mockUserSettings } from '$tests/mocks/user-profile.mock';
import { nonNullish, toNullable } from '@dfinity/utils';
import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { readable, writable } from 'svelte/store';

describe('DappsCarousel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.restoreAllMocks();

		userProfileStore.set({ profile: mockUserProfile, certified: false });

		// The carousel waits for Liquidium's rates: every case starts from a settled, empty answer.
		liquidiumStore.reset();
		liquidiumStore.setLoaded(true);
	});

	it('should render nothing if there are no dApps and no rewards', () => {
		vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue([]);
		vi.spyOn(rewards, 'rewardCampaigns', 'get').mockReturnValue([]);

		const { container } = render(DappsCarousel);

		expect(container.textContent).toBe('');
	});

	it('should render nothing if no dApps have the carousel prop and no rewards', () => {
		vi.spyOn(rewards, 'rewardCampaigns', 'get').mockReturnValue([]);
		vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue(
			mockDappsDescriptions.map((dapp) => ({ ...dapp, carousel: undefined }))
		);

		const { container } = render(DappsCarousel);

		expect(container.textContent).toBe('');
	});

	it('should render nothing if there are no dApps and the featured reward is unknown', () => {
		vi.spyOn(rewards, 'FEATURED_REWARD_CAROUSEL_SLIDE_ID', 'get').mockReturnValue(
			'test' as typeof FEATURED_REWARD_CAROUSEL_SLIDE_ID
		);
		vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue([]);

		const { container } = render(DappsCarousel);

		expect(container.textContent).toBe('');
	});

	it('should render nothing if all slides were hidden', () => {
		const settings: Settings = {
			...mockUserSettings,
			dapp: {
				...mockUserSettings.dapp,
				dapp_carousel: {
					...mockUserSettings.dapp.dapp_carousel,
					hidden_dapp_ids: [
						FEATURED_REWARD_CAROUSEL_SLIDE_ID,
						...mockDappsDescriptions.map(({ id }) => id)
					]
				}
			}
		};

		const userProfile: UserProfile = {
			...mockUserProfile,
			settings: toNullable(settings)
		};

		userProfileStore.set({ profile: userProfile, certified: false });

		const { container } = render(DappsCarousel);

		expect(container.textContent).toBe('');
	});

	it('should render nothing if the user profile is nullish', () => {
		userProfileStore.reset();

		const { container } = render(DappsCarousel);

		expect(container.textContent).toBe('');
	});

	it('should render the Carousel if the user settings are null', () => {
		const userProfile: UserProfile = {
			...mockUserProfile,
			settings: []
		};

		userProfileStore.set({ profile: userProfile, certified: false });

		const { getByTestId } = render(DappsCarousel);

		expect(getByTestId(CAROUSEL_CONTAINER)).toBeInTheDocument();
	});

	it('should render the Carousel when data exist', () => {
		const { getByTestId } = render(DappsCarousel);

		expect(getByTestId(CAROUSEL_CONTAINER)).toBeInTheDocument();
	});

	it('should keep the featured reward card when a dApp card is closed', async () => {
		vi.spyOn(rewards, 'FEATURED_REWARD_CAROUSEL_SLIDE_ID', 'get').mockReturnValue(
			SPRINKLES_SEASON_1_EPISODE_6_ID as typeof FEATURED_REWARD_CAROUSEL_SLIDE_ID
		);
		vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue(
			mockDappsDescriptions.filter(({ carousel }) => nonNullish(carousel)).slice(0, 2)
		);

		const { getAllByRole, getByText } = render(DappsCarousel);

		const closeButtons = getAllByRole('button', { name: en.core.text.close });

		expect(closeButtons).toHaveLength(3);

		// The first dApp card, right after the reward card.
		await fireEvent.click(closeButtons[1]);

		expect(getAllByRole('button', { name: en.core.text.close })).toHaveLength(2);
		expect(
			getByText(replaceOisyPlaceholders(en.rewards.text.carousel_slide_title))
		).toBeInTheDocument();
	});

	describe('Liquidium top-rate card', () => {
		const title = replacePlaceholders(en.carousel.text.liquidium_top_rate_title, {
			$apy: `${formatStakeApyNumber(6.47)}%`,
			$token: 'USDT'
		});
		const callToAction = replacePlaceholders(en.carousel.text.liquidium_top_rate_cta, {
			$token: 'USDT'
		});

		const topRate = (overrides: Partial<EarningTopRate> = {}): EarningTopRate => ({
			id: 'liquidium-pool-usdt',
			providerId: 'liquidium',
			token: USDT_TOKEN,
			symbol: 'USDT',
			networkIcons: [],
			networkNames: [],
			apy: 6.47,
			earningPotentialUsd: 0,
			hasPosition: false,
			tokenIds: [],
			action: vi.fn().mockResolvedValue(undefined),
			...overrides
		});

		const mockTopRates = (topRates: EarningTopRate[]) =>
			vi.spyOn(earningDerived, 'earningTopRates', 'get').mockReturnValue(readable(topRates));

		beforeEach(() => {
			vi.spyOn(rewards, 'rewardCampaigns', 'get').mockReturnValue([]);
			vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue([]);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("shows Liquidium's best top rate", () => {
			mockTopRates([topRate()]);

			const { getByText } = render(DappsCarousel);

			expect(getByText(title)).toBeInTheDocument();
		});

		it('takes only a Liquidium top rate', () => {
			mockTopRates([topRate({ id: 'harvest-autopilot-0x0d87', providerId: 'harvest-autopilot' })]);

			const { container } = render(DappsCarousel);

			expect(container.textContent).toBe('');
		});

		it('shows a top rate of 3%', () => {
			mockTopRates([topRate({ apy: 3 })]);

			const { getByText } = render(DappsCarousel);

			expect(
				getByText(
					replacePlaceholders(en.carousel.text.liquidium_top_rate_title, {
						$apy: `${formatStakeApyNumber(3)}%`,
						$token: 'USDT'
					})
				)
			).toBeInTheDocument();
		});

		it('takes no top rate below 3%', () => {
			mockTopRates([topRate({ apy: 2.99 })]);

			const { container } = render(DappsCarousel);

			expect(container.textContent).toBe('');
		});

		it("waits for Liquidium's rates before it shows", async () => {
			mockTopRates([topRate()]);
			liquidiumStore.setLoaded(false);

			const { container, findByText } = render(DappsCarousel);

			expect(container.textContent).toBe('');

			liquidiumStore.setLoaded(true);

			await expect(findByText(title)).resolves.toBeInTheDocument();
		});

		it('shows without the Liquidium card when Liquidium is too slow to answer', async () => {
			vi.useFakeTimers();
			mockTopRates([topRate()]);
			vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue(
				mockDappsDescriptions.filter(({ carousel }) => nonNullish(carousel)).slice(0, 1)
			);
			liquidiumStore.setLoaded(false);

			const { container, getByTestId, queryByText } = render(DappsCarousel);

			await vi.advanceTimersByTimeAsync(LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS - 1);

			expect(container.textContent).toBe('');

			await vi.advanceTimersByTimeAsync(1);

			expect(getByTestId(CAROUSEL_CONTAINER)).toBeInTheDocument();
			expect(queryByText(title)).not.toBeInTheDocument();

			liquidiumStore.setLoaded(true);
			await tick();

			expect(queryByText(title)).not.toBeInTheDocument();
		});

		it("starts waiting for Liquidium's rates only once the user's profile has loaded", async () => {
			vi.useFakeTimers();
			mockTopRates([topRate()]);
			userProfileStore.reset();
			liquidiumStore.setLoaded(false);

			const { getByText } = render(DappsCarousel);

			await vi.advanceTimersByTimeAsync(LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS);

			userProfileStore.set({ profile: mockUserProfile, certified: false });
			await vi.advanceTimersByTimeAsync(LIQUIDIUM_TOP_RATE_CAROUSEL_WAIT_MILLIS - 1);

			liquidiumStore.setLoaded(true);
			await tick();

			expect(getByText(title)).toBeInTheDocument();
		});

		it('opens the Liquidium page from a button named by its text', async () => {
			const action = vi.fn().mockResolvedValue(undefined);
			mockTopRates([topRate({ action })]);

			const { getByRole } = render(DappsCarousel);

			await fireEvent.click(getByRole('button', { name: callToAction }));

			expect(action).toHaveBeenCalledOnce();
		});

		it('leaves when its pool stops being a top rate, e.g. once the borrows are known', async () => {
			const topRates = writable([topRate()]);
			vi.spyOn(earningDerived, 'earningTopRates', 'get').mockReturnValue(topRates);
			vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue(
				mockDappsDescriptions.filter(({ carousel }) => nonNullish(carousel)).slice(0, 1)
			);

			const { getAllByRole, getByText, queryByText } = render(DappsCarousel);

			expect(getByText(title)).toBeInTheDocument();
			expect(getAllByRole('button', { name: en.core.text.close })).toHaveLength(2);

			topRates.set([]);
			await tick();

			expect(queryByText(title)).not.toBeInTheDocument();
			expect(getAllByRole('button', { name: en.core.text.close })).toHaveLength(1);
		});

		it('leaves when its rate drops below 3%', async () => {
			const topRates = writable([topRate()]);
			vi.spyOn(earningDerived, 'earningTopRates', 'get').mockReturnValue(topRates);
			vi.spyOn(dapps, 'dAppDescriptions', 'get').mockReturnValue(
				mockDappsDescriptions.filter(({ carousel }) => nonNullish(carousel)).slice(0, 1)
			);

			const { getByText, queryByText } = render(DappsCarousel);

			expect(getByText(title)).toBeInTheDocument();

			topRates.set([topRate({ apy: 2.99 })]);
			await tick();

			expect(queryByText(title)).not.toBeInTheDocument();
		});

		it('stays hidden once closed', () => {
			mockTopRates([topRate()]);

			const settings: Settings = {
				...mockUserSettings,
				dapp: {
					...mockUserSettings.dapp,
					dapp_carousel: {
						...mockUserSettings.dapp.dapp_carousel,
						hidden_dapp_ids: [LIQUIDIUM_TOP_RATE_CAROUSEL_SLIDE_ID]
					}
				}
			};

			userProfileStore.set({
				profile: { ...mockUserProfile, settings: toNullable(settings) },
				certified: false
			});

			const { container } = render(DappsCarousel);

			expect(container.textContent).toBe('');
		});
	});
});
