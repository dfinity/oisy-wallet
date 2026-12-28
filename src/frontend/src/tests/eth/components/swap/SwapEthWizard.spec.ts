import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import SwapEthWizard from '$eth/components/swap/SwapEthWizard.svelte';
import * as feeServices from '$eth/services/fee.services';
import * as feeStoreMod from '$eth/stores/eth-fee.store';
import {
	ETH_FEE_CONTEXT_KEY,
	initEthFeeContext,
	initEthFeeStore,
	type EthFeeStore,
	type FeeStoreData
} from '$eth/stores/eth-fee.store';
import { EthSubmissionUnconfirmedError } from '$eth/types/send';
import { SignerCanisterPaymentError } from '$lib/canisters/signer.errors';
import {
	TRACK_COUNT_SWAP_ERROR,
	TRACK_COUNT_SWAP_SUBMITTED,
	TRACK_COUNT_SWAP_SUCCESS
} from '$lib/constants/analytics.constants';
import { ZERO, ZERO_ETH_ADDRESS } from '$lib/constants/app.constants';
import { SWAP_LIFI_INSUFFICIENT_FUNDS_FOR_FEE } from '$lib/constants/test-ids.constants';
import * as addrDerived from '$lib/derived/address.derived';
import { PLAUSIBLE_EVENT_SWAP_ERROR_TYPES } from '$lib/enums/plausible';
import { ProgressStepsSwap } from '$lib/enums/progress-steps';
import { WizardStepsSwap } from '$lib/enums/wizard-steps';
import * as analytics from '$lib/services/analytics.services';
import { fetchRiftEvmSwap } from '$lib/services/rift-swap.services';
import * as swapServices from '$lib/services/swap.services';
import { balancesStore } from '$lib/stores/balances.store';
import { SWAP_AMOUNTS_CONTEXT_KEY, initSwapAmountsStore } from '$lib/stores/swap-amounts.store';
import { SWAP_CONTEXT_KEY, type LifiMaxFee, type SwapError } from '$lib/stores/swap.store';
import * as toasts from '$lib/stores/toasts.store';
import {
	LifiFeeChangedError,
	RiftSwapRefusedError,
	SwapBroadcastOutcomeUnknownError
} from '$lib/types/errors';
import { SwapProvider, VeloraSwapTypes, type SwapMappedResult } from '$lib/types/swap';
import type { Token } from '$lib/types/token';
import { lifiCarriedFeeCeiling } from '$lib/utils/lifi-fee.utils';
import SwapEthWizardStepsTest from '$tests/eth/components/swap/SwapEthWizardStepsTest.svelte';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import en from '$tests/mocks/i18n.mock';
import { mockValidIcToken } from '$tests/mocks/ic-tokens.mock';
import { mockPrincipal } from '$tests/mocks/identity.mock';
import { mockLifiQuote } from '$tests/mocks/lifi.mock';
import { mockRiftQuote } from '$tests/mocks/rift.mock';
import {
	mockNearIntentsProvider,
	mockOneSecProvider,
	mockSwapProviders,
	mockVeloraDeltaProvider,
	mockVeloraMarketProvider
} from '$tests/mocks/swap.mocks';
import { mockVeloraOptimalRate } from '$tests/mocks/velora.mock';
import type { QuoteRequestFromAmount } from '@lifi/sdk';
import { fireEvent, render } from '@testing-library/svelte';
import { get, readable, writable, type Writable } from 'svelte/store';
import type { MockInstance } from 'vitest';

const mockParseToken = vi.hoisted(() => vi.fn());

vi.mock('$lib/utils/parse.utils', () => ({
	parseToken: mockParseToken,
	tryParseToken: mockParseToken
}));

mockParseToken.mockReturnValue(ZERO);

vi.mock('$eth/providers/alchemy.providers', () => ({
	initMinedTransactionsListener: () => ({
		disconnect: async () => {}
	})
}));

const mockFetchNearIntentsEvmSwap = vi.fn();
const mockFetchVeloraDeltaSwap = vi.fn();
const mockFetchVeloraMarketSwap = vi.fn();
const mockFetchOneSecEvmToIcpSwap = vi.fn();

vi.mock('$lib/services/swap.services', () => ({
	fetchNearIntentsEvmSwap: (...args: unknown[]) => mockFetchNearIntentsEvmSwap(...args),
	fetchVeloraDeltaSwap: (...args: unknown[]) => mockFetchVeloraDeltaSwap(...args),
	fetchVeloraMarketSwap: (...args: unknown[]) => mockFetchVeloraMarketSwap(...args),
	fetchOneSecEvmToIcpSwap: (...args: unknown[]) => mockFetchOneSecEvmToIcpSwap(...args)
}));

const mockFetchLifiEvmSwap = vi.fn();
const mockLifiQuoteFeeCeiling = vi.fn();
const mockLifiApprovalTransactions = vi.fn();

vi.mock('$lib/services/lifi-evm-swap.services', () => ({
	fetchLifiEvmSwap: (...args: unknown[]) => mockFetchLifiEvmSwap(...args),
	lifiQuoteFeeCeiling: (...args: unknown[]) => mockLifiQuoteFeeCeiling(...args),
	lifiApprovalTransactions: (...args: unknown[]) => mockLifiApprovalTransactions(...args)
}));

const mockAcceptProviderAgreement = vi.fn();

vi.mock('$lib/services/rift-swap.services', () => ({
	fetchRiftEvmSwap: vi.fn(),
	// The provider registries import these.
	fetchRiftEvmSwapQuote: vi.fn(),
	riftEvmSupportedDestinations: vi.fn(),
	fetchRiftBtcSwapQuote: vi.fn(),
	riftBtcSupportedTokens: vi.fn(),
	riftBtcSupportedDestinations: vi.fn()
}));

vi.mock('$lib/services/provider-agreements.services', () => ({
	acceptProviderAgreement: (...args: unknown[]) => mockAcceptProviderAgreement(...args)
}));

vi.mock('$env/rest/near-intents.env', () => ({
	NEAR_INTENTS_SWAP_ENABLED: true,
	NEAR_INTENTS_BTC_SWAP_ENABLED: true,
	NEAR_INTENTS_XRP_SWAP_ENABLED: false
}));

const mockToken = { ...mockValidErc20Token, network: ETHEREUM_NETWORK, enabled: true };
const mockDestToken = { ...ETHEREUM_TOKEN, enabled: true };

