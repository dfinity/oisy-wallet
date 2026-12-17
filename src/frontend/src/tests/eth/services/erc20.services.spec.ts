import type { CustomToken } from '$declarations/backend/backend.did';
import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { POLYGON_AMOY_NETWORK } from '$env/networks/networks-evm/networks.evm.polygon.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { EURC_TOKEN } from '$env/tokens/tokens-erc20/tokens.eurc.env';
import { SEPOLIA_PEPE_TOKEN } from '$env/tokens/tokens-erc20/tokens.pepe.env';
import { EVM_ERC20_TOKENS } from '$env/tokens/tokens-evm/tokens.erc20.env';
import { ADDITIONAL_ERC20_TOKENS, ERC20_TWIN_TOKENS } from '$env/tokens/tokens.erc20.env';
import type { InfuraErc20Provider } from '$eth/providers/infura-erc20.providers';
import * as infuraProvidersModule from '$eth/providers/infura-erc20.providers';
import {
	loadCustomTokens,
	loadErc20Tokens,
	processCustomTokens
} from '$eth/services/erc20.services';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc20DefaultTokensStore } from '$eth/stores/erc20-default-tokens.store';
import type { Erc20Metadata } from '$eth/types/erc20';
import { listCustomTokens } from '$lib/api/backend.api';
import { TokenCategoryTagValue, TokenTagType } from '$lib/enums/token-tag';
import {
	acceptCustomTokensRefresh,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';
import * as toastsStore from '$lib/stores/toasts.store';
import { toastsError, toastsErrorNoTrace } from '$lib/stores/toasts.store';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockCustomTokensErc20 } from '$tests/mocks/custom-tokens.mock';
import { mockEthAddress, mockEthAddress2, mockEthAddress3 } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	acceptedCustomTokensRefresh,
	supersededCustomTokensRefresh
} from '$tests/utils/custom-tokens-refresh.test-utils';
import { toNullable } from '@dfinity/utils';
import * as idbKeyval from 'idb-keyval';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

vi.mock('$lib/api/backend.api', () => ({
	listCustomTokens: vi.fn()
}));

vi.mock('$eth/providers/infura-erc20.providers', () => ({
	InfuraErc20Provider: vi.fn(class {}),
	infuraErc20Providers: vi.fn()
}));

