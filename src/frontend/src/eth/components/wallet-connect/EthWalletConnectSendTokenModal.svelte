<script lang="ts">
	import { isNullish } from '@dfinity/utils';
	import type { WalletKitTypes } from '@reown/walletkit';
	import { getContext, onDestroy, setContext } from 'svelte';
	import { writable } from 'svelte/store';
	import { ICP_NETWORK } from '$env/networks/networks.icp.env';
	import EthFeeContext from '$eth/components/fee/EthFeeContext.svelte';
	import EthWalletConnectSendReview from '$eth/components/wallet-connect/EthWalletConnectSendReview.svelte';
	import { walletConnectSendSteps } from '$eth/constants/steps.constants';
	import { ercFungibleTokens } from '$eth/derived/erc-fungible.derived';
	import { send as sendServices } from '$eth/services/wallet-connect.services';
	import {
		ETH_FEE_CONTEXT_KEY,
		type EthFeeContext as FeeContextType,
		initEthFeeContext,
		initEthFeeStore
	} from '$eth/stores/eth-fee.store';
	import type { EthereumNetwork } from '$eth/types/network';
	import type { ProgressStep } from '$eth/types/send';
	import type { WalletConnectEthSendTransactionParams } from '$eth/types/wallet-connect';
	import { isDestinationContractAddress, shouldSendWithApproval } from '$eth/utils/send.utils';
	import {
		classifyWalletConnectEthSendTransaction,
		getSendParamsGas,
		isWalletConnectEthApproval,
		toWalletConnectCkEthHelperContractAddress
	} from '$eth/utils/wallet-connect.utils';
	import CkEthLoader from '$icp-eth/components/core/CkEthLoader.svelte';
	import { ckErc20HelperContractAddress } from '$icp-eth/derived/cketh.derived';
	import { ckEthMinterInfoStore } from '$icp-eth/stores/cketh.store';
	import InProgressWizard from '$lib/components/ui/InProgressWizard.svelte';
	import WizardModal from '$lib/components/ui/WizardModal.svelte';
	import WalletConnectModalTitle from '$lib/components/wallet-connect/WalletConnectModalTitle.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { ethAddress } from '$lib/derived/address.derived';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { exchanges } from '$lib/derived/exchange.derived';
	import { ProgressStepsSend } from '$lib/enums/progress-steps';
	import { WizardStepsSend } from '$lib/enums/wizard-steps';
	import { reject as rejectServices } from '$lib/services/wallet-connect.services';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store';
	import { SEND_CONTEXT_KEY, type SendContext } from '$lib/stores/send.store';
	import type { TokenId } from '$lib/types/token';
	import type { OptionWalletConnectListener } from '$lib/types/wallet-connect';
	import type { WizardStep, WizardSteps } from '$lib/types/wizard';
	import { formatToken } from '$lib/utils/format.utils';
	import { isNetworkIdEthereum } from '$lib/utils/network.utils';
	import { acceptedContext } from '$lib/utils/wallet-connect.utils';

	interface Props {
		request: WalletKitTypes.SessionRequest;
		firstTransaction: WalletConnectEthSendTransactionParams;
		sourceNetwork: EthereumNetwork;
		listener: OptionWalletConnectListener;
	}

	let { request, firstTransaction, sourceNetwork, listener }: Props = $props();

	/**
	 * Send context store
	 */

	const { sendTokenId, sendToken, sendEthFeePriority } = getContext<SendContext>(SEND_CONTEXT_KEY);

	// The ckETH minter information for the network the request is signed on. The review and the
	// signing step both read it, so they hold the request to the same helper contract.
	let minterInfo = $derived($ckEthMinterInfoStore?.[$sendTokenId]);

	// A deposit on a network with a ckETH helper contract is held until the minter information
	// confirms the helper, so on those networks it is loaded whenever a request is reviewed.
	let ckEthNetwork = $derived(isNetworkIdEthereum(sourceNetwork.id));

	let ckEthHelperContractAddress = $derived(
		toWalletConnectCkEthHelperContractAddress({ networkId: sourceNetwork.id, minterInfo })
	);

	let amount = $derived(BigInt(firstTransaction?.value ?? ZERO));

	// Classified from where the request goes as well as from its calldata: a `deposit(bytes32)` is a
	// ckETH conversion only at the helper contract, and only one to the user's own principal is signed;
	// an `execute` is a swap only at a Uniswap router pinned for this network.
	let call = $derived(
		classifyWalletConnectEthSendTransaction({
			to: firstTransaction.to,
			data: firstTransaction.data,
			networkId: sourceNetwork.id,
			minterInfo,
			principal: $authIdentity?.getPrincipal(),
			chainId: sourceNetwork.chainId,
			value: amount,
			wallet: $ethAddress,
			nativeToken: $sendToken,
			tokens: $ercFungibleTokens
		})
	);

	// An approval authorizes someone else to move the user's tokens. It is not a send, whatever
	// native value the request carries alongside it.
	let approve = $derived(isWalletConnectEthApproval(call));

	// Only a request that carries no calldata is titled a send. A contract call OISY could not read
	// might do anything, and titling it "Send" is the misstatement that let an `increaseAllowance`
	// granting an unlimited allowance be presented as a zero-value transfer.
	let unknownCall = $derived(call.type === 'unknown');

	// A deposit OISY refuses to sign, or holds until it can check it, is not a send either.
	let ckEthDepositBlocked = $derived(
		call.type === 'ckEthDepositRefused' ||
			call.type === 'ckEthHelperUnconfirmed' ||
			call.type === 'ckDepositRefused'
	);

	/**
	 * Fee context store
	 */

	const feeStore = initEthFeeStore();

	const feeSymbolStore = writable<string | undefined>(undefined);
	const feeTokenIdStore = writable<TokenId | undefined>(undefined);
	const feeDecimalsStore = writable<number | undefined>(undefined);
	const feeExchangeRateStore = writable<number | undefined>(undefined);

	$effect(() => {
		feeSymbolStore.set($sendToken.symbol);
		feeTokenIdStore.set($sendToken.id);
		feeDecimalsStore.set($sendToken.decimals);
		feeExchangeRateStore.set($exchanges?.[$sendToken.id]?.usd);
	});

	setContext<FeeContextType>(
		ETH_FEE_CONTEXT_KEY,
		initEthFeeContext({
			feeStore,
			feeSymbolStore,
			feeTokenIdStore,
			feeDecimalsStore,
			feeExchangeRateStore
		})
	);

	/**
	 * Network
	 */

	let destination = $derived(firstTransaction.to ?? '');

	// Compared however the address is cased, as the signing path compares it, so that casing cannot
	// change where the review says the request goes. A deposit to the minter's helper that deposits to
	// a subaccount is only classified as one at that helper, so it converts to the Internet Computer too.
	let targetNetwork = $derived(
		isDestinationContractAddress({ destination, contractAddress: ckEthHelperContractAddress }) ||
			call.type === 'ckDeposit'
			? ICP_NETWORK
			: $sendToken.network
	);

	let sendWithApproval = $derived(
		shouldSendWithApproval({
			to: destination,
			tokenId: $sendTokenId,
			erc20HelperContractAddress: $ckErc20HelperContractAddress
		})
	);

	let application = $derived(request.verifyContext.verified.origin);

	/**
	 * Modal
	 */

	const steps: WizardSteps<WizardStepsSend> = [
		{
			name: WizardStepsSend.REVIEW,
			title: $i18n.send.text.review
		},
		{
			name: WizardStepsSend.SENDING,
			title: $i18n.send.text.sending
		}
	];

	let currentStep = $state<WizardStep<WizardStepsSend> | undefined>();
	let modal = $state<WizardModal<WizardStepsSend>>();

	const close = () => modalStore.close();

	let closeTimeout: NodeJS.Timeout | undefined;

	/**
	 * Reject a transaction
	 */

	const reject = async () => {
		await rejectServices({ listener, request });

		close();
	};

	/**
	 * Send and approve
	 */

	let sendProgressStep = $state<ProgressStep>(ProgressStepsSend.INITIALIZATION);

	let unknownCallAcknowledged = $state(false);

	let requestedGas = $derived(getSendParamsGas(firstTransaction.gas));

	const send = async () => {
		if (isNullish(modal)) {
			return;
		}

		const { success } = await sendServices({
			request,
			listener,
			address: $ethAddress,
			amount,
			fee: $feeStore,
			modalNext: modal.next,
			token: $sendToken,
			progress: (step: ProgressStep) => (sendProgressStep = step),
			identity: $authIdentity,
			minterInfo,
			sourceNetwork,
			targetNetwork,
			unknownCallAcknowledged,
			tokens: $ercFungibleTokens
		});

		closeTimeout = setTimeout(() => close(), success ? 750 : 0);
	};

	onDestroy(() => clearTimeout(closeTimeout));
