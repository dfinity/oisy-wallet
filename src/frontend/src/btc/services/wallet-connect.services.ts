import { createBtcPrehashSigner } from '$btc/services/btc-sign.services';
import type { BtcAddress, OptionBtcAddress } from '$btc/types/address';
import type {
	WalletConnectBtcDecodedPsbt,
	WalletConnectBtcDecodedPsbtInput,
	WalletConnectBtcDecodedPsbtOutput,
	WalletConnectBtcPsbtOutputData
} from '$btc/types/wallet-connect';
import {
	bitcoinSignedMessageHash,
	buildBtcAccountAddresses,
	deriveBtcPublicKey,
	encodeRecoverableSignature,
	resolvePsbtInputPrevout
} from '$btc/utils/wallet-connect.utils';
import { BIP122_CHAINS } from '$env/bip122-chains.env';
import { BTC_MAINNET_NETWORK_ID, BTC_TESTNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import {
	BITCOIN_CANISTER_IDS,
	IC_CKBTC_MINTER_CANISTER_ID
} from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import { getUtxosQuery } from '$icp/api/bitcoin.api';
import { outpointToKey } from '$icp/utils/btc.utils';
import { signBtcPrehash } from '$lib/api/signer.api';
import { ZERO } from '$lib/constants/app.constants';
import { UNEXPECTED_ERROR } from '$lib/constants/wallet-connect.constants';
import { ProgressStepsSign } from '$lib/enums/progress-steps';
import {
	execute,
	type WalletConnectCallBackParams,
	type WalletConnectExecuteParams
} from '$lib/services/wallet-connect.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
import type { NullishIdentity } from '$lib/types/identity';
import type { NetworkId } from '$lib/types/network';
import type { ResultSuccess } from '$lib/types/utils';
import type { OptionWalletConnectListener } from '$lib/types/wallet-connect';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { fromNullable, isNullish, nonNullish, uint8ArrayToHexString } from '@dfinity/utils';
import type { BitcoinDid } from '@icp-sdk/canisters/ckbtc';
import type { WalletKitTypes } from '@reown/walletkit';
import {
	address as btcAddressLib,
	script as btcScript,
	networks,
	opcodes,
	payments,
	Psbt,
	type Network
} from 'bitcoinjs-lib';
import { get } from 'svelte/store';

type WalletConnectSignMessageParams = WalletConnectExecuteParams & {
	listener: OptionWalletConnectListener;
	address: OptionBtcAddress;
	modalNext: () => void;
	progress: (step: ProgressStepsSign) => void;
	identity: NullishIdentity;
};

/**
 * Extract the message of a Reown bitcoin `signMessage` request.
 *
 * Reown sends the message as a UTF-8 string in `params.message`; we keep the raw value for both
 * the review screen and the Bitcoin signed-message hashing.
 */
export const decodeMessage = (request: WalletKitTypes.SessionRequest): string => {
	const { message } = request.params.request.params as { message?: string };

	return message ?? '';
};

interface WalletConnectGetAccountAddressesParams {
	listener: OptionWalletConnectListener;
	request: WalletKitTypes.SessionRequest;
	identity: NullishIdentity;
	// First-external P2WPKH address per BTC network. Keyed by network id so we can resolve the one
	// matching the request's CAIP-2 chain id.
	addresses: Map<NetworkId, OptionBtcAddress>;
}

/**
 * Resolve the BTC network and address the request targets from its CAIP-2 chain id
 * (`bip122:<genesis>`).
 *
 * Falls back to a nullish address when the chain id is unknown or its address is not loaded; the
 * caller then rejects the request. The network id is surfaced so the advertised BIP-84 derivation
 * path can be chosen per network (mainnet vs test networks).
 */
const resolveRequestTarget = ({
	request,
	addresses
}: Pick<WalletConnectGetAccountAddressesParams, 'request' | 'addresses'>): {
	networkId: NetworkId | undefined;
	address: OptionBtcAddress;
} => {
	const { chainId } = request.params;

	const networkId: NetworkId | undefined = BIP122_CHAINS[chainId]?.networkId;

	return {
		networkId,
		address: nonNullish(networkId) ? addresses.get(networkId) : undefined
	};
};

/**
 * Respond to a Reown bitcoin `getAccountAddresses` request directly, without a user modal.
 *
 * The request only reveals the account's already-public BTC address, public key and derivation
 * path — no signing and no spend — so it is answered automatically (mirroring how dApps also read
 * it from `sessionProperties.bip122_getAccountAddresses` on approval). Rejects with the standard
 * WalletConnect error when the targeted address or the identity is missing.
 */
export const getAccountAddresses = ({
	listener,
	request,
	identity,
	addresses
}: WalletConnectGetAccountAddressesParams): Promise<ResultSuccess> =>
	execute({
		params: { request, listener },
		callback: async ({
			request,
			listener
		}: WalletConnectCallBackParams): Promise<ResultSuccess> => {
			const { id, topic } = request;

			const { address, networkId } = resolveRequestTarget({ request, addresses });

			if (isNullish(address) || isNullish(networkId)) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.wallet_not_initialized }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			if (isNullish(identity)) {
				toastsError({
					msg: { text: get(i18n).auth.error.no_internet_identity }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			try {
				const principal = identity.getPrincipal();

				if (
					!isAddressOfKey({
						address,
						publicKey: deriveBtcPublicKey({ principal }),
						network: bitcoinJsNetwork(request.params.chainId)
					})
				) {
					toastsError({
						msg: { text: get(i18n).wallet_connect.error.btc_address_not_signer }
					});

					await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

					return { success: false };
				}

				const message = buildBtcAccountAddresses({
					address,
					principal,
					networkId
				});

				await listener.approveRequest({ id, topic, message });

				return { success: true };
			} catch (err: unknown) {
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				throw err;
			}
		},
		toastMsg: replacePlaceholders(get(i18n).wallet_connect.info.transaction_executed, {
			$method: request.params.request.method
		})
	});

export const sign = ({
	address,
	modalNext,
	progress,
	identity,
	...params
}: WalletConnectSignMessageParams): Promise<ResultSuccess> =>
	execute({
		params,
		callback: async ({
			request,
			listener
		}: WalletConnectCallBackParams): Promise<ResultSuccess> => {
			const { id, topic } = request;

			const { message } = request.params.request.params as { message?: string };

			if (isNullish(address)) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.wallet_not_initialized }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			if (isNullish(message)) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.unknown_parameter }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			if (isNullish(identity)) {
				toastsError({
					msg: { text: get(i18n).auth.error.no_internet_identity }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			modalNext();

			try {
				progress(ProgressStepsSign.SIGN);

				const publicKey = deriveBtcPublicKey({ principal: identity.getPrincipal() });

				if (
					!isAddressOfKey({
						address,
						publicKey,
						network: bitcoinJsNetwork(request.params.chainId)
					})
				) {
					toastsError({
						msg: { text: get(i18n).wallet_connect.error.btc_address_not_signer }
					});

					await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

					return { success: false };
				}

				const messageHash = bitcoinSignedMessageHash(message);

				const rawSignature = await signBtcPrehash({
					identity,
					hash: messageHash
				});

				const signature = encodeRecoverableSignature({
					signature: rawSignature,
					messageHash,
					publicKey
				});

				progress(ProgressStepsSign.APPROVE_WALLET_CONNECT);

				await listener.approveRequest({
					id,
					topic,
					message: { signature, address }
				});

				progress(ProgressStepsSign.DONE);

				return { success: true };
			} catch (err: unknown) {
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				throw err;
			}
		},
		toastMsg: replacePlaceholders(get(i18n).wallet_connect.info.transaction_executed, {
			$method: params.request.params.request.method
		})
	});

// Reown bitcoin `signPsbt` request parameters —
// https://docs.reown.com/advanced/multichain/rpc-reference/bitcoin-rpc
interface WalletConnectSignPsbtRequestParams {
	psbt?: string;
	signInputs?: { address?: string; index?: number; sighashTypes?: number[] }[];
	broadcast?: boolean;
}

const bitcoinJsNetwork = (chainId: string | undefined): Network => {
	const networkId = nonNullish(chainId) ? BIP122_CHAINS[chainId]?.networkId : undefined;

	if (networkId === BTC_MAINNET_NETWORK_ID) {
		return networks.bitcoin;
	}

	if (networkId === BTC_TESTNET_NETWORK_ID) {
		return networks.testnet;
	}

	// Regtest (local-only) shares testnet address parameters; default to it for non-mainnet chains.
	return networks.regtest;
};

// A request is reviewed and answered with the wallet's loaded address, while its signature comes
// from the key of the signed-in identity: both have to name the same account.
const isAddressOfKey = ({
	address,
	publicKey,
	network
}: {
	address: BtcAddress;
	publicKey: Uint8Array;
	network: Network;
}): boolean => payments.p2wpkh({ pubkey: Buffer.from(publicKey), network }).address === address;

// `OP_1` followed by a push of a 32-byte witness program.
const isP2trScript = (script: Uint8Array): boolean =>
	script.length === 34 && script[0] === opcodes.OP_1 && script[1] === 32;

const safeOutputAddress = ({
	script,
	network
}: {
	script: Uint8Array;
	network: Network;
}): string | undefined => {
	// bitcoinjs-lib names a Taproot output through `payments.p2tr`, which throws without `initEccLib`,
	// and the frontend has no ECC library. Encoding the witness program as an address needs none.
	if (isP2trScript(script)) {
		return btcAddressLib.toBech32(Buffer.from(script.subarray(2)), 1, network.bech32);
	}

	try {
		return btcAddressLib.fromOutputScript(Buffer.from(script), network);
	} catch (_: unknown) {
		// Scripts with no address form, such as a bare public key or `OP_RETURN` data.
	}
};

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

const opReturnData = (script: Uint8Array): WalletConnectBtcPsbtOutputData | undefined => {
	if (script[0] !== opcodes.OP_RETURN) {
		return;
	}

	const [, push, ...rest] = btcScript.decompile(Buffer.from(script)) ?? [];

	if (nonNullish(push) && typeof push !== 'number' && rest.length === 0) {
		const text = Buffer.from(push).toString('latin1');

		if (PRINTABLE_ASCII.test(text)) {
			return { text };
		}
	}

	return { hex: uint8ArrayToHexString(script.subarray(1)) };
};

/**
 * The wallet's UTXO set as the Bitcoin canister lists it, read in full across its pages.
 *
 * Only mainnet requests are ever signed (see `signPsbt`), so only the mainnet set is read; any other
 * request gets an empty set.
 */
export const loadPsbtWalletUtxos = async ({
	request,
	address,
	identity
}: {
	request: WalletKitTypes.SessionRequest;
	address: OptionBtcAddress;
	identity: NullishIdentity;
}): Promise<BitcoinDid.utxo[]> => {
	if (isNullish(address) || bitcoinJsNetwork(request.params.chainId) !== networks.bitcoin) {
		return [];
	}

	const utxos: BitcoinDid.utxo[] = [];
	let page: Uint8Array | undefined;

	do {
		const { utxos: pageUtxos, next_page } = await getUtxosQuery({
			identity,
			bitcoinCanisterId: BITCOIN_CANISTER_IDS[IC_CKBTC_MINTER_CANISTER_ID],
			network: 'mainnet',
			address,
			page
		});

		utxos.push(...pageUtxos);
		page = fromNullable(next_page);
	} while (nonNullish(page));

	return utxos;
};

interface DecodedPsbtInput {
	input: WalletConnectBtcDecodedPsbtInput;
	ambiguous: boolean;
	unverified: boolean;
}

const AMBIGUOUS_PSBT_INPUT: DecodedPsbtInput = {
	input: { address: undefined, value: undefined, signedByWallet: false },
	ambiguous: true,
	unverified: false
};

const decodePsbtInput = ({
	input,
	outpoint,
	address,
	walletUtxoValues,
	network
}: {
	input: Psbt['data']['inputs'][number];
	outpoint: Psbt['txInputs'][number];
	address: OptionBtcAddress;
	walletUtxoValues: Map<string, bigint>;
	network: Network;
}): DecodedPsbtInput => {
	const { prevout, proven, ambiguous } = resolvePsbtInputPrevout({ input, outpoint });

	if (ambiguous) {
		return AMBIGUOUS_PSBT_INPUT;
	}

	const inputAddress = nonNullish(prevout)
		? safeOutputAddress({ script: prevout.script, network })
		: undefined;

	const walletUtxoValue = walletUtxoValues.get(
		outpointToKey({ txid: outpoint.hash, vout: outpoint.index })
	);

	// The outpoint is one of the wallet's own UTXOs, whatever script the PSBT states for it: an input
	// is recognised as the wallet's by what it spends, and whatever the PSBT says about it must agree.
	if (nonNullish(address) && nonNullish(walletUtxoValue)) {
		if (nonNullish(prevout) && (prevout.value !== walletUtxoValue || inputAddress !== address)) {
			return AMBIGUOUS_PSBT_INPUT;
		}

		return {
			input: { address, value: walletUtxoValue, signedByWallet: true },
			ambiguous: false,
			unverified: false
		};
	}

	const signedByWallet = nonNullish(address) && inputAddress === address;

	return {
		input: {
			address: inputAddress,
			value: proven ? prevout?.value : undefined,
			signedByWallet
		},
		ambiguous: false,
		// Outside the UTXO set, the script an input states does not establish whose output it spends,
		// so its value must be proven whichever address it names.
		unverified: !proven
	};
};

/**
 * Decode a Reown bitcoin `signPsbt` request for the review screen.
 *
 * Parses the base64 PSBT with bitcoinjs-lib and surfaces the inputs, outputs, the total value of the
 * wallet-owned inputs being signed, the fee and the `broadcast` flag, so the user never blind-signs.
 * Every figure is derived from the previous output the signing path itself reads
 * (`resolvePsbtInputPrevout`), and the whole decode is flagged `ambiguous` as soon as one input
 * contradicts itself, since one wrong input value distorts the total and the fee too.
 *
 * Only values OISY can check are shown: an input spending one of the wallet's UTXOs (`walletUtxos`)
 * is priced from that set, any other input from the previous transaction its outpoint names, and
 * the decode is flagged `unverified` as soon as one input is established neither way. Each output is
 * named by its address, or by the data an `OP_RETURN` output carries, and the decode is flagged
 * `undescribed` as soon as one output is named neither way.
 * Throws if the PSBT is missing or cannot be parsed.
 */
export const decodePsbt = ({
	request,
	address,
	walletUtxos
}: {
	request: WalletKitTypes.SessionRequest;
	address: OptionBtcAddress;
	walletUtxos: BitcoinDid.utxo[];
}): WalletConnectBtcDecodedPsbt => {
	const { psbt, broadcast } = request.params.request.params as WalletConnectSignPsbtRequestParams;

	if (isNullish(psbt)) {
		throw new Error('Missing PSBT in the WalletConnect signPsbt request.');
	}

	const network = bitcoinJsNetwork(request.params.chainId);
	const parsed = Psbt.fromBase64(psbt, { network });

	const walletUtxoValues = new Map(
		walletUtxos.map(({ outpoint, value }) => [outpointToKey(outpoint), value])
	);

	const decodedInputs = parsed.data.inputs.map((input, index) =>
		decodePsbtInput({
			input,
			outpoint: parsed.txInputs[index],
			address,
			walletUtxoValues,
			network
		})
	);

	const ambiguous = decodedInputs.some(({ ambiguous }) => ambiguous);
	const unverified = decodedInputs.some(({ unverified }) => unverified);

	const inputs = decodedInputs.map(({ input }) => input);

	const outputs: WalletConnectBtcDecodedPsbtOutput[] = parsed.txOutputs.map(
		({ value, address: outputAddress, script }) => {
			const data = opReturnData(script);

			return {
				address: outputAddress ?? safeOutputAddress({ script, network }),
				...(nonNullish(data) && { data }),
				value: BigInt(value)
			};
		}
	);

	const undescribed = outputs.some(({ address, data }) => isNullish(address) && isNullish(data));

	const totalSignedInputs = inputs.reduce(
		(acc, { value, signedByWallet }) => (signedByWallet && nonNullish(value) ? acc + value : acc),
		ZERO
	);

	// Fee is only knowable when the value of every input is.
	const allInputsHaveValue = inputs.every(({ value }) => nonNullish(value));
	const fee = allInputsHaveValue
		? inputs.reduce((acc, { value }) => acc + (value ?? ZERO), ZERO) -
			outputs.reduce((acc, { value }) => acc + value, ZERO)
		: undefined;

	return {
		inputs,
		outputs,
		totalSignedInputs,
		fee,
		broadcast: broadcast ?? false,
		ambiguous,
		unverified,
		undescribed
	};
};

type WalletConnectSignPsbtParams = WalletConnectExecuteParams & {
	listener: OptionWalletConnectListener;
	address: OptionBtcAddress;
	modalNext: () => void;
	progress: (step: ProgressStepsSign) => void;
	identity: NullishIdentity;
};

/**
 * Sign a Reown bitcoin `signPsbt` request (sign-only, `broadcast: false`).
 *
 * Only the wallet's own P2WPKH inputs listed in `signInputs` are signed. bitcoinjs-lib computes the
 * BIP-143 sighash (SIGHASH_ALL) internally and we delegate the raw secp256k1 signature to
 * `generic_sign_with_ecdsa` via a custom async signer whose public key is the caller's derived
 * P2WPKH key. We attach the partial signatures and return the updated PSBT WITHOUT finalizing or
 * broadcasting — the dApp finalizes/broadcasts. `broadcast: true` is rejected (deferred work) and
 * non-P2WPKH inputs (e.g. Taproot/ordinals) are out of scope and rejected.
 */
export const signPsbt = ({
	address,
	modalNext,
	progress,
	identity,
	...params
}: WalletConnectSignPsbtParams): Promise<ResultSuccess> =>
	execute({
		params,
		callback: async ({
			request,
			listener
		}: WalletConnectCallBackParams): Promise<ResultSuccess> => {
			const { id, topic } = request;

			const {
				psbt,
				signInputs,
				broadcast = false
			} = request.params.request.params as WalletConnectSignPsbtRequestParams;

			if (isNullish(address)) {
				toastsError({ msg: { text: get(i18n).wallet_connect.error.wallet_not_initialized } });
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
				return { success: false };
			}

			if (isNullish(psbt)) {
				toastsError({ msg: { text: get(i18n).wallet_connect.error.unknown_parameter } });
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
				return { success: false };
			}

			if (isNullish(identity)) {
				toastsError({ msg: { text: get(i18n).auth.error.no_internet_identity } });
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
				return { success: false };
			}

			if (broadcast) {
				toastsError({ msg: { text: get(i18n).wallet_connect.error.btc_broadcast_not_supported } });
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
				return { success: false };
			}

			// TODO(security): temporary workaround — restrict signPsbt to BTC mainnet.
			// OISY derives a single ECDSA key for all BTC networks, so the P2WPKH script and the
			// BIP-143 sighash are identical across mainnet/testnet/regtest; a signature obtained via a
			// non-mainnet request is therefore valid for a mainnet spend of the same key. Until BTC keys
			// are network-segregated (or the UTXO's network can be cryptographically proven), reject
			// non-mainnet signPsbt. This guard is independent of the approved WC namespaces because
			// incoming session_request chainIds are NOT validated against them.
			// `bitcoinJsNetwork` is the single chainId→network mapping; unknown/non-mainnet chains
			// resolve to a non-`networks.bitcoin` value, so this also covers unknown chain ids.
			const network = bitcoinJsNetwork(request.params.chainId);

			if (network !== networks.bitcoin) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.btc_non_mainnet_sign_not_supported }
				});
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
				return { success: false };
			}

			modalNext();

			try {
				progress(ProgressStepsSign.SIGN);

				const signer = createBtcPrehashSigner({ identity });

				if (!isAddressOfKey({ address, publicKey: signer.publicKey, network })) {
					toastsError({
						msg: { text: get(i18n).wallet_connect.error.btc_address_not_signer }
					});
					await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
					return { success: false };
				}

				const parsed = Psbt.fromBase64(psbt, { network });

				// The review prices the request from `decodePsbt`; refuse whatever it could not display
				// faithfully, so no signature is ever produced for figures the user did not see. The UTXO
				// set is read again rather than taken from the review, so the check holds at signing time.
				// Without it, as in the review, only inputs their previous transaction proves can pass.
				const walletUtxos = await loadPsbtWalletUtxos({ request, address, identity }).catch(
					(_: unknown) => []
				);

				const { ambiguous, unverified, undescribed } = decodePsbt({
					request,
					address,
					walletUtxos
				});

				if (ambiguous) {
					toastsError({
						msg: { text: get(i18n).wallet_connect.error.btc_psbt_input_ambiguous }
					});
					await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
					return { success: false };
				}

				if (unverified) {
					toastsError({
						msg: { text: get(i18n).wallet_connect.error.btc_psbt_input_unverified }
					});
					await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
					return { success: false };
				}

				if (undescribed) {
					toastsError({
						msg: { text: get(i18n).wallet_connect.error.btc_psbt_output_undescribed }
					});
					await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
					return { success: false };
				}

				// Expected P2WPKH script for the wallet's own key — used to confirm an input is ours and
				// of the only address type we can sign (the signer manages a single P2WPKH key).
				const walletWitnessScript = payments.p2wpkh({ pubkey: signer.publicKey, network }).output;

				// Reown's `signInputs` selects which inputs to sign; if absent, sign every input that is
				// ours. Each must be a P2WPKH input owned by this wallet — anything else is rejected.
				const indicesToSign = nonNullish(signInputs)
					? signInputs
							.map(({ index }) => index)
							.filter((index): index is number => nonNullish(index))
					: parsed.data.inputs.map((_, index) => index);

				for (const index of indicesToSign) {
					const input = parsed.data.inputs[index];

					if (isNullish(input?.witnessUtxo)) {
						toastsError({
							msg: { text: get(i18n).wallet_connect.error.btc_psbt_input_not_segwit }
						});
						await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
						return { success: false };
					}

					// Checked against the previous output the sighash is built from, not against the
					// `witnessUtxo` alone, since the ambiguity guard above already proved the two agree.
					const { prevout } = resolvePsbtInputPrevout({
						input,
						outpoint: parsed.txInputs[index]
					});

					if (
						isNullish(prevout) ||
						isNullish(walletWitnessScript) ||
						Buffer.compare(Buffer.from(prevout.script), Buffer.from(walletWitnessScript)) !== 0
					) {
						toastsError({
							msg: { text: get(i18n).wallet_connect.error.btc_psbt_input_not_owned }
						});
						await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });
						return { success: false };
					}

					await parsed.signInputAsync(index, signer);
				}

				progress(ProgressStepsSign.APPROVE_WALLET_CONNECT);

				await listener.approveRequest({
					id,
					topic,
					message: { psbt: parsed.toBase64() }
				});

				progress(ProgressStepsSign.DONE);

				return { success: true };
			} catch (err: unknown) {
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				throw err;
			}
		},
		toastMsg: replacePlaceholders(get(i18n).wallet_connect.info.transaction_executed, {
			$method: params.request.params.request.method
		})
	});
