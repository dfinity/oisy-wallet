import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { ZERO } from '$lib/constants/app.constants';
import type { NullishIdentity } from '$lib/types/identity';
import { consoleWarn } from '$lib/utils/console.utils';
import { getAccountInfo } from '$sol/api/solana.api';
import { ATA_SIZE } from '$sol/constants/ata.constants';
import {
	ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
	ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS,
	BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS,
	COMPUTE_BUDGET_PROGRAM_ADDRESS,
	MEMO_LEGACY_PROGRAM_ADDRESS,
	MEMO_PROGRAM_ADDRESS,
	STAKE_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS,
	VOTE_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type {
	SolInstruction,
	SolParsedInstruction,
	SolParsedRpcInstruction,
	SolRpcInstruction
} from '$sol/types/sol-instructions';
import type { MappedSolTransaction, SolMappedTransaction } from '$sol/types/sol-transaction';
import type { SplTokenAddress } from '$sol/types/spl';
import { parseSolAtaInstruction } from '$sol/utils/sol-instructions-ata.utils';
import { parseSolComputeBudgetInstruction } from '$sol/utils/sol-instructions-compute-budget.utils';
import { parseSolLookupTableInstruction } from '$sol/utils/sol-instructions-lookup-table.utils';
import { parseSolMemoInstruction } from '$sol/utils/sol-instructions-memo.utils';
import { parseSolStakeInstruction } from '$sol/utils/sol-instructions-stake.utils';
import { parseSolSystemInstruction } from '$sol/utils/sol-instructions-system.utils';
import { parseSolToken2022Instruction } from '$sol/utils/sol-instructions-token-2022.utils';
import { parseSolTokenInstruction } from '$sol/utils/sol-instructions-token.utils';
import { rentExemptMinimumFor } from '$sol/utils/sol-rent.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { AddressLookupTableInstruction } from '@solana-program/address-lookup-table';
import { ComputeBudgetInstruction } from '@solana-program/compute-budget';
import { StakeInstruction } from '@solana-program/stake';
import { SystemInstruction } from '@solana-program/system';
import {
	AssociatedTokenInstruction,
	BATCH_DISCRIMINATOR,
	getBatchInstructionDataDecoder,
	TokenInstruction
} from '@solana-program/token';
import { Token2022Instruction } from '@solana-program/token-2022';
import { type Option, unwrapOption } from '@solana/kit';

const ignoredInstruction = (): MappedSolTransaction => ({ amount: undefined });
const unreviewedInstruction = (): MappedSolTransaction => ({
	amount: undefined,
	unreviewed: true
});
// An undecodable program call merely leaves the review incomplete. These ones are decoded and
// still cannot be stated faithfully, so they fail closed rather than warn: a Compute Budget
// directive we cannot price makes the fee shown provably wrong, and an authority change or a
// burn has no amount/source/destination the single-value summary can carry, so a warning would
// let it ride along invisibly behind a dust transfer the user does see.
const unfaithfulInstruction = (): MappedSolTransaction => ({
	amount: undefined,
	ambiguous: true
});

/**
 * Whether the wallet signs a token instruction as one of a multisig's keys.
 *
 * A token account can be held by a multisig rather than by a key, and an instruction acting on it
 * carries the keys signing for the multisig after the accounts it names. The wallet among them
 * acts on an account it does not hold, and every reading of the user's accounts, simulated or not,
 * counts only the ones the wallet holds itself: nothing the review shows would say what that
 * signature grants or moves.
 *
 * The wallet can fill a named role as well, such as the delegate or the close destination, so what
 * counts is whether it is listed more often than named; a parser leaves an absent optional account
 * out without taking a position, so positions would not tell. The token program reads the keys
 * after the named accounts only when the authority is a multisig, so a well-formed request never
 * lists the wallet there, as the owner or otherwise.
 */
const signsForMultisig = ({
	instruction: { accounts },
	parsedInstruction,
	userAddress
}: {
	instruction: SolInstruction;
	parsedInstruction: SolParsedInstruction;
	userAddress?: OptionSolAddress;
}): boolean => {
	if (isNullish(userAddress) || !('accounts' in parsedInstruction)) {
		return false;
	}

	const listed = (accounts ?? []).filter(({ address }) => address === userAddress).length;
	const named = Object.values(parsedInstruction.accounts).filter(
		(meta) => meta?.address === userAddress
	).length;

	return listed > named;
};

const mapSystemParsedInstruction = ({
	type,
	info
}: {
	type: string;
	info: object;
}): SolMappedTransaction | undefined => {
	if (type === 'createAccount') {
		// We need to cast the type since it is not implied
		const {
			source: from,
			newAccount: to,
			lamports: value
		} = info as {
			source: SolAddress;
			newAccount: SolAddress;
			lamports: bigint;
		};

		return { value, from, to };
	}

	if (type === 'transfer') {
		// We need to cast the type since it is not implied
		const {
			destination: to,
			lamports: value,
			source: from
		} = info as {
			destination: SolAddress;
			lamports: bigint;
			source: SolAddress;
		};

		return { value, from, to };
	}
};

const mapTokenParsedInstruction = async ({
	type,
	info,
	network,
	cumulativeBalances,
	addressToToken
}: {
	identity: NullishIdentity;
	type: string;
	info: object;
	network: SolanaNetworkType;
	cumulativeBalances?: Record<SolAddress, SolMappedTransaction['value']>;
	addressToToken?: Record<SolAddress, SplTokenAddress>;
}): Promise<SolMappedTransaction | undefined> => {
	if (type === 'transfer') {
		// We need to cast the type since it is not implied
		const {
			destination: to,
			amount: value,
			source: from
		} = info as {
			destination: SolAddress;
			amount: string;
			source: SolAddress;
		};

		const tokenAddress = addressToToken?.[from] ?? addressToToken?.[to];

		if (nonNullish(tokenAddress)) {
			return { value: BigInt(value), from, to, tokenAddress };
		}

		const { value: sourceResult } = await getAccountInfo({ address: from, network });

		if (nonNullish(sourceResult) && 'parsed' in sourceResult.data) {
			const {
				data: {
					parsed: { info: sourceInfo }
				}
			} = sourceResult;

			const { mint: tokenAddress } = sourceInfo as { mint: SplTokenAddress };

			return { value: BigInt(value), from, to, tokenAddress };
		}

		const { value: destinationResult } = await getAccountInfo({ address: to, network });

		if (nonNullish(destinationResult) && 'parsed' in destinationResult.data) {
			const {
				data: {
					parsed: { info: destinationInfo }
				}
			} = destinationResult;

			const { mint: tokenAddress } = destinationInfo as { mint: SplTokenAddress };

			return { value: BigInt(value), from, to, tokenAddress };
		}
	}

	if (type === 'transferChecked') {
		// We need to cast the type since it is not implied
		const {
			destination: to,
			tokenAmount: { amount: value },
			source: from,
			mint: tokenAddress
		} = info as {
			destination: SolAddress;
			tokenAmount: { amount: string };
			source: SolAddress;
			mint: SplTokenAddress;
		};

		return { value: BigInt(value), from, to, tokenAddress };
	}

	if (type === 'closeAccount') {
		// We need to cast the type since it is not implied
		const { destination: to, account: from } = info as {
			destination: SolAddress;
			account: SolAddress;
		};

		// In case of `closeAccount` transaction, we take the accumulated balance of SOL (or WSOL) of the Associated Token Account (this is the `from` address).
		// If we don't find the balance, we take the negative of the accumulated balance of the owner of the ATA (this is the `to` address).
		// We do this because the owner of the ATA redeems the entire amount of SOL (or WSOL).
		const value = cumulativeBalances?.[from] ?? -(cumulativeBalances?.[to] ?? ZERO);

		return { value, from, to };
	}

	if (type === 'mintTo') {
		// We need to cast the type since it is not implied
		const {
			account: to,
			mint: tokenAddress,
			amount: value
		} = info as {
			account: SolAddress;
			mint: SplTokenAddress;
			amount: string;
		};

		// For a mint transaction, we consider the token as the source of the transaction
		return { value: BigInt(value), from: tokenAddress, to, tokenAddress };
	}

	if (type === 'burn') {
		// We need to cast the type since it is not implied
		const {
			account: from,
			mint: tokenAddress,
			amount: value
		} = info as {
			account: SolAddress;
			mint: SplTokenAddress;
			amount: string;
		};

		// For a burn transaction, we consider the token as the destination of the transaction
		return { value: BigInt(value), from, to: tokenAddress, tokenAddress };
	}

	if (type === 'mintToChecked') {
		// We need to cast the type since it is not implied
		const {
			account: to,
			mint: tokenAddress,
			tokenAmount: { amount: value }
		} = info as {
			account: SolAddress;
			mint: SplTokenAddress;
			tokenAmount: { amount: string };
		};

		// For a mint transaction, we consider the token as the source of the transaction
		return { value: BigInt(value), from: tokenAddress, to, tokenAddress };
	}

	if (type === 'burnChecked') {
		// We need to cast the type since it is not implied
		const {
			account: from,
			mint: tokenAddress,
			tokenAmount: { amount: value }
		} = info as {
			account: SolAddress;
			mint: SplTokenAddress;
			tokenAmount: { amount: string };
		};

		// For a burn transaction, we consider the token as the destination of the transaction
		return { value: BigInt(value), from, to: tokenAddress, tokenAddress };
	}
};

// Solana program Token2022 provides exactly the same instructions as the legacy Token program plus a few more.
// So the implementation of the mapping of the instructions is the same as the legacy Token program for the instructions that are common.
const mapToken2022ParsedInstruction = async ({
	identity,
	type,
	info,
	network,
	cumulativeBalances,
	addressToToken
}: {
	identity: NullishIdentity;
	type: string;
	info: object;
	network: SolanaNetworkType;
	cumulativeBalances?: Record<SolAddress, SolMappedTransaction['value']>;
	addressToToken?: Record<SolAddress, SplTokenAddress>;
}): Promise<SolMappedTransaction | undefined> => {
	if (
		[
			'transfer',
			'transferChecked',
			'closeAccount',
			'mintTo',
			'burn',
			'mintToChecked',
			'burnChecked'
		].includes(type)
	) {
		return await mapTokenParsedInstruction({
			identity,
			type,
			info,
			network,
			cumulativeBalances,
			addressToToken
		});
	}
};

// This is just a placeholder to "treat" ATA instructions in SOL.
// For now, we don't map any of them because we don't need to.
// It is just for completeness in util `mapSolParsedInstruction` to be aware of this kind of instruction.
const mapAssociatedTokenAccountInstruction = ({
	type
}: {
	type: string;
}): SolMappedTransaction | undefined => {
	if (type === 'create' || type === 'createIdempotent') {
		// We don't need to map the instruction since it is not relevant for the user
		return undefined;
	}
};

export const mapSolParsedInstruction = async ({
	identity,
	instruction,
	network,
	cumulativeBalances,
	addressToToken
}: {
	identity: NullishIdentity;
	instruction: SolRpcInstruction;
	network: SolanaNetworkType;
	cumulativeBalances?: Record<SolAddress, SolMappedTransaction['value']>;
	addressToToken?: Record<SolAddress, SplTokenAddress>;
}): Promise<SolMappedTransaction | undefined> => {
	if (!('parsed' in instruction)) {
		return;
	}

	const {
		parsed: { type, info },
		programAddress
	} = instruction;

	if (isNullish(info)) {
		return;
	}

	if (programAddress === SYSTEM_PROGRAM_ADDRESS) {
		return mapSystemParsedInstruction({ type, info });
	}

	if (programAddress === TOKEN_PROGRAM_ADDRESS) {
		return await mapTokenParsedInstruction({
			identity,
			type,
			info,
			network,
			cumulativeBalances,
			addressToToken
		});
	}

	if (programAddress === TOKEN_2022_PROGRAM_ADDRESS) {
		return mapToken2022ParsedInstruction({
			identity,
			type,
			info,
			network,
			cumulativeBalances,
			addressToToken
		});
	}

	if (programAddress === ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS) {
		return mapAssociatedTokenAccountInstruction({ type });
	}

	// It is useful to receive feedback when we are not able to map an instruction
	consoleWarn(
		`Could not map Solana instruction of type ${type} for program ${programAddress}`,
		instruction
	);
};

/**
 * Parse a Solana instruction according to its program address.
 *
 * Note that we do not map all the instructions, only the ones we are able to get the IDL for.
 *
 * @param instruction - The Solana instruction to parse.
 * @returns The parsed instruction or the original instruction if it could not be parsed.
 */
const parseSolInstruction = (
	instruction: SolInstruction
): SolInstruction | SolParsedInstruction => {
	const { programAddress } = instruction;

	if (programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
		return parseSolComputeBudgetInstruction(instruction);
	}

	if (programAddress === SYSTEM_PROGRAM_ADDRESS) {
		return parseSolSystemInstruction(instruction);
	}

	if (programAddress === TOKEN_PROGRAM_ADDRESS) {
		return parseSolTokenInstruction(instruction);
	}

	if (programAddress === TOKEN_2022_PROGRAM_ADDRESS) {
		return parseSolToken2022Instruction(instruction);
	}

	if (programAddress === ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS) {
		return parseSolAtaInstruction(instruction);
	}

	if (programAddress === ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS) {
		return parseSolLookupTableInstruction(instruction);
	}

	if (isSolMemoProgram(programAddress)) {
		return parseSolMemoInstruction(instruction);
	}

	if (programAddress === STAKE_PROGRAM_ADDRESS) {
		return parseSolStakeInstruction(instruction);
	}

	consoleWarn(`Could not parse Solana instruction for program ${programAddress}`);

	return instruction;
};

/**
 * Whether a creation funds the account beyond what its size costs.
 *
 * Rent is the price of the account existing, and the review carries it as the cost of the operation
 * the creation belongs to. Anything above it is a balance sitting in an account somebody else
 * controls, and the program owning that account decides where it goes - closing an SPL token
 * account hands its whole balance to a destination the closing instruction names, and a message can
 * open, initialise and close one in a single request. That is a payment, and the creation states no
 * destination for the review to show it against.
 *
 * What the size costs is what the chain charges now, which the network lowers in steps: a price
 * kept here would let each cut pass as rent. Without the chain's figure there is no line to hold the
 * creation to, so it counts as funded beyond it.
 */
const fundsBeyondRent = ({
	lamports,
	space,
	rentExemptMinimum
}: {
	lamports: bigint;
	space: bigint;
	rentExemptMinimum: bigint | undefined;
}): boolean =>
	isNullish(rentExemptMinimum) || lamports > rentExemptMinimumFor({ space, rentExemptMinimum });

// The programs whose new accounts anybody can make their own, and that the message has to initialise
// for a creation to read as rent. See `leftUninitialised`.
const SOLANA_CLAIMABLE_ACCOUNT_OWNERS: SolAddress[] = [
	TOKEN_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS,
	STAKE_PROGRAM_ADDRESS,
	VOTE_PROGRAM_ADDRESS,
	BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS
];

/**
 * Whether a creation opens an account for a program that lets anybody claim it, and the message
 * leaves it uninitialised.
 *
 * Such an account has no holder yet, and these programs let anyone give it one. Initialising a token
 * account names its holder and needs nobody's signature, and that holder can close it at once and
 * take every lamport in it; its rent bounds nothing either, since the size it is measured by is the
 * one the request states. Initialising a stake account names its withdraw authority, again without
 * the account's signature, and that authority can withdraw every lamport in it. A vote account
 * names its withdraw authority the same way, against the signature of a validator identity whoever
 * initialises it picks. An account of the upgradeable program loader that was never initialised can
 * be closed by anyone, with nobody's signature, and initialising one as a program buffer names its
 * authority, again with nobody's signature. A creation for one of these programs reads as rent only
 * when the message itself initialises what it opens, through the program it opens it for.
 *
 * The review reads neither the Vote program nor the loader, so nothing counts their accounts as
 * initialised and every creation for them is refused: a dApp has no reason to open a vote account or
 * a program buffer through a wallet connection.
 */
const leftUninitialised = ({
	owner,
	initialised
}: {
	owner: SolAddress;
	initialised: boolean;
}): boolean => SOLANA_CLAIMABLE_ACCOUNT_OWNERS.includes(owner) && !initialised;

const mapSolSystemInstruction = ({
	instruction,
	rentExemptMinimum,
	returnsToWallet,
	initialised,
	userAddress
}: {
	instruction: SolParsedInstruction;
	rentExemptMinimum: bigint | undefined;
	// Whether this creation opens a wrapped SOL account the message closes back to the wallet, whose
	// funding beyond the rent is the SOL it wraps rather than a payment.
	returnsToWallet: boolean;
	// Whether the message initialises the account this creation opens, which a creation for a program
	// that lets anybody claim its accounts needs to read as rent.
	initialised: boolean;
	userAddress?: OptionSolAddress;
}): MappedSolTransaction => {
	const { instructionType } = instruction;

	// An account opened at the wallet's own address hands the wallet to the program it is opened
	// for, as an `Assign` of the wallet does: from then on that program, not the wallet's key,
	// decides what leaves it, and the wallet can no longer pay a fee. The network opens it only while
	// the wallet holds no lamports, so nothing the user holds moves and the creation reads as a cost
	// somebody else pays. A dApp has no reason to open the wallet's own address, so it is refused
	// before what it is opened for, or with, is read.
	if (
		(instructionType === SystemInstruction.CreateAccount ||
			instructionType === SystemInstruction.CreateAccountWithSeed) &&
		instruction.accounts.newAccount.address === userAddress
	) {
		return unfaithfulInstruction();
	}

	if (instructionType === SystemInstruction.CreateAccount) {
		const {
			data: { lamports, space, programAddress: owner },
			accounts: {
				payer: { address: payer }
			}
		} = instruction;

		// An account the System program owns holds no data and has no program deciding what may
		// leave it: whoever holds `newAccount`'s key can spend the lamports it is opened with, which
		// makes this instruction a transfer to that key wearing an account creation's name. The
		// review cannot say so — the lamports arrive here as an amount with a payer and no
		// counterparty, and beside a dust transfer they were summed into that transfer's figure
		// under that transfer's destination, so the funding rode along inside a figure the user read
		// as something else. Refuse it, for the same reason an authority change is refused rather
		// than warned about: it is decoded in full and still cannot be stated.
		//
		// Only System-owned accounts. Opening an account for a program is how a dApp legitimately
		// asks for one - a swap routed through Whirlpool creates its wrapped SOL account with a
		// top-level `createAccount` owned by the token program, then initialises it - and the
		// program that owns such an account is what governs the lamports in it. Those keep the rent
		// they state, which the review carries as the cost of the operation it belongs to.
		// System-owned means nothing governs the lamports but the key the account is opened at.
		// Over-funded means a program governs them and the creation still states no destination: an
		// SPL token account opened, initialised and closed in one message hands its whole balance to
		// whoever the close names. Either way the payment cannot be shown, so neither is signed.
		//
		// Unless that close names the wallet: then the funding is the SOL a trade wraps, and what the
		// trade leaves of it comes back with the close. Only with the reserve known, as for any
		// creation for a program: without it the review states neither the account's rent nor the SOL
		// it wraps.
		//
		// And an account for a program that lets anybody claim it is rent only once the message
		// initialises it: left uninitialised, anybody can make it theirs and empty it (see
		// `leftUninitialised`).
		if (
			owner === SYSTEM_PROGRAM_ADDRESS ||
			isNullish(rentExemptMinimum) ||
			(!returnsToWallet && fundsBeyondRent({ lamports, space, rentExemptMinimum })) ||
			leftUninitialised({ owner, initialised })
		) {
			return unfaithfulInstruction();
		}

		return {
			amount: lamports,
			payer
		};
	}

	// The seed variant funds a spendable account by another route: the address is derived rather
	// than a key, so nobody signs for it, but System `transferSolWithSeed` moves lamports out of
	// such an account against a signature from the `base` it was derived from. A System-owned
	// account opened this way is therefore the same native wallet, spendable by whoever holds that
	// base, and the review can no more name it than it can name a plain creation's. Owned by a
	// program instead, it states its rent like the plain form and is bounded by it the same way,
	// since the seed pays out no differently once the account exists. An account for a program that
	// lets anybody claim it has to be initialised by the message here too.
	if (instructionType === SystemInstruction.CreateAccountWithSeed) {
		const {
			data: { amount, space, programAddress: owner },
			accounts: {
				payer: { address: payer }
			}
		} = instruction;

		if (
			owner === SYSTEM_PROGRAM_ADDRESS ||
			isNullish(rentExemptMinimum) ||
			(!returnsToWallet && fundsBeyondRent({ lamports: amount, space, rentExemptMinimum })) ||
			leftUninitialised({ owner, initialised })
		) {
			return unfaithfulInstruction();
		}

		return {
			amount,
			payer
		};
	}

	// The prefunding variant is refused whatever it opens the account for, which the other two
	// creations are not. It exists to open an account that already holds lamports, so the field it
	// states is what this instruction adds rather than what the account ends up with: a target
	// funded beforehand passes a rent-sized check and still lands under `owner` with the larger
	// balance. Reading it faithfully would need the account's pre-state, which this mapper is
	// synchronous and has none of. It also names no payer when the account prefunds itself, so
	// there would be a cost stated against nobody.
	if (instructionType === SystemInstruction.CreateAccountAllowPrefund) {
		return unfaithfulInstruction();
	}

	// Handing an account to a program is the System program's own version of the authority change
	// already refused for a token account. A plain `Assign` requires the account to sign;
	// `AssignWithSeed` instead requires the derivation base to sign. In either form, the authorized
	// signer can hand the account to the named program, and the summary has no field that says any
	// of it: there is no amount, source, or destination, so a warning would let the change ride along
	// behind a transfer the user does see.
	//
	// The nonce instructions that name an authority belong here too. Initialising a nonce account
	// sets who may withdraw its balance and authorising one changes that party, so both decide
	// where the lamports in an account the user paid for may go without stating an amount, a source
	// or a destination - the token account's authority change again, in the System program's own
	// vocabulary.
	//
	// Sizing an account is refused on the same test rather than on what it costs. It states a
	// length and nothing else, so there is no amount, source or destination for the summary to
	// carry, and the account it sizes is its only meta and a required signer, so a message can name
	// the connected wallet here as well.
	if (
		instructionType === SystemInstruction.Assign ||
		instructionType === SystemInstruction.AssignWithSeed ||
		instructionType === SystemInstruction.InitializeNonceAccount ||
		instructionType === SystemInstruction.AuthorizeNonceAccount ||
		instructionType === SystemInstruction.Allocate ||
		instructionType === SystemInstruction.AllocateWithSeed
	) {
		return unfaithfulInstruction();
	}

	// A nonce account hands its balance to a recipient it names, against a signature from the
	// authority that governs it. Amount, source and destination are all stated, but the nonce
	// account is not the wallet, and the review reads the wallet alone, as it does for a stake
	// withdrawal: paid to the wallet it is a transfer and reads as one, paid anywhere else nothing on
	// the review would show the lamports leaving, so it fails closed.
	if (instructionType === SystemInstruction.WithdrawNonceAccount) {
		const {
			data: { withdrawAmount: amount },
			accounts: {
				nonceAccount: { address: source },
				recipientAccount: { address: destination }
			}
		} = instruction;

		if (destination !== userAddress) {
			return unfaithfulInstruction();
		}

		return {
			amount,
			source,
			destination
		};
	}

	// The seed-derived transfer states its own source, destination and amount exactly as the plain
	// one does; only the signature authorising it differs, coming from the base the source was
	// derived from rather than from the source itself. That source is an address derived from the
	// signer and never the wallet itself, so it is held to the nonce withdrawal's rule: it reads as
	// a transfer only when it pays the wallet.
	if (instructionType === SystemInstruction.TransferSolWithSeed) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				destination: { address: destination }
			}
		} = instruction;

		if (destination !== userAddress) {
			return unfaithfulInstruction();
		}

		return {
			amount,
			source,
			destination
		};
	}

	if (instructionType === SystemInstruction.TransferSol) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				destination: { address: destination }
			}
		} = instruction;

		return {
			amount,
			source,
			destination
		};
	}

	// Using a nonce rather than deciding anything about it: advancing one replaces the value a
	// durable transaction is signed against, and upgrading one migrates a legacy account to the
	// current layout. Advancing does require the nonce authority to sign, but it designates no new
	// one and moves no lamports, so neither instruction has an effect the summary omits by staying
	// silent about it.
	//
	// Advancing is also not optional to a caller that needs it: a durable-nonce transaction carries
	// it as its first instruction, which is what makes the nonce the transaction's lifetime, and
	// the sign-only path signs the message as given rather than re-dating it. Refusing the opcode
	// would refuse every such request. A message can still advance a nonce it has no lifetime use
	// for, invalidating a transaction already signed against the old value, but that moves nothing
	// and takes nothing: telling the two apart is the instruction's position, not its name.
	if (
		instructionType === SystemInstruction.AdvanceNonceAccount ||
		instructionType === SystemInstruction.UpgradeNonceAccount
	) {
		return ignoredInstruction();
	}

	// Every System instruction is now read deliberately, so reaching this point means the program
	// gained one the wallet has never classified. Unlike a call into a program we do not know, that
	// is a gap in this table rather than something unknowable: the set is closed, published and
	// decoded above, and every member of it has been placed - stated as the transfer it is,
	// refused because the summary cannot carry it, or ignored because it decides nothing about
	// value or control. A member nobody placed belongs to none of the three, so fail closed on it
	// instead of warning and signing, which is how the seed-derived and prefunding creations sat
	// here reading as harmless.
	consoleWarn(`Could not map Solana System instruction of type ${instructionType}`);

	return unfaithfulInstruction();
};

