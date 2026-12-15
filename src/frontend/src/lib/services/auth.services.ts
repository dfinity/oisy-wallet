import { browser } from '$app/environment';
import { walletConnectPaired } from '$eth/stores/wallet-connect.store';
import { clearIdbPrivateIcp } from '$icp/services/private-icp.services';
import { clearIdbBalances } from '$lib/api/idb-balances.api';
import { clearIdbAllCustomTokens } from '$lib/api/idb-tokens.api';
import {
	clearIdbBtcTransactions,
	clearIdbEthTransactions,
	clearIdbIcTransactions,
	clearIdbSolTransactions
} from '$lib/api/idb-transactions.api';
import { deleteIdbAllOisyRelated } from '$lib/api/idb.api';
import {
	TRACK_COUNT_SIGN_IN_SUCCESS,
	TRACK_SIGN_IN_CANCELLED_COUNT,
	TRACK_SIGN_IN_ERROR_COUNT,
	TRACK_SIGN_IN_UNDEFINED_AUTH_CLIENT_ERROR,
	TRACK_SIGN_OUT_ERROR,
	TRACK_SIGN_OUT_SUCCESS,
	TRACK_SIGN_OUT_WITH_WARNING
} from '$lib/constants/analytics.constants';
import { PARAM_DELETE_IDB_CACHE, PARAM_LEVEL, PARAM_MSG } from '$lib/constants/routes.constants';
import { WALLET_CONNECT_SESSIONS_OWNER_KEY } from '$lib/constants/wallet-connect.constants';
import { trackEvent } from '$lib/services/analytics.services';
import {
	authLoggedInAnotherTabStore,
	authStore,
	type AuthSignInParams
} from '$lib/stores/auth.store';
import { busy } from '$lib/stores/busy.store';
import { i18n } from '$lib/stores/i18n.store';
import { AUTH_LOCK_KEY, authLocked, type AuthLockStoreData } from '$lib/stores/locked.store';
import { toastsClean, toastsError, toastsShow } from '$lib/stores/toasts.store';
import { InternetIdentityDomain } from '$lib/types/auth';
import { AuthClientNotInitializedError } from '$lib/types/errors';
import type { ToastLevel, ToastMsg } from '$lib/types/toast';
import { consoleError, consoleWarn } from '$lib/utils/console.utils';
import { emit } from '$lib/utils/events.utils';
import { gotoReplaceRoot } from '$lib/utils/nav.utils';
import { replaceHistory } from '$lib/utils/route.utils';
import { delByPrefix, del as delStorage, get as getStorage } from '$lib/utils/storage.utils';
import { forgetSwapSlippage } from '$lib/utils/swap-slippage-storage.utils';
import { randomWait } from '$lib/utils/time.utils';
import { withDeadline } from '$lib/utils/timeout.utils';
import { clearIdbSolTransactionDetails } from '$sol/api/idb-sol-transaction-details.api';
import { nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

export const signIn = async (
	params: AuthSignInParams
): Promise<{ success: 'ok' | 'cancelled' | 'error'; err?: unknown }> => {
	busy.show();

	const trackingMetadata = {
		domain: params.domain ?? InternetIdentityDomain.VERSION_1_0,
		...(nonNullish(params.openIdProvider) ? { openid_provider: params.openIdProvider } : {})
	};

	try {
		const fn = get(authLoggedInAnotherTabStore)
			? () => authStore.forceSync()
			: () => authStore.signIn(params);

		await fn();

		trackEvent({
			name: TRACK_COUNT_SIGN_IN_SUCCESS,
			metadata: trackingMetadata
		});

		// We clean previous messages in case the user was signed out automatically before signing-in again.
		toastsClean();

		// A restored tab brings its session storage back, and a new session starts at the default.
		forgetSwapSlippage();

		authLoggedInAnotherTabStore.set(false);

		return { success: 'ok' };
	} catch (err: unknown) {
		if (err === 'UserInterrupt') {
			trackEvent({
				name: TRACK_SIGN_IN_CANCELLED_COUNT,
				metadata: trackingMetadata
			});

			// We do not display an error if the user explicitly cancelled the process of sign-in
			return { success: 'cancelled' };
		}

		if (err instanceof AuthClientNotInitializedError) {
			trackEvent({
				name: TRACK_SIGN_IN_UNDEFINED_AUTH_CLIENT_ERROR,
				metadata: trackingMetadata
			});

			toastsError({
				msg: { text: get(i18n).auth.warning.reload_and_retry }
			});

			return { success: 'error', err };
		}

		trackEvent({
			name: TRACK_SIGN_IN_ERROR_COUNT,
			metadata: trackingMetadata
		});

		toastsError({
			msg: { text: get(i18n).auth.error.error_while_signing_in },
			err
		});

		return { success: 'error', err };
	} finally {
		await disconnectWalletConnect();

		busy.stop();
	}
};

export const signOut = ({
	resetUrl = false,
	source = ''
}: {
	resetUrl?: boolean;
	source?: string;
}): Promise<void> => {
	trackSignOut({
		name: TRACK_SIGN_OUT_SUCCESS,
		meta: { reason: 'user', resetUrl, source }
	});
	return logout({ resetUrl });
};

export const errorSignOut = (text: string): Promise<void> => {
	trackSignOut({
		name: TRACK_SIGN_OUT_ERROR,
		meta: { reason: 'error', level: 'error', text }
	});
	return logout({
		msg: {
			text,
			level: 'error'
		}
	});
};

export const infoSignOut = ({
	text,
	source = ''
}: {
	text: string;
	source?: string;
}): Promise<void> => {
	trackSignOut({
		name: TRACK_SIGN_OUT_SUCCESS,
		meta: { reason: 'info', text, source }
	});
	return logout({
		msg: {
			text,
			level: 'info'
		}
	});
};

export const warnSignOut = (text: string): Promise<void> => {
	trackSignOut({
		name: TRACK_SIGN_OUT_WITH_WARNING,
		meta: { reason: 'warning', level: 'warn', text }
	});
	return logout({
		msg: {
			text,
			level: 'warn'
		}
	});
};

export const nullishSignOut = (): Promise<void> =>
	warnSignOut(get(i18n).auth.warning.not_signed_in);

// A logout ends by reloading the page. If the session expires while a sign-out still waits for the dApps to
// disconnect, locking would reload the page first, before the sign-out forgets their owner and clears the cache.
// So the idle sign-out leaves the session to a logout under way, and ends it only if that logout fails.
let loggingOut: Promise<void> | undefined;

export const idleSignOut = async ({
	delegationExpired
}: {
	delegationExpired: boolean;
}): Promise<void> => {
	if (nonNullish(loggingOut)) {
		try {
			await loggingOut;

			return;
		} catch (_: unknown) {
			// It failed, so the session ends below.
		}
	}

	const locked = getStorage<AuthLockStoreData>({ key: AUTH_LOCK_KEY });

	// Locked by hand in another tab.
	if (nonNullish(locked) && locked !== false && locked !== 'expired') {
		const level: ToastLevel = 'info';

		const text = get(i18n).auth.message.session_locked;

		trackEvent({
			name: TRACK_SIGN_OUT_WITH_WARNING,
			metadata: { level, text, reason: 'session_locked', clearStorages: 'false' }
		});

		return logout({
			msg: {
				text,
				level
			},
			clearIdbStorages: false,
			keepDappConnections: true
		});
	}

	// Gone without a lock: another tab signed out, which already cleared the cache, or loaded with an expired session, which keeps it.
	// A sign-out forgets the owner of the saved dApp connections before it ends the session. While the owner is still
	// recorded, no tab signed out, so the session expired and the connections are kept, as on expiry.
	if (!delegationExpired && locked !== 'expired') {
		return logout({
			clearIdbStorages: false,
			keepDappConnections: nonNullish(
				getStorage<string>({ key: WALLET_CONNECT_SESSIONS_OWNER_KEY })
			)
		});
	}

	// The cache is kept, so the session ends on the lock page: it says so and offers to log out.
	authLocked.lock({ source: 'session expired', reason: 'expired' });

	return logout({ clearIdbStorages: false, keepDappConnections: true });
};

export const lockSession = ({ resetUrl = false }: { resetUrl?: boolean }): Promise<void> =>
	logout({
		resetUrl,
		clearIdbStorages: false,
		keepDappConnections: true
	});

const clearIdbStore = async (clearIdbStore: () => Promise<void>) => {
	try {
		await clearIdbStore();
	} catch (err: unknown) {
		// We silence the error.
		// Effective logout is more important here.
		consoleError(err);
	}
};

const clearIdbStoreList = [
	// Tokens
	clearIdbAllCustomTokens,
	// Transactions
	clearIdbBtcTransactions,
	clearIdbEthTransactions,
	clearIdbIcTransactions,
	clearIdbSolTransactions,
	// The details a Solana record is derived from are chain data rather than the user's, but they
	// say which transactions this wallet looked at, so they go with the rest of the session.
	clearIdbSolTransactionDetails,
	// Balances
	clearIdbBalances,
	// What Private ICP kept on this device: no secret, but it shows the device used Private ICP.
	clearIdbPrivateIcp
];

// The permissions the user grants to relying parties in the signer (ICRC-25) are persisted by @dfinity/oisy-wallet-signer in the local storage as "oisy_signer_<origin>_<principal>".
// The library does not expose a function to clear them, so we rely on its internal key prefix.
const SIGNER_PERMISSIONS_KEY_PREFIX = 'oisy_signer_';

// eslint-disable-next-line require-await
const clearSessionStorage = async () => {
	if (browser) {
		sessionStorage.clear();
	}
};

const disconnectWalletConnect = async () => {
	emit({ message: 'oisyDisconnectWalletConnect' });

	// Wait until WalletConnect is not connected or until a certain max number of attempts is made.
	let count = 0;
	while (get(walletConnectPaired) && count < 10) {
		await randomWait({ min: 1000, max: 1000 });
		count++;
	}
};

// Without WalletConnect in the page, as on the lock page, nothing handles the event above, so the saved
// sessions are ended by a WalletKit started only for that, within the same 10 s limit. If that fails,
// signing out goes on: without an owner, the next start drops them.
const disconnectSavedWalletConnectSessions = async () => {
	try {
		const { disconnectSavedSessions } = await import('$lib/providers/wallet-connect.providers');

		await withDeadline({
			operation: disconnectSavedSessions(),
			fallback: undefined,
			milliseconds: 10_000
		});
	} catch (err: unknown) {
		consoleWarn('Error ending the saved WalletConnect sessions on logout', err);
	}
};

type LogoutParams = { clearIdbStorages?: boolean; keepDappConnections?: boolean } & (
	{ msg?: ToastMsg } | { resetUrl?: boolean }
);

const logout = async (params: LogoutParams): Promise<void> => {
	loggingOut = endSession(params);

	try {
		await loggingOut;
	} finally {
		loggingOut = undefined;
	}
};

const endSession = async ({
	clearIdbStorages = true,
	keepDappConnections = false,
	...params
}: LogoutParams) => {
	const { msg, resetUrl } = {
		msg: undefined,
		resetUrl: false,
		...params
	};

	// To mask not operational UI (a side effect of sometimes slow JS loading after window.reload because of service worker and no cache).
	busy.start();

	// Locking, by hand or when the session expires, keeps the dApp connections without telling the
	// dApps, so the same identity finds them connected after unlocking.
	if (!keepDappConnections) {
		await disconnectWalletConnect();

		await disconnectSavedWalletConnectSessions();
	}

	if (clearIdbStorages) {
		await Promise.all(clearIdbStoreList.map(clearIdbStore));

		// Delete all possible OISY-related indexedDB
		// We should clear them first, since the deletion may not be supported in the current browser
		await clearIdbStore(deleteIdbAllOisyRelated);

		// Signing out also ends the dApp connections saved in this browser, even when the dApps could not
		// be told. Without a recorded owner, the next WalletConnect start deletes them before loading them.
		delStorage({ key: WALLET_CONNECT_SESSIONS_OWNER_KEY });
	}

	try {
		await clearSessionStorage();
	} catch (err: unknown) {
		consoleWarn('Error clearing session storage on logout', err);
	}

	// Signing out ends the relationships with the relying parties, so they have to request the permissions again on the next sign-in.
	delByPrefix({ prefix: SIGNER_PERMISSIONS_KEY_PREFIX });

	await authStore.signOut();

	// No need to append the message if we are resetting the url.
	// The reset will redirect the user to the root, so any appended message would be lost.
	if (resetUrl) {
		await gotoReplaceRoot(clearIdbStorages);
	}

	appendMsgToUrl({
		...(nonNullish(msg) ? { msg } : {}),
		deleteIdbCache: clearIdbStorages
	});

	// Auth: Delegation and identity are cleared from indexedDB by agent-js so, we do not need to clear these

	// Preferences: Apart from the signer permissions, we do not clear local storage as well. It contains anonymous information such as the selected theme.
	// Information the user wants to preserve across sign-in. e.g. if I select the light theme, logout and sign-in again, I am happy if the dapp still uses the light theme.

	// We reload the page to make sure all the states are cleared
	window.location.reload();
};

/**
 * If a message was provided to the logout process - e.g. a message informing the logout happened because the session timed-out - append the information to the url as query params
 */
const appendMsgToUrl = ({ msg, deleteIdbCache }: { msg?: ToastMsg; deleteIdbCache?: boolean }) => {
	if (typeof window === 'undefined') {
		return;
	}

	const url: URL = new URL(window.location.href);

	if (nonNullish(msg)) {
		const { text, level } = msg;

		url.searchParams.set(PARAM_MSG, encodeURI(text));
		url.searchParams.set(PARAM_LEVEL, level);
	}

	if (deleteIdbCache) {
		url.searchParams.set(PARAM_DELETE_IDB_CACHE, 'true');
	}

	if (nonNullish(msg) || deleteIdbCache) {
		replaceHistory(url);
	}
};

/**
 * If the url contains a msg that has been provided on logout, display it as a toast message. Clean up the url afterwards - we don't want the user to see the message again if reloads the browser
 */
export const displayAndCleanLogoutMsg = async () => {
	const urlParams: URLSearchParams = new URLSearchParams(window.location.search);

	const deleteIdbCache: string | null = urlParams.get(PARAM_DELETE_IDB_CACHE);

	if (deleteIdbCache === 'true') {
		try {
			await deleteIdbAllOisyRelated();
		} catch (err: unknown) {
			consoleError('Error deleting cache after logout', err);
		}
	}

	const msg: string | null = urlParams.get(PARAM_MSG);

	if (nonNullish(msg)) {
		// For simplicity reason we assume the level pass as query params is one of the type ToastLevel
		const level: ToastLevel = (urlParams.get(PARAM_LEVEL) as ToastLevel | null) ?? 'success';

		toastsShow({ text: decodeURI(msg), level });
	}

	cleanUpMsgUrl();
};

const cleanUpMsgUrl = () => {
	const url: URL = new URL(window.location.href);

	url.searchParams.delete(PARAM_MSG);
	url.searchParams.delete(PARAM_LEVEL);
	url.searchParams.delete(PARAM_DELETE_IDB_CACHE);

	replaceHistory(url);
};

/**
 * Track sign-out events with optional metadata
 */

const trackSignOut = ({
	name,
	meta = {}
}: {
	name: string;
	meta?: {
		reason?: string;
		level?: 'warn' | 'error';
		text?: string;
		source?: string;
		resetUrl?: boolean;
		clearStorages?: boolean;
	};
}) => {
	trackEvent({
		name,
		metadata: {
			reason: meta.reason ?? 'user',
			level: meta.level ?? '',
			text: meta.text ?? '',
			source: meta.source ?? 'app',
			resetUrl: `${meta.resetUrl ?? false}`,
			clearStorages: `${meta.clearStorages ?? true}`
		}
	});
};
