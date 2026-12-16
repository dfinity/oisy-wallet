import type { CustomToken } from '$declarations/backend/backend.did';
import { SOLANA_MAINNET_NETWORK } from '$env/networks/networks.sol.env';
import { SOLANA_DEFAULT_DECIMALS } from '$env/tokens/tokens.sol.env';
import { SPL_TOKENS } from '$env/tokens/tokens.spl.env';
import {
	acceptCustomTokensRefresh,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';
import * as customTokensServices from '$lib/services/custom-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import * as toastsStore from '$lib/stores/toasts.store';
import * as consoleUtils from '$lib/utils/console.utils';
import * as customTokenUtils from '$lib/utils/custom-token.utils';
import * as tokensUtils from '$lib/utils/tokens.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import * as solanaApi from '$sol/api/solana.api';
import * as quicknodeRest from '$sol/rest/quicknode.rest';
import {
	getSplMetadata,
	loadCustomTokens,
	loadDefaultSplTokens,
	loadSplTokens,
	processCustomTokens
} from '$sol/services/spl.services';
import { splCustomTokensStore } from '$sol/stores/spl-custom-tokens.store';
import { splDefaultTokensStore } from '$sol/stores/spl-default-tokens.store';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	acceptedCustomTokensRefresh,
	supersededCustomTokensRefresh
} from '$tests/utils/custom-tokens-refresh.test-utils';
import { toNullable } from '@dfinity/utils';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { get } from 'svelte/store';

vi.mock('$sol/api/solana.api');
vi.mock('$sol/rest/quicknode.rest');
vi.mock('$lib/services/custom-tokens.services');

vi.mock(import('@dfinity/utils'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		queryAndUpdate: vi.fn(async ({ request, onLoad, onUpdateError, identity }) => {
			try {
				const response = await request({ identity, certified: false });
				onLoad({ response, certified: false });
			} catch (error) {
				onUpdateError?.({ error });
			}
		})
	};
});

