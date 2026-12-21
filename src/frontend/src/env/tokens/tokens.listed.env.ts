import { SUPPORTED_EVM_TOKENS } from '$env/tokens/tokens-evm/tokens.evm.env';
import { ADDITIONAL_ICRC_TOKENS } from '$env/tokens/tokens-icrc/tokens.icrc.additional.env';
import { ICRC_CK_TOKENS, PUBLIC_ICRC_TOKENS } from '$env/tokens/tokens-icrc/tokens.icrc.ck.env';
import { ICRC_TOKENS } from '$env/tokens/tokens-icrc/tokens.icrc.env';
import { SUPPORTED_BITCOIN_TOKENS } from '$env/tokens/tokens.btc.env';
import { SUPPORTED_ETHEREUM_TOKENS } from '$env/tokens/tokens.eth.env';
import { SUPPORTED_ICP_TOKENS } from '$env/tokens/tokens.icp.env';
import { SNS_BUILTIN_TOKENS } from '$env/tokens/tokens.sns.env';
import { SUPPORTED_SOLANA_TOKENS } from '$env/tokens/tokens.sol.env';
import { SUPPORTED_XRP_TOKENS } from '$env/tokens/tokens.xrp.env';
import type { IndexCanisterIdText, LedgerCanisterIdText } from '$icp/types/canister';
import {
	CUSTOM_NAMES_BY_LEDGER_CANISTER_ID,
	CUSTOM_SYMBOLS_BY_LEDGER_CANISTER_ID
} from '$icp/utils/icrc.utils';
import type { Token } from '$lib/types/token';
import { isNullish, nonNullish, notEmptyString } from '@dfinity/utils';

export type ListedTokenLabel = Pick<Token, 'symbol' | 'name' | 'oisySymbol' | 'oisyName'>;

// The symbol and name OISY shows in place of a listed ledger's own, where it has one.
const shownLabels = (
	ledgerCanisterId: LedgerCanisterIdText
): Pick<ListedTokenLabel, 'oisySymbol' | 'oisyName'> => {
	const oisySymbol = CUSTOM_SYMBOLS_BY_LEDGER_CANISTER_ID[ledgerCanisterId];
	const oisyName = CUSTOM_NAMES_BY_LEDGER_CANISTER_ID[ledgerCanisterId];

	return {
		...(nonNullish(oisySymbol) && { oisySymbol: { oisySymbol } }),
		...(nonNullish(oisyName) && { oisyName: { oisyName } })
	};
};

const twinTokenSymbol = (token: Token | undefined): string | undefined =>
	nonNullish(token) && 'twinTokenSymbol' in token && typeof token.twinTokenSymbol === 'string'
		? token.twinTokenSymbol
		: undefined;

/**
 * The Internet Computer ledgers OISY lists, as known without loading anything: ICP, the ck tokens,
 * the SNS tokens and the other ICRC tokens it ships.
 */
export const LISTED_ICRC_LEDGER_CANISTER_IDS: ReadonlySet<LedgerCanisterIdText> = new Set([
	...SUPPORTED_ICP_TOKENS.map(({ ledgerCanisterId }) => ledgerCanisterId),
	...ICRC_TOKENS.map(({ ledgerCanisterId }) => ledgerCanisterId),
	...SNS_BUILTIN_TOKENS.map(({ ledgerCanisterId }) => ledgerCanisterId)
]);

/**
 * The index canister of each ck and SNS ledger OISY lists. The NNS decides what code these ledgers
 * and indexes run: NNS root controls the ck ones, and an SNS cannot upgrade its own ledger or index
 * outside the versions the NNS approved. Their history therefore holds only transfers the account
 * owner, or a spender the owner approved, made.
 */
export const NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS: ReadonlyMap<
	LedgerCanisterIdText,
	IndexCanisterIdText
> = new Map(
	[...PUBLIC_ICRC_TOKENS, ...ICRC_CK_TOKENS, ...SNS_BUILTIN_TOKENS].flatMap(
		({ ledgerCanisterId, indexCanisterId }) =>
			nonNullish(indexCanisterId) ? [[ledgerCanisterId, indexCanisterId]] : []
	)
);

/**
 * The symbols and names of those ledgers and of the native coins of the other networks, as known
 * without loading anything, with the symbol or name OISY shows in place of a ledger's own. A ck
 * token's own name is only on its ledger, so its symbol, which its twin token names, stands in for
 * that name. OISY shows the twin token's name in place of a ck token's own (`mapTokenOisyName`).
 */
export const LISTED_TOKEN_LABELS: readonly ListedTokenLabel[] = [
	...[...SUPPORTED_ICP_TOKENS, ...SNS_BUILTIN_TOKENS, ...ADDITIONAL_ICRC_TOKENS].map(
		({ symbol, name, ledgerCanisterId }) => ({ symbol, name, ...shownLabels(ledgerCanisterId) })
	),
	...[
		...SUPPORTED_BITCOIN_TOKENS,
		...SUPPORTED_ETHEREUM_TOKENS,
		...SUPPORTED_SOLANA_TOKENS,
		...SUPPORTED_XRP_TOKENS,
		...SUPPORTED_EVM_TOKENS
	].map(({ symbol, name }) => ({ symbol, name })),
	...[...PUBLIC_ICRC_TOKENS, ...ICRC_CK_TOKENS].flatMap(({ twinToken }) => {
		const symbol = twinTokenSymbol(twinToken);

		if (!notEmptyString(symbol) || isNullish(twinToken)) {
			return [];
		}

		return [{ symbol, name: symbol, oisyName: { oisyName: twinToken.name } }];
	})
];
