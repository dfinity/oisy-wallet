import type { BtcAddress } from '$btc/types/address';
import type {
	Network as BitcoinNetwork,
	BtcSignPrehashRequest,
	EthAddressRequest,
	EthPersonalSignRequest,
	EthSignPrehashRequest,
	EthSignTransactionRequest,
	GetBalanceRequest,
	PaymentType,
	SendBtcResponse,
	SignBtcResponse,
	_SERVICE as SignerService
} from '$declarations/signer/signer.did';
import { idlFactory as idlCertifiedFactorySigner } from '$declarations/signer/signer.factory.certified.did';
import { idlFactory as idlFactorySigner } from '$declarations/signer/signer.factory.did';
import type { EthAddress } from '$eth/types/address';
import { getAgent } from '$lib/actors/agents.ic';
import {
	P2WPKH,
	SIGNER_PAYMENT_TYPE,
	signerOwnCyclesPaymentType
} from '$lib/canisters/signer.constants';
import {
	mapSignerCanisterBtcError,
	mapSignerCanisterBtcSignPrehashError,
	mapSignerCanisterGetEthAddressError,
	mapSignerCanisterSendBtcError
} from '$lib/canisters/signer.errors';
import type {
	GenericSignWithEcdsaParams,
	GetSchnorrPublicKeyParams,
	SendBtcParams,
	SignWithSchnorrParams
} from '$lib/types/api';
import type { CreateCanisterOptions } from '$lib/types/canister';
import { mapDerivationPath } from '$lib/utils/signer.utils';
import {
	Canister,
	createServices,
	fromDefinedNullable,
	hexStringToUint8Array,
	toNullable,
	uint8ArrayToHexString
} from '@dfinity/utils';
import type { Principal } from '@icp-sdk/core/principal';

export class SignerCanister extends Canister<SignerService> {
	private constructor(
		id: Principal,
		service: SignerService,
		certifiedService: SignerService,
		// Who calls: the owner of the reserve usage credits that `payingWithOwnCycles` charges.
		private readonly callerPrincipal: Principal,
		// How every call of this instance pays: from the OISY allowance, or from the caller's reserve
		// usage credits for the instance `payingWithOwnCycles` returns.
		private readonly paymentType: PaymentType = SIGNER_PAYMENT_TYPE
	) {
		super(id, service, certifiedService);
	}

	static async create({
		identity,
		...options
	}: CreateCanisterOptions<SignerService>): Promise<SignerCanister> {
		const agent = await getAgent({ identity });

		const { service, certifiedService, canisterId } = createServices<SignerService>({
			options: {
				...options,
				agent
			},
			idlFactory: idlFactorySigner,
			certifiedIdlFactory: idlCertifiedFactorySigner
		});

		return new SignerCanister(canisterId, service, certifiedService, identity.getPrincipal());
	}

	// The same canister, with every call charged to the caller's reserve usage credits.
	payingWithOwnCycles = (): SignerCanister =>
		new SignerCanister(
			this.canisterId,
			this.service,
			this.certifiedService,
			this.callerPrincipal,
			signerOwnCyclesPaymentType(this.callerPrincipal)
		);

	getBtcAddress = async ({ network }: { network: BitcoinNetwork }): Promise<BtcAddress> => {
		const { btc_caller_address } = this.caller({
			certified: true
		});

		const response = await btc_caller_address({ network, address_type: P2WPKH }, [
			this.paymentType
		]);

		if ('Ok' in response) {
			const {
				Ok: { address }
			} = response;
			return address;
		}

		throw mapSignerCanisterBtcError(response.Err);
	};

	getBtcBalance = async ({
		network,
		minConfirmations
	}: {
		network: BitcoinNetwork;
		minConfirmations?: number;
	}): Promise<bigint> => {
		const { btc_caller_balance } = this.caller({
			certified: true
		});

		const request: GetBalanceRequest = {
			network,
			address_type: P2WPKH,
			min_confirmations: toNullable(minConfirmations)
		};
		const response = await btc_caller_balance(request, [this.paymentType]);

		if ('Ok' in response) {
			const {
				Ok: { balance }
			} = response;
			return balance;
		}

		throw mapSignerCanisterBtcError(response.Err);
	};

	getEthAddress = async (): Promise<EthAddress> => {
		const { eth_address } = this.caller({
			certified: true
		});

		/* Note: `eth_address` gets the Ethereum address of a given principal, defaulting to the caller if not provided. */
		/*       In OISY, we derive the ETH address from the caller. Therefore, we are not providing a principal as an argument. */
		const request: EthAddressRequest = { principal: [] };
		const response = await eth_address(request, [this.paymentType]);

		if ('Ok' in response) {
			const {
				Ok: { address }
			} = response;
			return address;
		}

		throw mapSignerCanisterGetEthAddressError(response.Err);
	};

	signTransaction = async ({
		transaction
	}: {
		transaction: EthSignTransactionRequest;
	}): Promise<string> => {
		const { eth_sign_transaction } = this.caller({
			certified: true
		});

		const response = await eth_sign_transaction(transaction, [this.paymentType]);

		// If the response does not match the type signature, so has neither `Ok` nor `Err`,
		// will typescript have thrown an error before this point?  Ditto for the other APIs.
		// It seems safer to check for `Ok` in response, and always throw an error if it's not there.

		if ('Ok' in response) {
			const {
				Ok: { signature }
			} = response;
			return signature;
		}

		throw mapSignerCanisterGetEthAddressError(response.Err);
	};

