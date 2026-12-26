import type { SolAddress } from '$sol/types/address';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolanaSimulatedInnerInstructions } from '$sol/types/sol-rpc';
import type { SolTransferParties } from '$sol/types/sol-transaction';
import type { SolTransactionSummary } from '$sol/types/sol-transaction-summary';
import type { SplScaledUiAmountConfig, SplTokenAddress } from '$sol/types/spl';

/**
 * Which control field of an account the user owns changed.
 *
 * `program` is the account-level owner (the program the account is assigned to); the other
 * three live inside a parsed SPL token account. They are kept apart because they hand over
 * different things: the account itself, the right to spend from it, or the right to close it.
 *
 * `allowance` is how much a delegate that stays the same may spend. Raising it hands over more of
 * the account without changing who holds the right, so it is a change of its own.
 */
export type SolSimulationControlField =
	'owner' | 'delegate' | 'allowance' | 'closeAuthority' | 'program';

export interface SolSimulationTokenDelta {
	account: SolAddress;
	tokenAddress: SplTokenAddress;
	decimals: number;
	delta: bigint;
}

/**
 * What a delegate may spend from a token account once the run is through, in the account's token.
 */
export interface SolSimulationAllowance {
	tokenAddress: SplTokenAddress;
	decimals: number;
	amount: bigint;
}

export interface SolSimulationControlChange {
	account: SolAddress;
	field: SolSimulationControlField;
	// Absent when the field was cleared (e.g. a revoked delegate). For `allowance`, the delegate the
	// limit belongs to.
	to?: SolAddress;
	// On a `delegate` or `allowance` change that leaves a delegate in place: how much it may spend.
	allowance?: SolSimulationAllowance;
}

/**
 * A token account of the user's that the run creates, with who controls it once the run is
 * through. Control changes cannot say this: there is no state before to diff against.
 */
export interface SolSimulationCreatedAccount {
	account: SolAddress;
	owner: SolAddress;
	delegate?: SolAddress;
	closeAuthority?: SolAddress;
}

/**
 * An account of the user's that existed before the run and that the run closes, with the lamports
 * it held before the run: wherever the close sends them, they are not part of what the run moved
 * out of the wallet itself.
 */
export interface SolSimulationClosedAccount {
	account: SolAddress;
	lamports: bigint;
}

/**
 * What a simulation says this message would do to the accounts the user owns.
 *
 * A control change carries no amount, which is the whole reason it is reported separately: an
 * account handed to someone else keeps the exact balance it had, so a diff of amounts alone
 * would describe the theft as nothing happening.
 *
 * The accounts the run creates and closes are listed apart, for a caller that must hold them to
 * rules of its own: neither has two states to diff, so neither shows among the control changes,
 * and an empty account closed shows no token delta either. Absent when there are none. They do
 * not make a preview non-empty.
 */
export interface SolSimulationPreview {
	solDelta?: bigint;
	tokenDeltas: SolSimulationTokenDelta[];
	controlChanges: SolSimulationControlChange[];
	createdAccounts?: SolSimulationCreatedAccount[];
	closedAccounts?: SolSimulationClosedAccount[];
}

/**
 * An account an application's program held before a simulated run and emptied in it, with every
 * lamport it held then.
 */
export interface SolClosedAccount {
	account: SolAddress;
	program: SolAddress;
	lamports: bigint;
	// The top-level instruction that emptied it, once that is established.
	instruction?: number;
}

/**
 * A program the simulated run calls from inside another program's instruction and that OISY does
 * not know, with the name it publishes for itself when it publishes one. The name is the program's
 * own claim, attested by nobody: a label for the address, never a statement about what it does.
 */
export interface SolUnreadProgram {
	address: SolAddress;
	name?: string;
}

/**
 * Everything one simulated run yields for the review.
 *
 * The preview is absent when the run changes nothing the user owns; the parties are always
 * present, because a run that produced no transfer at all is itself the answer, and here it is a
 * complete one rather than a gap.
 */
export interface SolSimulationResult {
	preview?: SolSimulationPreview;
	// What the simulated run does to the user's accounts, instruction by instruction. The message
	// states almost none of it: a routed swap performs every transfer as a nested call. Empty when
	// the run did nothing there is a line for, which is an answer rather than a gap.
	instructions?: SolInstructionSummary[];
	// What the message itself says it moves, read from its own top-level instructions rather than
	// from the run. Whether the run agrees is the caller's to decide, since only the caller knows
	// what the transaction costs, which the simulated balance carries and the message never states.
	messageSummary?: SolTransactionSummary;
	// Whether the run opens an account inside another program's instruction with more than its size
	// costs: a payment the review refuses rather than states, as it does for the message's own.
	opensAccountBeyondRent?: boolean;
	// Whether the run keeps a token batch whole, which the list states as an instruction nobody read
	// and none of its steps: a request the review refuses, whatever the message's mapping read of it.
	keepsBatchWhole?: boolean;
	// Whether the run makes a token call inside another program's instruction with the wallet among
	// the keys signing for a multisig: it acts on an account the review does not count as the user's,
	// so the review refuses it, as it does such a call the message makes itself.
	signsForMultisig?: boolean;
	// Whether the run pays into a token account of the user's that someone else can close: such an
	// account can be closed and opened again for another owner before the transaction runs, which
	// nothing the review shows would reveal, so the review refuses it.
	paysAccountOthersCanClose?: boolean;
	// Whether the run pays the wallet, out of an account somebody else holds, more than that account
	// is sure to hold when the transaction runs: its holder can take the rest out first, which nothing
	// the review shows would reveal, so the review refuses it.
	paysWalletFromOthers?: boolean;
	parties: SolTransferParties;
	// The programs the run calls from inside another program's instruction that are not among the
	// known ones. Such a call can act on what the user holds in an application, which neither the
	// preview nor the instructions describe. Empty when every nested call reaches a known program.
	unreadPrograms: SolAddress[];
	// The run's nested calls as the RPC returns them, grouped by the top-level instruction that made
	// each: parsed where the RPC can, otherwise with their raw data. What a program records of its own
	// run by calling itself, as Anchor emits events, is only there.
	innerInstructions?: SolanaSimulatedInnerInstructions;
	// The slot the run read the chain at: where a transaction simulated with its own blockhash found
	// that blockhash valid.
	slot?: bigint;
	// The scaled UI amount of each mint the run creates, `null` for one without the extension, read
	// from its state after the run: the network has no account of such a mint to read until the
	// request runs. For the review of this request alone, since the request may never run.
	createdMints?: Partial<Record<SplTokenAddress, SplScaledUiAmountConfig | null>>;
	// The mints whose scaled UI amount the run changes: a mint before and after it, with another
	// configuration after. Only the mint's multiplier authority can sign for that.
	rescaledMints?: SplTokenAddress[];
}
