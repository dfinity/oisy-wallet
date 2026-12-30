<script lang="ts">
	import { isNullish } from '@dfinity/utils';
	import WalletConnectModalValue from '$lib/components/wallet-connect/WalletConnectModalValue.svelte';
	import { i18n } from '$lib/stores/i18n.store';
	import { walletConnectApplicationSite } from '$lib/utils/wallet-connect.utils';

	interface Props {
		application: string;
	}

	let { application }: Props = $props();

	let site = $derived(walletConnectApplicationSite(application));
</script>

<WalletConnectModalValue label={$i18n.wallet_connect.text.application} ref="application">
	<!-- The app writes this value itself, at any length: it is its own URL whenever WalletConnect
	     cannot verify where the request comes from. A web address shows as its site, shortened in
	     the middle so the end of the host always shows; any other text is cut at the end of one line.
	     Either way the rows that state what the request does stay in view under it. -->
	{#if isNullish(site)}
		<span class="block truncate" data-tid="wallet-connect-application">{application}</span>
	{:else}
		<span class="block" data-tid="wallet-connect-application">{site}</span>
	{/if}
</WalletConnectModalValue>
