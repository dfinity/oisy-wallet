<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { getContext, untrack } from 'svelte';
	import { oisyTradeSwapEnabled } from '$env/oisy-trade-swap';
	import { isTokenCkBtcLedger } from '$icp/utils/ic-send.utils';
	import { isIcToken } from '$icp/validation/ic-token.validation';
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
	import {
		findOisyTradePair,
		oisyTradeAmountObjection,
		resolveOisyTradeSide
	} from '$lib/utils/oisy-trade-swap.utils';
	import { formatTradeAmount, toPairView } from '$lib/utils/oisy-trade.utils';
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

	// Derived from the pair rather than read off the fan-out: below these two floors the
	// quote never asks the book, so nothing about them reaches the store.
	let oisyTradeErrorKind = $derived.by(() => {
		if (
			!noOfferQuoted ||
			// A source ledger without ICRC-2 cannot be deposited on OISY Trade at all —
			// the fan-out drops its quote in the mapping branch — so the grid is not the
			// reason there is no offer, and naming a lot size would wrongly imply that
			// fixing the amount could produce one.
			$isSourceTokenIcrc2 !== true ||
			isNullish(oisyTradePair) ||
			isNullish($sourceToken) ||
			isNullish($destinationToken) ||
			!isIcToken($sourceToken) ||
			!isIcToken($destinationToken)
		) {
			return undefined;
		}

		const sourceAmount = tryParseToken({
			value: `${swapAmount}`,
			unitName: $sourceToken.decimals
		});

		if (isNullish(sourceAmount)) {
			return undefined;
		}

		// Judged from the pair alone rather than by re-running the quote. The quote now
		// awaits the order book, and this sits in a `$derived.by`, which cannot await —
		// so the two objections a pair settles on its own are what the form can name.
		// The book-dependent minimums come from the quote instead, as
		// `oisyTradeQuotedMinimumMessage`. See `oisyTradeAmountObjection`.
		return oisyTradeAmountObjection({
			sourceToken: $sourceToken,
			amount: sourceAmount,
			pair: oisyTradePair
		});
	});

	// Filled from the same `toPairView` fields that `LimitOrderTradePairBox` fills its own
	// messages from, so the two surfaces cannot come to disagree about what is orderable.
	// Swap copy rather than Limit Order's: this form compares providers, so it names the
	// one whose minimum it is.
	let oisyTradeMinimumMessage = $derived.by(() => {
		if (isNullish(oisyTradeErrorKind) || isNullish(oisyTradePair)) {
			return undefined;
		}

		const { baseSymbol, quoteSymbol, baseDecimals, quoteDecimals, lotSize, minNotional } =
			toPairView(oisyTradePair);
		const t = $i18n.swap.text;

		// Exhaustive over what `oisyTradeAmountObjection` can return, which is only these
		// two. `max_notional` needs a price and so a book, and `balance` never arises at
		// quote time — the quote validates with no balance on purpose, so an unaffordable
		// amount still produces an offer and the form's own insufficient-funds check
		// reports it, exactly as for every other provider.
		switch (oisyTradeErrorKind) {
			// The minimum, not the Limit Order form's "multiple": a Sell is floored onto the
			// lot grid, so the only lot objection left is an amount that cannot fill one.
			case 'lot':
				return replacePlaceholders(t.oisy_trade_minimum_info, {
					$amount: formatTradeAmount({ amount: lotSize, decimals: baseDecimals }),
					$symbol: baseSymbol
				});
			case 'min_notional':
				return replacePlaceholders(t.oisy_trade_minimum_info, {
					$amount: formatTradeAmount({ amount: minNotional, decimals: quoteDecimals }),
					$symbol: quoteSymbol
				});
		}
	});

	// The minimums only the book's prices can set: a Buy that clears the pair's minimum
	// order value but misses it once its quantity is floored onto the lot grid, a Buy that
	// cannot afford one lot where a lot costs more than the floor, and a Sell, whose floor
	// is in the other token. The quote names the amount that clears it. A Sell whose
	// minimum is one lot meets the pair's own minimum, so it reads as that.
	let oisyTradeQuotedMinimumMessage = $derived.by(() => {
		const quoteError = $swapAmountsStore?.quoteError;

		if (!noOfferQuoted || quoteError?.type !== 'oisy-trade-minimum' || isNullish($sourceToken)) {
			return undefined;
		}

		const { minAmount } = quoteError;
		const isOneLot =
			nonNullish(oisyTradePair) &&
			resolveOisyTradeSide({ sourceToken: $sourceToken, pair: oisyTradePair }) === 'sell' &&
			minAmount === oisyTradePair.lot_size;
		const t = $i18n.swap.text;

		return replacePlaceholders(
			isOneLot ? t.oisy_trade_minimum_info : t.oisy_trade_rounding_minimum_info,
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

	// Info, not error: the amount itself is valid, and only OISY Trade sets a floor above
	// it. This form compares providers, so one provider's floor is a fact about its offer,
	// not a fault in the input. Mutually exclusive with a Chain Fusion input error in
	// practice: that needs an offer to exist, and these only appear when none did. The
	// quoted minimum goes first: it is the book's, and where one lot costs more than a
	// Buy's floor, it is the real minimum the pair alone would understate.
	let oisyTradeInfoMessage = $derived(oisyTradeQuotedMinimumMessage ?? oisyTradeMinimumMessage);

	let messageBoxInfo = $derived(infoMessage ?? oisyTradeInfoMessage);

	// ICPSwap still quotes from a paused pool, but that quote is no offer. When nothing else is
	// offered, the fan-out names the pause, and the form says so instead of "not offered" —
	// unless OISY Trade names a minimum: that says a swap is possible for a larger amount,
	// the pause only that this one pool takes none.
	let icpSwapPoolPausedMessage = $derived(
		noOfferQuoted &&
			isNullish(oisyTradeInfoMessage) &&
			$swapAmountsStore?.quoteError?.type === 'icp-swap-pool-paused'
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

		<!-- A box of its own: the minter's info can stand at the same time, and both are true. -->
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
