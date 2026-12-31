<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { SupplyAction, type Asset, type Chain } from '@liquidium/client';
	import { setContext } from 'svelte';
	import LiquidiumSelectTokenForm from '$lib/components/liquidium/LiquidiumSelectTokenForm.svelte';
	import LiquidiumRepayBtcWizard from '$lib/components/liquidium/repay/LiquidiumRepayBtcWizard.svelte';
	import LiquidiumRepayEthWizard from '$lib/components/liquidium/repay/LiquidiumRepayEthWizard.svelte';
	import LiquidiumRepayIcrcWizard from '$lib/components/liquidium/repay/LiquidiumRepayIcrcWizard.svelte';
	import LiquidiumRepaySolWizard from '$lib/components/liquidium/repay/LiquidiumRepaySolWizard.svelte';
	import LiquidiumRepayTokensList from '$lib/components/liquidium/repay/LiquidiumRepayTokensList.svelte';
	import TokenActionContext from '$lib/components/send/TokenActionContext.svelte';
	import WizardModal from '$lib/components/ui/WizardModal.svelte';
	import { liquidiumRepayWizardSteps } from '$lib/config/lend-borrow.config';
	import { ZERO } from '$lib/constants/app.constants';
	import { activeUserTransactionsPending } from '$lib/derived/active-user-transactions.derived';
	import { ethAddress } from '$lib/derived/address.derived';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { liquidiumPortfolio } from '$lib/derived/liquidium.derived';
	import { tokens } from '$lib/derived/tokens.derived';
	import { ProgressStepsLiquidiumRepay } from '$lib/enums/progress-steps';
	import { WizardStepsLiquidiumRepay } from '$lib/enums/wizard-steps';
	import { getLiquidiumMaxRepayAmount } from '$lib/services/liquidium-repay.services';
	import { estimateLiquidiumInflowFee } from '$lib/services/liquidium-supply.services';
	import { loadLiquidiumProfileHasOtherWallets } from '$lib/services/liquidium.services';
	import { i18n } from '$lib/stores/i18n.store';
	import {
		initModalTokensListContext,
		MODAL_TOKENS_LIST_CONTEXT_KEY,
		type ModalTokensListContext
	} from '$lib/stores/modal-tokens-list.store';
	import type { LiquidiumReserve } from '$lib/types/liquidium';
	import type { OptionAmount } from '$lib/types/send';
	import type { WizardStep, WizardSteps } from '$lib/types/wizard';
	import { consoleError } from '$lib/utils/console.utils';
	import { liquidiumPendingRepayAmount } from '$lib/utils/liquidium-active-tx.utils';
	import { liquidiumMarketToken } from '$lib/utils/liquidium.utils';
	import { closeModal } from '$lib/utils/modal.utils';
	import { goToWizardStep } from '$lib/utils/wizard-modal.utils';

	interface Props {
		// Position with debt to repay; token-less launches pick one via the picker.
		reserve?: LiquidiumReserve;
	}

	let { reserve }: Props = $props();

	// Seeded from the initial prop only; later switches happen through the picker.
	// svelte-ignore state_referenced_locally
	let selectedReserve = $state<LiquidiumReserve | undefined>(reserve);

	let token = $derived(
		nonNullish(selectedReserve)
			? liquidiumMarketToken({
					chain: selectedReserve.chain,
					asset: selectedReserve.asset,
					tokens: $tokens
				})
			: undefined
	);

	const tokensListContext = initModalTokensListContext({ tokens: [] });
	setContext<ModalTokensListContext>(MODAL_TOKENS_LIST_CONTEXT_KEY, tokensListContext);

	// Provider inflow fee for this asset (repayment is an inflow), passed to the wizard.
	let inflowFee = $state<bigint | undefined>();
	// SOL only: the least gross transfer Liquidium credits, which the native SOL form enforces.
	let minimumSendAmount = $state<bigint | undefined>();
	// The estimate failed (e.g. stale oracle price): surface a retry message and block submit.
	// Account-based repay has no SDK-sanctioned fee fallback (that exists only for instant loans),
	// so it degrades gracefully like Supply rather than guessing a fee.
	let inflowFeeUnavailable = $state(false);
	// Full outstanding debt (base units) as the protocol sees it — excludes repays still settling.
	let maxRepay = $state<bigint | undefined>();
	// The debt request failed: the form stays blocked (it has no cap to check against) and says why.
	let maxRepayUnavailable = $state(false);
	// The Liquidium profile has wallets other than the user's own, which the review warns of: they
	// can withdraw the collateral a repayment frees. `undefined` while it loads.
	let profileHasOtherWallets = $state<boolean | undefined>();
	// The wallets could not be read: the review stays blocked and says why.
	let profileWalletsUnavailable = $state(false);

	// Repays already sent for this pool (any rail) that the protocol has not credited yet.
	let pendingRepay = $derived(
		nonNullish(selectedReserve)
			? liquidiumPendingRepayAmount({
					transactions: $activeUserTransactionsPending,
					poolId: selectedReserve.poolId
				})
			: ZERO
	);

	// The "Max (full debt)" cap, net of pending repays: until they settle the protocol still reports
	// the full debt, and a second full repay would arrive with no debt left to apply it to.
	let netMaxRepay = $derived(
		nonNullish(maxRepay) ? (maxRepay > pendingRepay ? maxRepay - pendingRepay : ZERO) : undefined
	);

	// The position as the portfolio reports it now: the copy picked from the list keeps the
	// pre-settlement debt once a pending repay settles. The fee and max effects stay keyed on the pick,
	// so a portfolio refresh does not refetch them.
	const liveReserve = (picked: LiquidiumReserve): LiquidiumReserve =>
		$liquidiumPortfolio?.reserves.find(({ poolId }) => poolId === picked.poolId) ?? picked;

	$effect(() => {
		const identity = $authIdentity;

		if (isNullish(identity) || isNullish(selectedReserve)) {
			return;
		}

		const { asset, chain, poolId } = selectedReserve;

		inflowFee = undefined;
		minimumSendAmount = undefined;
		inflowFeeUnavailable = false;

		// A quote for a rail picked before must not overwrite the current one's.
		let cancelled = false;

		// Reserve data widens asset/chain to open strings; narrow to the SDK's strict types here.
		estimateLiquidiumInflowFee({
			identity,
			ethAddress: $ethAddress,
			asset: asset as Asset,
			chain: chain as Chain,
			poolId,
			action: SupplyAction.repayment
		})
			.then(({ totalFee, minimumSendAmount: minimum }) => {
				if (!cancelled) {
					inflowFee = totalFee;
					minimumSendAmount = minimum;
				}
			})
			.catch((err: unknown) => {
				consoleError(err);

				if (!cancelled) {
					inflowFeeUnavailable = true;
				}
			});

		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		const identity = $authIdentity;
		const address = $ethAddress;

		// Refetched whenever the pending total changes: a repay that settles stops counting as
		// pending, so the cap has to come from the protocol's debt after it, not the one quoted
		// before. Until the fresh value lands the form stays blocked.
		[pendingRepay];

		maxRepay = undefined;
		maxRepayUnavailable = false;

		if (isNullish(identity) || isNullish(address) || isNullish(selectedReserve)) {
			return;
		}

		// A slower earlier request must not overwrite the refetched cap.
		let cancelled = false;

		getLiquidiumMaxRepayAmount({ identity, ethAddress: address, poolId: selectedReserve.poolId })
			.then((amount) => {
				if (!cancelled) {
					maxRepay = amount ?? undefined;
					// `null` means no Liquidium profile, which a position with debt always has.
					maxRepayUnavailable = isNullish(amount);
				}
			})
			.catch((err: unknown) => {
				consoleError(err);

				if (!cancelled) {
					maxRepayUnavailable = true;
				}
			});

		return () => {
			cancelled = true;
		};
	});

	let modal: WizardModal<WizardStepsLiquidiumRepay> | undefined = $state();
	let currentStep: WizardStep<WizardStepsLiquidiumRepay> | undefined = $state();
	let amount: OptionAmount = $state();
	let repayProgressStep: string = $state(ProgressStepsLiquidiumRepay.INITIALIZATION);

	// Read each time Review opens, not once per position: a repayment that the check at confirm
	// refused returns to Review, which then shows the wallets linked since.
	let onReview = $derived(currentStep?.name === WizardStepsLiquidiumRepay.REVIEW);

	$effect(() => {
		if (!onReview) {
			return;
		}

		const identity = $authIdentity;
		const address = $ethAddress;

		profileHasOtherWallets = undefined;
		profileWalletsUnavailable = false;

		if (isNullish(identity) || isNullish(address)) {
			return;
		}

		// A slower earlier read must not overwrite a newer one.
		let cancelled = false;

		loadLiquidiumProfileHasOtherWallets({ identity, ethAddress: address })
			.then((hasOtherWallets) => {
				if (!cancelled) {
					profileHasOtherWallets = hasOtherWallets;
				}
			})
			.catch((err: unknown) => {
				consoleError(err);

				if (!cancelled) {
					profileWalletsUnavailable = true;
				}
			});

		return () => {
			cancelled = true;
		};
	});

	const steps: WizardSteps<WizardStepsLiquidiumRepay> = $derived(
		liquidiumRepayWizardSteps({ i18n: $i18n })
	);

	const goToStep = (stepName: WizardStepsLiquidiumRepay) => {
		if (nonNullish(modal)) {
			goToWizardStep({ modal, steps, stepName });
		}
	};

	// Always enter the picker with a clean query so it never reopens filtered from a
	// previous visit (mirrors the swap / trade-deposit flows).
	const enterTokensList = () => {
		tokensListContext.setFilterQuery('');
		goToStep(WizardStepsLiquidiumRepay.TOKENS_LIST);
	};

	// Cancelling the picker returns to the Repay step — the amount form when a position
	// is chosen, or the select-token prompt on a neutral launch.
	const closeTokensList = () => {
		tokensListContext.setFilterQuery('');
		goToStep(WizardStepsLiquidiumRepay.REPAY);
	};

	const selectReserve = (nextReserve: LiquidiumReserve) => {
		selectedReserve = nextReserve;
		// The typed amount is token-specific; drop it when switching.
		amount = undefined;
		closeTokensList();
	};

	// The modal is not guaranteed to unmount between opens, so restore every piece of
	// launch state — including the selected reserve, its fee/debt estimates and the picker
	// filters — back to what the initial prop implies; otherwise the next open (or a neutral
	// launch) inherits the previously picked token / a stale fee-error / a stale filter query.
	const reset = () => {
		selectedReserve = reserve;
		amount = undefined;
		inflowFee = undefined;
		minimumSendAmount = undefined;
		inflowFeeUnavailable = false;
		maxRepay = undefined;
		maxRepayUnavailable = false;
		profileHasOtherWallets = undefined;
		profileWalletsUnavailable = false;
		repayProgressStep = ProgressStepsLiquidiumRepay.INITIALIZATION;
		currentStep = undefined;
		tokensListContext.resetFilters();
	};

	const close = () => closeModal(reset);
