<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { getContext, untrack } from 'svelte';
	import { oisyTradeSwapEnabled } from '$env/oisy-trade-swap';
	import { isTokenCkBtcLedger } from '$icp/utils/ic-send.utils';
	import SwapFeeRow from '$lib/components/swap/SwapFeeRow.svelte';
	import SwapFees from '$lib/components/swap/SwapFees.svelte';
	import SwapForm from '$lib/components/swap/SwapForm.svelte';
	import SwapProviderCell from '$lib/components/swap/SwapProviderCell.svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import { oisyTradeSwapPairTable } from '$lib/services/oisy-trade-swap.services';
	import { balancesStore } from '$lib/stores/balances.store';
	import { i18n } from '$lib/stores/i18n.store';
	import { oisyTradeStore } from '$lib/stores/oisy-trade.store';
	import {
		SWAP_AMOUNTS_CONTEXT_KEY,
		type SwapAmountsContext
	} from '$lib/stores/swap-amounts.store';
	import { SWAP_CONTEXT_KEY, type SwapContext } from '$lib/stores/swap.store';
	import type { OptionAmount } from '$lib/types/send';
	import { SwapProvider as SwapProviderKey } from '$lib/types/swap';
	import type { TokenActionErrorType } from '$lib/types/token-action';
	import { computeChainFusionReceiveAmount } from '$lib/utils/chain-fusion-swap.utils';
	import { formatToken } from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { findOisyTradePair, resolveOisyTradeSide } from '$lib/utils/oisy-trade-swap.utils';
	import { tryParseToken } from '$lib/utils/parse.utils';
	import { fade } from '$lib/utils/transitions.utils';
	import { validateUserAmount } from '$lib/utils/user-amount.utils';

	interface Props {
		swapAmount: OptionAmount;
		receiveAmount?: number;
		slippageValue: OptionAmount;
		sourceTokenFee?: bigint;
		isSwapAmountsLoading: boolean;
		onShowTokensList: (tokenSource: 'source' | 'destination') => void;
		onShowProviderList: () => void;
		onClose: () => void;
		onNext: () => void;
	}

	let {
		swapAmount = $bindable(),
		receiveAmount = $bindable(),
		slippageValue = $bindable(),
		sourceTokenFee,
		isSwapAmountsLoading,
		onShowTokensList,
		onShowProviderList,
		onClose,
		onNext
	}: Props = $props();

	const { sourceToken, destinationToken, sourceTokenBalance, isSourceTokenIcrc2 } =
		getContext<SwapContext>(SWAP_CONTEXT_KEY);

	const { store: swapAmountsStore } = getContext<SwapAmountsContext>(SWAP_AMOUNTS_CONTEXT_KEY);

	let errorType = $state<TokenActionErrorType | undefined>();

	let chainFusionDetails = $derived(
		$swapAmountsStore?.selectedProvider?.provider === SwapProviderKey.CHAIN_FUSION
			? $swapAmountsStore.selectedProvider.swapDetails
			: undefined
	);

	// A ck withdrawal approves once and then burns to the ledger's own minting account, which
	// costs no ledger fee — unlike an ICRC-2 swap to a canister, which pays on both legs. One
	// fee is what the Convert flow reserves for these same directions (`IcTokenFees` →
	// `ConvertAmountSource`), so Max clears the balance instead of stranding a fee, and the
	// number here agrees with the rows `SwapFees` and the provider sheet show.
	//
	// The two-leg branch is load-bearing for OISY Trade as well, for its own reason: its
	// deposit is `icrc2_approve` + `icrc2_transfer_from`, and the canister requires the
	// on-ledger balance to cover `amount + 2 × ledger_fee`. It only ever quotes ICRC-2
	// sources and is never Chain Fusion, so it lands on this branch by construction —
	// narrowing the condition would silently make Max unspendable there.
	let ledgerFeeLegs = $derived($isSourceTokenIcrc2 && isNullish(chainFusionDetails) ? 2n : 1n);

	let totalFee = $derived(
		nonNullish($isSourceTokenIcrc2) ? (sourceTokenFee ?? ZERO) * ledgerFeeLegs : undefined
	);

	let unaffordableExternalFee = $derived(
		chainFusionDetails?.externalFees.find(
			({ fee, token: { id } }) => ($balancesStore?.[id]?.data ?? ZERO) < fee
		)
	);

	let errorMessage = $derived.by(() => {
		if (isNullish(chainFusionDetails) || isNullish($sourceToken)) {
			return undefined;
		}

		const { minimumAmount } = chainFusionDetails;

		if (errorType === 'minimum-amount-not-reached' && nonNullish(minimumAmount)) {
			return replacePlaceholders($i18n.send.assertion.minimum_amount, {
				$amount: formatToken({
					value: minimumAmount,
					unitName: $sourceToken.decimals,
					displayDecimals: $sourceToken.decimals
				}),
				$symbol: $sourceToken.symbol
			});
		}

		if (errorType === 'insufficient-funds-for-fee' && nonNullish(unaffordableExternalFee)) {
			const { token } = unaffordableExternalFee;

			return replacePlaceholders($i18n.send.assertion.not_enough_tokens_for_gas, {
				$symbol: token.symbol,
				$balance: formatToken({
					value: $balancesStore?.[token.id]?.data ?? ZERO,
					unitName: token.decimals,
					displayDecimals: token.decimals
				})
			});
		}

		if (errorType === 'amount-less-than-ledger-fee') {
			return replacePlaceholders($i18n.send.assertion.minimum_ledger_fees, {
				$symbol: $sourceToken.symbol
			});
		}

		return undefined;
	});

	// Convert renders this one as info, not error: nothing is wrong with the input, the
	// certified read of the minter parameters simply has not landed yet. Named per minter,
	// as `IcConvertForm` does — the two minters are separate configurations.
	let infoMessage = $derived(
		nonNullish(chainFusionDetails) &&
			nonNullish($sourceToken) &&
			errorType === 'minter-info-not-certified'
			? isTokenCkBtcLedger($sourceToken)
				? $i18n.send.info.ckbtc_certified
				: $i18n.send.info.cketh_certified
			: undefined
	);

	// OISY Trade is the only ICP provider that can refuse an otherwise fine amount: a
	// fill-or-kill order has to sit on its pair's lot grid and inside the pair's notional
	// bounds, so an off-grid amount simply produces no offer. Naming that reason is only
	// honest when it is the whole story — while any other provider still quotes, the swap
	// *is* offered and the grid is OISY Trade's business alone. Hence the empty-offer-list
	// gate, which mirrors the one `SwapForm` puts on its own generic message.
	let noOfferQuoted = $derived(
		nonNullish($swapAmountsStore) &&
			$swapAmountsStore.swaps.length === 0 &&
			!isSwapAmountsLoading &&
			nonNullish(swapAmount) &&
			Number(swapAmount) > 0
	);

	let oisyTradePair = $derived.by(() => {
		// `pairs` is read for its reactivity as much as for the guard: the table lives in
		// `oisyTradeStore`, and `oisyTradeSwapPairTable` reaches it through `get`, which on
		// its own would not re-run this when a table that loaded late finally lands.
		const { pairs } = $oisyTradeStore;

		if (
			!oisyTradeSwapEnabled ||
			isNullish(pairs) ||
			isNullish($sourceToken) ||
			isNullish($destinationToken)
		) {
			return undefined;
		}

		return findOisyTradePair({
			sourceToken: $sourceToken,
			destinationToken: $destinationToken,
			table: oisyTradeSwapPairTable()
		});
	});

	// OISY Trade's minimum, named by the quote from the book rather than by the form from the
	// pair: only the book can tell whether any order would fill at all, and what one lot
	// costs. Where the minimum is the pair's own — a Buy's floor, a Sell's one lot — it reads
	// as that; where the book's prices set it, as the rounding text.
	//
	// Info, not error: the amount itself is valid, and only OISY Trade sets a floor above
	// it. This form compares providers, so one provider's floor is a fact about its offer,
	// not a fault in the input. Mutually exclusive with a Chain Fusion input error in
	// practice: that needs an offer to exist, and this only appears when none did.
	let oisyTradeInfoMessage = $derived.by(() => {
		const quoteError = $swapAmountsStore?.quoteError;

		if (!noOfferQuoted || quoteError?.type !== 'oisy-trade-minimum' || isNullish($sourceToken)) {
			return undefined;
		}

		const { minAmount } = quoteError;
		const side = nonNullish(oisyTradePair)
			? resolveOisyTradeSide({ sourceToken: $sourceToken, pair: oisyTradePair })
			: undefined;
		const isPairMinimum =
			(side === 'sell' && minAmount === oisyTradePair?.lot_size) ||
			(side === 'buy' && minAmount === oisyTradePair?.min_notional);
		const t = $i18n.swap.text;

		return replacePlaceholders(
			isPairMinimum ? t.oisy_trade_minimum_info : t.oisy_trade_rounding_minimum_info,
			{
				$amount: formatToken({
					value: minAmount,
					unitName: $sourceToken.decimals,
					displayDecimals: $sourceToken.decimals
				}),
				$symbol: $sourceToken.symbol
			}
		);
	});

	let messageBoxInfo = $derived(infoMessage ?? oisyTradeInfoMessage);

	// ICPSwap still quotes from a paused pool, but that quote is no offer. When nothing else is
	// offered, the fan-out names the pause, and the form says so instead of "not offered" —
	// unless OISY Trade names a minimum: that says a swap is possible for a larger amount,
	// the pause only that this one pool takes none. The fan-out reports the minimum over
	// the pause, so the two never reach the form together.
	let icpSwapPoolPausedMessage = $derived(
		noOfferQuoted && $swapAmountsStore?.quoteError?.type === 'icp-swap-pool-paused'
			? $i18n.swap.text.icp_swap_pool_paused_info
			: undefined
	);

	const customValidate = (userAmount: bigint): TokenActionErrorType => {
		if (isNullish($sourceToken)) {
			return undefined;
		}

		if (nonNullish(chainFusionDetails)) {
			const { minimumAmount } = chainFusionDetails;

			if (nonNullish(minimumAmount) && userAmount < minimumAmount) {
				return 'minimum-amount-not-reached';
			}

			if (chainFusionDetails.minterInfoCertified === false) {
				return 'minter-info-not-certified';
			}

			if (nonNullish(unaffordableExternalFee)) {
				return 'insufficient-funds-for-fee';
			}

			if (
				computeChainFusionReceiveAmount({
					amount: userAmount,
					sourceFees: chainFusionDetails.sourceFees
				}) === ZERO
			) {
				return 'amount-less-than-ledger-fee';
			}
		}

		return validateUserAmount({
			userAmount,
			token: $sourceToken,
			balance: $sourceTokenBalance,
			fee: totalFee,
			isSwapFlow: true
		});
	};

	const revalidateAgainstOffer = () => {
		if (invalidAmount(swapAmount) || isNullish($sourceToken)) {
			return;
		}

		const parsedValue = tryParseToken({
			value: `${swapAmount}`,
			unitName: $sourceToken.decimals
		});

		if (isNullish(parsedValue)) {
			return;
		}

		errorType = customValidate(parsedValue);
	};

	$effect(() => {
		[chainFusionDetails, unaffordableExternalFee];

		untrack(revalidateAgainstOffer);
	});
