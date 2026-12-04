<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { Identity } from '@icp-sdk/core/agent';
	import { untrack } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import {
		checkIcrc7CollectionStatus,
		checkIcrcLedgerStatus
	} from '$icp/services/icrc-canister-status.services';
	import { icrcCustomTokensStore } from '$icp/stores/icrc-custom-tokens.store';
	import { icrcUnavailableCustomTokensStore } from '$icp/stores/icrc-unavailable-custom-tokens.store';
	import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
	import type {
		IcrcCanisterStatus,
		IcrcUnavailableCustomToken,
		IcrcUnavailableTokenStandard
	} from '$icp/types/icrc-custom-token';
	import { toIcrcUnavailableTokenKey as toKey } from '$icp/utils/icrc-unavailable-tokens.utils';
	import { removeCustomToken } from '$lib/api/backend.api';
	import { deleteIdbIcrc7Token, deleteIdbIcToken } from '$lib/api/idb-tokens.api';
	import SettingsCard from '$lib/components/settings/SettingsCard.svelte';
	import BottomSheetConfirmationPopup from '$lib/components/ui/BottomSheetConfirmationPopup.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ButtonCancel from '$lib/components/ui/ButtonCancel.svelte';
	import ButtonGroup from '$lib/components/ui/ButtonGroup.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import Copy from '$lib/components/ui/Copy.svelte';
	import Html from '$lib/components/ui/Html.svelte';
	import {
		HELP_UNAVAILABLE_TOKENS_CARD,
		HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON,
		HELP_UNAVAILABLE_TOKENS_COPY_BUTTON,
		HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON,
		HELP_UNAVAILABLE_TOKENS_STATUS
	} from '$lib/constants/test-ids.constants';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { toastsError, toastsShow } from '$lib/stores/toasts.store';
	import type { CanisterIdText } from '$lib/types/canister';
	import type { DeleteIdbTokenParams } from '$lib/types/idb-tokens';
	import { escapeHtml } from '$lib/utils/html.utils';
	import { replaceOisyPlaceholders, replacePlaceholders } from '$lib/utils/i18n.utils';

	// What depends on a token's standard: how to check its canister, and which token list and cache
	// entry to remove it from.
	const STANDARDS: Record<
		IcrcUnavailableTokenStandard,
		{
			checkStatus: (params: {
				identity: Identity;
				canisterId: CanisterIdText;
			}) => Promise<IcrcCanisterStatus>;
			removeFromTokenList: (canisterId: CanisterIdText) => void;
			deleteIdbToken: (params: DeleteIdbTokenParams) => Promise<void>;
		}
	> = {
		icrc: {
			checkStatus: ({ identity, canisterId }) =>
				checkIcrcLedgerStatus({ identity, ledgerCanisterId: canisterId }),
			removeFromTokenList: (canisterId) => icrcCustomTokensStore.resetByIdentifier(canisterId),
			deleteIdbToken: deleteIdbIcToken
		},
		icrc7: {
			checkStatus: checkIcrc7CollectionStatus,
			removeFromTokenList: (canisterId) => icrc7CustomTokensStore.resetByIdentifier(canisterId),
			deleteIdbToken: deleteIdbIcrc7Token
		}
	};

	let confirmKey: string | undefined = $state();

	// Gone once the token is deleted, which closes the confirmation.
	let confirmToken = $derived(
		$icrcUnavailableCustomTokensStore.find((token) => toKey(token) === confirmKey)
	);

	let deleting = $state(false);

	// What each listed canister answered when this card checked it, once per visit.
	const statuses = new SvelteMap<string, IcrcCanisterStatus | 'checking'>();

	$effect(() => {
		const identity = $authIdentity;

		if (isNullish(identity)) {
			return;
		}

		$icrcUnavailableCustomTokensStore.forEach((token) => {
			const key = toKey(token);

			if (untrack(() => statuses.has(key))) {
				return;
			}

			statuses.set(key, 'checking');

			STANDARDS[token.standard]
				.checkStatus({ identity, canisterId: token.canisterId })
				.then((status) => statuses.set(key, status))
				.catch(() => statuses.set(key, { status: 'error' }));
		});
	});

	// The name the "not responding" warning uses for the token.
	const tokenName = ({ symbol, canisterId }: IcrcUnavailableCustomToken): string =>
		symbol ?? canisterId;

	// The name too when it says more than the symbol. A token OISY never listed has neither.
	const tokenLabel = ({ symbol, name }: IcrcUnavailableCustomToken): string | undefined =>
		nonNullish(symbol) && nonNullish(name) && name !== symbol ? `${name} (${symbol})` : symbol;

	const statusText = (status: IcrcCanisterStatus | 'checking'): string => {
		if (status === 'checking') {
			return $i18n.help.text.unavailable_tokens_checking;
		}

		switch (status.status) {
			case 'responding':
				return $i18n.help.text.unavailable_tokens_responding;
			case 'missing':
				return $i18n.help.text.unavailable_tokens_missing;
			case 'not_responding':
				return $i18n.help.text.unavailable_tokens_not_responding;
			case 'error':
				return nonNullish(status.errorCode)
					? `${$i18n.help.text.unavailable_tokens_error} (${status.errorCode})`
					: $i18n.help.text.unavailable_tokens_error;
		}
	};

	const deleteToken = async (token: IcrcUnavailableCustomToken) => {
		if (isNullish($authIdentity)) {
			return;
		}

		deleting = true;

		try {
			await removeCustomToken({ identity: $authIdentity, token: token.customToken });

			const { removeFromTokenList, deleteIdbToken } = STANDARDS[token.standard];

			// The backend no longer has the token, so both lists drop it before the cache cleanup, which
			// can fail. Like the token page, that includes the main token list: a token whose query
			// answer mapped while its certified answer did not is in it too.
			removeFromTokenList(token.canisterId);
			icrcUnavailableCustomTokensStore.remove(token);

			await deleteIdbToken({ identity: $authIdentity, token: token.customToken });

			toastsShow({
				text: replacePlaceholders(
					replaceOisyPlaceholders($i18n.tokens.details.deletion_confirmation),
					{
						$token: tokenName(token)
					}
				),
				level: 'success',
				duration: 2000
			});
		} catch (err: unknown) {
			toastsError({
				msg: { text: $i18n.tokens.error.unexpected_error_on_token_delete },
				err
			});
		} finally {
			deleting = false;

			confirmKey = undefined;
		}
	};
