import { BTC_BALANCE_MIN_CONFIRMATIONS } from '$btc/constants/btc.constants';
import type { BtcAddress } from '$btc/types/address';
import {
	btcWalletBalanceEquals,
	type BtcTransactionUi,
	type BtcWalletBalance
} from '$btc/types/btc';
import type { BtcPostMessageDataResponseWallet } from '$btc/types/btc-post-message';
import { mapBtcTransaction } from '$btc/utils/btc-transactions.utils';
import type { PendingTransaction } from '$declarations/backend/backend.did';
import { BTC_EXTENSION_FEATURE_FLAG_ENABLED, BTC_SEND_VIA_BACKEND_ENABLED } from '$env/btc.env';
import { BITCOIN_CANISTER_IDS } from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import { getBalanceQuery } from '$icp/api/bitcoin.api';
import { getBtcWalletBalance } from '$icp/utils/btc.utils';
import {
	getBtcBalance as getBtcBalanceFromBackend,
	getPendingBtcTransactions
} from '$lib/api/backend.api';
import { getBtcBalance } from '$lib/api/signer.api';
import { insufficientAllowanceOf } from '$lib/canisters/signer.errors';
import { FAILURE_THRESHOLD, WALLET_TIMER_INTERVAL_MILLIS } from '$lib/constants/app.constants';
import { btcAddressData } from '$lib/rest/blockchain.rest';
import { btcLatestBlockHeight } from '$lib/rest/blockstream.rest';
import { SchedulerTimer, type Scheduler, type SchedulerJobData } from '$lib/schedulers/scheduler';
import { createQueryAndUpdateWithWarmup } from '$lib/services/query.services';
import type { OptionCanisterIdText } from '$lib/types/canister';
import type {
	PostMessageCommon,
	PostMessageDataRequestBtc,
	PostMessageDataResponseError
} from '$lib/types/post-message';
import type { CertifiedData } from '$lib/types/store';
import { consoleError } from '$lib/utils/console.utils';
import { extractIIDelegationChain } from '$lib/utils/delegation.utils';
import {
	mapCkBtcBitcoinNetworkToBackendBitcoinNetwork,
	mapToSignerBitcoinNetwork
} from '$lib/utils/network.utils';
import {
	assertNonNullish,
	isNullish,
	jsonReplacer,
	nonNullish,
	type QueryAndUpdateRequestParams
} from '@dfinity/utils';
import type { BitcoinNetwork } from '@icp-sdk/canisters/ckbtc';
import type { Identity } from '@icp-sdk/core/agent';

interface LoadBtcWalletParams extends QueryAndUpdateRequestParams {
	bitcoinNetwork: BitcoinNetwork;
	btcAddress: BtcAddress;
	shouldFetchTransactions?: boolean;
	minterCanisterId?: OptionCanisterIdText;
}
interface BtcWalletStore {
	balance: CertifiedData<BtcWalletBalance | null> | undefined;
	balanceUnverified?: boolean;
	transactions: Record<string, CertifiedData<BtcTransactionUi>>;
	latestBitcoinBlockHeight?: number;
	// The last successful fetch of the pending sends; `undefined` until one succeeds. Reused when a
	// later fetch fails, so a transient backend error does not make reserved funds look spendable.
	pendingTransactions?: CertifiedData<PendingTransaction>[];
}

interface BtcWalletData {
	balance: CertifiedData<BtcWalletBalance | null>;
	// The certified read was refused for its allowance, so the balance comes from a query instead.
	balanceUnverified: boolean;
	newTransactions: CertifiedData<BtcTransactionUi>[];
	latestBitcoinBlockHeight?: number;
}

const emptyBtcWalletStore = (): BtcWalletStore => ({
	balance: undefined,
	balanceUnverified: undefined,
	transactions: {},
	latestBitcoinBlockHeight: undefined,
	pendingTransactions: undefined
});

export class BtcWalletScheduler implements Scheduler<PostMessageDataRequestBtc> {
	private _queryAndUpdateWithWarmup?: ReturnType<typeof createQueryAndUpdateWithWarmup>;

	private get queryAndUpdateWithWarmup() {
		if (isNullish(this._queryAndUpdateWithWarmup)) {
			this._queryAndUpdateWithWarmup = createQueryAndUpdateWithWarmup();
		}

		return this._queryAndUpdateWithWarmup;
	}

	private ref: PostMessageCommon['ref'] | undefined;

