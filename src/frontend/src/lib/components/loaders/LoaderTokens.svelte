<script lang="ts">
	import { isNullish, nonNullish, queryAndUpdate } from '@dfinity/utils';
	import { onMount, untrack } from 'svelte';
	import type { CustomToken } from '$declarations/backend/backend.did';
	import { processCustomTokens as processErc1155CustomTokens } from '$eth/services/erc1155.services';
	import {
		loadDefaultErc20Tokens,
		processCustomTokens as processErc20CustomTokens
	} from '$eth/services/erc20.services';
	import {
		loadDefaultErc4626Tokens,
		processCustomTokens as processErc4626CustomTokens
	} from '$eth/services/erc4626.services';
	import { processCustomTokens as processErc721CustomTokens } from '$eth/services/erc721.services';
	import {
		loadDefaultExtTokens,
		processCustomTokens as processExtCustomTokens
	} from '$icp/services/ext.services';
	import {
		loadDefaultIcPunksTokens,
		processCustomTokens as processIcPunksCustomTokens
	} from '$icp/services/icpunks.services';
	import {
		loadDefaultIcrcTokens,
		processCustomTokens as processIcrcCustomTokens
	} from '$icp/services/icrc.services';
	import {
		loadDefaultIcrc7Tokens,
		processCustomTokens as processIcrc7CustomTokens
	} from '$icp/services/icrc7.services';
	import LoaderCollections from '$lib/components/loaders/LoaderCollections.svelte';
	import LoaderNfts from '$lib/components/loaders/LoaderNfts.svelte';
	import { TRACK_COUNT_IC_LOADING_ICRC_CANISTER_ERROR } from '$lib/constants/analytics.constants';
	import { LOCAL } from '$lib/constants/app.constants';
	import {
		ethAddress,
		solAddressDevnet,
		solAddressLocal,
		solAddressMainnet
	} from '$lib/derived/address.derived';
	import { authIdentity } from '$lib/derived/auth.derived';
	import {
		networkEthereumEnabled,
		networkEvmMainnetEnabled,
		networkEvmTestnetEnabled,
		networkSepoliaEnabled,
		networkSolanaDevnetEnabled,
		networkSolanaLocalEnabled,
		networkSolanaMainnetEnabled
	} from '$lib/derived/networks.derived';
	import { testnetsEnabled } from '$lib/derived/testnets.derived';
	import { trackEvent } from '$lib/services/analytics.services';
	import {
		acceptCustomTokensRefresh,
		isCustomTokensRefreshSuperseded,
		startCustomTokensRefresh
	} from '$lib/services/custom-tokens-refresh.services';
	import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
	import { backendCustomTokens } from '$lib/stores/backend-custom-tokens.store';
	import { i18n } from '$lib/stores/i18n.store';
	import { toastsError } from '$lib/stores/toasts.store';
	import type { LoadCustomTokenParams } from '$lib/types/custom-token';
	import { mapIcErrorMetadata } from '$lib/utils/error.utils';
	import {
		loadDefaultSplTokens,
		processCustomTokens as processSplCustomTokens
	} from '$sol/services/spl.services';

	// IC default tokens have no reactive guards, they load once when the component mounts (no tracked dependencies).
	onMount(() => {
		loadDefaultIcrcTokens();
		loadDefaultExtTokens();
		loadDefaultIcPunksTokens();
		loadDefaultIcrc7Tokens();
	});

	let loadErc = $derived(
		nonNullish($ethAddress) &&
			($networkEthereumEnabled ||
				$networkEvmMainnetEnabled ||
				($testnetsEnabled && ($networkSepoliaEnabled || $networkEvmTestnetEnabled)))
	);

	$effect(() => {
		if (loadErc) {
			untrack(loadDefaultErc20Tokens);
			untrack(loadDefaultErc4626Tokens);
		}
	});

	let loadSplMainnet = $derived(nonNullish($solAddressMainnet) && $networkSolanaMainnetEnabled);
	let loadSplDevnet = $derived(
		$testnetsEnabled && nonNullish($solAddressDevnet) && $networkSolanaDevnetEnabled
	);
	let loadSplLocal = $derived(
		$testnetsEnabled && LOCAL && nonNullish($solAddressLocal) && $networkSolanaLocalEnabled
	);
	let loadSpl = $derived(loadSplMainnet || loadSplDevnet || loadSplLocal);

	$effect(() => {
		if (loadSpl) {
			untrack(loadDefaultSplTokens);
		}
	});

	// =====================================================================
	// Custom token loading — single backend fetch, distributed to loaders
	// =====================================================================
	// Previously each loader independently called `list_custom_tokens` via
	// `queryAndUpdate`, producing up to 16 concurrent backend calls (8 loaders
	// × query + update). Since `list_custom_tokens` was moved to an update
	// call, these became slow and error-prone.
	//
	// Now we fetch once and fan the result out to per-standard processors.

	let loadParams = $state<LoadCustomTokenParams | undefined>();

	// Guards against stale callbacks from a previous identity's in-flight `queryAndUpdate`.
	// When identity changes the effect re-runs and bumps the counter; lingering `onLoad`/`onUpdateError`
	// callbacks from the old request see a mismatched generation and bail out.
	let fetchGeneration = 0;

	const loadFetchedTokens = async () => {
		const identity = $authIdentity;
		const generation = ++fetchGeneration;

		// The refresh of the certified request, the only one whose failure reaches `onUpdateError`.
		let backendRefresh: number | undefined;

		await queryAndUpdate<{ tokens: CustomToken[]; refresh: number }>({
			// Each answer is a refresh of its own, numbered with the refreshes after a save: the backend
			// answer outranks the cached one, and a save that starts later outranks both.
			request: async ({ certified }) => {
				const refresh = startCustomTokensRefresh();

				if (certified) {
					backendRefresh = refresh;
				}

				const tokens = await loadNetworkCustomTokens({
					certified,
					identity,
					useCache: true,
					refresh
				});

				return { tokens, refresh };
			},
			onLoad: ({ response: { tokens, refresh }, certified }) => {
				if (generation !== fetchGeneration || !acceptCustomTokensRefresh(refresh)) {
					return;
				}

				// A cached answer sets the rows too, so they stand until the backend answers. Set
				// here rather than where the cache is read: `queryAndUpdate` skips a cached answer
				// once the fresh request has settled, and the service publishes the fresh rows only
				// as it settles, so a cached answer cannot replace them.
				backendCustomTokens.set(tokens);

				loadParams = { tokens, certified, identity, refresh };
			},
			onUpdateError: ({ error: err }) => {
				if (generation !== fetchGeneration || isCustomTokensRefreshSuperseded(backendRefresh)) {
					return;
				}

				toastsError({
					msg: { text: $i18n.init.error.load_token_list }
				});

				trackEvent({
					name: TRACK_COUNT_IC_LOADING_ICRC_CANISTER_ERROR,
					metadata: mapIcErrorMetadata(err)
				});
			},
			identity
		});
	};

	const processFetchedIcTokens = async () => {
		if (isNullish(loadParams)) {
			return;
		}

		await Promise.allSettled([
			processIcrcCustomTokens(loadParams),
			processExtCustomTokens(loadParams),
			processIcPunksCustomTokens(loadParams),
			processIcrc7CustomTokens(loadParams)
		]);
	};

	const processFetchedEthTokens = async () => {
		if (isNullish(loadParams) || !loadErc) {
			return;
		}

		await Promise.allSettled([
			processErc20CustomTokens(loadParams),
			processErc721CustomTokens(loadParams),
			processErc1155CustomTokens(loadParams),
			processErc4626CustomTokens(loadParams)
		]);
	};

	const processFetchedSolTokens = async () => {
		if (isNullish(loadParams) || !loadSpl) {
			return;
		}

		await Promise.allSettled([processSplCustomTokens(loadParams)]);
	};

	// Single queryAndUpdate pipeline — re-runs only when identity changes.
	$effect(() => {
		[$authIdentity];

		untrack(loadFetchedTokens);
	});

	$effect(() => {
		[loadParams];

		untrack(processFetchedIcTokens);
	});

	$effect(() => {
		[loadParams, loadErc];

		untrack(processFetchedEthTokens);
	});

	$effect(() => {
		[loadParams, loadSpl];

		untrack(processFetchedSolTokens);
	});
</script>

<LoaderCollections />

<LoaderNfts />
