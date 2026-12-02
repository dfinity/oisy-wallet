import type { Value } from '$declarations/icrc7/icrc7.did';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import { ICRC7_BUILTIN_TOKENS } from '$env/tokens/tokens-icrc7/tokens.icrc7.env';
import { collectionMetadata } from '$icp/api/icrc7.api';
import { nextIcrcCustomTokensRound } from '$icp/services/icrc.services';
import {
	loadCustomTokens,
	loadDefaultIcrc7Tokens,
	loadIcrc7Tokens,
	processCustomTokens
} from '$icp/services/icrc7.services';
import { icrcUnavailableCustomTokensStore } from '$icp/stores/icrc-unavailable-custom-tokens.store';
import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
import { icrc7DefaultTokensStore } from '$icp/stores/icrc7-default-tokens.store';
import type { IcrcUnavailableCustomToken } from '$icp/types/icrc-custom-token';
import { listCustomTokens } from '$lib/api/backend.api';
import { TokenCategoryTagValue, TokenTagType } from '$lib/enums/token-tag';
import * as toastsStore from '$lib/stores/toasts.store';
import { toastsError } from '$lib/stores/toasts.store';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockCustomTokensIcrc7 } from '$tests/mocks/custom-tokens.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIcrc7CanisterId } from '$tests/mocks/icrc7-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import * as idbKeyval from 'idb-keyval';
import { get } from 'svelte/store';

vi.mock('$lib/api/backend.api', () => ({
	listCustomTokens: vi.fn()
}));

vi.mock('$icp/api/icrc7.api', () => ({
	collectionMetadata: vi.fn()
}));

const mockMetadataEntries: Array<[string, Value]> = [
	['icrc7:name', { Text: 'Mock Collection' }],
	['icrc7:symbol', { Text: 'MOCK' }],
	['icrc7:description', { Text: 'Mock Description' }],
	['icrc7:logo', { Text: 'https://example.com/icon.png' }]
];

