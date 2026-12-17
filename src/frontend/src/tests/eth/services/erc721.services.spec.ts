import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { POLYGON_AMOY_NETWORK } from '$env/networks/networks-evm/networks.evm.polygon.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { SEPOLIA_PEPE_TOKEN } from '$env/tokens/tokens-erc20/tokens.pepe.env';
import type { AlchemyProvider } from '$eth/providers/alchemy.providers';
import * as alchemyProvidersModule from '$eth/providers/alchemy.providers';
import {
	loadCustomTokens,
	loadErc721Tokens,
	processCustomTokens
} from '$eth/services/erc721.services';
import { erc721CustomTokensStore } from '$eth/stores/erc721-custom-tokens.store';
import type { Erc721Metadata } from '$eth/types/erc721';
import { listCustomTokens } from '$lib/api/backend.api';
import {
	PLAUSIBLE_EVENTS,
	PLAUSIBLE_EVENT_CONTEXTS,
	PLAUSIBLE_EVENT_SUBCONTEXT_NFT
} from '$lib/enums/plausible';
import { TokenCategoryTagValue, TokenTagType } from '$lib/enums/token-tag';
import { trackEvent } from '$lib/services/analytics.services';
import {
	acceptCustomTokensRefresh,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';
import * as toastsStore from '$lib/stores/toasts.store';
import { toastsError } from '$lib/stores/toasts.store';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockCustomTokensErc721 } from '$tests/mocks/custom-tokens.mock';
import { mockEthAddress, mockEthAddress2, mockEthAddress3 } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	acceptedCustomTokensRefresh,
	supersededCustomTokensRefresh
} from '$tests/utils/custom-tokens-refresh.test-utils';
import * as idbKeyval from 'idb-keyval';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

vi.mock('$lib/api/backend.api', () => ({
	listCustomTokens: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn()
}));

