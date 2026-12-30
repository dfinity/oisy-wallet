import { btcUnverifiedBalancesStore } from '$btc/stores/btc-unverified-balances.store';
import { parseTokenId } from '$lib/validation/token.validation';
import { get } from 'svelte/store';

describe('btc-unverified-balances.store', () => {
	const tokenId = parseTokenId('btcTokenId');
	const otherTokenId = parseTokenId('otherBtcTokenId');

	beforeEach(() => {
		btcUnverifiedBalancesStore.reset(tokenId);
		btcUnverifiedBalancesStore.reset(otherTokenId);
	});

	it('should start with no token marked', () => {
		expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeUndefined();
	});

	it('should mark a token as unverified', () => {
		btcUnverifiedBalancesStore.set({ tokenId, unverified: true });

		expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeTruthy();
	});

	it('should unmark a token set as verified, and keep the others', () => {
		btcUnverifiedBalancesStore.set({ tokenId, unverified: true });
		btcUnverifiedBalancesStore.set({ tokenId: otherTokenId, unverified: true });

		btcUnverifiedBalancesStore.set({ tokenId, unverified: false });

		expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeUndefined();
		expect(get(btcUnverifiedBalancesStore)[otherTokenId]).toBeTruthy();
	});

	it('should unmark a token on reset', () => {
		btcUnverifiedBalancesStore.set({ tokenId, unverified: true });

		btcUnverifiedBalancesStore.reset(tokenId);

		expect(get(btcUnverifiedBalancesStore)[tokenId]).toBeUndefined();
	});
});