</script>

{#snippet canisterIdWithCopy(canisterId: CanisterIdText)}
	{canisterId}<Copy
		inline
		testId={`${HELP_UNAVAILABLE_TOKENS_COPY_BUTTON}-${canisterId}`}
		text={$i18n.transaction.text.canister_copied}
		value={canisterId}
	/>
{/snippet}

<!-- Only a user with a saved token that OISY skips or cannot load has anything to do here. -->
{#if $icrcUnavailableCustomTokensStore.length > 0}
	<div data-tid={HELP_UNAVAILABLE_TOKENS_CARD}>
		<SettingsCard>
			{#snippet title()}{$i18n.help.text.unavailable_tokens_title}{/snippet}

			<!-- Pulled up to the title it explains: the card's title gap is sized for rows. -->
			<p class="-mt-4 text-sm text-tertiary">
				{replaceOisyPlaceholders($i18n.help.text.unavailable_tokens_description)}
			</p>

			<ul class="flex list-none flex-col">
				{#each $icrcUnavailableCustomTokensStore as token (toKey(token))}
					{@const label = tokenLabel(token)}
					{@const status = statuses.get(toKey(token))}

					<li class="mt-3">
						<div class="flex w-full flex-col">
							<!-- "Delete token" shares only the first line, so the lines under it get the full
							     width: on a phone, the ID and its copy button then fit on one line. -->
							<div class="flex flex-row items-center justify-between gap-3">
								<!-- break-words, not break-all: a canister ID then wraps at a hyphen. -->
								<span class="min-w-0 flex-1 break-words">
									{#if nonNullish(label)}
										{label}
									{:else}
										{@render canisterIdWithCopy(token.canisterId)}
									{/if}
								</span>

								<!-- Button is flex-1 by default, which would stretch it across the row. -->
								<Button
									disabled={deleting}
									link
									onclick={() => (confirmKey = toKey(token))}
									styleClass="flex-none"
									testId={HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON}
									type="button"
								>
									{$i18n.tokens.text.delete_token}
								</Button>
							</div>

							<!-- Under a name and symbol too, so the user can check the exact canister and copy its ID. -->
							{#if nonNullish(label)}
								<span class="text-sm break-words text-tertiary">
									{@render canisterIdWithCopy(token.canisterId)}
								</span>
							{/if}

							{#if nonNullish(status)}
								<span
									class="text-sm text-tertiary"
									data-tid={`${HELP_UNAVAILABLE_TOKENS_STATUS}-${token.canisterId}`}
								>
									{statusText(status)}
								</span>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		</SettingsCard>
	</div>
{/if}

<!-- The same popup as deleting a contact or a note. It can't be dismissed while the delete runs. -->
{#if nonNullish(confirmToken)}
	{@const token = confirmToken}

	<BottomSheetConfirmationPopup
		disabled={deleting}
		onCancel={() => (confirmKey = undefined)}
		showCloseButton={false}
	>
		{#snippet title()}
			{$i18n.tokens.text.delete_token}
		{/snippet}

		{#snippet content()}
			<ContentWithToolbar>
				<!-- break-words, not break-all: a canister ID then wraps at a hyphen. -->
				<p class="my-5 px-5 text-center break-words">
					<Html
						text={replacePlaceholders(
							replaceOisyPlaceholders($i18n.tokens.details.confirm_deletion_description),
							{
								$token: escapeHtml(tokenName(token))
							}
						)}
					/>
				</p>

				{#snippet toolbar()}
					<ButtonGroup>
						<ButtonCancel disabled={deleting} onclick={() => (confirmKey = undefined)} />

						<Button
							colorStyle="error"
							disabled={deleting}
							onclick={() => deleteToken(token)}
							testId={HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON}
							type="button"
						>
							{$i18n.core.text.delete}
						</Button>
					</ButtonGroup>
				{/snippet}
			</ContentWithToolbar>
		{/snippet}
	</BottomSheetConfirmationPopup>
{/if}