const mapSolTokenInstruction = ({
	instruction,
	userAddress
}: {
	instruction: SolParsedInstruction;
	userAddress?: OptionSolAddress;
}): MappedSolTransaction => {
	const { instructionType } = instruction;

	if (instructionType === TokenInstruction.Transfer) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				destination: { address: destination }
			}
		} = instruction;

		return {
			amount,
			source,
			destination
		};
	}

	if (instructionType === TokenInstruction.Approve) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				delegate: { address: destination }
			}
		} = instruction;

		return {
			amount,
			source,
			destination,
			isApproval: true
		};
	}

	if (instructionType === TokenInstruction.TransferChecked) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				destination: { address: destination },
				mint: { address: tokenAddress }
			}
		} = instruction;

		return {
			amount,
			source,
			destination,
			tokenAddress
		};
	}

	if (instructionType === TokenInstruction.ApproveChecked) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				delegate: { address: destination },
				mint: { address: tokenAddress }
			}
		} = instruction;

		return {
			amount,
			source,
			destination,
			tokenAddress,
			isApproval: true
		};
	}

	// Closing pays every lamport the account holds to the destination the instruction names, which
	// need not be its owner. Paid to the user it is the routine end of a swap and states nothing
	// the summary needs to carry. Paid anywhere else it hands over the rent - and for a wrapped SOL
	// account everything wrapped in it - with no amount the single-value summary could show, so it
	// fails closed for the same reason a burn or an authority change does.
	if (instructionType === TokenInstruction.CloseAccount) {
		const {
			accounts: {
				destination: { address: destination }
			}
		} = instruction;

		return destination === userAddress ? ignoredInstruction() : unfaithfulInstruction();
	}

	// Unwrapping pays lamports out of a wrapped SOL account to the destination the instruction names,
	// which is the question a close answers too, and it is read on the same terms: paid to the
	// user's wallet it states nothing the summary needs to carry, paid anywhere else it is refused.
	if (instructionType === TokenInstruction.UnwrapLamports) {
		const {
			accounts: {
				destination: { address: destination }
			}
		} = instruction;

		return destination === userAddress ? ignoredInstruction() : unfaithfulInstruction();
	}

	if (
		instructionType === TokenInstruction.SetAuthority ||
		instructionType === TokenInstruction.Burn ||
		instructionType === TokenInstruction.BurnChecked
	) {
		return unfaithfulInstruction();
	}

	consoleWarn(`Could not map Solana Token instruction of type ${instructionType}`);

	return unreviewedInstruction();
};