</script>

<SwapForm
	fee={totalFee}
	{isSwapAmountsLoading}
	notOfferedExplained={nonNullish(oisyTradeInfoMessage) || nonNullish(icpSwapPoolPausedMessage)}
	{onClose}
	onCustomValidate={customValidate}
	{onNext}
	{onShowTokensList}
	{slippageValue}
	bind:swapAmount
	bind:receiveAmount
	bind:errorType
>
	{#snippet message()}
		{#if nonNullish(errorMessage) || nonNullish(messageBoxInfo)}
			<div in:fade>
				<MessageBox level={nonNullish(errorMessage) ? 'error' : 'info'}>
					{errorMessage ?? messageBoxInfo}
				</MessageBox>
			</div>
		{/if}

		{#if nonNullish(icpSwapPoolPausedMessage)}
			<div in:fade>
				<MessageBox level="info">{icpSwapPoolPausedMessage}</MessageBox>
			</div>
		{/if}
	{/snippet}

	{#snippet swapDetails()}
		{#if nonNullish($destinationToken) && nonNullish($sourceToken)}
			<div class="mt-4 flex flex-col">
				<SwapProviderCell {onShowProviderList} />
				<SwapFeeRow displayExchangeRate={false}>
					<SwapFees />
				</SwapFeeRow>
			</div>
		{/if}
	{/snippet}
</SwapForm>
