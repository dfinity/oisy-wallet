<script lang="ts">
	import type { Snippet } from 'svelte';
	import LoaderEthBalances from '$eth/components/loaders/LoaderEthBalances.svelte';
	import LoaderEthTransactions from '$eth/components/loaders/LoaderEthTransactions.svelte';
	import CkBtcUpdateBalanceListener from '$icp/components/core/CkBtcUpdateBalanceListener.svelte';
	import CkMinterInfoLoader from '$icp/components/loaders/CkMinterInfoLoader.svelte';
	import BalancesIdbSetter from '$lib/components/balances/BalancesIdbSetter.svelte';
	import AllowanceIssueBanner from '$lib/components/core/AllowanceIssueBanner.svelte';
	import MultipleListeners from '$lib/components/core/MultipleListeners.svelte';
	import ExchangeWorker from '$lib/components/exchange/ExchangeWorker.svelte';
	import Guards from '$lib/components/guard/Guards.svelte';
	import Loader from '$lib/components/loaders/Loader.svelte';
	import LoaderActiveUserTransactions from '$lib/components/loaders/LoaderActiveUserTransactions.svelte';
	import LoaderContacts from '$lib/components/loaders/LoaderContacts.svelte';
	import LoaderHarvest from '$lib/components/loaders/LoaderHarvest.svelte';
	import LoaderLiquidium from '$lib/components/loaders/LoaderLiquidium.svelte';
	import LoaderMetamask from '$lib/components/loaders/LoaderMetamask.svelte';
	import LoaderOisyTrade from '$lib/components/loaders/LoaderOisyTrade.svelte';
	import LoaderSwapTokens from '$lib/components/loaders/LoaderSwapTokens.svelte';
	import LoaderTips from '$lib/components/loaders/LoaderTips.svelte';
	import LoaderTokens from '$lib/components/loaders/LoaderTokens.svelte';
	import LoaderUserProfile from '$lib/components/loaders/LoaderUserProfile.svelte';
	import LoaderWallets from '$lib/components/loaders/LoaderWallets.svelte';
	import UserSnapshotWorker from '$lib/components/rewards/UserSnapshotWorker.svelte';
	import SuggestedTokensSaver from '$lib/components/tokens/SuggestedTokensSaver.svelte';
	import TransactionsIdbSetter from '$lib/components/transactions/TransactionsIdbSetter.svelte';
	import WalletConnectListener from '$lib/components/wallet-connect/WalletConnectListener.svelte';
	import { enabledFungibleNetworkTokens } from '$lib/derived/network-tokens.derived';

	interface Props {
		children: Snippet;
	}

	let { children }: Props = $props();
</script>

<LoaderUserProfile>
	<Loader>
		<LoaderTokens />

		<LoaderEthBalances />

		<MultipleListeners tokens={$enabledFungibleNetworkTokens} />

		<CkMinterInfoLoader />

		<LoaderEthTransactions />

		<LoaderWallets />

		<ExchangeWorker />

		<LoaderMetamask />

		<UserSnapshotWorker />

		<LoaderContacts />
		<LoaderTips />

		<LoaderActiveUserTransactions />

		<TransactionsIdbSetter />

		<BalancesIdbSetter />

		<SuggestedTokensSaver />

		<LoaderHarvest />

		<LoaderLiquidium />

		<LoaderOisyTrade />

		<LoaderSwapTokens />

		{@render children()}
	</Loader>

	<Guards />

	<AllowanceIssueBanner />
</LoaderUserProfile>

<WalletConnectListener />

<!-- This listener is kept outside of the Loaders tree to prevent slow page loading on localhost/e2e -->
<CkBtcUpdateBalanceListener />