const mapSolToken2022Instruction = ({
	instruction,
	userAddress
}: {
	instruction: SolParsedInstruction;
	userAddress?: OptionSolAddress;
}): MappedSolTransaction => {
	const { instructionType } = instruction;

	if (instructionType === Token2022Instruction.Transfer) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				destination: { address: destination }
			}
		} = instruction;

		return {
			amount,
			source,
			destination
		};
	}

	if (instructionType === Token2022Instruction.Approve) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				delegate: { address: destination }
			}
		} = instruction;

		return {
			amount,
			source,
			destination,
			isApproval: true
		};
	}

	if (instructionType === Token2022Instruction.TransferChecked) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				destination: { address: destination },
				mint: { address: tokenAddress }
			}
		} = instruction;

		return {
			amount,
			source,
			destination,
			tokenAddress
		};
	}

	if (instructionType === Token2022Instruction.ApproveChecked) {
		const {
			data: { amount },
			accounts: {
				source: { address: source },
				delegate: { address: destination },
				mint: { address: tokenAddress }
			}
		} = instruction;

		return {
			amount,
			source,
			destination,
			tokenAddress,
			isApproval: true
		};
	}

	// Token-2022 adds permissioned burns on top of the legacy program's burn variants.
	// Same reading as the Token program's close: only a payout to the user states nothing.
	if (instructionType === Token2022Instruction.CloseAccount) {
		const {
			accounts: {
				destination: { address: destination }
			}
		} = instruction;

		return destination === userAddress ? ignoredInstruction() : unfaithfulInstruction();
	}

	// Same reading as the Token program's unwrap: only a payout to the user's wallet passes.
	if (instructionType === Token2022Instruction.UnwrapLamports) {
		const {
			accounts: {
				destination: { address: destination }
			}
		} = instruction;

		return destination === userAddress ? ignoredInstruction() : unfaithfulInstruction();
	}

	if (
		instructionType === Token2022Instruction.SetAuthority ||
		instructionType === Token2022Instruction.Burn ||
		instructionType === Token2022Instruction.BurnChecked ||
		instructionType === Token2022Instruction.PermissionedBurn ||
		instructionType === Token2022Instruction.PermissionedBurnChecked
	) {
		return unfaithfulInstruction();
	}

	consoleWarn(`Could not map Solana Token 2022 instruction of type ${instructionType}`);

	return unreviewedInstruction();
};

