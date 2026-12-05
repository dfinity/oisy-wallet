import type { SplScaledUiAmountRead, SplTokenAddress } from '$sol/types/spl';

export interface SolNetworkBalances {
	sol: bigint;
	// Partial on purpose: a token whose balance cannot be read is left out, not reported as zero.
	// A mint with a scaled UI amount has its balance scaled.
	spl: Partial<Record<SplTokenAddress, bigint>>;
	// The scaled UI amount of each mint that has one, as read with the balances, with its slot.
	scaledUiAmounts?: Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>;
	// The raw amount each scaled balance in `spl` was scaled from. The listener states the balance from
	// it with the configuration the UI keeps, which can be a later read of the mint than this one.
	rawAmounts?: Partial<Record<SplTokenAddress, bigint>>;
}
