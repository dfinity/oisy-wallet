import type { FrontendApiKeys } from '$declarations/backend/backend.did';
import { getFrontendApiKeys } from '$lib/api/backend.api';
import { AuthClientProvider } from '$lib/providers/auth-client.providers';
import { consoleWarn } from '$lib/utils/console.utils';
import { extractIIDelegationChain } from '$lib/utils/delegation.utils';
import { fromNullable, isNullish, nonNullish } from '@dfinity/utils';

// How long one read of the keys is used before the backend is asked again. A rotated key reaches
// a session on its first successful read after this time; a failed read keeps the last keys for
// another TTL.
export const FRONTEND_API_KEYS_TTL_MS = 5 * 60 * 1_000;

let loaded: { keys: FrontendApiKeys | undefined; loadedAt: number } | undefined;
let loading: Promise<FrontendApiKeys | undefined> | undefined;

const fetchFrontendApiKeys = async (): Promise<FrontendApiKeys | undefined> => {
	try {
		// Read from IndexedDB rather than the auth store, which a web worker does not have: the
		// exchange worker reads the CoinGecko key from here too.
		const identity = await AuthClientProvider.getInstance().loadIdentity();

		if (isNullish(identity)) {
			return undefined;
		}

		// The backend gives the keys only to a caller signed in with Internet Identity.
		const keys = await getFrontendApiKeys({
			identity,
			iiDelegationChain: extractIIDelegationChain(identity)
		});

		loaded = { keys, loadedAt: Date.now() };
	} catch (err: unknown) {
		// A backend without the method, or a failed call: the last keys, or the built-in ones, stay
		// in use until the next attempt, one TTL later rather than on every request.
		consoleWarn('Could not load the frontend API keys from the backend.', err);

		loaded = { keys: loaded?.keys, loadedAt: Date.now() };
	}

	return loaded.keys;
};

const loadFrontendApiKeys = async (): Promise<FrontendApiKeys | undefined> => {
	if (nonNullish(loaded) && Date.now() - loaded.loadedAt < FRONTEND_API_KEYS_TTL_MS) {
		return loaded.keys;
	}

	loading ??= fetchFrontendApiKeys().finally(() => {
		loading = undefined;
	});

	return await loading;
};

/**
 * The key the backend holds for a provider, or `fallback`, the key built into the frontend, when
 * the backend has none or cannot be asked.
 */
export const frontendApiKey = async ({
	name,
	fallback
}: {
	name: keyof FrontendApiKeys;
	fallback: string | undefined;
}): Promise<string | undefined> => {
	const keys = await loadFrontendApiKeys();

	return (nonNullish(keys) ? fromNullable(keys[name]) : undefined) ?? fallback;
};
