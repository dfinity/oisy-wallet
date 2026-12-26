import { btcUnverifiedBalancesStore } from '$btc/stores/btc-unverified-balances.store';
import Balance from '$lib/components/hero/Balance.svelte';
import { AMOUNT_DATA, BTC_UNVERIFIED_BALANCE_INFO } from '$lib/constants/test-ids.constants';
import * as settingsDerived from '$lib/derived/settings.derived';
import { HERO_CONTEXT_KEY, initHeroContext, type HeroContext } from '$lib/stores/hero.store';
import type { TokenUi } from '$lib/types/token-ui';
import * as deviceUtils from '$lib/utils/device.utils';
import * as privacyUtils from '$lib/utils/privacy.utils';
import en from '$tests/mocks/i18n.mock';
import { mockValidToken } from '$tests/mocks/tokens.mock';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { readable } from 'svelte/store';

describe('Balance', () => {
	let mockHeroContext: HeroContext;

	const mockToken: TokenUi = {
		...mockValidToken,
		balance: 123_456_789n,
		usdBalance: 1.23
	};

	const renderComponent = (token: TokenUi = mockToken) =>
		render(Balance, {
			props: { token },
			context: new Map([[HERO_CONTEXT_KEY, mockHeroContext]])
		});

	const mockPrivacyMode = (enabled: boolean) =>
		vi.spyOn(settingsDerived, 'isPrivacyMode', 'get').mockReturnValue(readable(enabled));

	beforeEach(() => {
		vi.restoreAllMocks();

		mockHeroContext = initHeroContext();
		mockHeroContext.loading.set(false);

		mockPrivacyMode(false);

		vi.spyOn(deviceUtils, 'isDesktop').mockReturnValue(true);
	});

	it('should show a pointer on the amount and keep it selectable', () => {
		const { getByTestId } = renderComponent();

		const amount = getByTestId(AMOUNT_DATA);

		expect(amount).toHaveClass('cursor-pointer');
		expect(amount).not.toHaveClass('select-none');
	});

	describe('privacy mode toggle', () => {
		it('should toggle privacy mode on when double-clicking the amount', async () => {
			const setPrivacyModeSpy = vi
				.spyOn(privacyUtils, 'setPrivacyMode')
				.mockImplementation(() => undefined);

			const { getByTestId } = renderComponent();

			await fireEvent.dblClick(getByTestId(AMOUNT_DATA));

			expect(setPrivacyModeSpy).toHaveBeenCalledExactlyOnceWith({
				enabled: true,
				withToast: true,
				source: 'Hero - Double click on the Balance amount'
			});
		});

		it('should toggle privacy mode off when double-clicking the hidden amount', async () => {
			mockPrivacyMode(true);

			const setPrivacyModeSpy = vi
				.spyOn(privacyUtils, 'setPrivacyMode')
				.mockImplementation(() => undefined);

			const { getByTestId } = renderComponent();

			await fireEvent.dblClick(getByTestId(AMOUNT_DATA));

			expect(setPrivacyModeSpy).toHaveBeenCalledExactlyOnceWith({
				enabled: false,
				withToast: true,
				source: 'Hero - Double click on the Balance amount'
			});
		});

		it('should toggle privacy mode when double-clicking the amount while the balance is loading', async () => {
			mockHeroContext.loading.set(true);

			const setPrivacyModeSpy = vi
				.spyOn(privacyUtils, 'setPrivacyMode')
				.mockImplementation(() => undefined);

			const { getByTestId } = renderComponent({ ...mockToken, balance: undefined });

			await fireEvent.dblClick(getByTestId(AMOUNT_DATA));

			expect(setPrivacyModeSpy).toHaveBeenCalledExactlyOnceWith({
				enabled: true,
				withToast: true,
				source: 'Hero - Double click on the Balance amount'
			});
		});

		it('should toggle privacy mode when double-clicking the subtitle', async () => {
			const setPrivacyModeSpy = vi
				.spyOn(privacyUtils, 'setPrivacyMode')
				.mockImplementation(() => undefined);

			const { getByRole } = renderComponent();

			await fireEvent.dblClick(getByRole('button', { name: en.hero.alt.toggle_privacy_mode }));

			expect(setPrivacyModeSpy).toHaveBeenCalledExactlyOnceWith({
				enabled: true,
				withToast: true,
				source: 'Hero - Double click on the Balance'
			});
		});

		describe('on mobile', () => {
			beforeEach(() => {
				vi.spyOn(deviceUtils, 'isDesktop').mockReturnValue(false);
			});

			it('should toggle privacy mode without a toast when double-clicking the amount', async () => {
				const setPrivacyModeSpy = vi
					.spyOn(privacyUtils, 'setPrivacyMode')
					.mockImplementation(() => undefined);

				const { getByTestId } = renderComponent();

				await fireEvent.dblClick(getByTestId(AMOUNT_DATA));

				expect(setPrivacyModeSpy).toHaveBeenCalledExactlyOnceWith({
					enabled: true,
					withToast: false,
					source: 'Hero - Double click on the Balance amount'
				});
			});

			it('should toggle privacy mode without a toast when double-clicking the subtitle', async () => {
				const setPrivacyModeSpy = vi
					.spyOn(privacyUtils, 'setPrivacyMode')
					.mockImplementation(() => undefined);

				const { getByRole } = renderComponent();

				await fireEvent.dblClick(getByRole('button', { name: en.hero.alt.toggle_privacy_mode }));

				expect(setPrivacyModeSpy).toHaveBeenCalledExactlyOnceWith({
					enabled: true,
					withToast: false,
					source: 'Hero - Double click on the Balance'
				});
			});
		});
	});

	describe('unverified balance', () => {
		afterEach(() => {
			btcUnverifiedBalancesStore.reset(mockToken.id);
		});

		it('should show no info button while the balance is verified', () => {
			const { queryByTestId } = renderComponent();

			expect(queryByTestId(BTC_UNVERIFIED_BALANCE_INFO)).not.toBeInTheDocument();
		});

		it('should show the info button beside the amount while the balance is unverified', () => {
			btcUnverifiedBalancesStore.set({ tokenId: mockToken.id, unverified: true });

			const { getByTestId } = renderComponent();

			const info = getByTestId(BTC_UNVERIFIED_BALANCE_INFO);

			expect(info).toBeInTheDocument();
			expect(getByTestId(AMOUNT_DATA)).not.toContainElement(info);
		});

		it('should hide the info button once the balance is verified again', async () => {
			btcUnverifiedBalancesStore.set({ tokenId: mockToken.id, unverified: true });

			const { queryByTestId } = renderComponent();

			btcUnverifiedBalancesStore.set({ tokenId: mockToken.id, unverified: false });

			await waitFor(() =>
				expect(queryByTestId(BTC_UNVERIFIED_BALANCE_INFO)).not.toBeInTheDocument()
			);
		});

		it('should leave the privacy mode as it is when the info button is double-clicked', async () => {
			btcUnverifiedBalancesStore.set({ tokenId: mockToken.id, unverified: true });

			const setPrivacyModeSpy = vi
				.spyOn(privacyUtils, 'setPrivacyMode')
				.mockImplementation(() => undefined);

			const { getByTestId } = renderComponent();

			await fireEvent.dblClick(getByTestId(BTC_UNVERIFIED_BALANCE_INFO));

			expect(setPrivacyModeSpy).not.toHaveBeenCalled();
		});
	});
});
