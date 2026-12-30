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

	// Starting a worker can take seconds. The workers are therefore managed one call at a time, so
	// that a worker whose token changed while it was starting is destroyed, by `loadWorker` or by the
	// next call's clean-up, before the worker of the new token starts.
	let manageWorkersQueue: Promise<unknown> = Promise.resolve();

	// Set first on destroy: a call still queued, or a worker still starting, then starts nothing that
	// no component would destroy.
	let destroyed = false;

	const manageWorkers = async () => {
		if (destroyed) {
			return;
		}

		cleanWorkers({ workers, tokens });

		await Promise.allSettled(
			tokens.map(
				async (token) =>
					await loadWorker({
						workers,
						token,
						initWalletWorker,
						isCurrent: () => !destroyed && tokens.some(({ id }) => id === token.id)
					})
			)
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
		destroyed = true;

		workers.forEach((worker) => worker.destroy());
		workers.clear();
	});

	const triggerTimer = () => workers.forEach((worker) => worker.trigger());

	const debounceTriggerTimer = debounce(triggerTimer, 1000);
</script>

<svelte:window onoisyTriggerWallet={debounceTriggerTimer} />
