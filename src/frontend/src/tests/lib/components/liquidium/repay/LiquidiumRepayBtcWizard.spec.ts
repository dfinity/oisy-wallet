import * as btcPendingSentTransactionsServices from '$btc/services/btc-pending-sent-transactions.services';
import * as btcSendServices from '$btc/services/btc-send.services';
import * as btcUtxosService from '$btc/services/btc-utxos.service';
import { allUtxosStore } from '$btc/stores/all-utxos.store';
import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
import { feeRatePercentilesStore } from '$btc/stores/fee-rate-percentiles.store';
import {
	BtcBroadcastUnconfirmedError,
	BtcPrepareSendError,
	BtcSendValidationError,
	BtcValidationError
} from '$btc/types/btc-send';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import * as bitcoinApi from '$icp/api/bitcoin.api';
import { BtcBroadcastTransactionCanisterError } from '$lib/canisters/errors';
import LiquidiumRepayBtcWizard from '$lib/components/liquidium/repay/LiquidiumRepayBtcWizard.svelte';
import { ZERO } from '$lib/constants/app.constants';
import { STAKE_REVIEW_FORM_BUTTON } from '$lib/constants/test-ids.constants';
import * as addressesStore from '$lib/derived/address.derived';
import { ProgressStepsLiquidiumRepay } from '$lib/enums/progress-steps';
import { WizardStepsLiquidiumRepay } from '$lib/enums/wizard-steps';
import * as activeUserTransactionsServices from '$lib/services/active-user-transactions.services';
import * as liquidiumRepayServices from '$lib/services/liquidium-repay.services';
import * as liquidiumServices from '$lib/services/liquidium.services';
import * as toastsStore from '$lib/stores/toasts.store';
import type { LiquidiumPortfolio, LiquidiumReserve } from '$lib/types/liquidium';
import type { WizardStep } from '$lib/types/wizard';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockBtcAddress, mockUtxo, mockUtxosFee } from '$tests/mocks/btc.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockContextMap } from '$tests/utils/context.test-utils';
import { mockSendContextEntry } from '$tests/utils/send.context.test-utils';
import type { SupplyFlow } from '@liquidium/client';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { readable } from 'svelte/store';
import { mock } from 'vitest-mock-extended';

