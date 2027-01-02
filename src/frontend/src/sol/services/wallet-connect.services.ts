import {
	TRACK_COUNT_WC_SOL_SEND_ERROR,
	TRACK_COUNT_WC_SOL_SEND_SUCCESS
} from '$lib/constants/analytics.constants';
import { UNEXPECTED_ERROR } from '$lib/constants/wallet-connect.constants';
import { ProgressStepsSendSol, ProgressStepsSign } from '$lib/enums/progress-steps';
import { trackEvent } from '$lib/services/analytics.services';
import {
	approveSentRequest,
	execute,
	type WalletConnectCallBackParams,
	type WalletConnectExecuteParams
} from '$lib/services/wallet-connect.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
import type { NullishIdentity } from '$lib/types/identity';
import type { NetworkId } from '$lib/types/network';
import type { Token } from '$lib/types/token';
import type { ResultSuccess } from '$lib/types/utils';
import type { OptionWalletConnectListener } from '$lib/types/wallet-connect';
import { consoleWarn } from '$lib/utils/console.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { waitForMilliseconds } from '$lib/utils/timeout.utils';
import {
	estimatePriorityFee,
	getMultipleAccountsInfo,
	getSolCreateAccountFee
} from '$sol/api/solana.api';
import {
	SOLANA_SIMULATION_TIMEOUT_MILLISECONDS,
	TOKEN_2022_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import {
	SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
	SESSION_REQUEST_SOL_SIGN_TRANSACTION
} from '$sol/constants/wallet-connect.constants';
import { solanaHttpRpc } from '$sol/providers/sol-rpc.providers';
import { loadSolProgramNames } from '$sol/services/sol-program-name.services';
import {
	sendSignedTransaction,
	setLifetimeAndFeePayerToTransaction
} from '$sol/services/sol-send.services';
import { signTransaction as executeSign } from '$sol/services/sol-sign.services';
import { simulateSolTransaction } from '$sol/services/sol-simulation.services';
import { calculateAssociatedTokenAddress } from '$sol/services/spl-accounts.services';
import { loadSplScaledUiAmounts } from '$sol/services/spl-scaled-ui-amount.services';
import { loadSplTokenMetadata } from '$sol/services/spl-token-metadata.services';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type { SolUnreadProgram } from '$sol/types/sol-simulation';
import type { SplTokenAddress } from '$sol/types/spl';
import { convertSolComputeUnitPriceToFee } from '$sol/utils/fee.utils';
import { safeMapNetworkIdToNetwork } from '$sol/utils/safe-network.utils';
import { mapSolInstructionSummaries } from '$sol/utils/sol-instruction-summary.utils';
import { asSolParsedRpcInstructionOrSelf } from '$sol/utils/sol-instructions.utils';
import {
	createSigner,
	signMessage as signMessageBytes,
	signTransaction,
	type CreateSignerParams
} from '$sol/utils/sol-sign.utils';
import { solUnreviewedNotDescribed } from '$sol/utils/sol-simulation.utils';
import { flattenInstructions } from '$sol/utils/sol-transaction-summary.utils';
import {
	countSolRequiredSignatures,
	decodeTransactionMessage,
	isSolCompiledTransactionMessage,
	isSolTransactionMessageWithDurableNonce,
	mapSolTransactionMessage,
	parseSolBase64TransactionMessage
} from '$sol/utils/sol-transactions.utils';
import {
	deriveSolTransferParties,
	mapSolTransferLegs
} from '$sol/utils/sol-transfer-parties.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { WalletKitTypes } from '@reown/walletkit';
import {
	getBase58Decoder,
	getBase58Encoder,
	getBase64Decoder,
	getTransactionEncoder,
	isTransactionMessageWithBlockhashLifetime,
	address as solAddress,
	type Base64EncodedWireTransaction
} from '@solana/kit';
import { get } from 'svelte/store';

interface WalletConnectDecodeTransactionParams {
	base64EncodedTransactionMessage: string;
	networkId: NetworkId;
	address: OptionSolAddress;
}

type WalletConnectSignTransactionParams = WalletConnectExecuteParams & {
	listener: OptionWalletConnectListener;
	address: OptionSolAddress;
	modalNext: () => void;
	progress: (step: ProgressStepsSign | ProgressStepsSendSol.SEND) => void;
	token: Token;
	identity: NullishIdentity;
	// Whether a simulated run described anything the review could show. The decode already made the
	// call, so its outcome is handed on rather than repeated here: asking again would put a second
	// round trip on the critical path, and a run that landed after the user pressed approve would
	// describe a review they never read. A run that completed and reported nothing is not a
	// description - an effect outside what the preview measures produces exactly that.
	simulated: boolean;
	// Whether a simulated run came back at all, described anything or not. The review told the user
	// it ran one, so a refusal for a run that left part of the message undescribed says that, rather
	// than that there was no run.
	simulationRan: boolean;
	// Whether a close in the reviewed instruction list pays an account's balance to an address
	// that is not the user's wallet. Decided from that list rather than from the message, which
	// cannot see a close a program makes inside its own call, and handed on for the same reason
	// the simulated flag is.
	closesPayOthers: boolean;
	// Whether the user confirmed on the review that OISY cannot say what the programs the run calls
	// it does not know do. True when the run calls none. Asked there and handed on for the same
	// reason as the two flags above.
	unreadProgramsAcknowledged: boolean;
	// Whether the user ticked the review's confirmation that a message with a durable nonce can be
	// sent at any time once signed. Signing works out for itself, from the message it signs, whether
	// the confirmation is needed, so this is the tick as given, not whether the review asked for it.
	durableNonceAcknowledged: boolean;
	// What the chain charges a token account to exist, as the decode read it. Signing holds the
	// message's account creations to the same line the review did, so the two cannot disagree, and
	// approving adds no round trip of its own.
	rentExemptMinimum: bigint | undefined;
	// Whether the run opens an account inside another program's instruction with more than its size
	// costs. Only the run shows such an opening, and the decode already has it, so it is handed on
	// for the same reason the simulated flag is.
	opensAccountBeyondRent: boolean;
	// Whether the run keeps a token batch whole, stating none of its steps. Only the run can say so,
	// and the decode already has it, for the same reason.
	keepsBatchWhole: boolean;
	// Whether the run makes a token call inside another program's instruction with the wallet among
	// the keys signing for a multisig. Only the run shows such a call, and the decode already has it,
	// for the same reason.
	signsForMultisig: boolean;
	// Whether the run pays into a token account of the user's that someone else can close. Only the
	// run reads who can close an account, and the decode already has it, for the same reason.
	paysAccountOthersCanClose: boolean;
	// Whether the run pays the wallet, out of an account somebody else holds, more than that account
	// is sure to hold when the transaction runs. Only the run reads who holds an account and what it
	// pays out, and the decode already has it, for the same reason.
	paysWalletFromOthers: boolean;
	// Whether the run hands the user's wallet to another program. A program can make that assignment
	// inside its own call, where only the run shows it, and the review already has the run, so it is
	// handed on for the same reason the simulated flag is.
	reassignsWallet: boolean;
};

export const decode = async ({
	base64EncodedTransactionMessage,
	networkId,
	address
}: WalletConnectDecodeTransactionParams) => {
	const solNetwork = safeMapNetworkIdToNetwork(networkId);

	// What the chain charges a token account to exist, which every account creation in the message
	// is held to: anything funded above it is a payment rather than rent. Requested alongside the
	// message, and given up on after the simulation's timeout so an RPC that never answers cannot
	// hold the review either. Best effort - without it a creation for a program has no line to be
	// held to and is refused.
	const rentExemptMinimumRequest = Promise.race([
		getSolCreateAccountFee(solNetwork),
		waitForMilliseconds(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS).then(() => undefined)
	]).catch(() => undefined);

	const parsedTransactionMessage = await parseSolBase64TransactionMessage({
		transactionMessage: base64EncodedTransactionMessage,
		rpc: solanaHttpRpc(solNetwork)
	});

	// A send goes out with the wallet as its fee payer, which makes the wallet a signer. A message
	// that names another account to pay is reviewed with the wallet as an account that does not
	// sign, and a program can tell the two apart, so the run below would describe a different
	// transaction from the one sent. Signing without sending keeps the fee payer the message names,
	// so whether this refuses the request is decided where the method is known.
	const feePaidByOthers =
		nonNullish(address) && parsedTransactionMessage.feePayer.address !== address;

	// The review is synchronous, so both the estimate the requested fee is judged against and the
	// simulation are fetched here, where the request is already being decoded before the modal
	// opens. A simulation that lands after the user has approved would be worthless.
	//
	// The simulation starts before the reserve is awaited and waits for the same request inside its
	// own timeout, so a stalled reserve and a stalled run cost one timeout rather than two in a row.
	const simulationRequest = simulateSolTransaction({
		base64EncodedTransactionMessage,
		transactionMessage: parsedTransactionMessage,
		address,
		network: solNetwork,
		rentExemptMinimumRequest,
		// Read at one slot. Across two, a multiplier the issuer changed in between would read as one
		// the request changes, which the review refuses, and whatever else reached the user's
		// accounts would be folded into the deltas.
		consistentSnapshot: true
	});

	const rentExemptMinimum = await rentExemptMinimumRequest;

	const mappedTransaction = mapSolTransactionMessage({
		transactionMessage: parsedTransactionMessage,
		userAddress: address,
		rentExemptMinimum
	});

	const [prioritizationFeeEstimate, simulation] = await Promise.all([
		estimateSolPrioritizationFee({
			computeUnitLimit: mappedTransaction.computeUnitLimit,
			network: solNetwork
		}),
		simulationRequest
	]);

	const {
		preview,
		instructions: simulatedInstructions,
		messageSummary,
		parties: simulatedParties,
		unreadPrograms,
		opensAccountBeyondRent,
		keepsBatchWhole,
		signsForMultisig,
		paysAccountOthersCanClose,
		paysWalletFromOthers,
		createdMints = {},
		rescaledMints = []
	} = simulation ?? {};

	const previewTokenAddresses = [
		...(preview?.tokenDeltas ?? []).map(({ tokenAddress }) => tokenAddress),
		...(preview?.controlChanges ?? [])
			.map(({ allowance }) => allowance?.tokenAddress)
			.filter(nonNullish)
	];

	// No one multiplier states the amounts of a mint whose multiplier the request changes. At the one
	// before the run, what the user receives can be far more than what they hold once it has run; at
	// the one after, what they send can be made to look as small as the request likes, and the
	// multiplier set back right after. So such a review is not computed, as for a mint that cannot be
	// read. A request that changes a multiplier without moving that mint states no amount of it.
	const statesRescaledAmount = [
		...previewTokenAddresses,
		...flattenInstructions(simulatedInstructions ?? [])
			.filter(({ amount, wrapped }) => nonNullish(amount) || nonNullish(wrapped))
			.map(({ tokenAddress }) => tokenAddress)
	].some((tokenAddress) => nonNullish(tokenAddress) && rescaledMints.includes(tokenAddress));

	if (statesRescaledAmount) {
		throw new Error('The request changes the scaled UI amount of a mint whose amounts it states.');
	}

	// Name the mints and the programs the review is about to show. Best effort and awaited, since
	// the review is synchronous and a name that landed after the modal opened would arrive too late
	// to read.
	const [namedInstructions, namedUnreadPrograms] = await Promise.all([
		loadSolProgramNames({ instructions: simulatedInstructions ?? [], network: solNetwork }),
		// Each is an instruction nothing here reads, which is what the loader names.
		loadSolProgramNames({
			instructions: (unreadPrograms ?? []).map((program) => ({
				kind: 'unknown' as const,
				program
			})),
			network: solNetwork
		}),
		// An allowance names its token too, and moves no balance that would name it otherwise.
		loadSplTokenMetadata({ tokenAddresses: previewTokenAddresses, network: solNetwork }),
		// The review shows each amount of a mint that scales its amounts in its scaled terms. Not best
		// effort: a mint left unread would show its raw amount as a scaled one, so without them the
		// review is not computed and cannot be approved. A mint the request creates has no account to
		// read until it runs, so the review takes the run's read of it instead, handed on below.
		loadSplScaledUiAmounts({
			tokenAddresses: [
				...previewTokenAddresses,
				...flattenInstructions(simulatedInstructions ?? [])
					.map(({ tokenAddress }) => tokenAddress)
					.filter(nonNullish)
			].filter((tokenAddress) => !(tokenAddress in createdMints)),
			network: solNetwork
		})
	]);

	const mapped = {
		...mappedTransaction,
		requiredSignatures: countSolRequiredSignatures(base64EncodedTransactionMessage),
		...(nonNullish(prioritizationFeeEstimate) && { prioritizationFeeEstimate }),
		...(nonNullish(preview) && { preview }),
		...(nonNullish(messageSummary) && { messageSummary })
	};

	// Unchecked SPL `Transfer`/`Approve` instructions do not carry the mint, so it is
	// not surfaced by the mapper. Recover it from the source token account (the account
	// being debited) so the review can still show the correct token instead of native
	// SOL. We deliberately do not look at the destination: a native SOL transfer *to* a
	// token account would otherwise be misread as an SPL transfer.
	const tokenAddress =
		mapped.tokenAddress ??
		(await resolveSplTokenAddress({ address: mapped.source, network: solNetwork }));

	// Read whenever either fallback below needs it. A run reports its parties and its instructions,
	// an empty list included, so the two go missing together, and an instruction list built without
	// the user's own accounts cannot tell a send from a receive.
	const owned =
		nonNullish(simulatedParties) && nonNullish(simulatedInstructions)
			? undefined
			: await ownSolAddresses({ address, tokenAddress });

	const parties = simulatedParties ?? {
		...deriveSolTransferParties({
			legs: mapSolTransferLegs(parsedTransactionMessage.instructions),
			...(owned ?? { ownedAddresses: [], addressToOwner: {} })
		}),
		// Without a simulation the legs are whatever the message states itself, and a routed swap
		// states none of them. The lists stay, because losing the destination the review shows
		// today would be a regression, but they must say that they are partial: an empty list
		// reads as "nothing moves", which is the most dangerous thing this review can claim.
		partial: true
	};

	// The list the Operations tab shows. A simulated run reveals the calls made inside other
	// programs, which the message states none of; without one, the message's own top-level
	// instructions are still worth listing, and the review says which of the two it got.
	//
	// Read from the message, the instructions of the programs OISY knows become effects, a token
	// transfer with its amount among them, and every other one a line naming its program, which
	// `includeUnrecognised` keeps: without it, this fallback listed nothing OISY cannot read.
	const instructions = nonNullish(simulatedInstructions)
		? namedInstructions
		: await loadSolProgramNames({
				instructions: mapSolInstructionSummaries({
					instructions: [...parsedTransactionMessage.instructions].map(
						asSolParsedRpcInstructionOrSelf
					),
					innerInstructions: [],
					ownedAddresses: owned?.ownedAddresses ?? [],
					userAddress: address,
					// The source account as read above, before the message runs: an unchecked transfer out
					// of it moves this mint without naming it, until the message closes the account.
					...(isNullish(mapped.tokenAddress) &&
						nonNullish(mapped.source) &&
						nonNullish(tokenAddress) && {
							accountMintsBefore: { [mapped.source]: tokenAddress }
						}),
					rentExemptMinimum,
					includeUnrecognised: true
				}),
				network: solNetwork
			});

	// Such a list states amounts of mints no run named, so their scaled UI amounts are read as
	// well, and for the same reason not best effort.
	if (isNullish(simulatedInstructions)) {
		await loadSplScaledUiAmounts({
			tokenAddresses: flattenInstructions(instructions)
				.map(({ tokenAddress }) => tokenAddress)
				.filter(nonNullish),
			network: solNetwork
		});
	}

	return {
		...mapped,
		// A run's list is passed on even when it is empty: that is the run saying there is nothing to
		// list, and the message's own reading would fill it with what the run found was not there.
		...((instructions.length > 0 || nonNullish(simulatedInstructions)) && {
			instructions,
			simulatedInstructions: nonNullish(simulatedInstructions)
		}),
		...(nonNullish(tokenAddress) && { tokenAddress }),
		// Only from a run: without one there are no nested calls to name, and the review already says
		// that the lists are then partial.
		...(nonNullish(unreadPrograms) && {
			unreadPrograms: unreadPrograms.map((address, index): SolUnreadProgram => {
				const name = namedUnreadPrograms[index]?.programName;

				return { address, ...(nonNullish(name) && { name }) };
			})
		}),
		// Handed on to signing, which holds the message to the line this review was computed with.
		...(nonNullish(rentExemptMinimum) && { rentExemptMinimum }),
		// A message whose lifetime is a durable nonce stays valid until the nonce moves on, not for the
		// minute or so a recent blockhash lasts, which the review tells the user before they sign it.
		...(isSolTransactionMessageWithDurableNonce(parsedTransactionMessage) && {
			durableNonce: true
		}),
		...(opensAccountBeyondRent === true && { opensAccountBeyondRent }),
		...(keepsBatchWhole === true && { keepsBatchWhole }),
		...(signsForMultisig === true && { signsForMultisig }),
		...(paysAccountOthersCanClose === true && { paysAccountOthersCanClose }),
		...(paysWalletFromOthers === true && { paysWalletFromOthers }),
		...(feePaidByOthers && { feePaidByOthers }),
		// For this review alone, laid over what the store holds: the request may never run, and the
		// store keeps only what the network answered.
		...(Object.keys(createdMints).length > 0 && { createdMints }),
		parties
	};
};

/**
 * The accounts the user owns, when there is no simulation to read them from.
 *
 * The wallet address alone would not do: SPL transfers name token accounts, so matching on it
 * would put every token transfer in neither list, for exactly the transactions the lists exist to
 * explain. The user's associated token account is derived locally instead, for both token programs
 * since a mint belongs to one or the other, which costs no round trip. Each derived account maps
 * back to the wallet so that it is shown as one, the way the activity list already shows them.
 */
const ownSolAddresses = async ({
	address,
	tokenAddress
}: {
	address: OptionSolAddress;
	tokenAddress: SplTokenAddress | undefined;
}): Promise<{
	ownedAddresses: SolAddress[];
	addressToOwner: Record<SolAddress, SolAddress>;
}> => {
	if (isNullish(address)) {
		return { ownedAddresses: [], addressToOwner: {} };
	}

	if (isNullish(tokenAddress)) {
		return { ownedAddresses: [address], addressToOwner: {} };
	}

	try {
		const ataAddresses = await Promise.all(
			[TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS].map(
				async (tokenOwnerAddress) =>
					await calculateAssociatedTokenAddress({ owner: address, tokenAddress, tokenOwnerAddress })
			)
		);

		return {
			ownedAddresses: [address, ...ataAddresses],
			addressToOwner: ataAddresses.reduce<Record<SolAddress, SolAddress>>(
				(acc, ata) => ({ ...acc, [ata]: address }),
				{}
			)
		};
	} catch (_: unknown) {
		// Deriving an address needs the subtle crypto the browser only offers in a secure context.
		// Losing it costs the lists their token accounts, which the partial marker already covers;
		// letting it throw would cost the user the whole review.
		return { ownedAddresses: [address], addressToOwner: {} };
	}
};

/**
 * What OISY would pay to prioritise this message, so the review can say whether the fee the dApp
 * asks for is in line with the network or far above it.
 *
 * `getRecentPrioritizationFees` quotes micro-lamports per compute unit, so it only becomes a
 * comparable lamport figure once applied to the very compute unit limit this message resolves to.
 */
const estimateSolPrioritizationFee = async ({
	computeUnitLimit,
	network
}: {
	computeUnitLimit?: bigint;
	network: SolanaNetworkType;
}): Promise<bigint | undefined> => {
	if (isNullish(computeUnitLimit)) {
		return undefined;
	}

	try {
		const computeUnitPrice = await estimatePriorityFee({ network });

		return convertSolComputeUnitPriceToFee({ computeUnitPrice, computeUnitLimit });
	} catch (_: unknown) {
		// Best-effort: without an estimate the review falls back to its fiat floor. A failed
		// lookup must never keep the user from seeing the request.
	}
};

/**
 * Decode a Reown Solana `signMessage` request into the human-readable text shown in the review.
 *
 * Reown sends `params.message` as a base58-encoded byte string; we decode it to bytes and read it
 * as UTF-8 (Solana sign-in messages are UTF-8 text). A malformed (non-base58) value falls back to
 * the raw string so the review screen still renders instead of throwing.
 */
export const decodeMessage = (request: WalletKitTypes.SessionRequest): string => {
	const { message } = request.params.request.params as { message?: string };

	if (isNullish(message)) {
		return '';
	}

	try {
		return new TextDecoder().decode(Uint8Array.from(getBase58Encoder().encode(message)));
	} catch (_: unknown) {
		return message;
	}
};

const resolveSplTokenAddress = async ({
	address,
	network
}: {
	address: OptionSolAddress;
	network: SolanaNetworkType;
}): Promise<SplTokenAddress | undefined> => {
	if (isNullish(address)) {
		return undefined;
	}

	try {
		// Read afresh, not through `getAccountInfo`, which keeps an account it found for the rest of
		// the session: this is the source as it stands before the message, and an account closed
		// since a previous read would still count as in place.
		const [value] = await getMultipleAccountsInfo({ addresses: [address], network });

		if (nonNullish(value) && 'parsed' in value.data) {
			const { mint } = value.data.parsed.info as { mint?: SplTokenAddress };

			return mint;
		}
	} catch (_: unknown) {
		// Best-effort: a failed lookup must not break the review, which simply falls
		// back to the native SOL token.
	}

	return undefined;
};

const getSignatureWithoutSending = async ({
	identity,
	base64EncodedTransactionMessage,
	address,
	network
}: CreateSignerParams & { base64EncodedTransactionMessage: string }): Promise<string> => {
	const decodedTransactionMessage = decodeTransactionMessage(base64EncodedTransactionMessage);

	const signaturesMap = await signTransaction({
		identity,
		transaction: decodedTransactionMessage,
		address,
		network
	});

	const customSign = signaturesMap[solAddress(address)];

	return getBase58Decoder().decode(customSign);
};

const getSignatureWithSending = async ({
	identity,
	base64EncodedTransactionMessage,
	address,
	network,
	progress
}: {
	identity: NullishIdentity;
	base64EncodedTransactionMessage: string;
	address: SolAddress;
	network: SolanaNetworkType;
	progress: (step: ProgressStepsSign | ProgressStepsSendSol.SEND) => void;
}): Promise<string | undefined> => {
	const { signatures } = decodeTransactionMessage(base64EncodedTransactionMessage);

	const additionalSigners = Object.entries(signatures).reduce<string[]>(
		(acc, [a, signature]) => [...acc, ...(a !== address && isNullish(signature) ? [a] : [])],
		[]
	);

	// We cannot send transaction with additional signers that have not signed yet
	if (additionalSigners.length > 0) {
		consoleWarn(
			`WalletConnect Solana transaction has additional signers that have not signed yet: ${additionalSigners}`
		);

		return;
	}

	const rpc = solanaHttpRpc(network);

	const transactionMessageRaw = await parseSolBase64TransactionMessage({
		transactionMessage: base64EncodedTransactionMessage,
		rpc
	});

	// It should not happen, since we receive transaction with blockhash lifetime,
	// but just to guarantee the correct type casting
	if (!isTransactionMessageWithBlockhashLifetime(transactionMessageRaw)) {
		consoleWarn(
			'WalletConnect Solana transaction does not have blockhash lifetime, cannot be sent'
		);

		return;
	}

	const signer = createSigner({
		identity,
		address,
		network
	});

	const transactionMessage = await setLifetimeAndFeePayerToTransaction({
		transactionMessage: transactionMessageRaw,
		rpc,
		feePayer: signer
	});

	const { signedTransaction, signature } = await executeSign(transactionMessage);

	const transactionBytes = getBase64Decoder().decode(
		getTransactionEncoder().encode(signedTransaction)
	);

	const { simulateTransaction } = rpc;

	const simulationResult = await simulateTransaction(
		transactionBytes as Base64EncodedWireTransaction,
		{
			encoding: 'base64'
		}
	).send();

	if (nonNullish(simulationResult.value.err)) {
		// In case of simulation error, it is useful to log the error to the console for development purposes
		consoleWarn('WalletConnect Solana transaction simulation error', simulationResult);
	}

	progress(ProgressStepsSendSol.SEND);

	await sendSignedTransaction({ rpc, signedTransaction });

	return signature;
};

export const sign = ({
	address,
	modalNext,
	token,
	progress,
	identity,
	simulated,
	simulationRan,
	closesPayOthers,
	unreadProgramsAcknowledged,
	durableNonceAcknowledged,
	rentExemptMinimum,
	opensAccountBeyondRent,
	keepsBatchWhole,
	signsForMultisig,
	paysAccountOthersCanClose,
	paysWalletFromOthers,
	reassignsWallet,
	...params
}: WalletConnectSignTransactionParams): Promise<ResultSuccess> =>
	execute({
		params,
		callback: async ({
			request,
			listener
		}: WalletConnectCallBackParams): Promise<
			ResultSuccess & {
				amount?: bigint;
				destination?: SolAddress;
			}
		> => {
			const {
				id,
				topic,
				params: {
					request: {
						method,
						params: { transaction: base64EncodedTransactionMessage }
					}
				}
			} = request;

			const {
				network: { id: networkId }
			} = token;

			if (isNullish(address)) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.wallet_not_initialized }
				});
				return { success: false };
			}

			const solNetwork = safeMapNetworkIdToNetwork(networkId);

			const parsedTransactionMessage = await parseSolBase64TransactionMessage({
				transactionMessage: base64EncodedTransactionMessage,
				rpc: solanaHttpRpc(solNetwork)
			});

			// A send goes out with the wallet as its fee payer, and the fee payer signs. A message that
			// names another account to pay was reviewed with the wallet as an account that does not
			// sign, so sending it would sign a transaction the review never ran. Only a message the
			// wallet already pays for is sent: setting the fee payer then changes no account's role.
			// Asked first, as the review asks it, since every check below read the message as the dApp
			// sent it.
			if (
				method === SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION &&
				parsedTransactionMessage.feePayer.address !== address
			) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.fee_paid_by_others }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			const { amount, destination, ambiguous, unreviewed, isApproval } = mapSolTransactionMessage({
				transactionMessage: parsedTransactionMessage,
				userAddress: address,
				rentExemptMinimum
			});

			// The balance is gone the moment this is signed, and the message mapper cannot see a close
			// made inside another program's call. Refused rather than warned about, on the same test
			// the mapper applies to the closes it can see: only the user's wallet holds lamports as a
			// balance, so any other destination is value leaving.
			//
			// Asked before the ambiguous refusal below, which the mapper also raises for a close the
			// message states: both are true of the commonest case, and the general sentence would be
			// given for the specific thing that is wrong with it. The review's notices are ordered
			// the same way, and the two have to agree or the toast contradicts the screen it follows.
			if (closesPayOthers) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.close_pays_others }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// The review screen collapses the transaction to a single source/destination/amount.
			// When the message bundles instructions that disagree on those fields, that summary
			// would hide part of the fund flow (e.g. a transfer to an attacker alongside a benign
			// one). Refuse to sign anything we cannot display faithfully.
			//
			// An account a program opens inside its own instruction with more than its size costs is
			// refused on the same terms as an over-funded opening the message states itself: what
			// sits above the rent is a payment with no destination, which no line can show.
			//
			// So is a token batch the run keeps whole. The review states none of its steps, so what
			// they pay the wallet goes unstated, however fully the mapper read each of them.
			//
			// The wallet handed to another program inside a program's call is refused on the same terms
			// as an assignment the message states: from then on that program, not the wallet's key,
			// decides what leaves the wallet, and no amount, source or destination says so.
			//
			// So is a token call inside a program's instruction with the wallet among the keys signing
			// for a multisig, on the same terms as one the message states: it acts on an account the
			// multisig holds, which nothing the review shows counts as the user's.
			//
			// So is a payment into a token account of the user's that someone else can close. That
			// account can be closed and opened again for another owner before the transaction runs, and
			// the same message then pays them, while the review showed the amount arriving with the user.
			//
			// So is a payment into the wallet, out of an account somebody else holds, of more than that
			// account is sure to hold when the transaction runs. Its holder can take the rest out first,
			// and the same message then pays the wallet less, while what it sends out stays as stated.
			if (
				ambiguous ||
				opensAccountBeyondRent ||
				keepsBatchWhole ||
				signsForMultisig ||
				paysAccountOthersCanClose ||
				paysWalletFromOthers ||
				reassignsWallet
			) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.ambiguous_transaction }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// What an approval grants is how much the spender may spend, and a one-unit approval and an
			// unlimited one name the same spender. The review states that amount from a simulated
			// run's allowance: an unchecked approval names neither the token nor its decimals, and a
			// checked one states its amount only on its line among the operations, a tab away from the
			// spender the summary names. Without a run the summary names the spender alone, and whether
			// a run is made depends on the message too, since one naming more writable accounts than a
			// run reads gets none. So every approval waits for a run: the exception to a simulation
			// being best effort.
			if ((isApproval ?? false) && !simulationRan) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.approval_without_simulation }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// An instruction OISY cannot read does not corrupt the summary, so it is a warning rather
			// than a refusal - but the thing that makes it a warning and not a blindfold is the
			// simulated run, which reports what the message would do to the user's own accounts
			// whether or not any decoder understood it. Without that run the review says only that
			// something in here could not be read, and approving it is approving an effect nobody
			// described. The simulation is best effort by design and stays that way: it is not
			// required of a message OISY did read, and a provider that times out on a transaction
			// the wallet understands still signs, an approval aside (above).
			if (solUnreviewedNotDescribed({ unreviewed, simulated })) {
				toastsError({
					msg: {
						text: simulationRan
							? get(i18n).wallet_connect.error.unreviewed_not_described_by_simulation
							: get(i18n).wallet_connect.error.unreviewed_without_simulation
					}
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// A program the run calls from inside another one can act on what the user holds in an
			// application, which neither the balance changes nor the operations show. The review holds
			// the button until the user confirms they understand that; this is the same condition,
			// asked where the signature is made.
			if (!unreadProgramsAcknowledged) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.unread_programs_unconfirmed }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// A signature for a message with a durable nonce stays valid until the nonce moves on, so the
			// application can send it whenever it chooses, against whatever the wallet holds by then, and
			// the user has no way to withdraw it. The review holds the button until the user confirms
			// they understand that; this is the same condition, asked where the signature is made. It is
			// read from the message signed here rather than taken from the review, so that a message
			// the review did not ask about is not signed on a confirmation nobody gave. A request OISY
			// is asked to send leaves no signature with the application, so nothing is asked for it.
			if (
				method === SESSION_REQUEST_SOL_SIGN_TRANSACTION &&
				isSolTransactionMessageWithDurableNonce(parsedTransactionMessage) &&
				!durableNonceAcknowledged
			) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.durable_nonce_unconfirmed }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// TODO: add assertions checks about amount, payer, source and destination when we will able to properly parse them for ALL the transactions

			modalNext();

			try {
				progress(ProgressStepsSign.SIGN);

				const signature =
					method === SESSION_REQUEST_SOL_SIGN_TRANSACTION
						? await getSignatureWithoutSending({
								identity,
								base64EncodedTransactionMessage,
								address,
								network: solNetwork
							})
						: method === SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION
							? await getSignatureWithSending({
									identity,
									base64EncodedTransactionMessage,
									address,
									network: solNetwork,
									progress
								})
							: undefined;

				if (isNullish(signature)) {
					return { success: false };
				}

				progress(ProgressStepsSign.APPROVE_WALLET_CONNECT);

				const message = { signature };

				let answered = true;

				// A transaction OISY sent itself is out whatever the app is told, unlike one it only signed.
				if (method === SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION) {
					answered = await approveSentRequest({
						listener,
						id,
						topic,
						message,
						transaction: replacePlaceholders(get(i18n).send.error.solana_transaction_signature, {
							$signature: signature
						})
					});
				} else {
					await listener.approveRequest({ id, topic, message });
				}

				progress(ProgressStepsSign.DONE);

				trackEvent({
					name: TRACK_COUNT_WC_SOL_SEND_SUCCESS,
					metadata: {
						token: token.symbol
					}
				});

				return { success: answered, amount, destination };
			} catch (err: unknown) {
				trackEvent({
					name: TRACK_COUNT_WC_SOL_SEND_ERROR,
					metadata: {
						token: token.symbol
					}
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				throw err;
			}
		},
		toastMsg: replacePlaceholders(get(i18n).wallet_connect.info.transaction_executed, {
			$method: params.request.params.request.method
		})
	});