describe('erc721.services', () => {
	const mockMetadata1: Erc721Metadata = {
		name: 'Test Token',
		symbol: 'MetadataTTK',
		decimals: 0,
		icon: 'https://example.com/icon.png'
	};

	const mockMetadata2: Erc721Metadata = {
		name: 'Test Token 2',
		symbol: 'MetadataTTK2',
		decimals: 0
	};

	const expectedCustomTokens = [
		{
			certified: true,
			data: {
				standard: { code: 'erc721' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: 1n,
				enabled: true,
				network: ETHEREUM_NETWORK,
				address: mockEthAddress,
				decimals: 0,
				name: mockMetadata1.name,
				symbol: mockMetadata1.symbol,
				icon: mockMetadata1.icon
			}
		},
		{
			certified: true,
			data: {
				standard: { code: 'erc721' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: 2n,
				enabled: true,
				network: BASE_NETWORK,
				address: mockEthAddress2.toUpperCase(),
				decimals: mockMetadata2.decimals,
				name: mockMetadata2.name,
				symbol: mockMetadata2.symbol
			}
		},
		{
			certified: true,
			data: {
				standard: { code: 'erc721' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: undefined,
				enabled: false,
				network: POLYGON_AMOY_NETWORK,
				address: mockEthAddress3,
				decimals: mockMetadata2.decimals,
				name: mockMetadata2.name,
				symbol: mockMetadata2.symbol
			}
		}
	];

	describe('loadErc721Tokens', () => {
		let alchemyProvidersSpy: MockInstance;

		const mockMetadata = vi.fn();

		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsErrorNoTrace');
			vi.spyOn(toastsStore, 'toastsError');

			erc721CustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensErc721);

			mockMetadata.mockImplementation((address) =>
				address === mockEthAddress ? mockMetadata1 : mockMetadata2
			);

			alchemyProvidersSpy = vi.spyOn(alchemyProvidersModule, 'alchemyProviders');

			alchemyProvidersSpy.mockReturnValue({
				getContractMetadata: mockMetadata
			} as unknown as AlchemyProvider);
		});

		it('should save the custom tokens in the store', async () => {
			await loadErc721Tokens({ identity: mockIdentity });

			const tokens = get(erc721CustomTokensStore);

			const expected = expectedCustomTokens.map((token, index) => ({
				...token,
				data: {
					...token.data,
					id: (tokens ?? [])[index].data.id
				}
			}));

			expect(tokens).toEqual(expected);
		});

		it('should not throw error if metadata throws', async () => {
			const mockError = new Error('Error loading metadata');
			vi.mocked(mockMetadata).mockRejectedValue(mockError);

			await expect(loadErc721Tokens({ identity: mockIdentity })).resolves.not.toThrow();

			expect(get(erc721CustomTokensStore)).toStrictEqual([]);

			// query + update
			expect(trackEvent).toHaveBeenCalledTimes(mockCustomTokensErc721.length * 2);

			mockCustomTokensErc721.forEach(({ token }, index) => {
				assert('Erc721' in token);

				const {
					Erc721: { token_address: address }
				} = token;

				const {
					network: { id: networkId }
				} = expectedCustomTokens[index].data;

				expect(trackEvent).toHaveBeenNthCalledWith(index + 1, {
					name: PLAUSIBLE_EVENTS.LOAD_CUSTOM_TOKENS,
					metadata: {
						event_context: PLAUSIBLE_EVENT_CONTEXTS.NFT,
						event_subcontext: PLAUSIBLE_EVENT_SUBCONTEXT_NFT.ERC721,
						token_address: address,
						token_network: `${networkId.description}`
					},
					warning: `Error loading metadata for custom ERC721 token ${address} on network ${networkId.description}. ${mockError}`
				});

				expect(trackEvent).toHaveBeenNthCalledWith(index + 1 + mockCustomTokensErc721.length, {
					name: PLAUSIBLE_EVENTS.LOAD_CUSTOM_TOKENS,
					metadata: {
						event_context: PLAUSIBLE_EVENT_CONTEXTS.NFT,
						event_subcontext: PLAUSIBLE_EVENT_SUBCONTEXT_NFT.ERC721,
						token_address: address,
						token_network: `${networkId.description}`
					},
					warning: `Error loading metadata for custom ERC721 token ${address} on network ${networkId.description}. ${mockError}`
				});
			});
		});

		it('should not throw error if list custom tokens throws', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await expect(loadErc721Tokens({ identity: mockIdentity })).resolves.not.toThrow();
		});
	});

	describe('loadCustomTokens', () => {
		let alchemyProvidersSpy: MockInstance;

		const mockMetadata = vi.fn();

		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsErrorNoTrace');

			erc721CustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensErc721);

			mockMetadata.mockImplementation((address) => {
				assert('Erc721' in mockCustomTokensErc721[0].token);

				return address === mockEthAddress ? mockMetadata1 : mockMetadata2;
			});

			alchemyProvidersSpy = vi.spyOn(alchemyProvidersModule, 'alchemyProviders');

			alchemyProvidersSpy.mockReturnValue({
				getContractMetadata: mockMetadata
			} as unknown as AlchemyProvider);
		});

		it('should load custom ERC721 tokens', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			// query + update
			expect(listCustomTokens).toHaveBeenCalledTimes(2);
			expect(listCustomTokens).toHaveBeenNthCalledWith(1, {
				identity: mockIdentity,
				nullishIdentityErrorMessage: en.auth.error.no_internet_identity
			});
			expect(listCustomTokens).toHaveBeenNthCalledWith(2, {
				identity: mockIdentity,
				nullishIdentityErrorMessage: en.auth.error.no_internet_identity
			});
		});

		it('should query metadata for the tokens that are not in the default list', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			// query + update
			expect(mockMetadata).toHaveBeenCalledTimes(mockCustomTokensErc721.length * 2);

			// query
			mockCustomTokensErc721.forEach(({ token }, index) => {
				assert('Erc721' in token);

				const {
					Erc721: { token_address }
				} = token;

				expect(alchemyProvidersSpy).toHaveBeenNthCalledWith(
					index + 1,
					expectedCustomTokens[index].data.network.id
				);
				expect(mockMetadata).toHaveBeenNthCalledWith(index + 1, token_address);
			});

			// update
			mockCustomTokensErc721.forEach(({ token }, index) => {
				assert('Erc721' in token);

				const {
					Erc721: { token_address }
				} = token;

				expect(alchemyProvidersSpy).toHaveBeenNthCalledWith(
					index + 1 + mockCustomTokensErc721.length,
					expectedCustomTokens[index].data.network.id
				);
				expect(mockMetadata).toHaveBeenNthCalledWith(
					index + 1 + mockCustomTokensErc721.length,
					token_address
				);
			});
		});

		it('should save custom ERC721 tokens to store', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			const tokens = get(erc721CustomTokensStore);

			expect(tokens).toEqual(
				expectedCustomTokens.map((token, index) => ({
					...token,
					data: {
						...token.data,
						id: (tokens ?? [])[index].data.id
					}
				}))
			);
		});

		it('should reset token store on error', async () => {
			erc721CustomTokensStore.setAll([
				{
					data: { ...SEPOLIA_PEPE_TOKEN, standard: { code: 'erc721' }, enabled: true },
					certified: false
				}
			]);

			vi.mocked(listCustomTokens).mockRejectedValue(new Error('Error loading custom tokens'));

			await loadCustomTokens({ identity: mockIdentity });

			expect(get(erc721CustomTokensStore)).toBeNull();
		});

		it('should display an error toast on error', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await loadCustomTokens({ identity: mockIdentity });

			expect(toastsError).toHaveBeenCalledOnce();
			expect(toastsError).toHaveBeenNthCalledWith(1, {
				msg: { text: en.init.error.erc721_custom_tokens },
				err: mockError
			});
		});

		it('should cache the custom tokens in IDB on update call', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			expect(idbKeyval.set).toHaveBeenCalledOnce();
			expect(idbKeyval.set).toHaveBeenNthCalledWith(
				1,
				mockIdentity.getPrincipal().toText(),
				mockCustomTokensErc721,
				expect.any(Object)
			);
		});

		it('should fetch the cached custom tokens in IDB on query call', async () => {
			await loadCustomTokens({ identity: mockIdentity, useCache: true });

			expect(idbKeyval.get).toHaveBeenCalledOnce();
			expect(idbKeyval.get).toHaveBeenNthCalledWith(
				1,
				mockIdentity.getPrincipal().toText(),
				expect.any(Object)
			);
		});
	});

	describe('processCustomTokens', () => {
		beforeEach(() => {
			erc721CustomTokensStore.resetAll();

			vi.clearAllMocks();

			vi.spyOn(toastsStore, 'toastsError');
		});

		it('should publish the tokens of the newest refresh', async () => {
			await processCustomTokens({
				identity: mockIdentity,
				certified: false,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc721CustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh', async () => {
			await processCustomTokens({
				identity: mockIdentity,
				certified: false,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc721CustomTokensStore)).toBeNull();
		});

		it('should publish the kept response for the newest refresh', async () => {
			await processCustomTokens({ identity: mockIdentity, certified: false, tokens: [] });

			erc721CustomTokensStore.resetAll();

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc721CustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh instead of publishing the kept response', async () => {
			await processCustomTokens({ identity: mockIdentity, certified: false, tokens: [] });

			erc721CustomTokensStore.resetAll();

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc721CustomTokensStore)).toBeNull();
		});

		it('should reset the store and show the error when the newest refresh fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			erc721CustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc721CustomTokensStore)).toBeNull();
			expect(toastsError).toHaveBeenCalledOnce();
		});

		it('should leave the store and the error to a later refresh when it fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			erc721CustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc721CustomTokensStore)).toEqual([]);
			expect(toastsError).not.toHaveBeenCalled();
		});

		it('should load anew and publish the certified list when it differs from the one of the kept response', async () => {
			vi.spyOn(alchemyProvidersModule, 'alchemyProviders').mockReturnValue(
				mock<AlchemyProvider>({
					getContractMetadata: vi
						.fn<AlchemyProvider['getContractMetadata']>()
						.mockResolvedValue(mockMetadata1)
				})
			);

			const [cachedToken] = mockCustomTokensErc721;

			await processCustomTokens({
				identity: mockIdentity,
				certified: false,
				tokens: [cachedToken]
			});

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [{ ...cachedToken, enabled: false }]
			});

			expect(get(erc721CustomTokensStore)).toEqual([
				{
					certified: true,
					data: expect.objectContaining({ address: mockEthAddress, enabled: false })
				}
			]);
		});

		describe('with a superseded run', () => {
			const mockKeptMetadata = vi.fn<AlchemyProvider['getContractMetadata']>();

			let older: number;
			let newer: number;

			beforeEach(() => {
				older = startCustomTokensRefresh();
				newer = startCustomTokensRefresh();

				acceptCustomTokensRefresh(newer);

				mockKeptMetadata.mockResolvedValue(mockMetadata1);

				vi.spyOn(alchemyProvidersModule, 'alchemyProviders').mockReturnValue(
					mock<AlchemyProvider>({ getContractMetadata: mockKeptMetadata })
				);
			});

			it('should keep the response of the newest refresh when a superseded run loads another list', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: [mockCustomTokensErc721[0]],
					refresh: newer
				});

				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: [],
					refresh: older
				});

				mockKeptMetadata.mockClear();

				await processCustomTokens({
					identity: mockIdentity,
					certified: true,
					tokens: [mockCustomTokensErc721[0]],
					refresh: newer
				});

				expect(mockKeptMetadata).not.toHaveBeenCalled();
			});

			it('should keep the response of the newest refresh when a superseded run fails', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: [mockCustomTokensErc721[0]],
					refresh: newer
				});

				vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

				await processCustomTokens({ identity: mockIdentity, certified: false, refresh: older });

				mockKeptMetadata.mockClear();

				await processCustomTokens({
					identity: mockIdentity,
					certified: true,
					tokens: [mockCustomTokensErc721[0]],
					refresh: newer
				});

				expect(mockKeptMetadata).not.toHaveBeenCalled();
			});
		});
	});
});