const mapSolComputeBudgetInstruction = (instruction: SolInstruction): MappedSolTransaction => {
	try {
		const parsedInstruction = parseSolComputeBudgetInstruction(instruction);

		const { instructionType } = parsedInstruction;

		if (instructionType === ComputeBudgetInstruction.SetComputeUnitPrice) {
			const {
				data: { microLamports }
			} = parsedInstruction;

			return { amount: undefined, computeUnitPrice: microLamports };
		}

		if (instructionType === ComputeBudgetInstruction.SetComputeUnitLimit) {
			const {
				data: { units }
			} = parsedInstruction;

			return { amount: undefined, computeUnitLimit: BigInt(units) };
		}

		// The deprecated `RequestUnits` carries its own flat `additionalFee`, which the review
		// cannot price the same way.
		if (instructionType === ComputeBudgetInstruction.RequestUnits) {
			return unfaithfulInstruction();
		}

		// Heap frame and loaded-accounts data size requests do not affect the fee.
		return ignoredInstruction();
	} catch (err: unknown) {
		consoleWarn('Could not parse Solana Compute Budget instruction', err);

		return unfaithfulInstruction();
	}
};

const isSolMemoProgram = (programAddress: SolAddress): boolean =>
	programAddress === MEMO_PROGRAM_ADDRESS || programAddress === MEMO_LEGACY_PROGRAM_ADDRESS;

