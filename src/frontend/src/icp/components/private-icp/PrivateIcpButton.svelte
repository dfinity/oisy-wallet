<script lang="ts">
	import PrivateIcpModal from '$icp/components/private-icp/PrivateIcpModal.svelte';
	import ButtonHero from '$lib/components/hero/ButtonHero.svelte';
	import IconShield from '$lib/components/icons/IconShield.svelte';
	import { PRIVATE_ICP_BUTTON } from '$lib/constants/test-ids.constants';
	import { isBusy } from '$lib/derived/busy.derived';
	import { modalPrivateIcp } from '$lib/derived/modal.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store';

	const modalId = Symbol();
</script>

<!-- Not gated on the page's outflow state: that follows the ICP balance, and a user whose ICP is
	 all private still needs to open this to move it out. -->
<ButtonHero
	ariaLabel={$i18n.private_icp.text.title}
	disabled={$isBusy}
	onclick={() => modalStore.openPrivateIcp(modalId)}
	testId={PRIVATE_ICP_BUTTON}
>
	{#snippet icon()}
		<IconShield size="24" />
	{/snippet}
	{#snippet label()}
		{$i18n.private_icp.text.private}
	{/snippet}
</ButtonHero>

{#if $modalPrivateIcp && $modalStore?.id === modalId}
	<PrivateIcpModal />
{/if}
