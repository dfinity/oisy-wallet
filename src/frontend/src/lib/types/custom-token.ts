import type {
	CustomToken as BackendCustomToken,
	Token as BackendToken
} from '$declarations/backend/backend.did';
import type { Erc20Token } from '$eth/types/erc20';
import type { Dip721Token } from '$icp/types/dip721-token';
import type { ExtToken } from '$icp/types/ext-token';
import type { IcToken } from '$icp/types/ic-token';
import type { IcPunksToken } from '$icp/types/icpunks-token';
import type { Icrc7Token } from '$icp/types/icrc7-token';
import type { Token } from '$lib/types/token';
import type { CustomTokenState, TokenToggleable } from '$lib/types/token-toggleable';
import type { SplToken } from '$sol/types/spl';
import type { QueryAndUpdateRequestParams } from '@dfinity/utils';

type CustomTokenNetworkKeys = BackendToken extends infer T
	? T extends Record<string, unknown>
		? keyof T
		: never
	: never;

export type TokenVariant<K extends CustomTokenNetworkKeys, T> = T & { networkKey: K };

export type IcrcSaveCustomToken = Pick<IcToken, 'ledgerCanisterId' | 'indexCanisterId'>;

export type ExtSaveCustomToken = Pick<ExtToken, 'canisterId'>;

export type Dip721SaveCustomToken = Pick<Dip721Token, 'canisterId'>;

export type IcPunksSaveCustomToken = Pick<IcPunksToken, 'canisterId'>;

export type Icrc7SaveCustomToken = Pick<Icrc7Token, 'canisterId'>;

export type ErcSaveCustomToken = Pick<Erc20Token, 'address'> &
	Pick<Erc20Token['network'], 'chainId'>;

export type SplSaveCustomToken = Pick<SplToken, 'address' | 'decimals' | 'symbol'>;

export type SaveCustomToken = CustomTokenState &
	(
		| IcrcSaveCustomToken
		| ExtSaveCustomToken
		| Dip721SaveCustomToken
		| IcPunksSaveCustomToken
		| Icrc7SaveCustomToken
		| ErcSaveCustomToken
		| SplSaveCustomToken
	);

export type SaveCustomTokenWithKey = CustomTokenState &
	(
		| TokenVariant<'Icrc', IcrcSaveCustomToken>
		| TokenVariant<'Erc20' | 'Erc721' | 'Erc1155' | 'Erc4626', ErcSaveCustomToken>
		| TokenVariant<'SplDevnet' | 'SplMainnet', SplSaveCustomToken>
		| TokenVariant<'ExtV2', ExtSaveCustomToken>
		| TokenVariant<'Dip721', Dip721SaveCustomToken>
		| TokenVariant<'IcPunks', IcPunksSaveCustomToken>
		| TokenVariant<'Icrc7', Icrc7SaveCustomToken>
	);

export type SaveCustomErcVariant = CustomTokenState &
	TokenVariant<'Erc20' | 'Erc721' | 'Erc1155' | 'Erc4626', ErcSaveCustomToken>;
export type SaveCustomErc721Variant = CustomTokenState & TokenVariant<'Erc721', ErcSaveCustomToken>;
export type SaveCustomErc1155Variant = CustomTokenState &
	TokenVariant<'Erc1155', ErcSaveCustomToken>;
export type SaveCustomExtVariant = CustomTokenState & TokenVariant<'ExtV2', ExtSaveCustomToken>;
export type SaveCustomIcrc7Variant = CustomTokenState & TokenVariant<'Icrc7', Icrc7SaveCustomToken>;

export type CustomToken<T extends Token> = TokenToggleable<T>;

export type LoadCustomTokenParams = QueryAndUpdateRequestParams & {
	tokens?: BackendCustomToken[];
	useCache?: boolean;
	// The refresh that loaded `tokens`, from `startCustomTokensRefresh`: once a later refresh is
	// accepted, the processors leave the stores to it.
	refresh?: number;
};

// The ERC and SPL processors keep the response of an uncertified call and reuse it for the next
// certified one with the same list. With `reuseQueryResponse` off, a call neither reuses nor keeps
// that response, so a caller with its own list does not mix with other refreshes.
export type ProcessCustomTokenParams = LoadCustomTokenParams & {
	reuseQueryResponse?: boolean;
};
