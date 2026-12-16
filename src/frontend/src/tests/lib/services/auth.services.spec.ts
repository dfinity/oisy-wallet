import { walletConnectPaired } from '$eth/stores/wallet-connect.store';
import {
	TRACK_LOCK_MODE_ACTIVATED,
	TRACK_SIGN_OUT_ERROR,
	TRACK_SIGN_OUT_SUCCESS,
	TRACK_SIGN_OUT_WITH_WARNING
} from '$lib/constants/analytics.constants';
import { PARAM_DELETE_IDB_CACHE } from '$lib/constants/routes.constants';
import { WALLET_CONNECT_SESSIONS_OWNER_KEY } from '$lib/constants/wallet-connect.constants';
import { disconnectSavedSessions } from '$lib/providers/wallet-connect.providers';
import { trackEvent } from '$lib/services/analytics.services';
import {
	errorSignOut,
	idleSignOut,
	infoSignOut,
	lockSession,
	nullishSignOut,
	signIn,
	signOut,
	warnSignOut
} from '$lib/services/auth.services';
import { authStore } from '$lib/stores/auth.store';
import { AUTH_LOCK_KEY } from '$lib/stores/locked.store';
import { Theme } from '$lib/types/theme';
import * as eventsUtils from '$lib/utils/events.utils';
import { emit } from '$lib/utils/events.utils';
import { loadSwapSlippage, saveSwapSlippage } from '$lib/utils/swap-slippage-storage.utils';
import { LOCALSTORAGE_THEME_KEY } from '$lib/utils/theme.utils';
import * as timeUtils from '$lib/utils/time.utils';
import { randomWait } from '$lib/utils/time.utils';
import en from '$tests/mocks/i18n.mock';
import { mockPrincipal, mockPrincipal2 } from '$tests/mocks/identity.mock';
import * as idbKeyval from 'idb-keyval';
import type { MockInstance } from 'vitest';

vi.mock('$lib/utils/time.utils', () => ({
	randomWait: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn()
}));

vi.mock('$lib/providers/wallet-connect.providers', () => ({
	disconnectSavedSessions: vi.fn()
}));

const signerPermissionsKeys = [
	`oisy_signer_https://hello.com_${mockPrincipal.toText()}`,
	`oisy_signer_https://world.com_${mockPrincipal2.toText()}`
];

const mockLocalStorage = () => {
	signerPermissionsKeys.forEach((key) => localStorage.setItem(key, JSON.stringify({ scopes: [] })));
	localStorage.setItem(LOCALSTORAGE_THEME_KEY, JSON.stringify(Theme.DARK));
};

const expectOnlySignerPermissionsRemoved = () => {
	signerPermissionsKeys.forEach((key) => expect(localStorage.getItem(key)).toBeNull());

	expect(localStorage.getItem(LOCALSTORAGE_THEME_KEY)).toEqual(JSON.stringify(Theme.DARK));
};

const rootLocation = 'https://oisy.com/';
const activityLocation = 'https://oisy.com/activity';

const mockLocation = (url: string) => {
	Object.defineProperty(window, 'location', {
		writable: true,
		value: {
			href: url,
			reload: vi.fn()
		}
	});
};

