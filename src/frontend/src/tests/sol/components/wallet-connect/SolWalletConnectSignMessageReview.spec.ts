import SolWalletConnectSignMessageReview from '$sol/components/wallet-connect/SolWalletConnectSignMessageReview.svelte';
import { SESSION_REQUEST_SOL_SIGN_MESSAGE } from '$sol/constants/wallet-connect.constants';
import en from '$tests/mocks/i18n.mock';
import { mockSolAddress } from '$tests/mocks/sol.mock';
import { render } from '@testing-library/svelte';

describe('SolWalletConnectSignMessageReview', () => {
	const props = {
		application: 'https://example.com',
		method: SESSION_REQUEST_SOL_SIGN_MESSAGE,
		message: 'Sign in to Example with your Solana account',
		source: mockSolAddress,
		onApprove: vi.fn(),
		onReject: vi.fn()
	};

	it('should render the application, method, signing address and decoded message', () => {
		const { getByText } = render(SolWalletConnectSignMessageReview, { props });

		expect(getByText(props.application)).toBeInTheDocument();
		expect(getByText(props.method)).toBeInTheDocument();
		expect(getByText(props.source)).toBeInTheDocument();
		expect(getByText(props.message)).toBeInTheDocument();
	});

	it('shows the message in the order it is signed, with its line breaks', () => {
		const { getByText } = render(SolWalletConnectSignMessageReview, {
			props: { ...props, message: 'Sign in to Example\nPay \u202E0001\u202C USDC' }
		});

		const message = getByText('Sign in to Example Pay 0001 USDC');

		expect(message.textContent).toBe('Sign in to Example\nPay 0001 USDC');
		expect(message).toHaveClass('whitespace-pre-wrap');
		expect(message).toHaveAttribute('dir', 'ltr');
		expect(message).toHaveClass('[unicode-bidi:isolate-override]');
	});

	it('shows the application on one line', () => {
		const { getByTestId } = render(SolWalletConnectSignMessageReview, { props });

		const application = getByTestId('wallet-connect-application');

		expect(application).toHaveTextContent(props.application);
		expect(application).toHaveClass('truncate');
	});

	it('should render the field labels', () => {
		const { getByText } = render(SolWalletConnectSignMessageReview, { props });

		expect(getByText(en.wallet_connect.text.application)).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.method)).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.signing_address)).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.message)).toBeInTheDocument();
	});

	it('does not warn about a request Verify does not flag', () => {
		const { getByRole, queryByTestId } = render(SolWalletConnectSignMessageReview, {
			props
		});

		expect(queryByTestId('wallet-connect-scam-warning')).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeInTheDocument();
	});

	it('only offers to reject a request Verify flags as a scam, and says why', () => {
		const { getByRole, getByTestId, queryByRole } = render(SolWalletConnectSignMessageReview, {
			props: { ...props, flaggedAsScam: true }
		});

		expect(getByTestId('wallet-connect-scam-warning')).toBeInTheDocument();
		expect(queryByRole('button', { name: en.core.text.approve })).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.reject })).toBeInTheDocument();
	});
});
