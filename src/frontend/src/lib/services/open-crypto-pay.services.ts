import { calculateBtcFee, payBtc } from '$btc/services/btc-open-crypto-pay.services';
import type { UtxosFee } from '$btc/types/btc-send';
import { isBitcoinToken } from '$btc/utils/token.utils';
import { isErc20ScaledUiAmountToken } from '$eth/services/erc20-scaled-ui-amount.services';
import { calculateEthFee, payEth } from '$eth/services/eth-open-crypto-pay.services';
import type { EthFeeResult } from '$eth/types/pay';
import { isTokenErc20 } from '$eth/utils/erc20.utils';
import { isDefaultEthereumToken } from '$eth/utils/eth.utils';
import { calculateIcFee, payIcp } from '$icp/services/ic-open-crypto-pay.services';
import type { IcFeeResult } from '$icp/types/pay';
import { isIcPayableToken } from '$icp/utils/ic-open-crypto-pay.utils';
import { isIcToken } from '$icp/validation/ic-token.validation';
import { ProgressStepsPayment } from '$lib/enums/progress-steps';
import { fetchOpenCryptoPay } from '$lib/rest/open-crypto-pay.rest';
import type {
	OpenCryptoPayResponse,
	PayParams,
	PayableToken,
	PayableTokenWithFees,
	ValidatedBtcPaymentData,
	ValidatedEthPaymentData,
	ValidatedIcPaymentData
} from '$lib/types/open-crypto-pay';
import {
	decodeLNURL,
	extractQuoteData,
	validateDecodedData
} from '$lib/utils/open-crypto-pay.utils';
import { decodeQrCodeUrn } from '$lib/utils/qr-code.utils';
import { isEmptyString, isNullish } from '@dfinity/utils';

const decodeLightningParam = (params: string): string => {
	const decoded = decodeLNURL(params);

	if (isNullish(decoded)) {
		throw new Error('Failed to decode lightning parameter');
	}

	return decoded;
};

const parseOpenCryptoPayCode = (qrText: string): string => {
	if (isEmptyString(qrText.trim())) {
		throw new Error('QR Code cannot be empty');
	}

	const url = new URL(qrText.trim());

	const lightningParam = url.searchParams.get('lightning');

	if (isNullish(lightningParam)) {
		throw new Error('Missing lightning parameter');
	}

	return decodeLightningParam(lightningParam);
};

export const processOpenCryptoPayCode = async (code: string): Promise<OpenCryptoPayResponse> => {
	const decodedApiUrl = parseOpenCryptoPayCode(code);
	return await fetchOpenCryptoPay<OpenCryptoPayResponse>(decodedApiUrl);
};

const calculateTokenFee = async (
	token: PayableToken
): Promise<EthFeeResult | UtxosFee | IcFeeResult | undefined> => {
	if (isBitcoinToken(token)) {
		return calculateBtcFee(token);
	}

	if (isDefaultEthereumToken(token) || isTokenErc20(token)) {
		// Open CryptoPay names an asset by its symbol and gives its amount as a plain decimal, so for a
		// token with a scaled UI amount it is not defined whether that amount is raw or scaled: such a
		// token gets no fee, and is not offered.
		if (isTokenErc20(token) && (await isErc20ScaledUiAmountToken(token))) {
			return;
		}

		return await calculateEthFee(token);
	}

	if (isIcToken(token)) {
		return calculateIcFee(token);
	}
};

export const calculateTokensWithFees = async (
	tokens: PayableToken[]
): Promise<PayableTokenWithFees[]> => {
	const feeResults = await Promise.allSettled(
		tokens.map(async (token) => ({
			...token,
			fee: await calculateTokenFee(token)
		}))
	);

	return feeResults.reduce<PayableTokenWithFees[]>((acc, result) => {
		if (result.status === 'fulfilled') {
			acc.push(result.value);
		}
		return acc;
	}, []);
};

const getValidatedTransactionData = async ({
	token,
	quoteId,
	callback,
	amount
}: Omit<PayParams, 'identity' | 'data' | 'progress'>): Promise<
	ValidatedEthPaymentData | ValidatedBtcPaymentData | ValidatedIcPaymentData | undefined
> => {
	const url = `${callback}?quote=${quoteId}&method=${token.network.pay.openCryptoPay}&asset=${token.symbol}`;
	const { uri } = await fetchOpenCryptoPay<{ uri: string }>(url);

	const decodedData = decodeQrCodeUrn({ urn: uri });

	return validateDecodedData({
		decodedData,
		token,
		amount,
		uri
	});
};

export const pay = async ({
	token,
	data,
	identity,
	amount,
	progress
}: Omit<PayParams, 'quoteId' | 'callback'>): Promise<void> => {
	progress(ProgressStepsPayment.CREATE_TRANSACTION);

	const { quoteId, callback } = extractQuoteData(data);

	const validatedData = await getValidatedTransactionData({
		token,
		quoteId,
		callback,
		amount
	});

	if (isNullish(validatedData)) {
		throw new Error('Payment data was not validated');
	}

	progress(ProgressStepsPayment.SIGN_TRANSACTION);

	if (isBitcoinToken(token)) {
		await payBtc({
			validatedData: validatedData as ValidatedBtcPaymentData,
			token,
			quoteId,
			callback,
			progress,
			identity
		});

		return;
	}

	if (isDefaultEthereumToken(token) || isTokenErc20(token)) {
		await payEth({
			validatedData: validatedData as ValidatedEthPaymentData,
			token,
			quoteId,
			callback,
			progress,
			identity
		});

		return;
	}

	if (isIcPayableToken(token)) {
		await payIcp({
			validatedData: validatedData as ValidatedIcPaymentData,
			token,
			quoteId,
			callback,
			progress,
			identity
		});
	}
};
