import {
	isErc20ScaledUiAmountToken,
	toErc20RawAmount,
	toErc20ScaledAmount,
	toStoredErc20ScaledAmount
} from '$eth/services/erc20-scaled-ui-amount.services';
import {
	isScaledUiAmountToken,
	toRawTokenAmount,
	toScaledTokenAmount,
	toStoredScaledTokenAmount
} from '$lib/services/scaled-ui-amount.services';
import {
	isSplScaledUiAmountToken,
	toSplRawAmount,
	toSplScaledAmount,
	toStoredSplScaledAmount
} from '$sol/services/spl-scaled-ui-amount.services';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockValidSplToken } from '$tests/mocks/spl-tokens.mock';

vi.mock('$eth/services/erc20-scaled-ui-amount.services', () => ({
	isErc20ScaledUiAmountToken: vi.fn(),
	toErc20RawAmount: vi.fn(),
	toErc20ScaledAmount: vi.fn(),
	toStoredErc20ScaledAmount: vi.fn()
}));

vi.mock('$sol/services/spl-scaled-ui-amount.services', () => ({
	isSplScaledUiAmountToken: vi.fn(),
	toSplRawAmount: vi.fn(),
	toSplScaledAmount: vi.fn(),
	toStoredSplScaledAmount: vi.fn()
}));

describe('scaled-ui-amount.services', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(isErc20ScaledUiAmountToken).mockResolvedValue(true);
		vi.mocked(toErc20RawAmount).mockResolvedValue(1n);
		vi.mocked(toErc20ScaledAmount).mockResolvedValue(2n);
		vi.mocked(toStoredErc20ScaledAmount).mockReturnValue(3n);

		vi.mocked(isSplScaledUiAmountToken).mockResolvedValue(false);
		vi.mocked(toSplRawAmount).mockResolvedValue(4n);
		vi.mocked(toSplScaledAmount).mockResolvedValue(5n);
		vi.mocked(toStoredSplScaledAmount).mockReturnValue(6n);
	});

	it('should hand an ERC-20 to the EVM service', async () => {
		const params = { token: mockValidErc20Token, amount: 10n, maxAgeMillis: 0 };

		await expect(isScaledUiAmountToken(mockValidErc20Token)).resolves.toBeTruthy();
		await expect(toRawTokenAmount(params)).resolves.toBe(1n);
		await expect(toScaledTokenAmount(params)).resolves.toBe(2n);
		expect(toStoredScaledTokenAmount({ token: mockValidErc20Token, amount: 10n })).toBe(3n);

		expect(toErc20RawAmount).toHaveBeenCalledExactlyOnceWith(params);
		expect(toErc20ScaledAmount).toHaveBeenCalledExactlyOnceWith(params);
		expect(toSplRawAmount).not.toHaveBeenCalled();
		expect(toSplScaledAmount).not.toHaveBeenCalled();
		expect(isSplScaledUiAmountToken).not.toHaveBeenCalled();
	});

	it('should hand any other token to the Solana service', async () => {
		const params = { token: mockValidSplToken, amount: 10n, maxAgeMillis: 0 };

		await expect(isScaledUiAmountToken(mockValidSplToken)).resolves.toBeFalsy();
		await expect(toRawTokenAmount(params)).resolves.toBe(4n);
		await expect(toScaledTokenAmount(params)).resolves.toBe(5n);
		expect(toStoredScaledTokenAmount({ token: mockValidSplToken, amount: 10n })).toBe(6n);

		expect(toSplRawAmount).toHaveBeenCalledExactlyOnceWith(params);
		expect(toSplScaledAmount).toHaveBeenCalledExactlyOnceWith(params);
		expect(toErc20RawAmount).not.toHaveBeenCalled();
		expect(toErc20ScaledAmount).not.toHaveBeenCalled();
		expect(isErc20ScaledUiAmountToken).not.toHaveBeenCalled();
	});
});
