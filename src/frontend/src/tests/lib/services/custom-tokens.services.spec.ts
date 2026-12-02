import type { CustomToken } from '$declarations/backend/backend.did';
import { TCYCLES_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.additional.env';
import { IC_CKETH_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.eth.env';
import { listCustomTokens } from '$lib/api/backend.api';
import * as idbTokensApi from '$lib/api/idb-tokens.api';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import { backendCustomTokens } from '$lib/stores/backend-custom-tokens.store';
import { mockCustomTokens } from '$tests/mocks/custom-tokens.mock';
import { mockDip721TokenCanisterId } from '$tests/mocks/dip721-tokens.mock';
import { mockExtV2TokenCanisterId } from '$tests/mocks/ext-v2-token.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIndexCanisterId, mockLedgerCanisterId } from '$tests/mocks/ic-tokens.mock';
import { mockIcPunksCanisterId } from '$tests/mocks/icpunks-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { toNullable } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import * as idbKeyval from 'idb-keyval';
import { get } from 'svelte/store';

vi.mock('$lib/api/backend.api', () => ({
	listCustomTokens: vi.fn()
}));

describe('custom-tokens.services', () => {
	describe('loadNetworkCustomTokens', () => {
		const mockSetIdbTokens = vi.fn();
		const mockGetIdbTokens = vi.fn();

		const mockParams = {
			identity: mockIdentity,
			certified: true
		};

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokens);

			vi.spyOn(idbTokensApi, 'setIdbAllCustomTokens').mockImplementation(mockSetIdbTokens);
			vi.spyOn(idbTokensApi, 'getIdbAllCustomTokens').mockImplementation(mockGetIdbTokens);
		});

		it('should load the custom tokens from the backend', async () => {
			const result = await loadNetworkCustomTokens(mockParams);

			expect(result).toStrictEqual(mockCustomTokens);

			expect(listCustomTokens).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				nullishIdentityErrorMessage: en.auth.error.no_internet_identity
			});
		});

		it('should set the backend custom tokens store', async () => {
			backendCustomTokens.set([]);

			await loadNetworkCustomTokens(mockParams);

			expect(get(backendCustomTokens)).toStrictEqual(mockCustomTokens);
		});

		it('should handle empty token list from the backend', async () => {
			vi.mocked(listCustomTokens).mockResolvedValue([]);

			const result = await loadNetworkCustomTokens(mockParams);

			expect(result).toStrictEqual([]);
		});

		it('should set the IDB tokens if certified call', async () => {
			await loadNetworkCustomTokens(mockParams);

			expect(mockSetIdbTokens).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokens: mockCustomTokens
			});
		});

		it('should not set the IDB tokens if not certified call', async () => {
			await loadNetworkCustomTokens({
				...mockParams,
				certified: false
			});

			expect(mockSetIdbTokens).not.toHaveBeenCalled();
		});

		it('should not set the IDB tokens if the backend tokens are empty', async () => {
			vi.mocked(listCustomTokens).mockResolvedValue([]);

			await loadNetworkCustomTokens(mockParams);

			expect(mockSetIdbTokens).not.toHaveBeenCalled();
		});

		it('should throw if listCustomTokens fails', async () => {
			vi.mocked(listCustomTokens).mockRejectedValue(new Error('Backend error'));

			await expect(loadNetworkCustomTokens(mockParams)).rejects.toThrow('Backend error');
		});

		it('should throw if setIdbTokens fails', async () => {
			mockSetIdbTokens.mockRejectedValue(new Error('IDB error'));

			await expect(loadNetworkCustomTokens(mockParams)).rejects.toThrow('IDB error');
		});

		it('should fetch the cached tokens if useCache is true and certified is false', async () => {
			mockGetIdbTokens.mockResolvedValue(mockCustomTokens.slice(0, 2));

			const result = await loadNetworkCustomTokens({
				...mockParams,
				certified: false,
				useCache: true
			});

			expect(result).toStrictEqual(mockCustomTokens.slice(0, 2));

			expect(mockGetIdbTokens).toHaveBeenCalledExactlyOnceWith(mockIdentity.getPrincipal());

			expect(listCustomTokens).not.toHaveBeenCalled();
		});

		it('should load the tokens from backend if there are no cached tokens', async () => {
			mockGetIdbTokens.mockResolvedValue(undefined);

			const result = await loadNetworkCustomTokens({
				...mockParams,
				certified: false,
				useCache: true
			});

			expect(result).toStrictEqual(mockCustomTokens);

			expect(mockGetIdbTokens).toHaveBeenCalledExactlyOnceWith(mockIdentity.getPrincipal());

			expect(listCustomTokens).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				nullishIdentityErrorMessage: en.auth.error.no_internet_identity
			});
		});

		it('should parse correctly the cached ledger and index canister IDs from the ICRC custom tokens', async () => {
			mockGetIdbTokens.mockResolvedValue([
				{
					token: {
						Icrc: {
							ledger_id: Principal.fromText(mockLedgerCanisterId).toUint8Array(),
							index_id: toNullable(Principal.fromText(mockIndexCanisterId).toUint8Array())
						}
					},
					version: toNullable(2n),
					enabled: true,
					section: toNullable(),
					allow_external_content_source: toNullable(),
					allowed_external_content_source_urls: toNullable()
				}
			]);

			const result = await loadNetworkCustomTokens({
				...mockParams,
				certified: false,
				useCache: true
			});

			expect(result).toStrictEqual(mockCustomTokens.slice(0, 1));

			expect(mockGetIdbTokens).toHaveBeenCalledExactlyOnceWith(mockIdentity.getPrincipal());

			expect(listCustomTokens).not.toHaveBeenCalled();
		});

		it('should parse correctly the cached canister ID from the EXT custom tokens', async () => {
			mockGetIdbTokens.mockResolvedValue([
				{
					token: {
						ExtV2: {
							canister_id: Principal.fromText(mockExtV2TokenCanisterId).toUint8Array()
						}
					},
					version: toNullable(10n),
					enabled: false,
					section: toNullable(),
					allow_external_content_source: toNullable(),
					allowed_external_content_source_urls: toNullable()
				}
			]);

			const result = await loadNetworkCustomTokens({
				...mockParams,
				certified: false,
				useCache: true
			});

			expect(result).toStrictEqual(mockCustomTokens.slice(2, 3));

			expect(mockGetIdbTokens).toHaveBeenCalledExactlyOnceWith(mockIdentity.getPrincipal());

			expect(listCustomTokens).not.toHaveBeenCalled();
		});

		it('should parse correctly the cached canister ID from the DIP721 custom tokens', async () => {
			mockGetIdbTokens.mockResolvedValue([
				{
					token: {
						Dip721: {
							canister_id: Principal.fromText(mockDip721TokenCanisterId).toUint8Array()
						}
					},
					version: toNullable(123n),
					enabled: false,
					section: toNullable(),
					allow_external_content_source: toNullable(),
					allowed_external_content_source_urls: toNullable()
				}
			]);

			const result = await loadNetworkCustomTokens({
				...mockParams,
				certified: false,
				useCache: true
			});

			expect(result).toStrictEqual(mockCustomTokens.slice(3, 4));

			expect(mockGetIdbTokens).toHaveBeenCalledExactlyOnceWith(mockIdentity.getPrincipal());

			expect(listCustomTokens).not.toHaveBeenCalled();
		});

		it('should parse correctly the cached canister ID from the ICPunks custom tokens', async () => {
			mockGetIdbTokens.mockResolvedValue([
				{
					token: {
						IcPunks: {
							canister_id: Principal.fromText(mockIcPunksCanisterId).toUint8Array()
						}
					},
					version: toNullable(999n),
					enabled: false,
					section: toNullable(),
					allow_external_content_source: toNullable(),
					allowed_external_content_source_urls: toNullable()
				}
			]);

			const result = await loadNetworkCustomTokens({
				...mockParams,
				certified: false,
				useCache: true
			});

			expect(result).toStrictEqual(mockCustomTokens.slice(4, 5));

			expect(mockGetIdbTokens).toHaveBeenCalledExactlyOnceWith(mockIdentity.getPrincipal());

			expect(listCustomTokens).not.toHaveBeenCalled();
		});
	});

	describe('when a token is deleted while a saved-list request runs', () => {
		const cache = new Map<string, unknown>();

		const icrcCustomToken = (ledgerCanisterId: string): CustomToken => ({
			token: {
				Icrc: { ledger_id: Principal.fromText(ledgerCanisterId), index_id: toNullable() }
			},
			version: toNullable(1n),
			enabled: true,
			section: toNullable(),
			allow_external_content_source: toNullable(),
			allowed_external_content_source_urls: toNullable()
		});

		const deletedToken = icrcCustomToken(mockLedgerCanisterId);
		const keptToken = icrcCustomToken(IC_CKETH_LEDGER_CANISTER_ID);

		// After a page reload, the first answer comes from the cache.
		const loadFromCache = (): Promise<CustomToken[]> =>
			loadNetworkCustomTokens({ identity: mockIdentity, certified: false, useCache: true });

		beforeEach(() => {
			vi.clearAllMocks();

			// The tests above replace the cache functions that this flow needs.
			vi.restoreAllMocks();

			cache.clear();
			cache.set(mockIdentity.getPrincipal().toText(), [deletedToken, keptToken]);

			vi.mocked(idbKeyval.get).mockImplementation((key) =>
				Promise.resolve(cache.get(key as string))
			);
			// eslint-disable-next-line local-rules/prefer-object-params -- idb-keyval's signature
			vi.mocked(idbKeyval.set).mockImplementation((key, value) => {
				cache.set(key as string, value);

				return Promise.resolve();
			});
		});

		it('should not put the deleted token back into the cache', async () => {
			const { promise, resolve } = Promise.withResolvers<CustomToken[]>();

			vi.mocked(listCustomTokens).mockReturnValueOnce(promise);

			// A certified request that read the saved tokens before the delete answers after it.
			const olderLoad = loadNetworkCustomTokens({ identity: mockIdentity, certified: true });

			await idbTokensApi.deleteIdbIcToken({ identity: mockIdentity, token: deletedToken });

			resolve([deletedToken, keptToken]);

			await olderLoad;

			await expect(loadFromCache()).resolves.toStrictEqual([keptToken]);
		});

		it('should still cache a list fetched after a delete', async () => {
			const addedToken = icrcCustomToken(TCYCLES_LEDGER_CANISTER_ID);

			await idbTokensApi.deleteIdbIcToken({ identity: mockIdentity, token: deletedToken });

			vi.mocked(listCustomTokens).mockResolvedValueOnce([keptToken, addedToken]);

			await loadNetworkCustomTokens({ identity: mockIdentity, certified: true });

			await expect(loadFromCache()).resolves.toStrictEqual([keptToken, addedToken]);
		});
	});
});
