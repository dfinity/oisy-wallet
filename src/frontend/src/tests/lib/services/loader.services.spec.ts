import * as addressEnv from '$env/address.env';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { SOLANA_MAINNET_NETWORK_ID } from '$env/networks/networks.sol.env';
import { XRP_MAINNET_NETWORK_ID } from '$env/networks/networks.xrp.env';
import * as api from '$lib/api/backend.api';
import { allowSigning } from '$lib/api/backend.api';
import { CanisterInternalError } from '$lib/canisters/errors';
import { ALLOWANCE_REQUEST_COOLDOWN_MILLIS, ZERO } from '$lib/constants/app.constants';
import { PLAUSIBLE_EVENTS } from '$lib/enums/plausible';
import { loadAddresses } from '$lib/services/addresses.services';
import { trackEvent, trackRateLimited } from '$lib/services/analytics.services';
import * as authServices from '$lib/services/auth.services';
import { infoSignOut, nullishSignOut, signOut } from '$lib/services/auth.services';
import { loadUserProfile } from '$lib/services/load-user-profile.services';
import { initLoader, initSignerAllowance } from '$lib/services/loader.services';
import { allowanceIssueStore } from '$lib/stores/allowance-issue.store';
import { authStore } from '$lib/stores/auth.store';
import { userProfileStore } from '$lib/stores/user-profile.store';
import type { AllowSigningOutcome } from '$lib/types/api';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	mockNetworksSettings,
	mockUserProfile,
	mockUserSettings
} from '$tests/mocks/user-profile.mock';
import { setupUserNetworksStore } from '$tests/utils/user-networks.test-utils';
import { toNullable } from '@dfinity/utils';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock('$lib/services/load-user-profile.services', () => ({
	loadUserProfile: vi.fn(() => Promise.resolve({ success: true, profileCreated: false }))
}));

vi.mock('$lib/services/addresses.services', () => ({
	loadAddresses: vi.fn(() => Promise.resolve({ success: true }))
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn(),
	trackRateLimited: vi.fn()
}));

