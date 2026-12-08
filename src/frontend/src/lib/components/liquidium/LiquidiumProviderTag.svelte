<script lang="ts">
	import IconLiquidiumLogo from '$lib/components/icons/IconLiquidiumLogo.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import { lendBorrowProvidersConfig } from '$lib/config/lend-borrow.config';
	import { LendBorrowProvider } from '$lib/types/lend-borrow';

	const { name } = lendBorrowProvidersConfig[LendBorrowProvider.LIQUIDIUM];
</script>

<!-- Liquidium's logo in place of its name, in the same frame as the other provider tags. -->
<span class="hidden sm:inline-block">
	<Badge styleClass="ml-2 mb-1" variant="transparent" width="w-fit">
		<IconLiquidiumLogo label={name} styleClass="h-4 w-auto" />
	</Badge>
</span>
