<script lang="ts">
	import IconInfo from '$lib/components/icons/lucide/IconInfo.svelte';
	import ResponsivePopover from '$lib/components/ui/ResponsivePopover.svelte';
	import { BTC_UNVERIFIED_BALANCE_INFO } from '$lib/constants/test-ids.constants';
	import { i18n } from '$lib/stores/i18n.store';

	interface Props {
		// Colour only: the tap area and the press are built in.
		styleClass?: string;
	}

	let { styleClass = '' }: Props = $props();

	let visible = $state(false);

	let button = $state<HTMLButtonElement | undefined>();
</script>

<button
	bind:this={button}
	class={`hit-area relative flex press-icon ${styleClass}`}
	aria-expanded={visible}
	aria-haspopup="dialog"
	aria-label={$i18n.tokens.balance.info.unverified_title}
	data-tid={BTC_UNVERIFIED_BALANCE_INFO}
	onclick={() => (visible = true)}
	type="button"
>
	<IconInfo />
</button>

<!-- No 30 vh minimum: the sheet fits the text. -->
<ResponsivePopover
	{button}
	sheetContentClass=""
	title={$i18n.tokens.balance.info.unverified_title}
	bind:visible
>
	{#snippet content()}
		<p class="m-0 text-sm md:w-80">{$i18n.tokens.balance.info.unverified_description}</p>
	{/snippet}
</ResponsivePopover>
