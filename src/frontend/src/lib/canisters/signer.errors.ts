import type {
	BtcSignPrehashError,
	EthAddressError,
	PaymentError,
	GetAddressError as SignerCanisterBtcError,
	SendBtcError as SignerCanisterSendBtcError
} from '$declarations/signer/signer.did';
import { CanisterInternalError } from '$lib/canisters/errors';
import { jsonReplacer, nonNullish } from '@dfinity/utils';

const mapPaymentErrorToMessage = (err: PaymentError): string => {
	if ('UnsupportedPaymentType' in err) {
		return 'Unsupported payment type';
	}
	if ('LedgerWithdrawFromError' in err) {
		return `Ledger error: ${JSON.stringify(err.LedgerWithdrawFromError.error, jsonReplacer)}`;
	}
	if ('LedgerUnreachable' in err) {
		return `Ledger unreachable: ${JSON.stringify(err.LedgerUnreachable, jsonReplacer)}`;
	}
	if ('LedgerTransferFromError' in err) {
		return `Ledger error: ${JSON.stringify(err.LedgerTransferFromError, jsonReplacer)}`;
	}
	if ('InsufficientFunds' in err) {
		return `Insufficient funds needed ${err.InsufficientFunds.needed} but available ${err.InsufficientFunds.available}`;
	}
	return 'Unknown PaymentError';
};

// Keeps the variant, so a flow can tell why the signer refused to be paid.
export class SignerCanisterPaymentError extends CanisterInternalError {
	constructor(readonly paymentError: PaymentError) {
		super(mapPaymentErrorToMessage(paymentError));
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && nonNullish(value);

// `getSchnorrPublicKey` and `signWithSchnorr` throw the canister's error variant as it is; the other
// calls throw a `SignerCanisterPaymentError`.
const paymentErrorOf = (err: unknown): unknown => {
	if (err instanceof SignerCanisterPaymentError) {
		return err.paymentError;
	}

	return isRecord(err) ? err.PaymentError : undefined;
};

// The cycles ledger's error when the signer couldn't withdraw a charged call's (CC) charge.
const withdrawalErrorOf = (err: unknown): Record<string, unknown> | undefined => {
	const paymentError = paymentErrorOf(err);
	const withdrawal = isRecord(paymentError) ? paymentError.LedgerWithdrawFromError : undefined;
	const ledgerError = isRecord(withdrawal) ? withdrawal.error : undefined;

	return isRecord(ledgerError) ? ledgerError : undefined;
};

const statedAllowanceOf = (err: unknown): bigint | undefined => {
	const insufficient = withdrawalErrorOf(err)?.InsufficientAllowance;
	const allowance = isRecord(insufficient) ? insufficient.allowance : undefined;

	return typeof allowance === 'bigint' ? allowance : undefined;
};

const statedBalanceOf = (err: unknown): bigint | undefined => {
	const insufficient = withdrawalErrorOf(err)?.InsufficientFunds;
	const balance = isRecord(insufficient) ? insufficient.balance : undefined;

	return typeof balance === 'bigint' ? balance : undefined;
};

// The error and the ones it keeps as its `cause`, in order. A flow may wrap a charged call's (CC)
// error and keep it as the cause, as a Liquidium SOL transfer that was never sent does. A chain that
// loops ends at the first error seen again.
const causeChainOf = (err: unknown): unknown[] => {
	const chain: unknown[] = [];
	let current = err;

	while (nonNullish(current) && !chain.includes(current)) {
		chain.push(current);
		current = current instanceof Error ? current.cause : undefined;
	}

	return chain;
};

// The OISY allowance stated by a CC that failed with an insufficient allowance, or `undefined` for
// any other error, wherever it sits in the chain of causes.
export const insufficientAllowanceOf = (err: unknown): bigint | undefined =>
	causeChainOf(err).map(statedAllowanceOf).find(nonNullish);

// The balance of OISY's cycles account stated by a CC that failed because that account was short, or
// `undefined` for any other error, wherever it sits in the chain of causes. The ledger checks the
// balance after the allowance, so the OISY allowance may still have been enough.
export const insufficientFundsOf = (err: unknown): bigint | undefined =>
	causeChainOf(err).map(statedBalanceOf).find(nonNullish);

// Whether OISY couldn't pay a CC, for its allowance or for its cycles balance: either way the user
// gets the same toasts and text.
export const isUncoveredCharge = (err: unknown): boolean =>
	nonNullish(insufficientAllowanceOf(err)) || nonNullish(insufficientFundsOf(err));

// A CC paid with the user's own cycles that their approval or their TCYCLES balance could not cover.
export class OwnCyclesShortError extends SignerCanisterPaymentError {}

// The error a CC paid with the user's own cycles reaches the flow with: an `OwnCyclesShortError`
// when their approval or their TCYCLES balance could not cover it, any other error as it was.
export const toOwnCyclesError = (err: unknown): unknown => {
	const paymentError = paymentErrorOf(err);
	const withdrawal = isRecord(paymentError) ? paymentError.LedgerWithdrawFromError : undefined;
	const ledgerError = isRecord(withdrawal) ? withdrawal.error : undefined;

	// Each level is checked as for the stated allowance, so the variant below is the signer's.
	return isRecord(ledgerError) &&
		('InsufficientAllowance' in ledgerError || 'InsufficientFunds' in ledgerError)
		? new OwnCyclesShortError(paymentError as PaymentError)
		: err;
};

// Whether a CC failed because the usage credits could not cover it: OISY's, for its allowance or its
// cycles balance, or the user's own cycles. Each counts wherever it sits in the chain of causes.
export const isUsageCreditsShort = (err: unknown): boolean =>
	isUncoveredCharge(err) || causeChainOf(err).some((cause) => cause instanceof OwnCyclesShortError);

export const mapSignerCanisterBtcError = (err: SignerCanisterBtcError): CanisterInternalError => {
	if ('InternalError' in err) {
		return new CanisterInternalError(err.InternalError.msg);
	}
	if ('PaymentError' in err) {
		return new SignerCanisterPaymentError(err.PaymentError);
	}
	return new CanisterInternalError('Unknown SignerCanisterBtcError');
};

export const mapSignerCanisterSendBtcError = (
	err: SignerCanisterSendBtcError
): CanisterInternalError => {
	if ('InternalError' in err) {
		return new CanisterInternalError(err.InternalError.msg);
	}
	if ('PaymentError' in err) {
		return new SignerCanisterPaymentError(err.PaymentError);
	}
	if ('BuildP2wpkhError' in err) {
		return new CanisterInternalError(JSON.stringify(err.BuildP2wpkhError, jsonReplacer));
	}
	return new CanisterInternalError('Unknown SignerCanisterSendBtcError');
};

export const mapSignerCanisterBtcSignPrehashError = (
	err: BtcSignPrehashError
): CanisterInternalError => {
	if ('InvalidHash' in err) {
		return new CanisterInternalError(err.InvalidHash.msg);
	}
	if ('SigningError' in err) {
		return new CanisterInternalError(`Signing error: ${err.SigningError}`);
	}
	if ('PaymentError' in err) {
		return new SignerCanisterPaymentError(err.PaymentError);
	}
	return new CanisterInternalError('Unknown BtcSignPrehashError');
};

export const mapSignerCanisterGetEthAddressError = (
	err: EthAddressError
): CanisterInternalError => {
	if ('SigningError' in err) {
		return new CanisterInternalError(`Signing error: ${err.SigningError}`);
	}

	if ('PaymentError' in err) {
		return new SignerCanisterPaymentError(err.PaymentError);
	}

	return new CanisterInternalError('Unknown GenericSigningError');
};
