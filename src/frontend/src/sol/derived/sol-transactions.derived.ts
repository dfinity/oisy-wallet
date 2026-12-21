import { ZERO } from '$lib/constants/app.constants';
import { tokenWithFallback } from '$lib/derived/token.derived';
import { tokens } from '$lib/derived/tokens.derived';
import type { Token, TokenId } from '$lib/types/token';
import type { AnyTransactionUiWithToken } from '$lib/types/transaction-ui';
import type { KnownDestinations } from '$lib/types/transactions';
import { getKnownDestinations, sortTransactions } from '$lib/utils/transactions.utils';
import { solTransactionsStore } from '$sol/stores/sol-transactions.store';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import { isTokenSpl } from '$sol/utils/spl.utils';
import { isTokenSolanaNative } from '$sol/utils/token.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import { derived, type Readable } from 'svelte/store';

export const solTransactions: Readable<SolTransactionUi[]> = derived(
	[tokenWithFallback, solTransactionsStore],
	([$token, $solTransactionsStore]) =>
		($solTransactionsStore?.[$token.id] ?? [])
			.map(({ data: transaction }) => transaction)
			.sort((transactionA, transactionB) => sortTransactions({ transactionA, transactionB }))
);

export const solTransactionsInitialized: Readable<boolean> = derived(
	[solTransactionsStore, tokenWithFallback],
	([$solTransactionsStore, { id: $tokenId }]) => nonNullish($solTransactionsStore?.[$tokenId])
);

export const solTransactionsNotInitialized: Readable<boolean> = derived(
	[solTransactionsInitialized],
	([$solTransactionsInitialized]) => !$solTransactionsInitialized
);

/**
 * Whether the wallet made the transaction of a record: it paid the fee, and the fee payer is the
 * first signer, so nothing can charge the wallet without its signature.
 *
 * Nothing else in a record can tell. The history holds every transaction that names the wallet or
 * one of its token accounts, and a balance going down does not prove a send either: a token can let
 * its issuer move it out of any holder's account. A transaction the wallet signed while another
 * account paid the fee does not count, which asks for one confirmation too many, never one too few.
 */
const isPaidByWallet = ({ fee }: SolTransactionUi): boolean => nonNullish(fee) && fee > ZERO;

/**
 * Whether a record spent the token of the list that holds it.
 *
 * A record sits in the list of every token whose account the transaction names, and its value is
 * the amount of the token it spent. Counted in the list of that token only, a send counts once, and
 * its amount is read in the decimals of the token it is an amount of.
 */
const spendsToken = ({
	transaction: { summary },
	token
}: {
	transaction: SolTransactionUi;
	token: Token;
}): boolean => {
	const spent = summary?.spent;

	if (isNullish(spent)) {
		return false;
	}

	if (isTokenSolanaNative(token)) {
		return isNullish(spent.tokenAddress);
	}

	return isTokenSpl(token) && spent.tokenAddress === token.address;
};

/**
 * The known destinations of the loaded Solana transactions: the sends the wallet made (see
 * `isPaidByWallet`), each in the list of the token it spent (see `spendsToken`).
 */
export const solKnownDestinations: Readable<KnownDestinations> = derived(
	[solTransactionsStore, tokens],
	([$solTransactionsStore, $tokens]) => {
		const tokenById = new Map($tokens.map((token) => [token.id, token]));

		const mappedTransactions: AnyTransactionUiWithToken[] = [];
		Object.getOwnPropertySymbols($solTransactionsStore ?? {}).forEach((tokenId) => {
			const token = tokenById.get(tokenId as TokenId);

			if (nonNullish(token)) {
				($solTransactionsStore?.[tokenId as TokenId] ?? []).forEach(({ data: transaction }) => {
					if (!isPaidByWallet(transaction) || !spendsToken({ transaction, token })) {
						return;
					}

					const { from, fromOwner, to, toOwner, ...rest } = transaction;

					mappedTransactions.push({
						...rest,
						from: fromOwner ?? from,
						to: toOwner ?? to,
						token
					});
				});
			}
		});

		return getKnownDestinations(mappedTransactions);
	}
);
