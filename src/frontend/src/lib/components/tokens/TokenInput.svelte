<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import type { Snippet } from 'svelte';
	import TokenInputContent from '$lib/components/tokens/TokenInputContent.svelte';
	import { SLIDE_DURATION } from '$lib/constants/transition.constants';
	import type { OptionAmount } from '$lib/types/send';
	import type { DisplayUnit } from '$lib/types/swap';
	import type { Token } from '$lib/types/token';
	import type { TokenActionErrorType } from '$lib/types/token-action';
	import { slide } from '$lib/utils/transitions.utils';

	interface Props {
		token?: Token;
		amount: OptionAmount;
		name?: string;
		displayUnit?: DisplayUnit;
		exchangeRate?: number;
		disabled?: boolean;
		readOnlyAmount?: boolean;
		placeholder?: string;
		errorType?: TokenActionErrorType;
		// TODO: We want to be able to reuse this component in the send forms. Unfortunately, the send forms work with errors instead of error types. For now, this component supports errors and error types but in the future the error handling in the send forms should be reworked.
		error?: Error;
		amountSetToMax?: boolean;
		loading?: boolean;
		isSelectable?: boolean;
		autofocus?: boolean;
		onCustomValidate?: (userAmount: bigint) => TokenActionErrorType;
		onCustomErrorValidate?: (userAmount: bigint) => Error | undefined;
		revalidateKey?: unknown;
		showTokenNetwork?: boolean;
		onClick?: () => void;
		title?: Snippet;
		trailingAction?: Snippet;
		amountInfo: Snippet;
		balance: Snippet;
	}

	// One per field: a screen can hold two (swap's pay and receive), and the title's label finds
	// its input by this id.
	const uid = $props.id();

	let {
		token,
		amount = $bindable(),
		name = `token-input-${uid}`,
		displayUnit = 'token',
		exchangeRate,
		disabled = false,
		readOnlyAmount = false,
		placeholder = '0',
		errorType = $bindable(),
		error = $bindable(),
		amountSetToMax = $bindable(false),
		loading = false,
		isSelectable = true,
		autofocus = false,
		onCustomValidate = () => undefined,
		onCustomErrorValidate = () => undefined,
		revalidateKey = undefined,
		showTokenNetwork = false,
		onClick,
		title,
		trailingAction,
		amountInfo,
		balance
	}: Props = $props();

	let focused = $state(false);
</script>

<div
	class="rounded-lg border border-solid p-5 text-left duration-300"
	class:bg-brand-subtle-10={focused}
	class:bg-secondary={!focused}
	class:border-brand-subtle-20={focused}
	class:border-tertiary={!focused}
>
	<TokenInputContent
		{name}
		{amountInfo}
		{autofocus}
		{balance}
		{disabled}
		{displayUnit}
		{exchangeRate}
		{isSelectable}
		{loading}
		{onClick}
		{onCustomErrorValidate}
		{onCustomValidate}
		{placeholder}
		{readOnlyAmount}
		{revalidateKey}
		{showTokenNetwork}
		{title}
		{token}
		{trailingAction}
		bind:amount
		bind:errorType
		bind:error
		bind:amountSetToMax
		bind:focused
	/>
</div>

{#if nonNullish(error)}
	<p class="pb-2 text-error-primary" transition:slide={SLIDE_DURATION}>{error.message}</p>
{/if}
