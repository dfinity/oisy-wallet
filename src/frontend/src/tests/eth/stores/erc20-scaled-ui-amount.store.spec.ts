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

	it('should note when each read began, now when not given, also for a read that changes nothing', () => {
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now);

		vi.setSystemTime(now + 1_000);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now + 1_000);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold, readAt: now + 1_500 });

		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now + 1_500);
	});

	it('should ignore a read that began before the one it holds', () => {
		const older = erc20ScaledUiAmountStore.nextRead();
		const newer = erc20ScaledUiAmountStore.nextRead();

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: 2n * fourfold, readAt: now, read: newer });
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold, readAt: now - 1, read: older });

		expect(get(erc20ScaledUiAmountStore)[tokenId]).toBe(2n * fourfold);
		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now);
	});

	it('should order two reads begun in the same millisecond by when they began, not as they answer', () => {
		const older = erc20ScaledUiAmountStore.nextRead();
		const newer = erc20ScaledUiAmountStore.nextRead();

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: 2n * fourfold, readAt: now, read: newer });
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold, readAt: now, read: older });

		expect(get(erc20ScaledUiAmountStore)[tokenId]).toBe(2n * fourfold);
	});

	it('should take a read that began after the one it holds', () => {
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold, readAt: now });
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: 2n * fourfold, readAt: now });

		expect(get(erc20ScaledUiAmountStore)[tokenId]).toBe(2n * fourfold);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: 3n * fourfold, readAt: now + 1 });

		expect(get(erc20ScaledUiAmountStore)[tokenId]).toBe(3n * fourfold);
		expect(erc20ScaledUiAmountStore.receivedAt(tokenId)).toBe(now + 1);
	});

	it('should order the reads of each token on their own', () => {
		const older = erc20ScaledUiAmountStore.nextRead();

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold, readAt: now });
		erc20ScaledUiAmountStore.set({
			tokenId: otherTokenId,
			multiplier: null,
			readAt: now - 1,
			read: older
		});

		expect(get(erc20ScaledUiAmountStore)[otherTokenId]).toBeNull();
	});

	it('should notify its readers of every read it takes, also one that changes nothing', () => {
		const older = erc20ScaledUiAmountStore.nextRead();

		const reader = vi.fn();

		const unsubscribe = erc20ScaledUiAmountStore.subscribe(reader);

		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: fourfold });

		// Once on subscribing, once for each read.
		expect(reader).toHaveBeenCalledTimes(3);

		// A read it ignores notifies no one.
		erc20ScaledUiAmountStore.set({ tokenId, multiplier: 2n * fourfold, read: older });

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
