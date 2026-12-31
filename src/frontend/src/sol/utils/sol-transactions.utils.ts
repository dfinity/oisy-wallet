import { ZERO } from '$lib/constants/app.constants';
import {
	COMPUTE_BUDGET_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import type { OptionSolAddress } from '$sol/types/address';
import type { MappedSolTransaction } from '$sol/types/sol-transaction';
import type { CompilableTransactionMessage } from '$sol/types/sol-transaction-message';
import { calculateSolPrioritizationFee, resolveSolComputeUnitLimit } from '$sol/utils/fee.utils';
import {
	mapSolInstruction,
	solClaimableOpeningsInitialised,
	solUnbatchedInstructions,
	solWrappedSolOpeningsReturnedToWallet
} from '$sol/utils/sol-instructions.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { getAdvanceNonceAccountDiscriminatorBytes } from '@solana-program/system';
import {
	decompileTransactionMessageFetchingLookupTables,
	getBase64Encoder,
	getCompiledTransactionMessageDecoder,
	getTransactionDecoder,
	getTransactionMessageComputeUnitLimit,
	getTransactionMessagePriorityFeeLamports,
	isWritableRole,
	TRANSACTION_CONFIG_COMPUTE_UNIT_LIMIT_BIT_MASK,
	TRANSACTION_CONFIG_HEAP_SIZE_BIT_MASK,
	TRANSACTION_CONFIG_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_BIT_MASK,
	TRANSACTION_CONFIG_PRIORITY_FEE_LAMPORTS_BIT_MASK,
	type Rpc,
	type SolanaRpcApi,
	type Transaction,
	type TransactionMessage
} from '@solana/kit';

export const decodeTransactionMessage = (transactionMessage: string): Transaction => {
	const transactionBytes = getBase64Encoder().encode(transactionMessage);
	return getTransactionDecoder().decode(transactionBytes);
};

// The config bits a version 1 message may set: the priority fee (two bits), the compute unit limit,
// the loaded accounts data size limit and the heap size.
const SOLANA_V1_CONFIG_MASK =
	TRANSACTION_CONFIG_PRIORITY_FEE_LAMPORTS_BIT_MASK |
	TRANSACTION_CONFIG_COMPUTE_UNIT_LIMIT_BIT_MASK |
	TRANSACTION_CONFIG_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_BIT_MASK |
	TRANSACTION_CONFIG_HEAP_SIZE_BIT_MASK;

/**
 * It parses a base64 encoded transaction message into a compilable transaction message with lookup tables and instruction
 */
export const parseSolBase64TransactionMessage = async ({
	transactionMessage,
	rpc
}: {
	transactionMessage: string;
	rpc: Rpc<SolanaRpcApi>;
}): Promise<CompilableTransactionMessage> => {
	const { messageBytes } = decodeTransactionMessage(transactionMessage);
	const compiledTransactionMessage = getCompiledTransactionMessageDecoder().decode(messageBytes);

	// The network refuses a version 1 message that sets any other config bit. The decoder does not:
	// it skips the bit, and the value the format adds for it. Refused here too, so that a request is
	// never reviewed as something the network would read differently, nor signed when the network
	// would refuse it.
	if (
		compiledTransactionMessage.version === 1 &&
		(compiledTransactionMessage.configMask & ~SOLANA_V1_CONFIG_MASK) !== 0
	) {
		throw new Error(
			`Unsupported Solana version 1 transaction config mask: ${compiledTransactionMessage.configMask}`
		);
	}

	return await decompileTransactionMessageFetchingLookupTables(compiledTransactionMessage, rpc);
};

/**
 * How many signatures a base64-encoded transaction requires, which is what its base fee is charged
 * on.
 *
 * It is read from the header of the compiled message rather than counted in the decompiled one.
 * Decompiling keeps only the fee payer and the accounts the instructions name, so a signer that no
 * instruction names drops out of it, though its signature is still required and still charged.
 */
export const countSolRequiredSignatures = (transactionMessage: string): number => {
	const { messageBytes } = decodeTransactionMessage(transactionMessage);

	const {
		header: { numSignerAccounts }
	} = getCompiledTransactionMessageDecoder().decode(messageBytes);

	return numSignerAccounts;
};

/**
 * Whether these bytes decode as a compiled Solana transaction message.
 *
 * Decoder acceptance is the definition, deliberately, and it is wider than "the network would
 * honour a signature over exactly these bytes": the decoder also accepts a message carrying
 * trailing padding, for instance. The line is drawn there because this decoder is the very one the
 * transaction flow parses requests with, so what counts as a transaction on this path is exactly
 * what counts as one there.
 *
 * Decoding is the only criterion on purpose. A stricter sniff (plausible header counts, a
 * non-empty instruction list) would let a crafted degenerate message through, and the error is not
 * symmetric: refusing a genuine message costs a signature the dApp can ask for again, signing a
 * disguised transaction costs funds. The cost is bounded because Solana message signing carries
 * UTF-8 text, and no printable-ASCII string decodes as a compiled message, so only a binary
 * payload that happens to be transaction-shaped is affected.
 */
export const isSolCompiledTransactionMessage = (bytes: Uint8Array): boolean => {
	try {
		getCompiledTransactionMessageDecoder().decode(bytes);

		return true;
	} catch (_: unknown) {
		return false;
	}
};

/**
 * Whether the network treats a message's lifetime as a durable nonce rather than a recent blockhash,
 * by the network's own test: the first instruction calls the System program, its data starts with
 * the advance-nonce discriminator, and its first account is writable.
 *
 * The network reads nothing else of that instruction: not how much data follows the discriminator,
 * how many accounts it names or what roles the others have. `@solana/kit` matches one exact layout
 * of it instead, so a message laid out any other way decompiles with a blockhash lifetime while the
 * network still keeps it valid until the nonce moves on. Where the network adds conditions of its
 * own, such as a nonce account named directly rather than through a lookup table, the test errs
 * towards a durable nonce: that costs only a confirmation the request did not need.
 */
export const isSolTransactionMessageWithDurableNonce = ({
	instructions
}: Pick<TransactionMessage, 'instructions'>): boolean => {
	const [first] = instructions;

	if (isNullish(first) || first.programAddress !== SYSTEM_PROGRAM_ADDRESS) {
		return false;
	}

	const { data, accounts } = first;

	const discriminator = getAdvanceNonceAccountDiscriminatorBytes();

	const advancesNonce =
		nonNullish(data) &&
		data.length >= discriminator.length &&
		discriminator.every((byte, index) => data[index] === byte);

	const [nonceAccount] = accounts ?? [];

	return advancesNonce && nonNullish(nonceAccount) && isWritableRole(nonceAccount.role);
};

const conflicts = ({
	current,
	next
}: {
	current: OptionSolAddress;
	next: OptionSolAddress;
}): boolean => nonNullish(current) && nonNullish(next) && current !== next;

export const mapSolTransactionMessage = ({
	transactionMessage,
	userAddress,
	rentExemptMinimum
}: {
	transactionMessage: TransactionMessage;
	userAddress?: OptionSolAddress;
	// What the chain charges a token account of the usual size to exist, which every account
	// creation in the message is held to.
	rentExemptMinimum?: bigint;
}): MappedSolTransaction => {
	// A version 1 message states its priority fee and compute unit limit in its config. The network
	// ignores Compute Budget instructions there, even invalid ones, and runs them as no-ops, so they
	// neither price the message nor leave its review unfaithful.
	const instructionsList = Array.from(transactionMessage.instructions).filter(
		({ programAddress }) =>
			transactionMessage.version !== 1 || programAddress !== COMPUTE_BUDGET_PROGRAM_ADDRESS
	);

	// A token batch runs the instructions it carries one after the other, so they are read as if the
	// message stated each itself, held to the same rules as their neighbours. The count that sizes
	// the default compute limit stays the message's own: the batch is one instruction to the network.
	const unbatched = instructionsList.flatMap(solUnbatchedInstructions);

	// A creation can only be told apart from a payment by what the rest of the message does with the
	// account it opens, so that is read once, over the whole message, before any instruction is. The
	// instructions a batch carries are the message's own too, so a close among them answers for the
	// opening as one stated on its own does.
	const returnedToWallet = solWrappedSolOpeningsReturnedToWallet({
		instructions: unbatched,
		userAddress
	});
	// So is whether the message initialises an account it opens for a program that lets anybody claim
	// it, and an initialisation a batch carries sets the account up as one stated on its own does.
	const initialised = solClaimableOpeningsInitialised({ instructions: unbatched });

	const mapped = unbatched.reduce<MappedSolTransaction>(
		(acc, instruction, index) => {
			const {
				amount,
				source,
				destination,
				payer,
				tokenAddress,
				isApproval,
				unreviewed,
				computeUnitPrice,
				computeUnitLimit,
				ambiguous: instructionAmbiguous
			} = mapSolInstruction({
				instruction,
				userAddress,
				rentExemptMinimum,
				returnsToWallet: returnedToWallet.has(index),
				initialised: initialised.has(index)
			});

			// The summary holds a single value per field, so any later instruction that
			// disagrees on source, destination or payer would be silently dropped from the
			// review screen. We flag those as ambiguous so the signing flow refuses a
			// transaction it cannot display faithfully.
			//
			// The same applies to the token: the summary shows a single token's metadata and
			// sums every amount into one figure. Bundling movements of different mints — or
			// mixing a known SPL token with a native/unknown one — cannot be shown faithfully.
			//
			// An unreviewed instruction is different: it does not corrupt the summary, it
			// simply has effects we cannot describe. Rejecting every such transaction would
			// break most real dApp interactions (swaps, staking, NFT mints all carry
			// instructions we don't decode). We surface it as a warning instead, so the user
			// is told the review is incomplete and can decide.
			//
			// An instruction can also declare itself unfaithful on its own, and that verdict
			// propagates untouched. Two kinds do: a Compute Budget directive we cannot price makes
			// the fee shown wrong rather than incomplete, and an authority change or a burn is
			// decoded in full yet has no amount/source/destination the summary can carry, so a
			// warning would let it hide behind a dust transfer the user does see.
			const mixesTokenWithNonToken =
				(nonNullish(tokenAddress) && nonNullish(acc.amount) && isNullish(acc.tokenAddress)) ||
				(isNullish(tokenAddress) && nonNullish(amount) && nonNullish(acc.tokenAddress));
			const mixesApprovalWithTransfer =
				nonNullish(acc.amount) &&
				nonNullish(amount) &&
				(acc.isApproval ?? false) !== (isApproval ?? false);

			const ambiguous =
				(acc.ambiguous ?? false) ||
				(instructionAmbiguous ?? false) ||
				conflicts({ current: acc.source, next: source }) ||
				conflicts({ current: acc.destination, next: destination }) ||
				conflicts({ current: acc.payer, next: payer }) ||
				conflicts({ current: acc.tokenAddress, next: tokenAddress }) ||
				mixesTokenWithNonToken ||
				mixesApprovalWithTransfer;

			return {
				...acc,
				amount: nonNullish(amount) ? (acc.amount ?? ZERO) + amount : acc.amount,
				...(nonNullish(source) && { source }),
				...(nonNullish(destination) && { destination }),
				...(nonNullish(payer) && { payer }),
				...(nonNullish(tokenAddress) && { tokenAddress }),
				...((isApproval ?? acc.isApproval) && { isApproval: true }),
				...((unreviewed ?? acc.unreviewed) && { unreviewed: true }),
				...(ambiguous && { ambiguous }),
				...(nonNullish(computeUnitPrice) && { computeUnitPrice }),
				...(nonNullish(computeUnitLimit) && { computeUnitLimit })
			};
		},
		{ amount: undefined }
	);

	const { computeUnitPrice, computeUnitLimit, ...rest } = mapped;

	// The config states the fee as a total rather than a price per compute unit, and a limit it
	// leaves unset is zero rather than a default derived from the instruction count.
	if (transactionMessage.version === 1) {
		const prioritizationFee = getTransactionMessagePriorityFeeLamports(transactionMessage);

		if (isNullish(prioritizationFee) || prioritizationFee <= ZERO) {
			return rest;
		}

		return {
			...rest,
			prioritizationFee,
			computeUnitLimit: resolveSolComputeUnitLimit({
				computeUnitLimit: BigInt(getTransactionMessageComputeUnitLimit(transactionMessage) ?? 0),
				instructionsCount: instructionsList.length
			})
		};
	}

	// The prioritisation fee needs the whole message: the price and the limit come from separate
	// instructions, and the limit falls back to a default derived from the instruction count.
	const prioritizationFee = calculateSolPrioritizationFee({
		computeUnitPrice,
		computeUnitLimit,
		instructionsCount: instructionsList.length
	});

	if (isNullish(prioritizationFee)) {
		return rest;
	}

	// The resolved limit travels with the fee: pricing the network's own estimate, which is quoted
	// per compute unit, against this request needs the very same limit.
	return {
		...rest,
		prioritizationFee,
		computeUnitLimit: resolveSolComputeUnitLimit({
			computeUnitLimit,
			instructionsCount: instructionsList.length
		})
	};
};