/**
 * Reown sends the `signMessage` payload base58-encoded (per the Reown Solana RPC reference). A
 * value that is not base58 carries no bytes to review or sign, so it is reported as an unusable
 * parameter rather than thrown on.
 */
const decodeBase58Message = (message: string): Uint8Array | undefined => {
	try {
		return Uint8Array.from(getBase58Encoder().encode(message));
	} catch (_: unknown) {
		return undefined;
	}
};

type WalletConnectSignMessageParams = WalletConnectExecuteParams & {
	listener: OptionWalletConnectListener;
	address: OptionSolAddress;
	networkId: NetworkId;
	modalNext: () => void;
	progress: (step: ProgressStepsSign) => void;
	identity: NullishIdentity;
};

export const signMessage = ({
	address,
	networkId,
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

			const messageBytes = decodeBase58Message(message);

			if (isNullish(messageBytes)) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.unknown_parameter }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			// What is signed is decided by the requested method, never by what the payload parses as.
			// This method signs messages, so a transaction is refused rather than rendered as text.
			//
			// It has to be refused rather than merely displayed differently: Ed25519 signs the raw
			// bytes, and the transaction flow signs the compiled transaction message bytes with this
			// very key, derivation path and no domain separator or prefix. A signature taken here over
			// a transaction message is therefore byte-for-byte a usable transaction signature, while
			// the review that obtained it shows no amount, destination, fee, decoded instruction,
			// warning or simulation.
			if (isSolCompiledTransactionMessage(messageBytes)) {
				toastsError({
					msg: { text: get(i18n).wallet_connect.error.sol_transaction_as_message }
				});

				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				return { success: false };
			}

			modalNext();

			try {
				progress(ProgressStepsSign.SIGN);

				// Ed25519 signs the raw message bytes, and the response signature is base58 too (per the
				// Reown Solana RPC reference).
				const signatureBytes = await signMessageBytes({
					identity,
					network: safeMapNetworkIdToNetwork(networkId),
					message: messageBytes
				});

				const signature = getBase58Decoder().decode(signatureBytes);

				progress(ProgressStepsSign.APPROVE_WALLET_CONNECT);

				await listener.approveRequest({
					id,
					topic,
					message: { signature }
				});

				progress(ProgressStepsSign.DONE);

				return { success: true };
			} catch (err: unknown) {
				await listener.rejectRequest({ topic, id, error: UNEXPECTED_ERROR });

				throw err;
			}
		},
		toastMsg: get(i18n).wallet_connect.info.sign_executed
	});