const BASE_PROPS = {
	swapAmount: '1',
	receiveAmount: 2,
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

describe('SwapEthWizard', () => {
	const createContext = ({
		swaps,
		selectedProvider,
		isPermitSupported
	}: {
		swaps: SwapMappedResult[];
		selectedProvider: SwapMappedResult;
		isPermitSupported?: boolean;
	}) => {
		const mockContext = new Map([]);

		mockContext.set(SWAP_CONTEXT_KEY, {
			sourceToken: readable(mockToken),
			destinationToken: readable(mockDestToken),
			failedSwapError: writable(undefined),
			amountSetToMax: writable(false),
			lifiMaxFee: writable(undefined),
			sourceTokenExchangeRate: readable(10),
			sourceTokenBalance: readable(undefined),
			destinationTokenBalance: readable(undefined),
			destinationTokenExchangeRate: readable(20),
			isSourceTokenIcrc2: readable(false),
			isSourceTokenPermitSupported: readable(isPermitSupported ?? undefined),
			setIsTokenPermitSupported: vi.fn(),
			setSourceToken: () => {},
			setDestinationToken: () => {},
			switchTokens: () => {}
		});

		const swapAmountsStore = initSwapAmountsStore();
		swapAmountsStore.setSwaps({
			swaps,
			amountForSwap: 1,
			selectedProvider
		});

		mockContext.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: swapAmountsStore });

		mockContext.set(
			ETH_FEE_CONTEXT_KEY,
			initEthFeeContext({
				feeStore: initEthFeeStore(),
				feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
				feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
				feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals)
			})
		);

		return { mockContext, swapAmountsStore };
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockAuthStore();
	});

	const renderWithStep = ({
		step,
		context,
		propsOverride
	}: {
		step: WizardStepsSwap;
		context: Map<unknown, unknown>;
		propsOverride?: Record<string, unknown>;
	}) =>
		render(SwapEthWizard, {
			props: {
				...BASE_PROPS,
				currentStep: { name: step, title: 'Swap' },
				...propsOverride
			},
			context
		});

	describe('fee observation', () => {
		let addressSpy: MockInstance;
		let feeDataSpy: MockInstance;
		let storeSpy: MockInstance;

		// The wizard builds its own fee store, so hand it one this test can seed: a fee already held
		// is what the swap step leaves behind, since the modal keeps the wizard mounted across steps.
		const withFee = (fee: FeeStoreData) => {
			const state: Writable<FeeStoreData> = writable(fee);
			const store: EthFeeStore = { subscribe: state.subscribe, setFee: (v) => state.set(v) };
			storeSpy = vi.spyOn(feeStoreMod, 'initEthFeeStore').mockReturnValue(store);
		};

		const held: FeeStoreData = { gas: 21_000n, maxFeePerGas: 100n, maxPriorityFeePerGas: 5n };

		beforeEach(() => {
			vi.useFakeTimers();
			// The fee fetch bails out before the request without an address of its own.
			addressSpy = vi
				.spyOn(addrDerived, 'ethAddress', 'get')
				.mockReturnValue(readable('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'));
			feeDataSpy = vi
				.spyOn(feeServices, 'getEthFeeDataWithProvider')
				.mockRejectedValue(new Error('offline'));
		});

		afterEach(() => {
			// `clearAllMocks` between tests only drops call history, so these implementations would
			// otherwise stay installed and keep later tests in this file rejecting their fee fetches.
			addressSpy.mockRestore();
			feeDataSpy.mockRestore();
			storeSpy?.mockRestore();

			vi.clearAllTimers();
			vi.useRealTimers();
		});

		const renderAt = (step: WizardStepsSwap) => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			return renderWithStep({ step, context: mockContext });
		};

		it('keeps fetching the fee on the swap step', async () => {
			withFee(held);

			renderAt(WizardStepsSwap.SWAP);

			await vi.runOnlyPendingTimersAsync();

			expect(feeServices.getEthFeeDataWithProvider).toHaveBeenCalled();
		});

		it('freezes the fee on the review step', async () => {
			withFee(held);

			renderAt(WizardStepsSwap.REVIEW);

			await vi.runOnlyPendingTimersAsync();

			// The swap was quoted against the fee in hand; a fresh sample would move the total the
			// user is looking at, and a spike right before "Swap now" would be signed as is.
			expect(feeServices.getEthFeeDataWithProvider).not.toHaveBeenCalled();
		});

		it('drops a fetch scheduled before the review step was reached', async () => {
			withFee(held);

			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { rerender } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			// Scheduled while observing but not yet fired: refusing to schedule cannot help here.
			expect(feeServices.getEthFeeDataWithProvider).not.toHaveBeenCalled();

			await rerender({
				...BASE_PROPS,
				currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' }
			});

			await vi.runOnlyPendingTimersAsync();

			expect(feeServices.getEthFeeDataWithProvider).not.toHaveBeenCalled();
		});

		it('still fetches once on the review step when no fee is held', async () => {
			withFee(undefined);

			renderAt(WizardStepsSwap.REVIEW);

			await vi.runOnlyPendingTimersAsync();

			// Freezing an empty store would leave the step with nothing to show or sign, and nothing
			// left running to fill it.
			expect(feeServices.getEthFeeDataWithProvider).toHaveBeenCalled();
		});
	});

	describe('basic rendering', () => {
		it('renders SwapEthForm on SWAP step', () => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.tokens.text.source_token_title)).toBeInTheDocument();
			expect(getByText(en.tokens.text.destination_token_title)).toBeInTheDocument();
			expect(getByText(en.swap.text.review_button)).toBeInTheDocument();
			expect(getByText(en.core.text.cancel)).toBeInTheDocument();
		});

		it('renders swap provider information', () => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.swap.text.smart_swap)).toBeInTheDocument();
		});

		it('renders fee information', () => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.fee.text.total_fee)).toBeInTheDocument();
		});

		it('renders token input fields', () => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { container } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			const tokenInputs = container.querySelectorAll(
				'input[data-tid="token-input-currency-token"]'
			);

			expect(tokenInputs).toHaveLength(2);
		});

		it('renders switch tokens button', () => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { container } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			const switchButton = container.querySelector('[data-tid="swap-switch-tokens-button"]');

			expect(switchButton).toBeInTheDocument();
		});

		it('renders SwapProgress on SWAPPING step', () => {
			const { mockContext } = createContext({
				swaps: mockSwapProviders,
				selectedProvider: mockSwapProviders[0]
			});

			const { container } = renderWithStep({
				step: WizardStepsSwap.SWAPPING,
				context: mockContext
			});

			expect(container).toBeInTheDocument();
		});
	});

	describe('provider-specific rendering', () => {
		it('shows approval fee when Velora MARKET is selected with non-default token', () => {
			const { mockContext } = createContext({
				swaps: [mockVeloraMarketProvider],
				selectedProvider: mockVeloraMarketProvider
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.fee.text.total_fee)).toBeInTheDocument();
		});

		it('shows gasless fee when Velora DELTA is selected and permit is supported', () => {
			const { mockContext } = createContext({
				swaps: [mockVeloraDeltaProvider],
				selectedProvider: mockVeloraDeltaProvider,
				isPermitSupported: true
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.swap.text.gasless)).toBeInTheDocument();
		});

		it('does not show gasless fee when Velora MARKET is selected', () => {
			const { mockContext } = createContext({
				swaps: [mockVeloraMarketProvider],
				selectedProvider: mockVeloraMarketProvider,
				isPermitSupported: true
			});

			const { queryByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(queryByText(en.swap.text.gasless)).not.toBeInTheDocument();
		});

		it('does not show gasless fee when NEAR Intents is selected even with permit support', () => {
			const { mockContext } = createContext({
				swaps: [mockNearIntentsProvider, mockVeloraDeltaProvider],
				selectedProvider: mockNearIntentsProvider,
				isPermitSupported: true
			});

			const { queryByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(queryByText(en.swap.text.gasless)).not.toBeInTheDocument();
		});

		it('derives isApproveNeeded from selectedProvider, not swaps[0]', () => {
			const { mockContext } = createContext({
				swaps: [mockNearIntentsProvider, mockVeloraMarketProvider],
				selectedProvider: mockVeloraMarketProvider
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.fee.text.total_fee)).toBeInTheDocument();
		});

		it('derives isGasless from selectedProvider, not swaps[0]', () => {
			const { mockContext } = createContext({
				swaps: [mockVeloraMarketProvider, mockVeloraDeltaProvider],
				selectedProvider: mockVeloraDeltaProvider,
				isPermitSupported: true
			});

			const { getByText } = renderWithStep({ step: WizardStepsSwap.SWAP, context: mockContext });

			expect(getByText(en.swap.text.gasless)).toBeInTheDocument();
		});
	});

	describe('swap execution', () => {
		const mockEthAddress = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

		const veloraSwapProviders: SwapMappedResult[] = [
			{
				provider: SwapProvider.VELORA,
				receiveAmount: 1000000000n,
				type: VeloraSwapTypes.MARKET,
				swapDetails: mockVeloraOptimalRate
			}
		];

		let feeState: Writable<FeeStoreData>;
		let feeStore: EthFeeStore;

		beforeEach(() => {
			vi.useFakeTimers();

			feeState = writable({
				gas: 100n,
				maxFeePerGas: 2_000_000n,
				maxPriorityFeePerGas: 1_000_000n
			});
			feeStore = {
				subscribe: feeState.subscribe,
				setFee: vi.fn((partial) => {
					feeState.update((cur) => ({ ...cur, ...partial }));
				})
			};

			vi.spyOn(feeStoreMod, 'initEthFeeStore').mockReturnValue(feeStore);
			vi.spyOn(feeStoreMod, 'initEthFeeContext').mockImplementation((ctx) => ({
				...ctx,
				maxGasFee: readable(undefined),
				minGasFee: readable(undefined),
				estimatedGasFee: readable(undefined),
				feePrioritiesStore: writable(undefined)
			}));
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(mockEthAddress));
			vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);
			vi.spyOn(toasts, 'toastsError').mockImplementation(() => Symbol('toast'));
			vi.spyOn(swapServices, 'fetchVeloraMarketSwap').mockResolvedValue(undefined);
			vi.spyOn(swapServices, 'fetchVeloraDeltaSwap').mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const createExecutionContext = () => {
			const executionSwapAmountsStore = initSwapAmountsStore();
			executionSwapAmountsStore.setSwaps({
				swaps: veloraSwapProviders,
				amountForSwap: 1,
				selectedProvider: veloraSwapProviders[0]
			});

			const failedSwapError = writable<SwapError | undefined>(undefined);

			const ctx = new Map();

			ctx.set(SWAP_CONTEXT_KEY, {
				sourceToken: readable(mockToken),
				destinationToken: readable(mockDestToken),
				failedSwapError,
				amountSetToMax: writable(false),
				lifiMaxFee: writable(undefined),
				sourceTokenExchangeRate: readable(10),
				sourceTokenBalance: readable(undefined),
				destinationTokenBalance: readable(undefined),
				destinationTokenExchangeRate: readable(20),
				isSourceTokenIcrc2: readable(false),
				isSourceTokenPermitSupported: readable(false),
				setSourceToken: () => {},
				setDestinationToken: () => {},
				setIsTokenPermitSupported: () => {},
				switchTokens: () => {}
			});

			ctx.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: executionSwapAmountsStore });

			ctx.set(
				feeStoreMod.ETH_FEE_CONTEXT_KEY,
				feeStoreMod.initEthFeeContext({
					feeStore,
					feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
					feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
					feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals)
				})
			);

			return { ctx, failedSwapError };
		};

		const renderExecution = () => {
			const onClose = vi.fn();
			const onBack = vi.fn();
			const onStartTriggerAmount = vi.fn();

			const { ctx, failedSwapError } = createExecutionContext();

			const result = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount,
					onStopTriggerAmount: vi.fn()
				},
				context: ctx
			});

			return { ...result, onClose, onBack, onStartTriggerAmount, failedSwapError };
		};

		it('calls onClose after successful swap', async () => {
			const { getByRole, getByText, onClose, onBack, queryByRole } = renderExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(getByRole('checkbox'));
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(swapServices.fetchVeloraMarketSwap).toHaveBeenCalledOnce();
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		it('reports the swap as submitted, leaving success to the active-transaction poller', async () => {
			const trackEventSpy = vi.spyOn(analytics, 'trackEvent');

			const { getByRole, getByText, queryByRole } = renderExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(getByRole('checkbox'));
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(trackEventSpy).toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_SUBMITTED })
			);
			expect(trackEventSpy).not.toHaveBeenCalledWith(
				expect.objectContaining({ name: TRACK_COUNT_SWAP_SUCCESS })
			);
		});

		it('surfaces the failure on the review page when the swap fails', async () => {
			vi.spyOn(swapServices, 'fetchVeloraMarketSwap').mockRejectedValue(new Error('Swap failed'));

			const { getByRole, getByText, onClose, onBack, queryByRole, failedSwapError } =
				renderExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(getByRole('checkbox'));
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(toasts.toastsError).not.toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.swap.error.unexpected } })
			);
			expect(get(failedSwapError)).toEqual({
				message: en.swap.error.failed_unexpectedly,
				variant: 'error'
			});
		});

		it('shows the usage-credits text on the review page when OISY can’t cover the signature', async () => {
			vi.spyOn(swapServices, 'fetchVeloraMarketSwap').mockRejectedValue(
				new SignerCanisterPaymentError({
					LedgerWithdrawFromError: {
						ledger: mockPrincipal,
						error: { InsufficientAllowance: { allowance: 10n } }
					}
				})
			);

			const { getByRole, getByText, onClose, onBack, queryByRole, failedSwapError } =
				renderExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(getByRole('checkbox'));
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(get(failedSwapError)).toEqual({
				message: en.core.error.usage_credits_insufficient,
				variant: 'error'
			});
		});

		it('shows a slippage message instead of the generic toast when the swap fails with slippage exceeded', async () => {
			vi.spyOn(swapServices, 'fetchVeloraMarketSwap').mockRejectedValue(
				new Error('Slippage exceeded. Try again with a higher tolerance.')
			);

			const { getByRole, getByText, queryByRole, failedSwapError } = renderExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(getByRole('checkbox'));
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(toasts.toastsError).not.toHaveBeenCalledWith(
				expect.objectContaining({ msg: { text: en.swap.error.unexpected } })
			);

			const error = get(failedSwapError);

			expect(error?.variant).toBe('info');
			expect(error?.message).toContain('0.5');
		});

		// The swap may have reached the network: swapped again from the review, it would be signed
		// with the next nonce, and both could execute.
		it.each([
			{
				failure: 'every provider failed its submission',
				err: new EthSubmissionUnconfirmedError(new Error('Internal error'))
			},
			{
				failure: 'its broadcast outcome is unknown',
				err: new SwapBroadcastOutcomeUnknownError({ cause: new Error('Internal error') })
			}
		])('closes with the could-not-confirm toast when $failure', async ({ err }) => {
			vi.spyOn(toasts, 'toastsErrorNoTrace').mockImplementation(() => Symbol('toast'));
			vi.spyOn(swapServices, 'fetchVeloraMarketSwap').mockRejectedValue(err);

			const { getByRole, getByText, onClose, onBack, queryByRole, failedSwapError } =
				renderExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(getByRole('checkbox'));
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
			expect(toasts.toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.send.error.ethereum_transaction_unconfirmed },
				err
			});
			expect(get(failedSwapError)).toBeUndefined();
		});

		it('requires confirmation before enabling swap for high negative value difference', async () => {
			const onClose = vi.fn();
			const onBack = vi.fn();

			const { getByRole, getByText } = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					receiveAmount: 0.1,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount: vi.fn(),
					onStopTriggerAmount: vi.fn()
				},
				context: createExecutionContext().ctx
			});

			const swapButton = getByText(en.swap.text.swap_button).closest('button');

			expect(swapButton).toBeDisabled();

			await fireEvent.click(getByRole('checkbox'));

			expect(swapButton).toBeEnabled();
		});
	});

	describe('Near Intents swap with provider agreement', () => {
		const mockEthAddress = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

		const nearIntentsSwapProviders: SwapMappedResult[] = [mockNearIntentsProvider];

		let feeState: Writable<FeeStoreData>;
		let feeStore: EthFeeStore;

		beforeEach(() => {
			vi.useFakeTimers();

			feeState = writable({
				gas: 100n,
				maxFeePerGas: 2_000_000n,
				maxPriorityFeePerGas: 1_000_000n
			});
			feeStore = {
				subscribe: feeState.subscribe,
				setFee: vi.fn((partial) => {
					feeState.update((cur) => ({ ...cur, ...partial }));
				})
			};

			vi.spyOn(feeStoreMod, 'initEthFeeStore').mockReturnValue(feeStore);
			vi.spyOn(feeStoreMod, 'initEthFeeContext').mockImplementation((ctx) => ({
				...ctx,
				maxGasFee: readable(undefined),
				minGasFee: readable(undefined),
				estimatedGasFee: readable(undefined),
				feePrioritiesStore: writable(undefined)
			}));
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(mockEthAddress));
			vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);
			vi.spyOn(toasts, 'toastsError').mockImplementation(() => Symbol('toast'));
			mockAcceptProviderAgreement.mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const createNearIntentsExecutionContext = () => {
			const executionSwapAmountsStore = initSwapAmountsStore();
			executionSwapAmountsStore.setSwaps({
				swaps: nearIntentsSwapProviders,
				amountForSwap: 1,
				selectedProvider: nearIntentsSwapProviders[0]
			});

			const ctx = new Map();

			ctx.set(SWAP_CONTEXT_KEY, {
				sourceToken: readable(mockToken),
				destinationToken: readable(mockDestToken),
				failedSwapError: writable(undefined),
				amountSetToMax: writable(false),
				lifiMaxFee: writable(undefined),
				sourceTokenExchangeRate: readable(10),
				sourceTokenBalance: readable(undefined),
				destinationTokenBalance: readable(undefined),
				destinationTokenExchangeRate: readable(20),
				isSourceTokenIcrc2: readable(false),
				isSourceTokenPermitSupported: readable(false),
				setSourceToken: () => {},
				setDestinationToken: () => {},
				setIsTokenPermitSupported: () => {},
				switchTokens: () => {}
			});

			ctx.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: executionSwapAmountsStore });

			ctx.set(
				feeStoreMod.ETH_FEE_CONTEXT_KEY,
				feeStoreMod.initEthFeeContext({
					feeStore,
					feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
					feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
					feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals)
				})
			);

			return ctx;
		};

		const renderNearIntentsExecution = () => {
			const onClose = vi.fn();
			const onBack = vi.fn();
			const onStartTriggerAmount = vi.fn();

			const result = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount,
					onStopTriggerAmount: vi.fn()
				},
				context: createNearIntentsExecutionContext()
			});

			return { ...result, onClose, onBack, onStartTriggerAmount };
		};

		it('calls acceptProviderAgreement before Near Intents swap', async () => {
			const { getByText, queryByRole } = renderNearIntentsExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(mockAcceptProviderAgreement).toHaveBeenCalledOnce();
			expect(mockFetchNearIntentsEvmSwap).toHaveBeenCalledOnce();
		});

		it('aborts swap and calls onBack when acceptProviderAgreement fails', async () => {
			mockAcceptProviderAgreement.mockRejectedValueOnce(new Error('Agreement save failed'));

			const { getByText, onBack, onStartTriggerAmount, queryByRole } = renderNearIntentsExecution();

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(mockFetchNearIntentsEvmSwap).not.toHaveBeenCalled();
			expect(onBack).toHaveBeenCalledOnce();
			expect(onStartTriggerAmount).toHaveBeenCalledOnce();
			expect(toasts.toastsError).toHaveBeenCalledWith(
				expect.objectContaining({
					msg: { text: en.swap.error.cannot_save_provider_agreement }
				})
			);
		});

		it('does not call acceptProviderAgreement for non-Near Intents swap', async () => {
			const veloraSwapProviders: SwapMappedResult[] = [
				{
					provider: SwapProvider.VELORA,
					receiveAmount: 1000000000n,
					type: VeloraSwapTypes.MARKET,
					swapDetails: mockVeloraOptimalRate
				}
			];

			const executionSwapAmountsStore = initSwapAmountsStore();
			executionSwapAmountsStore.setSwaps({
				swaps: veloraSwapProviders,
				amountForSwap: 1,
				selectedProvider: veloraSwapProviders[0]
			});

			const ctx = new Map();

			ctx.set(SWAP_CONTEXT_KEY, {
				sourceToken: readable(mockToken),
				destinationToken: readable(mockDestToken),
				failedSwapError: writable(undefined),
				amountSetToMax: writable(false),
				lifiMaxFee: writable(undefined),
				sourceTokenExchangeRate: readable(10),
				sourceTokenBalance: readable(undefined),
				destinationTokenBalance: readable(undefined),
				destinationTokenExchangeRate: readable(20),
				isSourceTokenIcrc2: readable(false),
				isSourceTokenPermitSupported: readable(false),
				setSourceToken: () => {},
				setDestinationToken: () => {},
				setIsTokenPermitSupported: () => {},
				switchTokens: () => {}
			});

			ctx.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: executionSwapAmountsStore });

			ctx.set(
				feeStoreMod.ETH_FEE_CONTEXT_KEY,
				feeStoreMod.initEthFeeContext({
					feeStore,
					feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
					feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
					feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals)
				})
			);

			vi.spyOn(swapServices, 'fetchVeloraMarketSwap').mockResolvedValue(undefined);

			const { getByText, queryByRole } = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' }
				},
				context: ctx
			});

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(mockAcceptProviderAgreement).not.toHaveBeenCalled();
		});
	});

	describe('OneSec EVM→ICP swap', () => {
		const mockEthAddress = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		const mockIcDestToken = { ...mockValidIcToken, enabled: true };

		const oneSecSwapProviders: SwapMappedResult[] = [mockOneSecProvider];

		let feeState: Writable<FeeStoreData>;
		let feeStore: EthFeeStore;

		beforeEach(() => {
			vi.useFakeTimers();

			feeState = writable({
				gas: 100n,
				maxFeePerGas: 2_000_000n,
				maxPriorityFeePerGas: 1_000_000n
			});
			feeStore = {
				subscribe: feeState.subscribe,
				setFee: vi.fn((partial) => {
					feeState.update((cur) => ({ ...cur, ...partial }));
				})
			};

			vi.spyOn(feeStoreMod, 'initEthFeeStore').mockReturnValue(feeStore);
			vi.spyOn(feeStoreMod, 'initEthFeeContext').mockImplementation((ctx) => ({
				...ctx,
				maxGasFee: readable(undefined),
				minGasFee: readable(undefined),
				estimatedGasFee: readable(undefined),
				feePrioritiesStore: writable(undefined)
			}));
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(mockEthAddress));
			vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);
			vi.spyOn(toasts, 'toastsError').mockImplementation(() => Symbol('toast'));
			mockFetchOneSecEvmToIcpSwap.mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const createOneSecExecutionContext = (destinationToken: Token = mockIcDestToken) => {
			const executionSwapAmountsStore = initSwapAmountsStore();
			executionSwapAmountsStore.setSwaps({
				swaps: oneSecSwapProviders,
				amountForSwap: 1,
				selectedProvider: oneSecSwapProviders[0]
			});

			const ctx = new Map();

			// A failed swap surfaces here, in the form's own error area, rather than as a toast.
			const failedSwapError: Writable<SwapError | undefined> = writable(undefined);

			ctx.set(SWAP_CONTEXT_KEY, {
				sourceToken: readable(mockToken),
				destinationToken: readable(destinationToken),
				failedSwapError,
				amountSetToMax: writable(false),
				lifiMaxFee: writable(undefined),
				sourceTokenExchangeRate: readable(10),
				sourceTokenBalance: readable(undefined),
				destinationTokenBalance: readable(undefined),
				destinationTokenExchangeRate: readable(20),
				isSourceTokenIcrc2: readable(false),
				isSourceTokenPermitSupported: readable(false),
				setSourceToken: () => {},
				setDestinationToken: () => {},
				setIsTokenPermitSupported: () => {},
				switchTokens: () => {}
			});

			ctx.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: executionSwapAmountsStore });

			ctx.set(
				feeStoreMod.ETH_FEE_CONTEXT_KEY,
				feeStoreMod.initEthFeeContext({
					feeStore,
					feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
					feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
					feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals)
				})
			);

			return { ctx, failedSwapError };
		};

		it('calls fetchOneSecEvmToIcpSwap and closes on success', async () => {
			const onClose = vi.fn();
			const onBack = vi.fn();

			const { getByText, queryByRole } = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount: vi.fn(),
					onStopTriggerAmount: vi.fn()
				},
				context: createOneSecExecutionContext().ctx
			});

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(mockFetchOneSecEvmToIcpSwap).toHaveBeenCalledOnce();
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		it('calls onBack when fetchOneSecEvmToIcpSwap fails', async () => {
			mockFetchOneSecEvmToIcpSwap.mockRejectedValueOnce(new Error('Bridge failed'));

			const onClose = vi.fn();
			const onBack = vi.fn();

			const { ctx, failedSwapError } = createOneSecExecutionContext();

			const { getByText, queryByRole } = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount: vi.fn(),
					onStopTriggerAmount: vi.fn()
				},
				context: ctx
			});

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(get(failedSwapError)?.message).toBe(en.swap.error.failed_unexpectedly);
		});

		it('shows error and calls onBack when destination is not an ICP token', async () => {
			const onBack = vi.fn();
			const onStartTriggerAmount = vi.fn();

			const { getByText, queryByRole } = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount,
					onStopTriggerAmount: vi.fn()
				},
				context: createOneSecExecutionContext(mockDestToken).ctx
			});

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			expect(mockFetchOneSecEvmToIcpSwap).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalled();
			expect(onBack).toHaveBeenCalledOnce();
			expect(onStartTriggerAmount).toHaveBeenCalledOnce();
		});
	});

	describe('Rift swap from EVM', () => {
		const mockEthAddress = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		const btcToken = { ...BTC_MAINNET_TOKEN, enabled: true };
		const ethToken = { ...ETHEREUM_TOKEN, enabled: true };

		const riftOffer: SwapMappedResult = {
			provider: SwapProvider.RIFT,
			receiveAmount: 150_000n,
			swapDetails: mockRiftQuote
		};

		let feeState: Writable<FeeStoreData>;
		let feeStore: EthFeeStore;

		beforeEach(() => {
			vi.useFakeTimers();

			feeState = writable({
				gas: 65_000n,
				maxFeePerGas: 2_000_000n,
				maxPriorityFeePerGas: 1_000_000n
			});
			feeStore = {
				subscribe: feeState.subscribe,
				setFee: vi.fn((partial) => {
					feeState.update((cur) => ({ ...cur, ...partial }));
				})
			};

			vi.spyOn(feeStoreMod, 'initEthFeeStore').mockReturnValue(feeStore);
			vi.spyOn(feeStoreMod, 'initEthFeeContext').mockImplementation((ctx) => ({
				...ctx,
				maxGasFee: readable(undefined),
				minGasFee: readable(undefined),
				estimatedGasFee: readable(undefined),
				feePrioritiesStore: writable(undefined)
			}));
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(mockEthAddress));
			vi.spyOn(addrDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(mockBtcAddress));
			vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);
			vi.spyOn(toasts, 'toastsError').mockImplementation(() => Symbol('toast'));
			vi.mocked(fetchRiftEvmSwap).mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const createRiftContext = ({ destinationToken }: { destinationToken: Token }) => {
			const executionSwapAmountsStore = initSwapAmountsStore();
			executionSwapAmountsStore.setSwaps({
				swaps: [riftOffer],
				amountForSwap: 1,
				selectedProvider: riftOffer
			});

			const ctx = new Map();
			const failedSwapError: Writable<SwapError | undefined> = writable(undefined);

			ctx.set(SWAP_CONTEXT_KEY, {
				sourceToken: readable(mockToken),
				destinationToken: readable(destinationToken),
				failedSwapError,
				amountSetToMax: writable(false),
				lifiMaxFee: writable(undefined),
				sourceTokenExchangeRate: readable(10),
				sourceTokenBalance: readable(undefined),
				destinationTokenBalance: readable(undefined),
				destinationTokenExchangeRate: readable(20),
				isSourceTokenIcrc2: readable(false),
				isSourceTokenPermitSupported: readable(false),
				setSourceToken: () => {},
				setDestinationToken: () => {},
				setIsTokenPermitSupported: () => {},
				switchTokens: () => {}
			});

			ctx.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: executionSwapAmountsStore });

			ctx.set(
				feeStoreMod.ETH_FEE_CONTEXT_KEY,
				feeStoreMod.initEthFeeContext({
					feeStore,
					feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
					feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
					feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals)
				})
			);

			return { ctx, failedSwapError };
		};

		const confirm = async ({ destinationToken = btcToken }: { destinationToken?: Token } = {}) => {
			const onClose = vi.fn();
			const onBack = vi.fn();
			const { ctx, failedSwapError } = createRiftContext({ destinationToken });

			const { getByText, queryByRole } = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount: vi.fn(),
					onStopTriggerAmount: vi.fn()
				},
				context: ctx
			});

			const valueDifferenceCheckbox = queryByRole('checkbox');
			if (valueDifferenceCheckbox) {
				await fireEvent.click(valueDifferenceCheckbox);
			}

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();

			return { onClose, onBack, failedSwapError };
		};

		it("sends through Rift, paying out to the user's BTC address, and closes", async () => {
			const { onClose, onBack } = await confirm();

			expect(fetchRiftEvmSwap).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					destinationToken: btcToken,
					userAddress: mockEthAddress,
					recipientAddress: mockBtcAddress,
					offer: riftOffer,
					gas: 65_000n,
					maxFeePerGas: 2_000_000n,
					maxPriorityFeePerGas: 1_000_000n
				})
			);
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		it("sends to an EVM token through Rift, paying out to the user's EVM address, without needing their BTC one", async () => {
			vi.spyOn(addrDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(undefined));

			const { onClose, onBack } = await confirm({ destinationToken: ethToken });

			expect(fetchRiftEvmSwap).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					destinationToken: ethToken,
					userAddress: mockEthAddress,
					recipientAddress: mockEthAddress,
					offer: riftOffer
				})
			);
			expect(onClose).toHaveBeenCalledOnce();
			expect(onBack).not.toHaveBeenCalled();
		});

		it("refuses to send without the user's BTC address", async () => {
			vi.spyOn(addrDerived, 'btcAddressMainnet', 'get').mockReturnValue(readable(undefined));

			const { onBack } = await confirm();

			expect(fetchRiftEvmSwap).not.toHaveBeenCalled();
			expect(toasts.toastsError).toHaveBeenCalledWith({
				msg: { text: en.swap.error.unexpected_missing_data }
			});
			expect(onBack).toHaveBeenCalledOnce();
		});

		// A node's refusal of the deposit can carry the signed transaction or the user's address.
		it('reports any other failure as an allow-listed category, never its text', async () => {
			vi.mocked(fetchRiftEvmSwap).mockRejectedValue(
				new Error(`replacement fee too low: 0x02f8${mockEthAddress.slice(2)}`)
			);

			await confirm();

			const errorEvent = vi
				.mocked(analytics.trackEvent)
				.mock.calls.find(([{ name }]) => name === TRACK_COUNT_SWAP_ERROR);

			expect(errorEvent?.[0].metadata).toEqual(
				expect.objectContaining({
					dApp: SwapProvider.RIFT,
					result_error_type: PLAUSIBLE_EVENT_SWAP_ERROR_TYPES.UNKNOWN
				})
			);
			expect(errorEvent?.[0].metadata).not.toHaveProperty('error');
			expect(JSON.stringify(errorEvent?.[0].metadata)).not.toContain(mockEthAddress.slice(2));
		});

		// Nothing was signed; Rift's answers can carry the user's addresses, which its refusals wrap.
		it('says why Rift stopped the swap, reported as an allow-listed category', async () => {
			vi.mocked(fetchRiftEvmSwap).mockRejectedValue(new RiftSwapRefusedError('orderUnverified'));

			const { onBack, onClose, failedSwapError } = await confirm();

			expect(get(failedSwapError)?.message).toBe(en.swap.error.rift_order_unverified);
			expect(onBack).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					metadata: expect.objectContaining({
						dApp: SwapProvider.RIFT,
						result_error_type: PLAUSIBLE_EVENT_SWAP_ERROR_TYPES.QUOTE_REJECTED
					})
				})
			);
		});
	});

	describe('LI.FI swap', () => {
		const mockEthAddress = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		// 0.002 ETH for the swap transaction, 0.001 ETH per approval.
		const quoteFeeCeiling = 2_000_000_000_000_000n;
		const approvalFee = 1_000_000_000_000_000n;

		// What pays the fee of an ERC-20 source.
		const setNativeBalance = (balance: bigint) =>
			balancesStore.set({ id: ETHEREUM_TOKEN.id, data: { data: balance, certified: true } });

		const lifiOffer = {
			provider: SwapProvider.LIFI,
			receiveAmount: 25_003_034n,
			receiveOutMinimum: 24_878_019n,
			swapDetails: mockLifiQuote,
			request: { fromChain: 1, fromAmount: '1' } as QuoteRequestFromAmount
		} satisfies SwapMappedResult;

		let feeState: Writable<FeeStoreData>;
		let feeStore: EthFeeStore;

		beforeEach(() => {
			vi.useFakeTimers();

			feeState = writable({
				gas: 100n,
				maxFeePerGas: 2_000_000n,
				maxPriorityFeePerGas: 1_000_000n
			});
			feeStore = {
				subscribe: feeState.subscribe,
				setFee: vi.fn((partial) => {
					feeState.update((cur) => ({ ...cur, ...partial }));
				})
			};

			vi.spyOn(feeStoreMod, 'initEthFeeStore').mockReturnValue(feeStore);
			vi.spyOn(feeStoreMod, 'initEthFeeContext').mockImplementation((ctx) => ({
				...ctx,
				maxGasFee: readable(approvalFee),
				minGasFee: readable(undefined),
				estimatedGasFee: readable(undefined),
				feePrioritiesStore: writable(undefined)
			}));
			vi.spyOn(addrDerived, 'ethAddress', 'get').mockReturnValue(readable(mockEthAddress));
			vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);
			vi.spyOn(toasts, 'toastsError').mockImplementation(() => Symbol('toast'));

			mockFetchLifiEvmSwap.mockResolvedValue(undefined);
			mockLifiQuoteFeeCeiling.mockResolvedValue(quoteFeeCeiling);
			mockLifiApprovalTransactions.mockResolvedValue(1);

			setNativeBalance(10_000_000_000_000_000n);
		});

		afterEach(() => {
			vi.useRealTimers();

			balancesStore.reset(ETHEREUM_TOKEN.id);
		});

		interface LifiContextOptions {
			offer?: SwapMappedResult;
			amountSetToMax?: Writable<boolean>;
			lifiMaxFee?: Writable<LifiMaxFee | undefined>;
		}

		const lifiContext = ({
			offer = lifiOffer,
			amountSetToMax = writable(false),
			lifiMaxFee = writable(undefined)
		}: LifiContextOptions = {}) => {
			const swapAmountsStore = initSwapAmountsStore();
			swapAmountsStore.setSwaps({
				swaps: [offer],
				amountForSwap: 1,
				selectedProvider: offer
			});

			const failedSwapError: Writable<SwapError | undefined> = writable(undefined);

			const ctx = new Map();

			ctx.set(SWAP_CONTEXT_KEY, {
				sourceToken: readable(mockToken),
				destinationToken: readable(mockDestToken),
				failedSwapError,
				amountSetToMax,
				lifiMaxFee,
				lifiCarriedFee: writable(undefined),
				sourceTokenExchangeRate: readable(10),
				sourceTokenBalance: readable(undefined),
				destinationTokenBalance: readable(undefined),
				destinationTokenExchangeRate: readable(20),
				isSourceTokenIcrc2: readable(false),
				isSourceTokenPermitSupported: readable(false),
				setSourceToken: () => {},
				setDestinationToken: () => {},
				setIsTokenPermitSupported: () => {},
				switchTokens: () => {}
			});

			ctx.set(SWAP_AMOUNTS_CONTEXT_KEY, { store: swapAmountsStore });

			return { ctx, failedSwapError };
		};

		const renderLifi = (options: LifiContextOptions = {}) => {
			const { ctx, failedSwapError } = lifiContext(options);

			const onClose = vi.fn();
			const onBack = vi.fn();

			const result = render(SwapEthWizard, {
				props: {
					...BASE_PROPS,
					currentStep: { name: WizardStepsSwap.REVIEW, title: 'Swap' },
					onClose,
					onBack,
					onNext: vi.fn(),
					onStartTriggerAmount: vi.fn(),
					onStopTriggerAmount: vi.fn()
				},
				context: ctx
			});

			return { ...result, onClose, onBack, failedSwapError };
		};

		const tickValueDifference = async ({
			queryByRole
		}: Pick<ReturnType<typeof renderLifi>, 'queryByRole'>) => {
			const valueDifferenceCheckbox = queryByRole('checkbox');

			// Ticked once, it stays ticked while the same review is shown.
			if (valueDifferenceCheckbox instanceof HTMLInputElement && !valueDifferenceCheckbox.checked) {
				await fireEvent.click(valueDifferenceCheckbox);
			}
		};

		const confirmSwap = async ({
			getByText,
			queryByRole
		}: Pick<ReturnType<typeof renderLifi>, 'getByText' | 'queryByRole'>) => {
			await tickValueDifference({ queryByRole });

			await fireEvent.click(getByText(en.swap.text.swap_button));
			await vi.runOnlyPendingTimersAsync();
		};

		it('reviews the swap transaction and its approval as one fee', async () => {
			const { getByText } = renderLifi();

			await vi.runOnlyPendingTimersAsync();

			expect(getByText(/0\.003/)).toBeInTheDocument();
		});

		it('prices its fee from the quote, and reads the approvals once', async () => {
			renderLifi();

			await vi.runOnlyPendingTimersAsync();

			expect(mockLifiQuoteFeeCeiling).toHaveBeenCalledWith(
				expect.objectContaining({
					quote: mockLifiQuote,
					maxFeePerGas: 2_000_000n,
					maxPriorityFeePerGas: 1_000_000n
				})
			);
			expect(mockLifiApprovalTransactions).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ userAddress: mockEthAddress, amount: 1n })
			);
		});

		it('executes the offer with the fee ceiling the user reviewed, then closes', async () => {
			const { onClose, ...rendered } = renderLifi();

			await vi.runOnlyPendingTimersAsync();
			await confirmSwap(rendered);

			expect(mockFetchLifiEvmSwap).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					offer: lifiOffer,
					reviewedFeeCeiling: quoteFeeCeiling,
					userTokenAddresses: expect.any(Array)
				})
			);
			expect(onClose).toHaveBeenCalledOnce();
		});

		// LI.FI's SDK names the request URL, addresses included, in its messages.
		it('reports a failure to analytics by its category, never its message', async () => {
			const message = `Request failed https://li.quest/v1/quote?fromAddress=${mockEthAddress}`;

			mockFetchLifiEvmSwap.mockRejectedValueOnce(new Error(message));

			const rendered = renderLifi();

			await vi.runOnlyPendingTimersAsync();
			await confirmSwap(rendered);

			expect(analytics.trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: TRACK_COUNT_SWAP_ERROR,
					metadata: expect.objectContaining({
						result_error_type: PLAUSIBLE_EVENT_SWAP_ERROR_TYPES.UNKNOWN
					})
				})
			);
			expect(vi.mocked(analytics.trackEvent).mock.calls).not.toContainEqual([
				expect.objectContaining({ metadata: expect.objectContaining({ error: expect.anything() }) })
			]);
			expect(JSON.stringify(vi.mocked(analytics.trackEvent).mock.calls)).not.toContain(
				mockEthAddress
			);
		});

		// "Max" from ETH left room for the form's fee; a review that prices it higher must not land the
		// user on the same amount again once back on the form.
		describe('a "Max" amount the review cannot fit', () => {
			// 0.009 ETH of a 0.01 ETH balance: no room for the review's 0.002 ETH.
			const nativeOffer = {
				...lifiOffer,
				request: {
					fromChain: 1,
					fromAmount: '9000000000000000',
					fromToken: ZERO_ETH_ADDRESS
				} as QuoteRequestFromAmount
			} satisfies SwapMappedResult;

			const formReservation = { fee: 1_000_000_000_000_000n, destinationTokenId: mockDestToken.id };

			beforeEach(() => {
				mockLifiApprovalTransactions.mockResolvedValue(0);
			});

			it('should raise what "Max" leaves room for to the review\'s fee', async () => {
				const lifiMaxFee = writable<LifiMaxFee | undefined>(formReservation);

				const { getByTestId } = renderLifi({
					offer: nativeOffer,
					amountSetToMax: writable(true),
					lifiMaxFee
				});

				await vi.runOnlyPendingTimersAsync();

				expect(getByTestId(SWAP_LIFI_INSUFFICIENT_FUNDS_FOR_FEE)).toBeInTheDocument();
				expect(get(lifiMaxFee)).toEqual({
					fee: quoteFeeCeiling,
					destinationTokenId: mockDestToken.id
				});
			});

			it.each([
				{
					case: 'when "Max" does not hold the amount',
					options: { offer: nativeOffer, amountSetToMax: writable(false) }
				},
				{
					case: 'for an ERC-20 source, whose "Max" the fee does not touch',
					options: { offer: lifiOffer, amountSetToMax: writable(true) }
				}
			])('should leave it $case', async ({ options }) => {
				setNativeBalance(1_000_000_000_000_000n);

				const lifiMaxFee = writable<LifiMaxFee | undefined>(formReservation);

				renderLifi({ ...options, lifiMaxFee });

				await vi.runOnlyPendingTimersAsync();

				expect(get(lifiMaxFee)).toBe(formReservation);
			});

			it('should leave it when the review fits its fee', async () => {
				setNativeBalance(11_000_000_000_000_000n);

				const lifiMaxFee = writable<LifiMaxFee | undefined>(formReservation);

				renderLifi({ offer: nativeOffer, amountSetToMax: writable(true), lifiMaxFee });

				await vi.runOnlyPendingTimersAsync();

				expect(get(lifiMaxFee)).toBe(formReservation);
			});
		});

		// What execution found the swap's fee made of; at the review's 0.002 gwei with its headroom,
		// 0.003 ETH.
		const carried = { gas: 1_363_636_364n, l1Fee: ZERO };

		it('returns to a rebuilt review with the higher fee when it rose, and signs no more than that', async () => {
			const carriedFeeCeiling = lifiCarriedFeeCeiling({ ...carried, maxFeePerGas: 2_000_000n });

			expect(carriedFeeCeiling).toBe(3_000_000_000_000_000n);

			mockFetchLifiEvmSwap.mockRejectedValueOnce(new LifiFeeChangedError(carried));

			const { ctx, failedSwapError } = lifiContext();

			const { onNext: _, onBack: __, ...props } = BASE_PROPS;

			const rendered = render(SwapEthWizardStepsTest, { props, context: ctx });

			await vi.runOnlyPendingTimersAsync();
			await confirmSwap(rendered);

			expect(get(failedSwapError)).toEqual({
				message: en.swap.error.lifi_fee_changed,
				variant: 'info'
			});
			// Read once per instance, the progress's included: the review shown is another instance than
			// the one that confirmed.
			expect(mockLifiApprovalTransactions).toHaveBeenCalledTimes(3);
			// The carried ceiling and the approval, for the user to confirm.
			expect(rendered.getByText(/0\.004/)).toBeInTheDocument();

			await confirmSwap(rendered);

			expect(mockFetchLifiEvmSwap).toHaveBeenCalledTimes(2);
			expect(mockFetchLifiEvmSwap).toHaveBeenLastCalledWith(
				expect.objectContaining({ reviewedFeeCeiling: carriedFeeCeiling })
			);
		});

		// A gas price that ticked up since the refused attempt must not refuse the retry again.
		it('prices the higher fee at the fee per gas of the review it returns to', async () => {
			mockFetchLifiEvmSwap.mockRejectedValueOnce(new LifiFeeChangedError(carried));

			const { ctx } = lifiContext();

			const { onNext: _, onBack: __, ...props } = BASE_PROPS;

			const rendered = render(SwapEthWizardStepsTest, { props, context: ctx });

			await vi.runOnlyPendingTimersAsync();
			await confirmSwap(rendered);

			feeState.set({ gas: 100n, maxFeePerGas: 3_000_000n, maxPriorityFeePerGas: 1_000_000n });
			await vi.runOnlyPendingTimersAsync();

			await confirmSwap(rendered);

			expect(mockFetchLifiEvmSwap).toHaveBeenLastCalledWith(
				expect.objectContaining({
					reviewedFeeCeiling: lifiCarriedFeeCeiling({ ...carried, maxFeePerGas: 3_000_000n })
				})
			);
		});

		// An ERC-20's approval is paid before execution compares the fee with the one reviewed, and the
		// total shown includes the approvals.
		it.each([
			{ read: 'the swap transaction fee', mock: mockLifiQuoteFeeCeiling, value: quoteFeeCeiling },
			{ read: 'the allowance', mock: mockLifiApprovalTransactions, value: 1 }
		])('holds the confirmation while $read is still being read', async ({ mock, value }) => {
			let release: (() => void) | undefined;

			mock.mockReturnValue(
				new Promise((resolve) => {
					release = () => resolve(value);
				})
			);

			const { getByRole, queryByRole } = renderLifi();

			await vi.runOnlyPendingTimersAsync();
			await tickValueDifference({ queryByRole });

			const confirm = getByRole('button', { name: en.swap.text.swap_button });

			expect(confirm).toBeDisabled();

			release?.();
			await vi.runOnlyPendingTimersAsync();

			expect(confirm).toBeEnabled();
		});

		// The form checked its own total; the review reads the fee again, and execution checks the
		// balance only after an ERC-20's approval is paid.
		it.each([
			{ case: 'holds', balance: quoteFeeCeiling + approvalFee - 1n, affordable: false },
			{ case: 'confirms', balance: quoteFeeCeiling + approvalFee, affordable: true }
		])('$case a refreshed fee against the balance it needs', async ({ balance, affordable }) => {
			setNativeBalance(balance);

			const { getByRole, queryByRole, queryByTestId } = renderLifi();

			await vi.runOnlyPendingTimersAsync();
			await tickValueDifference({ queryByRole });

			const confirm = getByRole('button', { name: en.swap.text.swap_button });

			if (affordable) {
				expect(confirm).toBeEnabled();
				expect(queryByTestId(SWAP_LIFI_INSUFFICIENT_FUNDS_FOR_FEE)).toBeNull();
			} else {
				expect(confirm).toBeDisabled();
				expect(queryByTestId(SWAP_LIFI_INSUFFICIENT_FUNDS_FOR_FEE)).toBeInTheDocument();
			}
		});

		it('holds a higher fee carried back when the balance cannot cover it', async () => {
			// Enough for the quote's fee and its approval, not for the higher fee execution found.
			setNativeBalance(quoteFeeCeiling + approvalFee);

			mockFetchLifiEvmSwap.mockRejectedValueOnce(new LifiFeeChangedError(carried));

			const { ctx } = lifiContext();

			const { onNext: _, onBack: __, ...props } = BASE_PROPS;

			const rendered = render(SwapEthWizardStepsTest, { props, context: ctx });

			await vi.runOnlyPendingTimersAsync();
			await confirmSwap(rendered);
			await tickValueDifference(rendered);

			expect(rendered.getByRole('button', { name: en.swap.text.swap_button })).toBeDisabled();
			expect(rendered.getByTestId(SWAP_LIFI_INSUFFICIENT_FUNDS_FOR_FEE)).toBeInTheDocument();
		});
	});
});