describe('loader.services', () => {
	const mockExecutedOutcome: AllowSigningOutcome = {
		response: { status: { Executed: null }, allowed_cycles: 100n }
	};

	const mockRateLimitedOutcome: AllowSigningOutcome = {
		response: { status: { Skipped: null }, allowed_cycles: ZERO },
		rateLimitInfo: { endpoint: 'allow_signing', limiter: 'ALLOW_SIGNING_RATE_LIMITER' }
	};

	describe('initSignerAllowance', () => {
		let apiMock: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();
			vi.resetAllMocks();

			apiMock = vi.spyOn(api, 'allowSigning');

			mockAuthStore();

			Object.defineProperty(window, 'location', {
				writable: true,
				value: {
					href: 'https://oisy.com',
					reload: vi.fn()
				}
			});

			vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
		});

		it('should request the allowance', async () => {
			apiMock.mockResolvedValueOnce(mockExecutedOutcome);

			await initSignerAllowance();

			expect(apiMock).toHaveBeenCalledOnce();
		});

		it('should clear the allowance issue when the request is granted', async () => {
			// Refused a cooldown ago: during the AR cooldown no request is sent.
			vi.useFakeTimers();
			allowanceIssueStore.setRefused();
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			apiMock.mockResolvedValueOnce(mockExecutedOutcome);

			await initSignerAllowance();

			vi.useRealTimers();

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should not track event when not rate limited', async () => {
			apiMock.mockResolvedValueOnce(mockExecutedOutcome);

			await initSignerAllowance();

			expect(trackRateLimited).not.toHaveBeenCalled();
		});

		it('should track rate limited event when rateLimitInfo is present', async () => {
			apiMock.mockResolvedValueOnce(mockRateLimitedOutcome);

			await initSignerAllowance();

			expect(trackRateLimited).toHaveBeenCalledExactlyOnceWith(
				mockRateLimitedOutcome.rateLimitInfo
			);
		});

		it('should count the request at load with its answer', async () => {
			apiMock.mockResolvedValueOnce(mockExecutedOutcome);

			await initSignerAllowance();

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: PLAUSIBLE_EVENTS.OISY_ALLOWANCE_REQUEST,
				metadata: { event_trigger: 'load', event_key: 'granted' }
			});
		});

		it('should resolve when the request fails', async () => {
			apiMock.mockImplementation(() => {
				throw new CanisterInternalError('Test');
			});

			await expect(initSignerAllowance()).resolves.toBeUndefined();
		});

		it('should not sign out when the request fails', async () => {
			apiMock.mockImplementation(() => {
				throw new CanisterInternalError('Test');
			});

			const spySignOut = vi.spyOn(authServices, 'errorSignOut');

			const spy = vi.spyOn(window.location, 'reload');

			await initSignerAllowance();

			expect(spySignOut).not.toHaveBeenCalled();
			expect(spy).not.toHaveBeenCalled();
		});
	});

	describe('initLoader', () => {
		const mockValidateAddresses = vi.fn();
		const mockProgressAndLoad = vi.fn();

		const mockParams = {
			identity: mockIdentity,
			validateAddresses: mockValidateAddresses,
			progressAndLoad: mockProgressAndLoad
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.resetAllMocks();

			vi.spyOn(authServices, 'signOut').mockImplementation(vi.fn());
			vi.spyOn(authServices, 'infoSignOut').mockImplementation(vi.fn());
			vi.spyOn(authServices, 'nullishSignOut').mockImplementation(vi.fn());
			vi.spyOn(api, 'allowSigning').mockResolvedValue(mockExecutedOutcome);

			setupUserNetworksStore('allEnabled');

			mockAuthStore(mockIdentity);
			authStore.setForTesting(mockIdentity);
		});

		it('should sign out if the identity is nullish', async () => {
			await initLoader({ ...mockParams, identity: null });

			expect(nullishSignOut).toHaveBeenCalledOnce();
		});

		it('should load the user profile', async () => {
			await initLoader(mockParams);

			expect(loadUserProfile).toHaveBeenCalledOnce();
			expect(loadUserProfile).toHaveBeenNthCalledWith(1, { identity: mockIdentity });
		});

		it('should sign out if the user profile is not loaded', async () => {
			vi.mocked(loadUserProfile).mockResolvedValueOnce({
				success: false,
				err: 'unknown',
				profileCreated: false
			});

			await initLoader(mockParams);

			expect(signOut).toHaveBeenCalledOnce();
		});

		it('should sign out via infoSignOut when signups are closed', async () => {
			vi.mocked(loadUserProfile).mockResolvedValueOnce({
				success: false,
				err: 'signups-closed',
				profileCreated: false
			});

			await initLoader(mockParams);

			expect(infoSignOut).toHaveBeenCalledExactlyOnceWith({
				text: expect.stringMatching(/sign-?ups/i),
				source: 'signups-closed'
			});
			expect(signOut).not.toHaveBeenCalled();
		});

		it('should await the signer allowance when the profile was just created', async () => {
			vi.spyOn(addressEnv, 'FRONTEND_DERIVATION_ENABLED', 'get').mockReturnValue(true);
			vi.mocked(loadUserProfile).mockResolvedValueOnce({
				success: true,
				profileCreated: true
			});
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			vi.spyOn(api, 'allowSigning').mockReturnValueOnce(pending.promise);

			const loading = initLoader(mockParams);

			await vi.waitFor(() => expect(allowSigning).toHaveBeenCalledOnce());

			// Awaited: the wallet workers do not start before the allowance request is answered.
			expect(loadAddresses).not.toHaveBeenCalled();

			pending.resolve(mockExecutedOutcome);
			await loading;

			expect(loadAddresses).toHaveBeenCalledOnce();
		});

		it('should carry on without signing out when the signer allowance fails for a just-created profile', async () => {
			vi.spyOn(addressEnv, 'FRONTEND_DERIVATION_ENABLED', 'get').mockReturnValue(true);
			const spyErrorSignOut = vi.spyOn(authServices, 'errorSignOut').mockImplementation(vi.fn());
			vi.mocked(loadUserProfile).mockResolvedValueOnce({
				success: true,
				profileCreated: true
			});
			vi.spyOn(api, 'allowSigning').mockRejectedValueOnce(new Error('no allowance'));

			await initLoader(mockParams);

			expect(spyErrorSignOut).not.toHaveBeenCalled();
			expect(signOut).not.toHaveBeenCalled();
			expect(loadAddresses).toHaveBeenCalledOnce();
		});

		it('should not await the signer allowance for a returning user', async () => {
			vi.spyOn(addressEnv, 'FRONTEND_DERIVATION_ENABLED', 'get').mockReturnValue(true);
			vi.mocked(loadUserProfile).mockResolvedValueOnce({
				success: true,
				profileCreated: false
			});
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			vi.spyOn(api, 'allowSigning').mockReturnValueOnce(pending.promise);

			await initLoader(mockParams);

			expect(loadAddresses).toHaveBeenCalledOnce();

			pending.resolve(mockExecutedOutcome);
		});

		it('should load addresses from the backend', async () => {
			await initLoader(mockParams);

			expect(allowSigning).toHaveBeenCalledOnce();
			expect(allowSigning).toHaveBeenNthCalledWith(1, {
				identity: mockIdentity,
				iiDelegationChain: []
			});

			expect(loadAddresses).toHaveBeenCalledOnce();
			expect(loadAddresses).toHaveBeenNthCalledWith(1, [
				BTC_MAINNET_NETWORK_ID,
				ETHEREUM_NETWORK_ID,
				SOLANA_MAINNET_NETWORK_ID,
				XRP_MAINNET_NETWORK_ID
			]);
		});

		it('should load addresses from the backend only for enabled networks', async () => {
			userProfileStore.set({
				certified: false,
				profile: {
					...mockUserProfile,
					settings: toNullable({
						...mockUserSettings,
						networks: {
							...mockNetworksSettings,
							testnets: { show_testnets: true },
							networks: [
								[{ BitcoinMainnet: null }, { enabled: false, is_testnet: false }],
								[{ EthereumMainnet: null }, { enabled: false, is_testnet: false }],
								[{ BaseMainnet: null }, { enabled: false, is_testnet: false }],
								[{ BscMainnet: null }, { enabled: false, is_testnet: false }],
								[{ PolygonMainnet: null }, { enabled: false, is_testnet: false }],
								[{ ArbitrumMainnet: null }, { enabled: false, is_testnet: false }],
								[{ RobinhoodMainnet: null }, { enabled: false, is_testnet: false }],
								[{ SolanaMainnet: null }, { enabled: true, is_testnet: false }],
								[{ XrpMainnet: null }, { enabled: false, is_testnet: false }]
							]
						}
					})
				}
			});

			await initLoader(mockParams);

			expect(allowSigning).toHaveBeenCalledOnce();
			expect(allowSigning).toHaveBeenNthCalledWith(1, {
				identity: mockIdentity,
				iiDelegationChain: []
			});

			expect(loadAddresses).toHaveBeenCalledOnce();
			expect(loadAddresses).toHaveBeenNthCalledWith(1, [SOLANA_MAINNET_NETWORK_ID]);
		});

		it('should load Ethereum address from the backend if even only one EVM network is enabled', async () => {
			userProfileStore.set({
				certified: false,
				profile: {
					...mockUserProfile,
					settings: toNullable({
						...mockUserSettings,
						networks: {
							...mockNetworksSettings,
							testnets: { show_testnets: true },
							networks: [
								[{ BitcoinMainnet: null }, { enabled: false, is_testnet: false }],
								[{ EthereumMainnet: null }, { enabled: false, is_testnet: false }],
								[{ BaseMainnet: null }, { enabled: true, is_testnet: false }],
								[{ BscMainnet: null }, { enabled: false, is_testnet: false }],
								[{ SolanaMainnet: null }, { enabled: false, is_testnet: false }],
								[{ XrpMainnet: null }, { enabled: false, is_testnet: false }]
							]
						}
					})
				}
			});

			await initLoader(mockParams);

			expect(allowSigning).toHaveBeenCalledOnce();
			expect(allowSigning).toHaveBeenNthCalledWith(1, {
				identity: mockIdentity,
				iiDelegationChain: []
			});

			expect(loadAddresses).toHaveBeenCalledOnce();
			expect(loadAddresses).toHaveBeenNthCalledWith(1, [ETHEREUM_NETWORK_ID]);
		});

		it('should not load addresses from the backend if all networks are disabled', async () => {
			setupUserNetworksStore('allDisabled');

			await initLoader(mockParams);

			expect(allowSigning).toHaveBeenCalledOnce();
			expect(allowSigning).toHaveBeenNthCalledWith(1, {
				identity: mockIdentity,
				iiDelegationChain: []
			});

			expect(loadAddresses).toHaveBeenCalledOnce();
			expect(loadAddresses).toHaveBeenNthCalledWith(1, []);
		});
	});
});
