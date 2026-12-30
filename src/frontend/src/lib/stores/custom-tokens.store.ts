import type { Erc20Token } from '$eth/types/erc20';
import { isTokenErc } from '$eth/utils/erc.utils';
import type { ExtToken } from '$icp/types/ext-token';
import type { IcToken } from '$icp/types/ic-token';
import { isTokenIcNft } from '$icp/utils/ic-nft.utils';
import { isTokenIc } from '$icp/utils/icrc.utils';
import type { CustomToken } from '$lib/types/custom-token';
import type { CertifiedData } from '$lib/types/store';
import type { Token, TokenId } from '$lib/types/token';
import type { SplToken } from '$sol/types/spl';
import { isTokenSpl } from '$sol/utils/spl.utils';
import type { Nullish } from '@dfinity/zod-schemas';
import { writable, type Readable } from 'svelte/store';

type CertifiedCustomTokensData<T extends Token> = Nullish<CertifiedData<CustomToken<T>>[]>;

export interface CertifiedCustomTokensStore<T extends Token> extends Readable<
	CertifiedCustomTokensData<T>
> {
	setAll: (tokens: CertifiedData<CustomToken<T>>[]) => void;
	reset: (tokenId: TokenId) => void;
	resetByIdentifier: (identifier: Identifier) => void;
	resetAll: () => void;
}

type Identifier =
	| `${Erc20Token['address']}${'#'}${Erc20Token['network']['chainId']}`
	| SplToken['address']
	| IcToken['ledgerCanisterId']
	| ExtToken['canisterId'];

export const initCertifiedCustomTokensStore = <
	T extends Token
>(): CertifiedCustomTokensStore<T> => {
	const { subscribe, update, set } = writable<CertifiedCustomTokensData<T>>(undefined);

	const getIdentifier = <T extends Token>(token: T): Identifier | TokenId =>
		isTokenSpl(token)
			? token.address
			: isTokenErc(token)
				? `${token.address}#${token.network.chainId}`
				: isTokenIcNft(token)
					? token.canisterId
					: isTokenIc(token)
						? token.ledgerCanisterId
						: token.id;

	// An IC token whose index changed is a new source of transactions. It gets a new id, so its
	// worker restarts on the new index, and the transactions loaded from the old one stay under an
	// id no token has: neither the transaction cache nor the known destinations read them.
	const hasSameIndex = <T extends Token>({ current, next }: { current: T; next: T }): boolean =>
		!isTokenIc(current) || !isTokenIc(next) || current.indexCanisterId === next.indexCanisterId;

	return {
		setAll: (tokens: CertifiedData<CustomToken<T>>[]) =>
			update((state) => {
				// A single incoming batch can itself contain more than one entry for the same
				// identifier - e.g. a curated `metadataOnly` token enriching two saved custom-token
				// records that only differ by address casing collapses both onto the same curated
				// definition. Keeping every entry as-is would push two records sharing the exact
				// same `id` Symbol into the store, which breaks any keyed `{#each}` rendering it.
				// Last one per identifier wins, mirroring the semantics of two sequential `setAll` calls.
				const dedupedTokens = Array.from(
					new Map(tokens.map((token) => [getIdentifier(token.data), token])).values()
				);

				const incomingIdentifiers = new Set(dedupedTokens.map(({ data }) => getIdentifier(data)));

				return [
					...(state ?? []).filter(({ data }) => !incomingIdentifiers.has(getIdentifier(data))),
					...dedupedTokens.map(({ data, certified }) => ({
						certified,
						data: {
							...data,
							// We are using Symbols as key IDs for the tokens, which is ideal for our use case due to their uniqueness. This ensures that even if two coins fetched dynamically have the same symbol or name, they will be used correctly.
							// However, this approach presents a challenge with ERC20 tokens, which need to be loaded twice - once with a query and once with an update. When they are loaded the second time, the existing Symbol should be reused to ensure they are identified as the same token.
							id:
								(state ?? []).find(
									({ data: stateData }) =>
										getIdentifier(stateData) === getIdentifier(data) &&
										hasSameIndex({ current: stateData, next: data })
								)?.data.id ?? data.id
						}
					}))
				];
			}),
		reset: (tokenId: TokenId) =>
			update((state) => [...(state ?? []).filter(({ data: { id } }) => id !== tokenId)]),
		resetByIdentifier: (identifier: Identifier) =>
			update((state) => [
				...(state ?? []).filter(({ data }) => getIdentifier(data) !== identifier)
			]),
		resetAll: () => set(null),
		subscribe
	};
};
