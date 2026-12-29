import type { BtcAddress } from '$btc/types/address';
import type {
	Network as BitcoinNetwork,
	EthSignTransactionRequest,
	SendBtcResponse,
	SignBtcResponse
} from '$declarations/signer/signer.did';
import type { EthAddress } from '$eth/types/address';
import { CanisterApi } from '$lib/api/canister.api';
import { SignerCanister } from '$lib/canisters/signer.canister';
import {
	insufficientAllowanceOf,
	insufficientFundsOf,
	toOwnCyclesError
} from '$lib/canisters/signer.errors';
import { SIGNER_CANISTER_ID } from '$lib/constants/app.constants';
import {
	trackChargedCallInsufficientAllowance,
	trackChargedCallInsufficientFunds
} from '$lib/services/allowance-analytics.services';
import {
	reportOisyCyclesShort,
	requestAllowanceAfterInsufficientAllowance
} from '$lib/services/allowance-request.services';
import { canPayWithOwnCycles } from '$lib/services/own-cycles.services';
import { type AllowanceToast, allowanceToastStore } from '$lib/stores/allowance-toast.store';
import type {
	GenericSignWithEcdsaParams,
	GetSchnorrPublicKeyParams,
	InsufficientAllowanceOutcome,
	SendBtcParams,
	SignWithSchnorrParams
} from '$lib/types/api';
import type { CanisterApiFunctionParams } from '$lib/types/canister';
import { assertNonNullish, isNullish, nonNullish } from '@dfinity/utils';

const signerApi = new CanisterApi<SignerCanister>();

export const getBtcAddress = async ({
	identity,
	network
}: CanisterApiFunctionParams<{
	network: BitcoinNetwork;
}>): Promise<BtcAddress> =>
	await callSigner({
		identity,
		method: 'btc_caller_address',
		call: ({ getBtcAddress }) => getBtcAddress({ network })
	});

export const getEthAddress = async ({ identity }: CanisterApiFunctionParams): Promise<EthAddress> =>
	await callSigner({
		identity,
		method: 'eth_address',
		call: ({ getEthAddress }) => getEthAddress()
	});

export const getBtcBalance = async ({
	identity,
	network,
	canisterId,
	minConfirmations,
	withOwnCycles
}: CanisterApiFunctionParams<{
	network: BitcoinNetwork;
	minConfirmations?: number;
	withOwnCycles?: boolean;
}>): Promise<bigint> =>
	await callSigner({
		identity,
		canisterId,
		method: 'btc_caller_balance',
		withOwnCycles,
		call: ({ getBtcBalance }) => getBtcBalance({ network, minConfirmations })
	});

export const signTransaction = async ({
	transaction,
	identity
}: CanisterApiFunctionParams<{
	transaction: EthSignTransactionRequest;
}>): Promise<string> =>
	await callSigner({
		identity,
		method: 'eth_sign_transaction',
		call: ({ signTransaction }) => signTransaction({ transaction })
	});

export const signBtc = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SendBtcParams>): Promise<SignBtcResponse> =>
	await callSigner({ identity, method: 'btc_caller_sign', call: ({ signBtc }) => signBtc(params) });

export const signMessage = async ({
	message,
	identity
}: CanisterApiFunctionParams<{ message: string }>): Promise<string> =>
	await callSigner({
		identity,
		method: 'eth_personal_sign',
		call: ({ personalSign }) => personalSign({ message })
	});

export const signPrehash = async ({
	hash,
	identity
}: CanisterApiFunctionParams<{
	hash: string;
}>): Promise<string> =>
	await callSigner({
		identity,
		method: 'eth_sign_prehash',
		call: ({ signPrehash }) => signPrehash({ hash })
	});

export const signBtcPrehash = async ({
	hash,
	identity
}: CanisterApiFunctionParams<{ hash: Uint8Array }>): Promise<Uint8Array> =>
	await callSigner({
		identity,
		method: 'btc_sign_prehash',
		call: ({ signBtcPrehash }) => signBtcPrehash({ hash })
	});

export const sendBtc = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SendBtcParams>): Promise<SendBtcResponse> =>
	await callSigner({ identity, method: 'btc_caller_send', call: ({ sendBtc }) => sendBtc(params) });

export const getSchnorrPublicKey = async ({
	identity,
	...rest
}: CanisterApiFunctionParams<GetSchnorrPublicKeyParams>): Promise<Uint8Array> =>
	await callSigner({
		identity,
		method: 'schnorr_public_key',
		call: ({ getSchnorrPublicKey }) => getSchnorrPublicKey(rest)
	});

export const signWithSchnorr = async ({
	identity,
	...rest
}: CanisterApiFunctionParams<SignWithSchnorrParams>): Promise<Uint8Array> =>
	await callSigner({
		identity,
		method: 'schnorr_sign',
		call: ({ signWithSchnorr }) => signWithSchnorr(rest)
	});

export const genericSignWithEcdsa = async ({
	identity,
	...rest
}: CanisterApiFunctionParams<GenericSignWithEcdsaParams>): Promise<Uint8Array> =>
	await callSigner({
		identity,
		method: 'generic_sign_with_ecdsa',
		call: ({ genericSignWithEcdsa }) => genericSignWithEcdsa(rest)
	});

