import BtcWalletConnectSignModal from '$btc/components/wallet-connect/BtcWalletConnectSignModal.svelte';
import { SESSION_REQUEST_BTC_SIGN_MESSAGE } from '$btc/constants/wallet-connect.constants';
import * as btcWalletConnectServices from '$btc/services/wallet-connect.services';
import { BIP122_CHAINS } from '$env/bip122-chains.env';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import * as walletConnectServices from '$lib/services/wallet-connect.services';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import en from '$tests/mocks/i18n.mock';
import { assertNonNullish } from '@dfinity/utils';
import type { WalletKitTypes } from '@reown/walletkit';
import { fireEvent, render, waitFor } from '@testing-library/svelte';

describe('BtcWalletConnectSignModal', () => {
	const mainnetChainId = Object.keys(BIP122_CHAINS).find(
		(key) => BIP122_CHAINS[key].networkId === BTC_MAINNET_NETWORK_ID
	);
	assertNonNullish(mainnetChainId);

	const request = {
		id: 1,
		topic: 'mock-topic',
		params: {
			chainId: mainnetChainId,
			request: {
				method: SESSION_REQUEST_BTC_SIGN_MESSAGE,
				params: { message: 'Sign in to Example', address: mockBtcAddress }
			}
		},
		verifyContext: {
			verified: {
				verifyUrl: 'https://verify.walletconnect.org',
				validation: 'VALID',
				origin: 'https://dapp.example',
				isScam: false
			}
		}
	} as unknown as WalletKitTypes.SessionRequest;

	const props = { listener: undefined, request, address: mockBtcAddress };

	beforeEach(() => {
		vi.clearAllMocks();

		vi.spyOn(walletConnectServices, 'reject').mockResolvedValue({ success: true });
	});

	it('should reject the request when closed on its review step', async () => {
		const { getByTestId } = render(BtcWalletConnectSignModal, { props });

		await fireEvent.click(getByTestId('close-modal'));

		expect(walletConnectServices.reject).toHaveBeenCalledOnce();
	});

	it('should not close while signing', async () => {
		vi.spyOn(btcWalletConnectServices, 'sign').mockImplementationOnce(({ modalNext }) => {
			modalNext();

			return new Promise(() => {});
		});

		const { getByRole, getByTestId, queryByTestId } = render(BtcWalletConnectSignModal, {
			props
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