// A memo is written to the transaction log and nowhere else: the program holds no account, so no
// memo moves value or hands over an authority. That is true of its text too, which is the dApp's
// own words about its transaction rather than a statement the chain enforces, so the review does
// not repeat it back to the user as if it were one.
const mapSolMemoInstruction = (): MappedSolTransaction => ignoredInstruction();

const mapSolAtaInstruction = (instruction: SolParsedInstruction): MappedSolTransaction => {
	const { instructionType } = instruction;

	if (
		instructionType === AssociatedTokenInstruction.CreateAssociatedToken ||
		instructionType === AssociatedTokenInstruction.CreateAssociatedTokenIdempotent
	) {
		return ignoredInstruction();
	}

	consoleWarn(`Could not map Solana ATA instruction of type ${instructionType}`);

	return unreviewedInstruction();
};

const mapSolLookupTableInstruction = (instruction: SolParsedInstruction): MappedSolTransaction => {
	const { instructionType } = instruction;

	// A lookup table is addressing, not value: it lets a message name accounts in fewer bytes and
	// grants no one anything. Creating and extending one costs rent, which the instruction does not
	// carry, the runtime works it out from the size; the same is already true of the token accounts
	// a swap opens along the way.
	if (
		instructionType === AddressLookupTableInstruction.CreateLookupTable ||
		instructionType === AddressLookupTableInstruction.ExtendLookupTable ||
		instructionType === AddressLookupTableInstruction.FreezeLookupTable ||
		instructionType === AddressLookupTableInstruction.DeactivateLookupTable
	) {
		return ignoredInstruction();
	}

	// Closing hands the table's whole balance to a recipient the instruction names, and only the
	// table's own authority can ask for it, so the balance leaving is the user's. Neither the amount
	// nor the recipient fits the single-value summary, which is what would let it ride along
	// unseen behind whatever else the message does.
	if (instructionType === AddressLookupTableInstruction.CloseLookupTable) {
		return unfaithfulInstruction();
	}

	consoleWarn(`Could not map Solana Address Lookup Table instruction of type ${instructionType}`);

	return unreviewedInstruction();
};

const mapSolStakeInstruction = ({
	instruction,
	userAddress
}: {
	instruction: SolParsedInstruction;
	userAddress?: OptionSolAddress;
}): MappedSolTransaction => {
	const { instructionType } = instruction;

	// A withdrawal names the amount, the account it leaves and the account it arrives at, exactly as
	// a plain SOL transfer does. But the account it leaves is a stake account, and the review reads
	// the wallet alone: the balance changes measure the wallet and its token accounts, and the review
	// names no recipient of its own. Paid to the wallet, the lamports arrive where the balance
	// changes show them. Paid anywhere else, nothing on the review would show them leaving or say
	// where they went, so it fails closed, as a close paying anywhere but the wallet does.
	if (instructionType === StakeInstruction.Withdraw) {
		const {
			data: { args: amount },
			accounts: {
				stake: { address: source },
				recipient: { address: destination }
			}
		} = instruction;

		if (destination !== userAddress) {
			return unfaithfulInstruction();
		}

		return {
			amount,
			source,
			destination
		};
	}

	// Handing over a stake authority is a transfer of everything the account holds, dressed as
	// administration. The withdraw authority is the one that can take the stake out, and the
	// summary has no field that would show it changing hands, so this fails closed rather than
	// riding along behind whatever else the message does.
	if (
		instructionType === StakeInstruction.Authorize ||
		instructionType === StakeInstruction.AuthorizeChecked ||
		instructionType === StakeInstruction.AuthorizeWithSeed ||
		instructionType === StakeInstruction.AuthorizeCheckedWithSeed
	) {
		return unfaithfulInstruction();
	}

	// Initialising a stake account names the two authorities that govern it: the withdraw authority
	// can take out everything the account holds, and the stake authority decides where it is
	// delegated and whether it is ever deactivated, which a withdrawal of delegated stake waits on.
	// Naming anybody but the user for either is the handover above, made when the account is set up
	// rather than later, so it fails closed on the same terms. Naming the user for both hands nothing
	// to anybody, and the account then holds stake the review has no vocabulary for, like the other
	// stake operations below.
	//
	// The unchecked form also sets a lockup, which holds the balance until a date or an epoch and
	// lets only its custodian lift or extend it in the meantime. A staking flow sets none - no date
	// and no epoch, which is never in force and leaves the custodian nothing to decide - so any
	// other lockup fails closed whoever the custodian is: the summary cannot state when the balance
	// becomes withdrawable. The checked form sets no lockup.
	if (instructionType === StakeInstruction.Initialize) {
		const {
			data: {
				arg0: { staker, withdrawer },
				arg1: { unixTimestamp, epoch }
			}
		} = instruction;

		const lockedUp = unixTimestamp !== ZERO || epoch !== ZERO;

		return staker === userAddress && withdrawer === userAddress && !lockedUp
			? unreviewedInstruction()
			: unfaithfulInstruction();
	}

	if (instructionType === StakeInstruction.InitializeChecked) {
		const {
			accounts: {
				stakeAuthority: { address: staker },
				withdrawAuthority: { address: withdrawer }
			}
		} = instruction;

		return staker === userAddress && withdrawer === userAddress
			? unreviewedInstruction()
			: unfaithfulInstruction();
	}

	// A lockup set once the account exists holds the balance just as one set at initialisation does,
	// and while none is in force the withdraw authority sets it alone: a message can initialise an
	// account without a lockup and lock it in the next instruction, and an account the user already
	// holds can be locked the same way. Both forms fail closed whatever they set, for the reason the
	// initialisation's lockup does - the summary cannot state when the balance becomes withdrawable,
	// or who may lift the lockup.
	if (
		instructionType === StakeInstruction.SetLockup ||
		instructionType === StakeInstruction.SetLockupChecked
	) {
		return unfaithfulInstruction();
	}

	// Reading the runtime's minimum delegation changes nothing at all.
	if (instructionType === StakeInstruction.GetMinimumDelegation) {
		return ignoredInstruction();
	}

	// The rest do something real to the user's stake — delegate it, split it, merge it, move it
	// between accounts they control — and the review has no vocabulary for any of it.
	// Decoded or not, the honest answer is that this message does more than the summary shows.
	return unreviewedInstruction();
};

