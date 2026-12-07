<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { onDestroy, type Snippet, untrack } from 'svelte';
	import { loadBtcPendingSentTransactions } from '$btc/services/btc-pending-sent-transactions.services';
	import { btcPendingSentTransactionsStore } from '$btc/stores/btc-pending-sent-transactions.store';
	import { WALLET_TIMER_INTERVAL_MILLIS } from '$lib/constants/app.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import type { NetworkId } from '$lib/types/network';
	import { consoleError } from '$lib/utils/console.utils';
	import { randomWait } from '$lib/utils/time.utils';

	interface Props {
		source?: string;
		networkId?: NetworkId;
		children: Snippet;
	}

	let { source, networkId, children }: Props = $props();

	// A load refused for the backend's rate limit is no answer (see `loadBtcPendingSentTransactions`),
	// so it is tried again, after a wait that doubles with each refusal up to the wallet's refresh
	// interval, for as long as it is the newest load of a loader that was not destroyed. Each call goes
	// on with the backend's read of the address, so an address with more UTXOs than one call reads
	// loads too.
	let loadId = 0;

	onDestroy(() => {
		loadId++;
	});

	const load = async ({
		id,
		address,
		maxWaitMs = 2_000
	}: {
		id: number;
		address: string;
		maxWaitMs?: number;
	}): Promise<void> => {
		const { rateLimited } = await loadBtcPendingSentTransactions({
			identity: $authIdentity,
			networkId,
			address
		});

		if (rateLimited !== true || id !== loadId) {
			return;
		}

		await randomWait({ min: maxWaitMs / 2, max: maxWaitMs });

		if (id !== loadId) {
			return;
		}

		await load({
			id,
			address,
			maxWaitMs: Math.min(2 * maxWaitMs, WALLET_TIMER_INTERVAL_MILLIS)
		});
	};

	$effect(() => {
		[networkId, source];

		untrack(() => {
			const id = ++loadId;

			if (nonNullish(source) && isNullish($btcPendingSentTransactionsStore[source])) {
				load({ id, address: source }).catch(consoleError);
			}
		});
	});
</script>

{@render children()}