</script>

<TokenActionContext {token}>
	<WizardModal
		bind:this={modal}
		disablePointerEvents={currentStep?.name === WizardStepsLiquidiumRepay.REPAYING}
		onClose={close}
		{steps}
		bind:currentStep
	>
		{#snippet title()}{currentStep?.title ?? ''}{/snippet}

		{#if currentStep?.name === WizardStepsLiquidiumRepay.TOKENS_LIST}
			<LiquidiumRepayTokensList
				onClose={closeTokensList}
				onSelectReserve={selectReserve}
				{selectedReserve}
			/>
		{:else if isNullish(selectedReserve)}
			<LiquidiumSelectTokenForm onClose={close} onSelectToken={enterTokensList} />
		{:else if nonNullish($liquidiumPortfolio)}
			{#if selectedReserve.chain === 'BTC'}
				<LiquidiumRepayBtcWizard
					{currentStep}
					{inflowFee}
					{inflowFeeUnavailable}
					maxRepay={netMaxRepay}
					{maxRepayUnavailable}
					onBack={modal.back}
					onClose={close}
					onNext={modal.next}
					onSelectToken={enterTokensList}
					{pendingRepay}
					portfolio={$liquidiumPortfolio}
					{profileHasOtherWallets}
					{profileWalletsUnavailable}
					reserve={liveReserve(selectedReserve)}
					bind:amount
					bind:repayProgressStep
				/>
			{:else if selectedReserve.chain === 'ICP'}
				<LiquidiumRepayIcrcWizard
					{currentStep}
					{inflowFee}
					{inflowFeeUnavailable}
					maxRepay={netMaxRepay}
					{maxRepayUnavailable}
					onBack={modal.back}
					onClose={close}
					onNext={modal.next}
					onSelectToken={enterTokensList}
					{pendingRepay}
					portfolio={$liquidiumPortfolio}
					{profileHasOtherWallets}
					{profileWalletsUnavailable}
					reserve={liveReserve(selectedReserve)}
					bind:amount
					bind:repayProgressStep
				/>
			{:else if selectedReserve.chain === 'SOL'}
				<LiquidiumRepaySolWizard
					{currentStep}
					{inflowFee}
					{inflowFeeUnavailable}
					maxRepay={netMaxRepay}
					{maxRepayUnavailable}
					{minimumSendAmount}
					onBack={modal.back}
					onClose={close}
					onNext={modal.next}
					onSelectToken={enterTokensList}
					{pendingRepay}
					portfolio={$liquidiumPortfolio}
					{profileHasOtherWallets}
					{profileWalletsUnavailable}
					reserve={liveReserve(selectedReserve)}
					bind:amount
					bind:repayProgressStep
				/>
			{:else if selectedReserve.chain === 'ETH'}
				<LiquidiumRepayEthWizard
					{currentStep}
					{inflowFee}
					{inflowFeeUnavailable}
					maxRepay={netMaxRepay}
					{maxRepayUnavailable}
					onBack={modal.back}
					onClose={close}
					onNext={modal.next}
					onSelectToken={enterTokensList}
					{pendingRepay}
					portfolio={$liquidiumPortfolio}
					{profileHasOtherWallets}
					{profileWalletsUnavailable}
					reserve={liveReserve(selectedReserve)}
					bind:amount
					bind:repayProgressStep
				/>
			{/if}
		{/if}
	</WizardModal>
</TokenActionContext>
