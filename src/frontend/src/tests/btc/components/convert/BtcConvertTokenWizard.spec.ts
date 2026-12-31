import BtcConvertTokenWizard from '$btc/components/convert/BtcConvertTokenWizard.svelte';
import * as btcPendingSentTransactionsServices from '$btc/services/btc-pending-sent-transactions.services';
import * as btcSendServices from '$btc/services/btc-send.services';
import * as btcUtxosService from '$btc/services/btc-utxos.service';
import { allUtxosStore } from '$btc/stores/all-utxos.store';
import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
import { feeRatePercentilesStore } from '$btc/stores/fee-rate-percentiles.store';
import * as utxosFeeStore from '$btc/stores/utxos-fee.store';
import {
	UTXOS_FEE_CONTEXT_KEY,
	type UtxosFeeContext,
	type UtxosFeeStore
} from '$btc/stores/utxos-fee.store';
import type { UtxosFee } from '$btc/types/btc-send';
import { convertNumberToSatoshis } from '$btc/utils/btc-send.utils';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import * as bitcoinApi from '$icp/api/bitcoin.api';
import { btcAddressStore } from '$icp/stores/btc.store';
import * as backendApi from '$lib/api/backend.api';
import * as signerApi from '$lib/api/signer.api';
import { BtcBroadcastTransactionCanisterError } from '$lib/canisters/errors';
import * as addressesStore from '$lib/derived/address.derived';
import { ProgressStepsConvert } from '$lib/enums/progress-steps';
import { WizardStepsConvert } from '$lib/enums/wizard-steps';
import {
	CONVERT_CONTEXT_KEY,
	initConvertContext,
	type ConvertContext
} from '$lib/stores/convert.store';
import * as toastsStore from '$lib/stores/toasts.store';
import {
	TOKEN_ACTION_VALIDATION_ERRORS_CONTEXT_KEY,
	initTokenActionValidationErrorsContext,
	type TokenActionValidationErrorsContext
} from '$lib/stores/token-action-validation-errors.store';
import type { AddPendingTransactionOutcome } from '$lib/types/api';
import type { Token } from '$lib/types/token';
import { mapToSignerBitcoinNetwork } from '$lib/utils/network.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockBtcAddress, mockUtxo, mockUtxosFee } from '$tests/mocks/btc.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockPage } from '$tests/mocks/page.store.mock';
import { assertNonNullish, toNullable } from '@dfinity/utils';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { readable } from 'svelte/store';

