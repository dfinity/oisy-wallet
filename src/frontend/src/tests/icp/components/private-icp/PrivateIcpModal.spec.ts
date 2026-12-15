import PrivateIcpModal from '$icp/components/private-icp/PrivateIcpModal.svelte';
import * as privateIcpServices from '$icp/services/private-icp.services';
import { privateIcpStore } from '$icp/stores/private-icp.store';
import { ZERO } from '$lib/constants/app.constants';
import {
	PRIVATE_ICP_BALANCE,
	PRIVATE_ICP_CLAIM_BUTTON,
	PRIVATE_ICP_FORM_REVIEW_BUTTON,
	PRIVATE_ICP_MAKE_PRIVATE_BUTTON,
	PRIVATE_ICP_MOVE_OUT_BUTTON,
	PRIVATE_ICP_RECIPIENT_INPUT,
	PRIVATE_ICP_REVIEW,
	PRIVATE_ICP_REVIEW_BACK_BUTTON,
	PRIVATE_ICP_REVIEW_CONFIRM_BUTTON,
	PRIVATE_ICP_SEND_BUTTON,
	PRIVATE_ICP_TAKE_BACK_BUTTON,
	TOKEN_INPUT_CURRENCY_TOKEN
} from '$lib/constants/test-ids.constants';
import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
import * as privateIcpAnalytics from '$lib/services/private-icp-analytics.services';
import * as toastsStore from '$lib/stores/toasts.store';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import en from '$tests/mocks/i18n.mock';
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
	let sendSpy: MockInstance;
	let toastsShowSpy: MockInstance;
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
		sendSpy = vi
			.spyOn(privateIcpServices, 'sendIcpPrivately')
			.mockResolvedValue({ claimable: false, reference: '48213-0-7' });
		trackSpy = vi.spyOn(privateIcpAnalytics, 'trackPrivateIcp').mockImplementation(() => undefined);
		toastsShowSpy = vi.spyOn(toastsStore, 'toastsShow').mockImplementation(() => Symbol());
		toastsErrorSpy = vi.spyOn(toastsStore, 'toastsError').mockImplementation(() => Symbol());
	});

	const recipient = 'fnpyv-uis4m-k44er-rkmzg-geafl-jpurz-55cq2-vcdkm-q66js-taqiz-pqe';

	const toReview = async ({
		action,
		value,
		to
	}: {
		action: string;
		value: string;
		to?: string;
	}) => {
		const result = render(PrivateIcpModal);

		await waitFor(() => {
			expect(result.getByTestId(PRIVATE_ICP_BALANCE)).toBeInTheDocument();
		});

		await fireEvent.click(result.getByTestId(action));

		if (to !== undefined) {
			await fireEvent.input(result.getByTestId(PRIVATE_ICP_RECIPIENT_INPUT), {
				target: { value: to }
			});
		}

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

	describe('send privately', () => {
		it('pays the recipient at the quoted fees, with the payment reference', async () => {
			const result = await toReview({
				action: PRIVATE_ICP_SEND_BUTTON,
				value: '0.5',
				to: recipient
			});

			expect(quoteSpy).toHaveBeenCalledWith({
				identity: mockIdentity,
				kind: 'send',
				amount: 50_000_000n,
				to: recipient
			});

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(sendSpy).toHaveBeenCalledWith(
					expect.objectContaining({ identity: mockIdentity, to: recipient, amount: 50_000_000n })
				);
			});
			await waitFor(() => {
				expect(toastsShowSpy).toHaveBeenCalledWith(
					expect.objectContaining({ text: expect.stringContaining('48213-0-7') })
				);
			});
		});

		it('says when the payment went as a claimable payment', async () => {
			sendSpy.mockResolvedValue({ claimable: true, reference: '6-1-9' });
			quoteSpy.mockResolvedValue(mockPrivateIcpQuote({ claimable: true }));

			const result = await toReview({
				action: PRIVATE_ICP_SEND_BUTTON,
				value: '0.5',
				to: recipient
			});

			expect(result.container).toHaveTextContent(en.private_icp.text.claimable_note);

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(toastsShowSpy).toHaveBeenCalledWith(
					expect.objectContaining({ text: expect.stringContaining('claimable payment') })
				);
			});
		});

		it('never tracks a private send, whether it succeeds or fails', async () => {
			const ok = await toReview({ action: PRIVATE_ICP_SEND_BUTTON, value: '0.5', to: recipient });

			await fireEvent.click(ok.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(sendSpy).toHaveBeenCalledOnce();
			});

			ok.unmount();
			sendSpy.mockRejectedValueOnce(new Error('Nothing was moved.'));

			const failed = await toReview({
				action: PRIVATE_ICP_SEND_BUTTON,
				value: '0.5',
				to: recipient
			});

			await fireEvent.click(failed.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(failed.getByTestId(PRIVATE_ICP_REVIEW)).toBeInTheDocument();
			});

			expect(trackSpy.mock.calls.map(([params]) => params)).toEqual([
				{ step: 'open' },
				{ step: 'open' }
			]);
		});

		it('cannot review without a valid recipient', async () => {
			const result = render(PrivateIcpModal);

			await waitFor(() => {
				expect(result.getByTestId(PRIVATE_ICP_BALANCE)).toBeInTheDocument();
			});

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_SEND_BUTTON));

			const input = result.container.querySelector<HTMLInputElement>(
				`input[data-tid="${TOKEN_INPUT_CURRENCY_TOKEN}"]`
			);

			assertNonNullish(input);

			await fireEvent.input(input, { target: { value: '0.5' } });
			await fireEvent.input(result.getByTestId(PRIVATE_ICP_RECIPIENT_INPUT), {
				target: { value: '2vxsx-fae' }
			});

			await waitFor(() => {
				expect(result.container).toHaveTextContent('Enter a valid principal.');
			});

			expect(result.getByTestId(PRIVATE_ICP_FORM_REVIEW_BUTTON)).toBeDisabled();
		});
	});

	describe('claim and take back', () => {
		let paymentQuoteSpy: MockInstance;
		let claimSpy: MockInstance;
		let takeBackSpy: MockInstance;

		// Amounts as the engine reports them: what arrives, net of the 0.1 ICP fee.
		const incoming = { id: 'otk-in', amountE8s: 40_000_000n, reference: '7-2-1', receivedAt: 1 };
		const pendingSent = { id: 'otk-out', to: recipient, amountE8s: 30_000_000n };

		beforeEach(() => {
			loadSpy.mockImplementation(() => {
				const snapshot = mockPrivateIcpSnapshot({
					incoming: [incoming],
					pendingSent: [pendingSent]
				});
				privateIcpStore.set({ [mockPrincipalText]: snapshot });
				return Promise.resolve(snapshot);
			});
			paymentQuoteSpy = vi.spyOn(privateIcpServices, 'quotePrivateIcpPayment').mockResolvedValue(
				mockPrivateIcpQuote({
					privateFeesE8s: 10_000_000n,
					publicFeesE8s: ZERO,
					steps: ['prove', 'submit', 'confirm']
				})
			);
			claimSpy = vi.spyOn(privateIcpServices, 'claimPrivateIcpPayment').mockResolvedValue();
			takeBackSpy = vi.spyOn(privateIcpServices, 'takeBackPrivateIcpPayment').mockResolvedValue();
		});

		const toPaymentReview = async (button: string) => {
			const result = render(PrivateIcpModal);

			await waitFor(() => {
				expect(result.getByTestId(button)).toBeInTheDocument();
			});

			await fireEvent.click(result.getByTestId(button));

			await waitFor(() => {
				expect(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON)).toBeEnabled();
			});

			return result;
		};

		it('claims a payment to the user, less the fee shown on Review', async () => {
			const result = await toPaymentReview(PRIVATE_ICP_CLAIM_BUTTON);

			expect(paymentQuoteSpy).toHaveBeenCalledWith({ identity: mockIdentity });
			expect(quoteSpy).not.toHaveBeenCalled();

			const review = result.getByTestId(PRIVATE_ICP_REVIEW);

			expect(review).toHaveTextContent(`${en.private_icp.text.payment} 0.5 ICP`);
			expect(review).toHaveTextContent(`${en.private_icp.text.private_fees} 0.1 ICP`);
			expect(review).toHaveTextContent(`${en.private_icp.text.you_receive} 0.4 ICP`);

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(claimSpy).toHaveBeenCalledWith(
					expect.objectContaining({ identity: mockIdentity, paymentId: 'otk-in' })
				);
			});
			await waitFor(() => {
				expect(toastsShowSpy).toHaveBeenCalledWith(
					expect.objectContaining({ text: '0.4 ICP is now in your private balance.' })
				);
			});

			expect(takeBackSpy).not.toHaveBeenCalled();
		});

		it('takes back an unclaimed send', async () => {
			const result = await toPaymentReview(PRIVATE_ICP_TAKE_BACK_BUTTON);

			expect(result.getByTestId(PRIVATE_ICP_REVIEW)).toHaveTextContent(
				`${en.private_icp.text.you_receive} 0.3 ICP`
			);

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(takeBackSpy).toHaveBeenCalledWith(
					expect.objectContaining({ identity: mockIdentity, paymentId: 'otk-out' })
				);
			});
			await waitFor(() => {
				expect(toastsShowSpy).toHaveBeenCalledWith(
					expect.objectContaining({ text: '0.3 ICP is back in your private balance.' })
				);
			});

			expect(claimSpy).not.toHaveBeenCalled();
		});

		it("returns to the overview from a payment's Review", async () => {
			const result = await toPaymentReview(PRIVATE_ICP_CLAIM_BUTTON);

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_BACK_BUTTON));

			await waitFor(() => {
				expect(result.getByTestId(PRIVATE_ICP_BALANCE)).toBeInTheDocument();
			});
		});

		it('returns to Review with the reason when the ledger refuses a claim', async () => {
			claimSpy.mockRejectedValueOnce(new Error('The ledger refused the claim. Nothing was moved.'));

			const result = await toPaymentReview(PRIVATE_ICP_CLAIM_BUTTON);

			await fireEvent.click(result.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(result.getByTestId(PRIVATE_ICP_REVIEW)).toBeInTheDocument();
			});

			expect(toastsErrorSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					msg: { text: expect.stringContaining('Nothing was moved.') }
				})
			);
		});

		it('never tracks a claim or a take-back, whether it succeeds or fails', async () => {
			const claimed = await toPaymentReview(PRIVATE_ICP_CLAIM_BUTTON);

			await fireEvent.click(claimed.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(claimSpy).toHaveBeenCalledOnce();
			});

			claimed.unmount();
			takeBackSpy.mockRejectedValueOnce(new Error('Nothing was moved.'));

			const failed = await toPaymentReview(PRIVATE_ICP_TAKE_BACK_BUTTON);

			await fireEvent.click(failed.getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

			await waitFor(() => {
				expect(failed.getByTestId(PRIVATE_ICP_REVIEW)).toBeInTheDocument();
			});

			expect(takeBackSpy).toHaveBeenCalledOnce();
			expect(trackSpy.mock.calls.map(([params]) => params)).toEqual([
				{ step: 'open' },
				{ step: 'open' }
			]);
		});
	});
});
