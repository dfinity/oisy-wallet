import { SOLANA_MAINNET_NETWORK_ID } from '$env/networks/networks.sol.env';
import { SOLANA_DEFAULT_DECIMALS, SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import type { NetworkId } from '$lib/types/network';
import { absBigInt, maxBigInt } from '$lib/utils/bigint.utils';
import { formatToken, shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { SPL_TOKEN_MAX_AMOUNT } from '$sol/constants/sol.constants';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import type {
	SolNetBalanceChange,
	SolTransactionSummary
} from '$sol/types/sol-transaction-summary';
import type { SplTokenAddress } from '$sol/types/spl';
import { isSolNetBalanceChangeSol } from '$sol/utils/sol-net-changes.utils';
import { isNullish, nonNullish } from '@dfinity/utils';

export const flattenInstructions = (
	instructions: SolInstructionSummary[]
): SolInstructionSummary[] =>
	instructions.flatMap((instruction) => [
		instruction,
		...flattenInstructions(instruction.children ?? [])
	]);

/**
 * The mints a record mentions, whose names and scaled UI amounts are read with it: those whose
 * balance changed, and those its summary or its instructions state an amount of without changing a
 * balance, as a transfer to self or an approval does.
 */
export const solTransactionTokenAddresses = ({
	netChanges,
	summary,
	instructions
}: Pick<SolTransactionUi, 'netChanges' | 'summary' | 'instructions'>): SplTokenAddress[] => [
	...new Set(
		[
			...(netChanges ?? []),
			...[summary?.spent, summary?.received].filter(nonNullish),
			...flattenInstructions(instructions ?? [])
		]
			.map(({ tokenAddress }) => tokenAddress)
			.filter(nonNullish)
	)
];

/**
 * The lines an instruction made inside itself, a token batch it ran included: the batch's lines
 * hang one level down under a heading of their own, and are still that instruction's doing.
 */
const routeLegs = (children: SolInstructionSummary[]): SolInstructionSummary[] =>
	children.flatMap((child) => (child.kind === 'batch' ? (child.children ?? []) : [child]));

/**
 * Whether the lines an instruction made inside itself make a swap: something leaves and something
 * else arrives. Lines that all leave, or all arrive, are what a deposit or a withdrawal looks like
 * too, and one opening an account trades nothing. A batch the message states is a batch heading of
 * its own and never a route, whatever its lines do.
 */
export const isSolSwapRoute = ({ kind, children = [] }: SolInstructionSummary): boolean => {
	if (kind !== 'route') {
		return false;
	}

	const legs = routeLegs(children);

	return (
		legs.some(({ kind: line }) => line === 'send') &&
		legs.some(({ kind: line }) => line === 'receive')
	);
};

/**
 * Whether the message closes an account of the user's and pays its balance to an address that is
 * not their wallet.
 *
 * The instruction mapper asks the same question of the message's own instructions, and cannot ask
 * it of anything else: a program's internal calls exist only in the simulated run, so a close made
 * inside a routed swap never reaches it. These effects carry both, which makes this the only place
 * an inner close can be seen at all.
 *
 * Measured against the wallet rather than every account the user owns. A close pays lamports, and
 * the only account of theirs that holds lamports as a balance is the wallet: paying them into
 * another token account of theirs leaves them under that account's rent reserve rather than spent,
 * which is not something a review can state as money coming back. It is also what keeps a chain
 * of closes from arising - each one has to end at the wallet, so none of them can name an account
 * that is closed again further on.
 *
 * A close whose destination was never read is left alone. Those are closes the effects record
 * without one, and refusing on an address nobody has is refusing on nothing.
 */
export const solClosesPayOthers = ({
	instructions,
	userAddress
}: {
	instructions: SolInstructionSummary[];
	userAddress: OptionSolAddress;
}): boolean =>
	flattenInstructions(instructions).some(
		({ kind, counterparty, ownAccount }) =>
			// An account that is not the user's is not theirs to lose. One reaches the list only
			// because it pays their wallet or another account of theirs, so this never fires for it -
			// stated rather than assumed, since widening what the list carries must not start
			// refusing other people's.
			(kind === 'closeTokenAccount' || kind === 'unwrap') &&
			ownAccount !== false &&
			nonNullish(counterparty) &&
			counterparty !== userAddress
	);

const isClose = ({ kind }: SolInstructionSummary): boolean =>
	kind === 'closeTokenAccount' || kind === 'unwrap';

/**
 * Where the address a close is closing was closed before, or -1: the account this close ends
 * began after that, so nothing that opened an account there before it is any part of this one.
 *
 * The close alone, not the opening that follows it: the opening is what this is used to find.
 */
const closedBefore = ({
	closes,
	index
}: {
	closes: SolInstructionSummary[];
	index: number;
}): number => {
	const { account } = closes[index] ?? {};

	return closes
		.slice(0, index)
		.findLastIndex((close) => isClose(close) && close.account === account);
};

/**
 * The positions of the earlier closes that paid into the account a close is closing, since it last
 * opened.
 *
 * Since the address was last closed or opened, whichever came later. A close of somebody else's
 * account is listed only when it pays the wallet, so one of theirs closed elsewhere and then opened
 * again for the user leaves no close behind to stop at, and what was paid into the first account
 * would read as paid into the second. Its opening is where the second one starts.
 */
const closesInto = ({
	closes,
	index
}: {
	closes: SolInstructionSummary[];
	index: number;
}): number[] => {
	const { account } = closes[index] ?? {};

	if (isNullish(account)) {
		return [];
	}

	const opened = closes
		.slice(0, index)
		.findLastIndex(
			(summary) =>
				summary.account === account && (isClose(summary) || summary.kind === 'createTokenAccount')
		);

	return closes
		.slice(0, index)
		.reduce<number[]>(
			(acc, close, position) =>
				position > opened && isClose(close) && close.counterparty === account
					? [...acc, position]
					: acc,
			[]
		);
};

/**
 * The line that opened the account a close is closing: the opening since that address was last
 * closed, and before the close. An opening after it is another account's, whose rent this close
 * never held.
 */
const openingOf = ({
	closes,
	index
}: {
	closes: SolInstructionSummary[];
	index: number;
}): SolInstructionSummary | undefined => {
	const { account } = closes[index] ?? {};

	if (isNullish(account)) {
		return undefined;
	}

	return closes
		.slice(closedBefore({ closes, index }) + 1, index)
		.findLast((summary) => summary.kind === 'createTokenAccount' && summary.account === account);
};

/**
 * Whether another signer funded an opening: a sender opening the recipient's account pays its
 * rent, and so can any other signer. That rent was never the user's, neither to pay nor to get
 * back.
 */
const fundedByOther = ({
	payer,
	userAddress
}: {
	payer: OptionSolAddress;
	userAddress: OptionSolAddress;
}): boolean => nonNullish(payer) && nonNullish(userAddress) && payer !== userAddress;

/**
 * What earlier closes paid into the account a close is closing, since it last opened.
 *
 * One level only: each of those payouts already carries whatever flowed into its own account, so
 * subtracting them from this one leaves exactly this account's own lamports.
 */
const paidIn = ({ closes, index }: { closes: SolInstructionSummary[]; index: number }): bigint =>
	closesInto({ closes, index }).reduce(
		(acc, position) => acc + (closes[position]?.returned ?? ZERO),
		ZERO
	);

/**
 * The rent a close hands back of what its own account cost, leaving aside anything other closes
 * paid into it.
 */
const ownRent = ({
	closes,
	index,
	userAddress
}: {
	closes: SolInstructionSummary[];
	index: number;
	userAddress: OptionSolAddress;
}): bigint => {
	const { kind, returned, ownAccount, reserve } = closes[index] ?? {};

	// An account that was never the user's cost them no rent.
	if (ownAccount === false) {
		return ZERO;
	}

	const opening = openingOf({ closes, index });

	// Nor did one another signer opened for them: its rent comes home as money they did not have.
	if (fundedByOther({ payer: opening?.payer, userAddress })) {
		return ZERO;
	}

	// An unwrap's balance is mostly the SOL wrapped in it, so its rent is the rent the same
	// transaction paid to open it.
	if (kind === 'unwrap') {
		return opening?.rent ?? ZERO;
	}

	if (isNullish(returned)) {
		return ZERO;
	}

	// What a plain token account hands back beyond what other closes paid into it is its own, and
	// of that only the reserve is rent. Lamports held on top of it come back with the close, but as
	// a balance returning rather than as a refund of what opening an account cost, and counted as
	// rent they cancel the rent of accounts the message still opens. Where the reserve is not known
	// the whole of it stands: crediting nothing instead would charge the rent of every account a
	// message opens and closes again, which is the ordinary case, to guard against the rare one.
	const own = maxBigInt(returned - paidIn({ closes, index }), ZERO);

	return nonNullish(reserve) && own > reserve ? reserve : own;
};

/**
 * The rent a close brings back: its own account's, and what each earlier close into that account
 * brought with it.
 *
 * A close hands on everything its account holds, the payouts of earlier closes into it included,
 * so the user's rent can come home through an account that was never theirs: close one of theirs
 * into somebody else's, and that one to the wallet. Reading the last close alone loses the rent
 * there, since that account's balance is none of theirs, and where the last account is theirs it
 * reads whatever else reached it as rent - the SOL wrapped in an account closed into it, for one.
 *
 * Never more than the close hands over. A wrapped SOL account passes lamports on with every token
 * transfer out, and what left it that way before its close never reached the wallet through it.
 *
 * Only earlier closes are followed, so a message that closes accounts into each other in a cycle
 * still reads to an end.
 *
 * And only the closes the list carries, which leaves one reading short. A close of somebody else's
 * account is listed only when it pays the wallet, so a chain through two of them in a row loses the
 * rent at the first, and what such a close pays into an account of the user's is read as that
 * account's own.
 */
const rentBrought = ({
	closes,
	index,
	userAddress
}: {
	closes: SolInstructionSummary[];
	index: number;
	userAddress: OptionSolAddress;
}): bigint => {
	const { returned } = closes[index] ?? {};

	const brought = closesInto({ closes, index }).reduce(
		(acc, position) => acc + rentBrought({ closes, index: position, userAddress }),
		ownRent({ closes, index, userAddress })
	);

	return nonNullish(returned) && returned < brought ? returned : brought;
};

/**
 * What the token accounts cost the transaction: the rent of the ones it opens, less the rent the
 * ones it closes bring back.
 *
 * A transaction that opens one account and closes another charges only the difference, and one
 * that closes as many as it opens charges nothing at all. Reporting the rent of the opens alone
 * bills the user for accounts they no longer have.
 *
 * Never negative: a transaction that closes more than it opens ends up with SOL it did not start
 * with, and calling that a fee below zero says something a fee cannot say. It nets to nothing, and
 * a caller shows nothing.
 *
 * An unwrap nets too, but only by the rent. What it hands back is the account's whole balance, the
 * wrapped SOL included, and subtracting that would cancel rent the user genuinely paid on every
 * swap that wraps. The rent it gets back is the rent the same transaction paid to open that
 * account, which the opening instruction states exactly, so the account is what ties the two
 * together - as of the close, since an address opened again after it is another account. An unwrap
 * of an account opened by some earlier transaction nets nothing: its rent was never this
 * transaction's to charge.
 *
 * Only a close that pays the wallet is credited, and only with the rent it brings back. One that
 * names anywhere else spends the balance rather than returning it - an account of the user's own
 * included, where the lamports end up under its rent reserve rather than in a balance they can
 * spend. And what a close hands back is not the rent it brings: it can hold more, the SOL wrapped
 * in an account closed into it, and less, when the rent came home through an account that was
 * never the user's.
 *
 * Rent another signer funds is neither charged nor credited. The account is the user's, but its
 * rent never was: opening it cost them nothing, and closing it into the wallet hands them money
 * they did not have rather than a refund.
 */
export const solAtaFee = ({
	instructions,
	userAddress
}: {
	instructions: SolInstructionSummary[];
	userAddress: OptionSolAddress;
}): bigint => {
	const flattened = flattenInstructions(instructions);

	return maxBigInt(
		flattened.reduce((acc, current, index) => {
			const { kind, rent, payer, counterparty } = current;

			if (kind === 'createTokenAccount' && nonNullish(rent)) {
				return fundedByOther({ payer, userAddress }) ? acc : acc + rent;
			}

			if (!isClose(current)) {
				return acc;
			}

			// Only a close that pays the wallet reduces what the transaction cost. One that names
			// anywhere else spends the balance rather than returning it, and crediting it would
			// report the smaller number precisely where the larger one is the point - an account of
			// the user's own included, where the lamports end up under its rent reserve rather than
			// back in a balance they can spend.
			//
			// Asking about the wallet is also what keeps a chain of closes from counting twice.
			// Closing A into B and B into the wallet credits the second alone, with the rent it
			// brings back from A.
			//
			// A close naming no destination keeps its refund. Those are the closes recorded before
			// the destination was read, and turning them into losses would be its own misreport.
			if (nonNullish(counterparty) && counterparty !== userAddress) {
				return acc;
			}

			return acc - rentBrought({ closes: flattened, index, userAddress });
		}, ZERO),
		ZERO
	);
};

/**
 * What the transaction pays from the wallet to open accounts for applications: the rent of each.
 *
 * Kept apart from the rent of token accounts. A token account stays under the user's control, and
 * closing it hands its rent back to them. An application's account is the application's, and
 * whether its rent ever comes back is for the application's code to decide, so nothing nets it.
 */
export const solAppAccountCost = ({
	instructions
}: {
	instructions: SolInstructionSummary[];
}): bigint =>
	flattenInstructions(instructions).reduce(
		(acc, { kind, rent }) => (kind === 'createAccount' && nonNullish(rent) ? acc + rent : acc),
		ZERO
	);

/**
 * What the lines say the transaction does to the SOL in the wallet itself: the SOL it sends and
 * receives, the SOL it wraps and unwraps into it, the rent it pays to open accounts, and what
 * closes pay back into it. The fee is not a line and is left to the caller.
 *
 * Undefined when a line moves the wallet's SOL by an amount nobody read, opens an account nobody
 * read the funder of, or pays a close to a destination nobody read: the total is then unknown
 * rather than short.
 */
export const solWalletLamportsStated = ({
	instructions,
	userAddress
}: {
	instructions: SolInstructionSummary[];
	userAddress: OptionSolAddress;
}): bigint | undefined =>
	flattenInstructions(instructions).reduce<bigint | undefined>(
		(
			acc,
			{ kind, amount, tokenAddress, rent, payer, returned, counterparty, unwrapsToWallet, account }
		) => {
			if (isNullish(acc)) {
				return acc;
			}

			// Wrapped SOL an unwrap pays into the wallet, out of the user's own account or somebody
			// else's, arrives there as SOL itself.
			if (unwrapsToWallet) {
				return isNullish(amount) ? undefined : acc + amount;
			}

			// SOL itself, not a token: wrapped SOL moves between token accounts, not the wallet.
			if ((kind === 'send' || kind === 'receive') && isNullish(tokenAddress)) {
				// Paid into another account of the user's, it stays there, and reaches the wallet only
				// with the close that pays it on, which states it.
				if (kind === 'receive' && nonNullish(account) && account !== userAddress) {
					return acc;
				}

				return isNullish(amount) ? undefined : kind === 'send' ? acc - amount : acc + amount;
			}

			if (kind === 'wrap') {
				return isNullish(amount) ? undefined : acc - amount;
			}

			if (kind === 'createTokenAccount' || kind === 'createAccount') {
				if (isNullish(payer)) {
					return undefined;
				}

				// Rent another signer paid leaves the wallet as it was.
				if (payer !== userAddress) {
					return acc;
				}

				return isNullish(rent) ? undefined : acc - rent;
			}

			if (kind === 'closeTokenAccount' || kind === 'unwrap' || kind === 'closeAccount') {
				// A close paying somebody else leaves the wallet as it was.
				if (nonNullish(counterparty) && counterparty !== userAddress) {
					return acc;
				}

				return isNullish(returned) || (kind !== 'closeAccount' && isNullish(counterparty))
					? undefined
					: acc + returned;
			}

			return acc;
		},
		ZERO
	);

/**
 * Whether the lines pay the wallet, out of an account somebody else holds, more than that account is
 * sure to hold when the transaction runs.
 *
 * Checked where the lamports enter the user's accounts: a close, a withdrawal of excess lamports or
 * an unwrap of everything the account wraps into another account of theirs counts as well, since a
 * later close or withdrawal of that account passes the lamports on to the wallet as the user's own.
 * An unwrap naming its amount into such an account pays that amount or fails, so it is left alone.
 *
 * A close pays whatever its account holds at that moment, an unwrap whatever SOL it names or the
 * account wraps, and a withdrawal of excess lamports whatever the account holds above its rent.
 * Between the review and the transaction running, the account's holder can take all of that out
 * except the rent a token account keeps while it is open. The same message then pays the wallet
 * less, while what it sends out stays as stated, and nothing the review shows would differ: the run
 * read the account as it stood.
 *
 * A close that returns no more than the rent of a 165-byte token account is left alone: an
 * application closing an escrow it held and handing its rent to the user is how many cancellations
 * end. Every token account holds at least that rent while it is open, and if none is open at the
 * address when the transaction runs, the close fails and the transaction with it. The rent of a
 * larger account is not held to: its holder can close it and open a smaller one at the same address
 * in between. An unwrap and a withdrawal pay none of it.
 */
export const solPaysWalletFromOthers = ({
	instructions,
	userAddress,
	rentExemptMinimum
}: {
	instructions: SolInstructionSummary[];
	userAddress: SolAddress;
	// The rent of a 165-byte token account, where it is known.
	rentExemptMinimum: bigint | undefined;
}): boolean =>
	flattenInstructions(instructions).some(
		({
			kind,
			counterparty,
			own,
			ownAccount,
			returned,
			unwrapsAll,
			unwrapsToWallet,
			withdrawsExcess
		}) => {
			if (withdrawsExcess ?? false) {
				return own !== true;
			}

			// Out of an account of the user's own, an unwrap into the wallet is a send.
			if (unwrapsToWallet ?? false) {
				return kind === 'receive';
			}

			// Received into another account of the user's, out of somebody else's.
			if (unwrapsAll ?? false) {
				return kind === 'receive';
			}

			if (
				(kind !== 'closeTokenAccount' && kind !== 'unwrap') ||
				ownAccount !== false ||
				(counterparty !== userAddress && own !== true)
			) {
				return false;
			}

			return isNullish(returned) || isNullish(rentExemptMinimum) || returned > rentExemptMinimum;
		}
	);

/**
 * The tokens the transaction actually trades, read from its legs.
 *
 * `undefined` in the set stands for native SOL. SOL makes the set only through a transfer, a wrap
 * or an unwrap: an SPL send that opens the recipient an account also moves SOL, but that SOL is
 * rent, and counting it would turn every such send into a swap.
 */
const tradedTokens = (instructions: SolInstructionSummary[]): Set<SplTokenAddress | undefined> =>
	flattenInstructions(instructions).reduce<Set<SplTokenAddress | undefined>>(
		(acc, { kind, tokenAddress, unwrapsToWallet }) => {
			if (['send', 'receive'].includes(kind)) {
				acc.add(tokenAddress);
			}

			// Wrapped SOL an unwrap pays into the wallet arrives there as SOL itself.
			if (unwrapsToWallet) {
				acc.add(undefined);
			}

			if (['wrap', 'unwrap'].includes(kind)) {
				acc.add(undefined);
			}

			return acc;
		},
		new Set()
	);

/**
 * The tokens that enter or leave through a route, wrap included, since wrapping is how SOL enters
 * one.
 *
 * A transaction can move an asset outside its routes too: a protocol tip in SOL beside an
 * ORCA-for-USDC swap. Both are outs, but only one of them is the trade, and the route is what
 * tells them apart. Only a swap is a route here: the lines of an instruction the wallet could not
 * read hang under it whatever they do, and a tip paid by one of those is still no trade.
 */
const routeTradedTokens = (
	instructions: SolInstructionSummary[]
): Set<SplTokenAddress | undefined> =>
	instructions.reduce<Set<SplTokenAddress | undefined>>((acc, instruction) => {
		const { kind, children = [] } = instruction;

		// A wrap counts wherever it sits, under the instruction that made it or on its own.
		if (kind === 'wrap' || children.some(({ kind: line }) => line === 'wrap')) {
			acc.add(undefined);
		}

		if (!isSolSwapRoute(instruction)) {
			return acc;
		}

		routeLegs(children)
			.filter((child) => ['send', 'receive'].includes(child.kind))
			.forEach(({ tokenAddress, unwrapsToWallet }) => {
				acc.add(tokenAddress);

				// A leg unwrapped into the wallet trades the SOL it arrives as.
				if (unwrapsToWallet) {
					acc.add(undefined);
				}
			});

		return acc;
	}, new Set());

const largest = (changes: SolNetBalanceChange[]): SolNetBalanceChange | undefined =>
	changes.reduce<SolNetBalanceChange | undefined>(
		(acc, change) =>
			isNullish(acc) || absBigInt(change.delta) > absBigInt(acc.delta) ? change : acc,
		undefined
	);

const counterpartyOf = ({
	instructions,
	kind,
	tokenAddress
}: {
	instructions: SolInstructionSummary[];
	kind: 'send' | 'receive';
	tokenAddress?: SplTokenAddress;
}): string | undefined =>
	flattenInstructions(instructions).find(
		(view) =>
			view.kind === kind &&
			// Wrapped SOL unwrapped into the wallet arrives there as SOL itself, so its line is the one
			// a receive of SOL names the sender from.
			(view.tokenAddress === tokenAddress ||
				(kind === 'receive' && isNullish(tokenAddress) && (view.unwrapsToWallet ?? false))) &&
			nonNullish(view.counterparty) &&
			view.own !== true
	)?.counterparty;

/**
 * One transaction reduced to the line the activity list shows.
 *
 * The kind comes from the legs and the magnitudes from the net: the legs say whether SOL was
 * traded or merely spent as rent, the net says how much actually moved once every internal hop
 * cancelled out. Three swaps of one pair net into a single swap; the accounts opened and closed
 * around them stay visible in the instruction list, not here.
 */
export const deriveSolTransactionSummary = ({
	netChanges,
	instructions,
	userAddress
}: {
	netChanges: SolNetBalanceChange[];
	instructions: SolInstructionSummary[];
	userAddress: OptionSolAddress;
}): SolTransactionSummary => {
	const traded = tradedTokens(instructions);

	// Rent leaves the wallet address but is not traded, and the balance the chain reports cannot
	// tell the two apart. A swap of 0.001 SOL that opens an account on the way spends 0.00310888
	// of it, and stating that as the amount traded overstates the trade by the rent every time.
	//
	// The account is still the user's and closing it hands the rent back, so what it costs the
	// transaction is stated as a fee of its own, beside this line rather than inside it. The
	// balance changes keep the figure the chain reports: this is what the transaction did, not
	// what the address holds.
	const rent = solAtaFee({ instructions, userAddress });

	const considered = netChanges
		.filter((change) => !isSolNetBalanceChangeSol(change) || traded.has(undefined))
		.map((change) =>
			isSolNetBalanceChangeSol(change) && rent !== ZERO
				? { ...change, delta: change.delta + rent }
				: change
		);

	const outs = considered.filter(({ delta }) => delta < ZERO);
	const ins = considered.filter(({ delta }) => delta > ZERO);

	if (outs.length === 1 && ins.length === 0) {
		const [spent] = outs;

		return {
			kind: 'send',
			spent,
			counterparty: counterpartyOf({ instructions, kind: 'send', tokenAddress: spent.tokenAddress })
		};
	}

	if (ins.length === 1 && outs.length === 0) {
		const [received] = ins;

		return {
			kind: 'receive',
			received,
			counterparty: counterpartyOf({
				instructions,
				kind: 'receive',
				tokenAddress: received.tokenAddress
			})
		};
	}

	// A transfer to an account of the user's own nets to nothing, which would otherwise read as a
	// transaction that did nothing at all. The legs are what tell the two apart, and they are only
	// worth walking once the net has already come out empty.
	if (outs.length === 0 && ins.length === 0) {
		const ownTransfer = flattenInstructions(instructions).find(
			({ kind, counterparty, own }) => kind === 'send' && (own ?? false) && nonNullish(counterparty)
		);

		if (nonNullish(ownTransfer)) {
			return {
				kind: 'self',
				...(nonNullish(ownTransfer.amount) && {
					spent: {
						delta: -ownTransfer.amount,
						...(nonNullish(ownTransfer.tokenAddress) && { tokenAddress: ownTransfer.tokenAddress }),
						...(nonNullish(ownTransfer.decimals) && { decimals: ownTransfer.decimals })
					}
				}),
				...(nonNullish(ownTransfer.counterparty) && { counterparty: ownTransfer.counterparty })
			};
		}
	}

	if (outs.length > 0 && ins.length > 0) {
		const routeTraded = routeTradedTokens(instructions);

		const pick = (changes: SolNetBalanceChange[]): SolNetBalanceChange | undefined => {
			const inRoute = changes.filter(({ tokenAddress }) => routeTraded.has(tokenAddress));

			return largest(inRoute.length > 0 ? inRoute : changes);
		};

		return { kind: 'swap', spent: pick(outs), received: pick(ins) };
	}

	return { kind: 'other' };
};

/**
 * One transaction summary as the sentence that names it.
 *
 * A swap says its pair, because in a day of swaps that is the only thing telling one row from
 * another. Everything else is a word. No figures anywhere but the self-transfer, whose net is zero
 * by definition: the amount column beside the sentence carries them, and saying them twice reads
 * as two movements.
 *
 * The symbols and the formatting come from the caller, since what a mint is called depends on the
 * view asking: a list numbers its unnamed mints against the others beside them.
 */
export const formatSolTransactionSummary = ({
	summary: { kind, spent, received },
	i18n,
	symbolOf,
	amountOf
}: {
	summary: SolTransactionSummary;
	i18n: I18n;
	symbolOf: (tokenAddress: string | undefined) => string;
	amountOf: (change: SolNetBalanceChange) => string;
}): string => {
	if (kind === 'send') {
		return i18n.send.text.send;
	}

	if (kind === 'receive') {
		return i18n.receive.text.receive;
	}

	// The asset never left the wallet, so the amount column shows the zero it netted to and the
	// sentence is the only place the figure that moved can appear.
	if (kind === 'self') {
		return nonNullish(spent)
			? replacePlaceholders(i18n.transaction.text.summary_self, {
					$amount: amountOf(spent),
					$symbol: symbolOf(spent.tokenAddress)
				})
			: i18n.transaction.text.kind_other;
	}

	// The pair, without the figures: the amount column beside the sentence already carries them,
	// and one row of a swap shows one of the two anyway.
	if (kind === 'swap') {
		return nonNullish(spent) && nonNullish(received)
			? replacePlaceholders(i18n.transaction.text.summary_swap, {
					$spent_symbol: symbolOf(spent.tokenAddress),
					$received_symbol: symbolOf(received.tokenAddress)
				})
			: i18n.swap.text.swap;
	}

	return i18n.transaction.text.kind_other;
};

/**
 * The sentence for the Solana leg of a ckSOL conversion, which names the conversion instead of the
 * send or receive it is: SOL from the minter's main address, which pays out every conversion to
 * SOL, and SOL to the user's own deposit address, which takes in every conversion from SOL.
 *
 * Undefined for any other transaction, and while the addresses are not loaded.
 */
export const formatSolCkSolConversion = ({
	summary: { kind, spent, received, counterparty },
	networkId,
	minterAddress,
	depositAddress,
	i18n
}: {
	summary: SolTransactionSummary;
	networkId: NetworkId | undefined;
	minterAddress?: SolAddress;
	depositAddress?: SolAddress;
	i18n: I18n;
}): string | undefined => {
	// ckSOL converts mainnet SOL only, while the same addresses exist on every cluster.
	if (networkId !== SOLANA_MAINNET_NETWORK_ID || isNullish(counterparty)) {
		return undefined;
	}

	const $ckToken = SOLANA_TOKEN.twinTokenSymbol;

	if (
		kind === 'receive' &&
		nonNullish(received) &&
		isSolNetBalanceChangeSol(received) &&
		counterparty === minterAddress
	) {
		return replacePlaceholders(i18n.transaction.label.ck_token_converted, { $ckToken });
	}

	if (
		kind === 'send' &&
		nonNullish(spent) &&
		isSolNetBalanceChangeSol(spent) &&
		counterparty === depositAddress
	) {
		return replacePlaceholders(i18n.transaction.label.converted_to_ck_token, { $ckToken });
	}

	return undefined;
};

/**
 * One instruction summary as a sentence with an optional detail, composed here so the component
 * stays a renderer. The children of a route are the caller's to indent, not this function's.
 */
export const formatSolInstructionSummary = ({
	instruction: {
		kind,
		amount: value,
		tokenAddress,
		mintUnread,
		decimals,
		counterparty,
		own,
		rent,
		returned,
		wrapped,
		ownAccount,
		program,
		via,
		viaName,
		children,
		unwrapsAll,
		withdrawsExcess
	},
	i18n,
	symbolOf,
	decimalsOf,
	userAddress
}: {
	instruction: SolInstructionSummary;
	i18n: I18n;
	symbolOf: (tokenAddress: SplTokenAddress | undefined) => string;
	// Absent when nothing gives the mint's decimals, which a token with none must not be read as.
	decimalsOf: (tokenAddress: SplTokenAddress | undefined) => number | undefined;
	userAddress: OptionSolAddress;
}): { text: string; detail?: string; trailing?: string } => {
	// A token transfer whose mint nobody read has no decimals to ask for.
	const scale = decimals ?? ((mintUnread ?? false) ? undefined : decimalsOf(tokenAddress));

	const amount = (raw: bigint): string =>
		formatToken({
			value: raw < ZERO ? -raw : raw,
			unitName: scale ?? 0,
			displayDecimals: scale ?? 0
		});

	// A token amount and what it is counted in. Without decimals to scale by, the figure stays in the
	// units the instruction states it in and says so, rather than posing as an amount of the token,
	// and still names the mint wherever one is known: two unlisted mints would otherwise read alike.
	const statedAmount = (raw: bigint): { $amount: string; $symbol: string } =>
		isNullish(scale)
			? {
					$amount: `${raw < ZERO ? -raw : raw}`,
					$symbol: nonNullish(tokenAddress)
						? `${i18n.wallet_connect.text.token_units} · ${symbolOf(tokenAddress)}`
						: i18n.wallet_connect.text.token_units
				}
			: { $amount: amount(raw), $symbol: symbolOf(tokenAddress) };

	const ownDetail = own === true ? i18n.transaction.text.instruction_own_account : undefined;

	// The pool a leg of a routed swap goes through, by the name it publishes or else by its address:
	// the label the review's notice about programs OISY cannot read gives the same program.
	const viaTrailing = nonNullish(via)
		? replacePlaceholders(i18n.transaction.text.instruction_via, {
				$program: viaName ?? shortenWithMiddleEllipsis({ text: via })
			})
		: undefined;

	if (kind === 'send' && nonNullish(value) && nonNullish(counterparty)) {
		return {
			text: replacePlaceholders(i18n.transaction.text.instruction_send, statedAmount(value)),
			...(nonNullish(ownDetail) && { detail: ownDetail }),
			...(nonNullish(viaTrailing) && { trailing: viaTrailing })
		};
	}

	if (kind === 'receive' && nonNullish(value) && nonNullish(counterparty)) {
		return {
			text: replacePlaceholders(i18n.transaction.text.instruction_receive, statedAmount(value)),
			...(nonNullish(ownDetail) && { detail: ownDetail }),
			...(nonNullish(viaTrailing) && { trailing: viaTrailing })
		};
	}

	// An unwrap of everything its account wraps, where nobody read how much that is: the line still
	// says what leaves the account and for whom. It leaves the account open, unlike the close that
	// unwraps.
	if (
		(kind === 'send' || kind === 'receive') &&
		isNullish(value) &&
		(unwrapsAll ?? false) &&
		nonNullish(counterparty)
	) {
		return {
			text: replacePlaceholders(
				kind === 'send'
					? i18n.transaction.text.instruction_unwrap_all_to
					: i18n.transaction.text.instruction_unwrap_all_from,
				{ $symbol: symbolOf(tokenAddress) }
			),
			...(nonNullish(ownDetail) && { detail: ownDetail }),
			...(nonNullish(viaTrailing) && { trailing: viaTrailing })
		};
	}

	// The excess lamports a token account pays the wallet, which no instruction states the amount of:
	// the line still says that SOL arrives, and from which account, rather than that a program was
	// called.
	if (
		kind === 'receive' &&
		isNullish(value) &&
		(withdrawsExcess ?? false) &&
		nonNullish(counterparty)
	) {
		return {
			text: i18n.transaction.text.instruction_receive_excess_from,
			...(nonNullish(ownDetail) && { detail: ownDetail }),
			...(nonNullish(viaTrailing) && { trailing: viaTrailing })
		};
	}

	if (kind === 'wrap' && nonNullish(value)) {
		return {
			text: replacePlaceholders(i18n.transaction.text.instruction_wrap, {
				$amount: formatToken({ value, unitName: 9, displayDecimals: 9 })
			})
		};
	}

	// Closing hands the account's whole balance to the destination it names, which for a wrapped
	// SOL account is the rent plus the SOL that was wrapped. Saying "rent" for that understates it
	// by whatever was wrapped - and saying "to your wallet" for a close that names somebody else
	// states the one thing about it that matters wrongly, so the line says "to" and the address is
	// rendered beside it.
	// The wallet, and not any account the user owns, on the same test the cost figure applies:
	// lamports paid into another token account of theirs sit under its rent reserve rather than in
	// a balance they can spend, so saying they came back would be saying the wrong thing.
	const returnedHome = isNullish(counterparty) || counterparty === userAddress;

	// Returned when the account was the user's: what arrives is theirs coming back. Sent when it
	// was not, which is the only way such a close reaches the list at all - money they did not
	// have rather than a refund, and saying it "returned" would claim they had paid it.
	const arrival = ownAccount === false;

	const returnedDetail = nonNullish(returned)
		? replacePlaceholders(
				returnedHome
					? arrival
						? i18n.transaction.text.instruction_sent
						: i18n.transaction.text.instruction_returned
					: i18n.transaction.text.instruction_returned_to,
				{
					$amount: formatToken({
						value: returned,
						unitName: SOLANA_DEFAULT_DECIMALS,
						displayDecimals: SOLANA_DEFAULT_DECIMALS
					})
				}
			)
		: returnedHome
			? arrival
				? i18n.transaction.text.instruction_balance_sent
				: i18n.transaction.text.instruction_balance_returned
			: i18n.transaction.text.instruction_balance_returned_to;

	// Unwrapping is what a close does with the SOL inside a wrapped SOL account. One holding none
	// is only being closed, and the label says so; an amount nobody read leaves it as an unwrap,
	// which is the reading that does not understate.
	if (kind === 'unwrap') {
		return {
			text: replacePlaceholders(
				wrapped === ZERO
					? i18n.transaction.text.instruction_close_account_for
					: i18n.transaction.text.instruction_unwrap,
				{ $symbol: symbolOf(tokenAddress) }
			),
			detail: returnedDetail
		};
	}

	if (kind === 'createTokenAccount') {
		return {
			text: replacePlaceholders(i18n.transaction.text.instruction_create_account, {
				$symbol: symbolOf(tokenAddress)
			}),
			...(nonNullish(rent) && {
				detail: replacePlaceholders(i18n.transaction.text.instruction_rent, {
					$amount: formatToken({ value: rent, unitName: 9, displayDecimals: 9 })
				})
			})
		};
	}

	// Read like the opening of a token account, with the program in place of the token: it is what
	// names the account, whose own address nobody recognises. The program is rendered after the
	// sentence, so the rent follows it rather than the sentence.
	if (kind === 'createAccount' && nonNullish(rent)) {
		return {
			text: i18n.transaction.text.instruction_create_program_account,
			trailing: replacePlaceholders(i18n.transaction.text.instruction_rent, {
				$amount: formatToken({
					value: rent,
					unitName: SOLANA_DEFAULT_DECIMALS,
					displayDecimals: SOLANA_DEFAULT_DECIMALS
				})
			})
		};
	}

	// Read like the close of a token account, with the program in place of the token, after which it
	// is rendered. Only a close whose every lamport reached the wallet becomes this line, but nothing
	// says who funded the account, so what arrives is said to be sent, not returned.
	if (kind === 'closeAccount' && nonNullish(returned)) {
		return {
			text: i18n.transaction.text.instruction_close_program_account,
			trailing: replacePlaceholders(i18n.transaction.text.instruction_sent, {
				$amount: formatToken({
					value: returned,
					unitName: SOLANA_DEFAULT_DECIMALS,
					displayDecimals: SOLANA_DEFAULT_DECIMALS
				})
			})
		};
	}

	// The mint names the account the line is about, the way the opening line already does. It is
	// left out when nobody read it: `symbolOf` answers an unknown mint with the native symbol,
	// which would name a token account after SOL.
	if (kind === 'closeTokenAccount') {
		return {
			text: nonNullish(tokenAddress)
				? replacePlaceholders(i18n.transaction.text.instruction_close_account_for, {
						$symbol: symbolOf(tokenAddress)
					})
				: i18n.transaction.text.instruction_close_account,
			detail: returnedDetail
		};
	}

	// What the spender may spend, which is the whole of what an approval grants: a one-unit approval
	// and an unlimited one name the same spender. The largest amount a token account can hold is how
	// applications ask for an unlimited one, whatever the token's decimals. Without a mint the line
	// cannot say which token, and without the decimals it cannot say how much, so it names the
	// spender alone: an unchecked approval states no decimals, and a transaction that only approves
	// moves no balance that would give them.
	if (kind === 'approve' && nonNullish(counterparty)) {
		if (nonNullish(tokenAddress) && value === SPL_TOKEN_MAX_AMOUNT) {
			return {
				text: replacePlaceholders(i18n.transaction.text.instruction_approve_unlimited, {
					$symbol: symbolOf(tokenAddress)
				})
			};
		}

		if (isNullish(value) || isNullish(tokenAddress) || isNullish(scale)) {
			return { text: i18n.transaction.text.instruction_approve };
		}

		return {
			text: replacePlaceholders(i18n.transaction.text.instruction_approve_amount, {
				$amount: amount(value),
				$symbol: symbolOf(tokenAddress)
			})
		};
	}

	if (kind === 'revoke') {
		return { text: i18n.transaction.text.instruction_revoke };
	}

	if (kind === 'setAuthority') {
		return {
			text: i18n.transaction.text.instruction_set_authority
		};
	}

	if ((kind === 'burn' || kind === 'mint') && nonNullish(value)) {
		return {
			text: replacePlaceholders(
				kind === 'burn'
					? i18n.transaction.text.instruction_burn
					: i18n.transaction.text.instruction_mint,
				statedAmount(value)
			)
		};
	}

	if (kind === 'freeze' || kind === 'thaw') {
		return {
			text:
				kind === 'freeze'
					? i18n.transaction.text.instruction_freeze
					: i18n.transaction.text.instruction_thaw
		};
	}

	// The heading over the lines of an instruction the wallet could not read. It is called a swap
	// only when it is one, and otherwise says what the line of such an instruction always says,
	// with what it did beneath it.
	if (kind === 'route') {
		return {
			text: isSolSwapRoute({ kind, children })
				? i18n.transaction.text.instruction_route
				: nonNullish(program)
					? i18n.transaction.text.instruction_unknown_via
					: i18n.transaction.text.instruction_unknown
		};
	}

	// The heading over the lines of a token batch, with the program it runs in beside it.
	if (kind === 'batch') {
		return { text: i18n.transaction.text.instruction_batch_via };
	}

	// Says only that the wallet could not read it. The program beside it is the whole of what is
	// known, so the line names that program rather than guessing at what the call does.
	if (kind === 'unknown') {
		return {
			text: nonNullish(program)
				? i18n.transaction.text.instruction_unknown_via
				: i18n.transaction.text.instruction_unknown
		};
	}

	return { text: i18n.transaction.text.summary_other };
};
