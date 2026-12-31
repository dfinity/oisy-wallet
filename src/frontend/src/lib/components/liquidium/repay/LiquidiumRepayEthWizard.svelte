<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { Chain } from '@liquidium/client';
	import { getContext, setContext, untrack } from 'svelte';
	import { writable } from 'svelte/store';
	import EthFeeContext from '$eth/components/fee/EthFeeContext.svelte';
	import EthFeeDisplay from '$eth/components/fee/EthFeeDisplay.svelte';
	import { enabledEthereumTokens } from '$eth/derived/tokens.derived';
	import { send } from '$eth/services/send.services';
	import {
		ETH_FEE_CONTEXT_KEY,
		type EthFeeContext as FeeContextType,
		initEthFeeContext,
		initEthFeeStore
	} from '$eth/stores/eth-fee.store';
	import type { EthereumNetwork } from '$eth/types/network';
	import { isSendOutcomeUnknown } from '$eth/utils/eth-error.utils';
	import { isSupportedEthTokenId } from '$eth/utils/eth.utils';
	import { enabledEvmTokens } from '$evm/derived/tokens.derived';
	import { isSupportedEvmNativeTokenId } from '$evm/utils/native-token.utils';
	import LiquidiumRepayForm from '$lib/components/liquidium/repay/LiquidiumRepayForm.svelte';
	import LiquidiumRepayProgress from '$lib/components/liquidium/repay/LiquidiumRepayProgress.svelte';
	import LiquidiumRepayReview from '$lib/components/liquidium/repay/LiquidiumRepayReview.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { ethAddress } from '$lib/derived/address.derived';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { exchanges } from '$lib/derived/exchange.derived';
	import { ProgressStepsLiquidiumRepay } from '$lib/enums/progress-steps';
	import { WizardStepsLiquidiumRepay } from '$lib/enums/wizard-steps';
	import {
		computeLiquidiumRepayPreview,
		executeLiquidiumRepay,
		holdLiquidiumRepayUntilMined,
		liquidiumRepayCapError,
		liquidiumRepaySpendable
	} from '$lib/services/liquidium-repay.services';
	import { balancesStore } from '$lib/stores/balances.store';
	import { i18n } from '$lib/stores/i18n.store';
	import { liquidiumUnminedRepaysStore } from '$lib/stores/liquidium-unmined-repays.store';
	import { SEND_CONTEXT_KEY, type SendContext } from '$lib/stores/send.store';
	import { toastsError, toastsErrorNoTrace } from '$lib/stores/toasts.store';
	import type { LiquidiumPortfolio, LiquidiumReserve } from '$lib/types/liquidium';
	import type { OptionAmount } from '$lib/types/send';
	import type { TokenId } from '$lib/types/token';
	import type { WizardStep } from '$lib/types/wizard';
	import { consoleError } from '$lib/utils/console.utils';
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

	const { sendToken, sendTokenDecimals, sendTokenId, sendBalance } =
		getContext<SendContext>(SEND_CONTEXT_KEY);

	let sourceNetwork = $derived($sendToken.network as EthereumNetwork);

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

	const feeStore = initEthFeeStore();
	const feeSymbolStore = writable<string | undefined>(undefined);
	const feeTokenIdStore = writable<TokenId | undefined>(undefined);
	const feeDecimalsStore = writable<number | undefined>(undefined);
	const feeExchangeRateStore = writable<number | undefined>(undefined);

	let nativeEthereumToken = $derived(
		[...$enabledEvmTokens, ...$enabledEthereumTokens].find(
			({ network: { id: networkId } }) => $sendToken.network.id === networkId
		)
	);

	let isNativeSend = $derived(
		isSupportedEthTokenId($sendTokenId) || isSupportedEvmNativeTokenId($sendTokenId)
	);

	// For the gas check of a token repay: the native balance without the gas of repays not yet mined.
	let nativeFeeBalance = $derived(
		nonNullish(nativeEthereumToken)
			? liquidiumRepaySpendable({
					balance: $balancesStore?.[nativeEthereumToken.id]?.data,
					tokenId: nativeEthereumToken.id,
					unminedRepays: $liquidiumUnminedRepaysStore
				}).spendable
			: undefined
	);

	$effect(() => {
		if (nonNullish(nativeEthereumToken)) {
			feeSymbolStore.set(nativeEthereumToken.symbol);
			feeTokenIdStore.set(nativeEthereumToken.id);
			feeDecimalsStore.set(nativeEthereumToken.decimals);
			feeExchangeRateStore.set($exchanges?.[nativeEthereumToken.id]?.usd);
		}
	});

	let feeContext = $state<EthFeeContext | undefined>();
	const evaluateFee = () => feeContext?.triggerUpdateFee();

	const ethFeeContext = initEthFeeContext({
		feeStore,
		feeSymbolStore,
		feeTokenIdStore,
		feeDecimalsStore,
		feeExchangeRateStore,
		evaluateFee
	});

	setContext<FeeContextType>(ETH_FEE_CONTEXT_KEY, ethFeeContext);

	const { maxGasFee } = ethFeeContext;

	// A repay just broadcast is still in the balances until it is mined and they are reloaded: its
	// value in the send token's, its gas in the native token's. Both "Max" and the balance check
	// spend what is left without it. The reservation is the one the form makes from the send
	// balance: the provider fee, and the gas for a native send.
	let { spendable: spendableBalance, maxSpendable } = $derived(
		liquidiumRepaySpendable({
			balance: $sendBalance,
			tokenId: $sendTokenId,
			unminedRepays: $liquidiumUnminedRepaysStore,
			reserved: nonNullish(inflowFee)
				? inflowFee + (isNativeSend ? ($maxGasFee ?? ZERO) : ZERO)
				: undefined
		})
	);

	let validateRepayAmount = $derived.by(() => {
		const balance = spendableBalance;
		const inflow = inflowFee;
		const gasFee = $maxGasFee;
		const nativeBalance = nativeFeeBalance;
		const native = isNativeSend;

		return (userAmount: bigint): Error | undefined => {
			if (isNullish(inflow) || isNullish(balance)) {
				return undefined;
			}

			if (userAmount + inflow + (native ? (gasFee ?? ZERO) : ZERO) > balance) {
				return new Error($i18n.liquidium.text.insufficient_funds_for_fee);
			}

			if (!native && nonNullish(gasFee) && nonNullish(nativeBalance) && nativeBalance < gasFee) {
				return new Error($i18n.send.assertion.insufficient_ethereum_funds_to_cover_the_fees);
			}

			return undefined;
		};
	});

	// Re-evaluate the gas fee whenever the amount changes (mirrors the supply wizard).
	$effect(() => {
		amount;

		untrack(() => evaluateFee());
	});

	const repay = async () => {
		if (
			isNullish($authIdentity) ||
			isNullish($ethAddress) ||
			isNullish($feeStore) ||
			isNullish(inflowFee)
		) {
			toastsError({ msg: { text: $i18n.send.assertion.gas_fees_not_defined } });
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

		const { maxFeePerGas, maxPriorityFeePerGas, gas } = $feeStore;

		if (isNullish(maxFeePerGas) || isNullish(maxPriorityFeePerGas)) {
			toastsError({ msg: { text: $i18n.send.assertion.max_gas_fee_per_gas_undefined } });
			return;
		}

		const gasFee = $maxGasFee;
		const feeToken = nativeEthereumToken;

		if (isNullish(gasFee) || isNullish(feeToken)) {
			toastsError({ msg: { text: $i18n.send.assertion.gas_fees_not_defined } });
			return;
		}

		const amountBaseUnits = parsedAmount;

		onNext();

		try {
			await executeLiquidiumRepay({
				identity: $authIdentity,
				ethAddress: $ethAddress,
				poolId: reserve.poolId,
				chain: Chain.ETH,
				asset: reserve.asset,
				amount: amountBaseUnits,
				inflowFee,
				displayAmount: `${amount}`,
				otherWalletsAccepted: profileHasOtherWallets,
				progress: (step) => (repayProgressStep = step),
				broadcast: async ({ target, amount: transferAmount, beforeBroadcast }) => {
					const unmined = $balancesStore;

					const { hash } = await send({
						identity: $authIdentity,
						from: $ethAddress,
						to: target.address,
						amount: transferAmount,
						token: $sendToken,
						sourceNetwork,
						maxFeePerGas,
						maxPriorityFeePerGas,
						gas,
						// The repay's record learns the transfer before it goes out, so it can follow a
						// transfer whose broadcast ends without telling whether it was sent.
						beforeBroadcast: ({ hash: signedHash, nonce }) =>
							beforeBroadcast({ txid: signedHash, ethNonce: nonce })
					});

					holdLiquidiumRepayUntilMined({
						hash,
						token: $sendToken,
						amount: transferAmount,
						feeToken,
						gasFee,
						unmined
					}).catch(consoleError);

					return hash;
				}
			});

			repayProgressStep = ProgressStepsLiquidiumRepay.DONE;

			setTimeout(onClose, 750);
		} catch (err: unknown) {
			// A repayment that may have reached the network is not offered again from the review: sent
			// again, it would be signed with the next nonce, and both could execute.
			if (isSendOutcomeUnknown(err)) {
				toastsErrorNoTrace({
					msg: { text: $i18n.send.error.ethereum_transaction_unconfirmed },
					err
				});

				onClose();

				return;
			}

			toastsError({ msg: { text: $i18n.liquidium.text.transaction_failed }, err });

			onBack();
		}
	};
</script>

{#snippet feeDisplay()}
	<EthFeeDisplay>
		{#snippet label()}{$i18n.liquidium.text.transaction_fee}{/snippet}
	</EthFeeDisplay>
{/snippet}

{#if nonNullish(nativeEthereumToken)}
	<EthFeeContext
		bind:this={feeContext}
		{amount}
		destination={$ethAddress ?? ''}
		{nativeEthereumToken}
		observe={currentStep?.name !== WizardStepsLiquidiumRepay.REPAYING}
		sendToken={$sendToken}
		sendTokenId={$sendTokenId}
		{sourceNetwork}
	>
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
				{maxSpendable}
				{onClose}
				onCustomErrorValidate={validateRepayAmount}
				{onNext}
				{onSelectToken}
				{pendingRepay}
				{preview}
				{reserve}
				totalFee={$maxGasFee}
				bind:amount
			/>
		{/if}
	</EthFeeContext>
{/if}
