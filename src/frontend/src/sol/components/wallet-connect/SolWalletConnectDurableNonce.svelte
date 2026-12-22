<script lang="ts">
	import IconAlertTriangle from '$lib/components/icons/lucide/IconAlertTriangle.svelte';
	import Checkbox from '$lib/components/ui/Checkbox.svelte';
	import { i18n } from '$lib/stores/i18n.store';

	interface Props {
		acknowledged: boolean;
	}

	let { acknowledged = $bindable() }: Props = $props();

	const uid = $props.id();

	const inputId = `sol-wallet-connect-durable-nonce-${uid}`;
</script>

<!-- Styled as the notice about programs OISY cannot read, for the same reasons: orange because OISY
     signs once the user confirms, and a border and a triangle because it holds the button. -->
<div
	class="mb-4 flex items-start gap-4 rounded-xl border border-warning-solid-alt bg-warning-subtle-30 px-4 py-3 text-sm font-medium sm:text-base"
	data-tid="durable-nonce"
>
	<div class="min-w-5 py-0 text-warning-primary sm:py-0.5">
		<IconAlertTriangle size="20" />
	</div>

	<div class="flex min-w-0 flex-col gap-3 text-primary">
		<!-- A live region: it arrives once the decode settles, and it is why Approve stays unusable
		     until the box below is ticked. -->
		<p role="alert">{$i18n.wallet_connect.text.durable_nonce}</p>

		<div class="flex items-start gap-3">
			<Checkbox checked={acknowledged} {inputId} onChange={() => (acknowledged = !acknowledged)} />

			<label class="block leading-snug" for={inputId}>
				{$i18n.wallet_connect.text.durable_nonce_acknowledge}
			</label>
		</div>
	</div>
</div>
