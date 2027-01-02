import { ZERO } from '$lib/constants/app.constants';
import { SOLANA_KNOWN_PROGRAM_ADDRESSES } from '$sol/constants/sol-known-programs.constants';
import {
	ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
	MEMO_LEGACY_PROGRAM_ADDRESS,
	STAKE_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { SolanaParsedAccountInfo, SolanaSimulatedInnerInstructions } from '$sol/types/sol-rpc';
import type {
	SolClosedAccount,
	SolSimulationAllowance,
	SolSimulationClosedAccount,
	SolSimulationControlChange,
	SolSimulationCreatedAccount,
	SolSimulationPreview,
	SolSimulationTokenDelta
} from '$sol/types/sol-simulation';
import type { CompilableTransactionMessage } from '$sol/types/sol-transaction-message';
import type { SplTokenAddress } from '$sol/types/spl';
import { isNullish, nonNullish } from '@dfinity/utils';
import { isWritableRole } from '@solana/kit';

interface SolTokenAccountState {
	tokenAddress: SplTokenAddress;
	owner: SolAddress;
	delegate?: SolAddress;
	// What the delegate may still spend. Present whenever a delegate is.
	delegatedAmount?: bigint;
	closeAuthority?: SolAddress;
	amount: bigint;
	decimals: number;
	// The rent-exempt reserve a wrapped SOL account states for itself. Every lamport above it and the
	// amount is one no sync has counted yet.
	nativeReserve?: bigint;
}

interface SolAccountState {
	// The program the account is assigned to. Reassigning it hands the account to different code.
	program: SolAddress;
	lamports: bigint;
	token?: SolTokenAccountState;
}

/**
 * The accounts whose post-state is worth asking the network for.
 *
 * Read-only accounts are identical before and after by construction, so only writable ones can
 * carry a change. That alone discards most of a DeFi message's account set. Lookup tables have
 * already been resolved at this point — the message comes from
 * `parseSolBase64TransactionMessage`, which decompiles fetching them — so versioned messages
 * expose their full account list here just like legacy ones.
 */
export const selectSolSimulationAddresses = ({
	feePayer: { address: feePayer },
	instructions
}: CompilableTransactionMessage): SolAddress[] => {
	const writable = Array.from(instructions).flatMap(({ accounts }) =>
		Array.from(accounts ?? [])
			.filter(({ role }) => isWritableRole(role))
			.map(({ address }) => address)
	);

	// A message can name the same writable account in several instructions.
	return [feePayer, ...writable].filter(
		(address, index, addresses) => addresses.indexOf(address) === index
	);
};

export const parseTokenAccountState = (
	account: NonNullable<SolanaParsedAccountInfo>
): SolTokenAccountState | undefined => {
	const { data } = account;

	if (!('parsed' in data) || data.parsed.type !== 'account') {
		return undefined;
	}

	const { mint, owner, delegate, delegatedAmount, closeAuthority, tokenAmount, rentExemptReserve } =
		(data.parsed.info ?? {}) as Partial<{
			mint: SplTokenAddress;
			owner: SolAddress;
			delegate: SolAddress;
			delegatedAmount: { amount: string };
			closeAuthority: SolAddress;
			tokenAmount: { amount: string; decimals: number };
			rentExemptReserve: { amount: string };
		}>;

	if (isNullish(mint) || isNullish(owner) || isNullish(tokenAmount)) {
		return undefined;
	}

	return {
		tokenAddress: mint,
		owner,
		...(nonNullish(delegate) && { delegate }),
		...(nonNullish(delegatedAmount) && { delegatedAmount: BigInt(delegatedAmount.amount) }),
		...(nonNullish(closeAuthority) && { closeAuthority }),
		amount: BigInt(tokenAmount.amount),
		decimals: tokenAmount.decimals,
		...(nonNullish(rentExemptReserve) && { nativeReserve: BigInt(rentExemptReserve.amount) })
	};
};

const parseAccountState = (account: SolanaParsedAccountInfo): SolAccountState | undefined => {
	if (isNullish(account)) {
		return undefined;
	}

	const token = parseTokenAccountState(account);

	return {
		program: account.owner,
		lamports: BigInt(account.lamports),
		...(nonNullish(token) && { token })
	};
};

// Emptied by a run: no account after it, or one holding no lamports, which the run may report in
// place of a missing one. An account the run did not report on says nothing.
const isEmptiedAccount = (post: SolanaParsedAccountInfo | undefined): boolean =>
	post === null || (nonNullish(post) && BigInt(post.lamports) === ZERO);

// Data the node can read comes back parsed, and any other as an encoded string, which is empty for an
// account without data.
const holdsData = (account: SolanaParsedAccountInfo | undefined): boolean =>
	nonNullish(account) && ('parsed' in account.data || account.data[0].length > 0);

/**
 * Whether an account is the user's own.
 *
 * The "after" arm is not redundant: an associated token account the message creates has no
 * pre-state at all, and dropping it would hide the balance it ends up holding.
 */
const isOwnAccount = ({
	address,
	userAddress,
	pre,
	post
}: {
	address: SolAddress;
	userAddress: SolAddress;
	pre?: SolAccountState;
	post?: SolAccountState;
}): boolean =>
	address === userAddress ||
	pre?.token?.owner === userAddress ||
	post?.token?.owner === userAddress;

/**
 * Who owns each account the simulation already read, and which of those accounts are the user's own.
 *
 * Costs no extra round trip: both sides of the diff are `jsonParsed`, so every token account they
 * cover already carries its owner and its mint. That is what lets the transfer lists match on
 * token accounts, which is what SPL transfers actually name. A rule matched against the wallet
 * address alone would put every token transfer in neither list.
 *
 * The mint travels along for the same reason it is free: recovering it later would cost a lookup
 * per unchecked transfer, on the review's critical path.
 */
export const mapSolSimulationAccountOwners = ({
	addresses,
	preAccounts,
	postAccounts,
	userAddress
}: {
	addresses: SolAddress[];
	preAccounts: readonly SolanaParsedAccountInfo[];
	postAccounts: readonly SolanaParsedAccountInfo[];
	userAddress: SolAddress;
}): {
	ownedAddresses: SolAddress[];
	addressToOwner: Record<SolAddress, SolAddress>;
	addressToToken: Record<SolAddress, SplTokenAddress>;
} =>
	addresses.reduce<{
		ownedAddresses: SolAddress[];
		addressToOwner: Record<SolAddress, SolAddress>;
		addressToToken: Record<SolAddress, SplTokenAddress>;
	}>(
		({ ownedAddresses, addressToOwner, addressToToken }, address, index) => {
			const pre = parseAccountState(preAccounts[index]);
			const post = parseAccountState(postAccounts[index]);

			// An account this message creates has no pre-state, and one it closes has no post-state.
			const token = post?.token ?? pre?.token;

			return {
				ownedAddresses: isOwnAccount({ address, userAddress, pre, post })
					? [...ownedAddresses, address]
					: ownedAddresses,
				addressToOwner: nonNullish(token)
					? { ...addressToOwner, [address]: token.owner }
					: addressToOwner,
				addressToToken: nonNullish(token)
					? { ...addressToToken, [address]: token.tokenAddress }
					: addressToToken
			};
		},
		{ ownedAddresses: [], addressToOwner: {}, addressToToken: {} }
	);

/**
 * The state a token account the run opens starts from: held by the owner and the program it ends
 * with, holding nothing, and with no delegate and no close authority.
 *
 * Its owner and program are what it was opened for, so neither reads as a change. A delegate or a
 * close authority it ends up with was granted by this very message, and an account opened empty
 * shows no balance that would reveal the grant.
 */
const openedTokenAccountState = ({
	program,
	token
}: SolAccountState): SolAccountState | undefined =>
	nonNullish(token)
		? {
				program,
				lamports: ZERO,
				token: {
					tokenAddress: token.tokenAddress,
					owner: token.owner,
					amount: ZERO,
					decimals: token.decimals
				}
			}
		: undefined;

/**
 * The state the wallet starts from while it holds nothing: no account at all, which is what an
 * account of the System program holding no lamports amounts to. The network opens an account at such
 * an address for whichever program a creation names, so compared with this state a run that opens the
 * wallet for another program reads as handing it over, as an assignment of a funded wallet does.
 */
const EMPTY_WALLET_STATE: SolAccountState = { program: SYSTEM_PROGRAM_ADDRESS, lamports: ZERO };

const controlChanges = ({
	account,
	pre: preState,
	post
}: {
	account: SolAddress;
	pre?: SolAccountState;
	post?: SolAccountState;
}): SolSimulationControlChange[] => {
	if (isNullish(post)) {
		return [];
	}

	// An account that did not exist beforehand is compared with the one it was opened as. One that
	// is not a token account has nothing to grant, and whatever it ends up holding is stated as a
	// balance instead.
	const pre = preState ?? openedTokenAccountState(post);

	if (isNullish(pre)) {
		return [];
	}

	// What a delegate left in place may spend, stated with every change that leaves one: a
	// one-unit approval and an unlimited one name the same delegate.
	const allowance: SolSimulationAllowance | undefined =
		nonNullish(post.token?.delegate) && nonNullish(post.token.delegatedAmount)
			? {
					tokenAddress: post.token.tokenAddress,
					decimals: post.token.decimals,
					amount: post.token.delegatedAmount
				}
			: undefined;

	const changed: [
		SolSimulationControlChange['field'],
		SolAddress | undefined,
		SolAddress | undefined
	][] = [
		['program', pre.program, post.program],
		['owner', pre.token?.owner, post.token?.owner],
		['delegate', pre.token?.delegate, post.token?.delegate],
		['closeAuthority', pre.token?.closeAuthority, post.token?.closeAuthority]
	];

	// The same delegate with a different limit. Comparing the delegate alone reads an approval that
	// raises an existing allowance as no change at all.
	const delegate = post.token?.delegate;
	const allowanceChanged =
		nonNullish(delegate) &&
		pre.token?.delegate === delegate &&
		pre.token.delegatedAmount !== post.token?.delegatedAmount;

	return [
		...changed.reduce<SolSimulationControlChange[]>(
			(acc, [field, from, to]) => [
				...acc,
				...(from !== to
					? [
							{
								account,
								field,
								...(nonNullish(to) && { to }),
								...(field === 'delegate' && nonNullish(allowance) && { allowance })
							}
						]
					: [])
			],
			[]
		),
		...(allowanceChanged
			? [
					{
						account,
						field: 'allowance' as const,
						to: delegate,
						...(nonNullish(allowance) && { allowance })
					}
				]
			: [])
	];
};

/**
 * Diffs the state of the user's own accounts before and after a simulated run.
 *
 * Amounts and control fields are diffed side by side on purpose. A `SetAuthority` that hands an
 * associated token account to someone else moves not one token: the balance is untouched and only
 * the owner field changes. Reading amounts alone would describe that as nothing happening.
 */
export const mapSolSimulationPreview = ({
	addresses,
	preAccounts,
	postAccounts,
	userAddress
}: {
	addresses: SolAddress[];
	preAccounts: readonly SolanaParsedAccountInfo[];
	postAccounts: readonly SolanaParsedAccountInfo[];
	userAddress: SolAddress;
}): SolSimulationPreview => {
	const { solDelta, tokenDeltas, changes, created, closed } = addresses.reduce<{
		solDelta: bigint | undefined;
		tokenDeltas: SolSimulationTokenDelta[];
		changes: SolSimulationControlChange[];
		created: SolSimulationCreatedAccount[];
		closed: SolSimulationClosedAccount[];
	}>(
		(acc, address, index) => {
			const pre = parseAccountState(preAccounts[index]);
			const post = parseAccountState(postAccounts[index]);

			if (!isOwnAccount({ address, userAddress, pre, post })) {
				return acc;
			}

			const tokenDelta = (post?.token?.amount ?? ZERO) - (pre?.token?.amount ?? ZERO);
			const token = post?.token ?? pre?.token;

			return {
				created:
					isNullish(pre) && nonNullish(post?.token)
						? [
								...acc.created,
								{
									account: address,
									owner: post.token.owner,
									...(nonNullish(post.token.delegate) && { delegate: post.token.delegate }),
									...(nonNullish(post.token.closeAuthority) && {
										closeAuthority: post.token.closeAuthority
									})
								}
							]
						: acc.created,
				closed:
					nonNullish(pre) && isEmptiedAccount(postAccounts[index])
						? [...acc.closed, { account: address, lamports: pre.lamports }]
						: acc.closed,
				solDelta:
					address === userAddress
						? (post?.lamports ?? ZERO) - (pre?.lamports ?? ZERO)
						: acc.solDelta,
				tokenDeltas: [
					...acc.tokenDeltas,
					...(nonNullish(token) && tokenDelta !== ZERO
						? [
								{
									account: address,
									tokenAddress: token.tokenAddress,
									decimals: token.decimals,
									delta: tokenDelta
								}
							]
						: [])
				],
				changes: [
					...acc.changes,
					...controlChanges({
						account: address,
						// A wallet that held nothing before the run had no account, and is compared with the
						// empty one it amounts to rather than with the token account the fallback describes.
						pre: pre ?? (address === userAddress ? EMPTY_WALLET_STATE : undefined),
						post
					})
				]
			};
		},
		{ solDelta: undefined, tokenDeltas: [], changes: [], created: [], closed: [] }
	);

	const walletHoldsData = addresses.some(
		(address, index) => address === userAddress && holdsData(postAccounts[index])
	);

	return {
		...(nonNullish(solDelta) && solDelta !== ZERO && { solDelta }),
		tokenDeltas,
		controlChanges: changes,
		...(walletHoldsData && { walletHoldsData }),
		...(created.length > 0 && { createdAccounts: created }),
		...(closed.length > 0 && { closedAccounts: closed })
	};
};

export const isEmptySolSimulationPreview = ({
	solDelta,
	tokenDeltas,
	controlChanges,
	walletHoldsData
}: SolSimulationPreview): boolean =>
	isNullish(solDelta) &&
	tokenDeltas.length === 0 &&
	controlChanges.length === 0 &&
	!(walletHoldsData ?? false);

/**
 * Whether the run hands over the user's wallet: to a program other than the one that owned it, or
 * by leaving data in it.
 *
 * Once assigned, that program and no longer the wallet's key decides what leaves the wallet, and
 * the wallet can no longer pay a fee. The message need not state the assignment: a program can
 * make it inside its own call, where only the run sees it, as a change of the wallet's owning
 * program.
 *
 * A wallet is an account of the System program that holds no data. One the run leaves with data is
 * no longer a plain wallet, even though its owning program stays the same, so it counts as well,
 * whatever the data is.
 */
export const solSimulationReassignsWallet = ({
	preview,
	userAddress
}: {
	preview: SolSimulationPreview | undefined;
	userAddress: OptionSolAddress;
}): boolean =>
	(preview?.walletHoldsData ?? false) ||
	(preview?.controlChanges ?? []).some(
		({ account, field }) => field === 'program' && account === userAddress
	);

/**
 * Whether the run pays into a token account of the user's that someone else can close.
 *
 * A close authority can close the account once it holds nothing, and the address can then be opened
 * again for another owner. A transfer names the account it pays into, never that account's owner, so
 * between the review and the transaction running, the account the review read as the user's can
 * become somebody else's, and the same message then pays them. Nothing the review shows would differ,
 * since the run read the account as it stood. A wrapped SOL account can even be closed while it holds
 * a balance, so what the account holds does not matter here, and a payment counts whether it raises
 * the account's tokens or its SOL.
 *
 * Only an account that existed before the run counts: one the message opens cannot be closed before
 * it exists. One whose close authority is the wallet answers to the user alone.
 */
export const solPaysAccountOthersCanClose = ({
	preAccounts,
	postAccounts,
	userAddress
}: {
	preAccounts: readonly SolanaParsedAccountInfo[];
	postAccounts: readonly SolanaParsedAccountInfo[];
	userAddress: SolAddress;
}): boolean =>
	preAccounts.some((preAccount, index) => {
		const before = parseAccountState(preAccount);
		const pre = before?.token;

		if (isNullish(before) || isNullish(pre) || pre.owner !== userAddress) {
			return false;
		}

		const { closeAuthority, amount } = pre;

		if (isNullish(closeAuthority) || closeAuthority === userAddress) {
			return false;
		}

		const after = parseAccountState(postAccounts[index]);

		// A close pays out every lamport the account holds, so SOL paid in counts as well as tokens:
		// one sent to a wrapped SOL account and never synced raises its lamports alone.
		return (after?.token?.amount ?? ZERO) > amount || (after?.lamports ?? ZERO) > before.lamports;
	});

/**
 * Whether the message carries an instruction OISY cannot read that no simulated run described.
 *
 * What makes such an instruction a warning rather than a refusal is the run, which states what the
 * message would do to the user's own accounts whether or not any decoder read it. Without a run
 * that described it, approving it is approving an effect nobody stated. The review and the signing
 * flow both ask this, so the review holds the button on exactly what signing refuses.
 */
export const solUnreviewedNotDescribed = ({
	unreviewed,
	simulated
}: {
	unreviewed: boolean | undefined;
	// Whether a simulated run described every instruction of the message.
	simulated: boolean;
}): boolean => (unreviewed ?? false) && !simulated;

// Programs the review decodes when the message calls them itself, besides the known ones: it states
// what their instructions do from the message alone.
const SOLANA_DECODED_PROGRAM_ADDRESSES: SolAddress[] = [
	STAKE_PROGRAM_ADDRESS,
	ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
	MEMO_LEGACY_PROGRAM_ADDRESS
];

/**
 * The programs a simulated run reaches that OISY can't read, each named once, in the order the run
 * first reaches them: one the message calls itself that is neither among the known ones nor one
 * the review decodes, and one called from inside another program's instruction that is not among
 * the known ones.
 *
 * The message's own instructions as well. One the review cannot read is listed as such only while
 * no line came from it: a single transfer it makes inside itself, one lamport out of the wallet
 * say, accounts for the whole instruction, and the program then runs with the wallet's signature
 * unnamed, while the same program called from inside a router would be named.
 *
 * Nothing at all when a nested call does not name its program. The RPC names it for every call a
 * simulation reports, parsed or not, but the type also admits one that only points into the
 * account list, and an empty list for a run containing it would say it calls only known programs.
 */
export const findSolUnreadPrograms = ({
	instructions,
	innerInstructions
}: {
	instructions: CompilableTransactionMessage['instructions'];
	innerInstructions: SolanaSimulatedInnerInstructions;
}): SolAddress[] | undefined => {
	const groups = [...innerInstructions].map(({ index, instructions: nested }) => ({
		parent: Number(index),
		programs: [...nested].map((instruction) =>
			'programId' in instruction ? instruction.programId : undefined
		)
	}));

	if (groups.some(({ programs }) => programs.some(isNullish))) {
		return undefined;
	}

	const known = new Set<SolAddress>(SOLANA_KNOWN_PROGRAM_ADDRESSES);
	const decoded = new Set<SolAddress>([...known, ...SOLANA_DECODED_PROGRAM_ADDRESSES]);

	const reached = [...instructions].flatMap(({ programAddress }, index) => [
		...(decoded.has(programAddress) ? [] : [programAddress]),
		...groups
			.filter(({ parent }) => parent === index)
			.flatMap(({ programs }) => programs.filter(nonNullish))
			.filter((program) => !known.has(program))
	]);

	return [...new Set(reached)];
};

/**
 * Programs, each once, in the order a simulated run first reaches them: the message's own
 * instructions in turn, each followed by the calls made inside it. The review names the programs it
 * cannot read and the listed ones paying others in one notice, so both go by this order, whichever
 * check found them.
 */
export const sortSolProgramsByRun = ({
	programs,
	instructions,
	innerInstructions
}: {
	programs: SolAddress[];
	instructions: CompilableTransactionMessage['instructions'];
	innerInstructions: SolanaSimulatedInnerInstructions;
}): SolAddress[] => {
	const run: SolAddress[] = [...instructions].flatMap(({ programAddress }, index) => [
		programAddress,
		...[...innerInstructions]
			.filter(({ index: parent }) => Number(parent) === index)
			.flatMap(({ instructions: nested }) =>
				[...nested].map((instruction) =>
					'programId' in instruction ? instruction.programId : undefined
				)
			)
			.filter(nonNullish)
	]);

	// Neither check names a program the run does not reach; one would go last.
	const reachedAt = (program: SolAddress): number => {
		const at = run.indexOf(program);

		return at === -1 ? run.length : at;
	};

	return [...new Set(programs)].sort((first, second) => reachedAt(first) - reachedAt(second));
};

// The programs whose accounts a run's lines already account for: what leaves a wallet does so by a
// transfer the run states, and a token account is closed by an instruction that names where its
// balance goes.
const NON_APPLICATION_PROGRAMS: SolAddress[] = [
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS
];

/**
 * The accounts an application's program held before a run and emptied in it.
 *
 * A program closing an account of its own moves the lamports itself, and no call in the run states
 * it: only the account's state before and after says it happened. The System program and the token
 * programs are left out. What leaves a wallet does so by a transfer the run states, and a token
 * account is closed by an instruction that names where its balance goes.
 *
 * Emptied means no lamports after the run, or no account at all. An account the run did not report
 * on says nothing, and is not counted as closed.
 */
export const findSolClosedAppAccounts = ({
	addresses,
	preAccounts,
	postAccounts
}: {
	addresses: SolAddress[];
	preAccounts: readonly SolanaParsedAccountInfo[];
	postAccounts: readonly SolanaParsedAccountInfo[];
}): SolClosedAccount[] =>
	addresses.reduce<SolClosedAccount[]>((acc, account, index) => {
		const pre = parseAccountState(preAccounts[index]);
		const post = postAccounts[index];

		if (isNullish(pre) || NON_APPLICATION_PROGRAMS.includes(pre.program) || pre.lamports === ZERO) {
			return acc;
		}

		return isEmptiedAccount(post)
			? [...acc, { account, program: pre.program, lamports: pre.lamports }]
			: acc;
	}, []);

/**
 * Whether an application's account that stays open lost lamports in a run.
 *
 * Its program can pay the wallet straight from it, which no line states, and that inflow could stand
 * in for a close paid somewhere else. Only writable accounts can change, and the run reports every
 * one of them, so each such account that ends with less is found. One that is topped up from
 * elsewhere and then drained by as much ends as it started, which no end balance can tell from a
 * genuine close next to a payment between two other accounts; in both, the wallet receives what the
 * lines state.
 */
export const solOpenAppAccountsLostLamports = ({
	addresses,
	preAccounts,
	postAccounts
}: {
	addresses: SolAddress[];
	preAccounts: readonly SolanaParsedAccountInfo[];
	postAccounts: readonly SolanaParsedAccountInfo[];
}): boolean =>
	addresses.some((_, index) => {
		const pre = parseAccountState(preAccounts[index]);
		const post = parseAccountState(postAccounts[index]);

		return (
			nonNullish(pre) &&
			nonNullish(post) &&
			!NON_APPLICATION_PROGRAMS.includes(pre.program) &&
			post.lamports > ZERO &&
			post.lamports < pre.lamports
		);
	});

/**
 * Whether every lamport the closed accounts held reached the wallet.
 *
 * Nothing states where a program sends what it closes, so the wallet's own change is the witness:
 * once the lines that state what moved the wallet's SOL and the fee are taken out, what is left
 * must be exactly what the closed accounts held. Anything else - a part paid elsewhere, a movement
 * no line accounts for - and none of them is said to have come home.
 */
export const solClosedAccountsReachWallet = ({
	closedAccounts,
	walletChange,
	statedChange,
	fee
}: {
	closedAccounts: SolClosedAccount[];
	// The wallet's lamports after the run, less those before it.
	walletChange: bigint | undefined;
	// What the lines say the transaction does to the wallet's SOL.
	statedChange: bigint | undefined;
	// What the run charged the wallet as the transaction's fee.
	fee: bigint;
}): boolean =>
	closedAccounts.length > 0 &&
	nonNullish(walletChange) &&
	nonNullish(statedChange) &&
	walletChange ===
		statedChange - fee + closedAccounts.reduce((acc, { lamports }) => acc + lamports, ZERO);
