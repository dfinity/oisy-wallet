import { listCustomTokens } from '$lib/api/backend.api';
import * as idbTokensApi from '$lib/api/idb-tokens.api';
import { startCustomTokensRefresh } from '$lib/services/custom-tokens-refresh.services';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import { backendCustomTokens } from '$lib/stores/backend-custom-tokens.store';
import { mockCustomTokens } from '$tests/mocks/custom-tokens.mock';
import { mockDip721TokenCanisterId } from '$tests/mocks/dip721-tokens.mock';
import { mockExtV2TokenCanisterId } from '$tests/mocks/ext-v2-token.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIndexCanisterId, mockLedgerCanisterId } from '$tests/mocks/ic-tokens.mock';
import { mockIcPunksCanisterId } from '$tests/mocks/icpunks-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	acceptedCustomTokensRefresh,
	supersededCustomTokensRefresh
} from '$tests/utils/custom-tokens-refresh.test-utils';
import { toNullable } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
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

		it('should set the backend custom tokens store for the newest refresh', async () => {
			backendCustomTokens.set([]);

			await loadNetworkCustomTokens({ ...mockParams, refresh: acceptedCustomTokensRefresh() });

			expect(get(backendCustomTokens)).toStrictEqual(mockCustomTokens);
		});

		it('should leave the backend custom tokens store to a later refresh but return the list', async () => {
			backendCustomTokens.set([]);

			const result = await loadNetworkCustomTokens({
				...mockParams,
				refresh: supersededCustomTokensRefresh()
			});

			expect(result).toStrictEqual(mockCustomTokens);
			expect(get(backendCustomTokens)).toStrictEqual([]);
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

		it('should set the IDB tokens for the newest refresh', async () => {
			await loadNetworkCustomTokens({ ...mockParams, refresh: acceptedCustomTokensRefresh() });

			expect(mockSetIdbTokens).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokens: mockCustomTokens
			});
		});

		it('should not set the IDB tokens for a superseded refresh', async () => {
			await loadNetworkCustomTokens({ ...mockParams, refresh: supersededCustomTokensRefresh() });

			expect(mockSetIdbTokens).not.toHaveBeenCalled();
		});

		it('should not set the IDB tokens for a refresh once a later refresh has started writing them', async () => {
			const older = startCustomTokensRefresh();
			const newer = startCustomTokensRefresh();

			await loadNetworkCustomTokens({ ...mockParams, refresh: newer });

			mockSetIdbTokens.mockClear();

			await loadNetworkCustomTokens({ ...mockParams, refresh: older });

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

		it('should publish the fresh rows only once the IDB write has settled', async () => {
			backendCustomTokens.set([]);

			let write: () => void = () => {};

			mockSetIdbTokens.mockReturnValue(
				new Promise<void>((resolve) => {
					write = resolve;
				})
			);

			const loading = loadNetworkCustomTokens(mockParams);

			await vi.waitFor(() => expect(mockSetIdbTokens).toHaveBeenCalledOnce());

			// Until the request settles, `queryAndUpdate` still accepts a cached answer, which
			// would replace rows published this early.
			expect(get(backendCustomTokens)).toStrictEqual([]);

			write();

			await loading;

			expect(get(backendCustomTokens)).toStrictEqual(mockCustomTokens);
		});

		it('should still publish the fresh rows when the IDB write fails', async () => {
			backendCustomTokens.set([]);
			mockSetIdbTokens.mockRejectedValue(new Error('IDB error'));

			await expect(loadNetworkCustomTokens(mockParams)).rejects.toThrow('IDB error');

			expect(get(backendCustomTokens)).toStrictEqual(mockCustomTokens);
		});

		it('should return the fresh rows and log the error when the IDB write fails and ignoreCacheWriteError is set', async () => {
			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			backendCustomTokens.set([]);
			mockSetIdbTokens.mockRejectedValue(new Error('IDB error'));

			await expect(
				loadNetworkCustomTokens({ ...mockParams, ignoreCacheWriteError: true })
			).resolves.toStrictEqual(mockCustomTokens);

			expect(get(backendCustomTokens)).toStrictEqual(mockCustomTokens);

			await vi.waitFor(() => expect(consoleErrorSpy).toHaveBeenCalledOnce());
		});

		it('should not wait for the IDB write when ignoreCacheWriteError is set', async () => {
			backendCustomTokens.set([]);
			mockSetIdbTokens.mockReturnValue(new Promise(() => {}));

			await expect(
				loadNetworkCustomTokens({ ...mockParams, ignoreCacheWriteError: true })
			).resolves.toStrictEqual(mockCustomTokens);

			expect(get(backendCustomTokens)).toStrictEqual(mockCustomTokens);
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
});
