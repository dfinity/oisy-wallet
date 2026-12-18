import type { Erc20ScaledUiAmountData } from '$eth/stores/erc20-scaled-ui-amount.store';
import type { Erc20Token } from '$eth/types/erc20';
import type { Erc4626Token } from '$eth/types/erc4626';
import type { EthereumNetwork } from '$eth/types/network';
import { toErc20ScaledUiAmount } from '$eth/utils/erc20-scaled-ui-amount.utils';
import { isTokenErc20 } from '$eth/utils/erc20.utils';
import { MAX_UINT_256 } from '$lib/constants/app.constants';
import type { QrResponse, QrStatus } from '$lib/types/qr-code';
import type { OptionToken, Token } from '$lib/types/token';
import { formatToken } from '$lib/utils/format.utils';
import { isNetworkEthereum } from '$lib/utils/network.utils';
import { decodeQrCodeUrn } from '$lib/utils/qr-code.utils';
import { hexStringToUint8Array, isNullish, nonNullish } from '@dfinity/utils';
import Decimal from 'decimal.js';

const MAX_UINT_256_DECIMAL = new Decimal(MAX_UINT_256.toString());

// The URN schema has checked the number's format (`2.014e18` is valid). The bound comes before
// `toFixed`, which would otherwise write out every digit of `1e999999999`.
const parseEip681Integer = (number: string | undefined): bigint | undefined => {
	if (isNullish(number)) {
		return;
	}

	const decimal = new Decimal(number);

	return decimal.isInteger() && decimal.lte(MAX_UINT_256_DECIMAL)
		? BigInt(decimal.toFixed())
		: undefined;
};

// The send takes an ERC-20 with a scaled UI amount (ERC-8056) in its scaled terms, while EIP-681
// counts raw units. Until the token's multiplier is read, there is no amount to fill in.
const toSendUnits = ({
	amount,
	token,
	scaledUiAmounts
}: {
	amount: bigint;
	token: Token;
	scaledUiAmounts: Erc20ScaledUiAmountData;
}): bigint | undefined => {
	if (!isTokenErc20(token)) {
		return amount;
	}

	const multiplier = scaledUiAmounts[token.id];

	if (multiplier === undefined) {
		return;
	}

	return multiplier === null ? amount : toErc20ScaledUiAmount({ amount, multiplier });
};

export const decodeQrCode = ({
	status,
	code,
	expectedToken,
	ethereumTokens,
	ercTokens,
	scaledUiAmounts
}: {
	status: QrStatus;
	code?: string;
	expectedToken: OptionToken;
	ethereumTokens: Token[];
	ercTokens: (Erc20Token | Erc4626Token)[];
	scaledUiAmounts: Erc20ScaledUiAmountData;
}): QrResponse => {
	if (status !== 'success') {
		return { status };
	}

	if (isNullish(code)) {
		return { status: 'cancelled' };
	}

	const payment = decodeQrCodeUrn({ urn: code });

	if (isNullish(payment)) {
		return { status: 'success', destination: code };
	}

	// According to ETH standard EIP-681, the prop defined as 'destinationOrTokenAddress' can be:
	// - 'destination' when the QR code refers to the native token ETH (mainnet or testnet),
	// 		so it refers to the destination wallet.
	// - 'tokenAddress' when the QR code refers to an ERC20 token, so it refers to the address of
	// 		the ERC20 token.
	// To differentiate the two cases, there is the 'functionName' parameter equal to 'transfer' in
	// the QR code.
	// Source https://eips.ethereum.org/EIPS/eip-681
	const {
		prefix,
		destination: destinationOrTokenAddress,
		value,
		uint256,
		address,
		ethereumChainId,
		functionName
	} = payment;

	const destination = functionName === 'transfer' ? address : destinationOrTokenAddress;

	if (isNullish(destination)) {
		return { status: 'success', destination };
	}

	const normalizeChainId = (chainId: string): string => {
		if (chainId.startsWith('0x')) {
			return hexStringToUint8Array(chainId).toString();
		}
		return chainId;
	};

	const matchEthereumToken = ({
		tokenAddress,
		ethereumChainId,
		fallbackEthereumChainId
	}: {
		tokenAddress: string | undefined;
		ethereumChainId: string | undefined;
		fallbackEthereumChainId: string | bigint | number;
	}): Token | undefined => {
		const parsedEthereumChainId = nonNullish(ethereumChainId)
			? normalizeChainId(ethereumChainId)
			: fallbackEthereumChainId;

		if (nonNullish(tokenAddress)) {
			return (
				ercTokens.find(
					(token) =>
						token.address.toLowerCase() === tokenAddress.toLowerCase() &&
						token.network.chainId.toString() === parsedEthereumChainId.toString()
				) ?? undefined
			);
		}

		return (
			ethereumTokens.find(
				(token) =>
					isNetworkEthereum(token.network) &&
					token.network.chainId.toString() === parsedEthereumChainId.toString()
			) ?? undefined
		);
	};

	if (isNullish(expectedToken)) {
		return { status: 'token_incompatible' };
	}

	const token =
		prefix === 'ethereum'
			? matchEthereumToken({
					// If 'functionName' is 'transfer', 'destinationOrTokenAddress' refers to an ERC20 token
					// and is set as 'tokenAddress'. Otherwise, it should be 'undefined', to avoid passing
					// the address of the destination wallet as the address of the token.
					tokenAddress: functionName === 'transfer' ? destinationOrTokenAddress : undefined,
					ethereumChainId,
					fallbackEthereumChainId: (expectedToken.network as EthereumNetwork).chainId
				})
			: undefined;

	if (isNullish(token)) {
		return { status: 'token_incompatible' };
	}

	if (token.id !== expectedToken.id) {
		return { status: 'token_incompatible' };
	}

	// Both `value` (ETH) and `uint256` (ERC-20) count the token's smallest unit. The amount keeps
	// every digit, so the send asks for exactly what the code states; a code whose number is not a
	// whole count of that unit leaves the amount for the user to enter.
	const statedAmount = functionName === 'transfer' ? uint256 : value;

	const smallestUnits = parseEip681Integer(statedAmount);

	const sendUnits = nonNullish(smallestUnits)
		? toSendUnits({ amount: smallestUnits, token, scaledUiAmounts })
		: undefined;

	if (isNullish(sendUnits)) {
		// `null` clears an amount typed before the scan, so that it never stays next to the destination
		// of a code that asks for another amount. A code with no amount keeps it.
		return {
			status: 'success',
			destination,
			symbol: token.symbol,
			amount: isNullish(statedAmount) ? undefined : null
		};
	}

	const amount = formatToken({
		value: sendUnits,
		unitName: token.decimals,
		displayDecimals: token.decimals
	});

	return { status: 'success', destination, symbol: token.symbol, amount };
};