describe('erc20.services', () => {
	const mockMetadata1: Erc20Metadata = {
		name: 'Test Token',
		symbol: 'MetadataTTK',
		decimals: 3,
		icon: 'https://example.com/icon.png'
	};

	const mockMetadata2: Erc20Metadata = {
		name: 'Test Token 2',
		symbol: 'MetadataTTK2',
		decimals: 4
	};

	const expectedCustomTokens = [
		{
			certified: true,
			data: {
				standard: { code: 'erc20' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: 1n,
				allowExternalContentSource: undefined,
				enabled: true,
				network: ETHEREUM_NETWORK,
				address: mockEthAddress,
				decimals: mockMetadata1.decimals,
				name: mockMetadata1.name,
				symbol: mockMetadata1.symbol,
				icon: mockMetadata1.icon
			}
		},
		{
			certified: true,
			data: {
				standard: { code: 'erc20' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: 2n,
				allowExternalContentSource: true,
				enabled: true,
				network: BASE_NETWORK,
				address: mockEthAddress2.toUpperCase(),
				decimals: mockMetadata2.decimals,
				name: mockMetadata2.name,
				symbol: mockMetadata2.symbol,
				icon: `/icons/${BASE_NETWORK.id.description?.toLowerCase()}/${mockEthAddress2.toLowerCase()}.webp`
			}
		},
		{
			certified: true,
			data: {
				standard: { code: 'erc20' },
				category: 'custom',
				tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
				version: undefined,
				allowExternalContentSource: false,
				enabled: false,
				network: POLYGON_AMOY_NETWORK,
				address: mockEthAddress3,
				decimals: mockMetadata2.decimals,
				name: mockMetadata2.name,
				symbol: mockMetadata2.symbol,
				icon: `/icons/pol-amoy-testnet/${mockEthAddress3.toLowerCase()}.webp`
			}
		}
	];

	describe('loadErc20Tokens', () => {
		let infuraProvidersSpy: MockInstance;

		const mockMetadata = vi.fn();

		const mockMetadata1: Erc20Metadata = {
			name: 'Test Token',
			symbol: 'MetadataTTK',
			decimals: 3,
			icon: 'https://example.com/icon.png'
		};

		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsErrorNoTrace');
			vi.spyOn(toastsStore, 'toastsError');

			erc20DefaultTokensStore.reset();
			erc20CustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensErc20);

			mockMetadata.mockImplementation(({ address }) =>
				'Erc20' in mockCustomTokensErc20[0].token &&
				address === mockCustomTokensErc20[0].token.Erc20.token_address
					? mockMetadata1
					: mockMetadata2
			);

			infuraProvidersSpy = vi.spyOn(infuraProvidersModule, 'infuraErc20Providers');

			infuraProvidersSpy.mockReturnValue({
				metadata: mockMetadata
			} as unknown as InfuraErc20Provider);
		});

		it('should save the default tokens in the store', async () => {
			await loadErc20Tokens({ identity: mockIdentity });

			const tokens = get(erc20DefaultTokensStore);

			// metadata-only tokens are intentionally excluded from the visible store.
			[...ERC20_TWIN_TOKENS, ...EVM_ERC20_TOKENS, ...ADDITIONAL_ERC20_TOKENS]
				.filter(({ metadataOnly }) => !metadataOnly)
				.forEach((token) => {
					expect(tokens).toContainEqual(token);
				});
		});

		it('should save the custom tokens in the store', async () => {
			await loadErc20Tokens({ identity: mockIdentity });

			const tokens = get(erc20CustomTokensStore);

			const expected = expectedCustomTokens.map((token, index) => ({
				...token,
				data: {
					...token.data,
					id: (tokens ?? [])[index].data.id
				}
			}));

			expect(tokens).toStrictEqual(expected);
		});

		it('should not throw error if metadata throws', async () => {
			const mockError = new Error('Error loading metadata');
			vi.mocked(mockMetadata).mockRejectedValue(mockError);

			await expect(loadErc20Tokens({ identity: mockIdentity })).resolves.not.toThrow();
		});

		it('should not throw error if list custom tokens throws', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await expect(loadErc20Tokens({ identity: mockIdentity })).resolves.not.toThrow();
		});

		it('should reset both tokens stores on error', async () => {
			erc20DefaultTokensStore.add(SEPOLIA_PEPE_TOKEN);
			erc20CustomTokensStore.setAll([{ data: { ...EURC_TOKEN, enabled: true }, certified: false }]);

			vi.mocked(mockMetadata).mockRejectedValue(new Error('Error loading metadata'));

			await loadErc20Tokens({ identity: mockIdentity });

			expect(get(erc20DefaultTokensStore)).toBeUndefined();
			expect(get(erc20CustomTokensStore)).toStrictEqual([
				{ data: { ...EURC_TOKEN, enabled: true }, certified: false }
			]);
		});

		it('should display the toast on error', async () => {
			const mockError = new Error('Error loading metadata');
			vi.mocked(mockMetadata).mockRejectedValue(mockError);

			await loadErc20Tokens({ identity: mockIdentity });

			expect(toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.init.error.erc20_contracts },
				err: mockError
			});
		});
	});

	describe('loadCustomTokens', () => {
		let infuraProvidersSpy: MockInstance;

		const mockMetadata = vi.fn();

		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsErrorNoTrace');

			erc20CustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensErc20);

			mockMetadata.mockImplementation(({ address }) => {
				assert('Erc20' in mockCustomTokensErc20[0].token);

				return address === mockCustomTokensErc20[0].token.Erc20.token_address
					? mockMetadata1
					: mockMetadata2;
			});

			infuraProvidersSpy = vi.spyOn(infuraProvidersModule, 'infuraErc20Providers');

			infuraProvidersSpy.mockReturnValue({
				metadata: mockMetadata
			} as unknown as InfuraErc20Provider);
		});

		it('should load custom ERC20 tokens', async () => {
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
			expect(mockMetadata).toHaveBeenCalledTimes(mockCustomTokensErc20.length * 2);

			// query
			mockCustomTokensErc20.forEach(({ token }, index) => {
				assert('Erc20' in token);

				const {
					Erc20: { token_address }
				} = token;

				expect(infuraProvidersSpy).toHaveBeenNthCalledWith(
					index + 1,
					expectedCustomTokens[index].data.network.id
				);
				expect(mockMetadata).toHaveBeenNthCalledWith(index + 1, {
					address: token_address
				});
			});

			// update
			mockCustomTokensErc20.forEach(({ token }, index) => {
				assert('Erc20' in token);

				const {
					Erc20: { token_address }
				} = token;

				expect(infuraProvidersSpy).toHaveBeenNthCalledWith(
					index + 1 + mockCustomTokensErc20.length,
					expectedCustomTokens[index].data.network.id
				);
				expect(mockMetadata).toHaveBeenNthCalledWith(index + 1 + mockCustomTokensErc20.length, {
					address: token_address
				});
			});
		});

		it('should not query metadata for the tokens that are in the default list', async () => {
			const additionalCustomToken: CustomToken = {
				version: toNullable(),
				enabled: true,
				token: {
					Erc20: {
						chain_id: ETHEREUM_NETWORK.chainId,
						token_address: EURC_TOKEN.address
					}
				},
				section: toNullable(),
				allow_external_content_source: toNullable(),
				allowed_external_content_source_urls: toNullable()
			};
			assert('Erc20' in additionalCustomToken.token);

			vi.mocked(listCustomTokens).mockResolvedValue([
				...mockCustomTokensErc20,
				additionalCustomToken
			]);

			await loadCustomTokens({ identity: mockIdentity });

			expect(mockMetadata).not.toHaveBeenCalledWith({
				address: additionalCustomToken.token.Erc20.token_address
			});

			// query + update
			expect(mockMetadata).toHaveBeenCalledTimes(mockCustomTokensErc20.length * 2);

			// query
			mockCustomTokensErc20.forEach(({ token }, index) => {
				assert('Erc20' in token);

				const {
					Erc20: { token_address }
				} = token;

				expect(infuraProvidersSpy).toHaveBeenNthCalledWith(
					index + 1,
					expectedCustomTokens[index].data.network.id
				);
				expect(mockMetadata).toHaveBeenNthCalledWith(index + 1, {
					address: token_address
				});
			});

			// update
			mockCustomTokensErc20.forEach(({ token }, index) => {
				assert('Erc20' in token);

				const {
					Erc20: { token_address }
				} = token;

				expect(infuraProvidersSpy).toHaveBeenNthCalledWith(
					index + 1 + mockCustomTokensErc20.length,
					expectedCustomTokens[index].data.network.id
				);
				expect(mockMetadata).toHaveBeenNthCalledWith(index + 1 + mockCustomTokensErc20.length, {
					address: token_address
				});
			});
		});

		it('should save custom ERC20 tokens to store', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			const tokens = get(erc20CustomTokensStore);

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

		it('should use the static metadata for the custom tokens that are already among the default tokens', async () => {
			const additionalCustomToken: CustomToken = {
				version: toNullable(17n),
				enabled: true,
				token: {
					Erc20: {
						chain_id: ETHEREUM_NETWORK.chainId,
						token_address: EURC_TOKEN.address
					}
				},
				section: toNullable(),
				allow_external_content_source: toNullable(),
				allowed_external_content_source_urls: toNullable()
			};

			vi.mocked(listCustomTokens).mockResolvedValue([
				...mockCustomTokensErc20,
				additionalCustomToken
			]);

			await loadCustomTokens({ identity: mockIdentity });

			const tokens = get(erc20CustomTokensStore);

			const expected = [
				{
					certified: true,
					data: {
						...EURC_TOKEN,
						version: 17n,
						enabled: true
					}
				},
				...expectedCustomTokens.map((token, index) => ({
					...token,
					data: {
						...token.data,
						id: (tokens ?? [])[index + 1].data.id
					}
				}))
			];

			expect(tokens).toEqual(expected);
		});

		it('should reset token store on error', async () => {
			erc20CustomTokensStore.setAll([
				{ data: { ...SEPOLIA_PEPE_TOKEN, enabled: true }, certified: false }
			]);

			vi.mocked(listCustomTokens).mockRejectedValue(new Error('Error loading custom tokens'));

			await loadCustomTokens({ identity: mockIdentity });

			expect(get(erc20CustomTokensStore)).toBeNull();
		});

		it('should display the toast on error', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await loadCustomTokens({ identity: mockIdentity });

			expect(toastsError).toHaveBeenCalledOnce();
			expect(toastsError).toHaveBeenNthCalledWith(1, {
				msg: { text: en.init.error.erc20_custom_tokens },
				err: mockError
			});
		});

		it('should cache the custom tokens in IDB on update call', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			expect(idbKeyval.set).toHaveBeenCalledOnce();
			expect(idbKeyval.set).toHaveBeenNthCalledWith(
				1,
				mockIdentity.getPrincipal().toText(),
				mockCustomTokensErc20,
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
			erc20CustomTokensStore.resetAll();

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

			expect(get(erc20CustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh', async () => {
			await processCustomTokens({
				identity: mockIdentity,
				certified: false,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc20CustomTokensStore)).toBeNull();
		});

		it('should publish the kept response for the newest refresh', async () => {
			await processCustomTokens({ identity: mockIdentity, certified: false, tokens: [] });

			erc20CustomTokensStore.resetAll();

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc20CustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh instead of publishing the kept response', async () => {
			await processCustomTokens({ identity: mockIdentity, certified: false, tokens: [] });

			erc20CustomTokensStore.resetAll();

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc20CustomTokensStore)).toBeNull();
		});

		it('should reset the store and show the error when the newest refresh fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			erc20CustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(erc20CustomTokensStore)).toBeNull();
			expect(toastsError).toHaveBeenCalledOnce();
		});

		it('should leave the store and the error to a later refresh when it fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			erc20CustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				reuseQueryResponse: false,
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(erc20CustomTokensStore)).toEqual([]);
			expect(toastsError).not.toHaveBeenCalled();
		});

		it('should load anew and publish the certified list when it differs from the one of the kept response', async () => {
			const [{ address, network }] = ERC20_TWIN_TOKENS;

			const cachedToken: CustomToken = {
				token: { Erc20: { token_address: address, chain_id: network.chainId } },
				version: toNullable(1n),
				enabled: true,
				section: toNullable(),
				allow_external_content_source: toNullable(),
				allowed_external_content_source_urls: toNullable()
			};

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

			expect(get(erc20CustomTokensStore)).toEqual([
				{ certified: true, data: expect.objectContaining({ address, enabled: false }) }
			]);
		});

		describe('with a superseded run', () => {
			// Not a default token, so its metadata is loaded: a reused response loads none.
			const mockKeptList: CustomToken[] = [
				{
					token: { Erc20: { token_address: mockEthAddress, chain_id: ETHEREUM_NETWORK.chainId } },
					version: toNullable(1n),
					enabled: true,
					section: toNullable(),
					allow_external_content_source: toNullable(),
					allowed_external_content_source_urls: toNullable()
				}
			];
			const mockKeptMetadata = vi.fn<InfuraErc20Provider['metadata']>();

			let older: number;
			let newer: number;

			beforeEach(() => {
				older = startCustomTokensRefresh();
				newer = startCustomTokensRefresh();

				acceptCustomTokensRefresh(newer);

				mockKeptMetadata.mockResolvedValue({ name: 'Token', symbol: 'TKN', decimals: 18 });

				vi.spyOn(infuraProvidersModule, 'infuraErc20Providers').mockReturnValue(
					mock<InfuraErc20Provider>({ metadata: mockKeptMetadata })
				);
			});

			it('should keep the response of the newest refresh when a superseded run loads another list', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: mockKeptList,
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
					tokens: mockKeptList,
					refresh: newer
				});

				expect(mockKeptMetadata).not.toHaveBeenCalled();
			});

			it('should keep the response of the newest refresh when a superseded run fails', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: mockKeptList,
					refresh: newer
				});

				vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

				await processCustomTokens({ identity: mockIdentity, certified: false, refresh: older });

				mockKeptMetadata.mockClear();

				await processCustomTokens({
					identity: mockIdentity,
					certified: true,
					tokens: mockKeptList,
					refresh: newer
				});

				expect(mockKeptMetadata).not.toHaveBeenCalled();
			});
		});
	});
});