describe('spl.services', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		splDefaultTokensStore.reset();
		splCustomTokensStore.resetAll();
	});

	describe('loadDefaultSplTokens', () => {
		it('should set SPL_TOKENS in the store', () => {
			const result = loadDefaultSplTokens();

			expect(result).toEqual({ success: true });
			expect(get(splDefaultTokensStore)).toEqual(SPL_TOKENS);
		});

		it('should return success false and show error toast on failure', () => {
			const setSpy = vi.spyOn(splDefaultTokensStore, 'set').mockImplementationOnce(() => {
				throw new Error('store error');
			});

			const toastsSpy = vi.spyOn(toastsStore, 'toastsError');

			const result = loadDefaultSplTokens();

			expect(result).toEqual({ success: false });
			expect(toastsSpy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					msg: { text: get(i18n).init.error.spl_tokens }
				})
			);

			setSpy.mockRestore();
		});
	});

	describe('loadSplTokens', () => {
		it('should call both loadDefaultSplTokens and loadCustomTokens', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue([]);

			await loadSplTokens({ identity: mockIdentity });

			expect(get(splDefaultTokensStore)).toEqual(SPL_TOKENS);
		});
	});

	describe('loadCustomTokens', () => {
		it('should load custom tokens and set store', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue([]);

			await loadCustomTokens({ identity: mockIdentity });

			expect(customTokensServices.loadNetworkCustomTokens).toHaveBeenCalled();
		});

		it('should handle existing SPL tokens by matching address and network', async () => {
			const [existingToken] = SPL_TOKENS;

			if (!existingToken) {
				return;
			}

			const mockBackendTokens: CustomToken[] = [
				{
					token: {
						SplMainnet: {
							symbol: toNullable(existingToken.symbol),
							decimals: toNullable(existingToken.decimals),
							token_address: existingToken.address
						}
					},
					enabled: true,
					version: toNullable(1n),
					allow_external_content_source: toNullable(false),
					allowed_external_content_source_urls: toNullable(),
					section: []
				}
			];

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue(mockBackendTokens);

			await loadCustomTokens({ identity: mockIdentity });
		});

		it('should fetch token info for non-existing tokens', async () => {
			const mockAddress = 'NewTokenAddress123456789';
			const mockBackendTokens: CustomToken[] = [
				{
					token: {
						SplMainnet: {
							symbol: toNullable('NEW'),
							decimals: toNullable(6),
							token_address: mockAddress
						}
					},
					enabled: true,
					version: toNullable(1n),
					allow_external_content_source: toNullable(false),
					allowed_external_content_source_urls: toNullable(),
					section: []
				}
			];

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue(mockBackendTokens);
			vi.mocked(solanaApi.getTokenInfo).mockResolvedValue({
				owner: TOKEN_PROGRAM_ADDRESS,
				symbol: 'NEW',
				name: 'New Token',
				decimals: 6
			});
			vi.mocked(quicknodeRest.splMetadata).mockResolvedValue(undefined);
			vi.spyOn(customTokenUtils, 'parseCustomTokenId').mockReturnValue(
				parseTokenId('mock-custom-id')
			);
			vi.spyOn(tokensUtils, 'getCodebaseTokenIconPath').mockReturnValue(undefined);

			await loadCustomTokens({ identity: mockIdentity });

			expect(solanaApi.getTokenInfo).toHaveBeenCalled();
		});

		it('should skip tokens with no owner', async () => {
			const mockAddress = 'NoOwnerTokenAddress';
			const mockBackendTokens: CustomToken[] = [
				{
					token: {
						SplMainnet: {
							symbol: toNullable('X'),
							decimals: toNullable(6),
							token_address: mockAddress
						}
					},
					enabled: true,
					version: toNullable(1n),
					allow_external_content_source: toNullable(false),
					allowed_external_content_source_urls: toNullable(),
					section: []
				}
			];

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue(mockBackendTokens);
			vi.mocked(solanaApi.getTokenInfo).mockResolvedValue({
				owner: undefined,
				symbol: 'X',
				name: 'X',
				decimals: 6
			});

			await loadCustomTokens({ identity: mockIdentity });

			expect(quicknodeRest.splMetadata).not.toHaveBeenCalled();
		});

		it('should derive custom token ids from the mint address, not the symbol', async () => {
			const toBackendToken = (tokenAddress: string): CustomToken => ({
				token: {
					SplMainnet: {
						symbol: toNullable('SAME'),
						decimals: toNullable(6),
						token_address: tokenAddress
					}
				},
				enabled: true,
				version: toNullable(1n),
				allow_external_content_source: toNullable(false),
				allowed_external_content_source_urls: toNullable(),
				section: []
			});

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue([
				toBackendToken('SameSymbolMintA'),
				toBackendToken('SameSymbolMintB')
			]);
			vi.mocked(solanaApi.getTokenInfo).mockResolvedValue({
				owner: TOKEN_PROGRAM_ADDRESS,
				symbol: 'SAME',
				name: 'Same',
				decimals: 6
			});
			vi.mocked(quicknodeRest.splMetadata).mockResolvedValue(undefined);
			const parseCustomTokenIdSpy = vi.spyOn(customTokenUtils, 'parseCustomTokenId');

			await loadCustomTokens({ identity: mockIdentity });

			expect(parseCustomTokenIdSpy).toHaveBeenCalledTimes(2);
			expect(parseCustomTokenIdSpy).toHaveBeenNthCalledWith(1, {
				identifier: 'SameSymbolMintA',
				chainId: SOLANA_MAINNET_NETWORK.chainId,
				standard: 'spl'
			});
			expect(parseCustomTokenIdSpy).toHaveBeenNthCalledWith(2, {
				identifier: 'SameSymbolMintB',
				chainId: SOLANA_MAINNET_NETWORK.chainId,
				standard: 'spl'
			});
		});

		it('should handle SplDevnet tokens', async () => {
			const mockAddress = 'DevnetTokenAddress';
			const mockBackendTokens: CustomToken[] = [
				{
					token: {
						SplDevnet: {
							symbol: toNullable('DEV'),
							decimals: toNullable(SOLANA_DEFAULT_DECIMALS),
							token_address: mockAddress
						}
					},
					enabled: true,
					version: toNullable(1n),
					allow_external_content_source: toNullable(false),
					allowed_external_content_source_urls: toNullable(),
					section: []
				}
			];

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue(mockBackendTokens);
			vi.mocked(solanaApi.getTokenInfo).mockResolvedValue({
				owner: TOKEN_PROGRAM_ADDRESS,
				symbol: 'DEV',
				name: 'Dev Token',
				decimals: SOLANA_DEFAULT_DECIMALS
			});
			vi.mocked(quicknodeRest.splMetadata).mockResolvedValue(undefined);
			vi.spyOn(customTokenUtils, 'parseCustomTokenId').mockReturnValue(parseTokenId('mock-dev-id'));
			vi.spyOn(tokensUtils, 'getCodebaseTokenIconPath').mockReturnValue(undefined);

			await loadCustomTokens({ identity: mockIdentity });

			expect(solanaApi.getTokenInfo).toHaveBeenCalled();
		});

		it('should skip tokens that are neither SplMainnet nor SplDevnet', async () => {
			const mockBackendTokens: CustomToken[] = [
				{
					// @ts-expect-error: intentionally testing an unrecognized token variant
					token: { SomeOtherType: {} },
					enabled: true,
					version: toNullable(1n),
					allow_external_content_source: toNullable(false),
					allowed_external_content_source_urls: toNullable(),
					section: []
				}
			];

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue(mockBackendTokens);

			await loadCustomTokens({ identity: mockIdentity });

			expect(solanaApi.getTokenInfo).not.toHaveBeenCalled();
		});

		it('should reset store and show error on update error', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValue(
				new Error('Network error')
			);

			const toastsSpy = vi.spyOn(toastsStore, 'toastsError');
			const resetSpy = vi.spyOn(splCustomTokensStore, 'resetAll');

			await loadCustomTokens({ identity: mockIdentity });

			expect(resetSpy).toHaveBeenCalled();
			expect(toastsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					msg: { text: get(i18n).init.error.spl_custom_tokens }
				})
			);
		});
	});

	describe('getSplMetadata', () => {
		const params = {
			address: 'TokenAddress123' as string,
			network: 'mainnet' as const
		};

		it('should return metadata on success', async () => {
			vi.mocked(quicknodeRest.splMetadata).mockResolvedValue({
				result: {
					content: {
						metadata: { name: 'Test Token', symbol: 'TST' },
						links: { image: 'https://example.com/icon.png' }
					}
				}
			});

			const result = await getSplMetadata(params);

			expect(result).toEqual({
				name: 'Test Token',
				symbol: 'TST',
				icon: 'https://example.com/icon.png'
			});
		});

		it('should return undefined when metadata result is null', async () => {
			vi.mocked(quicknodeRest.splMetadata).mockResolvedValue(undefined);

			const result = await getSplMetadata(params);

			expect(result).toBeUndefined();
		});

		it('should return undefined and log warning on error', async () => {
			vi.mocked(quicknodeRest.splMetadata).mockRejectedValue(new Error('RPC error'));

			const warnSpy = vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			const result = await getSplMetadata(params);

			expect(result).toBeUndefined();
			expect(warnSpy).toHaveBeenCalledOnce();

			warnSpy.mockRestore();
		});
	});

	describe('processCustomTokens', () => {
		const baseParams = {
			identity: mockIdentity,
			certified: false
		};

		// Not one of SPL_TOKENS, so its metadata is loaded: `getTokenInfo` tells a load from a reuse.
		const mockListedTokens: CustomToken[] = [
			{
				token: {
					SplMainnet: {
						symbol: toNullable('NEW'),
						decimals: toNullable(6),
						token_address: 'NewTokenAddress123456789'
					}
				},
				enabled: true,
				version: toNullable(1n),
				allow_external_content_source: toNullable(false),
				allowed_external_content_source_urls: toNullable(),
				section: []
			}
		];

		beforeEach(() => {
			vi.mocked(solanaApi.getTokenInfo).mockResolvedValue({
				owner: TOKEN_PROGRAM_ADDRESS,
				symbol: 'NEW',
				name: 'New Token',
				decimals: 6
			});
			vi.mocked(quicknodeRest.splMetadata).mockResolvedValue(undefined);
		});

		it('should load and cache custom tokens on uncertified call', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue([]);

			await processCustomTokens(baseParams);
		});

		it('should reuse cached response on certified call after uncertified', async () => {
			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: false });

			vi.mocked(solanaApi.getTokenInfo).mockClear();

			await processCustomTokens({ ...baseParams, tokens: [...mockListedTokens], certified: true });

			expect(solanaApi.getTokenInfo).not.toHaveBeenCalled();
		});

		it('should load anew and publish the certified list when it differs from the one of the kept response', async () => {
			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: false });

			vi.mocked(solanaApi.getTokenInfo).mockClear();

			const [listedToken] = mockListedTokens;

			await processCustomTokens({
				...baseParams,
				tokens: [{ ...listedToken, enabled: false }],
				certified: true
			});

			expect(solanaApi.getTokenInfo).toHaveBeenCalledOnce();
			expect(get(splCustomTokensStore)).toEqual([
				{ certified: true, data: expect.objectContaining({ enabled: false }) }
			]);
		});

		it('should load anew on a certified call whose list is not known', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockResolvedValue(mockListedTokens);

			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: false });

			vi.mocked(solanaApi.getTokenInfo).mockClear();

			await processCustomTokens({ ...baseParams, certified: true });

			expect(solanaApi.getTokenInfo).toHaveBeenCalledOnce();
		});

		it('should clear cache and show error on certified failure', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValue(new Error('fail'));

			const toastsSpy = vi.spyOn(toastsStore, 'toastsError');

			// First, an uncertified failure clears the module-level cache
			await processCustomTokens({ ...baseParams, certified: false });

			// Then the certified failure should trigger onUpdateError
			await processCustomTokens({ ...baseParams, certified: true });

			expect(toastsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					msg: { text: get(i18n).init.error.spl_custom_tokens }
				})
			);
		});

		it('should not show error on uncertified failure', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValue(new Error('fail'));

			const toastsSpy = vi.spyOn(toastsStore, 'toastsError');

			await processCustomTokens({ ...baseParams, certified: false });

			expect(toastsSpy).not.toHaveBeenCalled();
		});

		it('should load anew on a certified call with reuseQueryResponse off', async () => {
			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: false });

			vi.mocked(solanaApi.getTokenInfo).mockClear();

			await processCustomTokens({
				...baseParams,
				tokens: mockListedTokens,
				certified: true,
				reuseQueryResponse: false
			});

			expect(solanaApi.getTokenInfo).toHaveBeenCalledOnce();
		});

		it('should not keep the response of a call with reuseQueryResponse off', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValueOnce(
				new Error('fail')
			);

			// An uncertified failure clears the kept response.
			await processCustomTokens({ ...baseParams, certified: false });

			await processCustomTokens({
				...baseParams,
				tokens: mockListedTokens,
				certified: false,
				reuseQueryResponse: false
			});

			vi.mocked(solanaApi.getTokenInfo).mockClear();

			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: true });

			expect(solanaApi.getTokenInfo).toHaveBeenCalledOnce();
		});

		it('should keep the kept response when a call with reuseQueryResponse off fails', async () => {
			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: false });

			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValueOnce(
				new Error('fail')
			);

			await processCustomTokens({ ...baseParams, certified: true, reuseQueryResponse: false });

			vi.mocked(solanaApi.getTokenInfo).mockClear();

			await processCustomTokens({ ...baseParams, tokens: mockListedTokens, certified: true });

			expect(solanaApi.getTokenInfo).not.toHaveBeenCalled();
		});

		it('should publish the tokens of the newest refresh', async () => {
			await processCustomTokens({
				...baseParams,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(splCustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh', async () => {
			await processCustomTokens({
				...baseParams,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(splCustomTokensStore)).toBeNull();
		});

		it('should publish the kept response for the newest refresh', async () => {
			await processCustomTokens({ ...baseParams, tokens: [] });

			splCustomTokensStore.resetAll();

			await processCustomTokens({
				...baseParams,
				certified: true,
				tokens: [],
				refresh: acceptedCustomTokensRefresh()
			});

			expect(get(splCustomTokensStore)).toEqual([]);
		});

		it('should leave the store to a later refresh instead of publishing the kept response', async () => {
			await processCustomTokens({ ...baseParams, tokens: [] });

			splCustomTokensStore.resetAll();

			await processCustomTokens({
				...baseParams,
				certified: true,
				tokens: [],
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(splCustomTokensStore)).toBeNull();
		});

		it('should leave the store and the error to a later refresh when the certified call fails', async () => {
			vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValueOnce(
				new Error('fail')
			);

			const toastsSpy = vi.spyOn(toastsStore, 'toastsError');

			splCustomTokensStore.setAll([]);

			await processCustomTokens({
				...baseParams,
				certified: true,
				reuseQueryResponse: false,
				refresh: supersededCustomTokensRefresh()
			});

			expect(get(splCustomTokensStore)).toEqual([]);
			expect(toastsSpy).not.toHaveBeenCalled();
		});

		describe('with a superseded run', () => {
			let older: number;
			let newer: number;

			beforeEach(() => {
				older = startCustomTokensRefresh();
				newer = startCustomTokensRefresh();

				acceptCustomTokensRefresh(newer);
			});

			it('should keep the response of the newest refresh when a superseded run loads another list', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: mockListedTokens,
					refresh: newer
				});

				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: [],
					refresh: older
				});

				vi.mocked(solanaApi.getTokenInfo).mockClear();

				await processCustomTokens({
					identity: mockIdentity,
					certified: true,
					tokens: mockListedTokens,
					refresh: newer
				});

				expect(solanaApi.getTokenInfo).not.toHaveBeenCalled();
			});

			it('should keep the response of the newest refresh when a superseded run fails', async () => {
				await processCustomTokens({
					identity: mockIdentity,
					certified: false,
					tokens: mockListedTokens,
					refresh: newer
				});

				vi.mocked(customTokensServices.loadNetworkCustomTokens).mockRejectedValueOnce(
					new Error('fail')
				);

				await processCustomTokens({ identity: mockIdentity, certified: false, refresh: older });

				vi.mocked(solanaApi.getTokenInfo).mockClear();

				await processCustomTokens({
					identity: mockIdentity,
					certified: true,
					tokens: mockListedTokens,
					refresh: newer
				});

				expect(solanaApi.getTokenInfo).not.toHaveBeenCalled();
			});
		});
	});
});
