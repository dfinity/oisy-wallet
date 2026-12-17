import { ETHEREUM_TOKEN, ETHEREUM_TOKEN_ID } from '$env/tokens/tokens.eth.env';
import EthTransactions from '$eth/components/transactions/EthTransactions.svelte';
import * as ethUserTransactionsServices from '$eth/services/eth-user-transactions.services';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import { NO_TRANSACTIONS_PLACEHOLDER } from '$lib/constants/test-ids.constants';
import { ethAddressStore } from '$lib/stores/address.store';
import { token } from '$lib/stores/token.store';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { createMockEthTransactions } from '$tests/mocks/eth-transactions.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import {
	IntersectionObserverActive,
	IntersectionObserverPassive
} from '$tests/mocks/infinite-scroll.mock';
import { mockPage } from '$tests/mocks/page.store.mock';
import { render } from '@testing-library/svelte';
import type { MockInstance } from 'vitest';

describe('EthTransactions', () => {
	let loadNextSpy: MockInstance;

	beforeAll(() => {
		Object.defineProperty(window, 'IntersectionObserver', {
			writable: true,
			configurable: true,
			value: IntersectionObserverActive
		});
	});

	beforeEach(() => {
		vi.clearAllMocks();

		mockAuthStore();

		mockPage.reset();
		mockPage.mockToken(ETHEREUM_TOKEN);

		token.set(ETHEREUM_TOKEN);

		ethAddressStore.set({ data: mockEthAddress, certified: false });

		ethTransactionsStore.reinitialize();

		loadNextSpy = vi
			.spyOn(ethUserTransactionsServices, 'loadNextEthUserTransactions')
			.mockResolvedValue({ hasMore: false });
	});

	afterAll(() => (global.IntersectionObserver = IntersectionObserverPassive));

	// The newest rows can all be transactions that failed, which the list leaves out, so a list the
	// first load wrote empty is not the end of the history.
	it('should page the history further back when the list is empty', () => {
		ethTransactionsStore.set({ tokenId: ETHEREUM_TOKEN_ID, transactions: [] });

		const { getByTestId } = render(EthTransactions);

		expect(loadNextSpy).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ tokenId: ETHEREUM_TOKEN_ID })
		);
		expect(getByTestId(NO_TRANSACTIONS_PLACEHOLDER)).toBeInTheDocument();
	});

	it('should show the transactions it holds, without the placeholder', () => {
		ethTransactionsStore.set({
			tokenId: ETHEREUM_TOKEN_ID,
			transactions: createMockEthTransactions(1).map((data) => ({ data, certified: false }))
		});

		const { queryByTestId } = render(EthTransactions);

		expect(queryByTestId(NO_TRANSACTIONS_PLACEHOLDER)).not.toBeInTheDocument();
	});

	it('should not page before the first load has written the list', () => {
		render(EthTransactions);

		expect(loadNextSpy).not.toHaveBeenCalled();
	});
});
