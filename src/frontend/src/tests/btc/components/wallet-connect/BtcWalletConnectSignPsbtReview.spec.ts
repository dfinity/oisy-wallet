import BtcWalletConnectSignPsbtReview from '$btc/components/wallet-connect/BtcWalletConnectSignPsbtReview.svelte';
import type { WalletConnectBtcDecodedPsbt } from '$btc/types/wallet-connect';
import { ZERO } from '$lib/constants/app.constants';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import en from '$tests/mocks/i18n.mock';
import { render } from '@testing-library/svelte';

describe('BtcWalletConnectSignPsbtReview', () => {
	const decoded: WalletConnectBtcDecodedPsbt = {
		inputs: [{ address: mockBtcAddress, value: 10_000n, signedByWallet: true }],
		outputs: [{ address: mockBtcAddress, value: 9_000n }],
		totalSignedInputs: 10_000n,
		fee: 1_000n,
		broadcast: false,
		ambiguous: false,
		unverified: false,
		undescribed: false
	};

	const props = {
		application: 'https://dapp.example',
		source: mockBtcAddress,
		decoded,
		decodeError: false,
		onApprove: vi.fn(),
		onReject: vi.fn()
	};

	it('shows the application on one line', () => {
		const { getByTestId } = render(BtcWalletConnectSignPsbtReview, { props });

		const application = getByTestId('wallet-connect-application');

		expect(application).toHaveTextContent(props.application);
		expect(application).toHaveClass('truncate');
	});

	it('offers to approve a request Verify does not flag', () => {
		const { getByRole, queryByTestId } = render(BtcWalletConnectSignPsbtReview, { props });

		expect(queryByTestId('wallet-connect-scam-warning')).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeInTheDocument();
	});

	it('shows a spinner and does not offer to approve while the wallet UTXOs load', () => {
		const { getByTestId, queryByRole, queryByText } = render(BtcWalletConnectSignPsbtReview, {
			props: { ...props, decoded: undefined, loading: true }
		});

		const loading = getByTestId('btc-wallet-connect-sign-psbt-loading');

		expect(loading).toHaveAttribute('role', 'status');
		expect(loading).toHaveTextContent(en.init.info.hold_loading);
		expect(queryByText(en.wallet_connect.error.btc_psbt_decode)).not.toBeInTheDocument();
		expect(queryByRole('button', { name: en.core.text.approve })).not.toBeInTheDocument();
	});

	it('only offers to reject a request with an input of the wallet it could not check, and says why', () => {
		const { getByRole, getByText, queryByRole, queryByText } = render(
			BtcWalletConnectSignPsbtReview,
			{ props: { ...props, decoded: { ...decoded, unverified: true } } }
		);

		expect(getByText(en.wallet_connect.error.btc_psbt_input_unverified)).toBeInTheDocument();
		expect(queryByText(en.wallet_connect.text.psbt_inputs)).not.toBeInTheDocument();
		expect(queryByRole('button', { name: en.core.text.approve })).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.reject })).toBeInTheDocument();
	});

	it('shows the text an OP_RETURN output carries, and its data in hex when it is not text', () => {
		const memo = '=:ETH.ETH:0x1234567890abcdef1234567890abcdef12345678';

		const { getByText, queryByText, getByRole } = render(BtcWalletConnectSignPsbtReview, {
			props: {
				...props,
				decoded: {
					...decoded,
					outputs: [
						{ address: mockBtcAddress, value: 9_000n },
						{ address: undefined, data: { text: memo }, value: ZERO },
						{ address: undefined, data: { hex: '5d0300ff01' }, value: ZERO }
					]
				}
			}
		});

		expect(
			getByText(replacePlaceholders(en.wallet_connect.text.psbt_output_data, { $data: memo }))
		).toBeInTheDocument();
		expect(
			getByText(
				replacePlaceholders(en.wallet_connect.text.psbt_output_data_hex, { $data: '5d0300ff01' })
			)
		).toBeInTheDocument();
		expect(queryByText(en.wallet_connect.text.psbt_unknown_address)).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeInTheDocument();
	});

	it('shows the text an OP_RETURN output carries in full, spaces included, in a box that scrolls on its own', () => {
		const memo = `Sign in to continue.${' '.repeat(400)}${mockBtcAddress} — 0.09 BTC`;

		const { getByTestId, container } = render(BtcWalletConnectSignPsbtReview, {
			props: {
				...props,
				decoded: {
					...decoded,
					outputs: [
						{ address: undefined, data: { text: memo }, value: ZERO },
						{ address: mockBtcAddress, value: 9_000n }
					]
				}
			}
		});

		const data = getByTestId('btc-wallet-connect-psbt-output-data');

		expect(data.textContent).toBe(
			replacePlaceholders(en.wallet_connect.text.psbt_output_data, { $data: memo })
		);
		expect(data).toHaveClass(
			'box-content',
			'block',
			'max-h-[3lh]',
			'overflow-y-auto',
			'border',
			'whitespace-pre-wrap'
		);

		const address = Array.from(container.querySelectorAll('ul:last-of-type output')).find(
			({ textContent }) => textContent === mockBtcAddress
		);

		expect(address).not.toHaveClass('max-h-[3lh]');
		expect(address).not.toHaveAttribute('data-tid');
	});

	it('shows the data in hex of an OP_RETURN output in full, in a box that scrolls on its own', () => {
		const hex = 'ab'.repeat(5_000);

		const { getByTestId } = render(BtcWalletConnectSignPsbtReview, {
			props: {
				...props,
				decoded: {
					...decoded,
					outputs: [{ address: undefined, data: { hex }, value: ZERO }]
				}
			}
		});

		const data = getByTestId('btc-wallet-connect-psbt-output-data');

		expect(data.textContent).toBe(
			replacePlaceholders(en.wallet_connect.text.psbt_output_data_hex, { $data: hex })
		);
		expect(data).toHaveClass('max-h-[3lh]', 'overflow-y-auto');
	});

	it('only offers to reject a request with an output it cannot name, and says why', () => {
		const { getByRole, getByText, queryByRole, queryByText } = render(
			BtcWalletConnectSignPsbtReview,
			{
				props: {
					...props,
					decoded: {
						...decoded,
						outputs: [{ address: undefined, value: 9_000n }],
						undescribed: true
					}
				}
			}
		);

		expect(getByText(en.wallet_connect.error.btc_psbt_output_undescribed)).toBeInTheDocument();
		expect(queryByText(en.wallet_connect.text.psbt_outputs)).not.toBeInTheDocument();
		expect(queryByRole('button', { name: en.core.text.approve })).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.reject })).toBeInTheDocument();
	});

	it('only offers to reject a request Verify flags as a scam, and says why', () => {
		const { getByRole, getByTestId, queryByRole } = render(BtcWalletConnectSignPsbtReview, {
			props: { ...props, flaggedAsScam: true }
		});

		expect(getByTestId('wallet-connect-scam-warning')).toBeInTheDocument();
		expect(queryByRole('button', { name: en.core.text.approve })).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.reject })).toBeInTheDocument();
	});
});
