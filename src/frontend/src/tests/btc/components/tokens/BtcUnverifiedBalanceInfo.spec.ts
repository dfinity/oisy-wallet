import BtcUnverifiedBalanceInfo from '$btc/components/tokens/BtcUnverifiedBalanceInfo.svelte';
import {
	BTC_UNVERIFIED_BALANCE_INFO,
	BTC_UNVERIFIED_BALANCE_INFO_DIALOG
} from '$lib/constants/test-ids.constants';
import { screensStore } from '$lib/stores/screens.store';
import en from '$tests/mocks/i18n.mock';
import { fireEvent, render, waitFor } from '@testing-library/svelte';

describe('BtcUnverifiedBalanceInfo', () => {
	const {
		tokens: {
			balance: {
				info: { unverified_title: title, unverified_description: description }
			}
		}
	} = en;

	it('should render an info button named by the title, closed', () => {
		const { getByTestId, queryByText } = render(BtcUnverifiedBalanceInfo);

		const button = getByTestId(BTC_UNVERIFIED_BALANCE_INFO);

		expect(button).toHaveAccessibleName(title);
		expect(button).toHaveAttribute('aria-haspopup', 'dialog');
		expect(button).toHaveAttribute('aria-expanded', 'false');
		expect(queryByText(description)).not.toBeInTheDocument();
	});

	it('should open a popover with the title and the text on large screens', async () => {
		screensStore.set('lg');

		const { getByTestId, queryByTestId } = render(BtcUnverifiedBalanceInfo);

		await fireEvent.click(getByTestId(BTC_UNVERIFIED_BALANCE_INFO));

		await waitFor(() => {
			const popover = queryByTestId('popover-content');

			expect(popover).toHaveTextContent(title);
			expect(popover).toHaveTextContent(description);
			expect(queryByTestId('bottom-sheet')).not.toBeInTheDocument();
		});

		expect(getByTestId(BTC_UNVERIFIED_BALANCE_INFO)).toHaveAttribute('aria-expanded', 'true');
	});

	// The token row's end column does not wrap, and the popover and the sheet render inside it.
	it.each(['lg', 'xs'] as const)(
		'should let the text wrap inside a row that does not, on %s screens',
		async (screen) => {
			screensStore.set(screen);

			const { getByTestId, queryByTestId } = render(BtcUnverifiedBalanceInfo);

			await fireEvent.click(getByTestId(BTC_UNVERIFIED_BALANCE_INFO));

			await waitFor(() => {
				const dialog = queryByTestId(screen === 'lg' ? 'popover-content' : 'bottom-sheet');

				expect(dialog).toBeInTheDocument();
				expect(dialog?.closest(`[data-tid="${BTC_UNVERIFIED_BALANCE_INFO_DIALOG}"]`)).toHaveClass(
					'text-wrap',
					'text-primary'
				);
			});
		}
	);

	it('should open a bottom sheet with the title and the text on small screens', async () => {
		screensStore.set('xs');

		const { getByTestId, queryByTestId } = render(BtcUnverifiedBalanceInfo);

		await fireEvent.click(getByTestId(BTC_UNVERIFIED_BALANCE_INFO));

		await waitFor(() => {
			const sheet = queryByTestId('bottom-sheet');

			expect(sheet).toHaveTextContent(title);
			expect(sheet).toHaveTextContent(description);
			expect(queryByTestId('popover-content')).not.toBeInTheDocument();
		});
	});
});
