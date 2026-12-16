import SwapBtcWizard from '$btc/components/swap/SwapBtcWizard.svelte';
import type * as btcSendServices from '$btc/services/btc-send.services';
import { validateBtcSend } from '$btc/services/btc-send.services';
import { UTXOS_FEE_CONTEXT_KEY, initUtxosFeeStore } from '$btc/stores/utxos-fee.store';
import {
	BtcBroadcastUnconfirmedError,
	BtcPrepareSendError,
	BtcSendValidationError,
	BtcValidationError
} from '$btc/types/btc-send';
import { IC_CKBTC_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { btcAddressStore } from '$icp/stores/btc.store';
import { BtcBroadcastTransactionCanisterError } from '$lib/canisters/errors';
import { mapSignerCanisterSendBtcError } from '$lib/canisters/signer.errors';
import {
	TRACK_COUNT_SWAP_ERROR,
	TRACK_COUNT_SWAP_SUBMITTED,
	TRACK_COUNT_SWAP_SUCCESS
} from '$lib/constants/analytics.constants';
import * as addrDerived from '$lib/derived/address.derived';
import * as agreementsDerived from '$lib/derived/user-provider-agreements.derived';
import { PLAUSIBLE_EVENT_SWAP_ERROR_TYPES } from '$lib/enums/plausible';
import { ProgressStepsSwap } from '$lib/enums/progress-steps';
import { WizardStepsSwap } from '$lib/enums/wizard-steps';
import * as analytics from '$lib/services/analytics.services';
import { fetchChainFusionBtcSwap } from '$lib/services/chain-fusion-swap.services';
import { fetchLifiBtcSwap } from '$lib/services/lifi-btc-swap.services';
import { acceptProviderAgreement } from '$lib/services/provider-agreements.services';
import { fetchRiftBtcSwap } from '$lib/services/rift-swap.services';
import { fetchNearIntentsBtcSwap } from '$lib/services/swap.services';
import { SWAP_AMOUNTS_CONTEXT_KEY, initSwapAmountsStore } from '$lib/stores/swap-amounts.store';
import { SWAP_CONTEXT_KEY, type SwapError } from '$lib/stores/swap.store';
import * as toasts from '$lib/stores/toasts.store';
import { RiftSwapRefusedError } from '$lib/types/errors';
import { SwapProvider, type SwapMappedResult } from '$lib/types/swap';
import { replaceOisyPlaceholders, replacePlaceholders } from '$lib/utils/i18n.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockBtcAddress, mockUtxosFee } from '$tests/mocks/btc.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockValidIcCkToken } from '$tests/mocks/ic-tokens.mock';
import { mockPrincipal } from '$tests/mocks/identity.mock';
import { mockLifiBtcLayerswapQuote } from '$tests/mocks/lifi-btc.mock';
import { mockNearIntentsQuoteResponse } from '$tests/mocks/near-intents.mock';
import { mockRiftQuote } from '$tests/mocks/rift.mock';
import { assertNonNullish } from '@dfinity/utils';
import { fireEvent, render } from '@testing-library/svelte';
import { get, readable, writable } from 'svelte/store';

vi.mock('$lib/services/chain-fusion-swap.services', () => ({
	fetchChainFusionBtcSwap: vi.fn(),
	// The provider registries import these; the Smart Swap provider pool loads them with SwapProvider.
	fetchChainFusionBtcQuote: vi.fn(),
	fetchChainFusionEvmQuote: vi.fn(),
	fetchChainFusionIcpQuote: vi.fn(),
	fetchChainFusionSolQuote: vi.fn()
}));

// `handleBtcValidationError` is left real: the point of these cases is that the mapping
// from error type to user-facing copy actually happens, which a stub would hide.
vi.mock('$btc/services/btc-send.services', async (importOriginal) => ({
	...(await importOriginal<typeof btcSendServices>()),
	validateBtcSend: vi.fn()
}));

vi.mock('$lib/services/swap.services', () => ({
	enableSwapDestinationToken: vi.fn(),
	fetchNearIntentsBtcSwap: vi.fn()
}));

