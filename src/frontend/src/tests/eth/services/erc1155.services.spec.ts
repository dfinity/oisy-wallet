import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { POLYGON_AMOY_NETWORK } from '$env/networks/networks-evm/networks.evm.polygon.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import type { AlchemyProvider } from '$eth/providers/alchemy.providers';
import * as alchemyProvidersModule from '$eth/providers/alchemy.providers';
import { processCustomTokens } from '$eth/services/erc1155.services';
import { erc1155CustomTokensStore } from '$eth/stores/erc1155-custom-tokens.store';
import type { Erc1155Metadata } from '$eth/types/erc1155';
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
import { mockCustomTokensErc1155 } from '$tests/mocks/custom-tokens.mock';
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

describe('erc1155.services', () => {
	const mockMetadata1: Erc1155Metadata = {
		name: 'Test Token',
		symbol: 'MetadataTTK',
		decimals: 0
	};

	const mockMetadata2: Erc1155Metadata = {
		name: 'Test Token 2',
		symbol: 'MetadataTTK2',
		decimals: 0
	};

	const expectedCustomTokens = [
		{
			certified: true,
			data: {
				standard: { code: 'erc1155' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: 1n,
				enabled: true,
				network: ETHEREUM_NETWORK,
				address: mockEthAddress,
				decimals: 0,
				name: mockMetadata1.name,
				symbol: mockMetadata1.symbol
			}
		},
		{
			certified: true,
			data: {
				standard: { code: 'erc1155' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: 2n,
				enabled: true,
				network: BASE_NETWORK,
				address: mockEthAddress2.toUpperCase(),
				decimals: 0,
				name: mockMetadata2.name,
				symbol: mockMetadata2.symbol
			}
		},
		{
			certified: true,
			data: {
				standard: { code: 'erc1155' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: undefined,
				enabled: false,
				network: POLYGON_AMOY_NETWORK,
				address: mockEthAddress3,
				decimals: 0,
				name: mockMetadata2.name,
				symbol: mockMetadata2.symbol
			}
		}
	];

	describe('processCustomTokens token mapping', () => {
		let alchemyProvidersSpy: MockInstance;

		const mockMetadata = vi.fn();

		const processTokens = (): Promise<void> =>
			processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				tokens: mockCustomTokensErc1155
			});

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(toastsStore, 'toastsError');

			erc1155CustomTokensStore.resetAll();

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

			expect(mockMetadata).toHaveBeenCalledTimes(mockCustomTokensErc1155.length);

			mockCustomTokensErc1155.forEach(({ token }, index) => {
				assert('Erc1155' in token);

				const {
					Erc1155: { token_address }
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

			const tokens = get(erc1155CustomTokensStore);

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

			expect(get(erc1155CustomTokensStore)).toStrictEqual([]);

			expect(trackEvent).toHaveBeenCalledTimes(mockCustomTokensErc1155.length);

			mockCustomTokensErc1155.forEach(({ token }, index) => {
				assert('Erc1155' in token);

				const {
					Erc1155: { token_address: address }
				} = token;

				const {
					network: { id: networkId }
				} = expectedCustomTokens[index].data;

				expect(trackEvent).toHaveBeenNthCalledWith(index + 1, {
					name: PLAUSIBLE_EVENTS.LOAD_CUSTOM_TOKENS,
					metadata: {
						event_context: PLAUSIBLE_EVENT_CONTEXTS.NFT,
						event_subcontext: PLAUSIBLE_EVENT_SUBCONTEXT_NFT.ERC1155,
						token_address: address,
						token_network: `${networkId.description}`
					},
					warning: `Error loading metadata for custom ERC1155 token ${address} on network ${networkId.description}. ${mockError}`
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
				msg: { text: en.init.error.erc1155_custom_tokens },
				err: mockError
			});
		});
	});

	describe('processCustomTokens', () => {
		beforeEach(() => {
			erc1155CustomTokensStore.resetAll();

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

			expect(get(erc1155CustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh', async () => {
			await processCustomTokens({
				identity: mockIdentity,
				certified: false,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc1155CustomTokensStore)).toBeNull();
		});

		it('should publish the kept response for the newest refresh', async () => {
			await processCustomTokens({ identity: mockIdentity, certified: false, tokens: [] });

			erc1155CustomTokensStore.resetAll();

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc1155CustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh instead of publishing the kept response', async () => {
			await processCustomTokens({ identity: mockIdentity, certified: false, tokens: [] });

			erc1155CustomTokensStore.resetAll();

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc1155CustomTokensStore)).toBeNull();
		});

		it('should reset the store and show the error when the newest refresh fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			erc1155CustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc1155CustomTokensStore)).toBeNull();
			expect(toastsError).toHaveBeenCalledOnce();
		});

		it('should leave the store and the error to a later refresh when it fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			erc1155CustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc1155CustomTokensStore)).toEqual([]);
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

			const [cachedToken] = mockCustomTokensErc1155;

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

			expect(get(erc1155CustomTokensStore)).toEqual([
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
					tokens: [mockCustomTokensErc1155[0]],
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
					tokens: [mockCustomTokensErc1155[0]],
					refresh: newer
				});

				expect(mockKeptMetadata).not.toHaveBeenCalled();
			});

			it('should keep the response of the newest refresh when a superseded run fails', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: [mockCustomTokensErc1155[0]],
					refresh: newer
				});

				vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

				await processCustomTokens({ identity: mockIdentity, certified: false, refresh: older });

				mockKeptMetadata.mockClear();

				await processCustomTokens({
					identity: mockIdentity,
					certified: true,
					tokens: [mockCustomTokensErc1155[0]],
					refresh: newer
				});

				expect(mockKeptMetadata).not.toHaveBeenCalled();
			});
		});
	});
});