	private timer = new SchedulerTimer('syncBtcWalletStatus');

	private failedSyncCounter = 0;

	// A fetch of the pending sends is owed. Set by a trigger and consumed just before a fetch
	// starts, so a trigger the timer drops while a sync is in flight is honoured by the next one.
	private forcePendingTransactions = false;

	private store: BtcWalletStore = emptyBtcWalletStore();

	stop() {
		this.timer.stop();
	}

	protected setRef(data: PostMessageDataRequestBtc | undefined) {
		const newRef = data?.btcAddress.data;

		// A scheduler re-keyed to another address must not filter or merge against the previous
		// address's state (mirrors sol-wallet.scheduler.ts).
		if (this.ref !== newRef) {
			this.store = emptyBtcWalletStore();
		}

		this.ref = newRef;
	}

	async start(data: PostMessageDataRequestBtc | undefined) {
		this.setRef(data);

		await this.timer.start<PostMessageDataRequestBtc>({
			interval: WALLET_TIMER_INTERVAL_MILLIS,
			job: this.syncWallet,
			data
		});
	}

	async trigger(data: PostMessageDataRequestBtc | undefined) {
		this.setRef(data);

		// A trigger follows a user action (e.g. a broadcast send), which is when new UTXOs get reserved.
		this.forcePendingTransactions = true;

		await this.timer.trigger<PostMessageDataRequestBtc>({
			job: this.syncWallet,
			data
		});
	}

	private async loadBtcPendingTransactionsData({
		identity,
		bitcoinNetwork
	}: {
		identity: Identity;
		bitcoinNetwork: BitcoinNetwork;
	}): Promise<CertifiedData<PendingTransaction>[] | null> {
		try {
			const pendingTransactions = await getPendingBtcTransactions({
				identity,
				network: mapCkBtcBitcoinNetworkToBackendBitcoinNetwork(bitcoinNetwork),
				iiDelegationChain: extractIIDelegationChain(identity)
			});

			return pendingTransactions.response.map((transaction) => ({
				data: transaction,
				certified: false
			}));
		} catch (error) {
			consoleError('Error fetching pending BTC transactions:', error);
			return null;
		}
	}

	private async loadBtcTransactionsData({ btcAddress }: { btcAddress: BtcAddress }): Promise<{
		newTransactions: CertifiedData<BtcTransactionUi>[];
		providerTransactions: CertifiedData<BtcTransactionUi>[];
		latestBitcoinBlockHeight: number;
	}> {
		try {
			const { txs: fetchedTransactions } = await btcAddressData({ btcAddress });

			const latestBitcoinBlockHeight = await btcLatestBlockHeight();

			// Check if the block height has changed since last sync
			const blockHeightChanged = this.store.latestBitcoinBlockHeight !== latestBitcoinBlockHeight;

			const providerTransactions = fetchedTransactions.map((transaction) => ({
				data: mapBtcTransaction({ transaction, btcAddress, latestBitcoinBlockHeight }),
				certified: false
			}));

			// Only include transactions when they are not in store or block height has changed
			const newTransactions = providerTransactions.filter(({ data: { id } }) => {
				// Include transactions that are NOT already in the store
				if (isNullish(this.store.transactions[`${id}`])) {
					return true;
				}

				// If the block height has changed, include the transaction (confirmations may have changed)
				return blockHeightChanged;
			});

			return {
				newTransactions,
				providerTransactions,
				latestBitcoinBlockHeight
			};
		} catch (_: unknown) {
			// TODO: Return an error instead of an empty array.
			return {
				newTransactions: [],
				providerTransactions: [],
				latestBitcoinBlockHeight: this.store.latestBitcoinBlockHeight ?? 0
			};
		}
	}

