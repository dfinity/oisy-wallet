import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import {
	ETHEREUM_TOKEN,
	ETHEREUM_TOKEN_ID,
	SEPOLIA_TOKEN,
	SEPOLIA_TOKEN_ID
} from '$env/tokens/tokens.eth.env';
import * as infuraErc20ProvidersLib from '$eth/providers/infura-erc20.providers';
import { infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import * as infuraProvidersLib from '$eth/providers/infura.providers';
import { infuraProviders } from '$eth/providers/infura.providers';
import { loadErc20ScaledUiAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import {
	loadErc20Balances,
	loadEthBalances,
	readEthBalance,
	reloadEthereumBalance,
	restateErc20Balances
} from '$eth/services/eth-balance.services';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import type { Erc20Token } from '$eth/types/erc20';
import { TRACK_COUNT_ETH_LOADING_BALANCE_ERROR } from '$lib/constants/analytics.constants';
import { trackEvent } from '$lib/services/analytics.services';
import { ethAddressStore } from '$lib/stores/address.store';
import { balancesStore } from '$lib/stores/balances.store';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { createMockErc20Tokens, mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { assertNonNullish } from '@dfinity/utils';
import { Contract } from 'ethers/contract';
import { InfuraProvider as InfuraProviderLib } from 'ethers/providers';
import { get } from 'svelte/store';

// `JsonRpcProvider` and `Network` are needed even though this suite only exercises Infura
// chains: the registry is built eagerly over every supported network, and the ones Infura does
// not host take the fallback transport. Both share one implementation, as the shared setup mock
// does — nothing here tells the two apart.
vi.mock('ethers/providers', () => {
	const provider = vi.fn();
	provider.prototype.getBalance = vi.fn();
	return { InfuraProvider: provider, JsonRpcProvider: provider, Network: vi.fn() };
});

vi.mock('ethers/contract', () => {
	const contract = vi.fn();
	contract.prototype.balaceOf = vi.fn();
	return { Contract: contract };
});

vi.mock('$eth/services/erc20-scaled-ui-amount.services', () => ({
	loadErc20ScaledUiAmount: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn()
}));

describe('eth-balance.services', () => {
	describe('loadEthBalances', () => {
		const mockTokens = [ETHEREUM_TOKEN, SEPOLIA_TOKEN];

		const mockBalance = 123n;

		const mockError = new Error('Error loading ETH balance');

		const mockGetBalance = vi.fn();
		const mockProvider = vi.mocked(InfuraProviderLib);

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(infuraProvidersLib, 'infuraProviders');

			mockProvider.prototype.getBalance = mockGetBalance;
			mockGetBalance.mockResolvedValue(mockBalance);

			ethAddressStore.set({ data: mockEthAddress, certified: false });
		});

		it('should handle a nullish ETH address', async () => {
			ethAddressStore.reset();

			const result = await loadEthBalances(mockTokens);

			expect(result).toEqual({ success: false });
		});

		it('should call the balance provider', async () => {
			const result = await loadEthBalances(mockTokens);

			expect(result).toEqual({ success: true });

			expect(infuraProviders).toHaveBeenCalledTimes(mockTokens.length);
			expect(mockGetBalance).toHaveBeenCalledTimes(mockTokens.length);

			mockTokens.forEach((token, index) => {
				expect(infuraProviders).toHaveBeenNthCalledWith(index + 1, token.network.id);
				expect(mockGetBalance).toHaveBeenNthCalledWith(index + 1, mockEthAddress);
			});
		});

		it('should save the token balance', async () => {
			const result = await loadEthBalances(mockTokens);

			expect(result).toEqual({ success: true });

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			mockTokens.forEach(({ id }) => {
				expect(get(balancesStore)?.[id]).toEqual({ certified: false, data: mockBalance });
			});
		});

		it('should handle errors when loading ETH balances for a single token', async () => {
			mockGetBalance.mockRejectedValueOnce(mockError);

			const result = await loadEthBalances(mockTokens);

			expect(result).toEqual({ success: false });

			expect(trackEvent).toHaveBeenCalledOnce();
			expect(trackEvent).toHaveBeenNthCalledWith(1, {
				name: TRACK_COUNT_ETH_LOADING_BALANCE_ERROR,
				metadata: {
					tokenId: ETHEREUM_TOKEN_ID.description,
					networkId: ETHEREUM_NETWORK_ID.description,
					error: mockError.toString()
				},
				warning: `${replacePlaceholders(en.init.error.loading_balance, {
					$symbol: `${ETHEREUM_TOKEN_ID.description}`,
					$network: `${ETHEREUM_NETWORK_ID.description}`
				})} ${mockError.toString()}`
			});

			// Required for the type interpreter
			assertNonNullish(ETHEREUM_TOKEN_ID.description);
			assertNonNullish(ETHEREUM_NETWORK_ID.description);

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			expect(get(balancesStore)?.[ETHEREUM_TOKEN_ID]).toEqual(null);
			expect(get(balancesStore)?.[SEPOLIA_TOKEN_ID]).toEqual({
				certified: false,
				data: mockBalance
			});
		});

		it('should handle errors when loading ETH balances for all tokens', async () => {
			mockGetBalance.mockRejectedValue(mockError);

			const result = await loadEthBalances(mockTokens);

			expect(result).toEqual({ success: false });

			expect(trackEvent).toHaveBeenCalledTimes(mockTokens.length);

			mockTokens.forEach(({ id: tokenId, network: { id: networkId } }, index) => {
				expect(trackEvent).toHaveBeenNthCalledWith(index + 1, {
					name: TRACK_COUNT_ETH_LOADING_BALANCE_ERROR,
					metadata: {
						tokenId: tokenId.description,
						networkId: networkId.description,
						error: mockError.toString()
					},
					warning: `${replacePlaceholders(en.init.error.loading_balance, {
						$symbol: `${tokenId.description}`,
						$network: `${networkId.description}`
					})} ${mockError.toString()}`
				});
			});

			mockTokens.forEach(({ id }) => {
				expect(get(balancesStore)?.[id]).toEqual(null);
			});
		});
	});

	describe('loadErc20Balances', () => {
		const mockErc20DefaultTokens: Erc20Token[] = createMockErc20Tokens({
			n: 3,
			networkEnv: 'testnet'
		});

		const mockParams = {
			address: mockEthAddress,
			tokens: mockErc20DefaultTokens
		};

		const mockBalance = 123n;

		const mockError = new Error('Error loading ETH balance');

		const mockGetBalance = vi.fn();
		const mockContract = vi.mocked(Contract);

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(infuraErc20ProvidersLib, 'infuraErc20Providers');

			mockContract.prototype.balanceOf =
				mockGetBalance as unknown as typeof mockContract.prototype.balanceOf;
			mockGetBalance.mockResolvedValue(mockBalance);

			ethAddressStore.reset();
		});

		it('should handle a nullish ETH address (both input and store)', async () => {
			const result = await loadErc20Balances({ ...mockParams, address: null });

			expect(result).toEqual({ success: false });
		});

		it('should use the ETH address store if the input address is nullish', async () => {
			ethAddressStore.set({ data: mockEthAddress, certified: false });

			const result = await loadErc20Balances({ ...mockParams, address: null });

			expect(result).toEqual({ success: true });
		});

		it('should call the balance provider', async () => {
			const result = await loadErc20Balances(mockParams);

			expect(result).toEqual({ success: true });

			expect(infuraErc20Providers).toHaveBeenCalledTimes(mockErc20DefaultTokens.length);
			expect(mockGetBalance).toHaveBeenCalledTimes(mockErc20DefaultTokens.length);

			mockErc20DefaultTokens.forEach((token, index) => {
				expect(infuraErc20Providers).toHaveBeenNthCalledWith(index + 1, token.network.id);
				expect(mockGetBalance).toHaveBeenNthCalledWith(index + 1, mockEthAddress);
			});
		});

		it('should save the token balance', async () => {
			const result = await loadErc20Balances(mockParams);

			expect(result).toEqual({ success: true });

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			mockErc20DefaultTokens.forEach(({ id }) => {
				expect(get(balancesStore)?.[id]).toEqual({ certified: false, data: mockBalance });
			});
		});

		it('should handle errors when loading ERC20 balances for a single token', async () => {
			mockGetBalance.mockRejectedValueOnce(mockError);

			const result = await loadErc20Balances(mockParams);

			expect(result).toEqual({ success: false });

			expect(trackEvent).toHaveBeenCalledOnce();
			expect(trackEvent).toHaveBeenNthCalledWith(1, {
				name: TRACK_COUNT_ETH_LOADING_BALANCE_ERROR,
				metadata: {
					tokenId: mockErc20DefaultTokens[0].id.description,
					networkId: mockErc20DefaultTokens[0].network.id.description,
					error: mockError.toString()
				},
				warning: `${replacePlaceholders(en.init.error.loading_balance, {
					$symbol: mockErc20DefaultTokens[0].symbol,
					$network: mockErc20DefaultTokens[0].network.name
				})} ${mockError.toString()}`
			});

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			expect(get(balancesStore)?.[mockErc20DefaultTokens[0].id]).toEqual(null);

			mockErc20DefaultTokens.slice(1).forEach(({ id }) => {
				expect(get(balancesStore)?.[id]).toEqual({ certified: false, data: mockBalance });
			});
		});

		it('should handle errors when loading ERC20 balances for all tokens', async () => {
			mockGetBalance.mockRejectedValue(mockError);

			const result = await loadErc20Balances(mockParams);

			expect(result).toEqual({ success: false });

			expect(trackEvent).toHaveBeenCalledTimes(mockErc20DefaultTokens.length);

			mockErc20DefaultTokens.forEach(
				(
					{ id: tokenId, symbol: tokenSymbol, network: { id: networkId, name: networkName } },
					index
				) => {
					expect(trackEvent).toHaveBeenNthCalledWith(index + 1, {
						name: TRACK_COUNT_ETH_LOADING_BALANCE_ERROR,
						metadata: {
							tokenId: tokenId.description,
							networkId: networkId.description,
							error: mockError.toString()
						},
						warning: `${replacePlaceholders(en.init.error.loading_balance, {
							$symbol: tokenSymbol,
							$network: networkName
						})} ${mockError.toString()}`
					});
				}
			);

			mockErc20DefaultTokens.forEach(({ id }) => {
				expect(get(balancesStore)?.[id]).toEqual(null);
			});
		});

		describe('a token with a scaled UI amount', () => {
			const [scaledToken] = mockErc20DefaultTokens;

			const fourfold = 4_000_000_000_000_000_000n;

			const nextFrame = () =>
				new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			beforeEach(() => {
				erc20ScaledUiAmountStore.reset();

				// As the service does: the store keeps what it reads.
				vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
					const multiplier = token.id === scaledToken.id ? fourfold : null;

					erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier });

					return Promise.resolve(multiplier ?? undefined);
				});
			});

			afterEach(() => {
				vi.mocked(loadErc20ScaledUiAmount).mockReset();
			});

			it('should store its balance in its scaled terms, every other one as read', async () => {
				const result = await loadErc20Balances(mockParams);

				expect(result).toEqual({ success: true });

				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

				expect(get(balancesStore)?.[scaledToken.id]).toEqual({
					certified: false,
					data: mockBalance * 4n
				});

				mockErc20DefaultTokens.slice(1).forEach(({ id }) => {
					expect(get(balancesStore)?.[id]).toEqual({ certified: false, data: mockBalance });
				});
			});

			it('should read the multiplier again with every balance', async () => {
				await loadErc20Balances(mockParams);

				mockErc20DefaultTokens.forEach((token) => {
					expect(loadErc20ScaledUiAmount).toHaveBeenCalledWith({ token, maxAgeMillis: 0 });
				});
			});

			it('should not store a balance whose multiplier cannot be read', async () => {
				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

				const result = await loadErc20Balances(mockParams);

				expect(result).toEqual({ success: false });

				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

				mockErc20DefaultTokens.forEach(({ id }) => {
					expect(get(balancesStore)?.[id]).toEqual(null);
				});
			});

			it('should state its balance with the multiplier the store holds when it is written', async () => {
				vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
					if (token.id !== scaledToken.id) {
						erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: null });

						return Promise.resolve(undefined);
					}

					erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: fourfold });

					// A read for a send lands with a newer multiplier while the balance is read.
					erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: 2n * fourfold });

					return Promise.resolve(fourfold);
				});

				await loadErc20Balances(mockParams);

				await nextFrame();

				expect(get(balancesStore)?.[scaledToken.id]).toEqual({
					certified: false,
					data: mockBalance * 8n
				});
			});

			it('should state a loaded balance again from its raw one when its multiplier changes', async () => {
				await loadErc20Balances(mockParams);

				erc20ScaledUiAmountStore.set({ tokenId: scaledToken.id, multiplier: 2n * fourfold });

				restateErc20Balances();

				await nextFrame();

				expect(get(balancesStore)?.[scaledToken.id]).toEqual({
					certified: false,
					data: mockBalance * 8n
				});

				mockErc20DefaultTokens.slice(1).forEach(({ id }) => {
					expect(get(balancesStore)?.[id]).toEqual({ certified: false, data: mockBalance });
				});
			});

			it('should not state a balance again whose last load failed', async () => {
				await loadErc20Balances(mockParams);

				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

				await loadErc20Balances(mockParams);

				erc20ScaledUiAmountStore.set({ tokenId: scaledToken.id, multiplier: 2n * fourfold });

				restateErc20Balances();

				await nextFrame();

				expect(get(balancesStore)?.[scaledToken.id]).toEqual(null);
			});
		});
	});

	describe('reloadEthereumBalance', () => {
		const mockBalance = 123n;

		const mockGetBalance = vi.fn();
		const mockProvider = vi.mocked(InfuraProviderLib);
		const mockContract = vi.mocked(Contract);

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(infuraProvidersLib, 'infuraProviders');
			vi.spyOn(infuraErc20ProvidersLib, 'infuraErc20Providers');

			mockProvider.prototype.getBalance = mockGetBalance;
			mockContract.prototype.balanceOf =
				mockGetBalance as unknown as typeof mockContract.prototype.balanceOf;
			mockGetBalance.mockResolvedValue(mockBalance);

			ethAddressStore.set({ data: mockEthAddress, certified: false });
		});

		it('should load balance for a native Ethereum token', async () => {
			const result = await reloadEthereumBalance(ETHEREUM_TOKEN);

			expect(result).toEqual({ success: true });

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			expect(get(balancesStore)?.[ETHEREUM_TOKEN_ID]).toEqual({
				certified: false,
				data: mockBalance
			});

			expect(infuraProviders).toHaveBeenCalledOnce();
			expect(infuraProviders).toHaveBeenNthCalledWith(1, ETHEREUM_NETWORK_ID);

			expect(mockGetBalance).toHaveBeenCalledOnce();
			expect(mockGetBalance).toHaveBeenNthCalledWith(1, mockEthAddress);
		});

		it('hands the native balance back before the store has it', async () => {
			// A caller capping an amount right after the read cannot wait for the frame `batchSet`
			// defers the store write to, so the value it needs has to come from the read itself.
			const staleSample = { data: mockBalance + 1_000n, certified: false };

			balancesStore.set({ id: ETHEREUM_TOKEN_ID, data: staleSample });

			const balance = await readEthBalance({
				networkId: ETHEREUM_NETWORK_ID,
				tokenId: ETHEREUM_TOKEN_ID
			});

			expect(balance).toBe(mockBalance);

			expect(get(balancesStore)?.[ETHEREUM_TOKEN_ID]).toEqual(staleSample);

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			expect(get(balancesStore)?.[ETHEREUM_TOKEN_ID]).toEqual({
				certified: false,
				data: mockBalance
			});
		});

		it('hands back nothing when the read fails', async () => {
			mockGetBalance.mockRejectedValueOnce(new Error('rpc down'));

			await expect(
				readEthBalance({ networkId: ETHEREUM_NETWORK_ID, tokenId: ETHEREUM_TOKEN_ID })
			).resolves.toBeUndefined();
		});

		it('should load balance for a non-native Ethereum token', async () => {
			const result = await reloadEthereumBalance(mockValidErc20Token);

			expect(result).toEqual({ success: true });

			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			expect(get(balancesStore)?.[mockValidErc20Token.id]).toEqual({
				certified: false,
				data: mockBalance
			});

			expect(infuraErc20Providers).toHaveBeenCalledOnce();
			expect(infuraErc20Providers).toHaveBeenNthCalledWith(1, mockValidErc20Token.network.id);

			expect(mockGetBalance).toHaveBeenCalledOnce();
			expect(mockGetBalance).toHaveBeenNthCalledWith(1, mockEthAddress);
		});
	});
});
