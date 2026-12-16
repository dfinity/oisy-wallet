import type { CustomToken } from '$declarations/backend/backend.did';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import { IC_PUNKS_BUILTIN_TOKENS } from '$env/tokens/tokens-icpunks/tokens.icpunks.env';
import { collectionMetadata } from '$icp/api/icpunks.api';
import {
	loadCustomTokens,
	loadIcPunksTokens,
	processCustomTokens
} from '$icp/services/icpunks.services';
import { icPunksCustomTokensStore } from '$icp/stores/icpunks-custom-tokens.store';
import { icPunksDefaultTokensStore } from '$icp/stores/icpunks-default-tokens.store';
import { listCustomTokens } from '$lib/api/backend.api';
import { TokenCategoryTagValue, TokenTagType } from '$lib/enums/token-tag';
import * as toastsStore from '$lib/stores/toasts.store';
import { toastsError } from '$lib/stores/toasts.store';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockCustomTokensIcPunks } from '$tests/mocks/custom-tokens.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import {
	acceptedCustomTokensRefresh,
	supersededCustomTokensRefresh
} from '$tests/utils/custom-tokens-refresh.test-utils';
import { toNullable } from '@dfinity/utils';
import type { Principal } from '@icp-sdk/core/principal';
import * as idbKeyval from 'idb-keyval';
import { get } from 'svelte/store';

vi.mock('$lib/api/backend.api', () => ({
	listCustomTokens: vi.fn()
}));

vi.mock('$icp/api/icpunks.api', () => ({
	collectionMetadata: vi.fn()
}));

