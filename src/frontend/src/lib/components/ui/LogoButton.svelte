<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { Snippet } from 'svelte';
	import type { MouseEventHandler } from 'svelte/elements';
	import Divider from '$lib/components/common/Divider.svelte';
	import IconGixCheck from '$lib/components/icons/IconGixCheck.svelte';
	import { fade } from '$lib/utils/transitions.utils';

	interface Props {
		selectable?: boolean;
		expanded?: boolean;
		// Announced as pressed or not; unset for a row that is not a choice. `selectable` adds a check
		// column for it.
		selected?: boolean;
		dividers?: boolean;
		hover?: boolean;
		rounded?: boolean;
		condensed?: boolean;
		styleClass?: string;
		titleStyleClass?: string;
		subtitleStyleClass?: string;
		testId?: string;
		logo?: Snippet;
		title?: Snippet;
		subtitle?: Snippet;
		titleEnd?: Snippet;
		description?: Snippet;
		descriptionEnd?: Snippet;
		action?: Snippet;
		// A control of its own beside the title, such as a tag that opens another page. With it, the
		// row's button lies under the content instead of wrapping it, so the two never nest.
		titleAction?: Snippet;
		onClick?: MouseEventHandler<HTMLButtonElement>;
		fullWidth?: boolean;
		disabled?: boolean;
	}

	let {
		selectable = false,
		expanded,
		selected,
		dividers = false,
		hover = true,
		rounded = true,
		condensed = false,
		styleClass,
		testId,
		logo,
		title,
		subtitle,
		titleEnd,
		description,
		descriptionEnd,
		action,
		titleAction,
		onClick,
		fullWidth = false,
		disabled = false,
		titleStyleClass = '',
		subtitleStyleClass = ''
	}: Props = $props();

	const contentId = $props.id();

	// With a title action, the row button is named by every part of the row but that action, which
	// has a name of its own.
	let rowLabelledBy = $derived(
		[
			nonNullish(logo) ? `${contentId}-logo` : undefined,
			nonNullish(title) ? `${contentId}-title` : undefined,
			nonNullish(subtitle) ? `${contentId}-subtitle` : undefined,
			nonNullish(description) ? `${contentId}-description` : undefined,
			`${contentId}-end`
		]
			.filter(nonNullish)
			.join(' ')
	);
</script>

{#snippet content()}
	<span
		class="logo-button-wrapper flex w-full flex-row justify-between rounded-none border-t-0 border-r-0 border-l-0"
		class:border-b={dividers}
		class:border-brand-subtle-20={dividers}
		class:py-1={condensed}
		class:py-3={!condensed}
	>
		<span class="flex min-w-0 items-center">
			{#if selectable}
				<span class="mr-3 flex min-w-5 items-center text-brand-primary" in:fade>
					{#if selected}
						<IconGixCheck size="20px" />
					{/if}
				</span>
			{/if}
			{#if nonNullish(logo)}
				<span id={`${contentId}-logo`} class="mr-2 flex">{@render logo()}</span>
			{/if}
			<span class="flex min-w-0 flex-col text-left">
				<!-- A title action keeps the line from clipping: its tap area and focus ring reach past the
				     line, so the text spans truncate themselves instead. -->
				<span class="flex min-w-0 items-center text-nowrap" class:truncate={isNullish(titleAction)}>
					{#if nonNullish(title)}
						<span
							id={`${contentId}-title`}
							class={`logo-button-title text-lg font-bold text-nowrap text-primary ${titleStyleClass}`}
							class:min-w-0={isNullish(subtitle)}
							class:truncate={isNullish(subtitle)}
						>
							{@render title()}
						</span>
					{/if}
					{#if nonNullish(titleAction)}
						<span class="pointer-events-auto relative ml-2 flex shrink-0"
							>{@render titleAction()}</span
						>
					{/if}
					{#if nonNullish(subtitle)}
						{#if dividers}
							<span class="text-tertiary"><Divider /></span>
						{/if}
						<span
							id={`${contentId}-subtitle`}
							class={`truncate text-base text-nowrap text-tertiary ${subtitleStyleClass}`}
						>
							{@render subtitle()}
						</span>
					{/if}
				</span>
				{#if nonNullish(description)}
					<span id={`${contentId}-description`} class="truncate text-sm text-tertiary">
						{@render description()}
					</span>
				{/if}
			</span>
		</span>

		<span id={`${contentId}-end`} class="flex items-center text-nowrap">
			<span class="flex flex-col text-right text-nowrap">
				{#if nonNullish(titleEnd)}
					<span class="text-lg font-bold text-nowrap">
						{@render titleEnd()}
					</span>
				{/if}
				{#if nonNullish(descriptionEnd)}
					<span class="text-sm text-nowrap text-tertiary">
						{@render descriptionEnd()}
					</span>
				{/if}
			</span>

			{#if nonNullish(action)}
				<span class="ml-2 flex text-brand-primary" in:fade>{@render action()}</span>
			{/if}
		</span>
	</span>
{/snippet}

<div
	class={`flex transition-[background-color] duration-150 ease-out ${styleClass ?? ''}`}
	class:child-pressed:bg-brand-subtle-20={nonNullish(onClick) && !disabled}
	class:child-pressed:duration-0={nonNullish(onClick) && !disabled}
	class:hover:bg-brand-subtle-10={hover && !disabled}
	class:opacity-50={disabled}
	class:relative={nonNullish(titleAction)}
	class:rounded-lg={rounded}
	class:w-full={dividers || fullWidth}
>
	{#if nonNullish(titleAction)}
		<!-- The button covers the row from underneath and takes its name from the rest of the row, which
		     lets presses through to it everywhere except on the title action. -->
		<button
			style="--focus-outline-offset: -3px"
			class="absolute inset-0 rounded-lg border-0"
			class:cursor-default={isNullish(onClick)}
			class:cursor-not-allowed={disabled}
			aria-expanded={expanded}
			aria-labelledby={rowLabelledBy}
			aria-pressed={selected}
			data-tid={testId}
			{disabled}
			onclick={onClick}
		></button>
		<span class="pointer-events-none relative flex w-full px-2">
			{@render content()}
		</span>
	{:else}
		<button
			style="--focus-outline-offset: -3px"
			class="flex w-full rounded-lg border-0 px-2"
			class:cursor-default={isNullish(onClick)}
			class:cursor-not-allowed={disabled}
			aria-expanded={expanded}
			aria-pressed={selected}
			data-tid={testId}
			{disabled}
			onclick={onClick}
		>
			{@render content()}
		</button>
	{/if}
</div>
