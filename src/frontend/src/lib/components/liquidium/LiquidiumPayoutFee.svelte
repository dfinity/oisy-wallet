<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import ConvertAmountDisplay from '$lib/components/convert/ConvertAmountDisplay.svelte';
	import FeeDisplay from '$lib/components/fee/FeeDisplay.svelte';
	import { i18n } from '$lib/stores/i18n.store';
	import type { OptionAmount } from '$lib/types/send';
	import type { Token } from '$lib/types/token';
	import { formatToken } from '$lib/utils/format.utils';
	import { invalidAmount } from '$lib/utils/input.utils';
	import { parseToken } from '$lib/utils/parse.utils';

	interface Props {
		// Base units taken out of what arrives. Nothing shows without it.
		payoutFee?: bigint;
		amount: OptionAmount;
		token: Token | undefined;
		price: number;
	}

	let { payoutFee, amount, token, price }: Props = $props();

	// At full precision, like the minimum: rounded, a payout such as 0.008999 SOL could read as more.
	let received = $derived.by(() => {
		if (isNullish(payoutFee) || isNullish(token) || isNullish(amount) || invalidAmount(amount)) {
			return undefined;
		}

		const parsedAmount = parseToken({ value: `${amount}`, unitName: token.decimals });

		if (parsedAmount <= payoutFee) {
			return undefined;
		}

		return formatToken({
			value: parsedAmount - payoutFee,
			unitName: token.decimals,
			displayDecimals: token.decimals
		});
	});
</script>

{#if nonNullish(payoutFee) && nonNullish(token)}
	<FeeDisplay
		decimals={token.decimals}
		exchangeRate={price}
		feeAmount={payoutFee}
		symbol={token.symbol}
	>
		{#snippet label()}{$i18n.liquidium.text.payout_fee}{/snippet}
	</FeeDisplay>

	{#if nonNullish(received)}
		<ConvertAmountDisplay amount={received} exchangeRate={price} symbol={token.symbol}>
			{#snippet label()}{$i18n.liquidium.text.you_receive}{/snippet}
		</ConvertAmountDisplay>
	{/if}
{/if}
