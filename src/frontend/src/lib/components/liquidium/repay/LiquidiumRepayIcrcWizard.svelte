<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { Chain } from '@liquidium/client';
	import { getContext } from 'svelte';
	import { sendIcp, sendIcrc } from '$icp/services/ic-send.services';
	import { getTokenFee } from '$icp/utils/token.utils';
	import FeeDisplay from '$lib/components/fee/FeeDisplay.svelte';
	import LiquidiumRepayForm from '$lib/components/liquidium/repay/LiquidiumRepayForm.svelte';
	import LiquidiumRepayProgress from '$lib/components/liquidium/repay/LiquidiumRepayProgress.svelte';
	import LiquidiumRepayReview from '$lib/components/liquidium/repay/LiquidiumRepayReview.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { LIQUIDIUM_ASSET_LEDGER_CANISTER_IDS } from '$lib/constants/liquidium.constants';
	import { ethAddress } from '$lib/derived/address.derived';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { ProgressStepsLiquidiumRepay } from '$lib/enums/progress-steps';
	import { WizardStepsLiquidiumRepay } from '$lib/enums/wizard-steps';
	import {
		computeLiquidiumRepayPreview,
		executeLiquidiumRepay,
		liquidiumRepayCapError
	} from '$lib/services/liquidium-repay.services';
	import { i18n } from '$lib/stores/i18n.store';
	import { SEND_CONTEXT_KEY, type SendContext } from '$lib/stores/send.store';
	import { toastsError } from '$lib/stores/toasts.store';
	import type { LiquidiumPortfolio, LiquidiumReserve } from '$lib/types/liquidium';
	import type { OptionAmount } from '$lib/types/send';
	import type { WizardStep } from '$lib/types/wizard';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { parseToken } from '$lib/utils/parse.utils';

	interface Props {
		reserve: LiquidiumReserve;
		portfolio: LiquidiumPortfolio;
		amount: OptionAmount;
		repayProgressStep: string;
		maxRepay?: bigint;
		maxRepayUnavailable?: boolean;
		// The Liquidium profile has wallets other than the user's own; `undefined` while it loads.
		profileHasOtherWallets?: boolean;
		profileWalletsUnavailable?: boolean;
		// Net amount of this pool's repays still settling.
		pendingRepay?: bigint;
		inflowFee?: bigint;
		inflowFeeUnavailable?: boolean;
		currentStep?: WizardStep;
		onSelectToken?: () => void;
		onClose: () => void;
		onNext: () => void;
		onBack: () => void;
	}

	let {
		reserve,
		portfolio,
		amount = $bindable(),
		repayProgressStep = $bindable(),
		maxRepay,
		maxRepayUnavailable,
		profileHasOtherWallets,
		profileWalletsUnavailable,
		pendingRepay = ZERO,
		inflowFee,
		inflowFeeUnavailable,
		currentStep,
		onSelectToken,
		onClose,
		onNext,
		onBack
	}: Props = $props();

	const { sendToken, sendTokenDecimals, sendTokenSymbol, sendTokenExchangeRate, sendBalance } =
		getContext<SendContext>(SEND_CONTEXT_KEY);

	// Flat ICRC/ICP ledger fee, deducted by the ledger on top of the transfer (no gas/UTXO).
	let ledgerFee = $derived(getTokenFee($sendToken));

	let parsedAmount = $derived(
		nonNullish(amount) && !invalidAmount(amount)
			? parseToken({ value: `${amount}`, unitName: $sendTokenDecimals })
			: undefined
	);

	// Pairwise USD from the position itself (no asset-price dependency): the repaid share of the
	// position's debt, including repays still settling. Repaying improves the (aggregate) projected
	// health factor.
	let repayUsd = $derived(
		reserve.borrowed > ZERO
			? (Number((parsedAmount ?? ZERO) + pendingRepay) / Number(reserve.borrowed)) *
					reserve.borrowedUsd
			: 0
	);

	let preview = $derived(computeLiquidiumRepayPreview({ portfolio, repayUsd }));

	let validateRepayAmount = $derived.by(() => {
		const balance = $sendBalance;
		const inflow = inflowFee;
		const fee = ledgerFee ?? ZERO;

		return (userAmount: bigint): Error | undefined =>
			nonNullish(inflow) && nonNullish(balance) && userAmount + inflow + fee > balance
				? new Error($i18n.liquidium.text.insufficient_funds_for_fee)
				: undefined;
	});

	const repay = async () => {
		if (isNullish($authIdentity) || isNullish($ethAddress) || isNullish(inflowFee)) {
			toastsError({ msg: { text: $i18n.liquidium.text.transaction_failed } });
			return;
		}

		if (isNullish(parsedAmount)) {
			toastsError({ msg: { text: $i18n.send.assertion.amount_invalid } });
			return;
		}

		// Review can outlive the cap (a repay that settles refetches it; a new pending one lowers
		// it), so it is re-checked at the point of broadcast rather than trusted from the form.
		const capError = liquidiumRepayCapError({
			amount: parsedAmount,
			maxRepay,
			pendingRepay,
			reserve,
			i18n: $i18n
		});

		if (nonNullish(capError)) {
			toastsError({ msg: { text: capError.message } });
			return;
		}

		// ICP-chain assets (ICP / ckBTC / ckETH / ckUSDC / ckUSDT / ckSOL) settle on their ICRC ledger.
		const ledgerCanisterId = LIQUIDIUM_ASSET_LEDGER_CANISTER_IDS[reserve.asset];

		if (isNullish(ledgerCanisterId)) {
			toastsError({ msg: { text: $i18n.liquidium.text.transaction_failed } });
			return;
		}

		const amountBaseUnits = parsedAmount;
		const identity = $authIdentity;
		// ICP settles through the ICP ledger's transfer; ck assets through the generic ICRC ledger.
		const transfer = reserve.asset === 'ICP' ? sendIcp : sendIcrc;

		onNext();

		try {
			await executeLiquidiumRepay({
				identity,
				ethAddress: $ethAddress,
				poolId: reserve.poolId,
				chain: Chain.ICP,
				asset: reserve.asset,
				amount: amountBaseUnits,
				inflowFee,
				displayAmount: `${amount}`,
				otherWalletsAccepted: profileHasOtherWallets,
				progress: (step) => (repayProgressStep = step),
				broadcast: async ({ target, amount: transferAmount }) => {
					const blockIndex = await transfer({
						identity,
						ledgerCanisterId,
						to: target.address,
						amount: transferAmount
					});

					return `${blockIndex}`;
				}
			});

			repayProgressStep = ProgressStepsLiquidiumRepay.DONE;

			setTimeout(onClose, 750);
		} catch (err: unknown) {
			toastsError({ msg: { text: $i18n.liquidium.text.transaction_failed }, err });

			onBack();
		}
	};
