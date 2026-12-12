import {
	ARBITRUM_MAINNET_NETWORK,
	ARBITRUM_MAINNET_NETWORK_ID
} from '$env/networks/networks-evm/networks.evm.arbitrum.env';
import { BASE_NETWORK_ID } from '$env/networks/networks-evm/networks.evm.base.env';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import { ETHEREUM_NETWORK, ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { SOLANA_MAINNET_NETWORK_ID } from '$env/networks/networks.sol.env';
import { XRP_MAINNET_NETWORK_ID } from '$env/networks/networks.xrp.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import type { Erc20Token } from '$eth/types/erc20';
import {
	NEAR_INTENTS_BTC_QUOTE_DEADLINE_MS,
	NEAR_INTENTS_QUOTE_DEADLINE_MS
} from '$lib/constants/swap.constants';
import * as nearIntentsApi from '$lib/rest/near-intents.rest';
import {
	clearNearIntentsSwapLimitCache,
	clearNearIntentsTokensCache,
	fetchNearIntentsSwapLimit,
	fetchNearIntentsSwapQuote,
	loadNearIntentsTokens,
	nearIntentsSupportedTokens,
	submitNearIntentsDepositTx
} from '$lib/services/near-intents.services';
import { SwapAmountTooLowError } from '$lib/types/errors';
import type { NearIntentsToken } from '$lib/types/near-intents';
import { SwapProvider } from '$lib/types/swap';
import {
	findNearIntentsQuoteRequestMismatch,
	isNearIntentsQuoteExpired,
	verifyNearIntentsQuoteSignature
} from '$lib/utils/near-intents-quote.utils';
import { nativeSwapTokenIdentifier } from '$lib/utils/swap-tokens-filter.utils';
import { mapNearIntentsQuoteResult } from '$lib/utils/swap.utils';
import { parseNetworkId } from '$lib/validation/network.validation';
import { TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { SolanaNetworks } from '$sol/types/network';
import type { SplToken } from '$sol/types/spl';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import {
	mockNearIntentsQuoteResponse,
	mockNearIntentsStatusSuccess,
	mockNearIntentsTokens
} from '$tests/mocks/near-intents.mock';
import { mockSolAddress } from '$tests/mocks/sol.mock';
import { mockValidSplToken } from '$tests/mocks/spl-tokens.mock';

vi.mock('$env/rest/near-intents.env', () => ({
	NEAR_INTENTS_SWAP_ENABLED: true,
	NEAR_INTENTS_BTC_SWAP_ENABLED: true,
	NEAR_INTENTS_XRP_SWAP_ENABLED: false,
	NEAR_INTENTS_API_KEY: 'mock-api-key'
}));

// The real implementation is covered against a captured 1Click response in
// near-intents-quote.utils.spec.ts; here the quotes are fixtures with no genuine signature.
vi.mock('$lib/utils/near-intents-quote.utils', () => ({
	verifyNearIntentsQuoteSignature: vi.fn(),
	findNearIntentsQuoteRequestMismatch: vi.fn(),
	isNearIntentsQuoteExpired: vi.fn()
}));

vi.mock('$lib/rest/near-intents.rest', () => ({
	fetchNearIntentsTokens: vi.fn(),
	fetchNearIntentsQuote: vi.fn(),
	fetchNearIntentsStatus: vi.fn(),
	submitNearIntentsDeposit: vi.fn(),
	NEAR_INTENTS_QUOTE_ERROR_PREFIX: 'NEAR Intents quote failed:'
}));

const ethereumNativeId = nativeSwapTokenIdentifier({
	networkId: ETHEREUM_NETWORK_ID,
	symbol: 'ETH'
});
const solanaNativeId = nativeSwapTokenIdentifier({
	networkId: SOLANA_MAINNET_NETWORK_ID,
	symbol: 'SOL'
});

describe('near-intents.services', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(verifyNearIntentsQuoteSignature).mockResolvedValue(true);
		vi.mocked(findNearIntentsQuoteRequestMismatch).mockReturnValue(undefined);
		vi.mocked(isNearIntentsQuoteExpired).mockReturnValue(false);

		clearNearIntentsTokensCache();
	});

	describe('loadNearIntentsTokens', () => {
		it('should fetch tokens from the API', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await loadNearIntentsTokens();

			expect(nearIntentsApi.fetchNearIntentsTokens).toHaveBeenCalledOnce();
			expect(result).toEqual(mockNearIntentsTokens);
		});

		it('should cache tokens after first fetch', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			await loadNearIntentsTokens();
			await loadNearIntentsTokens();

			expect(nearIntentsApi.fetchNearIntentsTokens).toHaveBeenCalledOnce();
		});

		it('should refetch after cache is cleared', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			await loadNearIntentsTokens();
			clearNearIntentsTokensCache();
			await loadNearIntentsTokens();

			expect(nearIntentsApi.fetchNearIntentsTokens).toHaveBeenCalledTimes(2);
		});
	});

	describe('mapNearIntentsQuoteResult', () => {
		it('should map a quote response to a SwapMappedResult', () => {
			const result = mapNearIntentsQuoteResult(mockNearIntentsQuoteResponse);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: BigInt(mockNearIntentsQuoteResponse.quote.amountOut),
				receiveOutMinimum: BigInt(mockNearIntentsQuoteResponse.quote.minAmountOut ?? '0'),
				swapDetails: mockNearIntentsQuoteResponse
			});
		});

		it('should set receiveOutMinimum to undefined when minAmountOut is absent', () => {
			const quoteWithoutMin = {
				...mockNearIntentsQuoteResponse,
				quote: { ...mockNearIntentsQuoteResponse.quote, minAmountOut: undefined }
			};

			const result = mapNearIntentsQuoteResult(quoteWithoutMin);

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: BigInt(mockNearIntentsQuoteResponse.quote.amountOut),
				receiveOutMinimum: undefined,
				swapDetails: quoteWithoutMin
			});
		});
	});

	describe('fetchNearIntentsSwapQuote', () => {
		const slippage = 1.5;

		const sourceToken: Erc20Token = {
			...mockValidErc20Token,
			network: ETHEREUM_NETWORK,
			address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
		};

		const destinationToken: Erc20Token = {
			...mockValidErc20Token,
			network: ARBITRUM_MAINNET_NETWORK,
			address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831'
		};

		beforeEach(() => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);
		});

		it('reports participation after resolving assets and before requesting the price', async () => {
			const onProviderParticipating = vi.fn();
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockImplementationOnce(() => {
				expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.NEAR_INTENTS);

				return Promise.resolve(mockNearIntentsQuoteResponse);
			});
			await fetchNearIntentsSwapQuote({
				sourceToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage,
				onProviderParticipating
			});

			expect(onProviderParticipating).toHaveBeenCalledOnce();
		});

		it('does not report participation when asset resolution finds no pair', async () => {
			const onProviderParticipating = vi.fn();
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([]);

			await expect(
				fetchNearIntentsSwapQuote({
					sourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockEthAddress,
					slippage,
					onProviderParticipating
				})
			).resolves.toBeUndefined();
			expect(onProviderParticipating).not.toHaveBeenCalled();
			expect(nearIntentsApi.fetchNearIntentsQuote).not.toHaveBeenCalled();
		});

		it('should reject a quote whose signature does not verify', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
				mockNearIntentsQuoteResponse
			);
			vi.mocked(verifyNearIntentsQuoteSignature).mockResolvedValue(false);

			await expect(
				fetchNearIntentsSwapQuote({
					sourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockEthAddress,
					slippage
				})
			).rejects.toThrow('signature verification failed');
		});

		// A replayed quote carries a genuine signature, so only the echoed request reveals
		// that it was issued to someone else.
		it('should reject a genuinely signed quote issued for another request', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
				mockNearIntentsQuoteResponse
			);
			vi.mocked(findNearIntentsQuoteRequestMismatch).mockReturnValue('recipient');

			await expect(
				fetchNearIntentsSwapQuote({
					sourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockEthAddress,
					slippage
				})
			).rejects.toThrow('does not match the request: recipient');
		});

		it('should reject a captured quote whose signed window has lapsed', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
				mockNearIntentsQuoteResponse
			);
			vi.mocked(isNearIntentsQuoteExpired).mockReturnValue(true);

			await expect(
				fetchNearIntentsSwapQuote({
					sourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockEthAddress,
					slippage
				})
			).rejects.toThrow('past the window it was signed for');
		});

		it('should verify the quote against the request it sent', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
				mockNearIntentsQuoteResponse
			);

			await fetchNearIntentsSwapQuote({
				sourceToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage
			});

			expect(findNearIntentsQuoteRequestMismatch).toHaveBeenCalledWith({
				sent: vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mock.calls[0][0],
				echoed: mockNearIntentsQuoteResponse.quoteRequest
			});
		});

		it('should return a SwapMappedResult on successful quote', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
				mockNearIntentsQuoteResponse
			);

			const result = await fetchNearIntentsSwapQuote({
				sourceToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage
			});

			expect(result).toStrictEqual({
				provider: SwapProvider.NEAR_INTENTS,
				receiveAmount: BigInt(mockNearIntentsQuoteResponse.quote.amountOut),
				receiveOutMinimum: BigInt(mockNearIntentsQuoteResponse.quote.minAmountOut ?? '0'),
				swapDetails: mockNearIntentsQuoteResponse
			});
		});

		it('should call the API with EXACT_INPUT swap type', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
				mockNearIntentsQuoteResponse
			);

			await fetchNearIntentsSwapQuote({
				sourceToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage
			});

			expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledWith(
				expect.objectContaining({
					swapType: 'EXACT_INPUT',
					slippageTolerance: 150,
					originAsset: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
					depositType: 'ORIGIN_CHAIN',
					destinationAsset: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
					amount: '1000000',
					recipient: mockEthAddress,
					recipientType: 'DESTINATION_CHAIN',
					refundTo: mockEthAddress,
					refundType: 'ORIGIN_CHAIN'
				})
			);
		});

		// The send compares the quote's tolerance with the same conversion of the max slippage, and a
		// fraction of a basis point is dropped so the quote never allows more than the user set.
		it.each([
			{ slippage: '0.5', slippageTolerance: 50 },
			{ slippage: 3, slippageTolerance: 300 },
			{ slippage: '1.009', slippageTolerance: 100 }
		])(
			'should request $slippage% as $slippageTolerance basis points',
			async ({ slippage: requestedSlippage, slippageTolerance }) => {
				vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
					mockNearIntentsQuoteResponse
				);

				await fetchNearIntentsSwapQuote({
					sourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockEthAddress,
					slippage: requestedSlippage
				});

				expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledWith(
					expect.objectContaining({ slippageTolerance })
				);
			}
		);

		it('should return undefined when userAddress is nullish', async () => {
			const result = await fetchNearIntentsSwapQuote({
				sourceToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: undefined,
				slippage
			});

			expect(result).toBeUndefined();
			expect(nearIntentsApi.fetchNearIntentsQuote).not.toHaveBeenCalled();
		});

		it('should return undefined when source token blockchain is unsupported', async () => {
			const unsupportedToken: Erc20Token = {
				...sourceToken,
				network: { ...sourceToken.network, id: parseNetworkId('UNSUPPORTED') }
			};

			const result = await fetchNearIntentsSwapQuote({
				sourceToken: unsupportedToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when source token is not found in NEAR Intents tokens', async () => {
			const unknownToken: Erc20Token = {
				...sourceToken,
				address: '0xUnknownContractAddress'
			};

			const result = await fetchNearIntentsSwapQuote({
				sourceToken: unknownToken,
				destinationToken,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined when destination token is not found in NEAR Intents tokens', async () => {
			const unknownDest: Erc20Token = {
				...destinationToken,
				address: '0xUnknownDestAddress'
			};

			const result = await fetchNearIntentsSwapQuote({
				sourceToken,
				destinationToken: unknownDest,
				amount: 1_000_000n,
				userAddress: mockEthAddress,
				slippage
			});

			expect(result).toBeUndefined();
		});

		describe('quote deadline per origin chain', () => {
			const now = new Date('2026-03-16T00:00:00.000Z');

			const solSourceToken: SplToken = {
				...mockValidSplToken,
				address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
			};

			beforeEach(() => {
				vi.useFakeTimers();
				vi.setSystemTime(now);

				vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
					mockNearIntentsQuoteResponse
				);
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			const requestedDeadline = (): string => {
				const [[request]] = vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mock.calls;

				return request.deadline;
			};

			it('should use the extended deadline for a BTC origin', async () => {
				await fetchNearIntentsSwapQuote({
					sourceToken: BTC_MAINNET_TOKEN,
					destinationToken,
					amount: 100_000n,
					userAddress: mockBtcAddress,
					slippage
				});

				expect(requestedDeadline()).toBe(
					new Date(now.getTime() + NEAR_INTENTS_BTC_QUOTE_DEADLINE_MS).toISOString()
				);
			});

			it('should keep the short deadline for an EVM origin', async () => {
				await fetchNearIntentsSwapQuote({
					sourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockEthAddress,
					slippage
				});

				expect(requestedDeadline()).toBe(
					new Date(now.getTime() + NEAR_INTENTS_QUOTE_DEADLINE_MS).toISOString()
				);
			});

			it('should keep the short deadline for a SOL origin', async () => {
				await fetchNearIntentsSwapQuote({
					sourceToken: solSourceToken,
					destinationToken,
					amount: 1_000_000n,
					userAddress: mockSolAddress,
					slippage
				});

				expect(requestedDeadline()).toBe(
					new Date(now.getTime() + NEAR_INTENTS_QUOTE_DEADLINE_MS).toISOString()
				);
			});
		});

		describe('with Solana tokens', () => {
			const solSourceToken: SplToken = {
				...mockValidSplToken,
				address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
			};

			const evmDestinationToken: Erc20Token = {
				...mockValidErc20Token,
				network: ETHEREUM_NETWORK,
				address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
			};

			beforeEach(() => {
				vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);
			});

			it('should return a SwapMappedResult for SOL-SPL to EVM quote', async () => {
				vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
					mockNearIntentsQuoteResponse
				);

				const result = await fetchNearIntentsSwapQuote({
					sourceToken: solSourceToken,
					destinationToken: evmDestinationToken,
					amount: 1_000_000n,
					userAddress: mockSolAddress,
					slippage
				});

				expect(result).toStrictEqual({
					provider: SwapProvider.NEAR_INTENTS,
					receiveAmount: BigInt(mockNearIntentsQuoteResponse.quote.amountOut),
					receiveOutMinimum: BigInt(mockNearIntentsQuoteResponse.quote.minAmountOut ?? '0'),
					swapDetails: mockNearIntentsQuoteResponse
				});
			});

			it('should give no offer for a source with a scaled UI amount, which it would not convert', async () => {
				splScaledUiAmountStore.set({
					network: SolanaNetworks.mainnet,
					reads: {
						[solSourceToken.address]: {
							config: {
								multiplier: 1,
								newMultiplier: 10,
								newMultiplierEffectiveTimestamp: 0,
								decimals: solSourceToken.decimals
							},
							slot: 1n
						}
					}
				});

				const scaledSourceToken: SplToken = {
					...solSourceToken,
					owner: TOKEN_2022_PROGRAM_ADDRESS
				};

				const result = await fetchNearIntentsSwapQuote({
					sourceToken: scaledSourceToken,
					destinationToken: evmDestinationToken,
					amount: 1_000_000n,
					userAddress: mockSolAddress,
					slippage
				});

				expect(result).toBeUndefined();
				expect(nearIntentsApi.fetchNearIntentsQuote).not.toHaveBeenCalled();
			});

			it('should return undefined when userAddress is nullish', async () => {
				const result = await fetchNearIntentsSwapQuote({
					sourceToken: solSourceToken,
					destinationToken: evmDestinationToken,
					amount: 1_000_000n,
					userAddress: undefined,
					slippage
				});

				expect(result).toBeUndefined();
				expect(nearIntentsApi.fetchNearIntentsQuote).not.toHaveBeenCalled();
			});

			it('should return undefined when SPL token is not found in NEAR Intents tokens', async () => {
				const unknownSplToken: SplToken = {
					...solSourceToken,
					address: 'UnknownMintAddress123456789012345678901234567'
				};

				const result = await fetchNearIntentsSwapQuote({
					sourceToken: unknownSplToken,
					destinationToken: evmDestinationToken,
					amount: 1_000_000n,
					userAddress: mockSolAddress,
					slippage
				});

				expect(result).toBeUndefined();
			});

			it('should call the API with correct Solana asset IDs', async () => {
				vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockResolvedValue(
					mockNearIntentsQuoteResponse
				);

				await fetchNearIntentsSwapQuote({
					sourceToken: solSourceToken,
					destinationToken: evmDestinationToken,
					amount: 1_000_000n,
					userAddress: mockSolAddress,
					slippage
				});

				expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledWith(
					expect.objectContaining({
						originAsset: 'nep141:sol-EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v.omft.near',
						destinationAsset: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
						recipient: mockSolAddress,
						refundTo: mockSolAddress
					})
				);
			});
		});
	});

	describe('submitNearIntentsDepositTx', () => {
		it('should call submitNearIntentsDeposit with correct params', async () => {
			vi.mocked(nearIntentsApi.submitNearIntentsDeposit).mockResolvedValue(
				mockNearIntentsStatusSuccess
			);

			await submitNearIntentsDepositTx({
				depositAddress: '0xDeposit',
				txHash: '0xHash'
			});

			expect(nearIntentsApi.submitNearIntentsDeposit).toHaveBeenCalledWith({
				txHash: '0xHash',
				depositAddress: '0xDeposit'
			});
		});

		it('should include memo when provided', async () => {
			vi.mocked(nearIntentsApi.submitNearIntentsDeposit).mockResolvedValue(
				mockNearIntentsStatusSuccess
			);

			await submitNearIntentsDepositTx({
				depositAddress: '0xDeposit',
				txHash: '0xHash',
				depositMemo: 'test-memo'
			});

			expect(nearIntentsApi.submitNearIntentsDeposit).toHaveBeenCalledWith({
				txHash: '0xHash',
				depositAddress: '0xDeposit',
				memo: 'test-memo'
			});
		});
	});

	describe('nearIntentsSupportedTokens', () => {
		beforeEach(() => {
			vi.clearAllMocks();
			clearNearIntentsTokensCache();
		});

		it('should return contract addresses for EVM tokens when filtering by Ethereum network', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({ networkIds: [ETHEREUM_NETWORK_ID] });

			expect(result).toEqual(
				new Set(['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ethereumNativeId])
			);
		});

		it('should return contract addresses and symbols across multiple EVM networks', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({
				networkIds: [ETHEREUM_NETWORK_ID, ARBITRUM_MAINNET_NETWORK_ID]
			});

			expect(result).toEqual(
				new Set([
					'0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
					ethereumNativeId,
					'0xaf88d065e77c8cc2239327c5edb3a432268e5831'
				])
			);
		});

		it('should preserve original case for Solana contract addresses', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({ networkIds: [SOLANA_MAINNET_NETWORK_ID] });

			expect(result).toEqual(
				new Set([solanaNativeId, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'])
			);
		});

		it('should return empty set when no tokens match the given network', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({
				networkIds: [parseNetworkId('unknown-network')]
			});

			expect(result).toEqual(new Set());
		});

		it('should return empty set when token list is empty', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([]);

			const result = await nearIntentsSupportedTokens({ networkIds: [ETHEREUM_NETWORK_ID] });

			expect(result).toEqual(new Set());
		});

		it('should use the network-qualified identifier for native tokens without contractAddress', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({ networkIds: [ETHEREUM_NETWORK_ID] });

			expect(result.has(ethereumNativeId)).toBeTruthy();
			expect(result.has('eth')).toBeFalsy();
			expect(result.has('ETH')).toBeFalsy();
		});

		// The identifier space is flat per category, so a bare symbol made native ETH on one EVM
		// chain indistinguishable from native ETH on another.
		it('should key the same native symbol per network', async () => {
			const nativeEth = (blockchain: string): NearIntentsToken => ({
				assetId: `nep141:${blockchain}.omft.near`,
				decimals: 18,
				blockchain,
				symbol: 'ETH',
				price: 3000.0,
				priceUpdatedAt: '2026-03-16T00:00:00.000Z',
				contractAddress: null
			});

			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([
				nativeEth('eth'),
				nativeEth('base'),
				nativeEth('arb')
			]);

			const result = await nearIntentsSupportedTokens({
				networkIds: [ETHEREUM_NETWORK_ID, BASE_NETWORK_ID, ARBITRUM_MAINNET_NETWORK_ID]
			});

			expect(result.size).toBe(3);
			expect(result.has(ethereumNativeId)).toBeTruthy();
			expect(
				result.has(nativeSwapTokenIdentifier({ networkId: BASE_NETWORK_ID, symbol: 'ETH' }))
			).toBeTruthy();
		});

		it('should key native XRP by network and symbol when filtering by XRP mainnet', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([
				...mockNearIntentsTokens,
				{
					assetId: 'nep141:xrp.omft.near',
					decimals: 6,
					blockchain: 'xrp',
					symbol: 'XRP',
					price: 1.49,
					priceUpdatedAt: '2026-09-29T05:55:00.730Z',
					contractAddress: null
				}
			]);

			const result = await nearIntentsSupportedTokens({ networkIds: [XRP_MAINNET_NETWORK_ID] });

			expect(result).toEqual(
				new Set([nativeSwapTokenIdentifier({ networkId: XRP_MAINNET_NETWORK_ID, symbol: 'XRP' })])
			);
		});

		// XRP Ledger identifiers are Base58 and case-sensitive, so lowercasing one as if it were EVM
		// hex would name an account that does not exist.
		it('should keep the case of an xrp contract address', async () => {
			const issuer = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';

			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([
				{
					assetId: `nep141:xrp-${issuer}.omft.near`,
					decimals: 15,
					blockchain: 'xrp',
					symbol: 'RLUSD',
					price: 1.0,
					priceUpdatedAt: '2026-09-29T05:55:00.730Z',
					contractAddress: issuer
				}
			]);

			const result = await nearIntentsSupportedTokens({ networkIds: [XRP_MAINNET_NETWORK_ID] });

			expect(result).toEqual(new Set([issuer]));
		});

		it('should lowercase mixed-case EVM contract addresses', async () => {
			const mixedCaseToken: NearIntentsToken = {
				assetId: 'nep141:eth-0xA0b86991C6218B36C1D19D4a2E9eB0cE3606eB48.omft.near',
				decimals: 6,
				blockchain: 'eth',
				symbol: 'USDC',
				price: 1.0,
				priceUpdatedAt: '2026-03-16T00:00:00.000Z',
				contractAddress: '0xA0b86991C6218B36C1D19D4a2E9eB0cE3606eB48'
			};

			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([mixedCaseToken]);

			const result = await nearIntentsSupportedTokens({ networkIds: [ETHEREUM_NETWORK_ID] });

			expect(result.has('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')).toBeTruthy();
			expect(result.has('0xA0b86991C6218B36C1D19D4a2E9eB0cE3606eB48')).toBeFalsy();
		});

		it('should use the network-qualified identifier for native BTC when filtering by BTC mainnet network', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({ networkIds: [BTC_MAINNET_NETWORK_ID] });

			expect(result).toEqual(
				new Set([nativeSwapTokenIdentifier({ networkId: BTC_MAINNET_NETWORK_ID, symbol: 'BTC' })])
			);
		});

		it('should not treat the btc blockchain as EVM when a contract address is present', async () => {
			const btcTokenWithAddress: NearIntentsToken = {
				assetId: 'nep141:btc-MixedCaseAddress.omft.near',
				decimals: 8,
				blockchain: 'btc',
				symbol: 'WBTC',
				price: 65000.0,
				priceUpdatedAt: '2026-03-16T00:00:00.000Z',
				contractAddress: 'MixedCaseAddress'
			};

			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue([btcTokenWithAddress]);

			const result = await nearIntentsSupportedTokens({ networkIds: [BTC_MAINNET_NETWORK_ID] });

			expect(result.has('MixedCaseAddress')).toBeTruthy();
			expect(result.has('mixedcaseaddress')).toBeFalsy();
		});

		it('should keep Solana contract addresses case-sensitive (Base58)', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);

			const result = await nearIntentsSupportedTokens({ networkIds: [SOLANA_MAINNET_NETWORK_ID] });

			expect(result.has('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBeTruthy();
			expect(result.has('epjfwdd5aufqssqem2qn1xzybapc8g4weggkzwytdt1v')).toBeFalsy();
		});
	});

	describe('fetchNearIntentsSwapLimit', () => {
		const ethToken: Erc20Token = {
			...mockValidErc20Token,
			network: ETHEREUM_NETWORK,
			address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
		};

		const arbToken: Erc20Token = {
			...mockValidErc20Token,
			network: ARBITRUM_MAINNET_NETWORK,
			address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831'
		};

		const fiatLimitRefusal = new SwapAmountTooLowError(
			'NEAR Intents quote failed: Temporary swap limits: minimum swap amount is $1,000',
			{ type: 'usd', value: 1000 }
		);

		const addressRefusal = new Error('NEAR Intents quote failed: recipient is not valid');

		beforeEach(() => {
			vi.clearAllMocks();
			clearNearIntentsTokensCache();
			clearNearIntentsSwapLimitCache();

			vi.mocked(nearIntentsApi.fetchNearIntentsTokens).mockResolvedValue(mockNearIntentsTokens);
		});

		it('should report the fiat limit a restricted pair is refused with', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(fiatLimitRefusal);

			const result = await fetchNearIntentsSwapLimit({
				sourceToken: ethToken,
				destinationToken: arbToken
			});

			expect(result).toBe(1000);
		});

		// One unit and placeholder addresses are enough because 1Click checks the limit before
		// it validates the addresses. If that ordering ever changes this probe goes blind, so
		// the request it sends is pinned here rather than left implicit.
		it('should probe with a dry one-unit quote and placeholder addresses', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(fiatLimitRefusal);

			await fetchNearIntentsSwapLimit({ sourceToken: ethToken, destinationToken: arbToken });

			expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					dry: true,
					amount: '1',
					swapType: 'EXACT_INPUT',
					recipient: expect.any(String),
					refundTo: expect.any(String)
				})
			);
		});

		it('should report no limit when the refusal is not about a fiat minimum', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(addressRefusal);

			const result = await fetchNearIntentsSwapLimit({
				sourceToken: ethToken,
				destinationToken: arbToken
			});

			expect(result).toBeUndefined();
		});

		it('should reuse a cached fiat limit instead of probing again', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(fiatLimitRefusal);

			await fetchNearIntentsSwapLimit({ sourceToken: ethToken, destinationToken: arbToken });
			const result = await fetchNearIntentsSwapLimit({
				sourceToken: ethToken,
				destinationToken: arbToken
			});

			expect(result).toBe(1000);
			expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledOnce();
		});

		// A non-fiat refusal proves the request got past the limit check, so neither chain is
		// restricted — which is what lets the cache converge instead of probing every pair.
		it('should not probe again once both chains are known unrestricted', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(addressRefusal);

			await fetchNearIntentsSwapLimit({ sourceToken: ethToken, destinationToken: arbToken });
			await fetchNearIntentsSwapLimit({ sourceToken: arbToken, destinationToken: ethToken });

			expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledOnce();
		});

		it('should not cache a verdict when the request never reached the API', async () => {
			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(
				new TypeError('Failed to fetch')
			);

			const first = await fetchNearIntentsSwapLimit({
				sourceToken: ethToken,
				destinationToken: arbToken
			});

			vi.mocked(nearIntentsApi.fetchNearIntentsQuote).mockRejectedValue(fiatLimitRefusal);

			const second = await fetchNearIntentsSwapLimit({
				sourceToken: ethToken,
				destinationToken: arbToken
			});

			expect(first).toBeUndefined();
			expect(second).toBe(1000);
			expect(nearIntentsApi.fetchNearIntentsQuote).toHaveBeenCalledTimes(2);
		});

		it('should report no limit for a pair NEAR Intents cannot route', async () => {
			const unroutable: Erc20Token = {
				...mockValidErc20Token,
				network: ETHEREUM_NETWORK,
				address: '0xnot-a-supported-asset'
			};

			const result = await fetchNearIntentsSwapLimit({
				sourceToken: unroutable,
				destinationToken: arbToken
			});

			expect(result).toBeUndefined();
			expect(nearIntentsApi.fetchNearIntentsQuote).not.toHaveBeenCalled();
		});
	});
});
