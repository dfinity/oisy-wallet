<script lang="ts">
	import { fromNullable, isNullish, nonNullish } from '@dfinity/utils';
	import type { BitcoinDid } from '@icp-sdk/canisters/ckbtc';
	import { type Snippet, untrack } from 'svelte';
	import {
		BTC_LOADED_UTXOS_MAX,
		CONFIRMED_BTC_TRANSACTION_MIN_CONFIRMATIONS
	} from '$btc/constants/btc.constants';
	import { allUtxosStore } from '$btc/stores/all-utxos.store';
	import { pickLargestUtxos } from '$btc/utils/btc-utxos.utils';
	import { BTC_SEND_VIA_BACKEND_ENABLED } from '$env/btc.env';
	import {
		BITCOIN_CANISTER_IDS,
		IC_CKBTC_MINTER_CANISTER_ID
	} from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
	import { getUtxosQuery } from '$icp/api/bitcoin.api';
	import { authIdentity } from '$lib/derived/auth.derived';
	import type { NetworkId } from '$lib/types/network';
	import { mapNetworkIdToBitcoinNetwork } from '$lib/utils/network.utils';

	interface Props {
		source?: string;
		networkId?: NetworkId;
		children: Snippet;
	}

	let { source, networkId, children }: Props = $props();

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

			largestUtxos = pickLargestUtxos({
				utxos: [...largestUtxos, ...utxos],
				limit: BTC_LOADED_UTXOS_MAX
			});
			page = fromNullable(next_page);
		} while (nonNullish(page));

		allUtxosStore.setAllUtxos({ allUtxos: largestUtxos });
	};

	$effect(() => {
		[source, networkId];

		// With the flag on, `BtcPendingSentTransactionsLoader`, which every flow mounts around this
		// one, fills the store from the same backend call as the pending transactions.
		if (BTC_SEND_VIA_BACKEND_ENABLED) {
			return;
		}

		untrack(() => nonNullish(source) && isNullish($allUtxosStore?.allUtxos) && loadAllUtxos());
	});
</script>

{@render children()}
