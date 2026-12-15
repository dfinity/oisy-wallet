import PrivateIcpReview from '$icp/components/private-icp/PrivateIcpReview.svelte';
import { PRIVATE_ICP_REVIEW_CONFIRM_BUTTON } from '$lib/constants/test-ids.constants';
import en from '$tests/mocks/i18n.mock';
import { mockPrivateIcpQuote } from '$tests/mocks/private-icp.mock';
import { fireEvent, render } from '@testing-library/svelte';

describe('PrivateIcpReview', () => {
	const onBack = vi.fn();
	const onConfirm = vi.fn();
	const amount = 150_000_000n;

	it('waits for the quote before Confirm', () => {
		const { getByTestId } = render(PrivateIcpReview, { props: { amount, onBack, onConfirm } });

		expect(getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON)).toBeDisabled();
	});

	it('shows the quote’s fees and confirms', async () => {
		const { container, getByTestId } = render(PrivateIcpReview, {
			props: {
				amount,
				quote: mockPrivateIcpQuote({ publicFeesE8s: 40_000n, privateFeesE8s: 10_000_000n }),
				onBack,
				onConfirm
			}
		});

		expect(container).toHaveTextContent(en.private_icp.text.network_fees);
		expect(container).toHaveTextContent('0.0004 ICP');
		expect(container).toHaveTextContent(en.private_icp.text.private_fees);
		expect(container).toHaveTextContent('0.1 ICP');
		expect(container).toHaveTextContent('1.5 ICP');

		await fireEvent.click(getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON));

		expect(onConfirm).toHaveBeenCalledOnce();
	});

	it('shows the reason and cannot confirm what the quote refuses', () => {
		const { container, getByTestId } = render(PrivateIcpReview, {
			props: {
				amount,
				quote: mockPrivateIcpQuote({ possible: false, reason: 'Your private balance is empty.' }),
				onBack,
				onConfirm
			}
		});

		expect(container).toHaveTextContent('Your private balance is empty.');
		expect(getByTestId(PRIVATE_ICP_REVIEW_CONFIRM_BUTTON)).toBeDisabled();
	});

	it('explains the extra note of a first deposit', () => {
		const { container } = render(PrivateIcpReview, {
			props: { amount, quote: mockPrivateIcpQuote(), firstDeposit: true, onBack, onConfirm }
		});

		expect(container).toHaveTextContent(en.private_icp.text.first_deposit);
	});

	it('shows who is paid, what they receive, and that a payment to an account without a private balance waits to be claimed', () => {
		const recipient = 'xlmdg-vkosz-ceopx-7wtgu-g3xmd-koiyc-awqaq-7modz-zf6r6-364rh-oqe';
		const { container } = render(PrivateIcpReview, {
			props: {
				amount,
				quote: mockPrivateIcpQuote({ claimable: true, privateFeesE8s: 30_000_000n }),
				recipient,
				onBack,
				onConfirm
			}
		});

		expect(container).toHaveTextContent(recipient);
		expect(container).toHaveTextContent(en.private_icp.text.they_receive);
		expect(container).toHaveTextContent(en.private_icp.text.claimable_note);
	});
});
