import type { RequiredToken, Token } from '$lib/types/token';
import type { SolAddress } from '$sol/types/address';

export type SplTokenAddress = SolAddress;

interface SplAuthorities {
	mintAuthority?: SplTokenAddress;
	freezeAuthority?: SplTokenAddress;
}

export type SplToken = Token & {
	address: SplTokenAddress;
	owner: SplTokenAddress;
} & SplAuthorities;

export type RequiredSplToken = RequiredToken<SplToken, SplAuthorities>;

export type RequiredSpl2022Token = RequiredToken<SplToken, Pick<SplAuthorities, 'freezeAuthority'>>;

/**
 * The scaled UI amount a Token-2022 mint can carry: what its issuer says one raw unit is worth in
 * the token's own terms, a share of stock for the tokenized stocks. The amount a holder has is the
 * raw amount times the multiplier in effect, and the issuer can schedule a new one.
 */
export interface SplScaledUiAmountConfig {
	multiplier: number;
	newMultiplier: number;
	// In seconds, as the chain's clock counts them.
	newMultiplierEffectiveTimestamp: number;
	// The mint's own, which the token program states a scaled amount in.
	decimals: number;
}

/**
 * What a read of a mint found: its scaled UI amount, `null` for a mint without one, and the slot the
 * node read it at. Reads can be answered in another order than they were sent, and the slot is what
 * tells which of two states of the mint is the later one.
 */
export interface SplScaledUiAmountRead {
	config: SplScaledUiAmountConfig | null;
	slot: bigint;
}
