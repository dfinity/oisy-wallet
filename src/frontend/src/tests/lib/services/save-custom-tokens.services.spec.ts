import type { CustomToken } from '$declarations/backend/backend.did';
import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { ETHEREUM_NETWORK, SEPOLIA_NETWORK } from '$env/networks/networks.eth.env';
import { processCustomTokens as processErc1155CustomTokens } from '$eth/services/erc1155.services';
import { processCustomTokens as processErc20CustomTokens } from '$eth/services/erc20.services';
import { processCustomTokens as processErc4626CustomTokens } from '$eth/services/erc4626.services';
import { processCustomTokens as processErc721CustomTokens } from '$eth/services/erc721.services';
import { erc1155CustomTokensStore } from '$eth/stores/erc1155-custom-tokens.store';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc4626CustomTokensStore } from '$eth/stores/erc4626-custom-tokens.store';
import { erc721CustomTokensStore } from '$eth/stores/erc721-custom-tokens.store';
import { loadCustomTokens as loadCustomExtTokens } from '$icp/services/ext.services';
import { loadCustomTokens as loadCustomIcPunksTokens } from '$icp/services/icpunks.services';
import { loadCustomTokens as loadCustomIcrcTokens } from '$icp/services/icrc.services';
import { loadCustomTokens as loadCustomIcrc7Tokens } from '$icp/services/icrc7.services';
import { dip721CustomTokensStore } from '$icp/stores/dip721-custom-tokens.store';
import { extCustomTokensStore } from '$icp/stores/ext-custom-tokens.store';
import { icPunksCustomTokensStore } from '$icp/stores/icpunks-custom-tokens.store';
import { icrcCustomTokensStore } from '$icp/stores/icrc-custom-tokens.store';
import { setManyCustomTokens } from '$lib/api/backend.api';
import { ProgressStepsAddToken } from '$lib/enums/progress-steps';
import {
	acceptCustomTokensRefresh,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import type { SaveTokensParams } from '$lib/services/manage-tokens.services';
import { saveCustomTokens } from '$lib/services/save-custom-tokens.services';
import { backendCustomTokens } from '$lib/stores/backend-custom-tokens.store';
import { toastsErrorNoTrace } from '$lib/stores/toasts.store';
import type {
	Dip721SaveCustomToken,
	ErcSaveCustomToken,
	ExtSaveCustomToken,
	IcPunksSaveCustomToken,
	IcrcSaveCustomToken,
	SaveCustomTokenWithKey,
	SplSaveCustomToken
} from '$lib/types/custom-token';
import type { NonEmptyArray } from '$lib/types/utils';
import { toCustomToken } from '$lib/utils/custom-token.utils';
import { processCustomTokens as processSplCustomTokens } from '$sol/services/spl.services';
import { splCustomTokensStore } from '$sol/stores/spl-custom-tokens.store';
import { mockDip721TokenCanisterId } from '$tests/mocks/dip721-tokens.mock';
import {
	mockEthAddress,
	mockEthAddress2,
	mockEthAddress3,
	mockEthAddress4
} from '$tests/mocks/eth.mock';
import { mockExtV2TokenCanisterId } from '$tests/mocks/ext-v2-token.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIndexCanisterId, mockLedgerCanisterId } from '$tests/mocks/ic-tokens.mock';
import { mockIcPunksCanisterId } from '$tests/mocks/icpunks-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockSplAddress } from '$tests/mocks/sol.mock';
import { get } from 'svelte/store';

vi.mock('$lib/api/backend.api', () => ({
	setManyCustomTokens: vi.fn()
}));

vi.mock('$lib/services/custom-tokens.services', () => ({
	loadNetworkCustomTokens: vi.fn()
}));

vi.mock('$lib/stores/toasts.store', () => ({
	toastsErrorNoTrace: vi.fn()
}));

vi.mock('$eth/services/erc20.services', () => ({
	processCustomTokens: vi.fn()
}));

vi.mock('$eth/services/erc721.services', () => ({
	processCustomTokens: vi.fn()
}));

vi.mock('$eth/services/erc4626.services', () => ({
	processCustomTokens: vi.fn()
}));

vi.mock('$eth/services/erc1155.services', () => ({
	processCustomTokens: vi.fn()
}));

vi.mock('$icp/services/icrc.services', () => ({
	loadCustomTokens: vi.fn()
}));

vi.mock('$icp/services/ext.services', () => ({
	loadCustomTokens: vi.fn()
}));

vi.mock('$icp/services/icpunks.services', () => ({
	loadCustomTokens: vi.fn()
}));

vi.mock('$icp/services/icrc7.services', () => ({
	loadCustomTokens: vi.fn()
}));

vi.mock('$sol/services/spl.services', () => ({
	processCustomTokens: vi.fn()
}));

describe('save-custom-tokens.services', () => {
	describe('saveCustomTokens', () => {
		const mockIcrcToken: IcrcSaveCustomToken = {
			ledgerCanisterId: mockLedgerCanisterId,
			indexCanisterId: mockIndexCanisterId
		};
		const mockExtToken: ExtSaveCustomToken = {
			canisterId: mockExtV2TokenCanisterId
		};
		const mockDip721Token: Dip721SaveCustomToken = {
			canisterId: mockDip721TokenCanisterId
		};
		const mockIcPunksToken: IcPunksSaveCustomToken = {
			canisterId: mockIcPunksCanisterId
		};
		const mockErc20Token: ErcSaveCustomToken = {
			address: mockEthAddress,
			chainId: ETHEREUM_NETWORK.chainId
		};
		const mockErc721Token: ErcSaveCustomToken = {
			address: mockEthAddress2,
			chainId: BASE_NETWORK.chainId
		};
		const mockErc4626Token: ErcSaveCustomToken = {
			address: mockEthAddress4,
			chainId: ETHEREUM_NETWORK.chainId
		};
		const mockErc1155Token: ErcSaveCustomToken = {
			address: mockEthAddress3,
			chainId: SEPOLIA_NETWORK.chainId
		};
		const mockSplToken: SplSaveCustomToken = {
			address: mockSplAddress,
			decimals: 8,
			symbol: 'TEST'
		};
		const mockTokens: SaveCustomTokenWithKey[] = [
			{ ...mockIcrcToken, networkKey: 'Icrc', enabled: true },
			{ ...mockExtToken, networkKey: 'ExtV2', enabled: true },
			{ ...mockDip721Token, networkKey: 'Dip721', enabled: true },
			{ ...mockIcPunksToken, networkKey: 'IcPunks', enabled: true },
			{ ...mockErc20Token, networkKey: 'Erc20', enabled: true },
			{ ...mockErc721Token, networkKey: 'Erc721', enabled: true },
			{ ...mockErc4626Token, networkKey: 'Erc4626', enabled: true },
			{ ...mockErc1155Token, networkKey: 'Erc1155', enabled: true },
			{ ...mockSplToken, networkKey: 'SplMainnet', enabled: true }
		];

		const mockProgress = vi.fn();

		const mockParams: SaveTokensParams<SaveCustomTokenWithKey> = {
			progress: mockProgress,
			identity: mockIdentity,
			tokens: mockTokens as NonEmptyArray<SaveCustomTokenWithKey>
		};

		const mockListedTokens = mockTokens.map(toCustomToken);

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(loadNetworkCustomTokens).mockResolvedValue(mockListedTokens);

			vi.spyOn(icrcCustomTokensStore, 'resetByIdentifier');
			vi.spyOn(extCustomTokensStore, 'resetByIdentifier');
			vi.spyOn(dip721CustomTokensStore, 'resetByIdentifier');
			vi.spyOn(icPunksCustomTokensStore, 'resetByIdentifier');
			vi.spyOn(erc20CustomTokensStore, 'resetByIdentifier');
			vi.spyOn(erc721CustomTokensStore, 'resetByIdentifier');
			vi.spyOn(erc4626CustomTokensStore, 'resetByIdentifier');
			vi.spyOn(erc1155CustomTokensStore, 'resetByIdentifier');
			vi.spyOn(splCustomTokensStore, 'resetByIdentifier');
		});

		const icLoaders = [
			loadCustomIcrcTokens,
			loadCustomExtTokens,
			loadCustomIcPunksTokens,
			loadCustomIcrc7Tokens
		];

		const ercSplProcessors = [
			processErc20CustomTokens,
			processErc4626CustomTokens,
			processErc721CustomTokens,
			processErc1155CustomTokens,
			processSplCustomTokens
		];

		const expectAllCustomTokensReloaded = () => {
			expect(loadNetworkCustomTokens).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				certified: true,
				ignoreCacheWriteError: true,
				refresh: expect.any(Number)
			});

			const [[{ refresh }]] = vi.mocked(loadNetworkCustomTokens).mock.calls;

			icLoaders.forEach((load) =>
				expect(load).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					tokens: mockListedTokens,
					refresh
				})
			);

			ercSplProcessors.forEach((process) =>
				expect(process).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					tokens: mockListedTokens,
					certified: true,
					reuseQueryResponse: false,
					refresh
				})
			);
		};

		const expectSavedTokensDropped = () => {
			expect(icrcCustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				mockLedgerCanisterId
			);
			expect(extCustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				mockExtV2TokenCanisterId
			);
			expect(dip721CustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				mockDip721TokenCanisterId
			);
			expect(icPunksCustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				mockIcPunksCanisterId
			);
			expect(erc20CustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				`${mockEthAddress}#${ETHEREUM_NETWORK.chainId}`
			);
			expect(erc4626CustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				`${mockEthAddress4}#${ETHEREUM_NETWORK.chainId}`
			);
			expect(erc721CustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				`${mockEthAddress2}#${BASE_NETWORK.chainId}`
			);
			expect(erc1155CustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				`${mockEthAddress3}#${SEPOLIA_NETWORK.chainId}`
			);
			expect(splCustomTokensStore.resetByIdentifier).toHaveBeenCalledExactlyOnceWith(
				mockSplAddress
			);
		};

		const expectSavedTokensKept = () =>
			[
				icrcCustomTokensStore,
				extCustomTokensStore,
				dip721CustomTokensStore,
				icPunksCustomTokensStore,
				erc20CustomTokensStore,
				erc721CustomTokensStore,
				erc4626CustomTokensStore,
				erc1155CustomTokensStore,
				splCustomTokensStore
			].forEach((store) => expect(store.resetByIdentifier).not.toHaveBeenCalled());

		it('should call the endpoint to set many custom tokens', async () => {
			await saveCustomTokens(mockParams);

			const expectedTokens = mockTokens.map(toCustomToken);

			expect(setManyCustomTokens).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokens: expectedTokens,
				nullishIdentityErrorMessage: en.auth.error.no_internet_identity
			});
		});

		it('should set the progress callback', async () => {
			await saveCustomTokens(mockParams);

			expect(mockProgress).toHaveBeenCalledTimes(2);
			expect(mockProgress).toHaveBeenNthCalledWith(1, ProgressStepsAddToken.SAVE);
			expect(mockProgress).toHaveBeenNthCalledWith(2, ProgressStepsAddToken.UPDATE_UI);
		});

		it('should hide the disabled tokens', async () => {
			const tokens = mockTokens.map((token) => ({
				...token,
				enabled: false
			})) as NonEmptyArray<SaveCustomTokenWithKey>;

			await saveCustomTokens({ ...mockParams, tokens });

			expectSavedTokensDropped();
		});

		it('should reload custom tokens on success', async () => {
			await saveCustomTokens(mockParams);

			expectAllCustomTokensReloaded();
		});

		it('should set the backend custom tokens store to the accepted list, whatever was published while it loaded', async () => {
			vi.mocked(loadNetworkCustomTokens).mockImplementationOnce(() => {
				// An older list published while the save's list loads.
				backendCustomTokens.set(mockListedTokens.slice(1));

				return Promise.resolve(mockListedTokens);
			});

			await saveCustomTokens(mockParams);

			expect(get(backendCustomTokens)).toEqual(mockListedTokens);
		});

		it('should still reload custom tokens when setManyCustomTokens fails', async () => {
			const mockError = new Error('Mocked error when setting tokens');

			vi.mocked(setManyCustomTokens).mockRejectedValueOnce(mockError);

			await expect(saveCustomTokens(mockParams)).rejects.toThrow(mockError);

			expect(mockProgress).toHaveBeenCalledExactlyOnceWith(ProgressStepsAddToken.SAVE);

			expectAllCustomTokensReloaded();
		});

		it('should keep the tokens and not fail the save when the list fails to load', async () => {
			const mockError = new Error('Mocked error when loading the list');

			vi.mocked(loadNetworkCustomTokens).mockRejectedValueOnce(mockError);

			await expect(saveCustomTokens(mockParams)).resolves.toBeUndefined();

			expect(setManyCustomTokens).toHaveBeenCalledOnce();
			expect(toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.init.error.load_token_list },
				err: mockError
			});

			[...icLoaders, ...ercSplProcessors].forEach((process) =>
				expect(process).not.toHaveBeenCalled()
			);

			[
				icrcCustomTokensStore,
				extCustomTokensStore,
				dip721CustomTokensStore,
				icPunksCustomTokensStore,
				erc20CustomTokensStore,
				erc721CustomTokensStore,
				erc4626CustomTokensStore,
				erc1155CustomTokensStore,
				splCustomTokensStore
			].forEach((store) => expect(store.resetByIdentifier).not.toHaveBeenCalled());
		});

		it('should keep the tokens and throw the write error when both the save and the list load fail', async () => {
			const mockError = new Error('Mocked error when setting tokens');

			vi.mocked(setManyCustomTokens).mockRejectedValueOnce(mockError);
			vi.mocked(loadNetworkCustomTokens).mockRejectedValueOnce(
				new Error('Mocked error when loading the list')
			);

			await expect(saveCustomTokens(mockParams)).rejects.toThrow(mockError);

			[
				icrcCustomTokensStore,
				extCustomTokensStore,
				dip721CustomTokensStore,
				icPunksCustomTokensStore,
				erc20CustomTokensStore,
				erc721CustomTokensStore,
				erc4626CustomTokensStore,
				erc1155CustomTokensStore,
				splCustomTokensStore
			].forEach((store) => expect(store.resetByIdentifier).not.toHaveBeenCalled());
		});

		it('should leave the tokens to a refresh that started later and was accepted while the list loaded', async () => {
			let resolveList: (tokens: CustomToken[]) => void = () => {};

			vi.mocked(loadNetworkCustomTokens).mockImplementationOnce(
				() =>
					new Promise<CustomToken[]>((resolve) => {
						resolveList = resolve;
					})
			);

			const saving = saveCustomTokens(mockParams);

			await vi.waitFor(() => expect(loadNetworkCustomTokens).toHaveBeenCalledOnce());

			acceptCustomTokensRefresh(startCustomTokensRefresh());

			resolveList(mockListedTokens);

			await expect(saving).resolves.toBeUndefined();

			[...icLoaders, ...ercSplProcessors].forEach((process) =>
				expect(process).not.toHaveBeenCalled()
			);

			expectSavedTokensKept();
		});

		describe('when the list fails to load while it is pending', () => {
			const mockError = new Error('Mocked error when loading the list');

			let rejectList: (err: Error) => void = () => {};

			beforeEach(() => {
				vi.mocked(loadNetworkCustomTokens).mockImplementationOnce(
					() =>
						new Promise<CustomToken[]>((_, reject) => {
							rejectList = reject;
						})
				);
			});

			it('should show the error when no later refresh was accepted', async () => {
				const saving = saveCustomTokens(mockParams);

				await vi.waitFor(() => expect(loadNetworkCustomTokens).toHaveBeenCalledOnce());

				rejectList(mockError);

				await expect(saving).resolves.toBeUndefined();

				expect(toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.init.error.load_token_list },
					err: mockError
				});
			});

			it('should leave the error and the tokens to a refresh that started later and was accepted', async () => {
				const saving = saveCustomTokens(mockParams);

				await vi.waitFor(() => expect(loadNetworkCustomTokens).toHaveBeenCalledOnce());

				acceptCustomTokensRefresh(startCustomTokensRefresh());

				rejectList(mockError);

				await expect(saving).resolves.toBeUndefined();

				expect(toastsErrorNoTrace).not.toHaveBeenCalled();

				expectSavedTokensKept();
			});
		});
	});
});
