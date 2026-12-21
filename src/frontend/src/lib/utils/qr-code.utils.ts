import {
	DecodedUrnSchema,
	URN_EIP681_NUMBER_PARAMS,
	URN_NUMERIC_PARAMS,
	URN_STRING_PARAMS,
	type DecodedUrn,
	type QrResponse,
	type QrStatus
} from '$lib/types/qr-code';
import type { OptionToken } from '$lib/types/token';
import { consoleWarn } from '$lib/utils/console.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { decodePayment } from '@icp-sdk/canisters/ledger/icrc';

/**
 * Decodes a URN string into a DecodedUrn object, breaking it down into its components.
 *
 * The URN string is expected to follow the pattern defined by the regex:
 * /^([a-zA-Z]+):([a-zA-Z0-9\-.]+)(@(\d+))?(\/([a-zA-Z]+))?(\?(.*))?$/
 *
 * This regex pattern is inspired by multiple sources with each respective URN scheme:
 * - For IC: https://github.com/dfinity/ICRC/issues/22
 * - For ETH: https://eips.ethereum.org/EIPS/eip-681
 * - For BTC: https://github.com/bitcoin/bips/blob/master/bip-0021.mediawiki
 *
 * @param {Object} params - The parameters object.
 * @param {string} params.urn - The URN string to decode.
 * @returns {DecodedUrn | undefined} The decoded URN object, or undefined if the URN string does not match the expected pattern.
 */
export const decodeQrCodeUrn = ({ urn }: { urn: string }): DecodedUrn | undefined => {
	const regex = /^([a-zA-Z]+):([a-zA-Z0-9\-.]+)(@(\d+))?(\/([a-zA-Z]+))?(\?(.*))?$/;

	const match = urn.match(regex);
	if (isNullish(match)) {
		return;
	}

	const [_, prefix, destination, , networkId, , functionName, , queryString] = match;

	const processParam = ([key, value]: [string, string]) => {
		if ((URN_NUMERIC_PARAMS as readonly string[]).includes(key)) {
			return { [key]: parseFloat(value) };
		}

		if (([...URN_STRING_PARAMS, ...URN_EIP681_NUMBER_PARAMS] as readonly string[]).includes(key)) {
			return { [key]: value };
		}

		if (!isNaN(parseFloat(value))) {
			return { [key]: parseFloat(value) };
		}
		return { [key]: value };
	};

	const parseQueryString = (
		qs: string
	): { [key: string]: string | number | undefined } | undefined => {
		try {
			// A URI query is not form data: `+` is a literal plus (RFC 3986), as in EIP-681's
			// `value=+1000000`, which `URLSearchParams` would otherwise read as a space.
			return [...new URLSearchParams(qs.replaceAll('+', '%2B')).entries()].reduce(
				(acc, entry) => ({
					...acc,
					...processParam(entry)
				}),
				{}
			);
		} catch (error: unknown) {
			consoleWarn('Invalid query string:', error);
		}
	};

	const params = nonNullish(queryString) ? parseQueryString(queryString) : {};

	// Conservatively, it returns nothing if the function is unable to decipher the query parameters
	if (isNullish(params)) {
		return;
	}

	const decodedUrn = {
		prefix,
		destination,
		...(networkId && { ethereumChainId: networkId }),
		...(functionName && { functionName }),
		...params
	};

	const result = DecodedUrnSchema.safeParse(decodedUrn);

	if (!result.success) {
		consoleWarn('QR code cannot be correctly parsed:', result.error);
		return;
	}
	return result.data;
};

export const decodeQrCode = ({
	status,
	code,
	expectedToken
}: {
	status: QrStatus;
	code?: string;
	expectedToken?: OptionToken;
}): QrResponse => {
	if (status !== 'success') {
		return { status };
	}

	if (isNullish(code)) {
		return { status: 'cancelled' };
	}

	const payment = decodePayment(code);

	if (isNullish(payment)) {
		return { status: 'success', destination: code };
	}

	const { token: symbol, identifier: destination, amount } = payment;

	if (nonNullish(expectedToken) && symbol.toLowerCase() !== expectedToken.symbol.toLowerCase()) {
		return { status: 'token_incompatible' };
	}

	return { status: 'success', destination, symbol, amount };
};
