import { AuthClientProvider } from '$lib/providers/auth-client.providers';
import { authStore } from '$lib/stores/auth.store';
import { KEY_STORAGE_DELEGATION, KEY_STORAGE_KEY } from '@icp-sdk/auth/client';
import { DelegationChain, Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import type { Principal } from '@icp-sdk/core/principal';
import { get } from 'svelte/store';

// `@icp-sdk/auth` caches the delegation expiration under this `localStorage` key, which every tab
// of the origin shares. It does not export the name.
const EXPIRATION_FLAG_KEY = 'ic-delegation_expiration';

// Every tab of the origin shares IndexedDB and `localStorage`. These tests run the real store,
// provider and auth client in one tab, and stand in for another tab by writing what its
// sign-in leaves in that storage.
describe('auth.store with another tab of the same origin', () => {
	const { storage } = AuthClientProvider.getInstance();

	// What another tab's sign-in stores: a session key, its delegation chain and the expiration.
	const signInInAnotherTab = async (): Promise<Principal> => {
		const user = Ed25519KeyIdentity.generate();
		const sessionKey = Ed25519KeyIdentity.generate();

		const chain = await DelegationChain.create(
			user,
			sessionKey.getPublicKey(),
			new Date(Date.now() + 60 * 60 * 1000)
		);

		await storage.set(KEY_STORAGE_KEY, JSON.stringify(sessionKey.toJSON()));
		await storage.set(KEY_STORAGE_DELEGATION, JSON.stringify(chain.toJSON()));
		localStorage.setItem(
			EXPIRATION_FLAG_KEY,
			chain.delegations[0].delegation.expiration.toString()
		);

		return user.getPrincipal();
	};

	const signedInPrincipal = (): string | undefined =>
		get(authStore).identity?.getPrincipal().toText();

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

	it('signs a tab that loaded signed out in with the session another tab signed in with', async () => {
		await authStore.sync();

		expect(get(authStore).identity).toBeNull();

		const user = await signInInAnotherTab();

		await authStore.forceSync();

		expect(signedInPrincipal()).toBe(user.toText());
	});

	it('keeps a signed-in tab on its own identity when another tab signs in with another one', async () => {
		const first = await signInInAnotherTab();

		await authStore.sync();

		expect(signedInPrincipal()).toBe(first.toText());

		const second = await signInInAnotherTab();

		expect(second.toText()).not.toBe(first.toText());

		await authStore.forceSync();

		expect(signedInPrincipal()).toBe(first.toText());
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
