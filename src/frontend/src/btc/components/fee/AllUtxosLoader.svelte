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
	import { filterLockedUtxos, pickLargestUtxos } from '$btc/utils/btc-utxos.utils';
	import { BTC_SEND_VIA_BACKEND_ENABLED } from '$env/btc.env';
	import {
		BITCOIN_CANISTER_IDS,
		IC_CKBTC_MINTER_CANISTER_ID
	} from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
	import { getUtxosQuery } from '$icp/api/bitcoin.api';
	import { getPendingTransactionUtxoOutpoints } from '$icp/utils/btc.utils';
	import { authIdentity } from '$lib/derived/auth.derived';
	import type { NetworkId } from '$lib/types/network';
	import { mapNetworkIdToBitcoinNetwork } from '$lib/utils/network.utils';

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
			id === readId && (isNullish(reservedKey) || reservedKey === key);

		// Kept page by page, so an address with many UTXOs never has all of them in memory at once.
		let largestUtxos: BitcoinDid.utxo[] = [];
		let page: Uint8Array | undefined;

		do {
			const { utxos, next_page } = await getUtxosQuery({
				identity,
				address,
				network,
				bitcoinCanisterId: BITCOIN_CANISTER_IDS[IC_CKBTC_MINTER_CANISTER_ID],
				minConfirmations: CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS,
				page
			});

			if (!canFillStore()) {
				return;
			}

			largestUtxos = pickLargestUtxos({
				utxos: [...largestUtxos, ...filterLockedUtxos({ utxos, pendingUtxoOutpoints })],
				limit: BTC_LOADED_UTXOS_MAX
			});
			page = fromNullable(next_page);
		} while (nonNullish(page));

		allUtxosStore.setAllUtxos({ allUtxos: largestUtxos, reservedOutpointsKey: key });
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
			// and a failed reload of the pending transactions changes nothing.
			const listReservedKey = $allUtxosStore?.reservedOutpointsKey;

			if (
				nonNullish($allUtxosStore?.allUtxos) &&
				(reservedKey === null || isNullish(listReservedKey) || reservedKey === listReservedKey)
			) {
				return;
			}

			loadAllUtxos();
		});
	});
</script>

{@render children()}
