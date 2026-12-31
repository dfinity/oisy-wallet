import SolWalletConnectDurableNonce from '$sol/components/wallet-connect/SolWalletConnectDurableNonce.svelte';
import en from '$tests/mocks/i18n.mock';
import { fireEvent, render } from '@testing-library/svelte';

describe('SolWalletConnectDurableNonce', () => {
	const props = { acknowledged: false };

	it('should say the app can send the request at any time', () => {
		const { getByText } = render(SolWalletConnectDurableNonce, { props });

		expect(getByText(en.wallet_connect.text.durable_nonce)).toBeInTheDocument();
	});

	it('should announce to a screen reader why approving waits', () => {
		// It appears once the decode settles and is the reason Approve stays unusable.
		const { getByRole } = render(SolWalletConnectDurableNonce, { props });

		expect(getByRole('alert')).toHaveTextContent(en.wallet_connect.text.durable_nonce);
	});

	it('should start unconfirmed', () => {
		const { container } = render(SolWalletConnectDurableNonce, { props });

		expect(
			container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked
		).toBeFalsy();
	});

	it('should be confirmed from its label', async () => {
		const { container, getByText } = render(SolWalletConnectDurableNonce, { props });

		await fireEvent.click(getByText(en.wallet_connect.text.durable_nonce_acknowledge));

		expect(
			container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked
		).toBeTruthy();
	});
});
