<script lang="ts" module>
	import type { Token, TokenId } from '$lib/types/token';

	type T = Token;
</script>

<script generics="T extends Token = Token" lang="ts">
	import { debounce } from '@dfinity/utils';
	import { onDestroy } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import type { InitWalletWorkerFn, WalletWorker } from '$lib/types/listener';
	import { cleanWorkers, loadWorker } from '$lib/utils/wallet.utils';

	interface Props {
		tokens: T[];
		initWalletWorker: InitWalletWorkerFn<T>;
	}

	let { tokens, initWalletWorker }: Props = $props();

	const workers = new SvelteMap<TokenId, WalletWorker>();

	// A worker is registered only once it has started, which can take seconds. The workers are
	// therefore managed one call at a time, so that a call cleans up only after the workers of the
	// calls before it are registered: a worker whose token changed while it was starting is then
	// destroyed before the new token's worker starts, instead of running next to it.
	let manageWorkersQueue: Promise<unknown> = Promise.resolve();

	const manageWorkers = async () => {
		cleanWorkers({ workers, tokens });

		await Promise.allSettled(
			tokens.map(async (token) => await loadWorker({ workers, token, initWalletWorker }))
		);
	};

	const enqueueManageWorkers = (): Promise<void> => {
		const managed = manageWorkersQueue.then(() => manageWorkers());

		manageWorkersQueue = managed.catch(() => undefined);

		return managed;
	};

	const debounceManageWorkers = debounce(enqueueManageWorkers, 500);

	// TODO: here we debounce the manageWorkers function to avoid multiple calls in a short period
	//  of time due to the several dependencies of enabledIcTokens, that are not strictly only IC tokens.
	//  This is a temporary solution, and we should find a better way to handle this, improving the store.
	$effect(() => {
		// To trigger the manageWorkers function when any of the dependencies change.
		[tokens];
		debounceManageWorkers();
	});

	onDestroy(() => {
		workers.forEach((worker) => worker.destroy());
		workers.clear();
	});

	const triggerTimer = () => workers.forEach((worker) => worker.trigger());

	const debounceTriggerTimer = debounce(triggerTimer, 1000);
</script>

<svelte:window onoisyTriggerWallet={debounceTriggerTimer} />