// Every signer call is a charged call (CC), so this is the one place that handles an insufficient
// allowance for all of them, and no flow needs to know about it: it sends the allowance request (AR)
// before the flow sees the error and, when a new allowance came through, repeats the CC once. A CC
// refused for its allowance ran nothing, so the repeat is like the first try. When the OISY allowance
// can't pay, the user's own cycles pay instead, if they allowed some and the CC lets them. A CC that
// OISY's cycles account can't cover is handled like a refused AR, without one, as a new allowance
// wouldn't help. Any other answer, or a repeat that fails, reaches the flow as the error it would
// have seen anyway.
const callSigner = async <T>({
	identity,
	canisterId,
	method,
	withOwnCycles = true,
	call
}: CanisterApiFunctionParams<{
	// The canister method `call` calls, as analytics counts it when the CC is not covered.
	method: string;
	// Off for a CC no user action asked for, such as a balance read on a timer: the user's own cycles
	// would pay it again and again, with nothing sent.
	withOwnCycles?: boolean;
	call: (signer: SignerCanister) => Promise<T>;
}>): Promise<T> => {
	const signer = await signerCanister({ identity, canisterId });

	// Read once per CC, and only when the OISY allowance can't pay it.
	let ownCycles: Promise<boolean> | undefined;
	const canPayWithOwn = (): Promise<boolean> =>
		(ownCycles ??= withOwnCycles ? canPayWithOwnCycles({ identity }) : Promise.resolve(false));

	// Even within a minute of a refused AR the OISY allowance comes first: what is left of it may still
	// cover a cheaper CC. The AR cooldown only stops new ARs.
	try {
		return await call(signer);
	} catch (err: unknown) {
		const allowance = insufficientAllowanceOf(err);

		if (isNullish(allowance)) {
			if (isNullish(insufficientFundsOf(err))) {
				throw err;
			}

			return await callWithOwnCyclesWhenOisyCyclesShort({
				signer,
				method,
				call,
				err,
				canPayWithOwn
			});
		}

		trackChargedCallInsufficientAllowance({ method });

		const outcome = await requestAllowanceAfterInsufficientAllowance({ identity, allowance });

		if (outcome !== 'repeat') {
			return await callWithOwnCyclesInstead({
				signer,
				method,
				call,
				err,
				outcome,
				canPayWithOwn
			});
		}

		try {
			return await call(signer);
		} catch (repeatErr: unknown) {
			if (nonNullish(insufficientFundsOf(repeatErr))) {
				return await callWithOwnCyclesWhenOisyCyclesShort({
					signer,
					method,
					call,
					err: repeatErr,
					canPayWithOwn
				});
			}

			if (isNullish(insufficientAllowanceOf(repeatErr))) {
				throw repeatErr;
			}

			// Refused again with a new allowance: the CC costs more than the OISY allowance covers.
			trackChargedCallInsufficientAllowance({ method });

			return await callWithOwnCyclesInstead({
				signer,
				method,
				call,
				err: repeatErr,
				outcome: 'exceeded',
				canPayWithOwn
			});
		}
	}
};

// OISY's cycles account can't pay the CC: it counts as a refused AR, so the allowance issue is set and
// the user's own cycles pay instead, if they allowed some.
const callWithOwnCyclesWhenOisyCyclesShort = async <T>({
	signer,
	method,
	call,
	err,
	canPayWithOwn
}: {
	signer: SignerCanister;
	method: string;
	call: (signer: SignerCanister) => Promise<T>;
	err: unknown;
	canPayWithOwn: () => Promise<boolean>;
}): Promise<T> => {
	trackChargedCallInsufficientFunds({ method });

	reportOisyCyclesShort();

	return await callWithOwnCyclesInstead({
		signer,
		method,
		call,
		err,
		outcome: 'refused',
		canPayWithOwn
	});
};

// The OISY allowance can't pay the CC, so the user's own cycles pay it, if they allowed some. After
// a refused AR, the allowance-issue toast says the free credits are used up, and that the user's
// own credits pay now when they did. A CC that costs more than the OISY allowance covers gets no
// toast when they paid. Otherwise the CC fails with the toast for its outcome.
const callWithOwnCyclesInstead = async <T>({
	signer,
	method,
	call,
	err,
	outcome,
	canPayWithOwn
}: {
	signer: SignerCanister;
	method: string;
	call: (signer: SignerCanister) => Promise<T>;
	err: unknown;
	outcome: Exclude<InsufficientAllowanceOutcome, 'repeat'>;
	canPayWithOwn: () => Promise<boolean>;
}): Promise<T> => {
	const failedToast: AllowanceToast =
		outcome === 'refused' ? { toast: 'issue' } : { toast: 'exceeded' };

	if (!(await canPayWithOwn())) {
		allowanceToastStore.set(failedToast);

		throw err;
	}

	return await callWithOwnCycles({
		signer,
		method,
		call,
		paidToast: outcome === 'refused' ? { toast: 'issue', ownCycles: true } : undefined,
		failedToast
	});
};

// When the user's own cycles can't pay either, the flow gets the usage-credits error text.
const callWithOwnCycles = async <T>({
	signer,
	method,
	call,
	paidToast,
	failedToast
}: {
	signer: SignerCanister;
	method: string;
	call: (signer: SignerCanister) => Promise<T>;
	paidToast?: AllowanceToast;
	failedToast: AllowanceToast;
}): Promise<T> => {
	try {
		const result = await call(signer.payingWithOwnCycles());

		if (nonNullish(paidToast)) {
			allowanceToastStore.set(paidToast);
		}

		return result;
	} catch (err: unknown) {
		// Counted like a CC the OISY allowance couldn't cover: the user's approval ran out.
		if (nonNullish(insufficientAllowanceOf(err))) {
			trackChargedCallInsufficientAllowance({ method });
		}

		allowanceToastStore.set(failedToast);

		throw toOwnCyclesError(err);
	}
};

const signerCanister = async ({
	identity,
	nullishIdentityErrorMessage,
	canisterId = SIGNER_CANISTER_ID
}: CanisterApiFunctionParams): Promise<SignerCanister> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	return await signerApi.getCanister({
		identity,
		canisterId,
		create: SignerCanister.create
	});
};
