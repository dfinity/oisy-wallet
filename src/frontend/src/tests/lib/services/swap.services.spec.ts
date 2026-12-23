import { sendBtc } from '$btc/services/btc-send.services';
import { BtcBroadcastUnconfirmedError } from '$btc/types/btc-send';
import type { PoolData } from '$declarations/icp_swap_factory/icp_swap_factory.did';
import type { PoolMetadata } from '$declarations/icp_swap_pool/icp_swap_pool.did';
import type { SwapAmountsReply } from '$declarations/kong_backend/kong_backend.did';
import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { ROBINHOOD_MAINNET_NETWORK } from '$env/networks/networks-evm/networks.evm.robinhood.env';
import { ETHEREUM_NETWORK, SEPOLIA_NETWORK } from '$env/networks/networks.eth.env';
import { VELORA_AUGUSTUS_ADDRESSES, VELORA_DELTA_ADDRESSES } from '$env/rest/velora.env';
import { BTC_MAINNET_TOKEN, BTC_REGTEST_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { XRP_TOKEN } from '$env/tokens/tokens.xrp.env';
import { PERMIT_DEADLINE_SECONDS } from '$eth/constants/eip2612.constants';
import {
	VELORA_AUGUSTUS_SELL_ABI,
	VELORA_DELTA_ORDER_TYPES
} from '$eth/constants/velora.constants';
import { infuraProviders } from '$eth/providers/infura.providers';
import { approve as approveToken } from '$eth/services/approve.services';
import { createPermit } from '$eth/services/eip2612-permit.services';
import { isErc20ScaledUiAmountToken } from '$eth/services/erc20-scaled-ui-amount.services';
import { loadCustomTokens as loadCustomErc20Tokens } from '$eth/services/erc20.services';
import { send as sendEvm } from '$eth/services/send.services';
import { swap as sendEvmSwap } from '$eth/services/swap.services';
import type { Erc20Token } from '$eth/types/erc20';
import { getSignParamsEIP712 } from '$eth/utils/eip712.utils';
import * as ethUtils from '$eth/utils/eth.utils';
import * as icrcLedgerApi from '$icp/api/icrc-ledger.api';
import {
	hasSufficientIcrcAllowance,
	loadCustomTokens as loadCustomIcrcTokens
} from '$icp/services/icrc.services';
import { icrcCustomTokensStore } from '$icp/stores/icrc-custom-tokens.store';
import { icrcDefaultTokensStore } from '$icp/stores/icrc-default-tokens.store';
import type { IcToken } from '$icp/types/ic-token';
import type { IcTokenToggleable } from '$icp/types/ic-token-toggleable';
import { setCustomToken } from '$lib/api/backend.api';
import * as icpSwapFactory from '$lib/api/icp-swap-factory.api';
import * as icpSwapPool from '$lib/api/icp-swap-pool.api';
import * as kongBackendApi from '$lib/api/kong_backend.api';
import { signPrehash } from '$lib/api/signer.api';
import { BtcBroadcastTransactionCanisterError } from '$lib/canisters/errors';
import { ZERO, ZERO_ETH_ADDRESS } from '$lib/constants/app.constants';
import {
	LIFI_QUOTE_TIMEOUT_MS,
	SWAP_DEFAULT_SLIPPAGE_VALUE,
	SWAP_ETH_TOKEN_PLACEHOLDER,
	SWAP_QUOTE_TIMEOUT_MS
} from '$lib/constants/swap.constants';
import * as exchangeDerived from '$lib/derived/exchange.derived';
import {
	PLAUSIBLE_EVENTS,
	PLAUSIBLE_EVENT_CONTEXTS,
	PLAUSIBLE_EVENT_RESULT_STATUSES,
	PLAUSIBLE_EVENT_SEVERITIES,
	PLAUSIBLE_EVENT_SWAP_OFFER_ERROR_TYPES
} from '$lib/enums/plausible';
import { ProgressStepsSwap } from '$lib/enums/progress-steps';
import { evmSwapProviders } from '$lib/providers/evm-swap.providers';
import * as activeUserTransactionsServices from '$lib/services/active-user-transactions.services';
import { trackEvent } from '$lib/services/analytics.services';
import * as exchangeServices from '$lib/services/exchange.services';
import * as icpSwapBackend from '$lib/services/icp-swap.services';
import * as nearIntentsServices from '$lib/services/near-intents.services';
import * as oneSecSwapServices from '$lib/services/onesec-swap.services';
import {
	enableSwapDestinationToken,
	fetchIcpSwap,
	fetchNearIntentsBtcSwap,
	fetchNearIntentsEvmSwap,
	fetchNearIntentsSolSwap,
	fetchNearIntentsXrpSwap,
	fetchOneSecEvmToIcpSwap,
	fetchOneSecIcpToEvmSwap,
	fetchSwapAmounts,
	fetchSwapAmountsEVM,
	fetchSwapAmountsSOL,
	fetchSwapAmountsXRP,
	fetchVeloraDeltaSwap,
	fetchVeloraMarketSwap,
	loadDisabledErc20AndSplTokensExchanges,
	loadKongSwapTokens,
	performManualWithdraw,
	withdrawICPSwapAfterFailedSwap,
	withdrawUserUnusedBalance
} from '$lib/services/swap.services';
import { fetchVeloraSwapAmount } from '$lib/services/velora-swap.services';
import { exchangeStore } from '$lib/stores/exchange.store';
import { kongSwapTokensStore } from '$lib/stores/kong-swap-tokens.store';
import type { ICPSwapAmountReply } from '$lib/types/api';
import {
	IcpSwapPoolPausedError,
	SwapAmountTooLowError,
	SwapViaIntermediateTokenError,
	VeloraSwapRejectedError
} from '$lib/types/errors';
import {
	NEAR_INTENTS_EXTERNAL_REF_KEYS,
	type NearIntentsQuoteResponse
} from '$lib/types/near-intents';
import {
	SwapErrorCodes,
	SwapProvider,
	VeloraSwapTypes,
	type SwapMappedResult,
	type SwapQuoteObserver
} from '$lib/types/swap';
import { VELORA_EXTERNAL_REF_KEYS } from '$lib/types/velora-swap';
import { replaceOisyPlaceholders } from '$lib/utils/i18n.utils';
import {
	isNearIntentsQuoteExpired,
	verifyNearIntentsQuoteSignature
} from '$lib/utils/near-intents-quote.utils';
import { parseToken } from '$lib/utils/parse.utils';
import { geSwapEthTokenAddress, slippagePercentToBasisPoints } from '$lib/utils/swap.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import { sendSol } from '$sol/services/sol-send.services';
import { loadCustomTokens as loadCustomSplTokens } from '$sol/services/spl.services';
import { mockActiveUserTransaction } from '$tests/mocks/active-user-transactions.mock';
import { mockBtcAddress, mockUtxosFee } from '$tests/mocks/btc.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockValidErc4626Token } from '$tests/mocks/erc4626-tokens.mock';
import { mockEthAddress, mockEthAddress2 } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import {
	mockValidIcCkToken,
	mockValidIcToken,
	mockValidIcrcToken
} from '$tests/mocks/ic-tokens.mock';
import { mockIcrcCustomToken } from '$tests/mocks/icrc-custom-tokens.mock';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import { kongIcToken, mockKongBackendTokens } from '$tests/mocks/kong_backend.mock';
import { mockNearIntentsQuoteResponse } from '$tests/mocks/near-intents.mock';
import { mockSolSignature } from '$tests/mocks/sol-signatures.mock';
import { mockSolAddress } from '$tests/mocks/sol.mock';
import { mockValidSplToken } from '$tests/mocks/spl-tokens.mock';
import { mockVeloraDeltaPrice, mockVeloraOptimalRate } from '$tests/mocks/velora.mock';
import { mockXrpAddress } from '$tests/mocks/xrp.mock';
import { sendXrp } from '$xrp/services/xrp-send.services';
import { XrpNetworks } from '$xrp/types/network';
import { XRP_EXTERNAL_REF_KEYS } from '$xrp/types/xrp-active-tx';
import {
	XrpSendAlreadyInFlightError,
	XrpSendNotGuardedError,
	type XrpPaymentRecord
} from '$xrp/types/xrp-send';
import { nonNullish } from '@dfinity/utils';
import {
	constructSimpleSDK,
	type BuildDeltaOrderParams,
	type DeltaAuctionOrder,
	type DeltaPrice,
	type OptimalRate
} from '@velora-dex/sdk';
import { Interface } from 'ethers/abi';
import { concat, toBeHex, zeroPadValue } from 'ethers/utils';
import { get, readable } from 'svelte/store';

vi.mock('$eth/services/erc20-scaled-ui-amount.services', async (importOriginal) => ({
	...(await importOriginal()),
	isErc20ScaledUiAmountToken: vi.fn(() => Promise.resolve(false))
}));

vi.mock('$icp/services/icrc.services', async (importOriginal) => ({
	...(await importOriginal<object>()),
	hasSufficientIcrcAllowance: vi.fn(),
	loadCustomTokens: vi.fn()
}));

vi.mock('$icp/api/icrc-ledger.api', () => ({
	icrc1SupportedStandards: vi.fn()
}));

vi.mock('$lib/api/kong_backend.api', () => ({
	kongSwapAmounts: vi.fn(),
	kongTokens: vi.fn()
}));

vi.mock('$lib/services/icp-swap.services', () => ({
	icpSwapAmounts: vi.fn(),
	icpSwapSupportedTokens: vi.fn()
}));

vi.mock('$lib/api/icp-swap-pool.api', () => ({
	swap: vi.fn(),
	deposit: vi.fn(),
	depositFrom: vi.fn(),
	withdraw: vi.fn(),
	getUserUnusedBalance: vi.fn(),
	getPoolMetadata: vi.fn()
}));

vi.mock('$lib/api/icp-swap-factory.api', () => ({
	getPoolCanister: vi.fn()
}));

vi.mock('$icp/services/ic-send.services', () => ({
	sendIcp: vi.fn(),
	sendIcrc: vi.fn()
}));

vi.mock('$lib/utils/wallet.utils', () => ({
	waitAndTriggerWallet: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn()
}));

const mockVeloraGetQuote = vi.hoisted(() => vi.fn());
const mockEvmNearIntentsGetQuote = vi.hoisted(() => vi.fn());
const mockSolGetQuote = vi.hoisted(() => vi.fn());
const mockIcpBridgeGetQuote = vi.hoisted(() => vi.fn());
const mockBtcGetQuote = vi.hoisted(() => vi.fn());
const mockXrpGetQuote = vi.hoisted(() => vi.fn());

vi.mock('$lib/providers/evm-swap.providers', () => ({
	evmSwapProviders: [
		{
			key: 'velora',
			getQuote: mockVeloraGetQuote,
			isEnabled: true
		},
		{
			key: 'near_intents',
			getQuote: mockEvmNearIntentsGetQuote,
			isEnabled: true
		}
	]
}));

vi.mock('$lib/providers/sol-swap.providers', () => ({
	solSwapProviders: [
		{
			key: 'near_intents',
			getQuote: mockSolGetQuote,
			isEnabled: true
		}
	]
}));

vi.mock('$lib/providers/icp-bridge-swap.providers', () => ({
	icpBridgeProviders: [
		{
			key: 'one_sec',
			getQuote: mockIcpBridgeGetQuote,
			isEnabled: true
		}
	]
}));

vi.mock('$lib/providers/btc-swap.providers', () => ({
	btcSwapProviders: [
		{
			key: 'chainFusion',
			getQuote: mockBtcGetQuote,
			isEnabled: true
		}
	]
}));

vi.mock('$lib/providers/xrp-swap.providers', () => ({
	xrpSwapProviders: [
		{
			key: 'near_intents',
			getQuote: mockXrpGetQuote,
			isEnabled: true
		}
	]
}));

vi.mock('$lib/services/onesec-swap.services', () => ({
	executeOneSecEvmToIcpBridge: vi.fn(),
	executeOneSecIcpToEvmBridge: vi.fn()
}));

// Quote fixtures carry no genuine 1Click signature; the real verifier is exercised against
// a captured response in near-intents-quote.utils.spec.ts. The default implementation lives
// in the factory so the suite's many `clearAllMocks` calls do not strip it.
vi.mock('$lib/utils/near-intents-quote.utils', () => ({
	verifyNearIntentsQuoteSignature: vi.fn().mockResolvedValue(true),
	isNearIntentsQuoteExpired: vi.fn().mockReturnValue(false)
}));

vi.mock('$lib/services/near-intents.services', () => ({
	fetchNearIntentsSwapQuote: vi.fn(),
	submitNearIntentsDepositTx: vi.fn()
}));

vi.mock('$lib/services/active-user-transactions.services', () => ({
	createActiveUserTransaction: vi.fn(),
	deleteUnbroadcastActiveUserTransaction: vi.fn()
}));

vi.mock('$eth/services/send.services', () => ({
	send: vi.fn()
}));

vi.mock('$sol/services/sol-send.services', () => ({
	sendSol: vi.fn()
}));

vi.mock('$xrp/services/xrp-send.services', () => ({
	sendXrp: vi.fn()
}));

vi.mock('$btc/services/btc-send.services', () => ({
	sendBtc: vi.fn()
}));

// `OrderHelpers` stays real: its status predicates are pure, and re-implementing them here would
// let the test disagree with the SDK about which statuses are terminal failures.
vi.mock('@velora-dex/sdk', async (importOriginal) => {
	const actual = await importOriginal();

	return {
		...(actual as Record<string, unknown>),
		constructSimpleSDK: vi.fn()
	};
});

vi.mock('$eth/services/approve.services', () => ({
	approve: vi.fn(),
	erc20ContractAllowance: vi.fn()
}));

vi.mock('$eth/providers/infura.providers', () => ({
	infuraProviders: vi.fn()
}));

vi.mock('$eth/services/swap.services', () => ({
	swap: vi.fn()
}));

vi.mock('$eth/utils/eip712.utils', () => ({
	getCompactSignature: vi.fn(() => 'mock-signature'),
	getSignParamsEIP712: vi.fn(() => 'mock-hash')
}));

vi.mock('$eth/utils/eth.utils', async (importOriginal) => {
	const actual = await importOriginal();

	return {
		...(actual as Record<string, unknown>),
		isNotDefaultEthereumToken: vi.fn(() => true)
	};
});

vi.mock('$lib/api/signer.api', () => ({
	signPrehash: vi.fn(() => Promise.resolve('mock-signature'))
}));

vi.mock('$lib/utils/swap.utils', async (importOriginal) => {
	const actual = await importOriginal();

	return {
		...(actual as Record<string, unknown>),
		geSwapEthTokenAddress: vi.fn()
	};
});

vi.mock('$eth/services/eip2612-permit.services', () => ({
	createPermit: vi.fn()
}));

vi.mock('$lib/api/backend.api', () => ({
	setCustomToken: vi.fn()
}));

vi.mock('$eth/services/erc20.services', () => ({
	loadCustomTokens: vi.fn()
}));

vi.mock('$sol/services/spl.services', () => ({
	loadCustomTokens: vi.fn()
}));

vi.mock('$env/rest/kongswap.env', () => ({
	KONGSWAP_PROVIDER_ENABLED: true
}));

describe('swap.services', () => {
	// Re-applied per test: nested suites call `vi.resetAllMocks`, which strips the default
	// set in the module factory for every test that runs after them.
	beforeEach(() => {
		vi.mocked(verifyNearIntentsQuoteSignature).mockResolvedValue(true);
		vi.mocked(isNearIntentsQuoteExpired).mockReturnValue(false);
	});

	describe('quote participation dispatch', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it.each([
			{ label: 'EVM', sourceToken: mockValidErc20Token, getQuote: mockVeloraGetQuote },
			{ label: 'SOL', sourceToken: mockValidSplToken, getQuote: mockSolGetQuote },
			{ label: 'BTC', sourceToken: BTC_MAINNET_TOKEN, getQuote: mockBtcGetQuote },
			{ label: 'XRP', sourceToken: XRP_TOKEN, getQuote: mockXrpGetQuote },
			{ label: 'ICP bridge', sourceToken: mockValidIcToken, getQuote: mockIcpBridgeGetQuote }
		] as const)(
			'forwards the observer to $label pricing without announcing registry membership',
			async ({ sourceToken, getQuote }) => {
				const onProviderParticipating = vi.fn();
				getQuote.mockImplementationOnce(
					({ onProviderParticipating: participate }: SwapQuoteObserver) => {
						expect(onProviderParticipating).not.toHaveBeenCalled();
						expect(participate).toEqual(expect.any(Function));

						participate?.(SwapProvider.NEAR_INTENTS);
						return Promise.resolve(undefined);
					}
				);
				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken,
					destinationToken: mockValidErc20Token,
					amount: '10',
					tokens: [],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: mockXrpAddress,
					onProviderParticipating
				});

				expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.NEAR_INTENTS);
			}
		);
	});

	describe('fetchSwapAmounts', () => {
		const mockTokens = [mockValidIcToken as IcToken, mockValidIcrcToken as IcToken];

		const [sourceToken] = mockTokens;
		const [_, destinationToken] = mockTokens;
		const amount = 1000;
		const slippage = 0.5;

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it.each([true, false])(
			'reports ICP pricing participation without changing the ICRC-2 offer gate (%s)',
			async (isSourceTokenIcrc2) => {
				const onProviderParticipating = vi.fn();
				vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue({
					receive_amount: 950n,
					slippage: 0.5
				} as SwapAmountsReply);
				vi.mocked(icpSwapBackend.icpSwapAmounts).mockImplementationOnce(
					(params: Parameters<typeof icpSwapBackend.icpSwapAmounts>[0] & SwapQuoteObserver) => {
						params.onProviderParticipating?.(SwapProvider.ICP_SWAP);
						return Promise.resolve({ receiveAmount: 975n });
					}
				);
				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken,
					destinationToken,
					amount,
					tokens: mockTokens,
					slippage,
					userEthAddress: undefined,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined,
					isSourceTokenIcrc2,
					onProviderParticipating
				});

				expect(onProviderParticipating.mock.calls).toEqual(
					isSourceTokenIcrc2
						? [[SwapProvider.KONG_SWAP], [SwapProvider.ICP_SWAP]]
						: [[SwapProvider.KONG_SWAP]]
				);
				expect(icpSwapBackend.icpSwapAmounts).toHaveBeenCalledOnce();
				expect(kongBackendApi.kongSwapAmounts).toHaveBeenCalledOnce();
			}
		);

		it('should handle both KONG_SWAP and ICP_SWAP providers correctly', async () => {
			const kongSwapResponse = {
				receive_amount: 950n,
				slippage: 0.5
			} as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 975n
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(result).toHaveLength(2);

			const kongSwapResult = result.find((r) => r.provider === SwapProvider.KONG_SWAP);
			const icpSwapResult = result.find((r) => r.provider === SwapProvider.ICP_SWAP);

			expect(kongSwapResult).toBeDefined();
			expect(kongSwapResult?.receiveAmount).toBe(kongSwapResponse.receive_amount);

			expect(icpSwapResult).toBeDefined();
			expect(icpSwapResult?.receiveAmount).toBe(
				icpSwapResponse.receiveAmount - destinationToken.fee
			);
		});

		it('should make a call oly to icpSwap if icrc2 is false', async () => {
			const kongSwapResponse = {
				receive_amount: 950n,
				slippage: 0.5
			} as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 975
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: false,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(result).toHaveLength(1);

			const kongSwapResult = result.find((r) => r.provider === SwapProvider.KONG_SWAP);

			expect(kongSwapResult).toBeDefined();
		});

		it('should not make a call to ledger to get icrc token supported standards', async () => {
			const kongSwapResponse = {
				receive_amount: 950n,
				slippage: 0.5
			} as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 975n
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(icrcLedgerApi.icrc1SupportedStandards).toHaveBeenCalledTimes(0);

			expect(result).toHaveLength(2);

			const kongSwapResult = result.find((r) => r.provider === SwapProvider.KONG_SWAP);
			const icpSwapResult = result.find((r) => r.provider === SwapProvider.ICP_SWAP);

			expect(kongSwapResult).toBeDefined();
			expect(kongSwapResult?.receiveAmount).toBe(kongSwapResponse.receive_amount);

			expect(icpSwapResult).toBeDefined();
			expect(icpSwapResult?.receiveAmount).toBe(
				icpSwapResponse.receiveAmount - destinationToken.fee
			);
		});

		it('should handle provider failures gracefully (e.g., rejected promises)', async () => {
			const kongSwapResponse = { receive_amount: 950n, slippage: 0.5 } as SwapAmountsReply;
			const icpSwapError = new Error('ICP Swap Error');

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockRejectedValue(icpSwapError);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(result).toHaveLength(1);
			expect(result[0].provider).toBe(SwapProvider.KONG_SWAP);
		});

		describe('with a paused ICPSwap pool', () => {
			const fetchParams = {
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			};

			beforeEach(() => {
				vi.mocked(icpSwapBackend.icpSwapAmounts).mockRejectedValue(new IcpSwapPoolPausedError());
			});

			it('should keep the other offers', async () => {
				const kongSwapResponse = { receive_amount: 950n, slippage: 0.5 } as SwapAmountsReply;
				vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);

				const result = await fetchSwapAmounts(fetchParams);

				expect(result).toHaveLength(1);
				expect(result[0].provider).toBe(SwapProvider.KONG_SWAP);
			});

			it('should name the pause when nothing else is offered', async () => {
				vi.mocked(kongBackendApi.kongSwapAmounts).mockRejectedValue(new Error('No pool'));

				await expect(fetchSwapAmounts(fetchParams)).rejects.toBeInstanceOf(IcpSwapPoolPausedError);
			});

			it('should not name the pause for a source without ICRC-2, which ICPSwap never offers', async () => {
				vi.mocked(kongBackendApi.kongSwapAmounts).mockRejectedValue(new Error('No pool'));

				await expect(
					fetchSwapAmounts({ ...fetchParams, isSourceTokenIcrc2: false })
				).resolves.toEqual([]);
			});
		});

		it('should filter out providers with receiveAmount = 0', async () => {
			const kongSwapResponse = { receive_amount: ZERO, slippage: 0.5 } as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 950n,
				slippage: 0.5
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(result).toHaveLength(1);
			expect(result[0].provider).toBe(SwapProvider.ICP_SWAP);
		});

		it('should sort results by receiveAmount in descending order', async () => {
			const kongSwapResponse = { receive_amount: 800n, slippage: 0.5 } as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 950n,
				slippage: 0.5
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(result).toHaveLength(2);
			expect(result[0].provider).toBe(SwapProvider.ICP_SWAP);
			expect(result[1].provider).toBe(SwapProvider.KONG_SWAP);
		});

		it('should skip icp swap if token is icrc1', async () => {
			const kongSwapResponse = { receive_amount: 800n, slippage: 0.5 } as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 950n,
				slippage: 0.5
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			const result = await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: false,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(result).toHaveLength(1);
			expect(result[0].provider).toBe(SwapProvider.KONG_SWAP);
		});

		it('should call fetchSwapAmountsEVM when network.id !== ICP_NETWORK_ID', async () => {
			mockVeloraGetQuote.mockResolvedValue(undefined);

			const evmToken = {
				...mockValidErc20Token,
				network: {
					id: Symbol('evm-network-id'),
					env: 'mainnet',
					name: 'EVM Network',
					chainId: 1n
				}
			} as Erc20Token;

			await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken: evmToken,
				destinationToken: mockValidErc20Token,
				amount: 1000,
				tokens: [evmToken, mockValidErc20Token],
				slippage: 0.5,
				isSourceTokenIcrc2: true,
				userEthAddress: '0xUser',
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(mockVeloraGetQuote).toHaveBeenCalled();
		});

		describe('with ICP source and non-ICP destination', () => {
			const icpSource = mockValidIcToken as IcToken;
			const evmDest = { ...mockValidErc20Token, network: ETHEREUM_NETWORK } as Erc20Token;

			beforeEach(() => {
				vi.clearAllMocks();
			});

			it('routes to fetchSwapAmountsICPBridge and calls icpBridgeProviders', async () => {
				mockIcpBridgeGetQuote.mockResolvedValue({
					provider: SwapProvider.ONE_SEC,
					receiveAmount: 500n,
					swapDetails: { transferFeeInUnits: 1000n, protocolFeeInPercent: 0.1 }
				});

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: icpSource,
					destinationToken: evmDest,
					amount: 1000,
					tokens: [icpSource, evmDest],
					slippage: 0.5,
					isSourceTokenIcrc2: true,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(mockIcpBridgeGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						sourceToken: icpSource,
						destinationToken: evmDest,
						userEthAddress: mockEthAddress
					})
				);
				expect(result).toHaveLength(1);
				expect(result[0].provider).toBe(SwapProvider.ONE_SEC);
			});

			it('does NOT call icpBridgeProviders when both source and destination are ICP', async () => {
				vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue({
					receive_amount: 100n,
					slippage: 0.5
				} as SwapAmountsReply);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: icpSource,
					destinationToken: mockValidIcrcToken as IcToken,
					amount: 1000,
					tokens: [icpSource, mockValidIcrcToken as IcToken],
					slippage: 0.5,
					isSourceTokenIcrc2: false,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(mockIcpBridgeGetQuote).not.toHaveBeenCalled();
			});

			it('returns [] when all ICP bridge providers return undefined', async () => {
				mockIcpBridgeGetQuote.mockResolvedValue(undefined);

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: icpSource,
					destinationToken: evmDest,
					amount: 1000,
					tokens: [icpSource, evmDest],
					slippage: 0.5,
					isSourceTokenIcrc2: true,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
			});

			it('skips a provider whose quote rejects and returns remaining results', async () => {
				mockIcpBridgeGetQuote.mockRejectedValue(new Error('OneSec error'));

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: icpSource,
					destinationToken: evmDest,
					amount: 1000,
					tokens: [icpSource, evmDest],
					slippage: 0.5,
					isSourceTokenIcrc2: true,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
			});
		});

		describe('with Solana tokens', () => {
			const solSourceToken = mockValidSplToken;
			const evmDestToken = {
				...mockValidErc20Token,
				network: ETHEREUM_NETWORK
			} as Erc20Token;

			beforeEach(() => {
				vi.clearAllMocks();
			});

			it('should route to fetchSwapAmountsSOLana when source token is Solana', async () => {
				mockSolGetQuote.mockResolvedValue({
					provider: SwapProvider.NEAR_INTENTS,
					receiveAmount: 500n,
					receiveOutMinimum: 490n,
					swapDetails: {} as NearIntentsQuoteResponse
				});

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: solSourceToken,
					destinationToken: evmDestToken,
					amount: 100,
					tokens: [solSourceToken, evmDestToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toHaveLength(1);
				expect(result[0].provider).toBe(SwapProvider.NEAR_INTENTS);
				expect(mockSolGetQuote).toHaveBeenCalled();
			});

			it('should route to fetchSwapAmountsSOLana when destination token is Solana', async () => {
				mockSolGetQuote.mockResolvedValue({
					provider: SwapProvider.NEAR_INTENTS,
					receiveAmount: 500n,
					receiveOutMinimum: 490n,
					swapDetails: {} as NearIntentsQuoteResponse
				});

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmDestToken,
					destinationToken: solSourceToken,
					amount: 100,
					tokens: [evmDestToken, solSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toHaveLength(1);
				expect(result[0].provider).toBe(SwapProvider.NEAR_INTENTS);
			});

			it('should return [] when source is Solana and userSolAddress is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: solSourceToken,
					destinationToken: evmDestToken,
					amount: 100,
					tokens: [solSourceToken, evmDestToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockSolGetQuote).not.toHaveBeenCalled();
			});

			it('should use userEthAddress as source when dest is Solana and source is EVM', async () => {
				mockSolGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmDestToken,
					destinationToken: solSourceToken,
					amount: 100,
					tokens: [evmDestToken, solSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(mockSolGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userAddress: mockEthAddress
					})
				);
			});

			// Regression: the two live cross-chain directions keep the recipient they had
			// before the recipient resolution was shared across the fan-out branches.
			it('should keep passing the Solana address as recipient when the destination is Solana', async () => {
				mockSolGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmDestToken,
					destinationToken: solSourceToken,
					amount: 100,
					tokens: [evmDestToken, solSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(mockSolGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userAddress: mockEthAddress,
						recipientAddress: mockSolAddress
					})
				);
			});

			it('should keep passing the EVM address as recipient when the destination is EVM', async () => {
				mockSolGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: solSourceToken,
					destinationToken: evmDestToken,
					amount: 100,
					tokens: [solSourceToken, evmDestToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(mockSolGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userAddress: mockSolAddress,
						recipientAddress: mockEthAddress
					})
				);
			});

			it('should pass the user Bitcoin address as recipient when the destination is BTC mainnet', async () => {
				mockSolGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: solSourceToken,
					destinationToken: BTC_MAINNET_TOKEN,
					amount: 100,
					tokens: [solSourceToken, BTC_MAINNET_TOKEN],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(mockSolGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userAddress: mockSolAddress,
						recipientAddress: mockBtcAddress
					})
				);
			});

			// A missing destination-chain address must suppress the quote entirely: quoting
			// anyway would let the request fall back to the source-chain address as the
			// payout destination.
			it('should not quote a Solana destination when the user Solana address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmDestToken,
					destinationToken: solSourceToken,
					amount: 100,
					tokens: [evmDestToken, solSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockSolGetQuote).not.toHaveBeenCalled();
			});

			it('should not quote an EVM destination when the user EVM address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: solSourceToken,
					destinationToken: evmDestToken,
					amount: 100,
					tokens: [solSourceToken, evmDestToken],
					slippage: 1,
					userEthAddress: undefined,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockSolGetQuote).not.toHaveBeenCalled();
			});

			it('should not quote a BTC destination when the user Bitcoin address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: solSourceToken,
					destinationToken: BTC_MAINNET_TOKEN,
					amount: 100,
					tokens: [solSourceToken, BTC_MAINNET_TOKEN],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockSolGetQuote).not.toHaveBeenCalled();
			});
		});

		describe('with Bitcoin tokens', () => {
			const btcSourceToken = BTC_MAINNET_TOKEN;

			beforeEach(() => {
				vi.clearAllMocks();
			});

			// Without its own branch a Bitcoin source falls through to the EVM fan-out and is
			// cast to `Erc20Token`, which no EVM provider can quote.
			it('should route a Bitcoin source to the BTC fan-out', async () => {
				mockBtcGetQuote.mockResolvedValue({
					provider: SwapProvider.CHAIN_FUSION,
					receiveAmount: 500n,
					swapDetails: { sourceFees: [], externalFees: [] }
				});

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: btcSourceToken,
					destinationToken: mockValidIcCkToken as IcToken,
					amount: 1,
					tokens: [btcSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(result).toHaveLength(1);
				expect(result[0].provider).toBe(SwapProvider.CHAIN_FUSION);
				expect(mockVeloraGetQuote).not.toHaveBeenCalled();
				expect(mockBtcGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({ userBtcAddress: mockBtcAddress })
				);
			});

			it('should return [] when the user Bitcoin address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: btcSourceToken,
					destinationToken: mockValidIcCkToken as IcToken,
					amount: 1,
					tokens: [btcSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockBtcGetQuote).not.toHaveBeenCalled();
			});

			// A ckBTC source is an ICP source: it keeps taking the ICP-bridge fan-out.
			it('should route a Bitcoin destination through the ICP bridge fan-out', async () => {
				mockIcpBridgeGetQuote.mockResolvedValue({
					provider: SwapProvider.CHAIN_FUSION,
					receiveAmount: 500n,
					swapDetails: { sourceFees: [], externalFees: [] }
				});

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: mockValidIcCkToken as IcToken,
					destinationToken: btcSourceToken,
					amount: 1,
					tokens: [btcSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(result).toHaveLength(1);
				expect(mockIcpBridgeGetQuote).toHaveBeenCalledOnce();
				expect(mockBtcGetQuote).not.toHaveBeenCalled();
			});

			it('should pass the EVM address as recipient for an EVM destination', async () => {
				mockBtcGetQuote.mockResolvedValue(undefined);

				const evmDest = { ...mockValidErc20Token, network: ETHEREUM_NETWORK } as Erc20Token;

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: btcSourceToken,
					destinationToken: evmDest,
					amount: 1,
					tokens: [btcSourceToken, evmDest],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(mockBtcGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userBtcAddress: mockBtcAddress,
						recipientAddress: mockEthAddress
					})
				);
			});

			it('should pass the Solana address as recipient for a Solana destination', async () => {
				mockBtcGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: btcSourceToken,
					destinationToken: mockValidSplToken,
					amount: 1,
					tokens: [btcSourceToken, mockValidSplToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(mockBtcGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userBtcAddress: mockBtcAddress,
						recipientAddress: mockSolAddress
					})
				);
				expect(mockSolGetQuote).not.toHaveBeenCalled();
			});

			it('should not quote a Solana destination when the user Solana address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: btcSourceToken,
					destinationToken: mockValidSplToken,
					amount: 1,
					tokens: [btcSourceToken, mockValidSplToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockBtcGetQuote).not.toHaveBeenCalled();
			});

			// Regression: BTC → ckBTC, today's only live BTC-source pair, keeps the exact
			// quote payload it had before the recipient threading.
			it('should quote an ICP destination without a recipient address', async () => {
				mockBtcGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: btcSourceToken,
					destinationToken: mockValidIcCkToken as IcToken,
					amount: 1,
					tokens: [btcSourceToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(mockBtcGetQuote).toHaveBeenCalledWith({
					sourceToken: btcSourceToken,
					destinationToken: mockValidIcCkToken,
					amount: 100_000_000n,
					userBtcAddress: mockBtcAddress,
					recipientAddress: undefined,
					slippage: 1
				});
			});
		});

		describe('with XRP tokens', () => {
			const evmToken = { ...mockValidErc20Token, network: ETHEREUM_NETWORK } as Erc20Token;

			const quote = {
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: 500n,
				swapDetails: mockNearIntentsQuoteResponse
			};

			beforeEach(() => {
				vi.clearAllMocks();
			});

			// The XRP address is both the quote's user address and 1Click's refund address.
			it('should route an XRP source to the XRP fan-out with the XRP address', async () => {
				mockXrpGetQuote.mockResolvedValueOnce(quote);

				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: XRP_TOKEN,
					destinationToken: evmToken,
					amount: 10,
					tokens: [XRP_TOKEN, evmToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: mockXrpAddress
				});

				expect(result).toEqual([quote]);
				expect(mockXrpGetQuote).toHaveBeenCalledExactlyOnceWith({
					sourceToken: XRP_TOKEN,
					destinationToken: evmToken,
					amount: 10_000_000n,
					userAddress: mockXrpAddress,
					recipientAddress: mockEthAddress,
					slippage: 1
				});
				expect(mockVeloraGetQuote).not.toHaveBeenCalled();
				expect(mockEvmNearIntentsGetQuote).not.toHaveBeenCalled();
			});

			// Without its own branch ahead of the Solana one, an XRP → SOL pair would be quoted by
			// the Solana fan-out with the user's EVM address as the source.
			it('should route an XRP → SOL pair to the XRP fan-out', async () => {
				mockXrpGetQuote.mockResolvedValueOnce(quote);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: XRP_TOKEN,
					destinationToken: mockValidSplToken,
					amount: 10,
					tokens: [XRP_TOKEN, mockValidSplToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: undefined,
					userXrpAddress: mockXrpAddress
				});

				expect(mockXrpGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({ userAddress: mockXrpAddress, recipientAddress: mockSolAddress })
				);
				expect(mockSolGetQuote).not.toHaveBeenCalled();
			});

			it('should return [] for an XRP source when the user XRP address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: XRP_TOKEN,
					destinationToken: evmToken,
					amount: 10,
					tokens: [XRP_TOKEN, evmToken],
					slippage: 1,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockXrpGetQuote).not.toHaveBeenCalled();
				expect(mockVeloraGetQuote).not.toHaveBeenCalled();
			});

			it('should pass the user XRP address as recipient for an XRP destination', async () => {
				mockVeloraGetQuote.mockResolvedValueOnce(undefined);
				mockEvmNearIntentsGetQuote.mockResolvedValueOnce(quote);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmToken,
					destinationToken: XRP_TOKEN,
					amount: 1000,
					tokens: [evmToken, XRP_TOKEN],
					slippage: 0.5,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: mockXrpAddress
				});

				expect(mockEvmNearIntentsGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({ userAddress: mockEthAddress, recipientAddress: mockXrpAddress })
				);
				expect(mockXrpGetQuote).not.toHaveBeenCalled();
			});

			// Quoting anyway would let the request fall back to the EVM source address as the XRP
			// recipient.
			it('should not quote an XRP destination when the user XRP address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmToken,
					destinationToken: XRP_TOKEN,
					amount: 1000,
					tokens: [evmToken, XRP_TOKEN],
					slippage: 0.5,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockVeloraGetQuote).not.toHaveBeenCalled();
				expect(mockEvmNearIntentsGetQuote).not.toHaveBeenCalled();
			});
		});

		describe('with an EVM source and a non-EVM, non-Solana destination', () => {
			const evmSourceToken = { ...mockValidErc20Token, network: ETHEREUM_NETWORK } as Erc20Token;

			beforeEach(() => {
				vi.clearAllMocks();
			});

			it('should pass the user Bitcoin address as recipient when the destination is BTC mainnet', async () => {
				mockVeloraGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmSourceToken,
					destinationToken: BTC_MAINNET_TOKEN,
					amount: 1000,
					tokens: [evmSourceToken, BTC_MAINNET_TOKEN],
					slippage: 0.5,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(mockVeloraGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userAddress: mockEthAddress,
						recipientAddress: mockBtcAddress
					})
				);
				expect(mockBtcGetQuote).not.toHaveBeenCalled();
			});

			// The user's BTC payout address is not available yet: quoting anyway would let
			// the request fall back to the EVM source address as the BTC recipient.
			it('should not quote a BTC destination when the user Bitcoin address is nullish', async () => {
				const result = await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmSourceToken,
					destinationToken: BTC_MAINNET_TOKEN,
					amount: 1000,
					tokens: [evmSourceToken, BTC_MAINNET_TOKEN],
					slippage: 0.5,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(result).toEqual([]);
				expect(mockVeloraGetQuote).not.toHaveBeenCalled();
			});

			// Regression: an EVM → EVM quote's recipient resolves to the user's own EVM
			// address, the value the quote request builder already fell back to when no
			// recipient was passed, so the request payload is unchanged.
			it('should mirror the user EVM address as recipient for an EVM destination', async () => {
				mockVeloraGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmSourceToken,
					destinationToken: mockValidErc20Token,
					amount: 1000,
					tokens: [evmSourceToken, mockValidErc20Token],
					slippage: 0.5,
					userEthAddress: mockEthAddress,
					userSolAddress: undefined,
					userBtcAddress: undefined,
					userXrpAddress: undefined
				});

				expect(mockVeloraGetQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						userAddress: mockEthAddress,
						recipientAddress: mockEthAddress
					})
				);
			});

			// Regression: an ICP destination has no cross-chain payout address, so the quote
			// payload stays exactly what it was before the recipient threading.
			it('should not pass a recipient for an ICP destination', async () => {
				mockVeloraGetQuote.mockResolvedValue(undefined);

				await fetchSwapAmounts({
					identity: mockIdentity,
					sourceToken: evmSourceToken,
					destinationToken: mockValidIcrcToken as IcToken,
					amount: 1000,
					tokens: [evmSourceToken, mockValidIcrcToken as IcToken],
					slippage: 0.5,
					userEthAddress: mockEthAddress,
					userSolAddress: mockSolAddress,
					userBtcAddress: mockBtcAddress,
					userXrpAddress: undefined
				});

				expect(mockVeloraGetQuote).toHaveBeenCalledWith({
					sourceToken: evmSourceToken,
					destinationToken: mockValidIcrcToken,
					amount: expect.any(BigInt),
					userAddress: mockEthAddress,
					recipientAddress: undefined,
					slippage: 0.5
				});
			});
		});
	});

	describe('bounded quote collection', () => {
		const params = {
			sourceToken: mockValidErc20Token,
			destinationToken: mockValidErc20Token,
			amount: 1_000_000n,
			userAddress: mockEthAddress,
			slippage: 1
		};
		const offer = {
			provider: SwapProvider.NEAR_INTENTS as const,
			receiveAmount: 900_000n,
			swapDetails: mockNearIntentsQuoteResponse
		};
		const veloraOffer: SwapMappedResult = {
			provider: SwapProvider.VELORA,
			receiveAmount: 800_000n,
			swapDetails: mockVeloraDeltaPrice,
			type: VeloraSwapTypes.DELTA
		};

		beforeEach(() => {
			vi.useFakeTimers();
			vi.clearAllMocks();
			mockVeloraGetQuote.mockResolvedValue(undefined);
			mockEvmNearIntentsGetQuote.mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('retains a completed offer at the deadline when a competitor never settles', async () => {
			mockVeloraGetQuote.mockReturnValueOnce(new Promise(() => {}));
			mockEvmNearIntentsGetQuote.mockResolvedValueOnce(offer);
			const settled = vi.fn();
			void fetchSwapAmountsEVM(params).then(settled);

			await vi.advanceTimersByTimeAsync(LIFI_QUOTE_TIMEOUT_MS - 1);

			expect(settled).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);

			expect(settled).toHaveBeenCalledExactlyOnceWith([offer]);
		});

		it('ignores participation from an abandoned quote after the deadline', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const onProviderParticipating = vi.fn();
			mockVeloraGetQuote.mockImplementationOnce((observer: SwapQuoteObserver) => {
				participate = observer.onProviderParticipating;
				participate?.(SwapProvider.VELORA);
				return new Promise(() => {});
			});
			const round = fetchSwapAmountsEVM({ ...params, onProviderParticipating });

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			await expect(round).resolves.toEqual([]);
			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.VELORA);

			participate?.(SwapProvider.VELORA);

			expect(onProviderParticipating).toHaveBeenCalledOnce();
		});

		it('retains a mapped ICP offer when a canister quote never settles', async () => {
			vi.mocked(kongBackendApi.kongSwapAmounts).mockReturnValueOnce(new Promise(() => {}));
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValueOnce({
				receiveAmount: 1_000_000n
			});
			const settled = vi.fn();
			void fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken: mockValidIcToken,
				destinationToken: mockValidIcrcToken,
				amount: '10',
				tokens: [mockValidIcToken, mockValidIcrcToken],
				slippage: 1,
				isSourceTokenIcrc2: true,
				userEthAddress: undefined,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			}).then(settled);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			expect(settled).toHaveBeenCalledExactlyOnceWith([
				expect.objectContaining({
					provider: SwapProvider.ICP_SWAP,
					receiveAmount: 1_000_000n - mockValidIcrcToken.fee
				})
			]);
		});

		it('abandons pending ICP bridge quotes and their late participation', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const onProviderParticipating = vi.fn();
			mockIcpBridgeGetQuote.mockImplementationOnce((observer: SwapQuoteObserver) => {
				participate = observer.onProviderParticipating;
				participate?.(SwapProvider.NEAR_INTENTS);
				return new Promise(() => {});
			});
			const settled = vi.fn();
			void fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken: mockValidIcToken,
				destinationToken: mockValidErc20Token,
				amount: '10',
				tokens: [],
				slippage: 1,
				userEthAddress: mockEthAddress,
				userSolAddress: mockSolAddress,
				userBtcAddress: mockBtcAddress,
				userXrpAddress: mockXrpAddress,
				onProviderParticipating
			}).then(settled);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			expect(settled).toHaveBeenCalledExactlyOnceWith([]);

			participate?.(SwapProvider.NEAR_INTENTS);

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.NEAR_INTENTS);
		});

		it('abandons pending BTC quotes and their late participation', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const onProviderParticipating = vi.fn();
			mockBtcGetQuote.mockImplementationOnce((observer: SwapQuoteObserver) => {
				participate = observer.onProviderParticipating;
				participate?.(SwapProvider.NEAR_INTENTS);
				return new Promise(() => {});
			});
			const settled = vi.fn();
			void fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken: BTC_MAINNET_TOKEN,
				destinationToken: mockValidErc20Token,
				amount: '10',
				tokens: [],
				slippage: 1,
				userEthAddress: mockEthAddress,
				userSolAddress: mockSolAddress,
				userBtcAddress: mockBtcAddress,
				userXrpAddress: mockXrpAddress,
				onProviderParticipating
			}).then(settled);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			expect(settled).toHaveBeenCalledExactlyOnceWith([]);

			participate?.(SwapProvider.NEAR_INTENTS);

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.NEAR_INTENTS);
		});

		it('abandons pending XRP quotes and their late participation', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const onProviderParticipating = vi.fn();
			mockXrpGetQuote.mockImplementationOnce((observer: SwapQuoteObserver) => {
				participate = observer.onProviderParticipating;
				participate?.(SwapProvider.NEAR_INTENTS);
				return new Promise(() => {});
			});
			const settled = vi.fn();
			void fetchSwapAmountsXRP({
				...params,
				sourceToken: XRP_TOKEN,
				userAddress: mockXrpAddress,
				onProviderParticipating
			}).then(settled);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			expect(settled).toHaveBeenCalledExactlyOnceWith([]);

			participate?.(SwapProvider.NEAR_INTENTS);

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.NEAR_INTENTS);
		});

		it('ignores SOL participation after all providers finish before the deadline', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const onProviderParticipating = vi.fn();
			mockSolGetQuote.mockImplementationOnce((observer: SwapQuoteObserver) => {
				participate = observer.onProviderParticipating;
				participate?.(SwapProvider.NEAR_INTENTS);
				return Promise.resolve(undefined);
			});
			await fetchSwapAmountsSOL({
				...params,
				sourceToken: mockValidSplToken,
				onProviderParticipating
			});

			participate?.(SwapProvider.NEAR_INTENTS);

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.NEAR_INTENTS);
		});

		it('ignores participation after that provider has settled while a competitor is pending', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const onProviderParticipating = vi.fn();
			mockVeloraGetQuote.mockImplementationOnce((observer: SwapQuoteObserver) => {
				participate = observer.onProviderParticipating;
				participate?.(SwapProvider.VELORA);
				return Promise.resolve(undefined);
			});
			mockEvmNearIntentsGetQuote.mockReturnValueOnce(new Promise(() => {}));
			const round = fetchSwapAmountsEVM({ ...params, onProviderParticipating });
			await vi.advanceTimersByTimeAsync(0);

			participate?.(SwapProvider.VELORA);

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.VELORA);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			await expect(round).resolves.toEqual([]);
		});

		it('waits for the better quote rather than first arrival and finishes without a deadline delay', async () => {
			const near = Promise.withResolvers<typeof offer>();
			mockVeloraGetQuote.mockResolvedValueOnce(veloraOffer);
			mockEvmNearIntentsGetQuote.mockReturnValueOnce(near.promise);
			const now = Date.now();
			const settled = vi.fn();
			const round = fetchSwapAmountsEVM(params);
			void round.then(settled);
			await vi.advanceTimersByTimeAsync(0);

			expect(settled).not.toHaveBeenCalled();

			near.resolve(offer);

			await expect(round).resolves.toEqual([offer, veloraOffer]);
			expect(Date.now()).toBe(now);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('returns immediately without a deadline timer or participation when no providers are enabled', async () => {
			const enabled = evmSwapProviders.map(({ isEnabled }) => isEnabled);
			evmSwapProviders.forEach((provider) => {
				provider.isEnabled = false;
			});
			const onProviderParticipating = vi.fn();
			try {
				await expect(fetchSwapAmountsEVM({ ...params, onProviderParticipating })).resolves.toEqual(
					[]
				);
				expect(mockVeloraGetQuote).not.toHaveBeenCalled();
				expect(mockEvmNearIntentsGetQuote).not.toHaveBeenCalled();
				expect(onProviderParticipating).not.toHaveBeenCalled();
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				evmSwapProviders.forEach((provider, index) => {
					provider.isEnabled = enabled[index];
				});
			}
		});

		it('preserves the typed minimum refusal at the deadline when no competitor quoted', async () => {
			const error = new SwapAmountTooLowError('Amount is too low', 8300n);
			mockVeloraGetQuote.mockReturnValueOnce(new Promise(() => {}));
			mockEvmNearIntentsGetQuote.mockRejectedValueOnce(error);
			const rejected = vi.fn();
			const settled = vi.fn();
			void fetchSwapAmountsEVM(params).then(settled, rejected);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			expect(rejected).toHaveBeenCalledExactlyOnceWith(error);
			expect(settled).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		});

		it('returns no offers and leaves no deadline timer when all EVM providers hang', async () => {
			mockVeloraGetQuote.mockReturnValueOnce(new Promise(() => {}));
			mockEvmNearIntentsGetQuote.mockReturnValueOnce(new Promise(() => {}));
			const round = fetchSwapAmountsEVM(params);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			await expect(round).resolves.toEqual([]);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('ignores late fulfillment after the deadline without changing a newer round', async () => {
			const late = Promise.withResolvers<SwapMappedResult>();
			mockVeloraGetQuote.mockReturnValueOnce(late.promise);
			mockEvmNearIntentsGetQuote.mockResolvedValueOnce(offer);
			const settled = vi.fn();
			const round = fetchSwapAmountsEVM(params);
			void round.then(settled);
			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);
			const accepted = await round;
			mockVeloraGetQuote.mockResolvedValueOnce(veloraOffer);
			const newer = await fetchSwapAmountsEVM(params);

			late.resolve({ ...veloraOffer, receiveAmount: 2_000_000n });
			await vi.advanceTimersByTimeAsync(0);

			expect(accepted).toEqual([offer]);
			expect(newer).toEqual([veloraOffer]);
			expect(settled).toHaveBeenCalledExactlyOnceWith([offer]);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('handles late rejection without an unhandled error or a changed no-offers result', async () => {
			const late = Promise.withResolvers<undefined>();
			const unhandled = vi.fn();
			process.on('unhandledRejection', unhandled);
			try {
				mockVeloraGetQuote.mockReturnValueOnce(late.promise);
				const round = fetchSwapAmountsEVM(params);
				await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

				await expect(round).resolves.toEqual([]);

				late.reject(new SwapAmountTooLowError('Amount is too low', 8300n));
				await vi.advanceTimersByTimeAsync(0);

				await expect(round).resolves.toEqual([]);
				expect(unhandled).not.toHaveBeenCalled();
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				process.off('unhandledRejection', unhandled);
			}
		});

		it('retains every completed offer sorted by amount when a third provider hangs', async () => {
			const count = evmSwapProviders.length;
			evmSwapProviders.push({
				key: SwapProvider.LIFI,
				isEnabled: true,
				getQuote: () => new Promise<SwapMappedResult | undefined>(() => {}),
				getSupportedDestinations: () => ({})
			});
			try {
				mockVeloraGetQuote.mockResolvedValueOnce(veloraOffer);
				mockEvmNearIntentsGetQuote.mockResolvedValueOnce(offer);
				const round = fetchSwapAmountsEVM(params);

				await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

				await expect(round).resolves.toEqual([offer, veloraOffer]);
			} finally {
				evmSwapProviders.splice(count);
			}
		});

		it('retains a valid competitor when a provider throws synchronously', async () => {
			mockVeloraGetQuote.mockImplementationOnce(() => {
				throw new Error('Provider setup failed');
			});
			mockEvmNearIntentsGetQuote.mockResolvedValueOnce(offer);

			await expect(fetchSwapAmountsEVM(params)).resolves.toEqual([offer]);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('ignores delayed ICP lookup participation and mapping after the deadline', async () => {
			let participate: SwapQuoteObserver['onProviderParticipating'];
			const late = Promise.withResolvers<ICPSwapAmountReply>();
			vi.mocked(kongBackendApi.kongSwapAmounts).mockReturnValueOnce(new Promise(() => {}));
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockImplementationOnce(
				(observer: SwapQuoteObserver) => {
					participate = observer.onProviderParticipating;
					return late.promise;
				}
			);
			const onProviderParticipating = vi.fn();
			const round = fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken: mockValidIcToken,
				destinationToken: mockValidIcrcToken,
				amount: '10',
				tokens: [mockValidIcToken, mockValidIcrcToken],
				slippage: 1,
				isSourceTokenIcrc2: true,
				userEthAddress: undefined,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined,
				onProviderParticipating
			});
			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			await expect(round).resolves.toEqual([]);

			const analyticsCount = vi.mocked(trackEvent).mock.calls.length;

			participate?.(SwapProvider.ICP_SWAP);
			late.resolve({ receiveAmount: 1_000_000n });
			await vi.advanceTimersByTimeAsync(0);

			await expect(round).resolves.toEqual([]);
			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.KONG_SWAP);
			expect(trackEvent).toHaveBeenCalledTimes(analyticsCount);
			expect(vi.getTimerCount()).toBe(0);
			expect(kongBackendApi.kongSwapAmounts).toHaveBeenCalledWith(
				expect.not.objectContaining({
					onProviderParticipating: expect.anything()
				})
			);
		});

		it('clears the deadline timer before propagating an early typed minimum refusal', async () => {
			const error = new SwapAmountTooLowError('Amount is too low', 8300n);
			mockEvmNearIntentsGetQuote.mockRejectedValueOnce(error);

			await expect(fetchSwapAmountsEVM(params)).rejects.toBe(error);

			expect(vi.getTimerCount()).toBe(0);
		});

		it('returns no offers without delay when every quote fails before the deadline', async () => {
			mockVeloraGetQuote.mockRejectedValueOnce(new Error('Velora unavailable'));
			mockEvmNearIntentsGetQuote.mockRejectedValueOnce(new Error('NEAR unavailable'));
			const now = Date.now();

			await expect(fetchSwapAmountsEVM(params)).resolves.toEqual([]);

			expect(Date.now()).toBe(now);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('returns no offers at the deadline when every SOL quote hangs', async () => {
			mockSolGetQuote.mockReturnValueOnce(new Promise(() => {}));
			const settled = vi.fn();
			void fetchSwapAmountsSOL({ ...params, sourceToken: mockValidSplToken }).then(settled);

			await vi.advanceTimersByTimeAsync(SWAP_QUOTE_TIMEOUT_MS);

			expect(settled).toHaveBeenCalledExactlyOnceWith([]);
		});
	});

	describe('fetchSwapAmountsEVM', () => {
		const sourceToken: Erc20Token = {
			...mockValidErc20Token,
			symbol: 'SRC',
			decimals: 18,
			network: { ...mockValidErc20Token.network, chainId: 1n },
			address: '0xSrcAddress'
		};

		const destinationToken: Erc20Token = {
			...mockValidErc20Token,
			symbol: 'DST',
			decimals: 6,
			network: { ...mockValidErc20Token.network, chainId: 137n },
			address: '0xDestAddress'
		};

		const amount = BigInt('1000000000000000000');
		const userAddress = '0xUser';
		const slippage = 1.5;

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('returns [] when all providers return undefined', async () => {
			mockVeloraGetQuote.mockResolvedValue(undefined);

			const result = await fetchSwapAmountsEVM({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(result).toEqual([]);
		});

		it('returns provider results and passes params correctly', async () => {
			mockVeloraGetQuote.mockResolvedValue({
				provider: SwapProvider.VELORA,
				receiveAmount: 123n,
				swapDetails: {},
				type: 'delta'
			});

			const result = await fetchSwapAmountsEVM({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(mockVeloraGetQuote).toHaveBeenCalledWith({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});
			expect(result).toHaveLength(1);
			expect(result[0].provider).toBe(SwapProvider.VELORA);
			expect(result[0].receiveAmount).toBe(123n);
			expect(result[0].type).toBe('delta');
		});

		it('returns [] when userAddress is nullish', async () => {
			const result = await fetchSwapAmountsEVM({
				sourceToken,
				destinationToken,
				amount,
				userAddress: undefined,
				slippage
			});

			expect(mockVeloraGetQuote).not.toHaveBeenCalled();
			expect(result).toEqual([]);
		});

		it('sorts results by receiveAmount descending', async () => {
			mockVeloraGetQuote.mockResolvedValue({
				provider: SwapProvider.VELORA,
				receiveAmount: 100n,
				swapDetails: {},
				type: 'delta'
			});

			const result = await fetchSwapAmountsEVM({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(result).toHaveLength(1);
			expect(result[0].receiveAmount).toBe(100n);
		});

		it('skips providers whose quote rejects', async () => {
			mockVeloraGetQuote.mockRejectedValue(new Error('Velora error'));

			const result = await fetchSwapAmountsEVM({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(result).toEqual([]);
		});

		it('rethrows an amount-too-low refusal when no provider quoted', async () => {
			mockVeloraGetQuote.mockResolvedValueOnce(undefined);
			mockEvmNearIntentsGetQuote.mockRejectedValueOnce(
				new SwapAmountTooLowError('Amount is too low for bridge, try at least 8300', 8300n)
			);

			await expect(
				fetchSwapAmountsEVM({
					sourceToken,
					destinationToken,
					amount,
					userAddress,
					slippage
				})
			).rejects.toThrow(SwapAmountTooLowError);
		});

		it('drops an amount-too-low refusal when another provider quoted', async () => {
			mockVeloraGetQuote.mockResolvedValueOnce({
				provider: SwapProvider.VELORA,
				receiveAmount: 123n,
				swapDetails: {},
				type: 'delta'
			});
			mockEvmNearIntentsGetQuote.mockRejectedValueOnce(
				new SwapAmountTooLowError('Amount is too low for bridge, try at least 8300', 8300n)
			);

			const result = await fetchSwapAmountsEVM({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(result).toHaveLength(1);
			expect(result[0].provider).toBe(SwapProvider.VELORA);
		});

		describe('a route through an in-between token', () => {
			const viaIntermediateToken = new SwapViaIntermediateTokenError({
				intermediateToken: mockValidErc20Token,
				provider: SwapProvider.LIFI
			});

			it('rethrows it when no provider quoted', async () => {
				mockVeloraGetQuote.mockResolvedValueOnce(undefined);
				mockEvmNearIntentsGetQuote.mockRejectedValueOnce(viaIntermediateToken);

				await expect(
					fetchSwapAmountsEVM({ sourceToken, destinationToken, amount, userAddress, slippage })
				).rejects.toBe(viaIntermediateToken);
			});

			it('rethrows an amount-too-low refusal in its place', async () => {
				mockVeloraGetQuote.mockRejectedValueOnce(viaIntermediateToken);
				mockEvmNearIntentsGetQuote.mockRejectedValueOnce(
					new SwapAmountTooLowError('Amount is too low for bridge, try at least 8300', 8300n)
				);

				await expect(
					fetchSwapAmountsEVM({ sourceToken, destinationToken, amount, userAddress, slippage })
				).rejects.toThrow(SwapAmountTooLowError);
			});

			it('drops it when another provider quoted', async () => {
				mockVeloraGetQuote.mockResolvedValueOnce({
					provider: SwapProvider.VELORA,
					receiveAmount: 123n,
					swapDetails: {},
					type: 'delta'
				});
				mockEvmNearIntentsGetQuote.mockRejectedValueOnce(viaIntermediateToken);

				const result = await fetchSwapAmountsEVM({
					sourceToken,
					destinationToken,
					amount,
					userAddress,
					slippage
				});

				expect(result).toHaveLength(1);
				expect(result[0].provider).toBe(SwapProvider.VELORA);
			});
		});
	});

	describe('fetchSwapAmountsSOL', () => {
		const sourceToken = mockValidSplToken;
		const destinationToken = {
			...mockValidErc20Token,
			network: ETHEREUM_NETWORK
		} as Erc20Token;

		const amount = 1_000_000n;
		const slippage = 1.5;

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should return [] when userAddress is nullish', async () => {
			const result = await fetchSwapAmountsSOL({
				sourceToken,
				destinationToken,
				amount,
				userAddress: undefined,
				slippage
			});

			expect(result).toEqual([]);
			expect(mockSolGetQuote).not.toHaveBeenCalled();
		});

		it('should return provider results and pass params correctly', async () => {
			const mockQuote = {
				provider: SwapProvider.NEAR_INTENTS as const,
				receiveAmount: 900_000n,
				receiveOutMinimum: 890_000n,
				swapDetails: {} as NearIntentsQuoteResponse
			};

			mockSolGetQuote.mockResolvedValue(mockQuote);

			const result = await fetchSwapAmountsSOL({
				sourceToken,
				destinationToken,
				amount,
				userAddress: mockSolAddress,
				slippage
			});

			expect(result).toEqual([mockQuote]);
			expect(mockSolGetQuote).toHaveBeenCalledWith(
				expect.objectContaining({
					sourceToken,
					destinationToken,
					amount,
					userAddress: mockSolAddress,
					slippage
				})
			);
		});

		it('should return [] when all providers return undefined', async () => {
			mockSolGetQuote.mockResolvedValue(undefined);

			const result = await fetchSwapAmountsSOL({
				sourceToken,
				destinationToken,
				amount,
				userAddress: mockSolAddress,
				slippage
			});

			expect(result).toEqual([]);
		});

		it('should skip providers whose quote rejects', async () => {
			mockSolGetQuote.mockRejectedValue(new Error('Provider error'));

			const result = await fetchSwapAmountsSOL({
				sourceToken,
				destinationToken,
				amount,
				userAddress: mockSolAddress,
				slippage
			});

			expect(result).toEqual([]);
		});

		it('should rethrow an amount-too-low refusal when no provider quoted', async () => {
			mockSolGetQuote.mockRejectedValueOnce(
				new SwapAmountTooLowError('Amount is too low for bridge, try at least 8300', 8300n)
			);

			await expect(
				fetchSwapAmountsSOL({
					sourceToken,
					destinationToken,
					amount,
					userAddress: mockSolAddress,
					slippage
				})
			).rejects.toThrow(SwapAmountTooLowError);
		});
	});

	describe('fetchSwapAmountsXRP', () => {
		const destinationToken = { ...mockValidErc20Token, network: ETHEREUM_NETWORK } as Erc20Token;

		const params = {
			sourceToken: XRP_TOKEN,
			destinationToken,
			amount: 10_000_000n,
			userAddress: mockXrpAddress,
			recipientAddress: mockEthAddress,
			slippage: 1
		};

		const offer = {
			provider: SwapProvider.NEAR_INTENTS as const,
			receiveAmount: 500n,
			swapDetails: mockNearIntentsQuoteResponse
		};

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should keep an offer without a deposit memo', async () => {
			mockXrpGetQuote.mockResolvedValueOnce(offer);

			await expect(fetchSwapAmountsXRP(params)).resolves.toEqual([offer]);

			expect(trackEvent).not.toHaveBeenCalled();
		});

		// Nothing documents how a deposit memo has to travel with an XRP payment, so the offer is left
		// out, and reported so that the change shows up in the analytics.
		it('should leave out an offer that comes with a deposit memo and report it', async () => {
			mockXrpGetQuote.mockResolvedValueOnce({
				...offer,
				swapDetails: {
					...mockNearIntentsQuoteResponse,
					quote: { ...mockNearIntentsQuoteResponse.quote, depositMemo: '12345' }
				}
			});

			await expect(fetchSwapAmountsXRP(params)).resolves.toEqual([]);

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: PLAUSIBLE_EVENTS.SWAP_OFFER,
				metadata: {
					event_context: PLAUSIBLE_EVENT_CONTEXTS.TOKENS,
					event_subcontext: SwapProvider.NEAR_INTENTS,
					event_severity: PLAUSIBLE_EVENT_SEVERITIES.ERROR,
					result_status: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR,
					result_error_type: PLAUSIBLE_EVENT_SWAP_OFFER_ERROR_TYPES.DEPOSIT_MEMO,
					token_symbol: XRP_TOKEN.symbol,
					token_network: XRP_TOKEN.network.name,
					token2_symbol: destinationToken.symbol,
					token2_network: ETHEREUM_NETWORK.name
				}
			});
		});
	});

	describe('fetchVeloraDeltaSwap', () => {
		const mockSourceToken = {
			...mockValidErc20Token,
			address: mockEthAddress,
			decimals: 18
		};

		const mockDestinationToken = {
			...mockValidErc20Token,
			address: '0xDestinationToken',
			decimals: 6,
			enabled: true
		};

		const mockSwapAmount = '1000000000000000000'; // 1 ETH
		const mockReceiveAmount = 900000000n; // 0.9 DST
		const mockSlippageValue = '0.5';
		const mockSourceNetwork = ETHEREUM_NETWORK;
		const mockUserAddress = mockEthAddress;
		const mockGas = '21000';
		const mockMaxFeePerGas = '20000000000';
		const mockMaxPriorityFeePerGas = '2000000000';

		// `parseToken` reads the swap amount in the token's unit, so the route sells it scaled.
		const mockParsedSwapAmount = BigInt(mockSwapAmount) * 10n ** 18n;

		const mockSwapDetails: DeltaPrice = {
			...mockVeloraDeltaPrice,
			route: {
				...mockVeloraDeltaPrice.route,
				origin: {
					...mockVeloraDeltaPrice.route.origin,
					input: {
						...mockVeloraDeltaPrice.route.origin.input,
						amount: `${mockParsedSwapAmount}`
					}
				}
			}
		};

		const mockDeltaContractAddress = VELORA_DELTA_ADDRESSES[ETHEREUM_NETWORK.id];

		// The clock is pinned so that the deadline the wallet asks for on either path is this one.
		const mockDeadline = 1234567890;

		// The order the server builds from the mock quote at the default 0.5% slippage: the origin
		// output (900000000) less the slippage, paid to the owner through a zero beneficiary.
		const mockDeltaOrder = (order: Partial<DeltaAuctionOrder> = {}): DeltaAuctionOrder => ({
			owner: mockUserAddress,
			beneficiary: ZERO_ETH_ADDRESS,
			srcToken: mockSourceToken.address,
			destToken: mockDestinationToken.address,
			srcAmount: `${mockParsedSwapAmount}`,
			destAmount: '895500000',
			expectedAmount: '900000000',
			deadline: mockDeadline,
			kind: 0,
			nonce: '1',
			permit: '0x',
			partnerAndFee: '512',
			metadata: '0x',
			bridge: {
				protocolSelector: '0x00000000',
				destinationChainId: 0,
				outputToken: ZERO_ETH_ADDRESS,
				scalingFactor: 0,
				protocolData: '0x'
			},
			...order
		});

		const mockBuiltDeltaOrder = (order?: Partial<DeltaAuctionOrder>) => ({
			toSign: { domain: {}, types: {}, value: mockDeltaOrder(order) },
			orderHash: 'mock-order-hash'
		});

		const mockProgress = vi.fn();

		let mockSdk: {
			delta: {
				getDeltaContract: ReturnType<typeof vi.fn>;
				buildDeltaOrder: ReturnType<typeof vi.fn>;
				postDeltaOrder: ReturnType<typeof vi.fn>;
				getDeltaOrderById: ReturnType<typeof vi.fn>;
			};
		};
		let mockDeltaContract: {
			getDeltaContract: ReturnType<typeof vi.fn>;
			buildDeltaOrder: ReturnType<typeof vi.fn>;
			postDeltaOrder: ReturnType<typeof vi.fn>;
			getDeltaOrderById: ReturnType<typeof vi.fn>;
		};
		let mockDeltaContractGetDeltaContract: ReturnType<typeof vi.fn>;
		let mockDeltaContractBuildDeltaOrder: ReturnType<typeof vi.fn>;
		let mockDeltaContractPostDeltaOrder: ReturnType<typeof vi.fn>;
		let mockDeltaContractGetDeltaOrderById: ReturnType<typeof vi.fn>;

		beforeEach(() => {
			vi.clearAllMocks();

			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime((mockDeadline - PERMIT_DEADLINE_SECONDS) * 1000);

			mockDeltaContractGetDeltaOrderById = vi.fn();
			mockDeltaContractPostDeltaOrder = vi.fn();
			mockDeltaContractBuildDeltaOrder = vi.fn();
			mockDeltaContractGetDeltaContract = vi.fn();

			mockDeltaContract = {
				getDeltaContract: mockDeltaContractGetDeltaContract,
				buildDeltaOrder: mockDeltaContractBuildDeltaOrder,
				postDeltaOrder: mockDeltaContractPostDeltaOrder,
				getDeltaOrderById: mockDeltaContractGetDeltaOrderById
			};

			mockSdk = {
				delta: mockDeltaContract
			};

			vi.mocked(constructSimpleSDK).mockReturnValue(
				mockSdk as unknown as ReturnType<typeof constructSimpleSDK>
			);
			// The server echoes the permit it was given, or none.
			mockDeltaContractBuildDeltaOrder.mockImplementation(({ permit }: BuildDeltaOrderParams) =>
				Promise.resolve(mockBuiltDeltaOrder({ permit: permit ?? '0x' }))
			);
			mockDeltaContractPostDeltaOrder.mockResolvedValue({ id: 'mock-auction-id' });
			vi.mocked(geSwapEthTokenAddress).mockImplementation(({ address }) => address);

			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);

			vi.mocked(createPermit).mockResolvedValue({
				nonce: '0',
				deadline: mockDeadline,
				encodedPermit: '0xpermitdata'
			});
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('should execute delta swap successfully when isGasless is false', async () => {
			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			});

			expect(mockProgress).toHaveBeenCalledWith(ProgressStepsSwap.UPDATE_UI);
			expect(createPermit).not.toHaveBeenCalled();
		});

		it('throws for a native (default Ethereum) source token instead of approving a contract-less coin', async () => {
			const nativeSourceToken = {
				...mockSourceToken,
				standard: { code: 'ethereum' },
				category: 'default'
			} as unknown as Erc20Token;

			await expect(
				fetchVeloraDeltaSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken: nativeSourceToken,
					destinationToken: mockDestinationToken,
					swapAmount: mockSwapAmount,
					sourceNetwork: mockSourceNetwork,
					receiveAmount: mockReceiveAmount,
					slippageValue: mockSlippageValue,
					userAddress: mockUserAddress,
					gas: BigInt(mockGas),
					isGasless: false,
					maxFeePerGas: BigInt(mockMaxFeePerGas),
					maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
					swapDetails: mockSwapDetails
				})
			).rejects.toThrow('Velora Delta swaps do not support native source tokens.');

			expect(mockDeltaContractPostDeltaOrder).not.toHaveBeenCalled();
		});

		it('should execute delta swap successfully when isGasless is true', async () => {
			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: true,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			});

			expect(mockProgress).toHaveBeenCalledWith(ProgressStepsSwap.UPDATE_UI);
			expect(createPermit).toHaveBeenCalled();

			// The permit rides along, but the order nonce must stay unset: the server randomizes
			// it, and the per-token permit counter would collide per address on /v2/delta/orders.
			const [[buildParams]] = mockDeltaContractBuildDeltaOrder.mock.calls;

			expect(buildParams).toMatchObject({
				deadline: mockDeadline,
				permit: '0xpermitdata'
			});
			expect(buildParams).not.toHaveProperty('nonce');
		});

		it('refuses a network with no pinned Delta contract before approving anything', async () => {
			await expect(
				fetchVeloraDeltaSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken: mockSourceToken,
					destinationToken: mockDestinationToken,
					swapAmount: mockSwapAmount,
					sourceNetwork: SEPOLIA_NETWORK,
					receiveAmount: mockReceiveAmount,
					slippageValue: mockSlippageValue,
					userAddress: mockUserAddress,
					gas: BigInt(mockGas),
					isGasless: false,
					maxFeePerGas: BigInt(mockMaxFeePerGas),
					maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
					swapDetails: mockSwapDetails
				})
			).rejects.toThrow(VeloraSwapRejectedError);

			expect(approveToken).not.toHaveBeenCalled();
			expect(mockDeltaContractBuildDeltaOrder).not.toHaveBeenCalled();
			expect(mockDeltaContractPostDeltaOrder).not.toHaveBeenCalled();
		});

		it('refuses a destination on another network before approving anything', async () => {
			const { route } = mockSwapDetails;

			await expect(
				fetchVeloraDeltaSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken: mockSourceToken,
					destinationToken: { ...mockDestinationToken, network: BASE_NETWORK },
					swapAmount: mockSwapAmount,
					sourceNetwork: mockSourceNetwork,
					receiveAmount: mockReceiveAmount,
					slippageValue: mockSlippageValue,
					userAddress: mockUserAddress,
					gas: BigInt(mockGas),
					isGasless: true,
					maxFeePerGas: BigInt(mockMaxFeePerGas),
					maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
					swapDetails: {
						...mockSwapDetails,
						route: {
							...route,
							destination: {
								...route.destination,
								output: {
									...route.destination.output,
									token: {
										chainId: Number(BASE_NETWORK.chainId),
										address: mockDestinationToken.address
									}
								}
							}
						}
					}
				})
			).rejects.toThrow('Velora swap rejected: the swap goes to another network');

			expect(approveToken).not.toHaveBeenCalled();
			expect(createPermit).not.toHaveBeenCalled();
			expect(mockDeltaContractBuildDeltaOrder).not.toHaveBeenCalled();
			expect(mockDeltaContractPostDeltaOrder).not.toHaveBeenCalled();
		});

		it('registers an active user transaction and leaves settlement to the poller', async () => {
			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			});

			expect(
				activeUserTransactionsServices.createActiveUserTransaction
			).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					identity: mockIdentity,
					data: {
						Velora: expect.objectContaining({
							mode: { Delta: null },
							// The row stores base units: the 18-decimal source token scales the amount.
							amount: BigInt(mockSwapAmount) * 10n ** 18n
						})
					},
					externalRefs: expect.arrayContaining([
						{ key: VELORA_EXTERNAL_REF_KEYS.AUCTION_ID, value: 'mock-auction-id' },
						{ key: VELORA_EXTERNAL_REF_KEYS.ORDER_HASH, value: 'mock-order-hash' },
						{
							key: VELORA_EXTERNAL_REF_KEYS.CHAIN_ID,
							value: `${mockSourceNetwork.chainId}`
						}
					])
				})
			);

			// Settlement is the global AUT poller's job now — the modal must not block on it.
			expect(mockDeltaContractGetDeltaOrderById).not.toHaveBeenCalled();
			expect(mockProgress).toHaveBeenCalledWith(ProgressStepsSwap.UPDATE_UI);
		});

		it('snapshots the USD value of the source amount at commit time', async () => {
			// The row's terminal analytics must report the value the user swapped at,
			// not the rate whenever the swap happens to settle.
			vi.spyOn(exchangeDerived, 'exchanges', 'get').mockReturnValue(
				readable({ [mockSourceToken.id]: { usd: 2 } })
			);

			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			});

			expect(
				activeUserTransactionsServices.createActiveUserTransaction
			).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					externalRefs: expect.arrayContaining([
						{
							key: VELORA_EXTERNAL_REF_KEYS.USD_SOURCE_VALUE,
							value: `${Number(mockSwapAmount) * 2}`
						}
					])
				})
			);
		});

		it('omits the USD value when the source token has no exchange rate', async () => {
			vi.spyOn(exchangeDerived, 'exchanges', 'get').mockReturnValue(readable({}));

			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			});

			const [[{ externalRefs }]] = vi.mocked(
				activeUserTransactionsServices.createActiveUserTransaction
			).mock.calls;

			expect(externalRefs).not.toContainEqual(
				expect.objectContaining({ key: VELORA_EXTERNAL_REF_KEYS.USD_SOURCE_VALUE })
			);
		});

		it('does not fail the swap when registering the active user transaction fails', async () => {
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockRejectedValueOnce(
				new Error('backend down')
			);

			await expect(
				fetchVeloraDeltaSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken: mockSourceToken,
					destinationToken: mockDestinationToken,
					swapAmount: mockSwapAmount,
					sourceNetwork: mockSourceNetwork,
					receiveAmount: mockReceiveAmount,
					slippageValue: mockSlippageValue,
					userAddress: mockUserAddress,
					gas: BigInt(mockGas),
					isGasless: false,
					maxFeePerGas: BigInt(mockMaxFeePerGas),
					maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
					swapDetails: mockSwapDetails
				})
			).resolves.toBeUndefined();

			expect(mockProgress).toHaveBeenLastCalledWith(ProgressStepsSwap.UPDATE_UI);
		});

		it('rounds the slippage to integer basis points when building the order', async () => {
			// 29 bps on the mock quote's origin output (900000000) → minimum 897390000.
			mockDeltaContractBuildDeltaOrder.mockResolvedValue(
				mockBuiltDeltaOrder({ destAmount: '897390000' })
			);

			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				// 0.29 * 100 === 28.999999999999996 in IEEE-754 — must reach the SDK as 29
				slippageValue: '0.29',
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			});

			expect(mockDeltaContractBuildDeltaOrder).toHaveBeenCalledWith(
				expect.objectContaining({ slippage: 29 })
			);
		});

		it('refuses to sign an order whose destAmount is below the slippage minimum', async () => {
			// The server-built minimum guarantees less than the quoted origin output (900000000)
			// minus the 0.5% slippage the user accepted (895500000).
			mockDeltaContractBuildDeltaOrder.mockResolvedValue(
				mockBuiltDeltaOrder({ destAmount: '895499999' })
			);

			await expect(
				fetchVeloraDeltaSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken: mockSourceToken,
					destinationToken: mockDestinationToken,
					swapAmount: mockSwapAmount,
					sourceNetwork: mockSourceNetwork,
					receiveAmount: mockReceiveAmount,
					slippageValue: mockSlippageValue,
					userAddress: mockUserAddress,
					gas: BigInt(mockGas),
					isGasless: false,
					maxFeePerGas: BigInt(mockMaxFeePerGas),
					maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
					swapDetails: mockSwapDetails
				})
			).rejects.toThrow(
				// The `Slippage exceeded.` prefix is what the wizards match to show the slippage hint.
				'Slippage exceeded. Velora returned 895499999, expected at least 895500000.'
			);

			expect(signPrehash).not.toHaveBeenCalled();
			expect(mockDeltaContractPostDeltaOrder).not.toHaveBeenCalled();
		});

		it('signs an order whose minimum is exactly the one Velora computes on integers', async () => {
			// A real quote and order Velora returned on 2026-10-23 for 100 USDC to WETH at 1%: the
			// signed minimum is 41173455568984299; in floating point the same minimum comes out as
			// 41173455568984304.
			const quotedOutput = '41589349059580101';
			const { origin, destination } = mockSwapDetails.route;

			mockDeltaContractBuildDeltaOrder.mockResolvedValue(
				mockBuiltDeltaOrder({ destAmount: '41173455568984299', expectedAmount: quotedOutput })
			);

			await fetchVeloraDeltaSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: '1',
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: {
					...mockSwapDetails,
					route: {
						...mockSwapDetails.route,
						origin: { ...origin, output: { ...origin.output, amount: quotedOutput } },
						destination: {
							...destination,
							output: { ...destination.output, amount: quotedOutput }
						}
					}
				}
			});

			expect(signPrehash).toHaveBeenCalledOnce();
			expect(mockDeltaContractPostDeltaOrder).toHaveBeenCalledOnce();
		});

		describe('binding the order to the reviewed swap', () => {
			const params = {
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				receiveAmount: mockReceiveAmount,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				isGasless: false,
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails
			};

			it('approves the pinned Delta contract, never one the API names', async () => {
				await fetchVeloraDeltaSwap(params);

				expect(approveToken).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ to: mockDeltaContractAddress })
				);
				expect(mockDeltaContractGetDeltaContract).not.toHaveBeenCalled();
			});

			it('permits the pinned Delta contract', async () => {
				await fetchVeloraDeltaSwap({ ...params, isGasless: true });

				expect(createPermit).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ spender: mockDeltaContractAddress })
				);
			});

			it('asks for an approved order that expires when a permit would', async () => {
				await fetchVeloraDeltaSwap(params);

				expect(mockDeltaContractBuildDeltaOrder).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ deadline: mockDeadline })
				);
				expect(mockDeltaContractPostDeltaOrder).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ order: expect.objectContaining({ deadline: mockDeadline }) })
				);
			});

			it('hashes the checked order with the pinned domain and the Delta order types', async () => {
				await fetchVeloraDeltaSwap(params);

				expect(getSignParamsEIP712).toHaveBeenCalledExactlyOnceWith({
					domain: {
						name: 'Portikus',
						version: '2.0.0',
						chainId: Number(mockSourceNetwork.chainId),
						verifyingContract: mockDeltaContractAddress
					},
					types: VELORA_DELTA_ORDER_TYPES,
					value: mockDeltaOrder()
				});
				expect(mockDeltaContractPostDeltaOrder).toHaveBeenCalledExactlyOnceWith({
					order: mockDeltaOrder(),
					signature: 'mock-signature'
				});
			});

			it('refuses a route selling another amount before approving anything', async () => {
				await expect(
					fetchVeloraDeltaSwap({
						...params,
						swapDetails: {
							...mockSwapDetails,
							route: {
								...mockSwapDetails.route,
								origin: {
									...mockSwapDetails.route.origin,
									input: { ...mockSwapDetails.route.origin.input, amount: '1' }
								}
							}
						}
					})
				).rejects.toThrow(VeloraSwapRejectedError);

				expect(approveToken).not.toHaveBeenCalled();
				expect(mockDeltaContractBuildDeltaOrder).not.toHaveBeenCalled();
			});

			it.each([
				{ case: 'pays another beneficiary', order: { beneficiary: mockEthAddress2 } },
				{ case: 'belongs to another owner', order: { owner: mockEthAddress2 } },
				{ case: 'sells another amount', order: { srcAmount: '1' } },
				{ case: 'carries a permit OISY did not sign', order: { permit: '0xpermitdata' } },
				// The mock quote names a 0.25% partner fee; the order may still carry none.
				{
					case: 'takes the partner fee the quote names',
					order: { partnerAndFee: `${512n | 25n}` }
				},
				{
					case: 'stays fillable 30 days longer than asked',
					order: { deadline: mockDeadline + 30 * 24 * 60 * 60 }
				}
			])('refuses to sign an order that $case', async ({ order }) => {
				mockDeltaContractBuildDeltaOrder.mockResolvedValue(mockBuiltDeltaOrder(order));

				await expect(fetchVeloraDeltaSwap(params)).rejects.toThrow(VeloraSwapRejectedError);

				expect(signPrehash).not.toHaveBeenCalled();
				expect(mockDeltaContractPostDeltaOrder).not.toHaveBeenCalled();
			});

			it('refuses to sign a gasless order that drops the permit', async () => {
				mockDeltaContractBuildDeltaOrder.mockResolvedValue(mockBuiltDeltaOrder());

				await expect(fetchVeloraDeltaSwap({ ...params, isGasless: true })).rejects.toThrow(
					VeloraSwapRejectedError
				);

				expect(signPrehash).not.toHaveBeenCalled();
			});

			it('refuses to sign a gasless order that outlives its permit', async () => {
				mockDeltaContractBuildDeltaOrder.mockResolvedValue(
					mockBuiltDeltaOrder({ permit: '0xpermitdata', deadline: mockDeadline + 1 })
				);

				await expect(fetchVeloraDeltaSwap({ ...params, isGasless: true })).rejects.toThrow(
					'Velora swap rejected: the order expires at another time'
				);

				expect(signPrehash).not.toHaveBeenCalled();
				expect(mockDeltaContractPostDeltaOrder).not.toHaveBeenCalled();
			});
		});
	});

	describe('fetchVeloraMarketSwap', () => {
		// Real addresses: the calldata below is ABI-encoded, which takes only valid ones.
		const mockSourceToken = {
			...mockValidErc20Token,
			address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
			decimals: 18
		};

		const mockDestinationToken = {
			...mockValidErc20Token,
			address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
			decimals: 6,
			enabled: true
		};

		const mockSwapAmount = '1000000000000000000';
		const mockSlippageValue = '0.5';
		const mockSourceNetwork = ETHEREUM_NETWORK;
		const mockUserAddress = mockEthAddress;
		const mockGas = '21000';
		const mockMaxFeePerGas = '20000000000';
		const mockMaxPriorityFeePerGas = '2000000000';

		const mockSwapDetails: OptimalRate = {
			...mockVeloraOptimalRate
		};

		const mockAugustusAddress = VELORA_AUGUSTUS_ADDRESSES[ETHEREUM_NETWORK.id];

		const mockWbtc = '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599';
		const mockOtherToken = '0x1111111111111111111111111111111111111111';

		const augustus = new Interface(VELORA_AUGUSTUS_SELL_ABI);

		// `UniswapV3Utils`: a 96-byte entry per pool, `token0` with the top bit set when the pool sells
		// it, then `token1` and the fee.
		const uniswapV3Pool = ({
			tokenIn,
			tokenOut
		}: {
			tokenIn: string;
			tokenOut: string;
		}): string => {
			const sellsToken0 = BigInt(tokenIn) < BigInt(tokenOut);
			const [token0, token1] = sellsToken0 ? [tokenIn, tokenOut] : [tokenOut, tokenIn];

			return concat([
				toBeHex((sellsToken0 ? 1n << 255n : ZERO) | BigInt(token0), 32),
				zeroPadValue(token1, 32),
				toBeHex(100n, 32)
			]);
		};

		// The transaction Velora builds for the mock quote at the default 0.5% slippage: the quoted
		// 900000000 less the slippage, paid to the caller through a zero beneficiary, with the surplus
		// cap (`AugustusFees.IS_CAP_SURPLUS_MASK`) as its only fee flag.
		const mockTransaction = ({
			sale,
			partnerAndFee = 1n << 92n,
			...transaction
		}: {
			sale?: Record<string, unknown>;
			partnerAndFee?: bigint;
			to?: string;
			chainId?: number;
			value?: string;
			gas?: string;
		} = {}) => ({
			from: mockEthAddress,
			to: mockAugustusAddress,
			value: '0',
			chainId: Number(ETHEREUM_NETWORK.chainId),
			data: augustus.encodeFunctionData('swapExactAmountInOnUniswapV3', [
				{
					srcToken: mockSourceToken.address,
					destToken: mockDestinationToken.address,
					fromAmount: parseToken({ value: mockSwapAmount, unitName: mockSourceToken.decimals }),
					toAmount: 895500000n,
					quotedAmount: 900000000n,
					metadata: `0x${'00'.repeat(32)}`,
					beneficiary: ZERO_ETH_ADDRESS,
					pools: uniswapV3Pool({
						tokenIn: mockSourceToken.address,
						tokenOut: mockDestinationToken.address
					}),
					...sale
				},
				partnerAndFee,
				'0x'
			]),
			...transaction
		});

		const mockProgress = vi.fn();

		let mockSdk: {
			swap: {
				getSpender: ReturnType<typeof vi.fn>;
				buildTx: ReturnType<typeof vi.fn>;
			};
		};
		let mockSwap: {
			getSpender: ReturnType<typeof vi.fn>;
			buildTx: ReturnType<typeof vi.fn>;
		};
		let mockSwapGetSpender: ReturnType<typeof vi.fn>;
		let mockSwapBuildTx: ReturnType<typeof vi.fn>;

		const mockTxHash = '0xMarketTxHash';
		const mockTxNonce = 7;

		// The node's estimate, and the limit the swap signs with: the estimate plus 20 %.
		const mockEstimatedGas = 100000n;
		const mockSignedGas = '120000';

		const mockEstimateGas = vi.fn();

		beforeEach(() => {
			vi.clearAllMocks();

			mockEstimateGas.mockResolvedValue(mockEstimatedGas);
			vi.mocked(infuraProviders).mockReturnValue({
				estimateGas: mockEstimateGas
			} as unknown as ReturnType<typeof infuraProviders>);

			mockSwapGetSpender = vi.fn();
			mockSwapBuildTx = vi.fn();

			mockSwap = {
				getSpender: mockSwapGetSpender,
				buildTx: mockSwapBuildTx
			};

			mockSdk = {
				swap: mockSwap
			};

			vi.mocked(constructSimpleSDK).mockReturnValue(
				mockSdk as unknown as ReturnType<typeof constructSimpleSDK>
			);
			mockSwapGetSpender.mockResolvedValue('0xTokenTransferProxy');
			mockSwapBuildTx.mockResolvedValue(mockTransaction());
			// A test selling the network coin sets it to false; the other tests sell a token.
			vi.mocked(ethUtils.isNotDefaultEthereumToken).mockReturnValue(true);
			vi.mocked(geSwapEthTokenAddress).mockImplementation(({ address }) => address);
			vi.mocked(sendEvmSwap).mockResolvedValue({ hash: mockTxHash, nonce: mockTxNonce });
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should execute market swap successfully with non-default token', async () => {
			await fetchVeloraMarketSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails,
				receiveAmount: BigInt(1000),
				isGasless: false
			});

			expect(mockProgress).toHaveBeenCalledTimes(2);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsSwap.SWAP);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsSwap.UPDATE_UI);

			expect(approveToken).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ to: mockAugustusAddress })
			);
			expect(mockSwapGetSpender).not.toHaveBeenCalled();
		});

		it('should execute market swap successfully with default Ethereum token', async () => {
			vi.mocked(ethUtils.isNotDefaultEthereumToken).mockReturnValue(false);

			await fetchVeloraMarketSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails,
				receiveAmount: BigInt(1000),
				isGasless: false
			});

			expect(mockProgress).toHaveBeenCalledTimes(2);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsSwap.SWAP);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsSwap.UPDATE_UI);

			expect(approveToken).not.toHaveBeenCalled();
			expect(mockSwapBuildTx).toHaveBeenCalled();
		});

		it('passes the amount swapped for the pending activity, which the calldata does not carry as a transfer', async () => {
			await fetchVeloraMarketSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails,
				receiveAmount: BigInt(1000),
				isGasless: false
			});

			expect(sendEvmSwap).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					token: mockSourceToken,
					amount: parseToken({ value: mockSwapAmount, unitName: mockSourceToken.decimals })
				})
			);
		});

		it('rounds the slippage to integer basis points when building the transaction', async () => {
			// 29 bps on the quoted 900000000 → minimum 897390000.
			mockSwapBuildTx.mockResolvedValue(mockTransaction({ sale: { toAmount: 897390000n } }));

			await fetchVeloraMarketSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				// 0.29 * 100 === 28.999999999999996 in IEEE-754 — must reach the SDK as 29
				slippageValue: '0.29',
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails,
				receiveAmount: BigInt(1000),
				isGasless: false
			});

			expect(mockSwapBuildTx).toHaveBeenCalledWith(expect.objectContaining({ slippage: 29 }), {
				ignoreChecks: true
			});
		});

		it('registers an active user transaction carrying the tx hash, nonce and chain id', async () => {
			await fetchVeloraMarketSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails,
				receiveAmount: BigInt(1000),
				isGasless: false
			});

			expect(
				activeUserTransactionsServices.createActiveUserTransaction
			).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					identity: mockIdentity,
					data: {
						Velora: expect.objectContaining({
							mode: { Market: null },
							// The row stores base units: the 18-decimal source token scales the amount.
							amount: BigInt(mockSwapAmount) * 10n ** 18n
						})
					},
					externalRefs: expect.arrayContaining([
						{ key: VELORA_EXTERNAL_REF_KEYS.TX_HASH, value: mockTxHash },
						{ key: VELORA_EXTERNAL_REF_KEYS.TX_NONCE, value: `${mockTxNonce}` },
						{
							key: VELORA_EXTERNAL_REF_KEYS.CHAIN_ID,
							value: `${mockSourceNetwork.chainId}`
						}
					])
				})
			);
		});

		it('does not fail the swap when registering the active user transaction fails', async () => {
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockRejectedValueOnce(
				new Error('backend down')
			);

			await expect(
				fetchVeloraMarketSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken: mockSourceToken,
					destinationToken: mockDestinationToken,
					swapAmount: mockSwapAmount,
					sourceNetwork: mockSourceNetwork,
					slippageValue: mockSlippageValue,
					userAddress: mockUserAddress,
					gas: BigInt(mockGas),
					maxFeePerGas: BigInt(mockMaxFeePerGas),
					maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
					swapDetails: mockSwapDetails,
					receiveAmount: BigInt(1000),
					isGasless: false
				})
			).resolves.toBeUndefined();

			expect(mockProgress).toHaveBeenLastCalledWith(ProgressStepsSwap.UPDATE_UI);
		});

		describe('binding the transaction to the reviewed swap', () => {
			const params = {
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken: mockSourceToken,
				destinationToken: mockDestinationToken,
				swapAmount: mockSwapAmount,
				sourceNetwork: mockSourceNetwork,
				slippageValue: mockSlippageValue,
				userAddress: mockUserAddress,
				gas: BigInt(mockGas),
				maxFeePerGas: BigInt(mockMaxFeePerGas),
				maxPriorityFeePerGas: BigInt(mockMaxPriorityFeePerGas),
				swapDetails: mockSwapDetails,
				receiveAmount: BigInt(1000),
				isGasless: false
			};

			it('sends the checked transaction to the pinned Augustus', async () => {
				await fetchVeloraMarketSwap(params);

				expect(sendEvmSwap).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						to: mockAugustusAddress,
						transaction: { ...mockTransaction(), gas: mockSignedGas }
					})
				);
			});

			it('signs with the gas the node estimates, plus the buffer, not the limit Velora sets', async () => {
				mockSwapBuildTx.mockResolvedValue(mockTransaction({ gas: '30000000' }));

				await fetchVeloraMarketSwap(params);

				expect(mockEstimateGas).toHaveBeenCalledExactlyOnceWith({
					from: mockUserAddress,
					to: mockAugustusAddress,
					data: mockTransaction().data,
					value: ZERO
				});
				expect(sendEvmSwap).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ transaction: { ...mockTransaction(), gas: mockSignedGas } })
				);
			});

			it('stops before signing a transaction the node cannot estimate', async () => {
				// Ethers' message for a failed estimate carries the transaction, wallet address included.
				mockEstimateGas.mockRejectedValue(
					new Error(`missing revert data (transaction={ "from": "${mockUserAddress}" })`)
				);

				const swap = fetchVeloraMarketSwap(params);

				await expect(swap).rejects.toBeInstanceOf(VeloraSwapRejectedError);
				await expect(swap).rejects.toThrow(
					new Error('Velora swap rejected: the transaction gas could not be estimated')
				);

				expect(sendEvmSwap).not.toHaveBeenCalled();
			});

			it('refuses a network with no pinned Augustus before approving anything', async () => {
				await expect(
					fetchVeloraMarketSwap({ ...params, sourceNetwork: ROBINHOOD_MAINNET_NETWORK })
				).rejects.toThrow(VeloraSwapRejectedError);

				expect(approveToken).not.toHaveBeenCalled();
				expect(mockSwapBuildTx).not.toHaveBeenCalled();
			});

			it('refuses a destination on another network before approving anything', async () => {
				await expect(
					fetchVeloraMarketSwap({
						...params,
						destinationToken: { ...mockDestinationToken, network: BASE_NETWORK }
					})
				).rejects.toThrow('Velora swap rejected: a Market swap cannot settle on another network');

				expect(approveToken).not.toHaveBeenCalled();
				expect(mockSwapBuildTx).not.toHaveBeenCalled();
				expect(sendEvmSwap).not.toHaveBeenCalled();
			});

			it.each([
				{ case: 'calls another contract', transaction: { to: mockDestinationToken.address } },
				{ case: 'is for another network', transaction: { chainId: 8453 } },
				{
					case: 'pays another beneficiary',
					transaction: { sale: { beneficiary: mockDestinationToken.address } }
				},
				{
					case: 'sells another amount',
					transaction: { sale: { fromAmount: 1n } }
				},
				{
					case: 'measures the surplus from less than the quote',
					transaction: { sale: { quotedAmount: 899999999n } }
				},
				{
					// The mock quote names a 0.25% partner fee; the transaction may still carry none.
					case: 'takes the partner fee the quote names',
					transaction: { partnerAndFee: (1n << 92n) | 25n }
				},
				{
					case: 'takes another token through its pools',
					transaction: {
						sale: {
							pools: concat([
								uniswapV3Pool({ tokenIn: mockWbtc, tokenOut: mockOtherToken }),
								uniswapV3Pool({ tokenIn: mockOtherToken, tokenOut: mockDestinationToken.address })
							])
						}
					}
				}
			])(
				'refuses a transaction that $case before approving or sending anything',
				async ({ transaction }) => {
					mockSwapBuildTx.mockResolvedValue(mockTransaction(transaction));

					await expect(fetchVeloraMarketSwap(params)).rejects.toThrow(VeloraSwapRejectedError);

					expect(approveToken).not.toHaveBeenCalled();
					expect(sendEvmSwap).not.toHaveBeenCalled();
				}
			);

			it('builds the transaction without Velora checks and checks it before approving', async () => {
				const steps: string[] = [];
				mockSwapBuildTx.mockImplementationOnce(() => {
					steps.push('build');

					return Promise.resolve(mockTransaction());
				});
				vi.mocked(approveToken).mockImplementationOnce(() => {
					steps.push('approve');

					return Promise.resolve({ transactionNeededApproval: true, nonce: 0 });
				});

				await fetchVeloraMarketSwap(params);

				expect(mockSwapBuildTx).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
					ignoreChecks: true
				});
				expect(steps).toEqual(['build', 'approve']);
			});

			it('approves nothing when Velora answers with an error', async () => {
				mockSwapBuildTx.mockRejectedValue(new Error('Velora unavailable'));

				await expect(fetchVeloraMarketSwap(params)).rejects.toThrow('Velora unavailable');

				expect(approveToken).not.toHaveBeenCalled();
				expect(sendEvmSwap).not.toHaveBeenCalled();
			});

			it('refuses a minimum below the reviewed one as exceeded slippage', async () => {
				mockSwapBuildTx.mockResolvedValue(mockTransaction({ sale: { toAmount: 895499999n } }));

				await expect(fetchVeloraMarketSwap(params)).rejects.toThrow(
					'Slippage exceeded. Velora returned 895499999, expected at least 895500000.'
				);

				expect(approveToken).not.toHaveBeenCalled();
				expect(sendEvmSwap).not.toHaveBeenCalled();
			});

			describe('selling the network coin', () => {
				// The wizard passes the network's coin as it passes any source token.
				const nativeParams = { ...params, sourceToken: ETHEREUM_TOKEN as Erc20Token };

				const nativeAmount = parseToken({
					value: mockSwapAmount,
					unitName: ETHEREUM_TOKEN.decimals
				});

				const nativeTransaction = (value: bigint) =>
					mockTransaction({
						sale: { srcToken: SWAP_ETH_TOKEN_PLACEHOLDER, fromAmount: nativeAmount },
						value: `${value}`
					});

				beforeEach(() => {
					vi.mocked(ethUtils.isNotDefaultEthereumToken).mockReturnValue(false);
					vi.mocked(geSwapEthTokenAddress).mockImplementation((token) =>
						ethUtils.isDefaultEthereumToken(token) ? SWAP_ETH_TOKEN_PLACEHOLDER : token.address
					);
				});

				it('sends a transaction carrying the amount sold as its value, with no approval', async () => {
					mockSwapBuildTx.mockResolvedValue(nativeTransaction(nativeAmount));

					await fetchVeloraMarketSwap(nativeParams);

					expect(approveToken).not.toHaveBeenCalled();
					expect(sendEvmSwap).toHaveBeenCalledExactlyOnceWith(
						expect.objectContaining({
							to: mockAugustusAddress,
							transaction: { ...nativeTransaction(nativeAmount), gas: mockSignedGas }
						})
					);
				});

				it.each([
					{ case: 'no value', value: ZERO },
					{ case: 'less than the amount sold', value: nativeAmount - 1n },
					{ case: 'more than the amount sold', value: nativeAmount + 1n }
				])('refuses a transaction carrying $case before sending it', async ({ value }) => {
					mockSwapBuildTx.mockResolvedValue(nativeTransaction(value));

					await expect(fetchVeloraMarketSwap(nativeParams)).rejects.toThrow(
						VeloraSwapRejectedError
					);

					expect(sendEvmSwap).not.toHaveBeenCalled();
				});
			});
		});
	});

	describe('loadKongSwapTokens', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		it('properly updates kongSwapToken store with the fetched tokens', async () => {
			vi.spyOn(kongBackendApi, 'kongTokens').mockResolvedValue(mockKongBackendTokens);

			await loadKongSwapTokens({ identity: mockIdentity, allIcrcTokens: [mockIcrcCustomToken] });

			expect(get(kongSwapTokensStore)).toStrictEqual({
				[kongIcToken.symbol]: kongIcToken
			});
		});

		it('properly does not update store if no IC kongTokens available', async () => {
			vi.spyOn(kongBackendApi, 'kongTokens').mockResolvedValue([{ ...mockKongBackendTokens[1] }]);

			await loadKongSwapTokens({ identity: mockIdentity, allIcrcTokens: [mockIcrcCustomToken] });

			expect(get(kongSwapTokensStore)).toStrictEqual({});
		});
	});

	describe('loadDisabledErc20AndSplTokensExchanges', () => {
		const enabledErc20Token = { ...mockValidErc20Token, enabled: true };
		const disabledErc20Token = {
			...mockValidErc20Token,
			id: parseTokenId('DisabledErc20TokenId'),
			address: mockEthAddress2,
			enabled: false
		};
		const disabledRobinhoodErc20Token = {
			...mockValidErc20Token,
			id: parseTokenId('DisabledRobinhoodErc20TokenId'),
			network: ROBINHOOD_MAINNET_NETWORK,
			enabled: false
		};

		const enabledSplToken = { ...mockValidSplToken, enabled: true };
		const disabledSplToken = {
			...mockValidSplToken,
			id: parseTokenId('DisabledSplTokenId'),
			address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
			enabled: false
		};

		const tokens = [
			enabledErc20Token,
			disabledErc20Token,
			disabledRobinhoodErc20Token,
			enabledSplToken,
			disabledSplToken
		];

		const ethereumExchange = { [mockEthAddress2.toLowerCase()]: { usd: 1, usd_market_cap: 1 } };
		const robinhoodExchange = { [mockEthAddress.toLowerCase()]: { usd: 2, usd_market_cap: 2 } };
		const splExchange = { [disabledSplToken.address]: { usd: 3, usd_market_cap: 3 } };

		beforeEach(() => {
			vi.resetAllMocks();

			exchangeStore.reset();

			vi.spyOn(exchangeServices, 'exchangeRateERC20ToUsd').mockImplementation(
				({ coingeckoPlatformId }) =>
					Promise.resolve(
						coingeckoPlatformId === 'robinhood' ? robinhoodExchange : ethereumExchange
					)
			);
			vi.spyOn(exchangeServices, 'exchangeRateSPLToUsd').mockResolvedValue(splExchange);
		});

		it('should price only the disabled tokens, per network', async () => {
			await loadDisabledErc20AndSplTokensExchanges({ tokens });

			expect(exchangeServices.exchangeRateERC20ToUsd).toHaveBeenCalledTimes(2);
			expect(exchangeServices.exchangeRateERC20ToUsd).toHaveBeenCalledWith({
				coingeckoPlatformId: 'ethereum',
				contractAddresses: [{ address: mockEthAddress2, coingeckoId: 'ethereum' }]
			});
			expect(exchangeServices.exchangeRateERC20ToUsd).toHaveBeenCalledWith({
				coingeckoPlatformId: 'robinhood',
				contractAddresses: [{ address: mockValidErc20Token.address, coingeckoId: 'robinhood' }]
			});
			expect(exchangeServices.exchangeRateSPLToUsd).toHaveBeenCalledExactlyOnceWith([
				disabledSplToken.address
			]);
		});

		it('should add the prices to the exchange store', async () => {
			await loadDisabledErc20AndSplTokensExchanges({ tokens });

			expect(get(exchangeStore)).toStrictEqual({
				...ethereumExchange,
				...robinhoodExchange,
				...splExchange
			});
		});

		it('should keep the prices that loaded when another request fails', async () => {
			vi.spyOn(exchangeServices, 'exchangeRateSPLToUsd').mockRejectedValue(new Error('down'));

			await loadDisabledErc20AndSplTokensExchanges({ tokens });

			expect(get(exchangeStore)).toStrictEqual({ ...ethereumExchange, ...robinhoodExchange });
		});
	});

	describe('fetchIcpSwap', () => {
		// Distinct ledger canister ids: the shared IC token mocks reuse one, and the flow keys the
		// pool sides off them.
		const sourceToken = {
			...mockValidIcToken,
			ledgerCanisterId: 'mxzaz-hqaaa-aaaar-qaada-cai',
			decimals: 8,
			fee: 10n,
			enabled: true
		} as IcTokenToggleable;

		const destinationToken = {
			...mockValidIcrcToken,
			ledgerCanisterId: 'ss2fx-dyaaa-aaaar-qacoq-cai',
			decimals: 8,
			fee: 20n,
			enabled: true
		} as IcTokenToggleable;

		// The quote the review step displayed, net of the destination token fee - so the gross
		// quote the pool was asked about is `receiveAmount + destinationToken.fee`.
		const receiveAmount = 1_000n;

		const params = {
			identity: mockIdentity,
			progress: vi.fn(),
			setFailedProgressStep: vi.fn(),
			sourceToken,
			destinationToken,
			swapAmount: 1,
			receiveAmount,
			slippageValue: 3,
			sourceTokenFee: sourceToken.fee,
			isSourceTokenIcrc2: true
		};

		beforeEach(() => {
			vi.resetAllMocks();

			vi.mocked(icpSwapFactory.getPoolCanister).mockResolvedValue({
				canisterId: mockPrincipal,
				token0: { address: sourceToken.ledgerCanisterId, standard: 'ICRC2' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'ICRC2' }
			} as PoolData);
			// An allowance already covers the amount, so no approve round-trip is needed.
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(true);
			vi.mocked(icpSwapPool.depositFrom).mockResolvedValue(100_000_000n);
			vi.mocked(icpSwapPool.withdraw).mockResolvedValue(1n);
		});

		it('should withdraw the amount the pool actually returned, not the quote', async () => {
			// Slippage ate 25 of the 1_020 gross quote: a successful swap, since `amountOutMinimum`
			// is 3% below it, but less than the 1_000 quote the review step displayed.
			const swappedAmount = 995n;

			vi.mocked(icpSwapPool.swap).mockResolvedValue(swappedAmount);

			await fetchIcpSwap(params);

			expect(icpSwapPool.withdraw).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				canisterId: mockPrincipal.toText(),
				token: destinationToken.ledgerCanisterId,
				amount: swappedAmount,
				fee: destinationToken.fee
			});
		});

		it('should not fall back to the unused balance when the swap returns less than the quote', async () => {
			const swappedAmount = 995n;

			vi.mocked(icpSwapPool.swap).mockResolvedValue(swappedAmount);
			// The pool rejects a withdrawal above the balance it credited - it does not clamp it.
			vi.mocked(icpSwapPool.withdraw).mockImplementation(async ({ amount }) => {
				if (amount > swappedAmount) {
					throw new Error('InsufficientFunds');
				}

				return await Promise.resolve(amount);
			});

			await fetchIcpSwap(params);

			expect(icpSwapPool.getUserUnusedBalance).not.toHaveBeenCalled();
			expect(params.setFailedProgressStep).not.toHaveBeenCalled();
			expect(params.progress).toHaveBeenCalledWith(ProgressStepsSwap.UPDATE_UI);
		});
	});

	describe('withdrawICPSwapAfterFailedSwap', () => {
		const identity = mockIdentity;
		const canisterId = 'test-canister-id';
		const tokenId = 'icp';
		const amount = 1000n;
		const fee = 10n;
		const sourceToken = mockValidIcToken as IcTokenToggleable;
		const destinationToken = mockValidIcrcToken as IcTokenToggleable;

		const baseParams = {
			identity,
			canisterId,
			tokenId,
			amount,
			fee,
			sourceToken,
			destinationToken
		};

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should succeed on first withdraw attempt', async () => {
			vi.mocked(icpSwapPool.withdraw).mockResolvedValueOnce(100n);

			const result = await withdrawICPSwapAfterFailedSwap(baseParams);

			expect(icpSwapPool.withdraw).toHaveBeenCalledOnce();
			expect(result.code).toBe(SwapErrorCodes.SWAP_FAILED_WITHDRAW_SUCCESS);
		});

		it('succeeds on second attempt via unused balance (real path)', async () => {
			vi.mocked(icpSwapPool.withdraw).mockRejectedValueOnce(new Error('fail'));

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);

			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: 100n,
				balance1: ZERO
			});

			vi.mocked(icpSwapPool.withdraw).mockResolvedValueOnce(100n);

			const result = await withdrawICPSwapAfterFailedSwap({
				...baseParams,
				sourceToken,
				destinationToken
			});

			expect(icpSwapPool.withdraw).toHaveBeenCalledTimes(2);
			expect(icpSwapPool.withdraw).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					identity,
					canisterId,
					token: sourceToken.ledgerCanisterId,
					amount: 100n,
					fee: sourceToken.fee
				})
			);
			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(result.code).toBe(SwapErrorCodes.SWAP_FAILED_2ND_WITHDRAW_SUCCESS);
		});

		it('should return failed code if both attempts fail and call setFailedProgressStep (real path)', async () => {
			const setFailedProgressStep = vi.fn();

			vi.mocked(icpSwapPool.withdraw).mockRejectedValueOnce(new Error('fail1'));

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: ZERO,
				balance1: ZERO
			});

			const result = await withdrawICPSwapAfterFailedSwap({
				...baseParams,
				setFailedProgressStep,
				sourceToken,
				destinationToken
			});

			expect(icpSwapPool.withdraw).toHaveBeenCalledOnce();
			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(setFailedProgressStep).toHaveBeenCalledWith(ProgressStepsSwap.WITHDRAW);
			expect(result.code).toBe(SwapErrorCodes.SWAP_FAILED_WITHDRAW_FAILED);
		});
	});

	describe('performManualWithdraw', () => {
		const identity = mockIdentity;
		const canisterId = 'test-canister-id';
		const sourceToken = mockValidIcToken as IcTokenToggleable;
		const destinationToken = mockValidIcrcToken as IcTokenToggleable;

		const baseParams = {
			withdrawDestinationTokens: true,
			identity,
			canisterId,
			sourceToken,
			destinationToken
		};

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should track success event and return success code', async () => {
			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: 1n,
				balance1: ZERO
			});
			vi.mocked(icpSwapPool.withdraw).mockResolvedValueOnce(1n);

			const result = await performManualWithdraw(baseParams);

			expect(icpSwapPool.getPoolMetadata).toHaveBeenCalledOnce();
			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(icpSwapPool.withdraw).toHaveBeenCalledOnce();

			expect(trackEvent).toHaveBeenCalledWith({
				name: SwapErrorCodes.ICP_SWAP_WITHDRAW_SUCCESS,
				metadata: {
					token: destinationToken.symbol,
					tokenDirection: 'receive',
					dApp: SwapProvider.ICP_SWAP
				}
			});
			expect(result.code).toBe(SwapErrorCodes.ICP_SWAP_WITHDRAW_SUCCESS);
			expect(result.message).toBeDefined();
		});

		it('should track failed event, call setFailedProgressStep and return error code', async () => {
			const setFailedProgressStep = vi.fn();

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: ZERO,
				balance1: ZERO
			});

			const result = await performManualWithdraw({
				...baseParams,
				setFailedProgressStep
			});

			expect(icpSwapPool.getPoolMetadata).toHaveBeenCalledOnce();
			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(icpSwapPool.withdraw).not.toHaveBeenCalled();

			expect(trackEvent).toHaveBeenCalledWith({
				name: SwapErrorCodes.ICP_SWAP_WITHDRAW_FAILED,
				metadata: {
					token: destinationToken.symbol,
					tokenDirection: 'receive',
					dApp: SwapProvider.ICP_SWAP
				}
			});
			expect(setFailedProgressStep).toHaveBeenCalledWith(ProgressStepsSwap.WITHDRAW);
			expect(result.code).toBe(SwapErrorCodes.ICP_SWAP_WITHDRAW_FAILED);
			expect(result.variant).toBe('error');
		});

		it('should track tokenDirection correctly when withdrawDestinationTokens is false', async () => {
			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: ZERO,
				balance1: 1n
			});
			vi.mocked(icpSwapPool.withdraw).mockResolvedValueOnce(1n);

			await performManualWithdraw({
				...baseParams,
				withdrawDestinationTokens: false
			});

			expect(trackEvent).toHaveBeenCalledWith({
				name: SwapErrorCodes.ICP_SWAP_WITHDRAW_SUCCESS,
				metadata: {
					token: sourceToken.symbol,
					tokenDirection: 'pay',
					dApp: SwapProvider.ICP_SWAP
				}
			});
		});
	});

	describe('withdrawUserUnusedBalance', () => {
		const identity = mockIdentity;
		const canisterId = 'test-canister-id';

		const sourceToken = mockValidIcToken as IcTokenToggleable;

		const destinationToken = mockValidIcrcToken as IcTokenToggleable;

		beforeEach(() => {
			vi.resetAllMocks();
		});

		it('should withdraw both tokens if both balances are non-zero', async () => {
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: 1000n,
				balance1: 2000n
			});

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);

			await withdrawUserUnusedBalance({
				identity,
				canisterId,
				sourceToken,
				destinationToken
			});

			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(icpSwapPool.withdraw).toHaveBeenCalledTimes(2);
		});

		it('should reject if both balances are zero', async () => {
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: ZERO,
				balance1: ZERO
			});

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);

			await expect(
				withdrawUserUnusedBalance({
					identity,
					canisterId,
					sourceToken,
					destinationToken
				})
			).rejects.toThrow('No unused balance to withdraw');

			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(icpSwapPool.withdraw).not.toHaveBeenCalled();
		});

		it('should only withdraw destinationToken if only balance0 is non-zero', async () => {
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: 1500n,
				balance1: ZERO
			});

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);

			await withdrawUserUnusedBalance({
				identity,
				canisterId,
				sourceToken,
				destinationToken
			});

			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(icpSwapPool.withdraw).toHaveBeenCalledWith({
				identity,
				canisterId,
				token: destinationToken.ledgerCanisterId,
				amount: 1500n,
				fee: destinationToken.fee
			});
		});

		it('should only withdraw sourceToken if only balance1 is non-zero', async () => {
			vi.mocked(icpSwapPool.getUserUnusedBalance).mockResolvedValueOnce({
				balance0: ZERO,
				balance1: 1500n
			});

			vi.mocked(icpSwapPool.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: sourceToken.ledgerCanisterId, standard: 'icrc' },
				token1: { address: destinationToken.ledgerCanisterId, standard: 'icrc' }
			} as PoolMetadata);

			await withdrawUserUnusedBalance({
				identity,
				canisterId,
				sourceToken,
				destinationToken
			});

			expect(icpSwapPool.getUserUnusedBalance).toHaveBeenCalledOnce();
			expect(icpSwapPool.withdraw).toHaveBeenCalledWith({
				identity,
				canisterId,
				token: sourceToken.ledgerCanisterId,
				amount: 1500n,
				fee: sourceToken.fee
			});
		});
	});

	describe('trackEvent for swap-offer for evm tokens', () => {
		const sourceToken: Erc20Token = {
			...mockValidErc20Token,
			symbol: 'SRC',
			decimals: 18,
			network: { ...mockValidErc20Token.network, chainId: 1n },
			address: '0xSrcAddress',
			id: parseTokenId('1')
		};

		const destinationToken: Erc20Token = {
			...mockValidErc20Token,
			symbol: 'DST',
			decimals: 6,
			network: { ...mockValidErc20Token.network, chainId: 1n },
			address: '0xDestAddress',
			id: parseTokenId('2')
		};

		const amount = BigInt('1000000000000000000');
		const userAddress = '0xUser';
		const slippage = 1.5;

		const mockGetQuote = vi.fn();

		beforeEach(() => {
			vi.clearAllMocks();
			vi.mocked(constructSimpleSDK).mockReturnValue({
				quote: { getQuote: mockGetQuote }
			} as unknown as ReturnType<typeof constructSimpleSDK>);

			exchangeStore.set([
				{ [sourceToken.address.toLowerCase()]: { usd: 1.5 } },
				{ [destinationToken.address.toLowerCase()]: { usd: 2.0 } }
			]);
		});

		afterEach(() => {
			mockGetQuote.mockReset();
			exchangeStore.reset();
			vi.mocked(isErc20ScaledUiAmountToken).mockResolvedValue(false);
		});

		it('reports Velora pricing after eligibility checks and before requesting the quote', async () => {
			const onProviderParticipating = vi.fn();
			mockGetQuote.mockImplementationOnce(() => {
				expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.VELORA);

				return Promise.resolve({ delta: mockVeloraDeltaPrice });
			});
			await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage,
				onProviderParticipating
			});

			expect(onProviderParticipating).toHaveBeenCalledOnce();

			onProviderParticipating.mockClear();
			await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken: mockValidIcToken,
				amount,
				userAddress,
				slippage,
				onProviderParticipating
			});
			await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken,
				amount,
				userAddress: undefined,
				slippage,
				onProviderParticipating
			});

			expect(onProviderParticipating).not.toHaveBeenCalled();
			expect(mockGetQuote).toHaveBeenCalledOnce();
		});

		it.each(['source', 'destination'])(
			'gives no offer, nor takes part in pricing, when the %s is an ERC-20 with a scaled UI amount',
			async (side) => {
				const onProviderParticipating = vi.fn();
				const scaledToken = side === 'source' ? sourceToken : destinationToken;

				vi.mocked(isErc20ScaledUiAmountToken).mockImplementation((token) =>
					Promise.resolve(token === scaledToken)
				);

				await expect(
					fetchVeloraSwapAmount({
						sourceToken,
						destinationToken,
						amount,
						userAddress,
						slippage,
						onProviderParticipating
					})
				).resolves.toBeUndefined();

				expect(mockGetQuote).not.toHaveBeenCalled();
				expect(onProviderParticipating).not.toHaveBeenCalled();
			}
		);

		it('returns undefined without calling the SDK when userAddress is nullish', async () => {
			const result = await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken,
				amount,
				userAddress: null,
				slippage
			});

			expect(result).toBeUndefined();
			expect(constructSimpleSDK).not.toHaveBeenCalled();
		});

		it('returns undefined without calling the SDK when destination is not an EVM network', async () => {
			const result = await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken: mockValidIcToken as unknown as Erc20Token,
				amount,
				userAddress,
				slippage
			});

			expect(result).toBeUndefined();
			expect(constructSimpleSDK).not.toHaveBeenCalled();
		});

		it('should track SWAP_OFFER with delta event type on successful delta quote', async () => {
			mockGetQuote.mockResolvedValue({ delta: mockVeloraDeltaPrice });

			await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(trackEvent).toHaveBeenCalledWith({
				name: PLAUSIBLE_EVENTS.SWAP_OFFER,
				metadata: expect.objectContaining({
					event_context: PLAUSIBLE_EVENT_CONTEXTS.TOKENS,
					event_subcontext: SwapProvider.VELORA,
					result_status: 'success',
					event_type: 'delta',
					token_symbol: sourceToken.symbol,
					token2_symbol: destinationToken.symbol
				})
			});
		});

		it('should track SWAP_OFFER with market event type on successful market quote', async () => {
			mockGetQuote.mockResolvedValue({
				market: {
					destAmount: '456'
				}
			});

			await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(trackEvent).toHaveBeenCalledWith({
				name: PLAUSIBLE_EVENTS.SWAP_OFFER,
				metadata: expect.objectContaining({
					event_context: PLAUSIBLE_EVENT_CONTEXTS.TOKENS,
					event_subcontext: SwapProvider.VELORA,
					result_status: 'success',
					event_type: 'market'
				})
			});
		});

		it('should track SWAP_OFFER with error on failed Velora quote', async () => {
			const error = new Error('Velora API Error');
			mockGetQuote.mockRejectedValue(error);

			await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken,
				amount,
				userAddress,
				slippage
			});

			expect(trackEvent).toHaveBeenCalledWith({
				name: PLAUSIBLE_EVENTS.SWAP_OFFER,
				metadata: expect.objectContaining({
					event_context: PLAUSIBLE_EVENT_CONTEXTS.TOKENS,
					event_subcontext: SwapProvider.VELORA,
					result_status: 'error',
					result_error: error.message
				})
			});
		});

		it('returns undefined without calling the SDK when the destination is on another network', async () => {
			const onProviderParticipating = vi.fn();

			const result = await fetchVeloraSwapAmount({
				sourceToken,
				destinationToken: {
					...destinationToken,
					network: { ...destinationToken.network, chainId: 137n }
				},
				amount,
				userAddress,
				slippage,
				onProviderParticipating
			});

			expect(result).toBeUndefined();
			expect(constructSimpleSDK).not.toHaveBeenCalled();
			expect(onProviderParticipating).not.toHaveBeenCalled();
		});

		describe('quote mode by source token type', () => {
			it('requests an "all"-mode quote for an ERC-20 source token', async () => {
				mockGetQuote.mockResolvedValue({ market: { destAmount: '456' } });

				await fetchVeloraSwapAmount({
					sourceToken,
					destinationToken,
					amount,
					userAddress,
					slippage
				});

				expect(mockGetQuote).toHaveBeenCalledWith(expect.objectContaining({ mode: 'all' }));
			});

			it('forces a "market"-mode quote for a native (default Ethereum) source token', async () => {
				// Velora Delta cannot pull native funds and we do not implement its native deposit
				// flow, so native sources must use the Market route to avoid the Delta approval crash.
				const nativeSourceToken = {
					...sourceToken,
					standard: { code: 'ethereum' },
					category: 'default'
				} as unknown as Erc20Token;

				mockGetQuote.mockResolvedValue({ market: { destAmount: '456' } });

				await fetchVeloraSwapAmount({
					sourceToken: nativeSourceToken,
					destinationToken,
					amount,
					userAddress,
					slippage
				});

				expect(mockGetQuote).toHaveBeenCalledWith(expect.objectContaining({ mode: 'market' }));
			});
		});
	});

	describe('trackEvent for swap_offer for icp tokens', () => {
		const mockTokens = [mockValidIcToken as IcToken, mockValidIcrcToken as IcToken];
		const [sourceToken, destinationToken] = mockTokens;
		const amount = 1000;
		const slippage = 0.5;

		beforeEach(() => {
			vi.clearAllMocks();
			exchangeStore.set([
				{ [sourceToken.id]: { usd: 1.5 } },
				{ [destinationToken.id]: { usd: 2.0 } }
			]);
		});

		afterEach(() => {
			exchangeStore.reset();
		});

		it('should track SWAP_OFFER event with success status for KONG_SWAP', async () => {
			const kongSwapResponse = {
				receive_amount: 950n,
				slippage: 0.5
			} as SwapAmountsReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);

			await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: false,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(trackEvent).toHaveBeenCalledWith({
				name: PLAUSIBLE_EVENTS.SWAP_OFFER,
				metadata: expect.objectContaining({
					event_context: PLAUSIBLE_EVENT_CONTEXTS.TOKENS,
					event_subcontext: SwapProvider.KONG_SWAP,
					result_status: 'success',
					token_symbol: sourceToken.symbol,
					token_network: sourceToken.network.name,
					token_address: sourceToken.ledgerCanisterId,
					token_name: sourceToken.name,
					token_id: String(sourceToken.id),
					token_standard: sourceToken.standard.code,
					token2_symbol: destinationToken.symbol,
					token2_network: destinationToken.network.name,
					token2_address: destinationToken.ledgerCanisterId,
					token2_name: destinationToken.name,
					token2_standard: destinationToken.standard.code,
					token2_id: String(destinationToken.id)
				})
			});
		});

		it('should track SWAP_OFFER event with error status for failed KONG_SWAP', async () => {
			const error = new Error('Kong Swap Error');
			vi.mocked(kongBackendApi.kongSwapAmounts).mockRejectedValue(error);

			await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: false,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(trackEvent).toHaveBeenCalledWith({
				name: PLAUSIBLE_EVENTS.SWAP_OFFER,
				metadata: expect.objectContaining({
					event_context: PLAUSIBLE_EVENT_CONTEXTS.TOKENS,
					event_subcontext: SwapProvider.KONG_SWAP,
					result_status: 'error',
					result_error: error.message
				})
			});
		});

		it('should track SWAP_OFFER for ICP_SWAP when isSourceTokenIcrc2 is true', async () => {
			const icpSwapResponse = {
				receiveAmount: 975n,
				slippage: 0.5
			} as unknown as ICPSwapAmountReply;

			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: PLAUSIBLE_EVENTS.SWAP_OFFER,
					metadata: expect.objectContaining({
						event_subcontext: SwapProvider.ICP_SWAP,
						result_status: 'success'
					})
				})
			);
		});

		it('should track SWAP_OFFER event with error status for failed ICP_SWAP', async () => {
			const error = new Error('ICP Swap Error');
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockRejectedValue(error);

			await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: PLAUSIBLE_EVENTS.SWAP_OFFER,
					metadata: expect.objectContaining({
						event_subcontext: SwapProvider.ICP_SWAP,
						result_status: 'error',
						result_error: error.message
					})
				})
			);
		});

		it('should track both KONG_SWAP and ICP_SWAP events', async () => {
			const kongSwapResponse = {
				receive_amount: 950n,
				slippage: 0.5
			} as SwapAmountsReply;
			const icpSwapResponse = {
				receiveAmount: 975n,
				slippage: 0.5
			} as unknown as ICPSwapAmountReply;

			vi.mocked(kongBackendApi.kongSwapAmounts).mockResolvedValue(kongSwapResponse);
			vi.mocked(icpSwapBackend.icpSwapAmounts).mockResolvedValue(icpSwapResponse);

			await fetchSwapAmounts({
				identity: mockIdentity,
				sourceToken,
				destinationToken,
				amount,
				tokens: mockTokens,
				slippage,
				isSourceTokenIcrc2: true,
				userEthAddress: mockEthAddress,
				userSolAddress: undefined,
				userBtcAddress: undefined,
				userXrpAddress: undefined
			});

			expect(trackEvent).toHaveBeenCalledTimes(2);

			expect(trackEvent).toHaveBeenCalledWith(
				expect.objectContaining({
					name: PLAUSIBLE_EVENTS.SWAP_OFFER,
					metadata: expect.objectContaining({
						event_subcontext: SwapProvider.KONG_SWAP,
						result_status: 'success'
					})
				})
			);
		});
	});

	describe('enableSwapDestinationToken with an ICRC destination', () => {
		const selectedToken: IcTokenToggleable = {
			...mockValidIcrcToken,
			enabled: false
		};

		beforeEach(() => {
			vi.clearAllMocks();
		});

		afterEach(() => {
			icrcCustomTokensStore.resetAll();
			icrcDefaultTokensStore.resetAll();
		});

		it.each([undefined, 1n])('uses the refreshed version instead of %s', async (version) => {
			const destinationToken = { ...selectedToken, version };
			const savedToken = { ...selectedToken, id: parseTokenId(selectedToken.symbol) };

			if (version !== undefined) {
				icrcCustomTokensStore.setAll([{ data: { ...savedToken, version }, certified: true }]);
			}

			icrcCustomTokensStore.setAll([{ data: { ...savedToken, version: 2n }, certified: true }]);

			await enableSwapDestinationToken({ identity: mockIdentity, destinationToken });

			expect(setCustomToken).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				token: expect.objectContaining({ enabled: true, version: [2n] })
			});
			expect(loadCustomIcrcTokens).toHaveBeenCalledOnce();
		});

		it('skips the write if the destination was enabled after selection', async () => {
			icrcCustomTokensStore.setAll([
				{ data: { ...selectedToken, enabled: true, version: 2n }, certified: true }
			]);

			await enableSwapDestinationToken({ identity: mockIdentity, destinationToken: selectedToken });

			expect(setCustomToken).not.toHaveBeenCalled();
		});

		it('respects the effective enabled state of a default-enabled token', async () => {
			icrcDefaultTokensStore.setAll([{ data: mockValidIcrcToken, certified: true }]);
			icrcCustomTokensStore.setAll([{ data: { ...selectedToken, version: 2n }, certified: true }]);

			await enableSwapDestinationToken({ identity: mockIdentity, destinationToken: selectedToken });

			expect(setCustomToken).not.toHaveBeenCalled();
		});

		// The regression this guards: a Chain Fusion mint (and a 1Sec bridge) lands on an
		// ICRC ck token, which the ERC and SPL branches cannot persist — the swap completed
		// with the destination still hidden and its new balance invisible.
		it('persists a disabled ICRC destination and reloads the custom tokens', async () => {
			await enableSwapDestinationToken({
				identity: mockIdentity,
				destinationToken: {
					...mockValidIcCkToken,
					standard: { code: 'icrc' },
					enabled: false
				} as IcTokenToggleable
			});

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomIcrcTokens).toHaveBeenCalledOnce();
		});

		it('does nothing when the ICRC destination is already enabled', async () => {
			await enableSwapDestinationToken({
				identity: mockIdentity,
				destinationToken: {
					...mockValidIcCkToken,
					standard: { code: 'icrc' },
					enabled: true
				} as IcTokenToggleable
			});

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomIcrcTokens).not.toHaveBeenCalled();
		});
	});

	describe('enableSwapDestinationToken via fetchNearIntentsEvmSwap', () => {
		const sourceToken = {
			...mockValidErc20Token,
			decimals: 6,
			address: '0xUSDC'
		};

		const mockProgress = vi.fn();

		const baseParams = {
			identity: mockIdentity,
			progress: mockProgress,
			sourceToken,
			swapAmount: '1',
			receiveAmount: 900000n,
			slippageValue: '1',
			sourceNetwork: ETHEREUM_NETWORK,
			userAddress: mockEthAddress,
			gas: 21000n,
			maxFeePerGas: 20000000000n,
			maxPriorityFeePerGas: 2000000000n,
			swapDetails: mockNearIntentsQuoteResponse
		};

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(sendEvm).mockResolvedValue({ hash: '0xTxHash123', nonce: 5 });
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockResolvedValue(undefined);
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should not call setCustomToken when ERC20 destination token is toggleable and already enabled', async () => {
			const destinationToken = {
				...mockValidErc20Token,
				decimals: 6,
				address: '0xARB_USDC',
				enabled: true
			};

			await fetchNearIntentsEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});

		it('should not call setCustomToken when ERC20 destination token is not toggleable', async () => {
			const destinationToken = {
				...mockValidErc20Token,
				decimals: 6,
				address: '0xARB_USDC'
			};

			await fetchNearIntentsEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});

		it('should call setCustomToken and loadCustomErc20Tokens when ERC20 destination token is toggleable and disabled', async () => {
			const destinationToken = {
				...mockValidErc20Token,
				decimals: 6,
				address: '0xARB_USDC',
				enabled: false
			};

			await fetchNearIntentsEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomErc20Tokens).toHaveBeenCalledOnce();
		});

		it('should silently catch errors from setCustomToken without breaking the swap flow', async () => {
			const destinationToken = {
				...mockValidErc20Token,
				decimals: 6,
				address: '0xARB_USDC',
				enabled: false
			};

			vi.mocked(setCustomToken).mockRejectedValueOnce(new Error('Backend error'));

			await expect(
				fetchNearIntentsEvmSwap({ ...baseParams, destinationToken })
			).resolves.not.toThrow();
		});

		it('should call setCustomToken and loadCustomErc20Tokens when ERC4626 destination token is toggleable and disabled', async () => {
			const destinationToken = {
				...mockValidErc4626Token,
				enabled: false
			};

			await fetchNearIntentsEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomErc20Tokens).toHaveBeenCalledOnce();
		});

		it('should not call setCustomToken when ERC4626 destination token is toggleable and already enabled', async () => {
			const destinationToken = {
				...mockValidErc4626Token,
				enabled: true
			};

			await fetchNearIntentsEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});

		it('should not call setCustomToken when ERC4626 destination token is not toggleable', async () => {
			await fetchNearIntentsEvmSwap({ ...baseParams, destinationToken: mockValidErc4626Token });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});
	});

	describe('enableSwapDestinationToken via fetchNearIntentsSolSwap', () => {
		const sourceToken = mockValidSplToken;
		const mockProgress = vi.fn();

		const baseParams = {
			identity: mockIdentity,
			progress: mockProgress,
			sourceToken,
			swapAmount: '1',
			userAddress: mockSolAddress,
			slippageValue: '1',
			swapDetails: mockNearIntentsQuoteResponse
		};

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(sendSol).mockResolvedValue(mockSolSignature());
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockResolvedValue(undefined);
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should not call setCustomToken when SPL destination token is toggleable and already enabled', async () => {
			const destinationToken = { ...mockValidSplToken, symbol: 'DEST', enabled: true };

			await fetchNearIntentsSolSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomSplTokens).not.toHaveBeenCalled();
		});

		it('should not call setCustomToken when SPL destination token is not toggleable', async () => {
			const destinationToken = { ...mockValidSplToken, symbol: 'DEST' };

			await fetchNearIntentsSolSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomSplTokens).not.toHaveBeenCalled();
		});

		it('should call setCustomToken and loadCustomSplTokens when SPL destination token is toggleable and disabled', async () => {
			const destinationToken = { ...mockValidSplToken, symbol: 'DEST', enabled: false };

			await fetchNearIntentsSolSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomSplTokens).toHaveBeenCalledOnce();
		});

		it('should call setCustomToken and loadCustomErc20Tokens when ERC4626 destination token is toggleable and disabled', async () => {
			const destinationToken = {
				...mockValidErc4626Token,
				enabled: false
			};

			await fetchNearIntentsSolSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomErc20Tokens).toHaveBeenCalledOnce();
			expect(loadCustomSplTokens).not.toHaveBeenCalled();
		});

		it('should not call setCustomToken when ERC4626 destination token is toggleable and already enabled', async () => {
			const destinationToken = {
				...mockValidErc4626Token,
				enabled: true
			};

			await fetchNearIntentsSolSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});
	});

	describe('fetchNearIntentsEvmSwap', () => {
		const sourceToken = {
			...mockValidErc20Token,
			decimals: 6,
			address: '0xUSDC'
		};

		const destinationToken = {
			...mockValidErc20Token,
			decimals: 6,
			address: '0xARB_USDC',
			enabled: true
		};

		const mockProgress = vi.fn();
		const { depositAddress } = mockNearIntentsQuoteResponse.quote;

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(sendEvm).mockResolvedValue({ hash: '0xTxHash123', nonce: 5 });
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockResolvedValue(undefined);
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should not send funds when the quote signature does not verify', async () => {
			vi.mocked(verifyNearIntentsQuoteSignature).mockResolvedValue(false);

			await expect(
				fetchNearIntentsEvmSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken,
					destinationToken,
					swapAmount: '1',
					receiveAmount: 900000n,
					slippageValue: '1',
					sourceNetwork: ETHEREUM_NETWORK,
					userAddress: mockEthAddress,
					gas: 21000n,
					maxFeePerGas: 20000000000n,
					maxPriorityFeePerGas: 2000000000n,
					swapDetails: mockNearIntentsQuoteResponse
				})
			).rejects.toMatchObject({ code: SwapErrorCodes.NEAR_INTENTS_QUOTE_UNVERIFIED });

			expect(sendEvm).not.toHaveBeenCalled();
			expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
		});

		it('should not send funds when the quote has expired', async () => {
			vi.mocked(isNearIntentsQuoteExpired).mockReturnValue(true);

			await expect(
				fetchNearIntentsEvmSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken,
					destinationToken,
					swapAmount: '1',
					receiveAmount: 900000n,
					slippageValue: '1',
					sourceNetwork: ETHEREUM_NETWORK,
					userAddress: mockEthAddress,
					gas: 21000n,
					maxFeePerGas: 20000000000n,
					maxPriorityFeePerGas: 2000000000n,
					swapDetails: mockNearIntentsQuoteResponse
				})
			).rejects.toMatchObject({ code: SwapErrorCodes.NEAR_INTENTS_QUOTE_EXPIRED });

			expect(sendEvm).not.toHaveBeenCalled();
			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
		});

		describe('max slippage', () => {
			const params = {
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n
			};

			const quoteRequestedWith = (slippageTolerance: number): NearIntentsQuoteResponse => ({
				...mockNearIntentsQuoteResponse,
				quoteRequest: { ...mockNearIntentsQuoteResponse.quoteRequest, slippageTolerance }
			});

			it('should not send funds when the quote was requested with another slippage', async () => {
				await expect(
					fetchNearIntentsEvmSwap({
						...params,
						slippageValue: '0.5',
						swapDetails: quoteRequestedWith(300)
					})
				).rejects.toMatchObject({
					code: SwapErrorCodes.NEAR_INTENTS_QUOTE_SLIPPAGE,
					message: en.swap.error.near_intents_quote_slippage
				});

				expect(sendEvm).not.toHaveBeenCalled();
				expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
				expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
			});

			it('should send funds when the quote was requested with the reviewed slippage', async () => {
				await fetchNearIntentsEvmSwap({
					...params,
					slippageValue: '0.5',
					swapDetails: quoteRequestedWith(50)
				});

				expect(sendEvm).toHaveBeenCalledOnce();
			});

			it('should compare the default slippage when none was set', async () => {
				await expect(
					fetchNearIntentsEvmSwap({
						...params,
						slippageValue: undefined,
						swapDetails: quoteRequestedWith(300)
					})
				).rejects.toMatchObject({ code: SwapErrorCodes.NEAR_INTENTS_QUOTE_SLIPPAGE });

				expect(sendEvm).not.toHaveBeenCalled();

				await fetchNearIntentsEvmSwap({
					...params,
					slippageValue: undefined,
					swapDetails: quoteRequestedWith(slippagePercentToBasisPoints(SWAP_DEFAULT_SLIPPAGE_VALUE))
				});

				expect(sendEvm).toHaveBeenCalledOnce();
			});
		});

		it('should retain the quote signature on the AUT row', async () => {
			await fetchNearIntentsEvmSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				slippageValue: '1',
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n,
				swapDetails: mockNearIntentsQuoteResponse
			});

			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					externalRefs: expect.arrayContaining([
						{
							key: NEAR_INTENTS_EXTERNAL_REF_KEYS.SIGNATURE,
							value: mockNearIntentsQuoteResponse.signature
						}
					])
				})
			);
		});

		it('should record the deposit transaction hash, nonce and chain on the AUT row', async () => {
			await fetchNearIntentsEvmSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				slippageValue: '1',
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n,
				swapDetails: mockNearIntentsQuoteResponse
			});

			const [[{ externalRefs }]] = vi.mocked(
				activeUserTransactionsServices.createActiveUserTransaction
			).mock.calls;

			expect(externalRefs).toEqual(
				expect.arrayContaining([
					{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_TX_HASH, value: '0xTxHash123' },
					{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_TX_NONCE, value: '5' },
					{
						key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_CHAIN_ID,
						value: `${ETHEREUM_NETWORK.chainId}`
					}
				])
			);

			const keys = externalRefs.map(({ key }) => key);

			expect(keys).toEqual([...keys].sort());
		});

		it('should execute the full NEAR Intents swap flow using swapDetails directly', async () => {
			await fetchNearIntentsEvmSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				slippageValue: '1',
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n,
				swapDetails: mockNearIntentsQuoteResponse
			});

			expect(sendEvm).toHaveBeenCalledWith(
				expect.objectContaining({
					from: mockEthAddress,
					to: depositAddress
				})
			);
			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledWith({
				depositAddress,
				txHash: '0xTxHash123'
			});
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: mockIdentity,
					data: { NearIntents: expect.objectContaining({ amount: 1000000n }) },
					externalRefs: expect.arrayContaining([
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress }
					])
				})
			);
		});

		it('should report progress steps in correct order', async () => {
			await fetchNearIntentsEvmSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				slippageValue: '1',
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n,
				swapDetails: mockNearIntentsQuoteResponse
			});

			expect(mockProgress).toHaveBeenCalledTimes(3);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsSwap.SIGN_TRANSFER);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsSwap.SWAP);
			expect(mockProgress).toHaveBeenNthCalledWith(3, ProgressStepsSwap.UPDATE_UI);
		});

		// Regression for the BTC broadcast-time hook: a reversible transport keeps the
		// original ordering, creating the AUT row only once, after the send has resolved
		// and the deposit been submitted.
		it('should create the AUT row after the send resolves and the deposit is submitted', async () => {
			await fetchNearIntentsEvmSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				slippageValue: '1',
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n,
				swapDetails: mockNearIntentsQuoteResponse
			});

			const [sendOrder] = vi.mocked(sendEvm).mock.invocationCallOrder;
			const [submitOrder] = vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mock
				.invocationCallOrder;
			const [createOrder] = vi.mocked(activeUserTransactionsServices.createActiveUserTransaction)
				.mock.invocationCallOrder;

			expect(sendOrder).toBeLessThan(submitOrder);
			expect(submitOrder).toBeLessThan(createOrder);
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledOnce();
		});

		it('should pass depositMemo when present in quote', async () => {
			const quoteWithMemo = {
				...mockNearIntentsQuoteResponse,
				quote: { ...mockNearIntentsQuoteResponse.quote, depositMemo: 'stellar-memo' }
			};

			await fetchNearIntentsEvmSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				receiveAmount: 900000n,
				slippageValue: '1',
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: mockEthAddress,
				gas: 21000n,
				maxFeePerGas: 20000000000n,
				maxPriorityFeePerGas: 2000000000n,
				swapDetails: quoteWithMemo
			});

			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledWith({
				depositAddress,
				txHash: '0xTxHash123',
				depositMemo: 'stellar-memo'
			});
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					externalRefs: expect.arrayContaining([
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress },
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_MEMO, value: 'stellar-memo' }
					])
				})
			);
		});
	});

	describe('fetchNearIntentsSolSwap', () => {
		const sourceToken = mockValidSplToken;
		const destinationToken = { ...mockValidSplToken, symbol: 'DEST', enabled: true };
		const mockProgress = vi.fn();
		const solTxSignature = mockSolSignature();
		const { depositAddress } = mockNearIntentsQuoteResponse.quote;

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(sendSol).mockResolvedValue(solTxSignature);
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockResolvedValue(undefined);
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should not send funds when the quote was requested with another slippage', async () => {
			await expect(
				fetchNearIntentsSolSwap({
					identity: mockIdentity,
					progress: mockProgress,
					sourceToken,
					destinationToken,
					swapAmount: '1',
					userAddress: mockSolAddress,
					slippageValue: '0.5',
					swapDetails: mockNearIntentsQuoteResponse
				})
			).rejects.toMatchObject({ code: SwapErrorCodes.NEAR_INTENTS_QUOTE_SLIPPAGE });

			expect(sendSol).not.toHaveBeenCalled();
			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
		});

		it('should execute the full Solana swap flow', async () => {
			await fetchNearIntentsSolSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				userAddress: mockSolAddress,
				slippageValue: '1',
				swapDetails: mockNearIntentsQuoteResponse
			});

			expect(sendSol).toHaveBeenCalledWith(
				expect.objectContaining({
					token: sourceToken,
					destination: depositAddress,
					source: mockSolAddress,
					prioritizationFee: ZERO
				})
			);
			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledWith({
				depositAddress,
				txHash: solTxSignature
			});
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: mockIdentity,
					data: expect.objectContaining({ NearIntents: expect.anything() }),
					externalRefs: expect.arrayContaining([
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress }
					])
				})
			);
		});

		it('should report progress steps in correct order', async () => {
			await fetchNearIntentsSolSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				userAddress: mockSolAddress,
				slippageValue: '1',
				swapDetails: mockNearIntentsQuoteResponse
			});

			expect(mockProgress).toHaveBeenCalledTimes(3);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsSwap.SIGN_TRANSFER);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsSwap.SWAP);
			expect(mockProgress).toHaveBeenNthCalledWith(3, ProgressStepsSwap.UPDATE_UI);
		});

		// Regression for the BTC broadcast-time hook: a reversible transport keeps the
		// original ordering, creating the AUT row only once, after the send has resolved
		// and the deposit been submitted.
		it('should create the AUT row after the send resolves and the deposit is submitted', async () => {
			await fetchNearIntentsSolSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				userAddress: mockSolAddress,
				slippageValue: '1',
				swapDetails: mockNearIntentsQuoteResponse
			});

			const [sendOrder] = vi.mocked(sendSol).mock.invocationCallOrder;
			const [submitOrder] = vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mock
				.invocationCallOrder;
			const [createOrder] = vi.mocked(activeUserTransactionsServices.createActiveUserTransaction)
				.mock.invocationCallOrder;

			expect(sendOrder).toBeLessThan(submitOrder);
			expect(submitOrder).toBeLessThan(createOrder);
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledOnce();
		});

		it('should pass depositMemo when present in quote', async () => {
			const quoteWithMemo = {
				...mockNearIntentsQuoteResponse,
				quote: { ...mockNearIntentsQuoteResponse.quote, depositMemo: 'sol-memo-123' }
			};

			await fetchNearIntentsSolSwap({
				identity: mockIdentity,
				progress: mockProgress,
				sourceToken,
				destinationToken,
				swapAmount: '1',
				userAddress: mockSolAddress,
				slippageValue: '1',
				swapDetails: quoteWithMemo
			});

			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledWith({
				depositAddress,
				txHash: solTxSignature,
				depositMemo: 'sol-memo-123'
			});
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					externalRefs: expect.arrayContaining([
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress },
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_MEMO, value: 'sol-memo-123' }
					])
				})
			);
		});
	});

	describe('fetchNearIntentsBtcSwap', () => {
		const sourceToken = BTC_MAINNET_TOKEN;
		const destinationToken = { ...mockValidErc20Token, decimals: 6, enabled: true };
		const mockProgress = vi.fn();
		const btcTxid = 'btc-txid-123';
		const { depositAddress } = mockNearIntentsQuoteResponse.quote;

		const baseParams = {
			identity: mockIdentity,
			progress: mockProgress,
			sourceToken,
			destinationToken,
			swapAmount: '0.01',
			userAddress: mockBtcAddress,
			network: 'mainnet' as const,
			utxosFee: mockUtxosFee,
			slippageValue: '1',
			swapDetails: mockNearIntentsQuoteResponse
		};

		beforeEach(() => {
			vi.clearAllMocks();

			// The real `sendBtc` fires `onBroadcast` the moment the transaction is
			// broadcast, before its own bookkeeping resolves.
			vi.mocked(sendBtc).mockImplementation(async ({ onBroadcast }) => {
				await onBroadcast?.({ txid: btcTxid });
				return btcTxid;
			});
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockResolvedValue(undefined);
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should not send funds when the quote was requested with another slippage', async () => {
			await expect(
				fetchNearIntentsBtcSwap({ ...baseParams, slippageValue: '0.5' })
			).rejects.toMatchObject({ code: SwapErrorCodes.NEAR_INTENTS_QUOTE_SLIPPAGE });

			expect(sendBtc).not.toHaveBeenCalled();
			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
		});

		it('should send the deposit to the quoted address on the quoted UTXO selection', async () => {
			await fetchNearIntentsBtcSwap(baseParams);

			expect(sendBtc).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					identity: mockIdentity,
					network: 'mainnet',
					utxosFee: mockUtxosFee,
					source: mockBtcAddress,
					destination: depositAddress,
					amount: '0.01'
				})
			);
		});

		it('should register the AUT row at broadcast time, before the send resolves', async () => {
			vi.mocked(sendBtc).mockImplementation(async ({ onBroadcast }) => {
				expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();

				await onBroadcast?.({ txid: btcTxid });

				expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledOnce();

				return btcTxid;
			});

			await fetchNearIntentsBtcSwap(baseParams);

			// Exactly once: the after-send path must not create a second row.
			expect(
				activeUserTransactionsServices.createActiveUserTransaction
			).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					identity: mockIdentity,
					data: {
						NearIntents: expect.objectContaining({
							source_token: { BtcNativeMainnet: null },
							// `swapAmount: '0.01'` in satoshis.
							amount: 1_000_000n
						})
					},
					externalRefs: expect.arrayContaining([
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress }
					])
				})
			);
		});

		it('should register the row before submitting the broadcast txid to 1Click', async () => {
			await fetchNearIntentsBtcSwap(baseParams);

			const [createOrder] = vi.mocked(activeUserTransactionsServices.createActiveUserTransaction)
				.mock.invocationCallOrder;
			const [submitOrder] = vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mock
				.invocationCallOrder;

			expect(createOrder).toBeLessThan(submitOrder);

			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledExactlyOnceWith({
				depositAddress,
				txHash: btcTxid
			});
		});

		it('should include the depositMemo in the row refs and the 1Click submit when present', async () => {
			const quoteWithMemo = {
				...mockNearIntentsQuoteResponse,
				quote: { ...mockNearIntentsQuoteResponse.quote, depositMemo: 'btc-memo-123' }
			};

			await fetchNearIntentsBtcSwap({ ...baseParams, swapDetails: quoteWithMemo });

			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledWith({
				depositAddress,
				txHash: btcTxid,
				depositMemo: 'btc-memo-123'
			});
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					externalRefs: expect.arrayContaining([
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress },
						{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_MEMO, value: 'btc-memo-123' }
					])
				})
			);
		});

		it('should report progress steps in correct order', async () => {
			await fetchNearIntentsBtcSwap(baseParams);

			expect(mockProgress).toHaveBeenCalledTimes(3);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsSwap.SIGN_TRANSFER);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsSwap.SWAP);
			expect(mockProgress).toHaveBeenNthCalledWith(3, ProgressStepsSwap.UPDATE_UI);
		});

		// The deposit is already broadcast when the row is created, so a bookkeeping
		// failure must never read as the swap having failed.
		it('should not surface a failed AUT creation as a swap failure', async () => {
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockRejectedValue(
				new Error('backend down')
			);

			await expect(fetchNearIntentsBtcSwap(baseParams)).resolves.toBeUndefined();
		});

		it('should not surface a failed 1Click submit as a swap failure', async () => {
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockRejectedValue(
				new Error('1click down')
			);

			await expect(fetchNearIntentsBtcSwap(baseParams)).resolves.toBeUndefined();

			// The row was registered at broadcast, so it exists despite the failed submit.
			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledOnce();
		});

		it('should surface a send failure and create no row when nothing was broadcast', async () => {
			vi.mocked(sendBtc).mockRejectedValue(new Error('signer unavailable'));

			await expect(fetchNearIntentsBtcSwap(baseParams)).rejects.toThrow('signer unavailable');

			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
			expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
		});

		// `sendBtc` can still throw after the broadcast, in its best-effort bookkeeping
		// (pending-transaction registration, wallet refresh). The deposit is real by then,
		// so the swap must resolve and carry on with the broadcast txid.
		it('should not surface a sendBtc failure after the broadcast as a swap failure', async () => {
			vi.mocked(sendBtc).mockImplementation(async ({ onBroadcast }) => {
				await onBroadcast?.({ txid: btcTxid });
				throw new Error('wallet refresh failed');
			});

			await expect(fetchNearIntentsBtcSwap(baseParams)).resolves.toBeUndefined();

			expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledOnce();
			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledExactlyOnceWith({
				depositAddress,
				txHash: btcTxid
			});
			expect(mockProgress).toHaveBeenNthCalledWith(3, ProgressStepsSwap.UPDATE_UI);
		});

		it('should enable a disabled destination token once the swap foreground resolves', async () => {
			const disabledDestinationToken = { ...destinationToken, enabled: false };

			await fetchNearIntentsBtcSwap({
				...baseParams,
				destinationToken: disabledDestinationToken
			});

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomErc20Tokens).toHaveBeenCalledOnce();
		});

		describe('through the backend', () => {
			const broadcast = vi.fn();

			// As the real `sendBtc` does on the backend path: `beforeBroadcast` once signed, then the
			// broadcast, which either goes out or fails with `failure`.
			const sendThroughBackend = (failure?: unknown) =>
				vi.mocked(sendBtc).mockImplementation(async ({ beforeBroadcast, onBroadcast }) => {
					await beforeBroadcast?.({ txid: btcTxid });

					broadcast();

					if (nonNullish(failure)) {
						throw failure;
					}

					await onBroadcast?.({ txid: btcTxid });

					return btcTxid;
				});

			const createdRowId = () =>
				vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mock.calls[0]?.[0].id;

			beforeEach(() => {
				broadcast.mockClear();
				vi.mocked(
					activeUserTransactionsServices.deleteUnbroadcastActiveUserTransaction
				).mockResolvedValue(undefined);
			});

			it('should create the row before the broadcast, and only once', async () => {
				vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockImplementation(
					() => {
						expect(broadcast).not.toHaveBeenCalled();

						return Promise.resolve(mockActiveUserTransaction);
					}
				);
				sendThroughBackend();

				await fetchNearIntentsBtcSwap(baseParams);

				// Without the source address, which only an XRP deposit carries.
				expect(
					activeUserTransactionsServices.createActiveUserTransaction
				).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						data: {
							NearIntents: expect.objectContaining({ source_address: [] })
						},
						externalRefs: expect.arrayContaining([
							{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress }
						])
					})
				);
				expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledExactlyOnceWith({
					depositAddress,
					txHash: btcTxid
				});
			});

			it('should broadcast nothing when the row cannot be written, and delete it all the same', async () => {
				vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockRejectedValue(
					new Error('backend down')
				);
				sendThroughBackend();

				await expect(fetchNearIntentsBtcSwap(baseParams)).rejects.toThrow('backend down');

				expect(broadcast).not.toHaveBeenCalled();
				expect(
					activeUserTransactionsServices.deleteUnbroadcastActiveUserTransaction
				).toHaveBeenCalledExactlyOnceWith({ identity: mockIdentity, id: createdRowId() });
			});

			it('should delete the row when the broadcast is refused outright', async () => {
				const refusal = new BtcBroadcastTransactionCanisterError({ FeeTooLow: null }, 'fee');
				sendThroughBackend(refusal);

				await expect(fetchNearIntentsBtcSwap(baseParams)).rejects.toBe(refusal);

				expect(
					activeUserTransactionsServices.deleteUnbroadcastActiveUserTransaction
				).toHaveBeenCalledExactlyOnceWith({ identity: mockIdentity, id: createdRowId() });
				expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
			});

			it.each([
				new BtcBroadcastTransactionCanisterError({ BroadcastInProgress: null }, 'in progress'),
				new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') })
			])('should keep the row after an unclear outcome: %s', async (unclear) => {
				sendThroughBackend(unclear);

				await expect(fetchNearIntentsBtcSwap(baseParams)).rejects.toBe(unclear);

				expect(activeUserTransactionsServices.createActiveUserTransaction).toHaveBeenCalledOnce();
				expect(
					activeUserTransactionsServices.deleteUnbroadcastActiveUserTransaction
				).not.toHaveBeenCalled();
			});

			// The deposit may have gone out, so the swapped asset must not land in a hidden token.
			it('should enable a disabled destination after an unclear outcome, but not after a refusal', async () => {
				const disabledDestinationToken = { ...destinationToken, enabled: false };

				sendThroughBackend(new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') }));

				await expect(
					fetchNearIntentsBtcSwap({ ...baseParams, destinationToken: disabledDestinationToken })
				).rejects.toBeInstanceOf(BtcBroadcastUnconfirmedError);

				expect(setCustomToken).toHaveBeenCalledOnce();

				vi.mocked(setCustomToken).mockClear();
				sendThroughBackend(new BtcBroadcastTransactionCanisterError({ FeeTooLow: null }, 'fee'));

				await expect(
					fetchNearIntentsBtcSwap({ ...baseParams, destinationToken: disabledDestinationToken })
				).rejects.toBeInstanceOf(BtcBroadcastTransactionCanisterError);

				expect(setCustomToken).not.toHaveBeenCalled();
			});
		});
	});

	describe('fetchNearIntentsXrpSwap', () => {
		const sourceToken = XRP_TOKEN;
		const destinationToken = { ...mockValidErc20Token, network: ETHEREUM_NETWORK, enabled: true };
		const mockProgress = vi.fn();
		const xrpTxHash = 'AB'.repeat(32);
		const { depositAddress } = mockNearIntentsQuoteResponse.quote;

		const baseParams = {
			identity: mockIdentity,
			progress: mockProgress,
			sourceToken,
			destinationToken,
			swapAmount: '10',
			slippageValue: '1',
			swapDetails: mockNearIntentsQuoteResponse,
			userAddress: mockXrpAddress,
			network: XrpNetworks.mainnet,
			fee: 12n
		};

		let builtRecord: XrpPaymentRecord | undefined;

		beforeEach(() => {
			vi.clearAllMocks();

			builtRecord = undefined;

			// Like the real `sendXrp`: the record is built after signing and before the submit.
			vi.mocked(sendXrp).mockImplementation(({ record }) => {
				builtRecord = record?.({ txHash: xrpTxHash, lastLedgerSequence: 1020 });

				return Promise.resolve({ txHash: xrpTxHash, submitResult: undefined });
			});
			vi.mocked(nearIntentsServices.submitNearIntentsDepositTx).mockResolvedValue(undefined);
			vi.mocked(activeUserTransactionsServices.createActiveUserTransaction).mockResolvedValue(
				mockActiveUserTransaction
			);
		});

		it('should not send funds when the quote was requested with another slippage', async () => {
			await expect(
				fetchNearIntentsXrpSwap({ ...baseParams, slippageValue: '0.5' })
			).rejects.toMatchObject({ code: SwapErrorCodes.NEAR_INTENTS_QUOTE_SLIPPAGE });

			expect(sendXrp).not.toHaveBeenCalled();
			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
		});

		it('should pay the deposit address from the user XRP address', async () => {
			await fetchNearIntentsXrpSwap(baseParams);

			expect(sendXrp).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				network: XrpNetworks.mainnet,
				source: mockXrpAddress,
				destination: depositAddress,
				amount: 10_000_000n,
				fee: 12n,
				token: sourceToken,
				record: expect.any(Function)
			});
		});

		// The swap is the transaction and the deposit a part of it, so the payment is recorded under
		// the swap's own row, which names the address the in-flight check counts it against.
		it('should record the deposit under the swap row', async () => {
			await fetchNearIntentsXrpSwap(baseParams);

			expect(builtRecord?.data).toEqual({
				NearIntents: {
					source_token: { XrpNativeMainnet: null },
					dest_token: { Erc20: [destinationToken.address, BigInt(ETHEREUM_NETWORK.chainId)] },
					amount: 10_000_000n,
					source_address: [mockXrpAddress]
				}
			});
			expect(builtRecord?.externalRefs).toEqual(
				expect.arrayContaining([
					{ key: NEAR_INTENTS_EXTERNAL_REF_KEYS.DEPOSIT_ADDRESS, value: depositAddress },
					{
						key: NEAR_INTENTS_EXTERNAL_REF_KEYS.SIGNATURE,
						value: mockNearIntentsQuoteResponse.signature
					},
					{ key: XRP_EXTERNAL_REF_KEYS.TX_HASH, value: xrpTxHash },
					{ key: XRP_EXTERNAL_REF_KEYS.LAST_LEDGER_SEQUENCE, value: '1020' }
				])
			);
		});

		// One swap, one row: `sendXrp` creates it, so none is created after the send.
		it('should not create a second row after the send', async () => {
			await fetchNearIntentsXrpSwap(baseParams);

			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
		});

		it('should submit the deposit hash to 1Click', async () => {
			await fetchNearIntentsXrpSwap(baseParams);

			expect(nearIntentsServices.submitNearIntentsDepositTx).toHaveBeenCalledExactlyOnceWith({
				depositAddress,
				txHash: xrpTxHash
			});
		});

		it('should report progress steps in correct order', async () => {
			await fetchNearIntentsXrpSwap(baseParams);

			expect(mockProgress).toHaveBeenCalledTimes(3);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsSwap.SIGN_TRANSFER);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsSwap.SWAP);
			expect(mockProgress).toHaveBeenNthCalledWith(3, ProgressStepsSwap.UPDATE_UI);
		});

		// A destination with no backend token id cannot be recorded, so the payment is refused
		// before the submit rather than sent unrecorded.
		it('should refuse the deposit when the swap cannot be recorded', async () => {
			await expect(
				fetchNearIntentsXrpSwap({ ...baseParams, destinationToken: BTC_REGTEST_TOKEN })
			).rejects.toThrow(XrpSendNotGuardedError);

			expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
		});

		// Nothing was broadcast, so nothing is registered and nothing reported to 1Click.
		it('should propagate a refused payment without registering anything', async () => {
			vi.mocked(sendXrp).mockRejectedValue(new XrpSendAlreadyInFlightError('open'));

			await expect(fetchNearIntentsXrpSwap(baseParams)).rejects.toThrow(
				XrpSendAlreadyInFlightError
			);

			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
			expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
		});

		// The offer list already leaves such a quote out. One that reaches the send by another route is
		// refused before anything is signed, recorded or reported.
		it('should refuse a quote that comes with a deposit memo', async () => {
			await expect(
				fetchNearIntentsXrpSwap({
					...baseParams,
					swapDetails: {
						...mockNearIntentsQuoteResponse,
						quote: { ...mockNearIntentsQuoteResponse.quote, depositMemo: '12345' }
					}
				})
			).rejects.toMatchObject({
				code: SwapErrorCodes.NEAR_INTENTS_QUOTE_DEPOSIT_MEMO,
				message: replaceOisyPlaceholders(en.swap.error.near_intents_quote_deposit_memo)
			});

			expect(sendXrp).not.toHaveBeenCalled();
			expect(activeUserTransactionsServices.createActiveUserTransaction).not.toHaveBeenCalled();
			expect(nearIntentsServices.submitNearIntentsDepositTx).not.toHaveBeenCalled();
			expect(mockProgress).not.toHaveBeenCalled();
		});
	});

	describe('fetchOneSecIcpToEvmSwap', () => {
		const sourceToken = mockValidIcToken as IcToken;
		const mockProgress = vi.fn();

		const baseParams = {
			identity: mockIdentity,
			progress: mockProgress,
			sourceToken,
			swapAmount: '1',
			userEthAddress: mockEthAddress,
			swapId: 'test-icp-to-evm-swap-id'
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.mocked(oneSecSwapServices.executeOneSecIcpToEvmBridge).mockResolvedValue();
		});

		it('should call executeOneSecIcpToEvmBridge with the provided params', async () => {
			const destinationToken = { ...mockValidErc20Token, enabled: true } as Erc20Token;

			await fetchOneSecIcpToEvmSwap({ ...baseParams, destinationToken });

			expect(oneSecSwapServices.executeOneSecIcpToEvmBridge).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: mockIdentity,
					sourceToken,
					destinationToken,
					swapAmount: '1',
					userEthAddress: mockEthAddress
				})
			);
		});

		it('enables a disabled ERC20 destination token at submit time', async () => {
			const destinationToken = { ...mockValidErc20Token, enabled: false } as Erc20Token;

			await fetchOneSecIcpToEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).toHaveBeenCalledOnce();
			expect(loadCustomErc20Tokens).toHaveBeenCalledOnce();
		});

		it('skips enabling an already-enabled ERC20 destination token', async () => {
			const destinationToken = { ...mockValidErc20Token, enabled: true } as Erc20Token;

			await fetchOneSecIcpToEvmSwap({ ...baseParams, destinationToken });

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});

		it('does not enable the destination token when the bridge foreground rejects', async () => {
			// Enable now runs AFTER the bridge resolves — a foreground failure
			// (user cancelled, fee check rejected, etc.) means no funds moved
			// and no AUT row exists, so we don't enable a token the user never
			// actually committed to.
			const destinationToken = { ...mockValidErc20Token, enabled: false } as Erc20Token;
			vi.mocked(oneSecSwapServices.executeOneSecIcpToEvmBridge).mockRejectedValue(
				new Error('Bridge failed')
			);

			await expect(fetchOneSecIcpToEvmSwap({ ...baseParams, destinationToken })).rejects.toThrow(
				'Bridge failed'
			);

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});

		it('should propagate errors thrown by executeOneSecIcpToEvmBridge', async () => {
			const destinationToken = { ...mockValidErc20Token, enabled: true } as Erc20Token;
			vi.mocked(oneSecSwapServices.executeOneSecIcpToEvmBridge).mockRejectedValue(
				new Error('Bridge failed')
			);

			await expect(fetchOneSecIcpToEvmSwap({ ...baseParams, destinationToken })).rejects.toThrow(
				'Bridge failed'
			);
		});
	});

	describe('fetchOneSecEvmToIcpSwap', () => {
		const sourceToken = { ...mockValidErc20Token, network: ETHEREUM_NETWORK } as Erc20Token;
		const destinationToken = mockValidIcToken as IcToken;
		const mockProgress = vi.fn();

		const baseParams = {
			identity: mockIdentity,
			progress: mockProgress,
			sourceToken,
			destinationToken,
			swapAmount: '1',
			userEthAddress: mockEthAddress,
			gas: 21000n,
			maxFeePerGas: 20000000000n,
			maxPriorityFeePerGas: 2000000000n,
			swapId: 'test-evm-to-icp-swap-id'
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.mocked(oneSecSwapServices.executeOneSecEvmToIcpBridge).mockResolvedValue();
		});

		it('should call executeOneSecEvmToIcpBridge with the provided params', async () => {
			await fetchOneSecEvmToIcpSwap(baseParams);

			expect(oneSecSwapServices.executeOneSecEvmToIcpBridge).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: mockIdentity,
					sourceToken,
					destinationToken,
					swapAmount: '1',
					userEthAddress: mockEthAddress
				})
			);
		});

		it('should not call setCustomToken for an ICP destination token', async () => {
			await fetchOneSecEvmToIcpSwap(baseParams);

			expect(setCustomToken).not.toHaveBeenCalled();
			expect(loadCustomErc20Tokens).not.toHaveBeenCalled();
		});

		it('should propagate errors thrown by executeOneSecEvmToIcpBridge', async () => {
			vi.mocked(oneSecSwapServices.executeOneSecEvmToIcpBridge).mockRejectedValue(
				new Error('EVM bridge failed')
			);

			await expect(fetchOneSecEvmToIcpSwap(baseParams)).rejects.toThrow('EVM bridge failed');
		});
	});
});
