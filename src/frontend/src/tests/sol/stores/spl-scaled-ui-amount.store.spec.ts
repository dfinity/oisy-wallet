import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { SolanaNetworks } from '$sol/types/network';
import { mockSolAddress, mockSplAddress } from '$tests/mocks/sol.mock';
import { get } from 'svelte/store';

describe('spl-scaled-ui-amount.store', () => {
	const network = SolanaNetworks.mainnet;
	const mint = mockSplAddress;

	const now = new Date('2026-12-03T12:00:00Z').getTime();

	// A tenfold multiplier that takes effect `delayMillis` from now.
	const scheduled = (delayMillis: number) => ({
		multiplier: 1,
		newMultiplier: 10,
		newMultiplierEffectiveTimestamp: (now + delayMillis) / 1000,
		decimals: 8
	});

	let notifications: number;
	let unsubscribe: () => void;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);

		splScaledUiAmountStore.reset();

		notifications = 0;
		unsubscribe = splScaledUiAmountStore.subscribe(() => notifications++);
	});

	afterEach(() => {
		unsubscribe();

		splScaledUiAmountStore.reset();

		vi.useRealTimers();
	});

	describe('a multiplier scheduled for later', () => {
		it('should notify the readers at its effective time, without another write', () => {
			splScaledUiAmountStore.set({
				network,
				reads: { [mint]: { config: scheduled(60_000), slot: 1n } }
			});

			const written = notifications;

			vi.advanceTimersByTime(59_999);

			expect(notifications).toBe(written);

			vi.advanceTimersByTime(1);

			expect(notifications).toBe(written + 1);
		});

		it('should keep the time it received the configuration', () => {
			splScaledUiAmountStore.set({
				network,
				reads: { [mint]: { config: scheduled(60_000), slot: 1n } }
			});

			vi.advanceTimersByTime(60_000);

			expect(splScaledUiAmountStore.receivedAt({ network, address: mint })).toBe(now);
		});

		it('should notify at an effective time further away than a timer reaches', () => {
			const thirtyDays = 30 * 24 * 60 * 60 * 1_000;

			splScaledUiAmountStore.set({
				network,
				reads: { [mint]: { config: scheduled(thirtyDays), slot: 1n } }
			});

			const written = notifications;

			vi.advanceTimersByTime(thirtyDays - 1);

			expect(notifications).toBe(written);

			vi.advanceTimersByTime(1);

			expect(notifications).toBe(written + 1);
		});

		it('should not notify for it once a new configuration replaces it', () => {
			splScaledUiAmountStore.set({
				network,
				reads: { [mint]: { config: scheduled(60_000), slot: 1n } }
			});
			splScaledUiAmountStore.set({
				network,
				reads: {
					[mint]: {
						config: {
							multiplier: 10,
							newMultiplier: 10,
							newMultiplierEffectiveTimestamp: 0,
							decimals: 8
						},
						slot: 1n
					}
				}
			});

			const written = notifications;

			vi.advanceTimersByTime(60_000);

			expect(notifications).toBe(written);
		});

		it('should not notify for it after a reset', () => {
			splScaledUiAmountStore.set({
				network,
				reads: { [mint]: { config: scheduled(60_000), slot: 1n } }
			});
			splScaledUiAmountStore.reset();

			const written = notifications;

			vi.advanceTimersByTime(60_000);

			expect(notifications).toBe(written);
		});
	});

	describe('reads answered out of order', () => {
		const fold = (multiplier: number) => ({
			multiplier,
			newMultiplier: multiplier,
			newMultiplierEffectiveTimestamp: 0,
			decimals: 8
		});

		const held = () => get(splScaledUiAmountStore)[network]?.[mint];

		it('should keep the read of the later slot, and the time it received it', () => {
			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: fold(20), slot: 200n } } });

			const written = notifications;

			vi.advanceTimersByTime(30_000);

			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: fold(10), slot: 100n } } });

			expect(held()).toStrictEqual(fold(20));
			expect(splScaledUiAmountStore.receivedAt({ network, address: mint })).toBe(now);
			expect(splScaledUiAmountStore.slotOf({ network, address: mint })).toBe(200n);
			expect(notifications).toBe(written);
		});

		it('should take a read of the same slot or a later one', () => {
			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: fold(10), slot: 100n } } });

			vi.advanceTimersByTime(30_000);

			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: fold(20), slot: 100n } } });

			expect(held()).toStrictEqual(fold(20));
			expect(splScaledUiAmountStore.receivedAt({ network, address: mint })).toBe(now + 30_000);

			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: fold(30), slot: 300n } } });

			expect(held()).toStrictEqual(fold(30));
			expect(splScaledUiAmountStore.slotOf({ network, address: mint })).toBe(300n);
		});

		it('should keep the other mints of a write that holds an older read of one', () => {
			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: fold(20), slot: 200n } } });

			splScaledUiAmountStore.set({
				network,
				reads: {
					[mint]: { config: fold(10), slot: 100n },
					[mockSolAddress]: { config: null, slot: 100n }
				}
			});

			expect(held()).toStrictEqual(fold(20));
			expect(get(splScaledUiAmountStore)[network]?.[mockSolAddress]).toBeNull();
		});
	});
});
