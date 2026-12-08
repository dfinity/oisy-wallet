import { USER_TRANSACTIONS_LOAD_FROM_BACKEND_ENABLED } from '$env/user-transactions.env';
import { SOL_WALLET_TIMER_INTERVAL_MILLIS } from '$lib/constants/app.constants';
import { SchedulerTimer, type Scheduler, type SchedulerJobData } from '$lib/schedulers/scheduler';
import { retryWithDelay } from '$lib/services/rest.services';
import type { NullishIdentity } from '$lib/types/identity';
import type {
	PostMessageCommon,
	PostMessageDataRequestSol,
	PostMessageDataResponseError
} from '$lib/types/post-message';
import { consoleError } from '$lib/utils/console.utils';
import { SOLANA_HEAD_CHECK_MAX_PAGES_PER_TICK } from '$sol/constants/sol.constants';
import { loadSolNetworkBalances } from '$sol/services/sol-balances.services';
import {
	mapSolSourcesToTokens,
	resolveSolSignatures
} from '$sol/services/sol-resolve-signatures.services';
import { getSolSignatures, mergeSignatureSources } from '$sol/services/sol-signatures.services';
import { waitForSolTransactionMints } from '$sol/services/sol-transactions.services';
import { saveSolFinalizedTransactions } from '$sol/services/sol-user-transactions.services';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import type { SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type { GetSolSignaturesParams, SolSignaturesCursor } from '$sol/types/sol-api';
import type { SolNetworkBalances } from '$sol/types/sol-balance';
import type { SolPostMessageDataResponseWallet } from '$sol/types/sol-post-message';
import type {
	SolResolvedTransaction,
	SolSignature,
	SolSignatureWithSources,
	SolTransactionUi,
	SolUnreadableTransaction
} from '$sol/types/sol-transaction';
import type { SplScaledUiAmountRead, SplTokenAddress } from '$sol/types/spl';
import { solTransactionTokenAddresses } from '$sol/utils/sol-transaction-summary.utils';
import { solBackendTokenId } from '$sol/utils/user-transactions.utils';
import { assertNonNullish, isNullish, jsonReplacer, nonNullish } from '@dfinity/utils';
import { get } from 'svelte/store';

interface LoadSolWalletParams {
	address: SolAddress;
	network: SolanaNetworkType;
	tokens: PostMessageDataRequestSol['tokens'];
}

interface SolWalletStore {
	balances: SolNetworkBalances | undefined;
	// Whether a message with the history has been posted. The balances posted on their own leave every
	// transaction list unset, so the first head check that succeeds posts, even when it brings nothing
	// new.
	historyPosted: boolean;
	// The newest slot the head check has resolved, and the signatures it has resolved at that slot and
	// at the slot each catch-up walk ends on. Only a signature above that slot, or in it and not
	// resolved yet, is new, unless a catch-up walk that began below it returns it: anything older
	// belongs to the pagers, which keep their own cursors. A walk also returns the slot it ends on, so
	// the signatures resolved there are kept while it runs. No other signature needs remembering, and
	// a long session does not pile them up. It is never inferred from what the UI store holds.
	newestSlot: SolSignature['slot'] | undefined;
	signatures: Map<SolSignature['signature'], SolSignature['slot']>;
	// The walks from the head down to what was held that ran out of pages, oldest first. Each resumes
	// on the next tick, so a burst bigger than a tick's pages is never skipped.
	catchUp: SolWalletCatchUp[];
}

interface SolWalletCatchUp {
	cursor: SolSignaturesCursor;
	// The newest slot held when the walk began. The walk ends on the page that passes it, and
	// everything it returned above it is new, whatever the head check has resolved since.
	newestSlot: SolSignature['slot'];
	// The head cursor the walk began from. A head that has not moved since, such as a crowded slot
	// that keeps answering an empty page with the same cut, is the same burst: it must not queue a
	// second walk that would replay the first one's pages.
	anchor: string;
}

const cursorKey = ({ before, exhausted, pending }: SolSignaturesCursor): string =>
	JSON.stringify([
		Object.entries(before)
			.map(([source, entry]) => `${source}:${entry?.signature ?? ''}`)
			.sort(),
		[...exhausted].sort(),
		pending.map(({ signature }) => signature).sort()
	]);

interface SolWalletHead {
	// Every new signature the head check collected, including those that derive to no record.
	signatures: SolSignatureWithSources[];
	transactions: SolResolvedTransaction[];
	// Held like the others once committed: the RPC gives the same answer on every tick.
	unreadable: SolUnreadableTransaction[];
	catchUp: SolWalletCatchUp[];
}

const initialStore = (): SolWalletStore => ({
	balances: undefined,
	historyPosted: false,
	newestSlot: undefined,
	signatures: new Map(),
	catchUp: []
});

// A walk from the head has returned every signature above the cut of its last page: the newest of
// the oldest signatures of the sources still paging. Once that cut is at or below a slot, the walk
// has passed it, even while its cursor still holds that slot back or its page is empty. The slot
// itself was returned whole before the walk began, so nothing of it is new either.
const passesSlot = ({
	cursor,
	slot
}: {
	cursor: SolSignaturesCursor;
	slot: SolSignature['slot'];
}): boolean => {
	const cut = Object.values(cursor.before).reduce<SolSignature['slot'] | undefined>(
		(acc, before) =>
			isNullish(before) ? acc : isNullish(acc) || before.slot > acc ? before.slot : acc,
		undefined
	);

	return nonNullish(cut) && cut <= slot;
};

// Continues the oldest walk until it passes the slot it started from or its history ends, then the
// next one, until the pages run out. Only the signatures above that slot are returned: anything
// older belongs to the pagers.
const resumeHead = async ({
	walks,
	pages,
	...params
}: Pick<GetSolSignaturesParams, 'address' | 'network' | 'tokensList'> & {
	walks: SolWalletCatchUp[];
	pages: number;
}): Promise<Pick<SolWalletHead, 'signatures' | 'catchUp'>> => {
	const [walk, ...rest] = walks;

	if (isNullish(walk) || pages <= 0) {
		return { signatures: [], catchUp: walks };
	}

	const { signatures, cursor } = await getSolSignatures({ ...params, cursor: walk.cursor });

	const next = await resumeHead({
		...params,
		walks:
			isNullish(cursor) || passesSlot({ cursor, slot: walk.newestSlot })
				? rest
				: [{ ...walk, cursor }, ...rest],
		pages: pages - 1
	});

	return {
		signatures: [...signatures.filter(({ slot }) => slot >= walk.newestSlot), ...next.signatures],
		catchUp: next.catchUp
	};
};

const dataKey = ({
	address: { data: address },
	solanaNetwork,
	tokens
}: PostMessageDataRequestSol): string =>
	JSON.stringify([
		solanaNetwork,
		address,
		tokens.map(({ address: tokenAddress, owner }) => `${tokenAddress}:${owner}`).sort()
	]);

const scaledUiAmountConfigs = ({ scaledUiAmounts }: SolNetworkBalances): string =>
	JSON.stringify(Object.entries(scaledUiAmounts ?? {}).map(([mint, read]) => [mint, read?.config]));

const amountsEqual = ({
	current = {},
	next = {}
}: {
	current?: Partial<Record<SplTokenAddress, bigint>>;
	next?: Partial<Record<SplTokenAddress, bigint>>;
}): boolean =>
	Object.keys(current).length === Object.keys(next).length &&
	Object.entries(current).every(([mint, amount]) => next[mint] === amount);

const balancesEqual = ({
	current,
	next
}: {
	current: SolNetworkBalances;
	next: SolNetworkBalances;
}): boolean =>
	current.sol === next.sol &&
	amountsEqual({ current: current.spl, next: next.spl }) &&
	// The UI states a scaled balance from its raw amount, which can change while the scaled one, rounded
	// down, stays the same.
	amountsEqual({ current: current.rawAmounts, next: next.rawAmounts }) &&
	// A new multiplier can be scheduled while every balance stays the same, and the UI converts what
	// the user types with it. The UI may also hold an intervening read that this worker has never
	// seen, so a newer slot must reach it even when the worker's configuration is unchanged.
	scaledUiAmountConfigs(current) === scaledUiAmountConfigs(next) &&
	Object.entries(current.scaledUiAmounts ?? {}).every(
		([mint, read]) => read?.slot === next.scaledUiAmounts?.[mint]?.slot
	);

/**
 * What this worker read about the mints `transactions` mention, taken from one of its stores. The
 * stores are its own, so the UI holds what they read only once it is posted.
 */
const readForRecords = <T>({
	transactions,
	read
}: {
	transactions: SolResolvedTransaction[];
	read: Partial<Record<SplTokenAddress, T>>;
}): Partial<Record<SplTokenAddress, T>> =>
	transactions
		.flatMap(({ transaction }) => solTransactionTokenAddresses(transaction))
		.reduce<Partial<Record<SplTokenAddress, T>>>((acc, mint) => {
			const entry = read[mint];

			if (entry !== undefined) {
				acc[mint] = entry;
			}

			return acc;
		}, {});

/**
 * The scaled UI amounts this worker's store holds, each with the slot it was read at, which the
 * UI's store needs to keep the latest read of each mint.
 */
const scaledUiAmountReads = (
	network: SolanaNetworkType
): Partial<Record<SplTokenAddress, SplScaledUiAmountRead>> =>
	Object.entries(get(splScaledUiAmountStore)[network] ?? {}).reduce<
		Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>
	>((acc, [mint, config]) => {
		const slot = splScaledUiAmountStore.slotOf({ network, address: mint });

		if (config !== undefined && nonNullish(slot)) {
			acc[mint] = { config, slot };
		}

		return acc;
	}, {});

/**
 * Syncs every balance and the newest history of one Solana network: the wallet and the associated
 * token account of each enabled SPL token. Each tick posts at most one message, with the balances and
 * the records it has not posted yet, each tagged with the sources whose history returned it.
 */
export class SolWalletScheduler implements Scheduler<PostMessageDataRequestSol> {
	#ref: PostMessageCommon['ref'] | undefined;
	#dataKey: string | undefined;

	private timer = new SchedulerTimer('syncSolWalletStatus');

	private store: SolWalletStore = initialStore();

	stop() {
		this.timer.stop();
	}

	// What the store holds is only valid for the address and token list it was built from.
	private setData(data: PostMessageDataRequestSol | undefined): { changed: boolean } {
		const key = nonNullish(data) ? dataKey(data) : undefined;
		const changed = key !== this.#dataKey;

		if (changed) {
			this.store = initialStore();
		}

		this.#dataKey = key;
		this.#ref = data?.solanaNetwork;

		return { changed };
	}

	async start(data: PostMessageDataRequestSol | undefined) {
		const previousKey = this.#dataKey;

		const { changed } = this.setData(data);

		// `SchedulerTimer.start` returns early while its timer runs, and that timer keeps the data it
		// was started with. Started again for another address or token list, it would go on syncing the
		// old one, so it is stopped first.
		if (changed && nonNullish(previousKey)) {
			this.timer.stop();
		}

		await this.timer.start<PostMessageDataRequestSol>({
			interval: SOL_WALLET_TIMER_INTERVAL_MILLIS,
			job: this.syncWallet,
			data
		});
	}

	async trigger(data: PostMessageDataRequestSol | undefined) {
		this.setData(data);

		await this.timer.trigger<PostMessageDataRequestSol>({
			job: this.syncWallet,
			data
		});
	}

	// The head check: the merged pager from its newest page down to the newest slot this scheduler
	// already holds, and only what is newer than that. When nothing is, a tick costs one signature
	// lookup per source. More than a page of new signatures is paged through, within a bound per
	// tick: the rest is resumed on the next ticks, before anything newer.
	private loadHead = async ({
		address,
		network,
		tokens
	}: LoadSolWalletParams): Promise<SolWalletHead> => {
		const params = { address, network, tokensList: tokens };

		const { newestSlot, signatures: known, catchUp } = this.store;

		const { signatures: head, cursor } = await getSolSignatures(params);

		const anchor = nonNullish(cursor) ? cursorKey(cursor) : undefined;

		const startsWalk =
			nonNullish(cursor) &&
			nonNullish(anchor) &&
			nonNullish(newestSlot) &&
			!passesSlot({ cursor, slot: newestSlot }) &&
			!catchUp.some((walk) => walk.anchor === anchor);

		// With nothing held yet, the first page is all the head check loads: older history belongs to
		// the pagers.
		const resumed = isNullish(newestSlot)
			? { signatures: [], catchUp: [] }
			: await resumeHead({
					...params,
					// Walks left from earlier ticks go first, so that a steady flow of new signatures
					// cannot hold them back.
					walks: [...catchUp, ...(startsWalk ? [{ cursor, newestSlot, anchor }] : [])],
					pages: SOLANA_HEAD_CHECK_MAX_PAGES_PER_TICK - 1
				});

		// Two walks can return the same signature when one reaches a slot whose signatures the
		// other's cursor still holds back. Each returns it tagged with the sources it saw, and the
		// tags decide which tokens receive the record, so they are merged, never replaced.
		const newSignatures = [
			...mergeSignatureSources(
				[
					...head.filter(({ slot }) => isNullish(newestSlot) || slot >= newestSlot),
					...resumed.signatures
				].filter(({ signature }) => !known.has(signature))
			).values()
		];

		if (newSignatures.length === 0) {
			return { signatures: [], transactions: [], unreadable: [], catchUp: resumed.catchUp };
		}

		const { transactions, unreadable } = await resolveSolSignatures({
			address,
			network,
			tokens,
			signatures: newSignatures,
			known: new Set(known.keys())
		});

		return { signatures: newSignatures, catchUp: resumed.catchUp, transactions, unreadable };
	};

	// The backend cache stays per token: each token's records under its own key, one save per token.
	private saveFinalizedTransactions = async ({
		identity,
		address,
		network,
		tokens,
		transactions
	}: LoadSolWalletParams & {
		identity: NullishIdentity;
		transactions: SolResolvedTransaction[];
	}) => {
		const sourceTokens = await mapSolSourcesToTokens({ address, tokens });

		const transactionsByToken = transactions.reduce((acc, { transaction, sources }) => {
			new Set(sources.map((source) => sourceTokens.get(source))).forEach((mint) => {
				if (mint !== undefined) {
					acc.set(mint, [...(acc.get(mint) ?? []), transaction]);
				}
			});

			return acc;
		}, new Map<SplTokenAddress | null, SolTransactionUi[]>());

		await Promise.all(
			[...transactionsByToken.entries()].map(([mint, tokenTransactions]) =>
				saveSolFinalizedTransactions({
					identity,
					tokenId: solBackendTokenId({ network, tokenAddress: mint ?? undefined }),
					transactions: tokenTransactions
				})
			)
		);
	};

	private loadAndSyncWalletData = async ({
		identity,
		data
	}: Required<SchedulerJobData<PostMessageDataRequestSol>>) => {
		const {
			address: { data: address },
			solanaNetwork: network,
			tokens
		} = data;

		const params: LoadSolWalletParams = { address, network, tokens };

		const [balancesResult, headResult] = await Promise.allSettled([
			loadSolNetworkBalances(params),
			this.loadHead(params)
		]);

		// Without the balances there is nothing worth showing: the tick fails, is retried, and in the
		// end reports a sync error.
		if (balancesResult.status === 'rejected') {
			throw balancesResult.reason;
		}

		const { value: balances } = balancesResult;

		// The history only feeds the transaction lists, and a single transaction the network will not
		// return fails it for as long as it stays in the newest page. Rather than hold back every
		// balance of the network that long, the balances are posted on their own and the history is
		// asked for again on the next tick, not retried within this one.
		if (headResult.status === 'rejected') {
			consoleError('Loading the newest Solana history failed:', headResult.reason);

			this.syncBalances(balances);

			return;
		}

		const { value: head } = headResult;

		// Committed only once both loads succeeded: a retry after a failure must see the same
		// signatures as new again.
		const { hasChanges } = this.syncWalletData({ balances, head });

		if (!hasChanges) {
			return;
		}

		if (USER_TRANSACTIONS_LOAD_FROM_BACKEND_ENABLED && head.transactions.length > 0) {
			this.saveFinalizedTransactions({
				identity,
				...params,
				transactions: head.transactions
			}).catch((err) => consoleError('Background save of finalized SOL transactions failed:', err));
		}

		// Resolving the records returns before the read of a mint the stores hold is done, and what that
		// read brings goes out with the records that asked for it.
		await waitForSolTransactionMints({
			tokenAddresses: head.transactions.flatMap(({ transaction }) =>
				solTransactionTokenAddresses(transaction)
			),
			network
		});

		const transactionsScaledUiAmounts = readForRecords({
			transactions: head.transactions,
			read: scaledUiAmountReads(network)
		});

		const transactionsTokenMetadata = readForRecords({
			transactions: head.transactions,
			read: get(splTokenMetadataStore)[network] ?? {}
		});

		this.postMessageWallet({
			wallet: {
				balances,
				newTransactions: JSON.stringify(head.transactions, jsonReplacer),
				...(Object.keys(transactionsScaledUiAmounts).length > 0 && { transactionsScaledUiAmounts }),
				...(Object.keys(transactionsTokenMetadata).length > 0 && { transactionsTokenMetadata }),
				...(head.unreadable.length > 0 && { unreadableTransactions: head.unreadable })
			}
		});
	};

	private syncWallet = async ({ identity, data }: SchedulerJobData<PostMessageDataRequestSol>) => {
		assertNonNullish(data, 'No data provided to get Solana balance.');

		try {
			await retryWithDelay({
				request: async () => await this.loadAndSyncWalletData({ identity, data }),
				maxRetries: 10
			});
		} catch (error: unknown) {
			// Mirror the listener-side UI reset; otherwise the next sync only emits deltas and the UI stays empty.
			this.store = initialStore();
			this.postMessageWalletError({ error });
		}
	};

	private hasNewBalances = (balances: SolNetworkBalances): boolean =>
		isNullish(this.store.balances) ||
		!balancesEqual({ current: this.store.balances, next: balances });

	// Commits the balances alone: what the head check holds stays as it was, so the next tick sees
	// the same signatures as new.
	private syncBalances = (balances: SolNetworkBalances) => {
		const newBalances = this.hasNewBalances(balances);

		this.store = { ...this.store, balances };

		if (!newBalances) {
			return;
		}

		this.postMessageWallet({
			wallet: {
				balances,
				newTransactions: JSON.stringify([]),
				transactionsUnavailable: true
			}
		});
	};

	private syncWalletData = ({
		balances,
		head: { signatures, transactions, unreadable, catchUp }
	}: {
		balances: SolNetworkBalances;
		head: SolWalletHead;
	}): { hasChanges: boolean } => {
		const newBalances = this.hasNewBalances(balances);

		const { historyPosted } = this.store;

		const newestSlot = signatures.reduce<SolSignature['slot'] | undefined>(
			(acc, { slot }) => (isNullish(acc) || slot > acc ? slot : acc),
			this.store.newestSlot
		);

		// The only slots a later page can still return a signature it has resolved from.
		const keptSlots = new Set([newestSlot, ...catchUp.map(({ newestSlot: slot }) => slot)]);

		this.store = {
			balances,
			historyPosted: true,
			newestSlot,
			signatures: new Map(
				[
					...this.store.signatures,
					...signatures.map(({ signature, slot }) => [signature, slot] as const)
				].filter(([, slot]) => keptSlots.has(slot))
			),
			catchUp
		};

		return {
			hasChanges: newBalances || !historyPosted || transactions.length > 0 || unreadable.length > 0
		};
	};

	private postMessageWallet(data: SolPostMessageDataResponseWallet) {
		if (isNullish(this.#ref)) {
			return;
		}

		this.timer.postMsg<SolPostMessageDataResponseWallet>({
			ref: this.#ref,
			msg: 'syncSolWallet',
			data
		});
	}

	protected postMessageWalletError({ error }: { error: unknown }) {
		if (isNullish(this.#ref)) {
			return;
		}

		this.timer.postMsg<PostMessageDataResponseError>({
			ref: this.#ref,
			msg: 'syncSolWalletError',
			data: {
				error
			}
		});
	}
}
