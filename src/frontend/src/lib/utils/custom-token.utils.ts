import type {
	CustomToken,
	// The backend declarations are not exporting Dip721Token because it is structurally identical to ExtV2Token
	ExtV2Token as Dip721Token,
	ErcToken,
	ExtV2Token,
	// The backend declarations are not exporting IcPunksToken because it is structurally identical to ExtV2Token
	ExtV2Token as IcPunksToken,
	// The backend declarations are not exporting Icrc7Token because it is structurally identical to ExtV2Token
	ExtV2Token as Icrc7Token,
	IcrcToken,
	SplToken,
	Token
} from '$declarations/backend/backend.did';
import type { ContractAddress } from '$eth/types/address';
import type { EthereumChainId } from '$eth/types/network';
import type {
	Dip721SaveCustomToken,
	ErcSaveCustomToken,
	ExtSaveCustomToken,
	IcPunksSaveCustomToken,
	Icrc7SaveCustomToken,
	IcrcSaveCustomToken,
	SaveCustomTokenWithKey,
	SplSaveCustomToken
} from '$lib/types/custom-token';
import type { TokenId, TokenStandardCode } from '$lib/types/token';
import { mapCustomTokenSection } from '$lib/utils/custom-token-section.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import type { SolanaChainId } from '$sol/types/network';
import type { SplTokenAddress } from '$sol/types/spl';
import { assertNever, jsonReplacer, nonNullish, toNullable } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';

const toIcrcCustomToken = ({
	ledgerCanisterId,
	indexCanisterId
}: IcrcSaveCustomToken): IcrcToken => ({
	ledger_id: Principal.fromText(ledgerCanisterId),
	index_id: toNullable(
		nonNullish(indexCanisterId) ? Principal.fromText(indexCanisterId) : undefined
	)
});

const toExtV2CustomToken = ({ canisterId }: ExtSaveCustomToken): ExtV2Token => ({
	canister_id: Principal.fromText(canisterId)
});

const toDip721CustomToken = ({ canisterId }: Dip721SaveCustomToken): Dip721Token => ({
	canister_id: Principal.fromText(canisterId)
});

const toIcPunksCustomToken = ({ canisterId }: IcPunksSaveCustomToken): IcPunksToken => ({
	canister_id: Principal.fromText(canisterId)
});

const toIcrc7CustomToken = ({ canisterId }: Icrc7SaveCustomToken): Icrc7Token => ({
	canister_id: Principal.fromText(canisterId)
});

const toErcCustomToken = ({
	address: token_address,
	chainId: chain_id
}: ErcSaveCustomToken): ErcToken => ({
	token_address,
	chain_id
});

const toSplCustomToken = ({
	address: token_address,
	decimals,
	symbol
}: SplSaveCustomToken): SplToken => ({
	token_address,
	decimals: toNullable(decimals),
	symbol: toNullable(symbol)
});

export const toCustomToken = ({
	enabled,
	version,
	section,
	allowExternalContentSource,
	allowedExternalContentSourceUrls,
	...rest
}: SaveCustomTokenWithKey): CustomToken => {
	const toCustomTokenMap = (): Token => {
		const { networkKey } = rest;

		if (networkKey === 'Icrc') {
			return { Icrc: toIcrcCustomToken(rest) };
		}

		if (networkKey === 'ExtV2') {
			return { ExtV2: toExtV2CustomToken(rest) };
		}

		if (networkKey === 'Dip721') {
			return { Dip721: toDip721CustomToken(rest) };
		}

		if (networkKey === 'IcPunks') {
			return { IcPunks: toIcPunksCustomToken(rest) };
		}

		if (networkKey === 'Icrc7') {
			return { Icrc7: toIcrc7CustomToken(rest) };
		}

		if (networkKey === 'Erc20') {
			return { Erc20: toErcCustomToken(rest) };
		}

		if (networkKey === 'Erc4626') {
			return { Erc4626: toErcCustomToken(rest) };
		}

		if (networkKey === 'Erc721') {
			return { Erc721: toErcCustomToken(rest) };
		}

		if (networkKey === 'Erc1155') {
			return { Erc1155: toErcCustomToken(rest) };
		}

		if (networkKey === 'SplMainnet') {
			return { SplMainnet: toSplCustomToken(rest) };
		}

		if (networkKey === 'SplDevnet') {
			return { SplDevnet: toSplCustomToken(rest) };
		}

		assertNever(networkKey, `Unsupported network key: ${networkKey}`);
	};

	return {
		enabled,
		version: toNullable(version),
		token: toCustomTokenMap(),
		section: toNullable(nonNullish(section) ? mapCustomTokenSection(section) : undefined),
		allow_external_content_source: toNullable(allowExternalContentSource),
		allowed_external_content_source_urls: toNullable(allowedExternalContentSourceUrls)
	};
};

// Interned: `parseTokenId` mints a new Symbol per call, which would churn ids on every reload.
const customTokenIdCache = new Map<string, TokenId>();

export const parseCustomTokenId = ({
	identifier,
	chainId,
	standard
}:
	| {
			identifier: ContractAddress['address'];
			chainId: EthereumChainId;
			standard: TokenStandardCode;
	  }
	| {
			identifier: SplTokenAddress;
			chainId: SolanaChainId['chainId'];
			standard: TokenStandardCode;
	  }): TokenId => {
	// The standard splits entries sharing an address, e.g. an ERC-721 and an ERC-1155 collection.
	const key = `custom-token#${standard}#${identifier}#${chainId}`;

	const cachedId = customTokenIdCache.get(key);
	if (nonNullish(cachedId)) {
		return cachedId;
	}

	// The description omits the standard: it feeds the persisted Activity token-filter key.
	const tokenId = parseTokenId(`custom-token#${identifier}#${chainId}`);
	customTokenIdCache.set(key, tokenId);

	return tokenId;
};

// Compared by value: a list read from the cache and one the backend returned are different objects
// even when they hold the same tokens. Keys are sorted, as the cache reader rebuilds some records
// and their key order must not matter. A list that is not known matches none.
export const isSameCustomTokenList = ({
	a,
	b
}: {
	a: CustomToken[] | undefined;
	b: CustomToken[] | undefined;
}): boolean => {
	const serialize = (tokens: CustomToken[]): string =>
		JSON.stringify(tokens, (key: string, value: unknown): unknown => {
			const replaced: unknown = jsonReplacer(key, value);

			return nonNullish(replaced) && typeof replaced === 'object' && !Array.isArray(replaced)
				? Object.fromEntries(
						Object.entries(replaced).sort(([left], [right]) => left.localeCompare(right))
					)
				: replaced;
		});

	return nonNullish(a) && nonNullish(b) && serialize(a) === serialize(b);
};
