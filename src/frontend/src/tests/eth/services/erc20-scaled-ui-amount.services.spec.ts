import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import {
	infuraErc20Providers,
	type InfuraErc20Provider
} from '$eth/providers/infura-erc20.providers';
import {
	isErc20ScaledUiAmountToken,
	loadErc20ScaledUiAmount,
	loadErc20ScaledUiAmountForRecord,
	toErc20RawAmount,
	toErc20ScaledAmount,
	toErc20TransferAmount,
	toStoredErc20ScaledAmount
} from '$eth/services/erc20-scaled-ui-amount.services';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import { WALLET_TIMER_INTERVAL_MILLIS, ZERO } from '$lib/constants/app.constants';
import en from '$lib/i18n/en.json';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import { get } from 'svelte/store';

vi.mock('$eth/providers/infura-erc20.providers', () => ({
	InfuraErc20Provider: vi.fn(class {}),
	infuraErc20Providers: vi.fn()
}));

describe('erc20-scaled-ui-amount.services', () => {
	const token = mockValidErc20Token;

	const fourfold = 4_000_000_000_000_000_000n;
	const half = 500_000_000_000_000_000n;

	const mockSupportsScaledUiAmount = vi.fn();
	const mockUiMultiplier = vi.fn();
	const mockBalance = vi.fn();

	const now = new Date('2026-01-01T00:00:00Z').getTime();

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		vi.setSystemTime(now);

		erc20ScaledUiAmountStore.reset();

		mockSupportsScaledUiAmount.mockResolvedValue(true);
		mockUiMultiplier.mockResolvedValue(fourfold);
		mockBalance.mockResolvedValue(2n);

		vi.mocked(infuraErc20Providers).mockReturnValue({
			supportsScaledUiAmount: mockSupportsScaledUiAmount,
			uiMultiplier: mockUiMultiplier,
			balance: mockBalance
		} as unknown as InfuraErc20Provider);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('loadErc20ScaledUiAmount', () => {
		it('should read the multiplier of a token with a scaled UI amount, and keep it', async () => {
			await expect(loadErc20ScaledUiAmount({ token })).resolves.toBe(fourfold);

			expect(infuraErc20Providers).toHaveBeenCalledExactlyOnceWith(token.network.id);
			expect(mockSupportsScaledUiAmount).toHaveBeenCalledExactlyOnceWith({
				address: token.address
			});
			expect(mockUiMultiplier).toHaveBeenCalledExactlyOnceWith({ address: token.address });
			expect(get(erc20ScaledUiAmountStore)[token.id]).toBe(fourfold);
		});

		it('should ask once whether a token scales', async () => {
			mockSupportsScaledUiAmount.mockResolvedValue(false);

			await expect(loadErc20ScaledUiAmount({ token })).resolves.toBeUndefined();
			await expect(loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 })).resolves.toBeUndefined();

			expect(mockSupportsScaledUiAmount).toHaveBeenCalledOnce();
			expect(mockUiMultiplier).not.toHaveBeenCalled();
			expect(get(erc20ScaledUiAmountStore)[token.id]).toBeNull();
		});

		it('should read nothing for a token that is no ERC-20', async () => {
			await expect(loadErc20ScaledUiAmount({ token: ETHEREUM_TOKEN })).resolves.toBeUndefined();

			expect(infuraErc20Providers).not.toHaveBeenCalled();
		});

		it('should serve the multiplier read within the refresh interval', async () => {
			await loadErc20ScaledUiAmount({ token });

			vi.setSystemTime(now + WALLET_TIMER_INTERVAL_MILLIS - 1);

			await expect(loadErc20ScaledUiAmount({ token })).resolves.toBe(fourfold);

			expect(mockUiMultiplier).toHaveBeenCalledOnce();
		});

		it('should read the multiplier again once it is older than allowed, without asking again', async () => {
			await loadErc20ScaledUiAmount({ token });

			mockUiMultiplier.mockResolvedValue(2n * fourfold);

			vi.setSystemTime(now + WALLET_TIMER_INTERVAL_MILLIS);

			await expect(loadErc20ScaledUiAmount({ token })).resolves.toBe(2n * fourfold);

			expect(mockSupportsScaledUiAmount).toHaveBeenCalledOnce();
			expect(mockUiMultiplier).toHaveBeenCalledTimes(2);
		});

		it('should always read the multiplier again for a read right before signing', async () => {
			await loadErc20ScaledUiAmount({ token });
			await loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });

			expect(mockUiMultiplier).toHaveBeenCalledTimes(2);
		});

		it('should keep the read that began last, also for an older read that answers after it', async () => {
			await loadErc20ScaledUiAmount({ token });

			const olderRead = Promise.withResolvers<bigint>();
			const newerRead = Promise.withResolvers<bigint>();

			mockUiMultiplier
				.mockReturnValueOnce(olderRead.promise)
				.mockReturnValueOnce(newerRead.promise);

			vi.setSystemTime(now + 1_000);

			const older = loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });

			vi.setSystemTime(now + 2_000);

			const newer = loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });

			newerRead.resolve(2n * fourfold);

			await expect(newer).resolves.toBe(2n * fourfold);

			olderRead.resolve(fourfold);

			await expect(older).resolves.toBe(2n * fourfold);

			expect(get(erc20ScaledUiAmountStore)[token.id]).toBe(2n * fourfold);
			expect(erc20ScaledUiAmountStore.receivedAt(token.id)).toBe(now + 2_000);
		});

		it('should keep the read that began last, also of two begun in the same millisecond', async () => {
			await loadErc20ScaledUiAmount({ token });

			const olderRead = Promise.withResolvers<bigint>();
			const newerRead = Promise.withResolvers<bigint>();

			mockUiMultiplier
				.mockReturnValueOnce(olderRead.promise)
				.mockReturnValueOnce(newerRead.promise);

			const older = loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });
			const newer = loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });

			newerRead.resolve(2n * fourfold);

			await expect(newer).resolves.toBe(2n * fourfold);

			olderRead.resolve(fourfold);

			await expect(older).resolves.toBe(2n * fourfold);

			expect(get(erc20ScaledUiAmountStore)[token.id]).toBe(2n * fourfold);
		});

		it('should note when the read began rather than when it answered', async () => {
			await loadErc20ScaledUiAmount({ token });

			const read = Promise.withResolvers<bigint>();

			mockUiMultiplier.mockReturnValueOnce(read.promise);

			vi.setSystemTime(now + 1_000);

			const load = loadErc20ScaledUiAmount({ token, maxAgeMillis: 0 });

			vi.setSystemTime(now + 2_000);

			read.resolve(fourfold);

			await load;

			expect(erc20ScaledUiAmountStore.receivedAt(token.id)).toBe(now + 1_000);
		});

		it('should reject, and keep nothing, when the token does not say whether it scales', async () => {
			mockSupportsScaledUiAmount.mockRejectedValue(new Error('no answer'));

			await expect(loadErc20ScaledUiAmount({ token })).rejects.toThrow('no answer');

			expect(get(erc20ScaledUiAmountStore)[token.id]).toBeUndefined();
		});

		it("should reject a multiplier of zero in the user's language, the contract as its cause", async () => {
			mockUiMultiplier.mockResolvedValue(ZERO);

			const load = loadErc20ScaledUiAmount({ token });

			await expect(load).rejects.toThrow(
				replacePlaceholders(en.send.error.scaled_ui_amount_unreadable, { $symbol: token.symbol })
			);
			await expect(load).rejects.toHaveProperty('cause', token.address);

			expect(get(erc20ScaledUiAmountStore)[token.id]).toBeUndefined();
		});
	});

	describe('isErc20ScaledUiAmountToken', () => {
		it('should tell a token with a scaled UI amount from one without', async () => {
			await expect(isErc20ScaledUiAmountToken(token)).resolves.toBeTruthy();

			erc20ScaledUiAmountStore.reset();
			mockSupportsScaledUiAmount.mockResolvedValue(false);

			await expect(isErc20ScaledUiAmountToken(token)).resolves.toBeFalsy();
		});
	});

	describe('loadErc20ScaledUiAmountForRecord', () => {
		const recordToken = (name: string) => ({ ...token, id: parseTokenId(name) });

		it('should read an ERC-20 not read yet, once however often a record names it', async () => {
			const named = recordToken('RecordedToken');

			loadErc20ScaledUiAmountForRecord(named);
			loadErc20ScaledUiAmountForRecord(named);

			await vi.waitFor(() => expect(get(erc20ScaledUiAmountStore)[named.id]).toBe(fourfold));

			expect(mockSupportsScaledUiAmount).toHaveBeenCalledOnce();
			expect(mockUiMultiplier).toHaveBeenCalledOnce();
		});

		it('should read nothing for a token the store holds, or for one that is no ERC-20', () => {
			const held = recordToken('HeldToken');

			erc20ScaledUiAmountStore.set({ tokenId: held.id, multiplier: null });

			loadErc20ScaledUiAmountForRecord(held);
			loadErc20ScaledUiAmountForRecord(ETHEREUM_TOKEN);

			expect(infuraErc20Providers).not.toHaveBeenCalled();
		});

		it('should leave a token that cannot be read unread, without reading it again', async () => {
			const failing = recordToken('FailingToken');

			mockSupportsScaledUiAmount.mockRejectedValue(new Error('no answer'));

			loadErc20ScaledUiAmountForRecord(failing);

			await vi.waitFor(() => expect(mockSupportsScaledUiAmount).toHaveBeenCalledOnce());

			loadErc20ScaledUiAmountForRecord(failing);

			expect(mockSupportsScaledUiAmount).toHaveBeenCalledOnce();
			expect(get(erc20ScaledUiAmountStore)[failing.id]).toBeUndefined();
		});
	});

	describe('toErc20RawAmount and toErc20ScaledAmount', () => {
		it('should convert between the scaled terms and raw units', async () => {
			await expect(toErc20RawAmount({ token, amount: 8n })).resolves.toBe(2n);
			await expect(toErc20ScaledAmount({ token, amount: 2n })).resolves.toBe(8n);
		});

		it('should leave the amount of a token without a scaled UI amount unchanged', async () => {
			mockSupportsScaledUiAmount.mockResolvedValue(false);

			await expect(toErc20RawAmount({ token, amount: 8n })).resolves.toBe(8n);
			await expect(toErc20ScaledAmount({ token, amount: 2n })).resolves.toBe(2n);
		});

		it('should pass the age the multiplier may have', async () => {
			await toErc20RawAmount({ token, amount: 8n });
			await toErc20ScaledAmount({ token, amount: 2n, maxAgeMillis: 0 });

			expect(mockUiMultiplier).toHaveBeenCalledTimes(2);
		});
	});

	describe('toStoredErc20ScaledAmount', () => {
		it('should state nothing for an ERC-20 not read yet', () => {
			expect(toStoredErc20ScaledAmount({ token, amount: 2n })).toBeUndefined();
		});

		it('should scale with the multiplier held, without reading it', () => {
			erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: fourfold });

			expect(toStoredErc20ScaledAmount({ token, amount: 2n })).toBe(8n);
			expect(infuraErc20Providers).not.toHaveBeenCalled();
		});

		it('should leave the amount of a token read without a scaled UI amount, or of no ERC-20, unchanged', () => {
			erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: null });

			expect(toStoredErc20ScaledAmount({ token, amount: 2n })).toBe(2n);
			expect(toStoredErc20ScaledAmount({ token: ETHEREUM_TOKEN, amount: 2n })).toBe(2n);
		});
	});

	describe('toErc20TransferAmount', () => {
		const params = { token, from: mockEthAddress };

		it('should move the raw amount the typed one stands for, with the multiplier read now', async () => {
			erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: 2n * fourfold });

			mockBalance.mockResolvedValue(10n);

			await expect(toErc20TransferAmount({ ...params, amount: 8n })).resolves.toBe(2n);

			expect(mockUiMultiplier).toHaveBeenCalledOnce();
			expect(mockBalance).toHaveBeenCalledExactlyOnceWith({
				contract: token,
				address: mockEthAddress
			});
		});

		it('should move the whole raw balance for the whole balance shown', async () => {
			mockUiMultiplier.mockResolvedValue(half);
			mockBalance.mockResolvedValue(3n);

			// Raw 3 states 1 at a half, as raw 2 does: converted back, 1 would leave a unit behind.
			await expect(toErc20TransferAmount({ ...params, amount: 1n })).resolves.toBe(3n);
		});

		it('should convert with a newer multiplier stored while the balance is read', async () => {
			mockBalance.mockImplementation(() => {
				erc20ScaledUiAmountStore.set({
					tokenId: token.id,
					multiplier: 2n * fourfold,
					readAt: now + 1
				});

				return Promise.resolve(10n);
			});

			// Raw 10 states 40 at four, the multiplier read first, but 80 at eight: 40 is raw 5.
			await expect(toErc20TransferAmount({ ...params, amount: 40n })).resolves.toBe(5n);
		});

		it('should refuse a positive amount below what one raw unit is worth', async () => {
			await expect(toErc20TransferAmount({ ...params, amount: 3n })).rejects.toThrow(
				en.send.assertion.amount_invalid
			);
		});

		it('should leave the amount of a token without a scaled UI amount unchanged, reading no balance', async () => {
			mockSupportsScaledUiAmount.mockResolvedValue(false);

			await expect(toErc20TransferAmount({ ...params, amount: 3n })).resolves.toBe(3n);

			expect(mockBalance).not.toHaveBeenCalled();
		});

		it('should not convert when the token cannot be read', async () => {
			mockUiMultiplier.mockRejectedValue(new Error('no multiplier'));

			await expect(toErc20TransferAmount({ ...params, amount: 8n })).rejects.toThrow(
				'no multiplier'
			);
		});
	});
});