const isKitInstruction = (instruction: unknown): instruction is SolInstruction =>
	nonNullish(instruction) &&
	typeof instruction === 'object' &&
	'programAddress' in instruction &&
	'data' in instruction &&
	'accounts' in instruction;

/**
 * How one program's decoded instructions are spelled in the RPC's vocabulary.
 *
 * The decoders name an instruction by an enum member and its accounts by role, which is almost
 * exactly what the RPC reports: `TransferChecked` against `transferChecked`, `source` against
 * `source`. Where the two genuinely disagree, the difference is written down here rather than
 * handled by a branch per instruction, so a program's whole instruction set is covered at once
 * and a variant nobody thought about still arrives named.
 */
interface ProgramVocabulary {
	program: string;
	names: Record<number, string>;
	types?: Record<string, string>;
	accounts?: Record<string, string>;
	fields?: Record<string, string>;
}

/**
 * Built per call rather than held in a table, so that merely importing this module does not read
 * every program's enum. Consumers that mock a program package would otherwise fail to load over a
 * decoding path they never take.
 */
const vocabularyOf = (programId: SolAddress): ProgramVocabulary | undefined => {
	if (programId === SYSTEM_PROGRAM_ADDRESS) {
		return {
			program: 'system',
			names: SystemInstruction,
			// The RPC calls a SOL transfer `transfer` and its amount `lamports`, and the effects
			// below are written against those. It calls the seed-derived one `transferWithSeed`, and
			// a withdrawal from a nonce account `withdrawFromNonce`, paying `lamports` to `destination`.
			types: {
				transferSol: 'transfer',
				transferSolWithSeed: 'transferWithSeed',
				withdrawNonceAccount: 'withdrawFromNonce'
			},
			accounts: { recipientAccount: 'destination' },
			fields: { amount: 'lamports', withdrawAmount: 'lamports' }
		};
	}

	// `setAuthority` is the only instruction naming the account it acts on `owned`, and `mintTo`
	// the only one naming it `token`. The RPC calls both `account`, as everything else does.
	if (programId === TOKEN_PROGRAM_ADDRESS) {
		return {
			program: 'spl-token',
			names: TokenInstruction,
			accounts: { owned: 'account', token: 'account' }
		};
	}

	if (programId === TOKEN_2022_PROGRAM_ADDRESS) {
		return {
			program: 'spl-token-2022',
			names: Token2022Instruction,
			accounts: { owned: 'account', token: 'account' }
		};
	}

	if (programId === ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS) {
		return {
			program: 'spl-associated-token-account',
			names: AssociatedTokenInstruction,
			types: {
				createAssociatedToken: 'create',
				createAssociatedTokenIdempotent: 'createIdempotent'
			},
			// The RPC names the new account `account`, the wallet it belongs to `wallet` and
			// whoever funds it `source`. Only the mint is called the same thing by both.
			accounts: { ata: 'account', owner: 'wallet', payer: 'source' }
		};
	}

	// Stake and address lookup table are deliberately absent. No effect is derived from either, so
	// decoding them changes not one line of what the review shows, and reaching for their packages
	// here pulls both into the chunk the activity loads: 132KB for an identical screen.
};

const fieldOf = ({ info, key }: { info: object; key: string }): unknown =>
	(info as Record<string, unknown>)[key];

const lowerFirst = (value: string): string => `${value.charAt(0).toLowerCase()}${value.slice(1)}`;

const addressOfMeta = (meta: unknown): SolAddress | undefined =>
	nonNullish(meta) &&
	typeof meta === 'object' &&
	'address' in meta &&
	typeof meta.address === 'string'
		? meta.address
		: undefined;

/**
 * A decoded instruction's accounts and data, flattened the way the RPC reports them.
 *
 * The discriminator is dropped, since it says only which instruction this is, and an optional
 * field that carries nothing is dropped rather than reported as empty: an authority given up is
 * an authority with no name, not one named nothing.
 */
const infoOf = ({
	accounts,
	data,
	vocabulary: { accounts: renames = {}, fields = {} }
}: {
	accounts: Record<string, unknown>;
	data: Record<string, unknown>;
	vocabulary: ProgramVocabulary;
}): object => {
	const named = Object.entries(accounts).reduce<Record<string, unknown>>((acc, [role, meta]) => {
		const value = addressOfMeta(meta);

		return nonNullish(value) ? { ...acc, [renames[role] ?? role]: value } : acc;
	}, {});

	return Object.entries(data).reduce<Record<string, unknown>>((acc, [key, raw]) => {
		if (key === 'discriminator') {
			return acc;
		}

		const value = isSolOption(raw) ? unwrapOption(raw) : raw;

		return nonNullish(value) ? { ...acc, [fields[key] ?? key]: value } : acc;
	}, named);
};

const isSolOption = (value: unknown): value is Option<SolAddress> =>
	nonNullish(value) && typeof value === 'object' && '__option' in value;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	nonNullish(value) && typeof value === 'object';

/**
 * A kit instruction read into the shape the RPC reports.
 *
 * An unsigned message carries its instructions as raw bytes, so nothing below recognised them:
 * every WalletConnect request derived an empty effect list from the message itself, which left the
 * summary permanently unstated and, once the review started listing what it could not read, put
 * "unrecognised" against a plain SOL transfer. The wallet already decodes those bytes to name the
 * parties; this puts the same decoding in front of the effects, so what a message says it does is
 * read exactly as what a run did.
 *
 * Guarded, because the decoders assert on their input: a malformed or not yet supported variant
 * must leave the instruction unread, never throw into the signing flow.
 */