describe('icrc7.services', () => {
	describe('loadDefaultIcrc7Tokens', () => {
		beforeEach(() => {
			icrc7DefaultTokensStore.reset();
		});

		it('should populate the default-tokens store from the curated builtin list', () => {
			const result = loadDefaultIcrc7Tokens();

			expect(result).toEqual({ success: true });

			const tokens = get(icrc7DefaultTokensStore) ?? [];

			expect(tokens).toHaveLength(ICRC7_BUILTIN_TOKENS.length);

			ICRC7_BUILTIN_TOKENS.forEach((token, index) => {
				expect(tokens[index]).toEqual({
					...token,
					id: tokens[index].id
				});
			});
		});
	});

	describe('loadIcrc7Tokens', () => {
		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsError');

			icrc7DefaultTokensStore.reset();
			icrc7CustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensIcrc7);
			vi.mocked(collectionMetadata).mockResolvedValue(mockMetadataEntries);
		});

		it('should populate both default and custom stores', async () => {
			await loadIcrc7Tokens({ identity: mockIdentity });

			const defaultTokens = get(icrc7DefaultTokensStore) ?? [];

			expect(defaultTokens).toHaveLength(ICRC7_BUILTIN_TOKENS.length);

			ICRC7_BUILTIN_TOKENS.forEach((token, index) => {
				expect(defaultTokens[index]).toEqual({
					...token,
					id: defaultTokens[index].id
				});
			});

			const customTokens = get(icrc7CustomTokensStore);

			expect(customTokens).toHaveLength(1);
			expect(customTokens?.[0].data.canisterId).toEqual(mockIcrc7CanisterId);
		});

		it('should not throw if list custom tokens throws', async () => {
			vi.mocked(listCustomTokens).mockRejectedValue(new Error('Error loading custom tokens'));

			await expect(loadIcrc7Tokens({ identity: mockIdentity })).resolves.not.toThrow();
		});
	});

	describe('loadCustomTokens', () => {
		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			vi.spyOn(toastsStore, 'toastsError');

			icrc7CustomTokensStore.resetAll();

			vi.mocked(listCustomTokens).mockResolvedValue(mockCustomTokensIcrc7);
			vi.mocked(collectionMetadata).mockResolvedValue(mockMetadataEntries);
		});

		it('should call listCustomTokens query + update', async () => {
			await loadCustomTokens({ identity: mockIdentity });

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

		it('should fetch collectionMetadata and save into the custom store', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			const tokens = get(icrc7CustomTokensStore);

			expect(tokens).toEqual([
				{
					certified: true,
					data: {
						id: (tokens ?? [])[0].data.id,
						version: 1n,
						enabled: true,
						standard: { code: 'icrc7' },
						category: 'custom',
						tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
						canisterId: mockIcrc7CanisterId,
						symbol: 'MOCK',
						name: 'Mock Collection',
						description: 'Mock Description',
						icon: 'https://example.com/icon.png',
						decimals: 0,
						network: ICP_NETWORK
					}
				}
			]);

			expect(collectionMetadata).toHaveBeenCalledTimes(2);
			expect(collectionMetadata).toHaveBeenNthCalledWith(1, {
				canisterId: mockIcrc7CanisterId,
				identity: mockIdentity,
				certified: false
			});
			expect(collectionMetadata).toHaveBeenNthCalledWith(2, {
				canisterId: mockIcrc7CanisterId,
				identity: mockIdentity,
				certified: true
			});
		});

		it('should reset token store on error', async () => {
			icrc7CustomTokensStore.setAll([
				{
					data: {
						id: parseTokenId('mockToken'),
						network: ICP_NETWORK,
						standard: { code: 'icrc7' },
						category: 'custom',
						tags: [{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }],
						canisterId: mockIcrc7CanisterId,
						symbol: 'MOCK',
						name: 'Mock Collection',
						decimals: 0,
						enabled: true
					},
					certified: false
				}
			]);

			vi.mocked(listCustomTokens).mockRejectedValue(new Error('Error loading custom tokens'));

			await loadCustomTokens({ identity: mockIdentity });

			expect(get(icrc7CustomTokensStore)).toBeNull();
		});

		it('should display an error toast on error', async () => {
			const mockError = new Error('Error loading custom tokens');
			vi.mocked(listCustomTokens).mockRejectedValue(mockError);

			await loadCustomTokens({ identity: mockIdentity });

			expect(toastsError).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.init.error.icrc7_custom_tokens },
				err: mockError
			});
		});

		it('should cache the custom tokens in IDB on update call', async () => {
			await loadCustomTokens({ identity: mockIdentity });

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				mockIdentity.getPrincipal().toText(),
				mockCustomTokensIcrc7,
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

		it('should skip a token whose collectionMetadata is missing required keys', async () => {
			vi.mocked(collectionMetadata).mockResolvedValue([
				['icrc7:name', { Text: 'Only name, no symbol' }]
			]);

			await loadCustomTokens({ identity: mockIdentity });

			expect(get(icrc7CustomTokensStore)).toEqual([]);
		});
	});

	describe('a saved collection that fails to load', () => {
		const [collectionCustomToken] = mockCustomTokensIcrc7;

		const unavailableCollection: IcrcUnavailableCustomToken = {
			standard: 'icrc7',
			canisterId: mockIcrc7CanisterId,
			customToken: collectionCustomToken
		};

		const warning = replacePlaceholders(en.init.error.icrc7_collection_loading, {
			$canisterId: mockIcrc7CanisterId
		});

		const process = ({
			certified,
			tokens = [collectionCustomToken],
			icrcRound = nextIcrcCustomTokensRound()
		}: {
			certified: boolean;
			tokens?: typeof mockCustomTokensIcrc7;
			icrcRound?: number;
		}) => processCustomTokens({ identity: mockIdentity, certified, tokens, icrcRound });

		beforeEach(() => {
			vi.clearAllMocks();

			mockAuthStore();

			icrc7CustomTokensStore.resetAll();
			icrcUnavailableCustomTokensStore.reset();

			vi.mocked(collectionMetadata).mockRejectedValue(new Error('test'));
		});

		it('should list it as unavailable after a certified answer only', async () => {
			await process({ certified: false });

			expect(get(icrcUnavailableCustomTokensStore)).toStrictEqual([]);

			await process({ certified: true });

			expect(get(icrcUnavailableCustomTokensStore)).toStrictEqual([unavailableCollection]);
		});

		it('should warn after the certified answer that it can be deleted on the Help page, without an error toast', async () => {
			const spyToastsShow = vi.spyOn(toastsStore, 'toastsShow');
			const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

			await process({ certified: false });

			expect(spyToastsShow).not.toHaveBeenCalled();

			await process({ certified: true });

			expect(spyToastsShow).toHaveBeenCalledExactlyOnceWith({ text: warning, level: 'warn' });
			expect(spyToastsError).not.toHaveBeenCalled();
		});

		it('should list a collection that is turned off without a warning', async () => {
			const spyToastsShow = vi.spyOn(toastsStore, 'toastsShow');

			const disabledCustomToken = { ...collectionCustomToken, enabled: false };

			await process({ certified: true, tokens: [disabledCustomToken] });

			expect(spyToastsShow).not.toHaveBeenCalled();
			expect(get(icrcUnavailableCustomTokensStore)).toStrictEqual([
				{ ...unavailableCollection, customToken: disabledCustomToken }
			]);
		});

		it('should list a collection whose metadata lacks a symbol, without a warning', async () => {
			vi.mocked(collectionMetadata).mockResolvedValue([
				['icrc7:name', { Text: 'Only name, no symbol' }]
			]);

			const spyToastsShow = vi.spyOn(toastsStore, 'toastsShow');

			await process({ certified: true });

			expect(get(icrcUnavailableCustomTokensStore)).toStrictEqual([unavailableCollection]);
			expect(spyToastsShow).not.toHaveBeenCalled();
		});

		it('should take it out of the collection list when its query answer loaded it', async () => {
			vi.mocked(collectionMetadata).mockResolvedValueOnce(mockMetadataEntries);

			await process({ certified: false });

			expect(get(icrc7CustomTokensStore)).toHaveLength(1);

			await process({ certified: true });

			expect(get(icrc7CustomTokensStore)).toStrictEqual([]);
		});

		it('should keep what a newer certified round found when an older one finishes after it', async () => {
			const olderRound = nextIcrcCustomTokensRound();
			const newerRound = nextIcrcCustomTokensRound();

			await process({ certified: true, icrcRound: newerRound });

			vi.mocked(collectionMetadata).mockResolvedValue(mockMetadataEntries);

			await process({ certified: true, icrcRound: olderRound });

			expect(get(icrcUnavailableCustomTokensStore)).toStrictEqual([unavailableCollection]);
			expect(get(icrc7CustomTokensStore)).toStrictEqual([]);
		});

		it('should neither list nor warn about a collection deleted while its round runs', async () => {
			const answer = Promise.withResolvers<Array<[string, Value]>>();

			vi.mocked(collectionMetadata).mockReturnValue(answer.promise);

			const spyToastsShow = vi.spyOn(toastsStore, 'toastsShow');

			const round = process({ certified: true });

			icrcUnavailableCustomTokensStore.remove(unavailableCollection);

			answer.reject(new Error('test'));

			await round;

			expect(get(icrcUnavailableCustomTokensStore)).toStrictEqual([]);
			expect(spyToastsShow).not.toHaveBeenCalled();
		});

		it('should not put a collection deleted while its round runs back into the collection list', async () => {
			const answer = Promise.withResolvers<Array<[string, Value]>>();

			vi.mocked(collectionMetadata).mockReturnValue(answer.promise);

			const round = process({ certified: false });

			icrcUnavailableCustomTokensStore.remove(unavailableCollection);

			answer.resolve(mockMetadataEntries);

			await round;

			expect(get(icrc7CustomTokensStore) ?? []).toStrictEqual([]);
		});

		it('should keep the collections of a newer load when an older load fails to fetch the saved tokens', async () => {
			vi.mocked(collectionMetadata).mockResolvedValue(mockMetadataEntries);

			const olderRound = nextIcrcCustomTokensRound();
			const newerRound = nextIcrcCustomTokensRound();

			await process({ certified: true, icrcRound: newerRound });

			expect(get(icrc7CustomTokensStore)).toHaveLength(1);

			vi.mocked(listCustomTokens).mockRejectedValue(new Error('test'));

			const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

			await processCustomTokens({ identity: mockIdentity, certified: true, icrcRound: olderRound });

			expect(get(icrc7CustomTokensStore)).toHaveLength(1);
			expect(spyToastsError).not.toHaveBeenCalled();
		});
	});
});