	private loadBtcBalance = async ({
		identity,
		bitcoinNetwork,
		btcAddress,
		minterCanisterId,
		certified = true,
		pendingTransactions = [],
		providerTransactions = []
	}: Omit<LoadBtcWalletParams, 'shouldFetchTransactions'> & {
		pendingTransactions: CertifiedData<PendingTransaction>[];
		providerTransactions?: CertifiedData<BtcTransactionUi>[];
	}): Promise<CertifiedData<BtcWalletBalance | null>> => {
		const bitcoinCanisterId = nonNullish(minterCanisterId)
			? BITCOIN_CANISTER_IDS[minterCanisterId]
			: undefined;

		const queryConfirmedBalance = async (): Promise<BtcWalletBalance['confirmed'] | null> =>
			nonNullish(bitcoinCanisterId)
				? await getBalanceQuery({
						identity,
						network: bitcoinNetwork,
						address: btcAddress,
						bitcoinCanisterId,
						minConfirmations: BTC_BALANCE_MIN_CONFIRMATIONS
					})
				: null;

		let confirmedBalance: BtcWalletBalance['confirmed'] | null;
		let balanceCertified = certified;

		if (!certified) {
			confirmedBalance = await queryConfirmedBalance();
		} else if (BTC_SEND_VIA_BACKEND_ENABLED) {
			// Through the backend, which pays the Bitcoin canister from its own cycles. The backend paid
			// for the Chain Fusion Signer's `btc_caller_balance` too, but against the approval it grants
			// each user for signing, so every poll used up part of what the user could sign.
			confirmedBalance = await getBtcBalanceFromBackend({
				identity,
				network: mapCkBtcBitcoinNetworkToBackendBitcoinNetwork(bitcoinNetwork),
				minConfirmations: BTC_BALANCE_MIN_CONFIRMATIONS,
				iiDelegationChain: nonNullish(identity) ? extractIIDelegationChain(identity) : []
			});
		} else {
			try {
				// Only the OISY allowance pays this read: on a 30-second timer, the user's own cycles would
				// be spent with nothing sent.
				confirmedBalance = await getBtcBalance({
					identity,
					network: mapToSignerBitcoinNetwork({
						network: bitcoinNetwork
					}),
					minConfirmations: BTC_BALANCE_MIN_CONFIRMATIONS,
					withOwnCycles: false
				});
			} catch (err: unknown) {
				if (isNullish(insufficientAllowanceOf(err)) || isNullish(bitcoinCanisterId)) {
					throw err;
				}

				// The OISY allowance can't cover the certified read, so the free query reads the balance,
				// unverified. The sync goes on, so the transactions keep updating and nothing is cleared.
				confirmedBalance = await queryConfirmedBalance();
				balanceCertified = false;
			}
		}

		// If no confirmed balance available, return null
		if (isNullish(confirmedBalance)) {
			return {
				data: null,
				certified: balanceCertified
			};
		}

		// Calculate the structured balance using the provider transactions and pending transactions
		// Extract the actual pending transaction data from the CertifiedData wrapper
		const pendingTransactionData = pendingTransactions.map((certifiedTx) => certifiedTx.data);

		const structuredBalance = getBtcWalletBalance({
			balance: confirmedBalance,
			providerTransactions,
			pendingTransactions: pendingTransactionData
		});

		return {
			data: structuredBalance,
			certified: balanceCertified
		};
	};

	private loadWalletData = async ({
		certified,
		identity,
		bitcoinNetwork,
		btcAddress,
		minterCanisterId,
		shouldFetchTransactions
	}: LoadBtcWalletParams): Promise<BtcWalletData> => {
		// Not gated on `certified`: after the query-only warm-up every sync is update-only, so the
		// certified pass is the only one left to refresh the provider transactions.
		const transactionData = shouldFetchTransactions
			? await this.loadBtcTransactionsData({ btcAddress })
			: {
					newTransactions: [],
					providerTransactions: [],
					latestBitcoinBlockHeight: this.store.latestBitcoinBlockHeight
				};

		// Each fetch of the pending sends costs the backend a Bitcoin canister `get_utxos` call, so
		// only fetch them when they can have changed: until a fetch has succeeded, after a trigger,
		// and while the previous fetch still reported reserved UTXOs (so `locked` is released once
		// the backend prunes the confirmed send).
		const { pendingTransactions: knownPendingTransactions } = this.store;

		const shouldFetchPendingTransactions =
			nonNullish(identity) &&
			BTC_EXTENSION_FEATURE_FLAG_ENABLED &&
			shouldFetchTransactions &&
			(this.forcePendingTransactions ||
				isNullish(knownPendingTransactions) ||
				knownPendingTransactions.length > 0);

		// Consumed before the fetch, so a trigger arriving while it is in flight owes the next sync
		// a fetch rather than being cleared by this one. A failed fetch still owes one.
		if (shouldFetchPendingTransactions) {
			this.forcePendingTransactions = false;
		}

		const pendingTransactions = shouldFetchPendingTransactions
			? await this.loadBtcPendingTransactionsData({
					identity,
					bitcoinNetwork
				})
			: null;

		if (shouldFetchPendingTransactions && isNullish(pendingTransactions)) {
			this.forcePendingTransactions = true;
		}

		// Persisted here rather than with the rest of the sync result: if the balance call below
		// fails, the reservation must not be lost, or the next sync would skip the fetch.
		if (nonNullish(pendingTransactions)) {
			this.store = { ...this.store, pendingTransactions };
		}

		const balance = await this.loadBtcBalance({
			identity,
			bitcoinNetwork,
			certified,
			btcAddress,
			minterCanisterId,
			// A failed fetch falls back to the last known reservations rather than to none, so the
			// balance does not briefly show funds a pending send has already spent.
			pendingTransactions: pendingTransactions ?? knownPendingTransactions ?? [],
			providerTransactions: transactionData.providerTransactions
		});

		return {
			balance,
			balanceUnverified: certified && !balance.certified,
			newTransactions: transactionData.newTransactions,
			latestBitcoinBlockHeight: transactionData.latestBitcoinBlockHeight
		};
	};

