import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { SolanaNetworks } from '$sol/types/network';
import { mockSplAddress } from '$tests/mocks/sol.mock';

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
			splScaledUiAmountStore.set({ network, configs: { [mint]: scheduled(60_000) } });

			const written = notifications;

			vi.advanceTimersByTime(59_999);

			expect(notifications).toBe(written);

			vi.advanceTimersByTime(1);

			expect(notifications).toBe(written + 1);
		});

		it('should keep the time it received the configuration', () => {
			splScaledUiAmountStore.set({ network, configs: { [mint]: scheduled(60_000) } });

			vi.advanceTimersByTime(60_000);

			expect(splScaledUiAmountStore.receivedAt({ network, address: mint })).toBe(now);
		});

		it('should notify at an effective time further away than a timer reaches', () => {
			const thirtyDays = 30 * 24 * 60 * 60 * 1_000;

			splScaledUiAmountStore.set({ network, configs: { [mint]: scheduled(thirtyDays) } });

			const written = notifications;

			vi.advanceTimersByTime(thirtyDays - 1);

			expect(notifications).toBe(written);

			vi.advanceTimersByTime(1);

			expect(notifications).toBe(written + 1);
		});

		it('should not notify for it once a new configuration replaces it', () => {
			splScaledUiAmountStore.set({ network, configs: { [mint]: scheduled(60_000) } });
			splScaledUiAmountStore.set({
				network,
				configs: {
					[mint]: {
						multiplier: 10,
						newMultiplier: 10,
						newMultiplierEffectiveTimestamp: 0,
						decimals: 8
					}
				}
			});

			const written = notifications;

			vi.advanceTimersByTime(60_000);

			expect(notifications).toBe(written);
		});

		it('should not notify for it after a reset', () => {
			splScaledUiAmountStore.set({ network, configs: { [mint]: scheduled(60_000) } });
			splScaledUiAmountStore.reset();

			const written = notifications;

			vi.advanceTimersByTime(60_000);

			expect(notifications).toBe(written);
		});
	});
});
