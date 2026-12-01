<script lang="ts">
	import Badge from '$lib/components/ui/Badge.svelte';
	import { i18n } from '$lib/stores/i18n.store';
	import type { EarningTopRate } from '$lib/types/earning';
	import { formatStakeApyNumber } from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';

	interface Props {
		topRate: EarningTopRate;
	}

	let { topRate }: Props = $props();

	let label = $derived(`${formatStakeApyNumber(topRate.apy)}% ${$i18n.earning.card_fields.apy}`);
</script>

<!-- Opens the rate's page, as a top-rate row does: the Liquidium page or the Autopilot vault's. -->
<button
	class="hit-area relative flex rounded press"
	aria-label={replacePlaceholders($i18n.earning.text.top_rate_tag, { $apy: label })}
	onclick={() => topRate.action()}
	type="button"
>
	<Badge variant="success" width="w-fit">{label}</Badge>
</button>
