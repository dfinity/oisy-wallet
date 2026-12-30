<script lang="ts">
	import { isNullish } from '@dfinity/utils';
	import type { BitcoinDid } from '@icp-sdk/canisters/ckbtc';
	import type { WalletKitTypes } from '@reown/walletkit';
	import { onDestroy } from 'svelte';
	import BtcWalletConnectSignPsbtReview from '$btc/components/wallet-connect/BtcWalletConnectSignPsbtReview.svelte';
	import {
		decodePsbt,
		loadPsbtWalletUtxos,
		signPsbt as signPsbtService
	} from '$btc/services/wallet-connect.services';
	import type { OptionBtcAddress } from '$btc/types/address';
	import type { WalletConnectBtcDecodedPsbt } from '$btc/types/wallet-connect';
	import { walletConnectSignSteps } from '$eth/constants/steps.constants';
	import InProgressWizard from '$lib/components/ui/InProgressWizard.svelte';
	import WizardModal from '$lib/components/ui/WizardModal.svelte';
	import WalletConnectModalTitle from '$lib/components/wallet-connect/WalletConnectModalTitle.svelte';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { ProgressStepsSign } from '$lib/enums/progress-steps';
	import { WizardStepsSign } from '$lib/enums/wizard-steps';
	import { reject as rejectServices } from '$lib/services/wallet-connect.services';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store';
	import { toastsError } from '$lib/stores/toasts.store';
	import type { OptionWalletConnectListener } from '$lib/types/wallet-connect';
	import type { WizardStep, WizardSteps } from '$lib/types/wizard';
	import { acceptedContext } from '$lib/utils/wallet-connect.utils';

	interface Props {
		listener: OptionWalletConnectListener;
		request: WalletKitTypes.SessionRequest;
		address: OptionBtcAddress;
	}

	let { listener, request, address }: Props = $props();

	let application = $derived(request.verifyContext.verified.origin);

	let walletUtxos = $state<BitcoinDid.utxo[] | undefined>();

	$effect(() => {
		// Reloaded whenever the request, the address or the identity changes: an address that
		// arrives after the modal opened has a UTXO set of its own.
		const params = { request, address, identity: $authIdentity };

		walletUtxos = undefined;

		// A slower previous load must not overwrite the set of the current address.
		let cancelled = false;

		loadPsbtWalletUtxos(params)
			.then((utxos) => {
				if (!cancelled) {
					walletUtxos = utxos;
				}
			})
			.catch((_: unknown) => {
				// Without the UTXO set no input can be checked against it, so the review refuses every
				// input whose previous transaction is not part of the request.
				if (!cancelled) {
					walletUtxos = [];
				}
			});

		return () => {
			cancelled = true;
		};
	});

	let decoded = $state<WalletConnectBtcDecodedPsbt | undefined>();
	let decodeError = $state(false);

	$effect(() => {
		if (isNullish(walletUtxos)) {
			return;
		}

		try {
			decoded = decodePsbt({ request, address, walletUtxos });
			decodeError = false;
		} catch (_: unknown) {
			decoded = undefined;
			decodeError = true;
		}
	});

	const steps: WizardSteps<WizardStepsSign> = [
		{
			name: WizardStepsSign.REVIEW,
			title: $i18n.send.text.review
		},
		{
			name: WizardStepsSign.SIGNING,
			title: $i18n.send.text.signing
		}
	];

	let currentStep = $state<WizardStep<WizardStepsSign> | undefined>();
	let modal = $state<WizardModal<WizardStepsSign>>();

	const close = () => modalStore.close();

	let closeTimeout: NodeJS.Timeout | undefined;

	let signProgressStep = $state<ProgressStepsSign>(ProgressStepsSign.INITIALIZATION);

	const reject = async () => {
		await rejectServices({ listener, request });

		close();
	};

	const approve = async () => {
		if (isNullish(modal)) {
			return;
		}

		if (isNullish(decoded)) {
			toastsError({ msg: { text: $i18n.wallet_connect.error.unknown_parameter } });
			await reject();
			return;
		}

		const { success } = await signPsbtService({
			request,
			listener,
			address,
			modalNext: modal.next,
			progress: (step: ProgressStepsSign) => (signProgressStep = step),
			identity: $authIdentity
		});

		closeTimeout = setTimeout(() => close(), success ? 750 : 0);
	};

	onDestroy(() => clearTimeout(closeTimeout));
</script>

<WizardModal
	bind:this={modal}
	disablePointerEvents={currentStep?.name === WizardStepsSign.SIGNING}
	onClose={reject}
	{steps}
	bind:currentStep
>
	{#snippet title()}
		<WalletConnectModalTitle>
			{$i18n.wallet_connect.text.sign_psbt}
		</WalletConnectModalTitle>
	{/snippet}

	{#key currentStep?.name}
		{#if currentStep?.name === WizardStepsSign.SIGNING}
			<InProgressWizard progressStep={signProgressStep} steps={walletConnectSignSteps($i18n)} />
		{:else if currentStep?.name === WizardStepsSign.REVIEW}
			<BtcWalletConnectSignPsbtReview
				{application}
				{decodeError}
				{decoded}
				flaggedAsScam={!acceptedContext(request.verifyContext)}
				loading={isNullish(walletUtxos)}
				onApprove={approve}
				onReject={reject}
				source={address ?? ''}
			/>
		{/if}
	{/key}
</WizardModal>
