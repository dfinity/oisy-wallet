import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { POLYGON_AMOY_NETWORK } from '$env/networks/networks-evm/networks.evm.polygon.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import type { AlchemyProvider } from '$eth/providers/alchemy.providers';
import * as alchemyProvidersModule from '$eth/providers/alchemy.providers';
import type { InfuraErc721Provider } from '$eth/providers/infura-erc721.providers';
import * as infuraErc721ProvidersModule from '$eth/providers/infura-erc721.providers';
import { isErc721Approval, processCustomTokens } from '$eth/services/erc721.services';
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
import { mockCustomTokensErc721 } from '$tests/mocks/custom-tokens.mock';
import { mockEthAddress, mockEthAddress2, mockEthAddress3 } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	acceptedCustomTokensRefresh,
	supersededCustomTokensRefresh
} from '$tests/utils/custom-tokens-refresh.test-utils';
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

	describe('isErc721Approval', () => {
		const mockIsInterfaceErc721 = vi.fn();
		const mockHasOwner = vi.fn();

		const params = {
			networkId: BASE_NETWORK.id,
			address: mockEthAddress3,
			tokenId: 1n
		};

		beforeEach(() => {
			vi.clearAllMocks();

			mockIsInterfaceErc721.mockResolvedValue(false);
			mockHasOwner.mockResolvedValue(false);

			vi.spyOn(infuraErc721ProvidersModule, 'infuraErc721Providers').mockReturnValue({
				isInterfaceErc721: mockIsInterfaceErc721,
				hasOwner: mockHasOwner
			} as unknown as InfuraErc721Provider);
		});

		it('should ask the contract of the network', async () => {
			await isErc721Approval(params);

			expect(infuraErc721ProvidersModule.infuraErc721Providers).toHaveBeenCalledWith(
				BASE_NETWORK.id
			);
			expect(mockIsInterfaceErc721).toHaveBeenCalledExactlyOnceWith({ address: mockEthAddress3 });
			expect(mockHasOwner).toHaveBeenCalledExactlyOnceWith({
				address: mockEthAddress3,
				tokenId: 1n
			});
		});

		it('should not count a token whose contract is no ERC-721 and names no owner', async () => {
			await expect(isErc721Approval(params)).resolves.toBeFalsy();
		});

		it('should count a contract that states it is an ERC-721', async () => {
			mockIsInterfaceErc721.mockResolvedValue(true);

			await expect(isErc721Approval(params)).resolves.toBeTruthy();
		});

		// A contract that is both a token and an NFT collection need not state either through ERC-165.
		it('should count a contract that names an owner for the token ID', async () => {
			mockHasOwner.mockResolvedValue(true);

			await expect(isErc721Approval(params)).resolves.toBeTruthy();
		});

		it('should reject when the owner could not be read', async () => {
			mockHasOwner.mockRejectedValue(new Error('timeout'));

			await expect(isErc721Approval(params)).rejects.toThrow('timeout');
		});
	});

	describe('processCustomTokens token mapping', () => {
		let alchemyProvidersSpy: MockInstance;

		const mockMetadata = vi.fn();

		const processTokens = (): Promise<void> =>
			processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				tokens: mockCustomTokensErc721
			});

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(toastsStore, 'toastsError');

			erc721CustomTokensStore.resetAll();

			mockMetadata.mockImplementation((address) =>
				address === mockEthAddress ? mockMetadata1 : mockMetadata2
			);

			alchemyProvidersSpy = vi.spyOn(alchemyProvidersModule, 'alchemyProviders');

			alchemyProvidersSpy.mockReturnValue({
				getContractMetadata: mockMetadata
			} as unknown as AlchemyProvider);
		});

		it('should query the metadata of each token', async () => {
			await processTokens();

			expect(mockMetadata).toHaveBeenCalledTimes(mockCustomTokensErc721.length);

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
		});

		it('should save the tokens to the store', async () => {
			await processTokens();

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

		it('should track the error and skip the token if metadata throws', async () => {
			const mockError = new Error('Error loading metadata');
			vi.mocked(mockMetadata).mockRejectedValue(mockError);

			await expect(processTokens()).resolves.not.toThrow();

			expect(get(erc721CustomTokensStore)).toStrictEqual([]);

			expect(trackEvent).toHaveBeenCalledTimes(mockCustomTokensErc721.length);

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
			});
		});

		it('should display an error toast if loading the tokens fails', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValueOnce(mockError);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false
			});

			expect(toastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.init.error.erc721_custom_tokens },
				err: mockError
			});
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