</script>

<WizardModal
	bind:this={modal}
	disablePointerEvents={currentStep?.name === WizardStepsSend.SENDING}
	onClose={reject}
	{steps}
	bind:currentStep
>
	{@const { data } = firstTransaction}

	{#snippet title()}
		<WalletConnectModalTitle>
			{#if approve}
				{$i18n.core.text.approve}
			{:else if call.type === 'uniswapSwap'}
				{$i18n.wallet_connect.text.swap_title}
			{:else if unknownCall || ckEthDepositBlocked}
				{$i18n.wallet_connect.text.unknown_call_title}
			{:else}
				{$i18n.send.text.send}
			{/if}
		</WalletConnectModalTitle>
	{/snippet}

	<EthFeeContext
		amount={formatToken({ value: amount, unitName: $sendToken.decimals })}
		{data}
		{destination}
		nativeEthereumToken={$sendToken}
		observe={currentStep?.name !== WizardStepsSend.SENDING}
		priority={$sendEthFeePriority}
		sendToken={$sendToken}
		sendTokenId={$sendTokenId}
		{sourceNetwork}
	>
		<CkEthLoader isSendFlow={ckEthNetwork} nativeTokenId={$sendTokenId}>
			{#key currentStep?.name}
				{#if currentStep?.name === WizardStepsSend.SENDING}
					<InProgressWizard
						progressStep={sendProgressStep}
						steps={walletConnectSendSteps({ i18n: $i18n, sendWithApproval })}
					/>
				{:else if currentStep?.name === WizardStepsSend.REVIEW}
					<EthWalletConnectSendReview
						{amount}
						{application}
						approveDisabled={isNullish($feeStore)}
						{call}
						{data}
						{destination}
						flaggedAsScam={!acceptedContext(request.verifyContext)}
						onApprove={send}
						onReject={reject}
						{requestedGas}
						{sourceNetwork}
						{targetNetwork}
						bind:unknownCallAcknowledged
					/>
				{/if}
			{/key}
		</CkEthLoader>
	</EthFeeContext>
</WizardModal>