describe('LiquidiumRepayBtcWizard', () => {
	const reserve: LiquidiumReserve = {
		poolId: 'pool-btc',
		asset: 'BTC',
		chain: 'BTC',
		supplyApy: 0,
		borrowApy: 9,
		deposited: ZERO,
		depositedDecimals: 8,
		borrowed: 100_000_000n,
		borrowedDecimals: 8,
		debtInterest: 500_000n,
		suppliedUsd: 0,
		borrowedUsd: 1_000
	};

	const portfolio: LiquidiumPortfolio = {
		reserves: [reserve],
		totalSuppliedUsd: 4_000,
		totalBorrowedUsd: 1_000,
		netValueUsd: 3_000,
		availableBorrowsUsd: 2_000,
		weightedLiquidationThresholdBps: 8_000,
		healthFactorPercent: 75
	};

	const context = () => mockContextMap([mockSendContextEntry({ token: BTC_MAINNET_TOKEN })]);

	const step = (name: WizardStepsLiquidiumRepay): WizardStep => ({ name, title: name });

	const baseProps = {
		reserve,
		portfolio,
		amount: 0.5,
		repayProgressStep: ProgressStepsLiquidiumRepay.INITIALIZATION,
		maxRepay: 100_000_000n,
		profileHasOtherWallets: false,
		inflowFee: 50n,
		onClose: () => {},
		onNext: () => {},
		onBack: () => {}
	};

	beforeEach(() => {
		vi.clearAllMocks();

		allUtxosStore.reset();
		feeRatePercentilesStore.reset();
		btcPendingSentTransactionsStore.reset();

		mockAuthStore();
		vi.spyOn(addressesStore, 'btcAddressMainnet', 'get').mockImplementation(() =>
			readable(mockBtcAddress)
		);
		vi.spyOn(addressesStore, 'ethAddress', 'get').mockImplementation(() => readable(undefined));

		vi.spyOn(bitcoinApi, 'getUtxosQuery').mockResolvedValue({
			utxos: [],
			tip_block_hash: new Uint8Array(),
			tip_height: 100,
			next_page: []
		});
		vi.spyOn(btcUtxosService, 'prepareBtcSend').mockReturnValue({
			feeSatoshis: mockUtxosFee.feeSatoshis,
			feeRateMiliSatoshisPerVByte: mockUtxosFee.feeRateMiliSatoshisPerVByte,
			utxos: mockUtxosFee.utxos
		});
		vi.spyOn(btcUtxosService, 'getFeeRateFromPercentiles').mockResolvedValue(1000n);
		vi.spyOn(btcSendServices, 'validateBtcSend').mockResolvedValue(undefined);
		vi.spyOn(
			btcPendingSentTransactionsServices,
			'loadBtcPendingSentTransactions'
		).mockResolvedValue({ success: true });
	});

	it('renders the form step with the debt breakdown', () => {
		const { container } = render(LiquidiumRepayBtcWizard, {
			props: { ...baseProps, currentStep: step(WizardStepsLiquidiumRepay.REPAY) },
			context: context()
		});

		expect(container).toHaveTextContent(en.liquidium.text.current_debt);
	});

	it('renders the review step', () => {
		const { container } = render(LiquidiumRepayBtcWizard, {
			props: { ...baseProps, currentStep: step(WizardStepsLiquidiumRepay.REVIEW) },
			context: context()
		});

		expect(container).toHaveTextContent(en.liquidium.text.current_debt);
	});

	it('renders the progress step', () => {
		const { container } = render(LiquidiumRepayBtcWizard, {
			props: { ...baseProps, currentStep: step(WizardStepsLiquidiumRepay.REPAYING) },
			context: context()
		});

		expect(container).toHaveTextContent(en.liquidium.text.starting_to_repay);
	});

	describe('confirm gating', () => {
		beforeEach(() => {
			allUtxosStore.setAllUtxos({ allUtxos: [mockUtxo] });
			feeRatePercentilesStore.setFeeRateFromPercentiles({ feeRateFromPercentiles: 1000n });
			btcPendingSentTransactionsStore.setPendingTransactions({
				address: mockBtcAddress,
				pendingTransactions: []
			});

			vi.spyOn(addressesStore, 'ethAddress', 'get').mockImplementation(() =>
				readable(mockEthAddress)
			);
			vi.spyOn(liquidiumRepayServices, 'executeLiquidiumRepay').mockResolvedValue(undefined);
		});

		const renderReview = ({ onNext = () => {}, onBack = () => {}, onClose = () => {} } = {}) =>
			render(LiquidiumRepayBtcWizard, {
				props: {
					...baseProps,
					currentStep: step(WizardStepsLiquidiumRepay.REVIEW),
					onNext,
					onBack,
					onClose
				},
				context: context()
			});

		const clickConfirm = async (getByTestId: (id: string) => HTMLElement) => {
			await waitFor(() => {
				expect(btcUtxosService.prepareBtcSend).toHaveBeenCalled();
			});

			await fireEvent.click(getByTestId(STAKE_REVIEW_FORM_BUTTON));
		};

		it('does not repay when the UTXO selection failed', async () => {
			// A selection error (e.g. balance only in unconfirmed UTXOs) means the prepared
			// UTXOs cannot fund the broadcast — the signer would reject the transaction.
			vi.spyOn(btcUtxosService, 'prepareBtcSend').mockReturnValue({
				feeSatoshis: ZERO,
				feeRateMiliSatoshisPerVByte: 4000n,
				utxos: [],
				error: BtcPrepareSendError.UtxoLocked
			});

			const onNext = vi.fn();

			const { getByTestId } = renderReview({ onNext });

			await clickConfirm(getByTestId);

			expect(onNext).not.toHaveBeenCalled();
			expect(liquidiumRepayServices.executeLiquidiumRepay).not.toHaveBeenCalled();
		});

		it('hands the repay beforeBroadcast to sendBtc', async () => {
			const sendBtcSpy = vi.spyOn(btcSendServices, 'sendBtc').mockResolvedValue('txid');
			const { getByTestId } = renderReview();

			await clickConfirm(getByTestId);

			await waitFor(() => {
				expect(liquidiumRepayServices.executeLiquidiumRepay).toHaveBeenCalledOnce();
			});

			const [[{ broadcast }]] = vi.mocked(liquidiumRepayServices.executeLiquidiumRepay).mock.calls;
			const beforeBroadcast = vi.fn();

			await broadcast({
				target: { address: 'bc1qtarget' } as Parameters<typeof broadcast>[0]['target'],
				amount: 1_000n,
				beforeBroadcast
			});

			expect(sendBtcSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ destination: 'bc1qtarget', beforeBroadcast })
			);
		});

		it.each([
			{
				label: 'closes with "may have been sent" when the transfer may have gone out',
				err: new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') }),
				text: en.send.error.btc_transaction_unconfirmed,
				closes: true
			},
			{
				label: 'goes back with "transaction failed" when the broadcast is refused',
				err: new BtcBroadcastTransactionCanisterError({ FeeTooLow: null }, 'fee'),
				text: en.liquidium.text.transaction_failed,
				closes: false
			}
		])('$label', async ({ err, text, closes }) => {
			vi.spyOn(liquidiumRepayServices, 'executeLiquidiumRepay').mockRejectedValue(err);
			const toastsErrorSpy = vi.spyOn(toastsStore, 'toastsError').mockReturnValue(Symbol('toast'));
			const onBack = vi.fn();
			const onClose = vi.fn();

			const { getByTestId } = renderReview({ onBack, onClose });

			await clickConfirm(getByTestId);

			await waitFor(() => {
				expect(toastsErrorSpy).toHaveBeenCalledExactlyOnceWith({ msg: { text }, err });
			});

			expect(onClose).toHaveBeenCalledTimes(closes ? 1 : 0);
			expect(onBack).toHaveBeenCalledTimes(closes ? 0 : 1);
		});

		it('validates the prepared UTXOs before repaying', async () => {
			const { getByTestId } = renderReview();

			await clickConfirm(getByTestId);

			await waitFor(() => {
				expect(btcSendServices.validateBtcSend).toHaveBeenCalledWith(
					expect.objectContaining({ utxosFee: mockUtxosFee })
				);
				expect(liquidiumRepayServices.executeLiquidiumRepay).toHaveBeenCalledOnce();
			});
		});

		it('aborts the repayment when the send validation fails', async () => {
			vi.spyOn(btcSendServices, 'validateBtcSend').mockRejectedValue(
				new BtcValidationError(BtcSendValidationError.UtxoLocked)
			);

			const onBack = vi.fn();

			const { getByTestId } = renderReview({ onBack });

			await clickConfirm(getByTestId);

			await waitFor(() => {
				expect(onBack).toHaveBeenCalledOnce();
			});

			expect(liquidiumRepayServices.executeLiquidiumRepay).not.toHaveBeenCalled();
		});

		describe('when the repay cannot be recorded', () => {
			afterEach(() => {
				vi.restoreAllMocks();
			});

			it('toasts the failure and goes back without sending BTC', async () => {
				// The real service, so the test covers what reaches the network.
				vi.spyOn(liquidiumRepayServices, 'executeLiquidiumRepay').mockRestore();

				vi.spyOn(liquidiumServices, 'loadLiquidiumSupplyFlow').mockResolvedValue({
					profileId: 'profile-1',
					flow: mock<SupplyFlow>({ target: { address: 'repay-target' } })
				});
				const recordingError = new Error('TooManyActiveTransactions');
				const createSpy = vi
					.spyOn(activeUserTransactionsServices, 'createActiveUserTransaction')
					.mockRejectedValue(recordingError);
				vi.spyOn(activeUserTransactionsServices, 'deleteActiveUserTransaction').mockResolvedValue(
					undefined
				);

				const sendBtcSpy = vi.spyOn(btcSendServices, 'sendBtc').mockResolvedValue('txid');
				const toastsErrorSpy = vi.spyOn(toastsStore, 'toastsError');

				const onBack = vi.fn();

				const { getByTestId } = renderReview({ onBack });

				await clickConfirm(getByTestId);

				await waitFor(() => {
					expect(onBack).toHaveBeenCalledOnce();
				});

				expect(createSpy).toHaveBeenCalledOnce();
				expect(sendBtcSpy).not.toHaveBeenCalled();
				expect(toastsErrorSpy).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.liquidium.text.transaction_failed },
					err: recordingError
				});
			});
		});
	});
});