export const asSolParsedRpcInstruction = (
	instruction: unknown
): SolParsedRpcInstruction | undefined => {
	if (!isKitInstruction(instruction)) {
		return;
	}

	const programId = instruction.programAddress;

	const vocabulary = vocabularyOf(programId);

	if (isNullish(vocabulary)) {
		return;
	}

	// Read the way the RPC returns a batch, as the instructions it carries, each read on its own: a
	// batch the message states is then read exactly like one a program runs inside its own call. One
	// that does not hold together, or nests another, stays unread.
	if (isSolTokenBatch(instruction)) {
		const batched = solBatchedInstructions(instruction);

		const carried = (batched ?? []).map((inner) =>
			isSolTokenBatch(inner) ? undefined : asSolParsedRpcInstruction(inner)
		);

		return nonNullish(batched) && carried.every(nonNullish)
			? {
					program: vocabulary.program,
					programId,
					parsed: { type: 'batch', info: { instructions: carried.map(({ parsed }) => parsed) } }
				}
			: undefined;
	}

	try {
		const decoded = parseSolInstruction(instruction);

		if (!('instructionType' in decoded)) {
			return;
		}

		const { instructionType } = decoded;

		const name = vocabulary.names[Number(instructionType)];

		if (isNullish(name)) {
			return;
		}

		const spelled = lowerFirst(name);
		const type = vocabulary.types?.[spelled] ?? spelled;

		const accounts = 'accounts' in decoded && isRecord(decoded.accounts) ? decoded.accounts : {};
		const data = 'data' in decoded && isRecord(decoded.data) ? decoded.data : {};

		const info = infoOf({ accounts, data, vocabulary });

		return {
			program: vocabulary.program,
			programId,
			parsed: {
				type,
				// A checked transfer or approval states the decimals alongside the amount, and the
				// RPC reports the pair nested. Both spellings are carried so neither reader has to
				// know which side produced the instruction.
				info:
					'decimals' in info && 'amount' in info
						? {
								...info,
								tokenAmount: {
									amount: String(fieldOf({ info, key: 'amount' })),
									decimals: fieldOf({ info, key: 'decimals' })
								}
							}
						: info
			}
		};
	} catch (_err: unknown) {
		// An instruction the decoders cannot read stays unread, which is the same outcome an
		// unknown program gets and the honest one.
	}
};

/**
 * The same, but total: an instruction the wallet cannot decode keeps its place in the list.
 *
 * Dropping it would shift every instruction after it, and both the route programs and the count of
 * what could not be read are addressed by position.
 */
export const asSolParsedRpcInstructionOrSelf = (instruction: unknown): unknown =>
	asSolParsedRpcInstruction(instruction) ?? instruction;

const isSolTokenBatch = ({ programAddress, data }: SolInstruction): boolean =>
	(programAddress === TOKEN_PROGRAM_ADDRESS || programAddress === TOKEN_2022_PROGRAM_ADDRESS) &&
	data?.[0] === BATCH_DISCRIMINATOR;

/**
 * The instructions a token batch carries, each with the accounts it names, in the order the program
 * runs them. Both token programs lay a batch out the same way.
 *
 * Undefined when the batch does not hold together: no instruction at all, an entry naming more
 * accounts than are left, or data that cannot be read. The program refuses to run any of those.
 */
const solBatchedInstructions = ({
	programAddress,
	accounts = [],
	data
}: SolInstruction): SolInstruction[] | undefined => {
	if (isNullish(data)) {
		return;
	}

	try {
		const { data: entries } = getBatchInstructionDataDecoder().decode(data);

		const { batched } = entries.reduce<{ batched: SolInstruction[] | undefined; offset: number }>(
			({ batched, offset }, { numberOfAccounts, instructionData }) => ({
				batched:
					nonNullish(batched) && offset + numberOfAccounts <= accounts.length
						? [
								...batched,
								{
									programAddress,
									accounts: accounts.slice(offset, offset + numberOfAccounts),
									data: instructionData
								}
							]
						: undefined,
				offset: offset + numberOfAccounts
			}),
			{ batched: [], offset: 0 }
		);

		return nonNullish(batched) && batched.length > 0 ? batched : undefined;
	} catch (_err: unknown) {
		// A batch the decoder cannot read is one nothing can say anything about.
	}
};

/**
 * The instructions a message runs, with a token batch read as the instructions it carries.
 *
 * A batch that does not hold together, or that nests another, stays whole: neither program runs one,
 * and mapped as it is, it is refused.
 */
export const solUnbatchedInstructions = (instruction: SolInstruction): SolInstruction[] => {
	if (!isSolTokenBatch(instruction)) {
		return [instruction];
	}

	const batched = solBatchedInstructions(instruction);

	return nonNullish(batched) && !batched.some(isSolTokenBatch) ? batched : [instruction];
};

const INITIALIZE_ACCOUNT_TYPES = ['initializeAccount', 'initializeAccount2', 'initializeAccount3'];

// The account each initialisation of the token programs sets up, by the name the RPC gives it: a
// token account, a mint or a multisig.
const INITIALIZED_ACCOUNT_KEYS = new Map<string, string>([
	['initializeAccount', 'account'],
	['initializeAccount2', 'account'],
	['initializeAccount3', 'account'],
	['initializeMint', 'mint'],
	['initializeMint2', 'mint'],
	['initializeMultisig', 'multisig'],
	['initializeMultisig2', 'multisig']
]);

/**
 * The positions of the creations that open a wrapped SOL account the message hands back to the
 * wallet: opened for the Token program at a token account's size, initialised for wrapped SOL held
 * by the wallet, then closed with the wallet as destination, all by the message's own instructions
 * and in that order.
 *
 * Funding such an account beyond its rent is how a dApp wraps the SOL a trade spends - Raydium opens
 * it at an address derived from a seed - and what the trade leaves of it comes back with the close.
 * That close is the message's own and needs the wallet's signature as the account's holder, so a
 * program that hands the account to anyone else, or closes it first, makes the close fail and the
 * whole transaction with it. What a program moves out of it on the way is a transfer the simulated
 * run shows, as it does for any token account of the user's.
 *
 * By position rather than by address: an address closed and opened again is a second account, and
 * only the opening the close answers for is vouched for.
 */
export const solWrappedSolOpeningsReturnedToWallet = ({
	instructions,
	userAddress
}: {
	instructions: readonly unknown[];
	userAddress: OptionSolAddress;
}): Set<number> => {
	const returned = new Set<number>();

	if (isNullish(userAddress)) {
		return returned;
	}

	// The accounts opened so far and not closed yet, each with the position of its opening and
	// whether it has since been initialised as the wallet's wrapped SOL.
	const open = new Map<SolAddress, { opening: number; walletWrappedSol: boolean }>();

	instructions.forEach((instruction, position) => {
		const parsed = asSolParsedRpcInstruction(instruction);

		if (isNullish(parsed)) {
			return;
		}

		const {
			program,
			programId,
			parsed: { type, info }
		} = parsed;

		const read = (key: string): unknown => fieldOf({ info, key });

		if (program === 'system' && ['createAccount', 'createAccountWithSeed'].includes(type)) {
			const account = read('newAccount');

			if (typeof account !== 'string') {
				return;
			}

			open.delete(account);

			if (read('programAddress') === TOKEN_PROGRAM_ADDRESS && read('space') === ATA_SIZE) {
				open.set(account, { opening: position, walletWrappedSol: false });
			}

			return;
		}

		if (programId !== TOKEN_PROGRAM_ADDRESS) {
			return;
		}

		const account = read('account');
		const opened = typeof account === 'string' ? open.get(account) : undefined;

		if (typeof account !== 'string' || isNullish(opened)) {
			return;
		}

		if (INITIALIZE_ACCOUNT_TYPES.includes(type)) {
			open.set(account, {
				...opened,
				walletWrappedSol: read('mint') === WSOL_TOKEN.address && read('owner') === userAddress
			});

			return;
		}

		if (type === 'closeAccount') {
			open.delete(account);

			if (opened.walletWrappedSol && read('destination') === userAddress) {
				returned.add(opened.opening);
			}
		}
	});

	return returned;
};