</script>

{#snippet feeDisplay()}
	<FeeDisplay
		decimals={$sendTokenDecimals}
		exchangeRate={$sendTokenExchangeRate}
		feeAmount={ledgerFee}
		symbol={$sendTokenSymbol}
	>
		{#snippet label()}{$i18n.liquidium.text.transaction_fee}{/snippet}
	</FeeDisplay>
{/snippet}

{#if currentStep?.name === WizardStepsLiquidiumRepay.REVIEW}
	<LiquidiumRepayReview
		{amount}
		{feeDisplay}
		{inflowFee}
		{maxRepay}
		{maxRepayUnavailable}
		{onBack}
		onConfirm={repay}
		{pendingRepay}
		{preview}
		{profileHasOtherWallets}
		{profileWalletsUnavailable}
		{reserve}
	/>
{:else if currentStep?.name === WizardStepsLiquidiumRepay.REPAYING}
	<LiquidiumRepayProgress {repayProgressStep} />
{:else}
	<LiquidiumRepayForm
		{feeDisplay}
		{inflowFee}
		{inflowFeeUnavailable}
		{maxRepay}
		{maxRepayUnavailable}
		{onClose}
		onCustomErrorValidate={validateRepayAmount}
		{onNext}
		{onSelectToken}
		{pendingRepay}
		{preview}
		{reserve}
		totalFee={ledgerFee}
		bind:amount
	/>
{/if}
