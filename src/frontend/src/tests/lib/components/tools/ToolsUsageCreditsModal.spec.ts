import { OWN_CYCLES_SIGNER_APPROVAL } from '$lib/canisters/signer.constants';
import ToolsUsageCreditsModal from '$lib/components/tools/ToolsUsageCreditsModal.svelte';
import { ZERO } from '$lib/constants/app.constants';
import {
	CONVERT_AMOUNT_EXCHANGE_VALUE,
	MAX_BUTTON,
	TOKEN_INPUT_CURRENCY_TOKEN,
	TOOLS_USAGE_CREDITS_MODAL,
	TOOLS_USAGE_CREDITS_REVIEW_BUTTON,
	TOOLS_USAGE_CREDITS_SET_BUTTON
} from '$lib/constants/test-ids.constants';
import * as exchangeDerived from '$lib/derived/exchange.derived';
import * as ownCyclesServices from '$lib/services/own-cycles.services';
import { modalStore } from '$lib/stores/modal.store';
import * as toastsStore from '$lib/stores/toasts.store';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockTcyclesToken } from '$tests/mocks/cycles-mint.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { assertNonNullish } from '@dfinity/utils';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { get, readable } from 'svelte/store';

describe('ToolsUsageCreditsModal', () => {
	// A reserve of 1 TCYCLES, 2 TCYCLES in the ICP Cycles balance, the signer already approved; the
	// ledger fee is 0.0001 TCYCLES.
	const ownCycles = {
		reserve: 1_000_000_000_000n,
		balance: 2_000_000_000_000n,
		approved: OWN_CYCLES_SIGNER_APPROVAL
	};

	// Before the first reserve: nothing in it, and no approval yet.
	const firstTime = { reserve: ZERO, balance: 2_000_000_000_000n, approved: ZERO };

	const fee = 100_000_000n;

	const modalId = Symbol();

	const props = { token: mockTcyclesToken, ownCycles, onError: vi.fn() };

	const amountInput = (container: HTMLElement): HTMLInputElement => {
		const input: HTMLInputElement | null = container.querySelector(
			`input[data-tid="${TOKEN_INPUT_CURRENCY_TOKEN}"]`
		);

		assertNonNullish(input);

		return input;
	};

	const enterAmount = async ({ container, value }: { container: HTMLElement; value: string }) =>
		await fireEvent.input(amountInput(container), { target: { value } });

	const review = async ({ value, own = ownCycles }: { value: string; own?: typeof ownCycles }) => {
		const result = render(ToolsUsageCreditsModal, { props: { ...props, ownCycles: own } });

		await waitFor(() => {
			expect(amountInput(result.container)).toBeInTheDocument();
		});

		await enterAmount({ container: result.container, value });
		await fireEvent.click(result.getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON));

		await waitFor(() => {
			expect(result.getByTestId(TOOLS_USAGE_CREDITS_SET_BUTTON)).toBeInTheDocument();
		});

		return result;
	};

	beforeEach(() => {
		vi.clearAllMocks();

		mockAuthStore();
		modalStore.openUsageCreditsAdd(modalId);

		vi.spyOn(ownCyclesServices, 'setReserve').mockImplementation(({ reserve }) =>
			Promise.resolve(reserve)
		);
	});

	it('starts at the reserve, with Review disabled until it changes', async () => {
		const { container, getByTestId } = render(ToolsUsageCreditsModal, { props });

		const modal = getByTestId(TOOLS_USAGE_CREDITS_MODAL);

		expect(modal).toHaveTextContent(en.usage_credits.text.add_title);
		expect(modal).toHaveTextContent(en.usage_credits.text.add_description);

		await waitFor(() => {
			expect(amountInput(container).value).toBe('1');
		});

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeDisabled();

		await enterAmount({ container, value: '1.5' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeEnabled();
	});

	it('opens empty with an empty reserve', async () => {
		const { container } = render(ToolsUsageCreditsModal, {
			props: { ...props, ownCycles: firstTime }
		});

		await waitFor(() => {
			expect(amountInput(container).value).toBe('');
		});
	});

	it('shows the current reserve and the fee, with their fiat values', () => {
		vi.spyOn(exchangeDerived, 'exchanges', 'get').mockReturnValue(
			readable({ [mockTcyclesToken.id]: { usd: 1.4 } })
		);

		const { getByTestId, getAllByTestId } = render(ToolsUsageCreditsModal, { props });

		const modal = getByTestId(TOOLS_USAGE_CREDITS_MODAL);

		expect(modal).toHaveTextContent(`${en.usage_credits.text.own_credits_after} 1 TCYCLES`);
		expect(modal).toHaveTextContent(`${en.fee.text.fee} 0.0001 TCYCLES`);
		expect(
			getAllByTestId(CONVERT_AMOUNT_EXCHANGE_VALUE).map(({ textContent }) => textContent?.trim())
		).toEqual(['~$1.40', '< $0.01']);
	});

	it('lets through a reserve that leaves the fee in the balance', async () => {
		const { container, getByTestId } = render(ToolsUsageCreditsModal, { props });

		await enterAmount({ container, value: '2.9999' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeEnabled();
	});

	it('refuses a reserve that leaves nothing in the balance for the fee', async () => {
		const { container, getByTestId, findByText } = render(ToolsUsageCreditsModal, { props });

		await enterAmount({ container, value: '3' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeDisabled();
		await expect(
			findByText(en.fee.assertion.insufficient_funds_for_fee)
		).resolves.toBeInTheDocument();
	});

	it('refuses a reserve above the reserve and the balance together', async () => {
		const { container, getByTestId, findByText } = render(ToolsUsageCreditsModal, { props });

		await enterAmount({ container, value: '3.5' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeDisabled();
		await expect(findByText(en.send.assertion.insufficient_funds)).resolves.toBeInTheDocument();
	});

	it('lets through a withdrawal, which needs nothing from the balance', async () => {
		const { container, getByTestId } = render(ToolsUsageCreditsModal, {
			props: { ...props, ownCycles: { ...ownCycles, balance: ZERO } }
		});

		await enterAmount({ container, value: '0.4' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeEnabled();
	});

	// Before the signer's approval, the approval's fee moves in with the new reserve, so a cut of less
	// than a fee still takes cycles from the balance.
	it('refuses a cut of less than a fee before the approval when the balance can’t pay it', async () => {
		const { container, getByTestId, findByText } = render(ToolsUsageCreditsModal, {
			props: { ...props, ownCycles: { ...ownCycles, balance: ZERO, approved: ZERO } }
		});

		await enterAmount({ container, value: '0.99995' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeDisabled();
		await expect(
			findByText(en.fee.assertion.insufficient_funds_for_fee)
		).resolves.toBeInTheDocument();

		await enterAmount({ container, value: '0.9998' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeEnabled();
	});

	// Before the approval, the approval's fee stays in the reserve, so a cut of 1.5 fees moves nothing
	// back: it only approves.
	it('counts one fee for a cut of 1.5 fees before the approval', async () => {
		const { container, getByTestId } = render(ToolsUsageCreditsModal, {
			props: { ...props, ownCycles: { ...ownCycles, approved: ZERO } }
		});

		await enterAmount({ container, value: '0.99985' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_MODAL)).toHaveTextContent(
			`${en.fee.text.fee} 0.0001 TCYCLES`
		);
	});

	describe('Max', () => {
		const clickMax = async (own: typeof ownCycles) => {
			const result = render(ToolsUsageCreditsModal, { props: { ...props, ownCycles: own } });

			await waitFor(() => {
				expect(amountInput(result.container)).toBeInTheDocument();
			});

			await fireEvent.click(result.getByTestId(MAX_BUTTON));

			return result;
		};

		it('fills the reserve with the whole balance, less the fee', async () => {
			const { container } = await clickMax(ownCycles);

			await waitFor(() => {
				expect(amountInput(container).value).toBe('2.9999');
			});
		});

		it('the first time, also leaves out the approval’s fee', async () => {
			const { container } = await clickMax(firstTime);

			await waitFor(() => {
				expect(amountInput(container).value).toBe('1.9998');
			});
		});

		it('before the approval, with an empty balance, only takes off the approval’s fee', async () => {
			const { container } = await clickMax({ ...ownCycles, balance: ZERO, approved: ZERO });

			await waitFor(() => {
				expect(amountInput(container).value).toBe('0.9999');
			});
		});

		it('after the approval, with an empty balance, keeps the reserve', async () => {
			const { container, getByTestId } = await clickMax({ ...ownCycles, balance: ZERO });

			await waitFor(() => {
				expect(amountInput(container).value).toBe('1');
			});

			expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeDisabled();
		});
	});

	it('the first time, counts the approval’s fee too', async () => {
		const { container, getByTestId } = render(ToolsUsageCreditsModal, {
			props: { ...props, ownCycles: firstTime }
		});

		await enterAmount({ container, value: '1.9999' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeDisabled();

		await enterAmount({ container, value: '1.9998' });

		expect(getByTestId(TOOLS_USAGE_CREDITS_REVIEW_BUTTON)).toBeEnabled();
		expect(getByTestId(TOOLS_USAGE_CREDITS_MODAL)).toHaveTextContent(
			`${en.fee.text.fee} 0.0002 TCYCLES`
		);
	});

	it('reviews the current reserve, the new one and the fee, in that order', async () => {
		const { getByTestId } = await review({ value: '1.8' });

		const modal = getByTestId(TOOLS_USAGE_CREDITS_MODAL);

		const rows = [
			`${en.usage_credits.text.own_credits_after} 1 TCYCLES`,
			`${en.usage_credits.text.new_limit} 1.8 TCYCLES`,
			`${en.fee.text.fee} 0.0001 TCYCLES`
		];

		expect(modal).toHaveTextContent(en.convert.text.review);

		rows.forEach((row) => expect(modal).toHaveTextContent(row));

		const text = (modal.textContent ?? '').replace(/\s+/g, ' ');
		const positions = rows.map((row) => text.indexOf(row));

		expect(positions).toEqual([...positions].sort((x, y) => x - y));
		expect(ownCyclesServices.setReserve).not.toHaveBeenCalled();
	});

	it('goes back to the amount it reviewed', async () => {
		const { container, getByText } = await review({ value: '1.5' });

		await fireEvent.click(getByText(en.core.text.back));

		await waitFor(() => {
			expect(amountInput(container).value).toBe('1.5');
		});
	});

	it('sets the new reserve, then closes with a toast', async () => {
		const toastsShowSpy = vi.spyOn(toastsStore, 'toastsShow');

		const { getByTestId } = await review({ value: '0.5' });

		await fireEvent.click(getByTestId(TOOLS_USAGE_CREDITS_SET_BUTTON));

		expect(ownCyclesServices.setReserve).toHaveBeenCalledExactlyOnceWith({
			identity: mockIdentity,
			reserve: 500_000_000_000n,
			fee
		});

		await waitFor(() => {
			expect(get(modalStore)).toBeNull();
		});

		expect(toastsShowSpy).toHaveBeenCalledExactlyOnceWith({
			text: replacePlaceholders(en.usage_credits.text.added, {
				$amount: '0.5',
				$token: 'TCYCLES'
			}),
			level: 'success',
			duration: 4000
		});
		expect(props.onError).not.toHaveBeenCalled();
	});

	// A difference of one fee or less doesn't move.
	it('names the reserve the change leaves in the toast', async () => {
		vi.spyOn(ownCyclesServices, 'setReserve').mockResolvedValue(50_000_000n);
		const toastsShowSpy = vi.spyOn(toastsStore, 'toastsShow');

		const { getByTestId } = await review({ value: '0' });

		await fireEvent.click(getByTestId(TOOLS_USAGE_CREDITS_SET_BUTTON));

		await waitFor(() => {
			expect(toastsShowSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					text: replacePlaceholders(en.usage_credits.text.added, {
						$amount: '0.00005',
						$token: 'TCYCLES'
					})
				})
			);
		});
	});

	it('withdraws it all with 0', async () => {
		const { getByTestId } = await review({ value: '0' });

		await fireEvent.click(getByTestId(TOOLS_USAGE_CREDITS_SET_BUTTON));

		expect(ownCyclesServices.setReserve).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ reserve: ZERO })
		);
	});

	it('stays on the review on an error and has the card read the values again', async () => {
		const err = new Error('Insufficient funds');
		const toastsErrorSpy = vi.spyOn(toastsStore, 'toastsError');

		vi.spyOn(ownCyclesServices, 'setReserve').mockRejectedValue(err);

		const { getByTestId } = await review({ value: '0.5' });

		await fireEvent.click(getByTestId(TOOLS_USAGE_CREDITS_SET_BUTTON));

		await waitFor(() => {
			expect(props.onError).toHaveBeenCalledOnce();
		});

		expect(toastsErrorSpy).toHaveBeenCalledExactlyOnceWith({
			msg: { text: en.usage_credits.error.add },
			err
		});
		expect(get(modalStore)?.id).toBe(modalId);
		expect(getByTestId(TOOLS_USAGE_CREDITS_SET_BUTTON)).toBeEnabled();
	});
});