	personalSign = async ({ message }: { message: string }): Promise<string> => {
		const { eth_personal_sign } = this.caller({
			certified: true
		});

		const request: EthPersonalSignRequest = { message };
		const response = await eth_personal_sign(request, [this.paymentType]);

		if ('Ok' in response) {
			const {
				Ok: { signature }
			} = response;
			return signature;
		}

		throw mapSignerCanisterGetEthAddressError(response.Err);
	};

	signPrehash = async ({ hash }: { hash: string }): Promise<string> => {
		const { eth_sign_prehash } = this.caller({
			certified: true
		});

		const request: EthSignPrehashRequest = { hash };
		const response = await eth_sign_prehash(request, [this.paymentType]);

		if ('Ok' in response) {
			const {
				Ok: { signature }
			} = response;
			return signature;
		}

		throw mapSignerCanisterGetEthAddressError(response.Err);
	};

	signBtcPrehash = async ({ hash }: { hash: Uint8Array }): Promise<Uint8Array> => {
		const { btc_sign_prehash } = this.caller({
			certified: true
		});

		// The signer signs the digest under the caller's BTC key (schema `0x00`), matching the
		// advertised P2WPKH address — unlike `generic_sign_with_ecdsa`, which signs under a generic
		// key. The response is a raw `r || s`; the caller recovers the recovery id from the known
		// public key (see `encodeRecoverableSignature`).
		const request: BtcSignPrehashRequest = { hash: uint8ArrayToHexString(hash) };
		const response = await btc_sign_prehash(request, [this.paymentType]);

		if ('Ok' in response) {
			const {
				Ok: { signature }
			} = response;
			return hexStringToUint8Array(signature);
		}

		throw mapSignerCanisterBtcSignPrehashError(response.Err);
	};

	sendBtc = async ({
		feeSatoshis,
		utxosToSpend,
		...rest
	}: SendBtcParams): Promise<SendBtcResponse> => {
		const { btc_caller_send } = this.caller({
			certified: true
		});

		const response = await btc_caller_send(
			{
				address_type: P2WPKH,
				utxos_to_spend: utxosToSpend,
				fee_satoshis: feeSatoshis,
				...rest
			},
			[this.paymentType]
		);

		if ('Ok' in response) {
			const { Ok } = response;
			return Ok;
		}

		throw mapSignerCanisterSendBtcError(response.Err);
	};

	signBtc = async ({
		feeSatoshis,
		utxosToSpend,
		...rest
	}: SendBtcParams): Promise<SignBtcResponse> => {
		const { btc_caller_sign } = this.caller({
			certified: true
		});

		const response = await btc_caller_sign(
			{
				address_type: P2WPKH,
				utxos_to_spend: utxosToSpend,
				fee_satoshis: feeSatoshis,
				...rest
			},
			[this.paymentType]
		);

		if ('Ok' in response) {
			const { Ok } = response;
			return Ok;
		}

		throw mapSignerCanisterSendBtcError(response.Err);
	};

	getSchnorrPublicKey = async ({
		derivationPath,
		keyId
	}: GetSchnorrPublicKeyParams): Promise<Uint8Array> => {
		const { schnorr_public_key } = this.caller({
			certified: true
		});

		const response = await schnorr_public_key(
			{
				key_id: keyId,
				canister_id: [],
				derivation_path: mapDerivationPath(derivationPath)
			},
			[this.paymentType]
		);

		if ('Ok' in response) {
			const { public_key } = fromDefinedNullable(response.Ok);
			return public_key;
		}

		// TODO: map error like the other methods when SchnorrPublicKeyError is exposed in the Signer repo
		throw response.Err;
	};

	signWithSchnorr = async ({
		message,
		derivationPath,
		keyId
	}: SignWithSchnorrParams): Promise<Uint8Array> => {
		const { schnorr_sign } = this.caller({
			certified: true
		});

		const response = await schnorr_sign(
			{
				aux: [],
				key_id: keyId,
				derivation_path: mapDerivationPath(derivationPath),
				message
			},
			[this.paymentType]
		);

		if ('Ok' in response) {
			const { signature } = fromDefinedNullable(response.Ok);
			return signature;
		}

		// TODO: map error like the other methods when SchnorrSignError is exposed in the Signer repo
		throw response.Err;
	};

	genericSignWithEcdsa = async ({
		derivationPath,
		keyId,
		messageHash
	}: GenericSignWithEcdsaParams): Promise<Uint8Array> => {
		const { generic_sign_with_ecdsa } = this.caller({
			certified: true
		});

		// Note: the candid signature is `(opt PaymentType, SignWithEcdsaArgument)`, so the
		// payment type is the first argument here (unlike the other signer methods).
		const response = await generic_sign_with_ecdsa([this.paymentType], {
			key_id: keyId,
			derivation_path: mapDerivationPath(derivationPath),
			message_hash: messageHash
		});

		if ('Ok' in response) {
			const { signature } = fromDefinedNullable(response.Ok);
			return signature;
		}

		throw mapSignerCanisterGetEthAddressError(response.Err);
	};
}
