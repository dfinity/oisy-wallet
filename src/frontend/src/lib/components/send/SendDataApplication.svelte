<script lang="ts">
	import WalletConnectModalValue from '$lib/components/wallet-connect/WalletConnectModalValue.svelte';
	import { i18n } from '$lib/stores/i18n.store';

	interface Props {
		application: string;
	}

	let { application }: Props = $props();
</script>

<WalletConnectModalValue label={$i18n.wallet_connect.text.application} ref="application">
	<!-- The app writes this value itself, at any length: it is its own URL whenever WalletConnect
	     cannot verify where the request comes from. One line keeps the rows that state what the
	     request does in view under it. -->
	<span class="block truncate" data-tid="wallet-connect-application">{application}</span>
</WalletConnectModalValue>