vi.mock('$lib/services/lifi-btc-swap.services', () => ({
	fetchLifiBtcSwap: vi.fn(),
	// The BTC provider registry imports these.
	fetchLifiBtcSwapQuote: vi.fn(),
	lifiBtcSupportedTokens: vi.fn()
}));

vi.mock('$lib/services/rift-swap.services', () => ({
	fetchRiftBtcSwap: vi.fn(),
	// The BTC provider registry imports these.
	fetchRiftBtcSwapQuote: vi.fn(),
	riftBtcSupportedTokens: vi.fn(),
	riftBtcSupportedDestinations: vi.fn()
}));

vi.mock('$lib/services/provider-agreements.services', () => ({
	acceptProviderAgreement: vi.fn()
}));

// The loaders behind the UTXO fee are mounted above this wizard, by `SwapBtcContexts`; the
// context store is all the wizard itself reads, so the tests populate it directly.
describe('SwapBtcWizard', () => {
	const ckBtcToken = {
		...mockValidIcCkToken,
		id: parseTokenId('ckBTC-destination'),
		symbol: 'ckBTC',
		ledgerCanisterId: IC_CKBTC_LEDGER_CANISTER_ID,
		twinToken: BTC_MAINNET_TOKEN,
		enabled: true
	};

	const depositAddress = 'bc1qminterdepositaddressforthischainfusionswap0000';

	const chainFusionOffer: SwapMappedResult = {
		provider: SwapProvider.CHAIN_FUSION,
		// 0.01 at the ck token's 8 decimals, so the review step raises no value-difference
		// warning that would gate the swap button.
		receiveAmount: 1_000_000n,
		swapDetails: {
			sourceFees: [
				{ labelPath: 'fee.text.convert_btc_network_fee', fee: 1_000n, token: BTC_MAINNET_TOKEN }
			],
			externalFees: []
		}
	};

	const nearIntentsOffer: SwapMappedResult = {
		provider: SwapProvider.NEAR_INTENTS,
		receiveAmount: 1_000_000n,
		swapDetails: mockNearIntentsQuoteResponse,
		type: undefined
	};

	// Its own selection, priced for LI.FI's deposit, memo and fee: not the loader's.
	const lifiSelection = {
		utxosFee: { ...mockUtxosFee, feeSatoshis: 2_130n },
		outputVSizes: [43, 29, 31]
	};

	const lifiOffer: SwapMappedResult = {
		provider: SwapProvider.LIFI,
		receiveAmount: 1_000_000n,
		receiveOutMinimum: 990_000n,
		swapDetails: mockLifiBtcLayerswapQuote,
		request: {
			fromChain: 20000000000001,
			toChain: 1,
			fromToken: 'bitcoin',
			toToken: '0x0000000000000000000000000000000000000000',
			fromAddress: mockBtcAddress,
			fromAmount: '1000000'
		},
		btcSelection: lifiSelection
	};

	const baseProps = {
		swapAmount: '0.01',
		receiveAmount: 0.01,
		slippageValue: '0.5',
		swapProgressStep: ProgressStepsSwap.INITIALIZATION,
		isSwapAmountsLoading: false,
		onShowTokensList: vi.fn(),
		onShowProviderList: vi.fn(),
		onClose: vi.fn(),
		onNext: vi.fn(),
		onBack: vi.fn(),
		onStartTriggerAmount: vi.fn(),
		onStopTriggerAmount: vi.fn()
	};

	const createContext = (offer: SwapMappedResult = chainFusionOffer) => {
		const context = new Map();

		const failedSwapError = writable<SwapError | undefined>(undefined);

		context.set(SWAP_CONTEXT_KEY, {
			sourceToken: readable({ ...BTC_MAINNET_TOKEN, enabled: true }),
			destinationToken: readable(ckBtcToken),
			failedSwapError,
			amountSetToMax: writable(false),
			lifiMaxFee: writable(undefined),
			sourceTokenExchangeRate: readable(60_000),
			sourceTokenBalance: readable(100_000_000n),
			destinationTokenBalance: readable(undefined),
			destinationTokenExchangeRate: readable(60_000),
			isSourceTokenIcrc2: readable(false),
			isSourceTokenPermitSupported: readable(undefined),
			setIsTokenPermitSupported: vi.fn(),
			setSourceToken: () => {},
			setDestinationToken: () => {},
			switchTokens: () => {}
		});

		const swapAmountsStore = initSwapAmountsStore();
		swapAmountsStore.setSwaps({
			swaps: [offer],
			amountForSwap: 0.01,
			selectedProvider: offer
		});
		context.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: swapAmountsStore });

		const utxosFeeStore = initUtxosFeeStore();
		utxosFeeStore.setUtxosFee({ utxosFee: mockUtxosFee, amountForFee: 0.01 });
		context.set(UTXOS_FEE_CONTEXT_KEY, { store: utxosFeeStore });

		return { context, utxosFeeStore, failedSwapError };
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockAuthStore();

		btcAddressStore.reset(ckBtcToken.id);
		btcAddressStore.set({ id: ckBtcToken.id, data: { data: depositAddress, certified: true } });

		vi.spyOn(addrDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(mockBtcAddress));
		vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);
		vi.spyOn(toasts, 'toastsError').mockImplementation(() => Symbol('toast'));
	});

	describe('rendering', () => {
		it('renders the form on the swap step', () => {
			const { context } = createContext();

			const { getByText } = render(SwapBtcWizard, {
				props: { ...baseProps, currentStep: { name: WizardStepsSwap.SWAP, title: 'Swap' } },
				context
			});

			expect(getByText(en.tokens.text.source_token_title)).toBeInTheDocument();
			expect(getByText(en.tokens.text.destination_token_title)).toBeInTheDocument();
			expect(getByText(en.swap.text.review_button)).toBeInTheDocument();
		});

		// The offer prices a single fee, which stands as its own row rather than under a
		// "Total fee" header it would only repeat.
		it('renders the review step with the fee row', () => {
			const { context } = createContext();

			const { getByText, queryByText } = render(SwapBtcWizard, {
				props: { ...baseProps, currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' } },
				context
			});

			expect(getByText(en.swap.text.swap_button)).toBeInTheDocument();
			expect(getByText(en.fee.text.convert_btc_network_fee)).toBeInTheDocument();
			expect(queryByText(en.swap.text.total_fee)).not.toBeInTheDocument();
		});

		it('renders the review step with the network fee for a NEAR Intents offer', () => {
			const { context } = createContext(nearIntentsOffer);

			const { getByText, queryByText } = render(SwapBtcWizard, {
				props: { ...baseProps, currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' } },
				context
			});

			expect(getByText(en.fee.text.network_fee)).toBeInTheDocument();
			expect(queryByText(en.swap.text.total_fee)).not.toBeInTheDocument();
		});

		// The acceptance itself happens inline on "Swap now"; the review step first has to
		// present the terms the click will accept.
		it('shows the ToS notice on review when the user has not acknowledged it yet', () => {
			const { context } = createContext(nearIntentsOffer);

			const { container } = render(SwapBtcWizard, {
				props: { ...baseProps, currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' } },
				context
			});

			// Derived from the i18n copy, parsed to its rendered text, so copy-only edits
			// cannot break this.
			const tosText =
				new DOMParser().parseFromString(en.swap.text.near_intents_tos, 'text/html').body
					.textContent ?? '';

			expect(container.textContent).toContain(tosText);
		});

		// The minting is tracked as an active user transaction, so the stepper says the swap
		// starts here and finishes in the background.
		it('renders the progress step with the background wording', () => {
			const { context } = createContext();

			const { getByText, queryByText } = render(SwapBtcWizard, {
				props: { ...baseProps, currentStep: { name: WizardStepsSwap.SWAPPING, title: 'Swap' } },
				context
			});

			expect(getByText(en.swap.text.finishing_in_background)).toBeInTheDocument();
			expect(queryByText(en.swap.text.swapping)).not.toBeInTheDocument();
		});
	});

	describe('execution', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.mocked(validateBtcSend).mockResolvedValue(undefined);
			vi.mocked(fetchChainFusionBtcSwap).mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const renderExecution = () => {
			const onClose = vi.fn();
			const onBack = vi.fn();
			const onStartTriggerAmount = vi.fn();

			const { context } = createContext();

			const result = render(SwapBtcWizard, {
				props: {
					...baseProps,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onStartTriggerAmount
				},
				context
			});

			return { ...result, onClose, onBack, onStartTriggerAmount };
		};

		it('sends the deposit to the minter address on the quoted selection', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchChainFusionBtcSwap).toHaveBeenCalledWith(
				expect.objectContaining({
					amount: '0.01',
					source: mockBtcAddress,
					depositAddress,
					network: 'mainnet',
					utxosFee: mockUtxosFee,
					// Re-resolved through the pair oracle, so the row cannot disagree with the offer
					// about which twin — and which minter — this is.
					destinationToken: ckBtcToken,
					swapId: expect.any(String)
				})
			);
		});

		it('closes the modal after a successful deposit', async () => {
			const { getByText, onClose, onBack } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		// The active-user-transaction row reports the mint's own success or failure when the
		// minter settles, so the foreground only reports what it did: broadcast the deposit.
		it('tracks a submitted event rather than a success one', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_SUBMITTED })
			);
			expect(analytics.trackEvent).not.toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_SUCCESS })
			);
		});

		// Last-line guard against another tab having reserved one of the selected UTXOs.
		it('validates the selection before broadcasting', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(validateBtcSend).toHaveBeenCalledOnce();
		});

		it('goes back without sending when the selection no longer validates', async () => {
			vi.mocked(validateBtcSend).mockRejectedValue(BtcPrepareSendError.UtxoLocked);

			const { getByText, onBack, onStartTriggerAmount } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchChainFusionBtcSwap).not.toHaveBeenCalled();
			expect(onBack).toHaveBeenCalledOnce();
			expect(onStartTriggerAmount).toHaveBeenCalledOnce();
		});

		// Silence here reads as a dead Review button: the quote refetches seconds later and
		// drops the offer, so the user never learns a pending send holds their inputs.
		it('names the reason when a pending transaction holds the selected inputs', async () => {
			vi.mocked(validateBtcSend).mockRejectedValue(
				new BtcValidationError(BtcSendValidationError.UtxoLocked)
			);

			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.send.assertion.btc_utxo_locked } })
			);
		});

		it('falls back to a generic message for a non-validation failure', async () => {
			vi.mocked(validateBtcSend).mockRejectedValue(new Error('minter unreachable'));

			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.swap.error.unexpected } })
			);
		});

		it('goes back and reports the error when the deposit fails', async () => {
			vi.mocked(fetchChainFusionBtcSwap).mockRejectedValue(new Error('signer unavailable'));

			const { getByText, onBack, onClose } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalled();
			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_ERROR })
			);
		});

		// The inputs stay reserved and the row stays for the poller, so another swap would spend
		// other coins and could deposit twice.
		it('closes, not offering the form again, when the deposit may have gone out', async () => {
			const err = new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') });
			vi.mocked(fetchChainFusionBtcSwap).mockRejectedValue(err);

			const { getByText, onBack, onClose, onStartTriggerAmount } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.send.error.btc_transaction_unconfirmed },
				err
			});
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
			expect(onStartTriggerAmount).not.toHaveBeenCalled();
		});

		it('goes back with the locked-funds message when the inputs are already reserved', async () => {
			const err = new BtcBroadcastTransactionCanisterError(
				{ UtxosAlreadyReserved: null },
				'reserved'
			);
			vi.mocked(fetchChainFusionBtcSwap).mockRejectedValue(err);

			const { getByText, onBack, onClose } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.send.assertion.btc_utxo_locked },
				err
			});
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
		});

		it('goes back, saying how long to wait, without the English detail after a rate limit', async () => {
			const err = new BtcBroadcastTransactionCanisterError(
				{ RateLimited: { max_calls: 5, window_ns: 60_000_000_000n, caller: mockPrincipal } },
				'Rate limit exceeded. Maximum of 5 calls allowed every 60 seconds.'
			);
			vi.mocked(fetchChainFusionBtcSwap).mockRejectedValue(err);

			const { getByText, onBack, onClose } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.send.error.btc_send_rate_limited.replace('$duration', '1 minute') }
			});
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
		});

		it('refuses to send when the minter deposit address is unknown', async () => {
			btcAddressStore.reset(ckBtcToken.id);

			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchChainFusionBtcSwap).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.swap.error.unexpected_missing_data } })
			);
		});

		// Only the NEAR Intents provider moves funds through a third party; a Chain Fusion
		// swap stays within the user's own minter accounts, so no agreement applies.
		it('neither requires the provider agreement nor calls the NEAR Intents path', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchChainFusionBtcSwap).toHaveBeenCalledOnce();
			expect(acceptProviderAgreement).not.toHaveBeenCalled();
			expect(fetchNearIntentsBtcSwap).not.toHaveBeenCalled();
		});
	});

	describe('NEAR Intents execution', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.mocked(validateBtcSend).mockResolvedValue(undefined);
			vi.mocked(fetchNearIntentsBtcSwap).mockResolvedValue(undefined);
			vi.mocked(acceptProviderAgreement).mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const renderExecution = () => {
			const onClose = vi.fn();
			const onBack = vi.fn();
			const onStartTriggerAmount = vi.fn();

			const { context } = createContext(nearIntentsOffer);

			const result = render(SwapBtcWizard, {
				props: {
					...baseProps,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onStartTriggerAmount
				},
				context
			});

			return { ...result, onClose, onBack, onStartTriggerAmount };
		};

		it('accepts the provider agreement before moving funds', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(acceptProviderAgreement).toHaveBeenCalledOnce();
			expect(fetchNearIntentsBtcSwap).toHaveBeenCalledOnce();

			const [acceptOrder] = vi.mocked(acceptProviderAgreement).mock.invocationCallOrder;
			const [swapOrder] = vi.mocked(fetchNearIntentsBtcSwap).mock.invocationCallOrder;

			expect(acceptOrder).toBeLessThan(swapOrder);
		});

		it('aborts without sending when the agreement cannot be persisted', async () => {
			vi.mocked(acceptProviderAgreement).mockRejectedValue(new Error('agreement save failed'));

			const { getByText, onBack, onClose, onStartTriggerAmount } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchNearIntentsBtcSwap).not.toHaveBeenCalled();
			expect(onBack).toHaveBeenCalledOnce();
			expect(onStartTriggerAmount).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.swap.error.cannot_save_provider_agreement } })
			);
		});

		it('skips the agreement step when the user already acknowledged it', async () => {
			const acknowledgedSpy = vi
				.spyOn(agreementsDerived, 'hasAcknowledgedNearIntentsSwap', 'get')
				.mockReturnValue(readable(true));

			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(acceptProviderAgreement).not.toHaveBeenCalled();
			expect(fetchNearIntentsBtcSwap).toHaveBeenCalledOnce();

			acknowledgedSpy.mockRestore();
		});

		it('sends the deposit with the quoted details and the user own address', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchNearIntentsBtcSwap).toHaveBeenCalledWith(
				expect.objectContaining({
					swapAmount: '0.01',
					slippageValue: '0.5',
					userAddress: mockBtcAddress,
					network: 'mainnet',
					utxosFee: mockUtxosFee,
					swapDetails: mockNearIntentsQuoteResponse,
					// The actual destination token, not a ck twin: NEAR Intents settles on the
					// destination chain directly.
					destinationToken: ckBtcToken
				})
			);
			expect(fetchChainFusionBtcSwap).not.toHaveBeenCalled();
		});

		// The UTXO race guard applies to any BTC send, whichever provider receives it.
		it('validates the selection before broadcasting', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(validateBtcSend).toHaveBeenCalledOnce();
		});

		it('goes back without sending when the selection no longer validates', async () => {
			vi.mocked(validateBtcSend).mockRejectedValue(BtcPrepareSendError.UtxoLocked);

			const { getByText, onBack, onStartTriggerAmount } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(fetchNearIntentsBtcSwap).not.toHaveBeenCalled();
			expect(onBack).toHaveBeenCalledOnce();
			expect(onStartTriggerAmount).toHaveBeenCalledOnce();
		});

		it('closes the modal after a successful deposit', async () => {
			const { getByText, onClose, onBack } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		// Settlement is long-running and tracked by the active-user-transaction row, so the
		// foreground only ever reports the submission.
		it('tracks a submitted event rather than a success one', async () => {
			const { getByText } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: TRACK_COUNT_SWAP_SUBMITTED,
					metadata: expect.objectContaining({ dApp: SwapProvider.NEAR_INTENTS })
				})
			);
			expect(analytics.trackEvent).not.toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_SUCCESS })
			);
		});

		it('goes back and reports the error when the deposit fails', async () => {
			vi.mocked(fetchNearIntentsBtcSwap).mockRejectedValue(new Error('signer unavailable'));

			const { getByText, onBack, onClose } = renderExecution();

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.swap.error.unexpected } })
			);
			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_ERROR })
			);
		});
	});

	describe('LI.FI execution', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.mocked(validateBtcSend).mockResolvedValue(undefined);
			vi.mocked(fetchLifiBtcSwap).mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const renderExecution = (offer: SwapMappedResult = lifiOffer) => {
			const onClose = vi.fn();
			const onBack = vi.fn();

			const { context, failedSwapError } = createContext(offer);

			const result = render(SwapBtcWizard, {
				props: {
					...baseProps,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack
				},
				context
			});

			return { ...result, onClose, onBack, failedSwapError };
		};

		const confirm = async (getByText: (text: string) => HTMLElement) => {
			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();
		};

		it("sends through LI.FI with the offer's own selection, not the loader's", async () => {
			const { getByText } = renderExecution();

			await confirm(getByText);

			expect(fetchLifiBtcSwap).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					swapAmount: '0.01',
					userAddress: mockBtcAddress,
					network: 'mainnet',
					offer: lifiOffer,
					utxosFee: lifiSelection.utxosFee,
					destinationToken: ckBtcToken
				})
			);
			expect(fetchChainFusionBtcSwap).not.toHaveBeenCalled();
			expect(fetchNearIntentsBtcSwap).not.toHaveBeenCalled();
		});

		// Its execution checks the selection against the layout of the quote it re-requests, which the
		// one-output check here would refuse; and LI.FI has no terms gate, as from EVM and Solana.
		it('leaves the selection check to its execution and asks no agreement', async () => {
			const { getByText } = renderExecution();

			await confirm(getByText);

			expect(validateBtcSend).not.toHaveBeenCalled();
			expect(acceptProviderAgreement).not.toHaveBeenCalled();
		});

		it('refuses to send an offer without its own selection', async () => {
			const { btcSelection: _, ...withoutSelection } = lifiOffer as Extract<
				SwapMappedResult,
				{ provider: SwapProvider.LIFI }
			>;

			const { getByText } = renderExecution(withoutSelection);

			await confirm(getByText);

			expect(fetchLifiBtcSwap).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.swap.error.unexpected_missing_data }
			});
		});

		it('closes after the deposit and tracks its submission', async () => {
			const { getByText, onClose, onBack } = renderExecution();

			await confirm(getByText);

			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: TRACK_COUNT_SWAP_SUBMITTED,
					metadata: expect.objectContaining({ dApp: SwapProvider.LIFI })
				})
			);
		});

		// Its execution checks the selection itself, after the wizard's one-output check is skipped.
		it('names the reason, and comes back to the form, when its execution refuses the selection', async () => {
			vi.mocked(fetchLifiBtcSwap).mockRejectedValue(
				new BtcValidationError(BtcSendValidationError.UtxoLocked)
			);

			const { getByText, onBack, onClose } = renderExecution();

			await confirm(getByText);

			expect(toasts.toastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.send.assertion.btc_utxo_locked }
			});
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
		});

		// The re-quote at confirm guarantees less than the minimum reviewed: nothing is signed, and the
		// review says to raise the max slippage, as from EVM and Solana.
		it.each([
			'Slippage exceeded. LI.FI now guarantees 980000, below the 990000 displayed.',
			'Slippage exceeded. LI.FI no longer has a route for the swap.'
		])('says to raise the max slippage, and comes back, on "%s"', async (message) => {
			vi.mocked(fetchLifiBtcSwap).mockRejectedValue(new Error(message));

			const { getByText, onBack, onClose, failedSwapError } = renderExecution();

			await confirm(getByText);

			expect(get(failedSwapError)).toEqual({
				message: replacePlaceholders(replaceOisyPlaceholders(en.swap.error.slippage_exceeded), {
					$maxSlippage: baseProps.slippageValue
				}),
				variant: 'info'
			});
			expect(toasts.toastsError).not.toHaveBeenCalled();
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
		});

		it('clears an earlier slippage message when the swap is confirmed again', async () => {
			const { getByText, failedSwapError } = renderExecution();

			failedSwapError.set({ message: 'earlier', variant: 'info' });

			await confirm(getByText);

			expect(get(failedSwapError)).toBeUndefined();
		});

		// LI.FI's error text can carry the request URL, and with it the user's addresses.
		it("reports a failure as an allow-listed category, never LI.FI's text", async () => {
			vi.mocked(fetchLifiBtcSwap).mockRejectedValue(
				new Error(`GET https://li.quest/v1/quote?fromAddress=${mockBtcAddress} failed`)
			);

			const { getByText } = renderExecution();

			await confirm(getByText);

			const errorEvent = vi
				.mocked(analytics.trackEvent)
				.mock.calls.find(([{ name }]) => name === TRACK_COUNT_SWAP_ERROR);

			assertNonNullish(errorEvent);

			const [{ metadata }] = errorEvent;

			expect(metadata).toEqual(
				expect.objectContaining({
					dApp: SwapProvider.LIFI,
					result_error_type: PLAUSIBLE_EVENT_SWAP_ERROR_TYPES.UNKNOWN
				})
			);
			expect(metadata).not.toHaveProperty('error');
			expect(JSON.stringify(metadata)).not.toContain(mockBtcAddress);
		});

		it('closes, not offering the form again, when the deposit may have gone out', async () => {
			vi.mocked(fetchLifiBtcSwap).mockRejectedValue(
				new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') })
			);

			const { getByText, onClose, onBack } = renderExecution();

			await confirm(getByText);

			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.send.error.btc_transaction_unconfirmed } })
			);
		});
	});

	describe('Rift execution', () => {
		const riftOffer: SwapMappedResult = {
			provider: SwapProvider.RIFT,
			receiveAmount: 121_475_958n,
			swapDetails: mockRiftQuote
		};

		beforeEach(() => {
			vi.useFakeTimers();
			vi.mocked(validateBtcSend).mockResolvedValue(undefined);
			vi.mocked(fetchRiftBtcSwap).mockResolvedValue(undefined);
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(mockEthAddress));
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const renderExecution = () => {
			const onClose = vi.fn();
			const onBack = vi.fn();

			const { context } = createContext(riftOffer);

			const result = render(SwapBtcWizard, {
				props: {
					...baseProps,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack
				},
				context
			});

			return { ...result, onClose, onBack };
		};

		const confirm = async (getByText: (text: string) => HTMLElement) => {
			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();
		};

		it("sends through Rift, paying out to the user's EVM address", async () => {
			const { getByText } = renderExecution();

			await confirm(getByText);

			expect(fetchRiftBtcSwap).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					swapAmount: '0.01',
					userAddress: mockBtcAddress,
					recipientAddress: mockEthAddress,
					network: 'mainnet',
					offer: riftOffer
				})
			);
			expect(fetchNearIntentsBtcSwap).not.toHaveBeenCalled();
			expect(fetchLifiBtcSwap).not.toHaveBeenCalled();
			expect(acceptProviderAgreement).not.toHaveBeenCalled();
		});

		it('closes after the deposit and tracks its submission', async () => {
			const { getByText, onClose, onBack } = renderExecution();

			await confirm(getByText);

			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: TRACK_COUNT_SWAP_SUBMITTED,
					metadata: expect.objectContaining({ dApp: SwapProvider.RIFT })
				})
			);
		});

		it("refuses to send without the user's EVM address", async () => {
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(undefined));

			const { getByText, onBack } = renderExecution();

			await confirm(getByText);

			expect(fetchRiftBtcSwap).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.swap.error.unexpected_missing_data }
			});
			expect(onBack).toHaveBeenCalledOnce();
		});

		// Nothing was sent, and the form comes back with a fresh quote.
		it('says why Rift stopped the swap, and comes back to the form', async () => {
			vi.mocked(fetchRiftBtcSwap).mockRejectedValue(new RiftSwapRefusedError('orderInFlight'));

			const { getByText, onBack, onClose } = renderExecution();

			await confirm(getByText);

			expect(toasts.toastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.swap.error.rift_order_in_flight }
			});
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
		});

		// Its row stays for the poller. The form's fresh quote would be a new order, which the row's
		// guard cannot stop, so another swap could pay a second deposit.
		it('warns and closes, not offering the form again, when the deposit may have gone out', async () => {
			const err = new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') });
			vi.mocked(fetchRiftBtcSwap).mockRejectedValue(err);

			const { getByText, onBack, onClose } = renderExecution();

			await confirm(getByText);

			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.send.error.btc_transaction_unconfirmed },
				err
			});
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		// Rift's answers can carry the user's addresses, and its refusals wrap them.
		it("reports a refusal as an allow-listed category, never Rift's text", async () => {
			vi.mocked(fetchRiftBtcSwap).mockRejectedValue(
				new RiftSwapRefusedError('orderRefused', {
					cause: new Error(`screening failed for ${mockEthAddress}`)
				})
			);

			const { getByText } = renderExecution();

			await confirm(getByText);

			const errorEvent = vi
				.mocked(analytics.trackEvent)
				.mock.calls.find(([{ name }]) => name === TRACK_COUNT_SWAP_ERROR);

			assertNonNullish(errorEvent);

			const [{ metadata }] = errorEvent;

			expect(metadata).toEqual(
				expect.objectContaining({
					dApp: SwapProvider.RIFT,
					result_error_type: PLAUSIBLE_EVENT_SWAP_ERROR_TYPES.QUOTE_REJECTED
				})
			);
			expect(metadata).not.toHaveProperty('error');
			expect(JSON.stringify(metadata)).not.toContain(mockEthAddress);
		});

		// The signer's refusal to build the deposit can name the user's address.
		it('reports any other failure as an allow-listed category, never its text', async () => {
			vi.mocked(fetchRiftBtcSwap).mockRejectedValue(
				mapSignerCanisterSendBtcError({
					BuildP2wpkhError: { InvalidSourceAddress: { address: mockBtcAddress } }
				})
			);

			const { getByText } = renderExecution();

			await confirm(getByText);

			const errorEvent = vi
				.mocked(analytics.trackEvent)
				.mock.calls.find(([{ name }]) => name === TRACK_COUNT_SWAP_ERROR);

			assertNonNullish(errorEvent);

			const [{ metadata }] = errorEvent;

			expect(metadata).toEqual(
				expect.objectContaining({
					dApp: SwapProvider.RIFT,
					result_error_type: PLAUSIBLE_EVENT_SWAP_ERROR_TYPES.UNKNOWN
				})
			);
			expect(metadata).not.toHaveProperty('error');
			expect(JSON.stringify(metadata)).not.toContain(mockBtcAddress);
		});
	});
});
