<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type {
		WalletConnectBtcDecodedPsbt,
		WalletConnectBtcDecodedPsbtOutput
	} from '$btc/types/wallet-connect';
	import { BTC_DECIMALS } from '$env/tokens/tokens.btc.env';
	import SendDataApplication from '$lib/components/send/SendDataApplication.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import LoaderSpinner from '$lib/components/ui/LoaderSpinner.svelte';
	import WalletConnectActions from '$lib/components/wallet-connect/WalletConnectActions.svelte';
	import WalletConnectScamWarning from '$lib/components/wallet-connect/WalletConnectScamWarning.svelte';
	import { i18n } from '$lib/stores/i18n.store';
	import { formatToken } from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';

	interface Props {
		application: string;
		source: string;
		decoded: WalletConnectBtcDecodedPsbt | undefined;
		decodeError: boolean;
		// WalletConnect's Verify API flags the requesting site as a scam: the review says so and
		// offers Reject only.
		flaggedAsScam?: boolean;
		// The wallet's UTXO set the input values are checked against is still loading.
		loading?: boolean;
		onApprove: () => void;
		onReject: () => void;
	}

	let {
		application,
		source,
		decoded,
		decodeError,
		flaggedAsScam = false,
		loading = false,
		onApprove,
		onReject
	}: Props = $props();

	const formatBtc = (value: bigint): string =>
		`${formatToken({ value, unitName: BTC_DECIMALS, displayDecimals: BTC_DECIMALS })} ${$i18n.wallet_connect.text.btc_symbol}`;

	const outputRecipient = ({ address, data }: WalletConnectBtcDecodedPsbtOutput): string => {
		if (isNullish(data)) {
			return address ?? $i18n.wallet_connect.text.psbt_unknown_address;
		}

		return 'text' in data
			? replacePlaceholders($i18n.wallet_connect.text.psbt_output_data, { $data: data.text })
			: replacePlaceholders($i18n.wallet_connect.text.psbt_output_data_hex, { $data: data.hex });
	};
</script>

<ContentWithToolbar>
	{#if flaggedAsScam}
		<WalletConnectScamWarning />
	{/if}

	<SendDataApplication {application} />

	<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.signing_address}</p>
	<p class="mb-4 font-normal"><output class="break-all">{source}</output></p>

	{#if loading}
		<div class="mb-4" data-tid="btc-wallet-connect-sign-psbt-loading" role="status">
			<LoaderSpinner inline size="small" />
			<span class="sr-only">{$i18n.init.info.hold_loading}</span>
		</div>
	{:else if decodeError || isNullish(decoded)}
		<p class="mb-4 font-normal text-error-primary">
			{$i18n.wallet_connect.error.btc_psbt_decode}
		</p>
	{:else if decoded.ambiguous}
		<p class="mb-4 font-normal text-error-primary">
			{$i18n.wallet_connect.error.btc_psbt_input_ambiguous}
		</p>
	{:else if decoded.unverified}
		<p class="mb-4 font-normal text-error-primary">
			{$i18n.wallet_connect.error.btc_psbt_input_unverified}
		</p>
	{:else if decoded.undescribed}
		<p class="mb-4 font-normal text-error-primary">
			{$i18n.wallet_connect.error.btc_psbt_output_undescribed}
		</p>
	{:else}
		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.psbt_inputs}</p>
		<ul class="mb-4 list-none p-0">
			{#each decoded.inputs as input, index (index)}
				<li class="mb-1 break-all">
					<output>{input.address ?? $i18n.wallet_connect.text.psbt_unknown_address}</output>
					— {nonNullish(input.value)
						? formatBtc(input.value)
						: $i18n.wallet_connect.text.psbt_unknown_value}
					{#if input.signedByWallet}
						<span class="font-bold">({$i18n.wallet_connect.text.psbt_signed_by_wallet})</span>
					{/if}
				</li>
			{/each}
		</ul>

		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.psbt_outputs}</p>
		<ul class="mb-4 list-none p-0">
			{#each decoded.outputs as output, index (index)}
				<li class="mb-1 break-all">
					{#if nonNullish(output.data)}
						<!-- The app writes an OP_RETURN output's data, at any length. It is shown in full and
						     with its spacing, in a read-only text area three lines high that scrolls on its own
						     and takes keyboard focus in every browser, so the outputs, total and fee below it
						     stay in view. -->
						<textarea
							class="block w-full resize-none overflow-y-auto rounded-lg border border-tertiary bg-transparent px-2 py-1 font-normal break-all"
							aria-label={$i18n.wallet_connect.text.tab_raw_data}
							data-tid="btc-wallet-connect-psbt-output-data"
							readonly
							rows={3}
							value={outputRecipient(output)}></textarea>
					{:else}
						<output>{outputRecipient(output)}</output>
					{/if}
					— {formatBtc(output.value)}
				</li>
			{/each}
		</ul>

		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.psbt_total_signed_inputs}</p>
		<p class="mb-4 font-normal">{formatBtc(decoded.totalSignedInputs)}</p>

		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.fee}</p>
		<p class="mb-4 font-normal">
			{nonNullish(decoded.fee)
				? formatBtc(decoded.fee)
				: $i18n.wallet_connect.text.psbt_fee_unknown}
		</p>

		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.psbt_broadcast}</p>
		<p class="mb-4 font-normal">
			{decoded.broadcast
				? $i18n.wallet_connect.text.psbt_broadcast_enabled
				: $i18n.wallet_connect.text.psbt_broadcast_disabled}
		</p>

		{#if decoded.broadcast}
			<p class="mb-4 font-normal text-error-primary">
				{$i18n.wallet_connect.text.psbt_broadcast_unsupported_note}
			</p>
		{/if}
	{/if}

	{#snippet toolbar()}
		<WalletConnectActions
			approve={!flaggedAsScam &&
				!loading &&
				!decodeError &&
				nonNullish(decoded) &&
				!decoded.ambiguous &&
				!decoded.unverified &&
				!decoded.undescribed &&
				!decoded.broadcast}
			{onApprove}
			{onReject}
		/>
	{/snippet}
</ContentWithToolbar>
