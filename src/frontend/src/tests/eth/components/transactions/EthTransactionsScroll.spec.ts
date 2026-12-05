import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { BASE_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens.eth.env';
import EthTransactionsScroll from '$eth/components/transactions/EthTransactionsScroll.svelte';
import * as erc20UserTransactionsServices from '$eth/services/erc20-user-transactions.services';
import * as ethUserTransactionsServices from '$eth/services/eth-user-transactions.services';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import { ethAddressStore } from '$lib/stores/address.store';
import { token } from '$lib/stores/token.store';
import type { TokenId } from '$lib/types/token';
import type { Transaction } from '$lib/types/transaction';
import { AZUKI_ELEMENTAL_BEANS_TOKEN } from '$tests/mocks/erc721-tokens.mock';
import { createMockEthTransactions } from '$tests/mocks/eth-transactions.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import {
	IntersectionObserverActive,
	IntersectionObserverDeferred,
	IntersectionObserverManual,
	IntersectionObserverPassive
} from '$tests/mocks/infinite-scroll.mock';
import { mockSnippet } from '$tests/mocks/snippet.mock';
import { runResolvedPromises } from '$tests/utils/timers.test-utils';
import { render, waitFor } from '@testing-library/svelte';
import type { MockInstance } from 'vitest';

