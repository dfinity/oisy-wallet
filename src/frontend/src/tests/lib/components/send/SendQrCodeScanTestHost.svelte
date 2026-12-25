<script lang="ts">
	import SendQrCodeScan from '$lib/components/send/SendQrCodeScan.svelte';
	import type { QrResponse } from '$lib/types/qr-code';
	import type { OptionAmount } from '$lib/types/send';

	interface Props {
		qrResponse: QrResponse;
	}

	let { qrResponse }: Props = $props();

	// As typed before the scan.
	let amount = $state<OptionAmount>('1.23');
</script>

<SendQrCodeScan
	expectedToken={undefined}
	onDecodeQrCode={() => qrResponse}
	onQRCodeBack={() => {}}
	bind:amount
/>

<span data-tid="amount">{String(amount)}</span>
