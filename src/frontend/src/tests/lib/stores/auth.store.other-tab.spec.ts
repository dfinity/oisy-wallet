import { AuthClientProvider } from '$lib/providers/auth-client.providers';
import { authStore } from '$lib/stores/auth.store';
import { get } from 'svelte/store';

// `@icp-sdk/auth` caches the delegation expiration under this `localStorage` key, which every tab
// of the origin shares. It does not export the name.
const EXPIRATION_FLAG_KEY = 'ic-delegation_expiration';

// Every tab of the origin shares IndexedDB and `localStorage`. These tests run the real store,
// provider and auth client in one tab, and stand in for another tab by writing what its
// sign-in leaves in that storage.
describe('auth.store with another tab of the same origin', () => {
	const setExpirationOnly = () =>
		localStorage.setItem(
			EXPIRATION_FLAG_KEY,
			(BigInt(Date.now() + 60 * 60 * 1000) * BigInt(1_000_000)).toString()
		);

	beforeEach(async () => {
		// Signing out clears the stored session and the store's own client; resetting the provider
		// alone would leave the store's client in place for the next test.
		await authStore.signOut();
		AuthClientProvider.getInstance().reset();
		localStorage.clear();
	});

	it('stays signed out when the shared expiration is set but no session is stored', async () => {
		await authStore.sync();

		setExpirationOnly();

		await authStore.forceSync();

		expect(get(authStore).identity).toBeNull();
	});

	it('stays signed out on load when the shared expiration is set but no session is stored', async () => {
		setExpirationOnly();

		await authStore.sync();

		expect(get(authStore).identity).toBeNull();
	});
});
