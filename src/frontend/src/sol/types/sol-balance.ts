import type { SplScaledUiAmountRead, SplTokenAddress } from '$sol/types/spl';

export interface SolNetworkBalances {
	sol: bigint;
	// Partial on purpose: a token whose balance cannot be read is left out, not reported as zero.
	// A mint with a scaled UI amount has its balance scaled.
	spl: Partial<Record<SplTokenAddress, bigint>>;
	// The read of each Token-2022 mint, as read with the balances, with its slot: its scaled UI amount,
	// or `null` for one without it.
	scaledUiAmounts?: Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>;
	// The raw amount of each Token-2022 balance in `spl`, scaled or not. The listener states the balance
	// from it with the configuration the UI keeps, which can be a later read of the mint than this one.
	rawAmounts?: Partial<Record<SplTokenAddress, bigint>>;
}
