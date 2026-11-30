import PrivateIcpModal from '$icp/components/private-icp/PrivateIcpModal.svelte';
import * as privateIcpServices from '$icp/services/private-icp.services';
import { privateIcpStore } from '$icp/stores/private-icp.store';
import {
	PRIVATE_ICP_BALANCE,
	PRIVATE_ICP_FORM_REVIEW_BUTTON,
	PRIVATE_ICP_MAKE_PRIVATE_BUTTON,
	PRIVATE_ICP_MOVE_OUT_BUTTON,
	PRIVATE_ICP_REVIEW,
	PRIVATE_ICP_REVIEW_CONFIRM_BUTTON,
	TOKEN_INPUT_CURRENCY_TOKEN
} from '$lib/constants/test-ids.constants';
import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
import * as privateIcpAnalytics from '$lib/services/private-icp-analytics.services';
import * as toastsStore from '$lib/stores/toasts.store';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockIdentity, mockPrincipalText } from '$tests/mocks/identity.mock';
import { mockPrivateIcpQuote, mockPrivateIcpSnapshot } from '$tests/mocks/private-icp.mock';
import { assertNonNullish } from '@dfinity/utils';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import type { MockInstance } from 'vitest';

describe('PrivateIcpModal', () => {
	let loadSpy: MockInstance;
	let quoteSpy: MockInstance;
	let makePrivateSpy: MockInstance;
	let moveOutSpy: MockInstance;
	let trackSpy: MockInstance;
	let toastsErrorSpy: MockInstance;

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
		mockAuthStore();
		privateIcpStore.set({});

		loadSpy = vi.spyOn(privateIcpServices, 'loadPrivateIcp').mockImplementation(() => {
			const snapshot = mockPrivateIcpSnapshot();
			privateIcpStore.set({ [mockPrincipalText]: snapshot });
			return Promise.resolve(snapshot);
		});
		quoteSpy = vi
			.spyOn(privateIcpServices, 'quotePrivateIcp')
			.mockResolvedValue(mockPrivateIcpQuote());
		makePrivateSpy = vi
			.spyOn(privateIcpServices, 'makeIcpPrivate')
			.mockImplementation(({ progress }) => {
				progress(ProgressStepsPrivateIcp.PROVE);
				return Promise.resolve();
			});
		moveOutSpy = vi.spyOn(privateIcpServices, 'moveIcpOutOfPrivate').mockResolvedValue();
		trackSpy = vi.spyOn(privateIcpAnalytics, 'trackPrivateIcp').mockImplementation(() => undefined);
		vi.spyOn(toastsStore, 'toastsShow').mockImplementation(() => Symbol());
		toastsErrorSpy = vi.spyOn(toastsStore, 'toastsError').mockImplementation(() => Symbol());
	});

	const toReview = async ({ action, value }: { action: string; value: string }) => {
		const result = render(PrivateIcpModal);

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_BALANCE)).toBeInTheDocument();
		});

		await fireEvent.click(result.getByTestId(action));

		const input = result.container.querySelector<HTMLInputElement>(
			`input[data-tid="${TOKEN_INPUT_CURRENCY_TOKEN}"]`
		);

		assertNonNullish(input);

		await fireEvent.input(input, { target: { value } });

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_FORM_REVIEW_BUTTON)).toBeEnabled();
		});

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_FORM_REVIEW_BUTTON));

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON)).toBeEnabled();
		});

		return result;
	};

	it('opens the private balance for the signed-in identity', async () => {
		const { getByTestId } = render(PrivateIcpModal);

		await waitFor(() => {
			expect(getByTestId(PRIVATE_ICP_BALANCE)).toHaveTextContent('2.5 ICP');
		});

		expect(loadSpy).toHaveBeenCalledWith({ identity: mockIdentity });
		expect(trackSpy).toHaveBeenCalledWith({ step: 'open' });
	});

	it('makes ICP private at the quoted fees', async () => {
		const result = await toReview({ action: PRIVATE_ICP_MAKE_PRIVATE_BUTTON, value: '1.5' });

		expect(quoteSpy).toHaveBeenCalledWith({
			identity: mockIdentity,
			kind: 'makePrivate',
			amount: 150_000_000n
		});

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

		await waitFor(() => {
			expect(makePrivateSpy).toHaveBeenCalledWith(
				expect.objectContaining({ identity: mockIdentity, amount: 150_000_000n })
			);
		});

		expect(trackSpy).toHaveBeenCalledWith({ step: 'make_private', resultStatus: 'executing' });

		await waitFor(() => {
			expect(trackSpy).toHaveBeenCalledWith({ step: 'make_private', resultStatus: 'success' });
		});
	});

	it('moves ICP out', async () => {
		const result = await toReview({ action: PRIVATE_ICP_MOVE_OUT_BUTTON, value: '1' });

		expect(quoteSpy).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 'moveOut', amount: 100_000_000n })
		);

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

		await waitFor(() => {
			expect(moveOutSpy).toHaveBeenCalledWith(
				expect.objectContaining({ identity: mockIdentity, amount: 100_000_000n })
			);
		});
	});

	it('cannot review more than the private balance to move out', async () => {
		const result = render(PrivateIcpModal);

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_BALANCE)).toBeInTheDocument();
		});

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON));

		const input = result.container.querySelector<HTMLInputElement>(
			`input[data-tid="${TOKEN_INPUT_CURRENCY_TOKEN}"]`
		);

		assertNonNullish(input);

		await fireEvent.input(input, { target: { value: '3' } });

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_FORM_REVIEW_BUTTON)).toBeDisabled();
		});
	});

	it('returns to Review with the reason when the ledger refuses', async () => {
		makePrivateSpy.mockRejectedValueOnce(
			new Error('The ledger refused making ICP private (REJECT:x). Nothing was moved.')
		);

		const result = await toReview({ action: PRIVATE_ICP_MAKE_PRIVATE_BUTTON, value: '1' });

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_REVIEW)).toBeInTheDocument();
		});

		expect(toastsErrorSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				msg: { text: expect.stringContaining('Nothing was moved.') }
			})
		);
		expect(trackSpy).toHaveBeenCalledWith({ step: 'make_private', resultStatus: 'error' });
	});

	it('cannot confirm what the quote refuses', async () => {
		quoteSpy.mockResolvedValue(
			mockPrivateIcpQuote({ possible: false, reason: 'Not enough ICP in your ICP balance.' })
		);

		const result = render(PrivateIcpModal);

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_BALANCE)).toBeInTheDocument();
		});

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON));

		const input = result.container.querySelector<HTMLInputElement>(
			`input[data-tid="${TOKEN_INPUT_CURRENCY_TOKEN}"]`
		);

		assertNonNullish(input);

		await fireEvent.input(input, { target: { value: '1' } });

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_FORM_REVIEW_BUTTON)).toBeEnabled();
		});

		await fireEvent.click(result.getByTestId(PRIVATE_ICP_FORM_REVIEW_BUTTON));

		await waitFor(() => {
			expect(result.container).toHaveTextContent('Not enough ICP in your ICP balance.');
		});

		expect(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON)).toBeDisabled();
	});

	it('shows why it could not open', async () => {
		loadSpy.mockRejectedValueOnce(new Error('directory unreachable'));

		const { container } = render(PrivateIcpModal);

		await waitFor(() => {
			expect(container).toHaveTextContent('directory unreachable');
		});
	});
});