describe('BtcConvertTokenWizard', () => {
	const sendAmount = 0.001;
	const transactionId = 'txid';
	const pendingBtcTransactionResponse: AddPendingTransactionOutcome = { response: true };
	const mockContext = ({
		sourceToken = BTC_MAINNET_TOKEN,
		mockUtxosFeeStore
	}: {
		sourceToken?: Token;
		mockUtxosFeeStore: UtxosFeeStore;
	}) =>
		new Map<symbol, ConvertContext | TokenActionValidationErrorsContext | UtxosFeeContext>([
			[UTXOS_FEE_CONTEXT_KEY, { store: mockUtxosFeeStore }],
			[CONVERT_CONTEXT_KEY, initConvertContext({ sourceToken, destinationToken: ICP_TOKEN })],
			[TOKEN_ACTION_VALIDATION_ERRORS_CONTEXT_KEY, initTokenActionValidationErrorsContext()]
		]);
	const onBack = vi.fn();
	const onClose = vi.fn();
	const onNext = vi.fn();
	const props = {
		currentStep: {
			name: WizardStepsConvert.REVIEW,
			title: 'title'
		},
		convertProgressStep: ProgressStepsConvert.INITIALIZATION,
		sendAmount,
		receiveAmount: sendAmount,
		onBack,
		onClose,
		onNext
	};
	const mockSignerApi = () =>
		vi.spyOn(signerApi, 'sendBtc').mockResolvedValue({ txid: transactionId });
	const mockBackendApi = () => {
		vi.spyOn(backendApi, 'allowSigning').mockResolvedValue({
			response: { status: { Skipped: null }, allowed_cycles: 1_000_000_000_000n }
		});

		return vi
			.spyOn(backendApi, 'addPendingBtcTransaction')
			.mockResolvedValue(pendingBtcTransactionResponse);
	};
	const mockBtcAddressStore = (address: string | undefined = mockBtcAddress) => {
		btcAddressStore.set({
			id: ICP_TOKEN.id,
			data: {
				certified: true,
				data: address
			}
		});
	};
	const mockAddressesStore = () =>
		vi
			.spyOn(addressesStore, 'btcAddressMainnet', 'get')
			.mockImplementation(() => readable(mockBtcAddress));
	const mockLoadBtcPendingSentTransactions = () =>
		vi
			.spyOn(btcPendingSentTransactionsServices, 'loadBtcPendingSentTransactions')
			.mockResolvedValue({ success: true });
	const mockUtxosFeeStore = (utxosFee?: UtxosFee) => {
		const store = utxosFeeStore.initUtxosFeeStore();
		store.setUtxosFee({ utxosFee });
		return store;
	};
	const clickConvertButton = async (container: HTMLElement) => {
		const convertButtonSelector = '[data-tid="convert-review-button-next"]';
		const button: HTMLButtonElement | null = container.querySelector(convertButtonSelector);
		assertNonNullish(button, 'Button not found');
		await fireEvent.click(button);
	};

	beforeEach(() => {
		vi.clearAllMocks();

		mockPage.reset();
		mockLoadBtcPendingSentTransactions();

		allUtxosStore.reset();
		feeRatePercentilesStore.reset();
		btcPendingSentTransactionsStore.reset();

		vi.spyOn(btcUtxosService, 'prepareBtcSend').mockResolvedValue({
			feeSatoshis: mockUtxosFee.feeSatoshis,
			feeRateMiliSatoshisPerVByte: mockUtxosFee.feeRateMiliSatoshisPerVByte,
			utxos: mockUtxosFee.utxos
		});
		vi.spyOn(bitcoinApi, 'getUtxosQuery').mockResolvedValue({
			utxos: [],
			tip_block_hash: new Uint8Array(),
			tip_height: 100,
			next_page: []
		});
		vi.spyOn(btcUtxosService, 'getFeeRateFromPercentiles').mockResolvedValue(1000n);
		vi.spyOn(btcSendServices, 'validateBtcSend').mockResolvedValue(undefined);
	});

	it('should call sendBtc if all requirements are met', async () => {
		const btcSendApiSpy = mockSignerApi();
		const addPendingTransactionApiSpy = mockBackendApi();
		mockAuthStore();
		mockBtcAddressStore();
		mockAddressesStore();

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		await clickConvertButton(container);

		// The send renews the signing allowance before it reaches the signer.
		await vi.waitFor(() => expect(btcSendApiSpy).toHaveBeenCalledOnce());

		expect(btcSendApiSpy).toHaveBeenCalledExactlyOnceWith({
			identity: mockIdentity,
			network: mapToSignerBitcoinNetwork({ network: BTC_MAINNET_TOKEN.network.env }),
			utxosToSpend: mockUtxosFee.utxos,
			feeSatoshis: toNullable(mockUtxosFee.feeSatoshis),
			outputs: [
				{
					destination_address: mockBtcAddress,
					sent_satoshis: convertNumberToSatoshis({ amount: sendAmount })
				}
			]
		});

		await vi.waitFor(() =>
			expect(addPendingTransactionApiSpy).toHaveResolvedWith(pendingBtcTransactionResponse)
		);
	});

	// Convert prices the deposit's output as the largest one, as the Chain Fusion swap does: its fee
	// must not wait for the deposit address, or an amount refused for the fee before the address
	// arrives keeps that fee with Next disabled.
	it('should check the fee without a recipient, as it was priced', async () => {
		mockSignerApi();
		mockBackendApi();
		mockAuthStore();
		mockBtcAddressStore();
		mockAddressesStore();

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		await clickConvertButton(container);

		expect(btcSendServices.validateBtcSend).toHaveBeenCalledExactlyOnceWith(
			expect.not.objectContaining({ destination: expect.anything() })
		);
	});

	// As for a send: the loader prices again once an input of its selection leaves the list.
	it('should check and convert with the fee the user confirmed, even if it is priced again during the check', async () => {
		const sendBtcSpy = vi.spyOn(btcSendServices, 'sendBtc').mockResolvedValue(transactionId);
		mockAuthStore();
		mockBtcAddressStore();
		mockAddressesStore();

		const store = mockUtxosFeeStore(mockUtxosFee);
		const pricedAgain: UtxosFee = {
			...mockUtxosFee,
			feeSatoshis: mockUtxosFee.feeSatoshis * 2n,
			utxos: [{ ...mockUtxo, outpoint: { ...mockUtxo.outpoint, vout: mockUtxo.outpoint.vout + 1 } }]
		};
		const validateBtcSendSpy = vi
			.spyOn(btcSendServices, 'validateBtcSend')
			.mockImplementation(() => {
				store.setUtxosFee({ utxosFee: pricedAgain });

				return Promise.resolve();
			});

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({ mockUtxosFeeStore: store })
		});

		await clickConvertButton(container);

		await waitFor(() => expect(sendBtcSpy).toHaveBeenCalledOnce());

		expect(validateBtcSendSpy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ utxosFee: mockUtxosFee })
		);
		expect(sendBtcSpy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ utxosFee: mockUtxosFee })
		);
	});

	describe('when the conversion fails', () => {
		const convertAndFail = async (err: unknown) => {
			vi.spyOn(btcSendServices, 'sendBtc').mockRejectedValue(err);
			const toastsErrorSpy = vi.spyOn(toastsStore, 'toastsError');
			mockAuthStore();
			mockBtcAddressStore();
			mockAddressesStore();

			const { container } = render(BtcConvertTokenWizard, {
				props,
				context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
			});

			await clickConvertButton(container);

			await waitFor(() => expect(toastsErrorSpy).toHaveBeenCalledOnce());

			return toastsErrorSpy;
		};

		it('should close, not offer the form again, when the conversion may have gone out', async () => {
			const err = new BtcBroadcastTransactionCanisterError(
				{ BroadcastOutcomeUnknown: { msg: 'trap' } },
				'unknown'
			);

			const toastsErrorSpy = await convertAndFail(err);

			expect(toastsErrorSpy).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.send.error.btc_transaction_unconfirmed },
				err
			});
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		it('should go back with its own message when nothing was sent', async () => {
			const err = new BtcBroadcastTransactionCanisterError({ FeeTooLow: null }, 'fee');

			const toastsErrorSpy = await convertAndFail(err);

			expect(toastsErrorSpy).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.convert.error.unexpected },
				err
			});
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
		});
	});

	it('should not call sendBtc if authIdentity is not defined', async () => {
		const btcSendApiSpy = mockSignerApi();
		const addPendingTransactionApiSpy = mockBackendApi();
		mockAuthStore(null);
		mockBtcAddressStore();
		mockAddressesStore();

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		await clickConvertButton(container);

		expect(btcSendApiSpy).not.toHaveBeenCalled();
		expect(addPendingTransactionApiSpy).not.toHaveBeenCalled();
	});

	it('should not call sendBtc if network is not BTC', async () => {
		const btcSendApiSpy = mockSignerApi();
		const addPendingTransactionApiSpy = mockBackendApi();
		mockAuthStore();
		mockAddressesStore();
		mockBtcAddressStore();

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({
				sourceToken: ETHEREUM_TOKEN,
				mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee)
			})
		});

		await clickConvertButton(container);

		expect(btcSendApiSpy).not.toHaveBeenCalled();
		expect(addPendingTransactionApiSpy).not.toHaveBeenCalled();
	});

	it('should not call sendBtc if destination address is not defined', async () => {
		const btcSendApiSpy = mockSignerApi();
		const addPendingTransactionApiSpy = mockBackendApi();
		mockAuthStore();
		mockAddressesStore();
		mockBtcAddressStore('');

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		await clickConvertButton(container);

		expect(btcSendApiSpy).not.toHaveBeenCalled();
		expect(addPendingTransactionApiSpy).not.toHaveBeenCalled();
	});

	it('should not call sendBtc if sendAmount is not defined', async () => {
		const btcSendApiSpy = mockSignerApi();
		const addPendingTransactionApiSpy = mockBackendApi();
		mockAuthStore();
		mockAddressesStore();
		mockBtcAddressStore();

		const { container } = render(BtcConvertTokenWizard, {
			props: {
				...props,
				sendAmount: undefined
			},
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		await clickConvertButton(container);

		expect(btcSendApiSpy).not.toHaveBeenCalled();
		expect(addPendingTransactionApiSpy).not.toHaveBeenCalled();
	});

	it('should not call sendBtc if utxos are not defined', async () => {
		const btcSendApiSpy = mockSignerApi();
		const addPendingTransactionApiSpy = mockBackendApi();
		mockAuthStore();
		mockAddressesStore();
		mockBtcAddressStore();

		const { container } = render(BtcConvertTokenWizard, {
			props,
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(undefined) })
		});

		await clickConvertButton(container);

		expect(btcSendApiSpy).not.toHaveBeenCalled();
		expect(addPendingTransactionApiSpy).not.toHaveBeenCalled();
	});

	it('should render convert form if currentStep is CONVERT', () => {
		const { getByTestId } = render(BtcConvertTokenWizard, {
			props: {
				...props,
				currentStep: {
					name: WizardStepsConvert.CONVERT,
					title: 'test'
				}
			},
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		expect(getByTestId('convert-form-button-next')).toBeInTheDocument();
	});

	it('should render convert progress if currentStep is CONVERTING', () => {
		const { container } = render(BtcConvertTokenWizard, {
			props: {
				...props,
				currentStep: {
					name: WizardStepsConvert.CONVERTING,
					title: 'test'
				}
			},
			context: mockContext({ mockUtxosFeeStore: mockUtxosFeeStore(mockUtxosFee) })
		});

		expect(container).toHaveTextContent(en.core.warning.do_not_close);
	});
});
