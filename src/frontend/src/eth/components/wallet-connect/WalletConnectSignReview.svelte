<script lang="ts">
	import type { WalletKitTypes } from '@reown/walletkit';
	import EthWalletConnectMessage from '$eth/components/wallet-connect/EthWalletConnectMessage.svelte';
	import {
		hasInvalidSignMessage,
		hasInvalidTypedData,
		hasUnreviewableTypedData,
		isLiquidiumAccountMessage
	} from '$eth/utils/wallet-connect.utils';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import WalletConnectActions from '$lib/components/wallet-connect/WalletConnectActions.svelte';
	import WalletConnectScamWarning from '$lib/components/wallet-connect/WalletConnectScamWarning.svelte';
	import { acceptedContext } from '$lib/utils/wallet-connect.utils';

	interface Props {
		request: WalletKitTypes.SessionRequest;
		acknowledged?: boolean;
		onApprove: () => void;
		onReject: () => void;
	}

	let { request, acknowledged = $bindable(false), onApprove, onReject }: Props = $props();

	let flaggedAsScam = $derived(!acceptedContext(request.verifyContext));

	// The signer rejects an eth_signTypedData_v4 request that fails to parse, validate, hash, or
	// that is on a chain this session was not granted; mirror that in the review so the user sees a
	// warning and cannot approve what would not be signed.
	let invalidTypedData = $derived(
		hasInvalidTypedData({
			method: request.params.request.method,
			params: request.params.request.params,
			sessionChainId: request.params.chainId
		})
	);

	// The signer decodes a raw message whatever its form, the review only one sent as `0x` hex. Any
	// other form is held here and refused at signing, so the message shown is the message signed.
	let invalidSignMessage = $derived(
		hasInvalidSignMessage({
			method: request.params.request.method,
			params: request.params.request.params
		})
	);

	// Signable, but not describable: the struct is valid and would be signed, and OISY cannot say
	// what signing it would authorize.
	let unreviewableTypedData = $derived(
		hasUnreviewableTypedData({
			method: request.params.request.method,
			params: request.params.request.params,
			sessionChainId: request.params.chainId
		})
	);

	// One of Liquidium's account instructions: signing it acts on the account that holds what the user
	// lends through Earn, whatever the app asking for it says it is for.
	let liquidiumMessage = $derived(
		isLiquidiumAccountMessage({
			method: request.params.request.method,
			params: request.params.request.params
		})
	);

	// Held from the start, until the summary has resolved its tokens and read every scaled UI amount
	// it states: an amount stated in raw units would understate what the signature allows.
	let scaledUiAmountsUnverified = $state(true);
</script>

<ContentWithToolbar>
	{#if flaggedAsScam}
		<WalletConnectScamWarning />
	{/if}

	<EthWalletConnectMessage
		{invalidSignMessage}
		{invalidTypedData}
		{liquidiumMessage}
		{request}
		{unreviewableTypedData}
		bind:acknowledged
		bind:scaledUiAmountsUnverified
	/>

	{#snippet toolbar()}
		<WalletConnectActions
			approve={!flaggedAsScam}
			approveDisabled={invalidTypedData ||
				invalidSignMessage ||
				scaledUiAmountsUnverified ||
				((unreviewableTypedData || liquidiumMessage) && !acknowledged)}
			{onApprove}
			{onReject}
		/>
	{/snippet}
</ContentWithToolbar>
