import * as api from '$lib/api/backend.api';
import { ALLOWANCE_REQUEST_COOLDOWN_MILLIS, ZERO } from '$lib/constants/app.constants';
import { trackOisyAllowanceRequest } from '$lib/services/allowance-analytics.services';
import {
	isAllowanceRequestInCooldown,
	requestAllowance,
	requestAllowanceAfterInsufficientAllowance,
	requestAllowanceAtLoad,
	requestAllowanceBeforeBtcSigning
} from '$lib/services/allowance-request.services';
import { trackRateLimited } from '$lib/services/analytics.services';
import { allowanceIssueStore } from '$lib/stores/allowance-issue.store';
import { allowanceToastStore } from '$lib/stores/allowance-toast.store';
import type { AllowSigningOutcome } from '$lib/types/api';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock('$lib/services/allowance-analytics.services', () => ({
	trackOisyAllowanceRequest: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn(),
	trackRateLimited: vi.fn()
}));

describe('allowance-request.services', () => {
	const grantedOutcome: AllowSigningOutcome = {
		response: { status: { Executed: null }, allowed_cycles: 2_917_000_000_000n }
	};

	const skippedOutcome: AllowSigningOutcome = {
		response: { status: { Skipped: null }, allowed_cycles: 1_500_000_000_000n }
	};

	const rateLimitedOutcome: AllowSigningOutcome = {
		response: { status: { Skipped: null }, allowed_cycles: ZERO },
		rateLimitInfo: { endpoint: 'allow_signing', limiter: 'ALLOW_SIGNING_RATE_LIMITER' }
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();

		allowanceIssueStore.clear();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('requestAllowance', () => {
		it('should answer granted and clear the allowance issue', async () => {
			allowanceIssueStore.setRefused();
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await expect(requestAllowance(mockIdentity)).resolves.toEqual({
				answer: 'granted',
				allowance: 2_917_000_000_000n
			});

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should answer skipped and clear the allowance issue', async () => {
			allowanceIssueStore.setRefused();
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(skippedOutcome);

			await expect(requestAllowance(mockIdentity)).resolves.toEqual({
				answer: 'skipped',
				allowance: 1_500_000_000_000n
			});

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should answer refused when a rate limit stopped the request, and set the allowance issue', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await expect(requestAllowance(mockIdentity)).resolves.toEqual({ answer: 'refused' });

			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
			expect(trackRateLimited).toHaveBeenCalledExactlyOnceWith(rateLimitedOutcome.rateLimitInfo);
		});

		it('should answer refused when the request fails, and set the allowance issue', async () => {
			vi.spyOn(api, 'allowSigning').mockRejectedValueOnce(new Error('test'));

			await expect(requestAllowance(mockIdentity)).resolves.toEqual({ answer: 'refused' });

			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
		});

		it('should answer refused when the backend returns a failed status', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce({
				response: { status: { Failed: null }, allowed_cycles: ZERO }
			});

			await expect(requestAllowance(mockIdentity)).resolves.toEqual({ answer: 'refused' });

			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
		});

		it('should send one request for callers that ask at the same time', async () => {
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			const spy = vi.spyOn(api, 'allowSigning').mockReturnValueOnce(pending.promise);

			const first = requestAllowance(mockIdentity);
			const second = requestAllowance(mockIdentity);

			pending.resolve(grantedOutcome);

			await expect(first).resolves.toEqual({ answer: 'granted', allowance: 2_917_000_000_000n });
			await expect(second).resolves.toEqual({ answer: 'granted', allowance: 2_917_000_000_000n });

			expect(spy).toHaveBeenCalledOnce();
		});

		it('should send no request during the cooldown after a refused one', async () => {
			const spy = vi.spyOn(api, 'allowSigning').mockResolvedValue(rateLimitedOutcome);

			await requestAllowance(mockIdentity);

			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS - 1);

			await expect(requestAllowance(mockIdentity)).resolves.toEqual({ answer: 'refused' });

			expect(spy).toHaveBeenCalledOnce();
		});

		it('should send a request again once the cooldown has passed, and restart it when refused', async () => {
			const spy = vi.spyOn(api, 'allowSigning').mockResolvedValue(rateLimitedOutcome);

			await requestAllowance(mockIdentity);

			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);

			await requestAllowance(mockIdentity);

			expect(spy).toHaveBeenCalledTimes(2);
			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
		});

		it('should end the cooldown after a minute even when the system clock is set back', async () => {
			const spy = vi.spyOn(api, 'allowSigning').mockResolvedValue(rateLimitedOutcome);

			await requestAllowance(mockIdentity);

			vi.setSystemTime(Date.now() - 3_600_000);
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);

			await requestAllowance(mockIdentity);

			expect(spy).toHaveBeenCalledTimes(2);
		});

		it('should not wait for a cooldown when no allowance issue is set', async () => {
			const spy = vi
				.spyOn(api, 'allowSigning')
				.mockResolvedValueOnce(grantedOutcome)
				.mockResolvedValueOnce(skippedOutcome);

			await requestAllowance(mockIdentity);
			await requestAllowance(mockIdentity);

			expect(spy).toHaveBeenCalledTimes(2);
		});
	});

	describe('the allowance request event', () => {
		it('should count a request after an insufficient allowance with its answer', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await requestAllowance(mockIdentity);

			expect(trackOisyAllowanceRequest).toHaveBeenCalledExactlyOnceWith({
				trigger: 'insufficient_allowance',
				answer: 'granted'
			});
		});

		it('should count a refused request once, after the rate limit event', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowance(mockIdentity);

			expect(trackOisyAllowanceRequest).toHaveBeenCalledExactlyOnceWith({
				trigger: 'insufficient_allowance',
				answer: 'refused'
			});
			expect(vi.mocked(trackRateLimited).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(trackOisyAllowanceRequest).mock.invocationCallOrder[0]
			);
		});

		it('should count one request for callers that share it', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await Promise.all([requestAllowance(mockIdentity), requestAllowance(mockIdentity)]);

			expect(trackOisyAllowanceRequest).toHaveBeenCalledOnce();
		});

		it('should count nothing during the cooldown, when no request is sent', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowance(mockIdentity);
			await requestAllowance(mockIdentity);

			expect(trackOisyAllowanceRequest).toHaveBeenCalledOnce();
		});

		it('should count a request at load with its trigger', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowanceAtLoad(mockIdentity);

			expect(trackOisyAllowanceRequest).toHaveBeenCalledExactlyOnceWith({
				trigger: 'load',
				answer: 'refused'
			});
		});

		it('should count a request before a BTC signature with its trigger', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await requestAllowanceBeforeBtcSigning(mockIdentity);

			expect(trackOisyAllowanceRequest).toHaveBeenCalledExactlyOnceWith({
				trigger: 'btc_signing',
				answer: 'granted'
			});
		});
	});

	describe('requestAllowanceAfterInsufficientAllowance', () => {
		const allowance = 5_000_000_000n;

		let toastSpy: MockInstance;

		beforeEach(() => {
			toastSpy = vi.spyOn(allowanceToastStore, 'set');
		});

		it('should repeat after a granted request', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toBe('repeat');
		});

		it('should repeat after a skipped request with a larger allowance than the failed call stated', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(skippedOutcome);

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toBe('repeat');
		});

		it('should say the call costs more than the allowance after a skipped request with no larger allowance', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(skippedOutcome);

			await expect(
				requestAllowanceAfterInsufficientAllowance({
					identity: mockIdentity,
					allowance: 1_500_000_000_000n
				})
			).resolves.toBe('exceeded');

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should say refused after a refused request, and set the allowance issue', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toBe('refused');

			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
		});

		it('should say refused again, without a request, for a call failing in the cooldown', async () => {
			const spy = vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance });

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toBe('refused');

			expect(spy).toHaveBeenCalledOnce();
		});

		it('should join the AR at load still in flight, even in the cooldown after OISY’s cycles were short', async () => {
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			const spy = vi.spyOn(api, 'allowSigning').mockReturnValueOnce(pending.promise);

			const atLoad = requestAllowanceAtLoad(mockIdentity);

			reportOisyCyclesShort();
			toastSpy.mockClear();

			const afterFailure = requestAllowanceAfterInsufficientAllowance({
				identity: mockIdentity,
				allowance
			});

			pending.resolve(grantedOutcome);

			await atLoad;

			await expect(afterFailure).resolves.toEqual({ repeat: true });

			expect(spy).toHaveBeenCalledOnce();
			expect(toastSpy).not.toHaveBeenCalled();
		});

		it('should keep the cooldown’s end when a call fails in it, and send the request right after', async () => {
			const spy = vi
				.spyOn(api, 'allowSigning')
				.mockResolvedValueOnce(rateLimitedOutcome)
				.mockResolvedValueOnce(grantedOutcome);

			await requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance });

			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS - 1);

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toEqual({ repeat: false });

			expect(spy).toHaveBeenCalledOnce();
			expect(toastSpy).toHaveBeenNthCalledWith(2, { toast: 'issue' });

			vi.advanceTimersByTime(1);

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toEqual({ repeat: true });

			expect(spy).toHaveBeenCalledTimes(2);
		});

		it('should repeat, and clear the allowance issue, once a request after the cooldown is granted', async () => {
			vi.spyOn(api, 'allowSigning')
				.mockResolvedValueOnce(rateLimitedOutcome)
				.mockResolvedValueOnce(grantedOutcome);

			await requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance });

			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);

			await expect(
				requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance })
			).resolves.toBe('repeat');

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		// The signer module shows the toast, once it knows whether the user's own cycles paid.
		it('should ask for no toast', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowanceAfterInsufficientAllowance({ identity: mockIdentity, allowance });

			expect(toastSpy).not.toHaveBeenCalled();
		});
	});

	describe('isAllowanceRequestInCooldown', () => {
		it('should be off without an allowance issue', () => {
			expect(isAllowanceRequestInCooldown()).toBeFalsy();
		});

		it('should be on for the minute after a refused request', () => {
			allowanceIssueStore.setRefused();

			expect(isAllowanceRequestInCooldown()).toBeTruthy();

			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS - 1);

			expect(isAllowanceRequestInCooldown()).toBeTruthy();

			vi.advanceTimersByTime(1);

			expect(isAllowanceRequestInCooldown()).toBeFalsy();
		});
	});

	describe('requestAllowanceAtLoad', () => {
		it('should clear the allowance issue when granted', async () => {
			allowanceIssueStore.setRefused();
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await requestAllowanceAtLoad(mockIdentity);

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should clear the allowance issue when skipped', async () => {
			allowanceIssueStore.setRefused();
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(skippedOutcome);

			await requestAllowanceAtLoad(mockIdentity);

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should set no allowance issue when refused', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowanceAtLoad(mockIdentity);

			expect(get(allowanceIssueStore)).toBeUndefined();
			expect(trackRateLimited).toHaveBeenCalledExactlyOnceWith(rateLimitedOutcome.rateLimitInfo);
		});

		it('should leave an allowance issue as it is when refused', async () => {
			allowanceIssueStore.setRefused();
			const issue = get(allowanceIssueStore);
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			vi.spyOn(api, 'allowSigning').mockRejectedValueOnce(new Error('test'));

			await expect(requestAllowanceAtLoad(mockIdentity)).resolves.toBeUndefined();

			expect(get(allowanceIssueStore)).toBe(issue);
		});

		it('should send no request during the cooldown after a refused one', async () => {
			allowanceIssueStore.setRefused();
			const issue = get(allowanceIssueStore);
			vi.advanceTimersByTime(1_000);
			const spy = vi.spyOn(api, 'allowSigning');

			await expect(requestAllowanceAtLoad(mockIdentity)).resolves.toBeUndefined();

			expect(spy).not.toHaveBeenCalled();
			expect(get(allowanceIssueStore)).toBe(issue);
		});

		it('should share its request with a call that fails while it is in flight, and set the allowance issue when refused', async () => {
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			const spy = vi.spyOn(api, 'allowSigning').mockReturnValueOnce(pending.promise);

			const atLoad = requestAllowanceAtLoad(mockIdentity);
			const afterFailure = requestAllowance(mockIdentity);

			pending.resolve(rateLimitedOutcome);

			await expect(atLoad).resolves.toBeUndefined();
			await expect(afterFailure).resolves.toEqual({ answer: 'refused' });

			expect(spy).toHaveBeenCalledOnce();
			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
		});

		it('should stay silent again when refused after a shared request', async () => {
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			vi.spyOn(api, 'allowSigning')
				.mockReturnValueOnce(pending.promise)
				.mockResolvedValueOnce(rateLimitedOutcome);

			const atLoad = requestAllowanceAtLoad(mockIdentity);
			const afterFailure = requestAllowance(mockIdentity);

			pending.resolve(rateLimitedOutcome);

			await Promise.all([atLoad, afterFailure]);

			allowanceIssueStore.clear();

			await requestAllowanceAtLoad(mockIdentity);

			expect(get(allowanceIssueStore)).toBeUndefined();
		});
	});

	describe('reportOisyCyclesShort', () => {
		it('should set the allowance issue and ask for its toast, without a request', () => {
			const spy = vi.spyOn(api, 'allowSigning');
			const toastSpy = vi.spyOn(allowanceToastStore, 'set');

			reportOisyCyclesShort();

			expect(get(allowanceIssueStore)).toEqual({ refusedAt: performance.now() });
			expect(toastSpy).toHaveBeenCalledExactlyOnceWith({ toast: 'issue' });
			expect(spy).not.toHaveBeenCalled();
		});
	});

	describe('requestAllowanceBeforeBtcSigning', () => {
		it('should clear the allowance issue when granted', async () => {
			allowanceIssueStore.setRefused();
			vi.advanceTimersByTime(ALLOWANCE_REQUEST_COOLDOWN_MILLIS);
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(grantedOutcome);

			await requestAllowanceBeforeBtcSigning(mockIdentity);

			expect(get(allowanceIssueStore)).toBeUndefined();
		});

		it('should set no allowance issue, and count the rate limit, when refused', async () => {
			vi.spyOn(api, 'allowSigning').mockResolvedValueOnce(rateLimitedOutcome);

			await requestAllowanceBeforeBtcSigning(mockIdentity);

			expect(get(allowanceIssueStore)).toBeUndefined();
			expect(trackRateLimited).toHaveBeenCalledExactlyOnceWith(rateLimitedOutcome.rateLimitInfo);
		});

		it('should not throw when the request fails', async () => {
			vi.spyOn(api, 'allowSigning').mockRejectedValueOnce(new Error('test'));

			await expect(requestAllowanceBeforeBtcSigning(mockIdentity)).resolves.toBeUndefined();
		});

		it('should join the request in flight instead of sending a second one', async () => {
			const pending = Promise.withResolvers<AllowSigningOutcome>();
			const spy = vi.spyOn(api, 'allowSigning').mockReturnValueOnce(pending.promise);

			const atLoad = requestAllowanceAtLoad(mockIdentity);
			const beforeSigning = requestAllowanceBeforeBtcSigning(mockIdentity);

			pending.resolve(grantedOutcome);

			await Promise.all([atLoad, beforeSigning]);

			expect(spy).toHaveBeenCalledOnce();
		});
	});
});