describe('icpunks.services', () => {
	const expectedCustomTokens = [
		{
			certified: true,
			data: {
				version: 1n,
				enabled: true,
				...IC_PUNKS_BUILTIN_TOKENS[0]
			}
		}
	];

	// Not a built-in collection, so its metadata is fetched.
	const [mockBuiltInIcPunksToken] = mockCustomTokensIcPunks;
	const mockFetchedIcPunksToken: CustomToken = {
		...mockBuiltInIcPunksToken,
		token: { IcPunks: { canister_id: mockPrincipal } }
	};

	describe('loadIcPunksTokens', () => {
		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsError');

			icPunksDefaultTokensStore.reset();
			icPunksCustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensIcPunks);
		});

		it('should save the default tokens in the store', async () => {
			await loadIcPunksTokens({ identity: mockIdentity });

			const tokens = get(icPunksDefaultTokensStore);

			IC_PUNKS_BUILTIN_TOKENS.forEach((token, index) => {
				expect(tokens).toContainEqual({
					...token,
					id: (tokens ?? [])[index].id
				});
			});
		});

		it('should save the custom tokens in the store', async () => {
			await loadIcPunksTokens({ identity: mockIdentity });

			const tokens = get(icPunksCustomTokensStore);

			const expected = expectedCustomTokens.map((token, index) => ({
				...token,
				data: {
					...token.data,
					id: (tokens ?? [])[index].data.id
				}
			}));

			expect(tokens).toEqual(expected);
		});

		it('should not throw error if list custom tokens throws', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await expect(loadIcPunksTokens({ identity: mockIdentity })).resolves.not.toThrow();
		});
	});

	describe('loadCustomTokens', () => {
		const mockFetchedMetadata = {
			symbol: 'MOCK',
			name: 'Mock Collection',
			description: 'Mock Description',
			icon: 'https://example.com/icon.png'
		};

		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsError');

			icPunksCustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensIcPunks);

			vi.mocked(collectionMetadata).mockResolvedValue(mockFetchedMetadata);
		});

		it('should load custom ICPunks tokens', async () => {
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

		it('should save custom ICPunks tokens to store', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			const tokens = get(icPunksCustomTokensStore);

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

		it('should use the collection metadata method when the token is not mapped already', async () => {
			const mockCanisterId = 'mock-canister-id-that-is-not-built-in';

			const customTokens: CustomToken[] = [
				{
					version: toNullable(1n),
					enabled: true,
					token: {
						IcPunks: {
							canister_id: mockCanisterId as unknown as Principal
						}
					},
					section: toNullable(),
					allow_external_content_source: toNullable(),
					allowed_external_content_source_urls: toNullable()
				}
			];

			vi.mocked(listCustomTokens).mockResolvedValue(customTokens);

			await loadCustomTokens({ identity: mockIdentity });

			const tokens = get(icPunksCustomTokensStore);

			expect(tokens).toEqual([
				{
					certified: true,
					data: {
						id: (tokens ?? [])[0].data.id,
						version: 1n,
						enabled: true,
						standard: { code: 'icpunks' },
						category: 'custom',
						tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
						canisterId: mockCanisterId,
						symbol: mockFetchedMetadata.symbol,
						name: mockFetchedMetadata.name,
						description: mockFetchedMetadata.description,
						icon: mockFetchedMetadata.icon,
						decimals: 0,
						network: ICP_NETWORK
					}
				}
			]);

			expect(collectionMetadata).toHaveBeenCalledTimes(2);
			expect(collectionMetadata).toHaveBeenNthCalledWith(1, {
				canisterId: mockCanisterId,
				identity: mockIdentity,
				certified: false
			});
			expect(collectionMetadata).toHaveBeenNthCalledWith(2, {
				canisterId: mockCanisterId,
				identity: mockIdentity,
				certified: true
			});
		});

		it('should reset token store on error', async () => {
			icPunksCustomTokensStore.setAll([
				{
					data: {
						...IC_PUNKS_BUILTIN_TOKENS[0],
						id: parseTokenId('mockToken'),
						standard: { code: 'icpunks' },
						enabled: true
					},
					certified: false
				}
			]);

			vi.mocked(listCustomTokens).mockRejectedValue(new Error('Error loading custom tokens'));

			await loadCustomTokens({ identity: mockIdentity });

			expect(get(icPunksCustomTokensStore)).toBeNull();
		});

		it('should display an error toast on error', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await loadCustomTokens({ identity: mockIdentity });

			expect(toastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.init.error.icpunks_custom_tokens },
				err: mockError
			});
		});

		it('should cache the custom tokens in IDB on update call', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				mockIdentity.getPrincipal().toText(),
				mockCustomTokensIcPunks,
				expect.any(Object)
			);
		});

		it('should fetch the cached custom tokens in IDB on query call', async () => {
			await loadCustomTokens({ identity: mockIdentity, useCache: true });

			expect(idbKeyval.get).toHaveBeenCalledExactlyOnceWith(
				mockIdentity.getPrincipal().toText(),
				expect.any(Object)
			);
		});
	});

	describe('processCustomTokens', () => {
		beforeEach(() => {
			icPunksCustomTokensStore.resetAll();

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

			expect(get(icPunksCustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh', async () => {
			await processCustomTokens({
				identity: mockIdentity,
				certified: false,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(icPunksCustomTokensStore)).toBeNull();
		});

		it('should reset the store and show the error when the newest refresh fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			icPunksCustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(icPunksCustomTokensStore)).toBeNull();
			expect(toastsError).toHaveBeenCalledOnce();
		});

		it('should leave the store and the error to a later refresh when it fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValueOnce(new Error('fail'));

			icPunksCustomTokensStore.setAll([]);

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(icPunksCustomTokensStore)).toEqual([]);
			expect(toastsError).not.toHaveBeenCalled();
		});

		it('should leave the error of a failed metadata load to a later refresh', async () => {
			vi.mocked(collectionMetadata).mockRejectedValue(new Error('fail'));

			await processCustomTokens({
				identity: mockIdentity,
				certified: true,
				tokens: [mockFetchedIcPunksToken],
				refresh: supersededCustomTokensRefresh()
			});

			expect(toastsError).not.toHaveBeenCalled();
		});
	});

	describe('loadCustomTokens for a refresh', () => {
		beforeEach(() => {
			icPunksCustomTokensStore.resetAll();

			vi.clearAllMocks();

			vi.spyOn(toastsStore, 'toastsError');
		});

		it('should publish the given tokens for the newest refresh', async () => {
			await loadCustomTokens({
				identity: mockIdentity,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(icPunksCustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh', async () => {
			await loadCustomTokens({
				identity: mockIdentity,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(get(icPunksCustomTokensStore)).toBeNull();
		});

		it('should leave the store and the error to a later refresh when the load fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValue(new Error('fail'));

			icPunksCustomTokensStore.setAll([]);

			await loadCustomTokens({
				identity: mockIdentity,
				refresh: supersededCustomTokensRefresh()
			});

			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(get(icPunksCustomTokensStore)).toEqual([]);
			expect(toastsError).not.toHaveBeenCalled();
		});

		it('should leave the error of a failed metadata load to a later refresh', async () => {
			vi.mocked(collectionMetadata).mockRejectedValue(new Error('fail'));

			await loadCustomTokens({
				identity: mockIdentity,
				tokens: [mockFetchedIcPunksToken],
				refresh: supersededCustomTokensRefresh()
			});

			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(toastsError).not.toHaveBeenCalled();
		});
	});
});