/**
 * The stake account a Stake `Initialize` or `InitializeChecked` sets up.
 *
 * Read on its own rather than through `asSolParsedRpcInstruction`, which leaves the Stake program out
 * (see `vocabularyOf`). An instruction the decoder cannot read sets nothing up.
 */
const solStakeAccountInitialised = (instruction: unknown): SolAddress | undefined => {
	if (!isKitInstruction(instruction) || instruction.programAddress !== STAKE_PROGRAM_ADDRESS) {
		return;
	}

	try {
		const parsed = parseSolStakeInstruction(instruction);

		return parsed.instructionType === StakeInstruction.Initialize ||
			parsed.instructionType === StakeInstruction.InitializeChecked
			? parsed.accounts.stake.address
			: undefined;
	} catch (_err: unknown) {
		// Nothing to vouch for.
	}
};

/**
 * The positions of the creations that open an account for a program that lets anybody claim it,
 * which the message then initialises itself through the program it opened the account for: for the
 * Token or Token-2022 program as a token account, a mint or a multisig, for the Stake program as a
 * stake account. See `leftUninitialised` for why the others are refused.
 *
 * By position rather than by address, as for the wrapped SOL openings: an address closed and opened
 * again is a second account, and only the opening an initialisation follows is vouched for.
 */
export const solClaimableOpeningsInitialised = ({
	instructions
}: {
	instructions: readonly unknown[];
}): Set<number> => {
	const initialised = new Set<number>();

	// The accounts opened for one of those programs so far and not initialised yet, each with the
	// position of its opening and the program it was opened for.
	const open = new Map<SolAddress, { opening: number; owner: SolAddress }>();

	const vouch = ({ account, programId }: { account: unknown; programId: SolAddress }) => {
		const opened = typeof account === 'string' ? open.get(account) : undefined;

		if (typeof account !== 'string' || isNullish(opened) || opened.owner !== programId) {
			return;
		}

		initialised.add(opened.opening);
		open.delete(account);
	};

	instructions.forEach((instruction, position) => {
		const staked = solStakeAccountInitialised(instruction);

		if (nonNullish(staked)) {
			vouch({ account: staked, programId: STAKE_PROGRAM_ADDRESS });

			return;
		}

		const parsed = asSolParsedRpcInstruction(instruction);

		if (isNullish(parsed)) {
			return;
		}

		const {
			program,
			programId,
			parsed: { type, info }
		} = parsed;

		const read = (key: string): unknown => fieldOf({ info, key });

		if (program === 'system' && ['createAccount', 'createAccountWithSeed'].includes(type)) {
			const account = read('newAccount');
			const owner = read('programAddress');

			if (typeof account !== 'string') {
				return;
			}

			open.delete(account);

			if (typeof owner === 'string' && SOLANA_CLAIMABLE_ACCOUNT_OWNERS.includes(owner)) {
				open.set(account, { opening: position, owner });
			}

			return;
		}

		const key = INITIALIZED_ACCOUNT_KEYS.get(type);

		if (nonNullish(key)) {
			vouch({ account: read(key), programId });
		}
	});

	return initialised;
};

export const mapSolInstruction = ({
	instruction,
	userAddress,
	rentExemptMinimum,
	returnsToWallet = false,
	initialised = false
}: {
	instruction: SolInstruction;
	userAddress?: OptionSolAddress;
	// What the chain charges a token account of the usual size to exist, which an account creation
	// is held to. Without it a creation for a program is refused, since nothing says where its rent
	// ends.
	rentExemptMinimum?: bigint;
	// Whether this instruction opens a wrapped SOL account the message closes back to the wallet,
	// which only the whole message can say. See `solWrappedSolOpeningsReturnedToWallet`.
	returnsToWallet?: boolean;
	// Whether the message initialises the account this instruction opens for a program that lets
	// anybody claim it, which only the whole message can say either. See
	// `solClaimableOpeningsInitialised`.
	initialised?: boolean;
}): MappedSolTransaction => {
	// Compute budget instructions can never move funds, but they do set the prioritisation
	// fee the wallet pays in SOL, so their directives are surfaced rather than ignored.
	// Parsing stays behind its own guard: a malformed or not-yet-supported variant would
	// otherwise throw and crash the signing flow.
	if (instruction.programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
		return mapSolComputeBudgetInstruction(instruction);
	}

	// A batch runs the token instructions it carries one after the other, each with the accounts it
	// names, so it does what they would do stated one by one. Each is held to the reading it would
	// get on its own, and one refused there is refused here too, with the whole message. A batch
	// nested in a batch, which neither token program runs, and one that does not hold together are
	// refused as well. Mapped on its own, a batch that passes stays an instruction the review does
	// not read; a message's mapping reads it as the instructions it carries instead.
	if (isSolTokenBatch(instruction)) {
		const batched = solBatchedInstructions(instruction);

		const refused =
			isNullish(batched) ||
			batched.some(
				(inner) =>
					isSolTokenBatch(inner) ||
					(mapSolInstruction({ instruction: inner, userAddress, rentExemptMinimum }).ambiguous ??
						false)
			);

		return refused ? unfaithfulInstruction() : unreviewedInstruction();
	}

	// Every parser here ends in an exhaustive switch that throws on a discriminator it does not
	// know, so a program that gains an instruction the wallet has never seen would throw out of the
	// decode rather than reach the readings below. Crashing is not the answer a review can show,
	// and it is the same hazard the Compute Budget parse is already wrapped for: fail closed with a
	// refusal instead, which is what the mappers return for anything they cannot state.
	let parsedInstruction: SolInstruction | SolParsedInstruction;

	try {
		parsedInstruction = parseSolInstruction(instruction);
	} catch (err: unknown) {
		consoleWarn(
			`Could not parse Solana instruction for program ${instruction.programAddress}`,
			err
		);

		return unfaithfulInstruction();
	}

	if (!('instructionType' in parsedInstruction)) {
		return unreviewedInstruction();
	}

	const { programAddress } = parsedInstruction;

	// Asked before the readings below, which state what a token instruction does without asking
	// whose account it acts on.
	if (
		(programAddress === TOKEN_PROGRAM_ADDRESS || programAddress === TOKEN_2022_PROGRAM_ADDRESS) &&
		signsForMultisig({ instruction, parsedInstruction, userAddress })
	) {
		return unfaithfulInstruction();
	}

	if (programAddress === SYSTEM_PROGRAM_ADDRESS) {
		return mapSolSystemInstruction({
			instruction: parsedInstruction,
			rentExemptMinimum,
			returnsToWallet,
			initialised,
			userAddress
		});
	}

	if (programAddress === TOKEN_PROGRAM_ADDRESS) {
		return mapSolTokenInstruction({ instruction: parsedInstruction, userAddress });
	}

	if (programAddress === TOKEN_2022_PROGRAM_ADDRESS) {
		return mapSolToken2022Instruction({ instruction: parsedInstruction, userAddress });
	}

	if (programAddress === ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS) {
		return mapSolAtaInstruction(parsedInstruction);
	}

	if (programAddress === ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS) {
		return mapSolLookupTableInstruction(parsedInstruction);
	}

	if (isSolMemoProgram(programAddress)) {
		return mapSolMemoInstruction();
	}

	if (programAddress === STAKE_PROGRAM_ADDRESS) {
		return mapSolStakeInstruction({ instruction: parsedInstruction, userAddress });
	}

	consoleWarn(`Could not map Solana instruction for program ${programAddress}`);

	return unreviewedInstruction();
};
