<script lang="ts">
	import { fromNullable, isNullish, nonNullish } from '@dfinity/utils';
	import type { BitcoinDid } from '@icp-sdk/canisters/ckbtc';
	import { onDestroy, type Snippet, untrack } from 'svelte';
	import {
		BTC_LOADED_UTXOS_MAX,
		CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS
	} from '$btc/constants/btc.constants';
	import { allUtxosStore } from '$btc/stores/all-utxos.store';
	import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
	import {
		filterLockedUtxos,
		isUtxosPageRefusedError,
		pickLargestUtxos
	} from '$btc/utils/btc-utxos.utils';
	import { BTC_SEND_VIA_BACKEND_ENABLED } from '$env/btc.env';
	import {
		BITCOIN_CANISTER_IDS,
		IC_CKBTC_MINTER_CANISTER_ID
	} from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
	import { getUtxosQuery } from '$icp/api/bitcoin.api';
	import { getPendingTransactionUtxoOutpoints } from '$icp/utils/btc.utils';
	import { WALLET_TIMER_INTERVAL_MILLIS } from '$lib/constants/app.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import type { NetworkId } from '$lib/types/network';
	import { mapNetworkIdToBitcoinNetwork } from '$lib/utils/network.utils';
	import { randomWait } from '$lib/utils/time.utils';

	interface Props {
		source?: string;
		networkId?: NetworkId;
		children: Snippet;
	}

	let { source, networkId, children }: Props = $props();

	const outpointsKey = (outpoints: string[]): string => outpoints.toSorted().join(',');

	// The UTXOs the pending transactions of `source` reserve, as a key that changes only when they
	// do: `undefined` until `BtcPendingSentTransactionsLoader`, which every flow mounts around this
	// one, has loaded them, and `null` if it failed to.
	const reservedKey = $derived.by(() => {
		if (isNullish(source)) {
			return undefined;
		}

		const pendingTransactions = $btcPendingSentTransactionsStore[source];

		if (isNullish(pendingTransactions)) {
			return undefined;
		}

		if (isNullish(pendingTransactions.data)) {
			return null;
		}

		return outpointsKey(getPendingTransactionUtxoOutpoints(source) ?? []);
	});

	// A read goes on only while it can still fill the store: it is the newest read of a loader that
	// was not destroyed, and the UTXOs it leaves out are still the reserved ones. It checks after every
	// page and stops there if not, so a read started before the reservations changed, or before a
	// remount or a closed flow, never replaces the list after it, nor reads pages it cannot use.
	let readId = 0;

	onDestroy(() => {
		readId++;
	});

	const loadAllUtxos = async () => {
		if (isNullish(networkId) || isNullish(source)) {
			return;
		}

		const network = mapNetworkIdToBitcoinNetwork(networkId);

		if (isNullish(network)) {
			return;
		}

		// Every page from one address and identity, even if the props change while the pages load.
		const address = source;
		const identity = $authIdentity;
		const id = ++readId;

		// Left out before the largest are kept, as in `btc_get_spendable_utxos`, so reserved UTXOs never
		// take the place of free ones. If the pending transactions failed to load, none is left out:
		// a send stops on that error anyway.
		const pendingUtxoOutpoints = getPendingTransactionUtxoOutpoints(address) ?? [];
		const key = outpointsKey(pendingUtxoOutpoints);

		const canFillStore = (): boolean =>
			id === readId &&
			source === address &&
			nonNullish(networkId) &&
			mapNetworkIdToBitcoinNetwork(networkId) === network &&
			(isNullish(reservedKey) || reservedKey === key);

		// A page that fails to load is read again, after a wait that doubles with each failure up to the
		// wallet's refresh interval, for as long as the read can still fill the store. A read that gave
		// up would leave the list as it was until the reservations change again, so an output a send no
		// longer reserves would not be offered.
		const readPage = async ({
			page,
			maxWaitMs = 2_000
		}: {
			page: Uint8Array | undefined;
			maxWaitMs?: number;
		}): Promise<BitcoinDid.get_utxos_response | undefined> => {
			try {
				return await getUtxosQuery({
					identity,
					address,
					network,
					bitcoinCanisterId: BITCOIN_CANISTER_IDS[IC_CKBTC_MINTER_CANISTER_ID],
					minConfirmations: CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS,
					page
				});
			} catch (err: unknown) {
				await randomWait({ min: maxWaitMs / 2, max: maxWaitMs });

				if (!canFillStore()) {
					return undefined;
				}

				// A page token the canister refuses for good cannot be read again: the read starts over
				// from the first page, as a new read, without the UTXOs kept so far.
				if (nonNullish(page) && isUtxosPageRefusedError(err)) {
					await loadAllUtxos();
					return undefined;
				}

				return await readPage({
					page,
					maxWaitMs: Math.min(2 * maxWaitMs, WALLET_TIMER_INTERVAL_MILLIS)
				});
			}
		};

		// Kept page by page, so an address with many UTXOs never has all of them in memory at once.
		let largestUtxos: BitcoinDid.utxo[] = [];
		let nextPage: Uint8Array | undefined;

		do {
			const response = await readPage({ page: nextPage });

			if (isNullish(response) || !canFillStore()) {
				return;
			}

			largestUtxos = pickLargestUtxos({
				utxos: [
					...largestUtxos,
					...filterLockedUtxos({ utxos: response.utxos, pendingUtxoOutpoints })
				],
				limit: BTC_LOADED_UTXOS_MAX
			});
			nextPage = fromNullable(response.next_page);
		} while (nonNullish(nextPage));

		allUtxosStore.setAllUtxos({ allUtxos: largestUtxos, reservedOutpointsKey: key, address });
	};

	$effect(() => {
		[source, networkId, reservedKey];

		// With the flag on, `BtcPendingSentTransactionsLoader`, which every flow mounts around this
		// one, fills the store from the same backend call as the pending transactions.
		if (BTC_SEND_VIA_BACKEND_ENABLED) {
			return;
		}

		untrack(() => {
			if (reservedKey === undefined) {
				return;
			}

			// A list is read again only if its key, kept with it in the store, says it was read while
			// other UTXOs were reserved: one released (a send that expired) is offered again, and one
			// reserved since does not take the place of a free one. That holds for a loader mounted again
			// over a list it read before, as the swap flow does. A list filled another way is left as is,
			// and a failed reload of the pending transactions changes nothing. A list read for another
			// address, as the swap flow keeps when its source token changes, is read again.
			const listReservedKey = $allUtxosStore?.reservedOutpointsKey;
			const listAddress = $allUtxosStore?.address;

			if (
				nonNullish($allUtxosStore?.allUtxos) &&
				(isNullish(listAddress) || listAddress === source) &&
				(reservedKey === null || isNullish(listReservedKey) || reservedKey === listReservedKey)
			) {
				return;
			}

			loadAllUtxos();
		});
	});
</script>

{@render children()}