describe('auth.services', () => {
	let signOutSpy: MockInstance;

	beforeEach(() => {
		vi.clearAllMocks();

		signOutSpy = vi.spyOn(authStore, 'signOut');

		vi.spyOn(eventsUtils, 'emit');

		vi.spyOn(timeUtils, 'randomWait').mockImplementation(vi.fn());

		vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

		mockLocation(rootLocation);

		localStorage.clear();
		sessionStorage.clear();
	});

	describe('signIn', () => {
		it('should forget the swap slippage saved before', async () => {
			vi.spyOn(authStore, 'signIn').mockResolvedValue(undefined);

			saveSwapSlippage('8');

			const { success } = await signIn({});

			expect(success).toBe('ok');
			expect(loadSwapSlippage()).toBeUndefined();
		});

		it('should keep the swap slippage when the sign-in is cancelled', async () => {
			vi.spyOn(authStore, 'signIn').mockRejectedValue('UserInterrupt');

			saveSwapSlippage('8');

			const { success } = await signIn({});

			expect(success).toBe('cancelled');
			expect(loadSwapSlippage()).toBe(8);
		});

		it('should not end the saved WalletConnect sessions', async () => {
			vi.spyOn(authStore, 'signIn').mockResolvedValue(undefined);

			localStorage.setItem(
				WALLET_CONNECT_SESSIONS_OWNER_KEY,
				JSON.stringify(mockPrincipal.toText())
			);

			await signIn({});

			expect(disconnectSavedSessions).not.toHaveBeenCalled();
		});
	});

	describe('signOut', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should call the signOut function of the authStore without resetting the url', async () => {
			mockLocation(activityLocation);

			await signOut({});

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(activityLocation);
		});

		it('should call the signOut function of the authStore and resetting the url', async () => {
			vi.mock('$lib/utils/nav.utils', () => ({
				gotoReplaceRoot: () => mockLocation(rootLocation)
			}));

			mockLocation(activityLocation);

			expect(window.location.href).toEqual(activityLocation);

			await signOut({ resetUrl: true });

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(rootLocation);
		});

		it('should call the signOut function of the authStore and clear the session storage', async () => {
			sessionStorage.setItem('key', 'value');

			expect(sessionStorage.getItem('key')).toEqual('value');

			await signOut({});

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(sessionStorage.getItem('key')).toBeNull();
		});

		it('should remove the signer permissions and keep the other local storage entries', async () => {
			mockLocalStorage();

			await signOut({});

			expectOnlySignerPermissionsRemoved();
		});

		it('should forget the owner of the saved dApp connections', async () => {
			localStorage.setItem(
				WALLET_CONNECT_SESSIONS_OWNER_KEY,
				JSON.stringify(mockPrincipal.toText())
			);

			await signOut({});

			expect(localStorage.getItem(WALLET_CONNECT_SESSIONS_OWNER_KEY)).toBeNull();
		});

		it('should end the saved WalletConnect sessions before it forgets their owner', async () => {
			const owner = JSON.stringify(mockPrincipal.toText());

			localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, owner);

			let ownerWhenEnded: string | null = null;

			vi.mocked(disconnectSavedSessions).mockImplementationOnce(() => {
				ownerWhenEnded = localStorage.getItem(WALLET_CONNECT_SESSIONS_OWNER_KEY);

				return Promise.resolve();
			});

			await signOut({});

			expect(disconnectSavedSessions).toHaveBeenCalledOnce();
			expect(ownerWhenEnded).toBe(owner);
		});

		it('should wait at most 10 seconds for the saved WalletConnect sessions to end', async () => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

			try {
				vi.mocked(disconnectSavedSessions).mockReturnValueOnce(new Promise(() => {}));

				const signingOut = signOut({});

				await vi.advanceTimersByTimeAsync(9_999);

				expect(signOutSpy).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1);

				await signingOut;

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			} finally {
				vi.useRealTimers();
			}
		});

		it('should sign out when the saved WalletConnect sessions cannot be ended', async () => {
			vi.mocked(disconnectSavedSessions).mockRejectedValueOnce(new Error('Offline'));

			await signOut({});

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
		});

		it('should clean the IDB storage for all principals', async () => {
			await signOut({});

			// 1 tokens + 4 txs + 1 Solana transaction details + 1 balance
			expect(idbKeyval.clear).toHaveBeenCalledTimes(7);
		});

		it("should disconnect WalletConnect's session", async () => {
			await signOut({});

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
		});

		it("should wait for WalletConnect's session to be disconnected", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			let i = 0;
			vi.spyOn(timeUtils, 'randomWait').mockImplementation(async () => {
				i++;
				if (i >= maxSeconds / 2) {
					walletConnectPaired.set(false);
				}
				await Promise.resolve();
			});

			await signOut({});

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds / 2);

			Array.from({ length: maxSeconds / 2 }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it("should wait for WalletConnect's session to be disconnected for a maximum 10 seconds", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			await signOut({});

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds);

			Array.from({ length: maxSeconds }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it('should track the sign out event', async () => {
			await signOut({});

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: TRACK_SIGN_OUT_SUCCESS,
				metadata: {
					reason: 'user',
					level: '',
					text: '',
					source: '',
					resetUrl: 'false',
					clearStorages: 'true'
				}
			});
		});

		it('should not append a message to the reload URL', async () => {
			await signOut({});

			expect(window.history.replaceState).toHaveBeenCalledExactlyOnceWith(
				{},
				'',
				new URL(`${rootLocation}?${PARAM_DELETE_IDB_CACHE}=true`)
			);
		});
	});

	describe('errorSignOut', () => {
		const mockText = 'An error occurred';

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should call the signOut function of the authStore without resetting the url', async () => {
			mockLocation(activityLocation);

			expect(window.location.href).toEqual(activityLocation);

			await errorSignOut(mockText);

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(activityLocation);
		});

		it('should call the signOut function of the authStore and clear the session storage', async () => {
			sessionStorage.setItem('key', 'value');

			expect(sessionStorage.getItem('key')).toEqual('value');

			await errorSignOut(mockText);

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(sessionStorage.getItem('key')).toBeNull();
		});

		it('should remove the signer permissions and keep the other local storage entries', async () => {
			mockLocalStorage();

			await errorSignOut(mockText);

			expectOnlySignerPermissionsRemoved();
		});

		it('should clean the IDB storage for all principals', async () => {
			await errorSignOut(mockText);

			// 1 tokens + 4 txs + 1 Solana transaction details + 1 balance
			expect(idbKeyval.clear).toHaveBeenCalledTimes(7);
		});

		it("should disconnect WalletConnect's session", async () => {
			await errorSignOut(mockText);

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
		});

		it("should wait for WalletConnect's session to be disconnected", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			let i = 0;
			vi.spyOn(timeUtils, 'randomWait').mockImplementation(async () => {
				i++;
				if (i >= maxSeconds / 2) {
					walletConnectPaired.set(false);
				}
				await Promise.resolve();
			});

			await errorSignOut(mockText);

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds / 2);

			Array.from({ length: maxSeconds / 2 }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it("should wait for WalletConnect's session to be disconnected for a maximum 10 seconds", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			await errorSignOut(mockText);

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds);

			Array.from({ length: maxSeconds }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it('should track the sign out event', async () => {
			await errorSignOut(mockText);

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: TRACK_SIGN_OUT_ERROR,
				metadata: {
					reason: 'error',
					level: 'error',
					text: mockText,
					source: 'app',
					resetUrl: 'false',
					clearStorages: 'true'
				}
			});
		});

		it('should append a message to the reload URL', async () => {
			await errorSignOut(mockText);

			expect(window.history.replaceState).toHaveBeenCalledExactlyOnceWith(
				{},
				'',
				new URL(
					`${rootLocation}?msg=${encodeURI(encodeURI(mockText))}&level=error&${PARAM_DELETE_IDB_CACHE}=true`
				)
			);
		});
	});

	describe('warnSignOut', () => {
		const mockText = 'A warning occurred';

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should call the signOut function of the authStore without resetting the url', async () => {
			mockLocation(activityLocation);

			expect(window.location.href).toEqual(activityLocation);

			await warnSignOut(mockText);

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(activityLocation);
		});

		it('should call the signOut function of the authStore and clear the session storage', async () => {
			sessionStorage.setItem('key', 'value');

			expect(sessionStorage.getItem('key')).toEqual('value');

			await warnSignOut(mockText);

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(sessionStorage.getItem('key')).toBeNull();
		});

		it('should remove the signer permissions and keep the other local storage entries', async () => {
			mockLocalStorage();

			await warnSignOut(mockText);

			expectOnlySignerPermissionsRemoved();
		});

		it('should clean the IDB storage for all principals', async () => {
			await warnSignOut(mockText);

			// 1 tokens + 4 txs + 1 Solana transaction details + 1 balance
			expect(idbKeyval.clear).toHaveBeenCalledTimes(7);
		});

		it("should disconnect WalletConnect's session", async () => {
			await warnSignOut(mockText);

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
		});

		it("should wait for WalletConnect's session to be disconnected", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			let i = 0;
			vi.spyOn(timeUtils, 'randomWait').mockImplementation(async () => {
				i++;
				if (i >= maxSeconds / 2) {
					walletConnectPaired.set(false);
				}
				await Promise.resolve();
			});

			await warnSignOut(mockText);

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds / 2);

			Array.from({ length: maxSeconds / 2 }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it("should wait for WalletConnect's session to be disconnected for a maximum 10 seconds", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			await warnSignOut(mockText);

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds);

			Array.from({ length: maxSeconds }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it('should track the sign out event', async () => {
			await warnSignOut(mockText);

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: TRACK_SIGN_OUT_WITH_WARNING,
				metadata: {
					reason: 'warning',
					level: 'warn',
					text: mockText,
					source: 'app',
					resetUrl: 'false',
					clearStorages: 'true'
				}
			});
		});

		it('should append a message to the reload URL', async () => {
			await warnSignOut(mockText);

			expect(window.history.replaceState).toHaveBeenCalledExactlyOnceWith(
				{},
				'',
				new URL(
					`${rootLocation}?msg=${encodeURI(encodeURI(mockText))}&level=warn&${PARAM_DELETE_IDB_CACHE}=true`
				)
			);
		});
	});

	describe('infoSignOut', () => {
		const mockText = 'New sign-ups are currently restricted.';

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should remove the signer permissions and keep the other local storage entries', async () => {
			mockLocalStorage();

			await infoSignOut({ text: mockText });

			expectOnlySignerPermissionsRemoved();
		});

		it('should track the sign out event with the provided source', async () => {
			await infoSignOut({ text: mockText, source: 'signups-closed' });

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: TRACK_SIGN_OUT_SUCCESS,
				metadata: {
					reason: 'info',
					level: '',
					text: mockText,
					source: 'signups-closed',
					resetUrl: 'false',
					clearStorages: 'true'
				}
			});
		});

		it('should append the message to the reload URL with level=info', async () => {
			await infoSignOut({ text: mockText });

			expect(window.history.replaceState).toHaveBeenCalledExactlyOnceWith(
				{},
				'',
				new URL(
					`${rootLocation}?msg=${encodeURI(encodeURI(mockText))}&level=info&${PARAM_DELETE_IDB_CACHE}=true`
				)
			);
		});
	});

	describe('nullishSignOut', () => {
		const expectedText = en.auth.warning.not_signed_in;

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should call the signOut function of the authStore without resetting the url', async () => {
			mockLocation(activityLocation);

			expect(window.location.href).toEqual(activityLocation);

			await nullishSignOut();

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(activityLocation);
		});

		it('should call the signOut function of the authStore and clear the session storage', async () => {
			sessionStorage.setItem('key', 'value');

			expect(sessionStorage.getItem('key')).toEqual('value');

			await nullishSignOut();

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(sessionStorage.getItem('key')).toBeNull();
		});

		it('should remove the signer permissions and keep the other local storage entries', async () => {
			mockLocalStorage();

			await nullishSignOut();

			expectOnlySignerPermissionsRemoved();
		});

		it('should clean the IDB storage for all principals', async () => {
			await nullishSignOut();

			// 1 tokens + 4 txs + 1 Solana transaction details + 1 balance
			expect(idbKeyval.clear).toHaveBeenCalledTimes(7);
		});

		it("should disconnect WalletConnect's session", async () => {
			await nullishSignOut();

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
		});

		it("should wait for WalletConnect's session to be disconnected", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			let i = 0;
			vi.spyOn(timeUtils, 'randomWait').mockImplementation(async () => {
				i++;
				if (i >= maxSeconds / 2) {
					walletConnectPaired.set(false);
				}
				await Promise.resolve();
			});

			await nullishSignOut();

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds / 2);

			Array.from({ length: maxSeconds / 2 }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it("should wait for WalletConnect's session to be disconnected for a maximum 10 seconds", async () => {
			const maxSeconds = 10;

			walletConnectPaired.set(true);

			await nullishSignOut();

			expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });

			expect(randomWait).toHaveBeenCalledTimes(maxSeconds);

			Array.from({ length: maxSeconds }).forEach((_, i) => {
				expect(randomWait).toHaveBeenNthCalledWith(i + 1, { min: 1000, max: 1000 });
			});
		});

		it('should track the sign out event', async () => {
			await nullishSignOut();

			expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
				name: TRACK_SIGN_OUT_WITH_WARNING,
				metadata: {
					reason: 'warning',
					level: 'warn',
					text: expectedText,
					source: 'app',
					resetUrl: 'false',
					clearStorages: 'true'
				}
			});
		});

		it('should append a message to the reload URL', async () => {
			await nullishSignOut();

			expect(window.history.replaceState).toHaveBeenCalledExactlyOnceWith(
				{},
				'',
				new URL(
					`${rootLocation}?msg=${encodeURI(encodeURI(expectedText))}&level=warn&${PARAM_DELETE_IDB_CACHE}=true`
				)
			);
		});
	});

	describe('idleSignOut', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		describe('when the session is not locked and the delegation expired', () => {
			beforeEach(() => {
				localStorage.setItem(AUTH_LOCK_KEY, 'false');
			});

			it('should call the signOut function of the authStore without resetting the url', async () => {
				mockLocation(activityLocation);

				expect(window.location.href).toEqual(activityLocation);

				await idleSignOut({ delegationExpired: true });

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
				expect(window.location.href).toEqual(activityLocation);
			});

			it('should call the signOut function of the authStore and clear the session storage', async () => {
				sessionStorage.setItem('key', 'value');

				expect(sessionStorage.getItem('key')).toEqual('value');

				await idleSignOut({ delegationExpired: true });

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
				expect(sessionStorage.getItem('key')).toBeNull();
			});

			it('should remove the signer permissions and keep the other local storage entries', async () => {
				mockLocalStorage();

				await idleSignOut({ delegationExpired: true });

				expectOnlySignerPermissionsRemoved();
			});

			it('should not clean the IDB storage for all principals', async () => {
				await idleSignOut({ delegationExpired: true });

				expect(idbKeyval.clear).not.toHaveBeenCalled();
			});

			it("should keep WalletConnect's sessions connected", async () => {
				walletConnectPaired.set(true);

				await idleSignOut({ delegationExpired: true });

				expect(emit).not.toHaveBeenCalledWith({ message: 'oisyDisconnectWalletConnect' });
				expect(randomWait).not.toHaveBeenCalled();
				expect(disconnectSavedSessions).not.toHaveBeenCalled();

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();

				walletConnectPaired.set(false);
			});

			it('should lock the wallet because the session expired', async () => {
				await idleSignOut({ delegationExpired: true });

				expect(localStorage.getItem(AUTH_LOCK_KEY)).toEqual(JSON.stringify('expired'));
			});

			it('should track the lock event', async () => {
				await idleSignOut({ delegationExpired: true });

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_LOCK_MODE_ACTIVATED,
					metadata: {
						locked: 'true',
						source: 'session expired'
					}
				});
			});

			it('should not append a message to the reload URL', async () => {
				await idleSignOut({ delegationExpired: true });

				expect(window.history.replaceState).not.toHaveBeenCalled();
			});
		});

		describe('when the session expires while a sign-out waits for the dApps to disconnect', () => {
			beforeEach(() => {
				localStorage.setItem(AUTH_LOCK_KEY, 'false');
			});

			const expireWhileSigningOut = async () => {
				let resumeSignOut = () => {};

				walletConnectPaired.set(true);

				vi.mocked(randomWait).mockImplementationOnce(
					() => new Promise<void>((resolve) => (resumeSignOut = () => resolve()))
				);

				const signingOut = signOut({});

				const expiring = idleSignOut({ delegationExpired: true });

				walletConnectPaired.set(false);

				resumeSignOut();

				await Promise.allSettled([signingOut, expiring]);
			};

			it('should leave the session to the sign-out', async () => {
				await expireWhileSigningOut();

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
				expect(localStorage.getItem(AUTH_LOCK_KEY)).toBe('false');
			});

			it('should lock the wallet when the sign-out fails', async () => {
				signOutSpy.mockRejectedValueOnce(new Error('Sign-out failed'));

				await expireWhileSigningOut();

				expect(signOutSpy).toHaveBeenCalledTimes(2);
				expect(localStorage.getItem(AUTH_LOCK_KEY)).toEqual(JSON.stringify('expired'));
			});
		});

		// Another tab signed out, or loaded with an expired session: only a sign-out forgets the owner of
		// the saved dApp connections.
		describe('when the delegation is gone and no lock is stored', () => {
			beforeEach(() => {
				localStorage.setItem(AUTH_LOCK_KEY, 'false');
			});

			it('should call the signOut function of the authStore', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			});

			it('should not clean the IDB storage for all principals', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(idbKeyval.clear).not.toHaveBeenCalled();
			});

			it('should not lock the wallet', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(localStorage.getItem(AUTH_LOCK_KEY)).toEqual('false');
			});

			it("should disconnect WalletConnect's session when no owner of the saved dApp connections is recorded", async () => {
				await idleSignOut({ delegationExpired: false });

				expect(emit).toHaveBeenCalledExactlyOnceWith({ message: 'oisyDisconnectWalletConnect' });
			});

			it("should keep WalletConnect's sessions connected while the owner of the saved dApp connections is recorded", async () => {
				const owner = JSON.stringify(mockPrincipal.toText());

				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, owner);

				walletConnectPaired.set(true);

				await idleSignOut({ delegationExpired: false });

				expect(emit).not.toHaveBeenCalledWith({ message: 'oisyDisconnectWalletConnect' });
				expect(randomWait).not.toHaveBeenCalled();
				expect(disconnectSavedSessions).not.toHaveBeenCalled();
				expect(localStorage.getItem(WALLET_CONNECT_SESSIONS_OWNER_KEY)).toBe(owner);

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();

				walletConnectPaired.set(false);
			});

			it('should not track a lock event', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(trackEvent).not.toHaveBeenCalled();
			});

			it('should not append a message to the reload URL', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(window.history.replaceState).not.toHaveBeenCalled();
			});
		});

		describe.each([true, false])(
			'when the session already expired in another tab (delegation expired %s)',
			(delegationExpired) => {
				beforeEach(() => {
					localStorage.setItem(AUTH_LOCK_KEY, JSON.stringify('expired'));
				});

				it('should keep the wallet locked because the session expired', async () => {
					await idleSignOut({ delegationExpired });

					expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
					expect(localStorage.getItem(AUTH_LOCK_KEY)).toEqual(JSON.stringify('expired'));
				});

				it('should not append a message to the reload URL', async () => {
					await idleSignOut({ delegationExpired });

					expect(window.history.replaceState).not.toHaveBeenCalled();
				});
			}
		);

		describe.each([
			{ stored: 'before the lock reason', storedLock: 'true' },
			{ stored: 'with the lock reason', storedLock: JSON.stringify('lock') }
		])('when the session is locked (stored $stored)', ({ storedLock }) => {
			const expectedText = en.auth.message.session_locked;

			beforeEach(() => {
				localStorage.setItem(AUTH_LOCK_KEY, storedLock);
			});

			it('should keep the lock as stored', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(localStorage.getItem(AUTH_LOCK_KEY)).toEqual(storedLock);
			});

			it('should call the signOut function of the authStore without resetting the url', async () => {
				mockLocation(activityLocation);

				expect(window.location.href).toEqual(activityLocation);

				await idleSignOut({ delegationExpired: false });

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
				expect(window.location.href).toEqual(activityLocation);
			});

			it('should call the signOut function of the authStore and clear the session storage', async () => {
				sessionStorage.setItem('key', 'value');

				expect(sessionStorage.getItem('key')).toEqual('value');

				await idleSignOut({ delegationExpired: false });

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
				expect(sessionStorage.getItem('key')).toBeNull();
			});

			it('should remove the signer permissions and keep the other local storage entries', async () => {
				mockLocalStorage();

				await idleSignOut({ delegationExpired: false });

				expectOnlySignerPermissionsRemoved();
			});

			it('should not clean the IDB storage for all principals', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(idbKeyval.clear).not.toHaveBeenCalled();
			});

			it("should keep WalletConnect's sessions connected", async () => {
				walletConnectPaired.set(true);

				await idleSignOut({ delegationExpired: false });

				expect(emit).not.toHaveBeenCalledWith({ message: 'oisyDisconnectWalletConnect' });
				expect(randomWait).not.toHaveBeenCalled();
				expect(disconnectSavedSessions).not.toHaveBeenCalled();

				expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();

				walletConnectPaired.set(false);
			});

			it('should track the sign out event', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_SIGN_OUT_WITH_WARNING,
					metadata: {
						reason: 'session_locked',
						level: 'info',
						text: expectedText,
						clearStorages: 'false'
					}
				});
			});

			it('should append a message to the reload URL', async () => {
				await idleSignOut({ delegationExpired: false });

				expect(window.history.replaceState).toHaveBeenCalledExactlyOnceWith(
					{},
					'',
					new URL(`${rootLocation}?msg=${encodeURI(encodeURI(expectedText))}&level=info`)
				);
			});
		});
	});

	describe('lockSession', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should call the signOut function of the authStore without resetting the url', async () => {
			mockLocation(activityLocation);

			await lockSession({});

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(activityLocation);
		});

		it('should call the signOut function of the authStore and resetting the url', async () => {
			vi.mock('$lib/utils/nav.utils', () => ({
				gotoReplaceRoot: () => mockLocation(rootLocation)
			}));

			mockLocation(activityLocation);

			expect(window.location.href).toEqual(activityLocation);

			await lockSession({ resetUrl: true });

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(window.location.href).toEqual(rootLocation);
		});

		it('should call the signOut function of the authStore and clear the session storage', async () => {
			sessionStorage.setItem('key', 'value');

			expect(sessionStorage.getItem('key')).toEqual('value');

			await lockSession({});

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();
			expect(sessionStorage.getItem('key')).toBeNull();
		});

		it('should remove the signer permissions and keep the other local storage entries', async () => {
			mockLocalStorage();

			await lockSession({});

			expectOnlySignerPermissionsRemoved();
		});

		it('should keep the owner of the saved dApp connections', async () => {
			const owner = JSON.stringify(mockPrincipal.toText());

			localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, owner);

			await lockSession({});

			expect(localStorage.getItem(WALLET_CONNECT_SESSIONS_OWNER_KEY)).toBe(owner);
		});

		it('should not clean the IDB storage for all principals', async () => {
			await lockSession({});

			expect(idbKeyval.clear).not.toHaveBeenCalled();
		});

		it("should keep WalletConnect's sessions connected", async () => {
			walletConnectPaired.set(true);

			await lockSession({});

			expect(emit).not.toHaveBeenCalledWith({ message: 'oisyDisconnectWalletConnect' });
			expect(randomWait).not.toHaveBeenCalled();
			expect(disconnectSavedSessions).not.toHaveBeenCalled();

			expect(signOutSpy).toHaveBeenCalledExactlyOnceWith();

			walletConnectPaired.set(false);
		});

		// The lock reloads the page on the lock page, where WalletConnect does not run.
		it('should leave the saved WalletConnect sessions to a sign-out from the lock page', async () => {
			localStorage.setItem(
				WALLET_CONNECT_SESSIONS_OWNER_KEY,
				JSON.stringify(mockPrincipal.toText())
			);

			await lockSession({});

			expect(disconnectSavedSessions).not.toHaveBeenCalled();

			await signOut({ source: 'lock-page' });

			expect(disconnectSavedSessions).toHaveBeenCalledOnce();
			expect(localStorage.getItem(WALLET_CONNECT_SESSIONS_OWNER_KEY)).toBeNull();
		});

		it('should not track the sign out event', async () => {
			await lockSession({});

			expect(trackEvent).not.toHaveBeenCalled();
		});

		it('should not append a message to the reload URL', async () => {
			await lockSession({});

			expect(window.history.replaceState).not.toHaveBeenCalled();
		});
	});

	describe.todo('displayAndCleanLogoutMsg', () => {});
});
