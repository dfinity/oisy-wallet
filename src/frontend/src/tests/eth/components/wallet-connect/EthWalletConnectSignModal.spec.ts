import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import EthWalletConnectSignModal from '$eth/components/wallet-connect/EthWalletConnectSignModal.svelte';
import {
	SESSION_REQUEST_ETH_SIGN_V4,
	SESSION_REQUEST_PERSONAL_SIGN
} from '$eth/constants/wallet-connect.constants';
import { signMessage } from '$eth/services/wallet-connect.services';
import * as walletConnectServices from '$lib/services/wallet-connect.services';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import en from '$tests/mocks/i18n.mock';
import type { WalletKitTypes } from '@reown/walletkit';
import { fireEvent, render, waitFor } from '@testing-library/svelte';

vi.mock(import('$eth/services/wallet-connect.services'), async (importOriginal) => ({
	...(await importOriginal()),
	signMessage: vi.fn()
}));

describe('EthWalletConnectSignModal', () => {
	const typedData = {
		types: {
			EIP712Domain: [
				{ name: 'name', type: 'string' },
				{ name: 'chainId', type: 'uint256' },
				{ name: 'verifyingContract', type: 'address' }
			],
			Permit: [
				{ name: 'owner', type: 'address' },
				{ name: 'spender', type: 'address' },
				{ name: 'value', type: 'uint256' },
				{ name: 'nonce', type: 'uint256' },
				{ name: 'deadline', type: 'uint256' }
			]
		},
		domain: {
			name: 'USD Coin',
			chainId: '1',
			verifyingContract: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
		},
		primaryType: 'Permit',
		message: {
			owner: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
			spender: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af',
			value: '1000000',
			nonce: '0',
			deadline: '1893456000'
		}
	};

	const mockRequest = ({
		method,
		payload
	}: {
		method: string;
		payload: string;
	}): WalletKitTypes.SessionRequest =>
		({
			id: 1,
			topic: 'mock-topic',
			params: {
				request: { method, params: ['0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95', payload] },
				chainId: `eip155:${ETHEREUM_NETWORK.chainId}`
			},
			verifyContext: {
				verified: {
					verifyUrl: 'https://verify.walletconnect.org',
					validation: 'VALID',
					origin: 'https://app.uniswap.org',
					isScam: false
				}
			}
		}) as unknown as WalletKitTypes.SessionRequest;

	const props = (request: WalletKitTypes.SessionRequest) => ({ listener: undefined, request });

	it('should title a typed-data request by the struct it hashes', () => {
		const { getByText } = render(EthWalletConnectSignModal, {
			props: props(
				mockRequest({
					method: SESSION_REQUEST_ETH_SIGN_V4,
					payload: JSON.stringify(typedData)
				})
			)
		});

		expect(
			getByText(
				replacePlaceholders(en.wallet_connect.text.sign_transaction_with_type, { $type: 'Permit' })
			)
		).toBeInTheDocument();
	});

	// The declared `primaryType` is never hashed: a request calling a permit something else is still
	// titled by the permit it would sign.
	it('should title a typed-data request by the struct it hashes, not the one it declares', () => {
		const { getByText, queryByText } = render(EthWalletConnectSignModal, {
			props: props(
				mockRequest({
					method: SESSION_REQUEST_ETH_SIGN_V4,
					payload: JSON.stringify({ ...typedData, primaryType: 'Login' })
				})
			)
		});

		expect(
			getByText(
				replacePlaceholders(en.wallet_connect.text.sign_transaction_with_type, { $type: 'Permit' })
			)
		).toBeInTheDocument();

		expect(
			queryByText(
				replacePlaceholders(en.wallet_connect.text.sign_transaction_with_type, { $type: 'Login' })
			)
		).not.toBeInTheDocument();
	});

	it('should state the name its own domain supplies in the summary, never in the title', () => {
		// The domain name is the request's text. In the wallet's chrome it reads as a name OISY
		// vouched for, which is why it belongs in the summary beside the contract it claims to be.
		const { getAllByText, getByTestId } = render(EthWalletConnectSignModal, {
			props: props(
				mockRequest({
					method: SESSION_REQUEST_ETH_SIGN_V4,
					payload: JSON.stringify(typedData)
				})
			)
		});

		expect(getAllByText('USD Coin')).toEqual([getByTestId('wallet-connect-domain-name')]);
	});

	it('should fall back to the plain transaction title when the payload names no struct', () => {
		// A payload that does not parse still arrived as a typed-data method, and it is titled as the
		// transaction it is. Reporting that it cannot be read is the review's job, not the title's.
		const { getByText } = render(EthWalletConnectSignModal, {
			props: props(mockRequest({ method: SESSION_REQUEST_ETH_SIGN_V4, payload: 'not json at all' }))
		});

		expect(getByText(en.wallet_connect.text.sign_transaction)).toBeInTheDocument();
	});

	it('should title a raw-message request as a message', () => {
		const { getByText, queryByText } = render(EthWalletConnectSignModal, {
			props: props(mockRequest({ method: SESSION_REQUEST_PERSONAL_SIGN, payload: '0x48656c6c6f' }))
		});

		expect(getByText(en.wallet_connect.text.sign_message)).toBeInTheDocument();

		expect(queryByText(en.wallet_connect.text.sign_transaction)).not.toBeInTheDocument();
	});

	// The review holds Approve until the user ticks the box, and signing checks the same answer.
	it('should hand signing the confirmation the user gave on the review of typed data OISY cannot describe', async () => {
		vi.mocked(signMessage).mockResolvedValue({ success: true });

		const { getByRole, getByLabelText } = render(EthWalletConnectSignModal, {
			props: props(
				mockRequest({
					method: SESSION_REQUEST_ETH_SIGN_V4,
					payload: JSON.stringify({
						...typedData,
						types: {
							EIP712Domain: typedData.types.EIP712Domain,
							Order: [
								{ name: 'offerer', type: 'address' },
								{ name: 'price', type: 'uint256' }
							]
						},
						primaryType: 'Order',
						message: { offerer: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95', price: '1' }
					})
				})
			)
		});

		expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

		await fireEvent.click(getByLabelText(en.wallet_connect.text.unread_programs_acknowledge));
		await fireEvent.click(getByRole('button', { name: en.core.text.approve }));

		await waitFor(() => {
			expect(signMessage).toHaveBeenCalledOnce();
		});

		expect(vi.mocked(signMessage).mock.calls[0][0]).toMatchObject({
			acknowledged: true
		});
	});

	describe('closing', () => {
		const personalSignProps = () =>
			props(mockRequest({ method: SESSION_REQUEST_PERSONAL_SIGN, payload: '0x48656c6c6f' }));

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(walletConnectServices, 'reject').mockResolvedValue({ success: true });
		});

		it('should reject the request when closed on its review step', async () => {
			const { getByTestId } = render(EthWalletConnectSignModal, { props: personalSignProps() });

			await fireEvent.click(getByTestId('close-modal'));

			expect(walletConnectServices.reject).toHaveBeenCalledOnce();
		});

		it('should not close while signing', async () => {
			vi.mocked(signMessage).mockImplementationOnce(({ modalNext }) => {
				modalNext();

				return new Promise(() => {});
			});

			const { getByRole, getByTestId, queryByTestId } = render(EthWalletConnectSignModal, {
				props: personalSignProps()
			});

			await fireEvent.click(getByRole('button', { name: en.core.text.approve }));

			await waitFor(() => {
				expect(queryByTestId('close-modal')).not.toBeInTheDocument();
			});

			expect(getByTestId('backdrop')).toHaveClass('disablePointerEvents');

			await fireEvent.keyDown(window, { key: 'Escape' });

			expect(walletConnectServices.reject).not.toHaveBeenCalled();
		});
	});
});
