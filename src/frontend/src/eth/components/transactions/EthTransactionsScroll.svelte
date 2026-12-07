<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import type { Snippet } from 'svelte';
	import type { TokenId as BackendTokenId } from '$declarations/backend/backend.did';
	import {
		ethTransactionsInitialized,
		sortedEthTransactions
	} from '$eth/derived/eth-transactions.derived';
	import { loadNextErc20UserTransactions } from '$eth/services/erc20-user-transactions.services';
	import {
		getEthBackendPaginationCursor,
		loadNextEthUserTransactions
	} from '$eth/services/eth-user-transactions.services';
	import type { Erc20Token } from '$eth/types/erc20';
	import { isTokenErc20 } from '$eth/utils/erc20.utils';
	import { isTokenEthereumNative } from '$eth/utils/native-token.utils';
	import { isEthHistoryRow } from '$eth/utils/transactions.utils';
	import { erc20BackendTokenId } from '$eth/utils/user-transactions.utils';
	import InfiniteScroll from '$lib/components/ui/InfiniteScroll.svelte';
	import { ethAddress } from '$lib/derived/address.derived';
	import { authIdentity } from '$lib/derived/auth.derived';
	import type { Token } from '$lib/types/token';
	import { last } from '$lib/utils/array.utils';
	import { isNetworkEthereum } from '$lib/utils/network.utils';

	interface Props {
		token: Token;
		children: Snippet;
	}

	let { token, children }: Props = $props();

	let disableInfiniteScroll = $state(false);

	// ERC-4626 shares the ERC-20 transfer shape but has its own standard code, so it never matches
	// here and its list still stays where the loader left it.
	let erc20Token: Erc20Token | undefined = $derived(isTokenErc20(token) ? token : undefined);

	// Sorted newest-first, so the last entry sits at the oldest block the UI has. Native ETH takes only
	// the rows from the history: a row the send flow added can carry the block it was already mined in,
	// but not the rows below it.
	let oldestLoadedBlockNumber = $derived(
		last(
			nonNullish(erc20Token)
				? $sortedEthTransactions
				: $sortedEthTransactions.filter(isEthHistoryRow)
		)?.data.blockNumber
	);

	// The ERC-20 loader pages from the oldest row on screen, so it waits for one. The native one
	// carries on from where Etherscan's lists stopped: the newest rows can all be transactions that
	// failed, which leaves the list empty while the history goes on.
	let waitsForRow = $derived(nonNullish(erc20Token) && isNullish(oldestLoadedBlockNumber));

	// The cache can show the list before the address is known, and a page asked without one ends the
	// history. The browser calls back only when the end of the list comes into view or leaves it, and
	// the end of a short list stays in view while rows come in. Disabled until both are there, the
	// scroll observes the end of the list again once they are.
	let disabled = $derived(disableInfiniteScroll || isNullish($ethAddress) || waitsForRow);

	let transactionTokenId: BackendTokenId | undefined = $derived(
		nonNullish(erc20Token)
			? erc20BackendTokenId(erc20Token)
			: isNetworkEthereum(token.network) && isTokenEthereumNative(token)
				? { EvmNative: token.network.chainId }
				: undefined
	);

	// Resolves whether the history moved on, because neither rows the micro-transaction filter hides
	// nor a page that brings no row move the end of the list: it stays on screen, and over an empty
	// list there is nothing to scroll away and back. A failed page resolves `false` so it is not
	// retried at once, and the end disables the scroll.
	const onIntersect = async (): Promise<boolean> => {
		if (isNullish(transactionTokenId)) {
			disableInfiniteScroll = true;

			return false;
		}

		// Until the first load has written the token's list, paging would race it for the same rows.
		if (!$ethTransactionsInitialized) {
			return false;
		}

		if (waitsForRow) {
			return false;
		}

		const { hasMore, err } = nonNullish(erc20Token)
			? await loadNextErc20UserTransactions({
					identity: $authIdentity,
					address: $ethAddress,
					transactionTokenId,
					token: erc20Token,
					tokenId: token.id,
					networkId: token.network.id,
					oldestLoadedBlockNumber
				})
			: await loadNextEthUserTransactions({
					identity: $authIdentity,
					address: $ethAddress,
					transactionTokenId,
					tokenId: token.id,
					networkId: token.network.id,
					cursor: getEthBackendPaginationCursor(token.id),
					oldestLoadedBlockNumber
				});

		// A failed page leaves the scroll enabled, so the next time the end of the list comes into view
		// it asks again. Resolving without progress keeps `InfiniteScroll` from retrying meanwhile.
		if (nonNullish(err)) {
			return false;
		}

		if (!hasMore) {
			disableInfiniteScroll = true;
		}

		return hasMore;
	};
</script>

<InfiniteScroll {disabled} {onIntersect}>
	{@render children()}
</InfiniteScroll>
