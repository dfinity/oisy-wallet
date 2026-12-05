import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { SEPOLIA_TOKEN } from '$env/tokens/tokens.eth.env';
import { enabledErc20Tokens } from '$eth/derived/erc20.derived';
import { enabledEthereumTokens } from '$eth/derived/tokens.derived';
import type { Erc20Token } from '$eth/types/erc20';
import { decodeQrCode } from '$eth/utils/qr-code.utils';
import { assertIsNetworkEthereum } from '$lib/utils/network.utils';
import { parseToken } from '$lib/utils/parse.utils';
import { decodeQrCodeUrn } from '$lib/utils/qr-code.utils';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress3 } from '$tests/mocks/eth.mock';
import { setupTestnetsStore } from '$tests/utils/testnets.test-utils';
import { setupUserNetworksStore } from '$tests/utils/user-networks.test-utils';
import { get } from 'svelte/store';

vi.mock('$lib/utils/qr-code.utils', () => ({
	decodeQrCodeUrn: vi.fn()
}));

describe('decodeQrCode', () => {
	const token = SEPOLIA_TOKEN;
	const destination = 'some-address';
	const amount = 1.23;
	const urn = 'some-urn';

	setupTestnetsStore('enabled');
	setupUserNetworksStore('allEnabled');

	const otherProps = {
		expectedToken: token,
		ethereumTokens: get(enabledEthereumTokens),
		ercTokens: get(enabledErc20Tokens)
	};

	const mockDecodeQrCodeUrn = vi.mocked(decodeQrCodeUrn);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should return { result } when result is not success', () => {
		const response = decodeQrCode({ status: 'cancelled', ...otherProps });

		expect(response).toEqual({ status: 'cancelled' });
	});

	it('should return { status: "cancelled" } when code is nullish', () => {
		const response = decodeQrCode({ status: 'success', code: undefined, ...otherProps });

		expect(response).toEqual({ status: 'cancelled' });
	});

	it('should return { status: "success", destination: code } when payment is nullish', () => {
		mockDecodeQrCodeUrn.mockReturnValue(undefined);

		const response = decodeQrCode({ status: 'success', code: urn, ...otherProps });

		expect(response).toEqual({ status: 'success', destination: urn });

		expect(mockDecodeQrCodeUrn).toHaveBeenCalledWith({ urn });
	});

	it('should return { status: "token_incompatible" } when tokens do not match', () => {
		const payment = {
			prefix: `not-${token.symbol}`,
			destination,
			amount
		};
		mockDecodeQrCodeUrn.mockReturnValue(payment);

		const response = decodeQrCode({
			status: 'success',
			code: urn,
			...otherProps
		});

		expect(response).toEqual({ status: 'token_incompatible' });

		expect(mockDecodeQrCodeUrn).toHaveBeenCalledWith({ urn });
	});

	it('should return { status: "success", destination, token, amount } when everything matches', () => {
		assertIsNetworkEthereum(token.network);

		const payment = {
			prefix: 'ethereum',
			destination,
			value: '1230000000000000000',
			ethereumChainId: token.network.chainId.toString()
		};
		mockDecodeQrCodeUrn.mockReturnValue(payment);

		const response = decodeQrCode({
			status: 'success',
			code: urn,
			...otherProps
		});

		expect(response).toEqual({
			status: 'success',
			destination,
			symbol: token.symbol,
			amount: `${amount}`
		});

		expect(mockDecodeQrCodeUrn).toHaveBeenCalledWith({ urn });
	});

	describe('ETH amount', () => {
		const decodeValue = (value: string) => {
			assertIsNetworkEthereum(token.network);

			mockDecodeQrCodeUrn.mockReturnValue({
				prefix: 'ethereum',
				destination,
				value,
				ethereumChainId: token.network.chainId.toString()
			});

			return decodeQrCode({ status: 'success', code: urn, ...otherProps });
		};

		it.each([
			{ value: '1234500000000000', expected: '0.0012345' },
			{ value: '123456789123456789', expected: '0.123456789123456789' },
			{ value: '1', expected: '0.000000000000000001' },
			{ value: '2.014e18', expected: '2.014' },
			{ value: '0', expected: '0' }
		])('should convert the value $value wei exactly to $expected ETH', ({ value, expected }) => {
			expect(decodeValue(value)).toEqual({
				status: 'success',
				destination,
				symbol: token.symbol,
				amount: expected
			});
		});

		it.each(['1.5', '0.5e0', '1e78'])(
			'should keep the destination but fill in no amount for the value %s',
			(value) => {
				expect(decodeValue(value)).toEqual({
					status: 'success',
					destination,
					symbol: token.symbol,
					amount: undefined
				});
			}
		);
	});

	describe('ERC-20 amount', () => {
		const sixDecimalsToken: Erc20Token = { ...mockValidErc20Token, decimals: 6 };

		const erc20Props = {
			expectedToken: sixDecimalsToken,
			ethereumTokens: [],
			ercTokens: [sixDecimalsToken]
		};

		const transferPayment = (params: { uint256?: string; value?: string }) => ({
			prefix: 'ethereum',
			destination: sixDecimalsToken.address,
			functionName: 'transfer',
			address: mockEthAddress3,
			ethereumChainId: ETHEREUM_NETWORK.chainId.toString(),
			...params
		});

		it('should read uint256 in the token smallest unit', () => {
			mockDecodeQrCodeUrn.mockReturnValue(transferPayment({ uint256: '1000000' }));

			expect(decodeQrCode({ status: 'success', code: urn, ...erc20Props })).toEqual({
				status: 'success',
				destination: mockEthAddress3,
				symbol: sixDecimalsToken.symbol,
				amount: '1'
			});
		});

		it('should keep every digit of a uint256 beyond the exact range of a JavaScript number', () => {
			mockDecodeQrCodeUrn.mockReturnValue(transferPayment({ uint256: '123456789123456789' }));

			expect(decodeQrCode({ status: 'success', code: urn, ...erc20Props })).toEqual({
				status: 'success',
				destination: mockEthAddress3,
				symbol: sixDecimalsToken.symbol,
				amount: '123456789123.456789'
			});
		});

		it('should not take the amount of a transfer from value', () => {
			mockDecodeQrCodeUrn.mockReturnValue(transferPayment({ value: '1000000' }));

			expect(decodeQrCode({ status: 'success', code: urn, ...erc20Props })).toEqual({
				status: 'success',
				destination: mockEthAddress3,
				symbol: sixDecimalsToken.symbol,
				amount: undefined
			});
		});

		it('should fill in an amount that the send converts back to the requested smallest units', async () => {
			const { decodeQrCodeUrn: actualDecodeQrCodeUrn } = await vi.importActual<{
				decodeQrCodeUrn: typeof decodeQrCodeUrn;
			}>('$lib/utils/qr-code.utils');
			mockDecodeQrCodeUrn.mockImplementation(actualDecodeQrCodeUrn);

			const code = `ethereum:${sixDecimalsToken.address}@1/transfer?address=${mockEthAddress3}&uint256=1000000`;

			const response = decodeQrCode({ status: 'success', code, ...erc20Props });

			expect(response).toEqual({
				status: 'success',
				destination: mockEthAddress3,
				symbol: sixDecimalsToken.symbol,
				amount: '1'
			});

			expect(parseToken({ value: `${response.amount}`, unitName: sixDecimalsToken.decimals })).toBe(
				1_000_000n
			);
		});
	});
});
