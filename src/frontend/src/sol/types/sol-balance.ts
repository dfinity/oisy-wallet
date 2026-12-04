import type { SplScaledUiAmountRead, SplTokenAddress } from '$sol/types/spl';

export interface SolNetworkBalances {
	sol: bigint;
	// Partial on purpose: a token whose balance cannot be read is left out, not reported as zero.
	// A mint with a scaled UI amount has its balance scaled.
	spl: Partial<Record<SplTokenAddress, bigint>>;
	// The scaled UI amount of each mint that has one, as read with the balances, with its slot.
	scaledUiAmounts?: Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>;
}
