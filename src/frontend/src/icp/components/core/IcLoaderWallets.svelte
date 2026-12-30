<script lang="ts">
	import { tokensWithRecoveredIndexCanister } from '$icp/derived/ic-transactions-status.derived';
	import { loadLedgerNamedIndexes } from '$icp/services/icrc-ledger-index.services';
	import { icTransactionsWarningStore } from '$icp/stores/ic-transactions-warning.store';
	import { initWalletWorker } from '$icp/utils/wallet.utils';
	import WalletWorkers from '$lib/components/core/WalletWorkers.svelte';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { enabledIcTokens } from '$lib/derived/tokens.derived';

	// A dismissed warning covers one outage, not the session: a token whose Index canister answers
	// again is forgotten, so a later failure is surfaced afresh.
	//
	// Here rather than in either page that raises the warning, because a token can recover while
	// neither is mounted - and rather than at module scope, because the store chain reaches
	// SvelteKit's `page`, whose subscribe needs a component context.
	// Asked as the tokens load, so the answer is there before a send of the token needs it.
	$effect(() => {
		loadLedgerNamedIndexes({ tokens: $enabledIcTokens, identity: $authIdentity });
	});

	$effect(() => {
		icTransactionsWarningStore.forget(
			$tokensWithRecoveredIndexCanister.map(({ ledgerCanisterId }) => ledgerCanisterId)
		);
	});
</script>

<WalletWorkers {initWalletWorker} tokens={$enabledIcTokens} />
