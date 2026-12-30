<!-- Stubs the camera scanner: a click scans one code. -->
<script lang="ts">
	import type { QrStatus } from '$lib/types/qr-code';

	interface Props {
		onScan: ({ status, code }: { status: QrStatus; code?: string }) => void;
	}

	let { onScan }: Props = $props();
</script>

<button data-tid="qr-code-scanner-stub" onclick={() => onScan({ status: 'success', code: 'code' })}
	>scan</button
>