	private syncWallet = async ({ identity, data }: SchedulerJobData<PostMessageDataRequestBtc>) => {
		const bitcoinNetwork = data?.bitcoinNetwork;
		assertNonNullish(bitcoinNetwork, 'No BTC network provided to get BTC balance.');

		const btcAddress = data?.btcAddress.data;
		assertNonNullish(btcAddress, 'No BTC address provided to get BTC transactions.');

		await this.queryAndUpdateWithWarmup<BtcWalletData>({
			request: ({ identity: _, certified }) =>
				this.loadWalletData({
					certified,
					identity,
					btcAddress,
					bitcoinNetwork,
					shouldFetchTransactions: data?.shouldFetchTransactions,
					minterCanisterId: data?.minterCanisterId
				}),
			onLoad: ({ certified: _, ...rest }) => {
				this.syncWalletData(rest);
				this.failedSyncCounter = 0;
			},
			identity,
			onUpdateError: ({ error }) => {
				this.failedSyncCounter++;
				if (FAILURE_THRESHOLD <= this.failedSyncCounter) {
					// Mirror the listener-side UI reset; otherwise the next sync only emits deltas and the UI stays empty.
					this.store = emptyBtcWalletStore();
					this.postMessageWalletError({ error });
				}
			}
		});
	};

	private syncWalletData = ({
		response: {
			balance,
			balanceUnverified,
			newTransactions: fetchedTransactions,
			latestBitcoinBlockHeight
		}
	}: {
		response: BtcWalletData;
	}) => {
		const newBalance =
			isNullish(this.store.balance) ||
			// Compare balance data properly using JSON comparison for structured balance
			!btcWalletBalanceEquals({ a: this.store.balance.data, b: balance.data }) ||
			// TODO, align with sol-wallet.scheduler.ts, crash if certified changes
			(!this.store.balance.certified && balance.certified) ||
			this.store.balanceUnverified !== balanceUnverified;

		const newTransactions = fetchedTransactions.length > 0;
		const blockHeightChanged =
			nonNullish(latestBitcoinBlockHeight) &&
			this.store.latestBitcoinBlockHeight !== latestBitcoinBlockHeight;

		this.store = {
			...this.store,
			...(newBalance && { balance, balanceUnverified }),
			...(newTransactions && {
				// Newer rows win: a re-emitted transaction carries the confirmations of the current height.
				transactions: {
					...this.store.transactions,
					...Object.fromEntries(
						fetchedTransactions.map((transaction) => [transaction.data.id, transaction])
					)
				}
			}),
			...(blockHeightChanged && { latestBitcoinBlockHeight })
		};

		if (!newBalance && !newTransactions) {
			return;
		}

		this.postMessageWallet({
			wallet: {
				balance,
				balanceUnverified,
				newTransactions: JSON.stringify(fetchedTransactions, jsonReplacer)
			}
		});
	};

	private postMessageWallet(data: BtcPostMessageDataResponseWallet) {
		if (isNullish(this.ref)) {
			return;
		}

		this.timer.postMsg<BtcPostMessageDataResponseWallet>({
			ref: this.ref,
			msg: 'syncBtcWallet',
			data
		});
	}

	protected postMessageWalletError({ error }: { error: unknown }) {
		if (isNullish(this.ref)) {
			return;
		}

		this.timer.postMsg<PostMessageDataResponseError>({
			ref: this.ref,
			msg: 'syncBtcWalletError',
			data: {
				error
			}
		});
	}
}