describe('EthTransactionsScroll', () => {
	const mockToken = BASE_ETH_TOKEN;

	// Descending block numbers: the oldest entry is the one the next page continues from.
	const mockTransactions: Transaction[] = createMockEthTransactions(3).map(
		(transaction, index) => ({
			...transaction,
			blockNumber: 300 - index * 100
		})
	);

	const oldestLoadedBlockNumber = 100;

	let loadNextSpy: MockInstance;
	let loadNextErc20Spy: MockInstance;

	const setTransactions = ({ tokenId }: { tokenId: TokenId }) => {
		ethTransactionsStore.set({
			tokenId,
			transactions: mockTransactions.map((transaction) => ({
				data: transaction,
				certified: false
			}))
		});
	};

	beforeAll(() => {
		Object.defineProperty(window, 'IntersectionObserver', {
			writable: true,
			configurable: true,
			value: IntersectionObserverActive
		});
	});

	beforeEach(() => {
		vi.clearAllMocks();

		ethTransactionsStore.reinitialize();

		token.set(mockToken);

		ethAddressStore.set({ data: mockEthAddress, certified: false });

		// A page that moved the history on asks for the next one at once while the end of the list stays
		// on screen, and the observer here says it is on screen every time. Without an end the tests
		// would page forever.
		loadNextSpy = vi
			.spyOn(ethUserTransactionsServices, 'loadNextEthUserTransactions')
			.mockResolvedValue({ hasMore: false });

		loadNextErc20Spy = vi
			.spyOn(erc20UserTransactionsServices, 'loadNextErc20UserTransactions')
			.mockResolvedValue({ hasMore: false });

		setTransactions({ tokenId: mockToken.id });
	});

	afterAll(() => (global.IntersectionObserver = IntersectionObserverPassive));

	it('should ask for the page below the oldest transaction on screen', () => {
		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		expect(loadNextSpy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				transactionTokenId: { EvmNative: BASE_NETWORK.chainId },
				tokenId: mockToken.id,
				networkId: mockToken.network.id,
				oldestLoadedBlockNumber
			})
		);
	});

	it('should pass the stored backend cursor', () => {
		ethUserTransactionsServices.setEthBackendPaginationCursor({
			tokenId: mockToken.id,
			nextStart: 77n
		});

		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		expect(loadNextSpy).toHaveBeenCalledWith(expect.objectContaining({ cursor: 77n }));

		ethUserTransactionsServices.setEthBackendPaginationCursor({
			tokenId: mockToken.id,
			nextStart: undefined
		});
	});

	// The cache can show the list before the address is known, and a page asked without one ends the
	// history.
	it('should ask for the first page once the address is known', async () => {
		ethAddressStore.reset();

		ethTransactionsStore.set({ tokenId: mockToken.id, transactions: [] });

		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		await runResolvedPromises();

		expect(loadNextSpy).not.toHaveBeenCalled();

		ethAddressStore.set({ data: mockEthAddress, certified: false });

		await waitFor(() => expect(loadNextSpy).toHaveBeenCalledOnce());
	});

	it('should not load anything before the first load has written the list', () => {
		ethTransactionsStore.reinitialize();

		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		expect(loadNextSpy).not.toHaveBeenCalled();
	});

	// The newest rows can all be transactions that failed, which the list leaves out. The native
	// loader carries on from where Etherscan's lists stopped, so it does not need a row to page from.
	it('should page the native history when its list is empty', () => {
		ethTransactionsStore.set({ tokenId: mockToken.id, transactions: [] });

		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		expect(loadNextSpy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				tokenId: mockToken.id,
				oldestLoadedBlockNumber: undefined
			})
		);
	});

	// A row the send flow added can carry the block it was already mined in, but not the rows below it.
	it('should page the native history from the newest page when its list holds only a send', () => {
		ethTransactionsStore.set({
			tokenId: mockToken.id,
			transactions: [
				{ data: { ...mockTransactions[2], pendingTimestamp: Date.now() }, certified: false }
			]
		});

		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		expect(loadNextSpy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				tokenId: mockToken.id,
				oldestLoadedBlockNumber: undefined
			})
		);
	});

	// Neither a page that brought no row nor rows the micro-transaction filter hides move the end of
	// the list, and over an empty list there is nothing to scroll away and back.
	it('should ask again after a page that moved the history on, even when the list stays empty', async () => {
		ethTransactionsStore.set({ tokenId: mockToken.id, transactions: [] });

		loadNextSpy.mockResolvedValueOnce({ hasMore: true });

		render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

		await waitFor(() => expect(loadNextSpy).toHaveBeenCalledTimes(2));
	});

	it('should not page an ERC20 list that is empty', () => {
		token.set(USDC_TOKEN);

		ethTransactionsStore.set({ tokenId: USDC_TOKEN.id, transactions: [] });

		render(EthTransactionsScroll, { token: USDC_TOKEN, children: mockSnippet });

		expect(loadNextErc20Spy).not.toHaveBeenCalled();
	});

	it('should page an ERC20 token through its own loader', () => {
		token.set(USDC_TOKEN);

		setTransactions({ tokenId: USDC_TOKEN.id });

		render(EthTransactionsScroll, { token: USDC_TOKEN, children: mockSnippet });

		expect(loadNextSpy).not.toHaveBeenCalled();

		expect(loadNextErc20Spy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				transactionTokenId: { Erc20: [USDC_TOKEN.address, USDC_TOKEN.network.chainId] },
				token: USDC_TOKEN,
				tokenId: USDC_TOKEN.id,
				networkId: USDC_TOKEN.network.id,
				oldestLoadedBlockNumber
			})
		);
	});

	it('should not load anything for a token whose history is not the chain history', () => {
		// ERC-721 history comes from `tokennfttx`, which neither of these paths queries.
		token.set(AZUKI_ELEMENTAL_BEANS_TOKEN);

		setTransactions({ tokenId: AZUKI_ELEMENTAL_BEANS_TOKEN.id });

		render(EthTransactionsScroll, { token: AZUKI_ELEMENTAL_BEANS_TOKEN, children: mockSnippet });

		expect(loadNextSpy).not.toHaveBeenCalled();
		expect(loadNextErc20Spy).not.toHaveBeenCalled();
	});

	// A browser calls back only when the end of the list comes into view or leaves it, and the end of a
	// short list stays in view while rows come in.
	describe('when the browser calls back in a later task', () => {
		beforeEach(() => {
			window.IntersectionObserver = IntersectionObserverDeferred;
		});

		afterEach(() => {
			window.IntersectionObserver = IntersectionObserverActive;
		});

		// The ERC-20 loader pages from the oldest row on screen, and the cache can write the list empty.
		it('should page an ERC20 list once a row comes in', async () => {
			token.set(USDC_TOKEN);

			ethTransactionsStore.set({ tokenId: USDC_TOKEN.id, transactions: [] });

			render(EthTransactionsScroll, { token: USDC_TOKEN, children: mockSnippet });

			await runResolvedPromises();

			expect(loadNextErc20Spy).not.toHaveBeenCalled();

			setTransactions({ tokenId: USDC_TOKEN.id });

			await waitFor(() =>
				expect(loadNextErc20Spy).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ oldestLoadedBlockNumber })
				)
			);
		});
	});

	describe('when the end of the list comes back into view', () => {
		const { enterView } = IntersectionObserverManual;

		beforeEach(() => {
			window.IntersectionObserver = IntersectionObserverManual;
		});

		afterEach(() => {
			window.IntersectionObserver = IntersectionObserverActive;
		});

		it('should stop asking once the history runs out', async () => {
			loadNextSpy.mockResolvedValue({ hasMore: false });

			render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

			await waitFor(() => expect(loadNextSpy).toHaveBeenCalledOnce());

			await runResolvedPromises();

			enterView();

			expect(loadNextSpy).toHaveBeenCalledOnce();
		});

		// Ending the scroll on a failed page hid the rest of the history until the page was left.
		it('should ask again after a failed page, but not on its own', async () => {
			loadNextSpy.mockResolvedValueOnce({ hasMore: false, err: new Error('Etherscan down') });

			render(EthTransactionsScroll, { token: mockToken, children: mockSnippet });

			await waitFor(() => expect(loadNextSpy).toHaveBeenCalledOnce());

			await runResolvedPromises();

			expect(loadNextSpy).toHaveBeenCalledOnce();

			enterView();

			await waitFor(() => expect(loadNextSpy).toHaveBeenCalledTimes(2));
		});

		it('should ask again after a failed ERC20 page', async () => {
			token.set(USDC_TOKEN);

			setTransactions({ tokenId: USDC_TOKEN.id });

			loadNextErc20Spy.mockResolvedValueOnce({ hasMore: false, err: new Error('Etherscan down') });

			render(EthTransactionsScroll, { token: USDC_TOKEN, children: mockSnippet });

			await waitFor(() => expect(loadNextErc20Spy).toHaveBeenCalledOnce());

			await runResolvedPromises();

			enterView();

			await waitFor(() => expect(loadNextErc20Spy).toHaveBeenCalledTimes(2));
		});
	});
});
