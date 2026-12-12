import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import { parseTokenId } from '$lib/validation/token.validation';
import { get } from 'svelte/store';

describe('erc20-scaled-ui-amount.store', () => {
	const tokenId = parseTokenId('ScaledToken');
	const otherTokenId = parseTokenId('OtherToken');

	const fourfold = 4_000_000_000_000_000_000n;

	const now = new Date('2026-01-01T00:00:00Z').getTime();

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);

		erc20ScaledUiAmountStore.reset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('should hold nothing for a token not read yet', () => {
		expect(get(erc20ScaledUiAmountStore)[tokenId]).toBeUndefined();
		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBeUndefined();
	});

	it('should hold the multiplier of a token, and null for one without a scaled UI amount', () => {
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });
		erc20ScaledUiAmountStore.set({ tokenId: otherTokenId, multiplier: null });

		expect(get(erc20ScaledUiAmountStore)[tokenId]).toBe(fourfold);
		expect(get(erc20ScaledUiAmountStore)[otherTokenId]).toBeNull();
	});

	it('should note when it received each read, also a read that changes nothing', () => {
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now);

		vi.setSystemTime(now + 1_000);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now + 1_000);
	});

	it('should notify its readers of a change only', () => {
		const reader = vi.fn();

		const unsubscribe = erc20ScaledUiAmountStore.subscribe(reader);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		// Once on subscribing, once for the change.
		expect(reader).toHaveBeenCalledTimes(2);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: 2n * fourfold });

		expect(reader).toHaveBeenCalledTimes(3);

		unsubscribe();
	});

	it('should forget every read on reset', () => {
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		erc20ScaledUiAmountStore.reset();

		expect(get(erc20ScaledUiAmountStore)).toEqual({});
		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBeUndefined();
	});
});
