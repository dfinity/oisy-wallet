<!-- Ported from @dfinity/gix-components Toasts. -->
<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import Html from '$lib/components/ui/Html.svelte';
	import Toast from '$lib/components/ui/Toast.svelte';
	import { toastsStore } from '$lib/stores/toasts.store';
	import type { ToastMsgUI, ToastPosition } from '$lib/types/toast';

	interface Props {
		position?: ToastPosition;
		maxVisible?: number;
		elevated?: boolean;
	}

	let { position = 'bottom', maxVisible, elevated = false }: Props = $props();

	let toasts = $derived(
		$toastsStore.filter(({ position: pos }) => (pos ?? 'bottom') === position).slice(0, maxVisible)
	);

	// Errors and warnings tell the user that something failed or needs them now, so a screen
	// reader interrupts to read them. Other toasts wait until it has finished what it is reading.
	const isUrgent = ({ level }: ToastMsgUI): boolean => ['error', 'warn'].includes(level);

	let urgentToasts = $derived(toasts.filter(isUrgent));

	let otherToasts = $derived(toasts.filter((msg) => !isUrgent(msg)));

	let hasErrors = $derived(urgentToasts.length > 0);
</script>

{#snippet announcements(messages: ToastMsgUI[])}
	{#each messages as { id, title, text, renderAsHtml } (id)}
		<p>
			{#if nonNullish(title)}
				<span>{title}</span>
			{/if}
			{#if renderAsHtml}
				<Html {text} />
			{:else}
				{text}
			{/if}
		</p>
	{/each}
{/snippet}

{#if toasts.length > 0}
	<div
		class={`wrapper ${position}`}
		class:elevated
		class:error={hasErrors}
		data-overlay-reachable
		data-tid="toasts-component"
	>
		{#each toasts as msg (msg.id)}
			<Toast {msg} />
		{/each}
	</div>
{/if}

<!-- The live regions stay mounted: screen readers read changes inside a region they already
	 track, and often skip a region that is added together with its text. They carry no role,
	 since "alert" and "status" make a region atomic, which would read every open toast again
	 each time one is added. While an overlay is open, `overlayFocus` moves the announcer into
	 it and back here once none is. -->
<div class="sr-only" data-toast-announcer-home>
	<div class="sr-only" data-toast-announcer>
		<div aria-live="assertive" data-tid="toasts-live-region-assertive">
			{@render announcements(urgentToasts)}
		</div>
		<div aria-live="polite" data-tid="toasts-live-region-polite">
			{@render announcements(otherToasts)}
		</div>
	</div>
</div>

<style lang="scss">
	@use '$lib/styles/mixins/media';

	.wrapper {
		position: fixed;
		left: 50%;
		transform: translate(-50%, 0);

		// If a bottom sheet is displayed the toasts should have a related offset.
		// The fallback must carry a unit: `calc()` rejects a unitless 0 added to a
		// length, which would drop the whole declaration and let the fixed toast
		// fall back to its static position (mid-page) instead of the viewport bottom.
		bottom: calc(var(--layout-bottom-offset, 0px) + var(--padding-2x));

		// A little narrower than the section to differentiate notifications from content
		width: calc(100% - var(--padding-8x) - var(--padding-0_5x));

		display: flex;
		flex-direction: column;
		gap: var(--padding);

		z-index: var(--toast-info-z-index);

		&.error {
			z-index: var(--toast-error-z-index);
		}

		// While a modal is open, info/success toasts (e.g. a copy confirmation)
		// would otherwise be hidden behind the modal blur. Lift them to the same
		// above-blur tier as errors. Bottom sheets don't set this, so a filter
		// sheet is still never covered by a background notification.
		&.elevated {
			z-index: var(--toast-error-z-index);
		}

		// Below the medium breakpoint the mobile bottom navigation is shown, fixed
		// at the bottom of the screen. Lift bottom toasts above it (via the existing
		// offset hook) so they don't cover the nav. On >= medium the nav is hidden,
		// so drop the offset back to zero (an explicit length, not `initial`, so it
		// never depends on the `bottom` fallback carrying a unit).
		&.bottom {
			--layout-bottom-offset: calc(4rem + env(safe-area-inset-bottom));

			@include media.min-width(medium) {
				--layout-bottom-offset: 0px;
			}
		}

		@include media.min-width(medium) {
			// A little narrower than the section to differentiate notifications from content
			max-width: calc(var(--section-max-width) - var(--padding-2x));
		}
	}

	.top {
		top: calc(var(--header-height) + var(--padding-3x));
		bottom: unset;

		width: calc(100% - var(--padding-6x));

		@include media.min-width(medium) {
			right: var(--padding-2x);
			left: unset;
			transform: none;

			max-width: calc(calc(var(--section-max-width) / 1.5) - var(--padding-2x));
		}
	}
</style>
