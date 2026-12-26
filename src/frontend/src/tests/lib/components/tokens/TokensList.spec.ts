import { goto } from '$app/navigation';
import { btcUnverifiedBalancesStore } from '$btc/stores/btc-unverified-balances.store';
import TokensList from '$lib/components/tokens/TokensList.svelte';
import { ZERO } from '$lib/constants/app.constants';
import { AppPath } from '$lib/constants/routes.constants';
import { BTC_UNVERIFIED_BALANCE_INFO, TOKEN_CARD } from '$lib/constants/test-ids.constants';
import * as earningDerived from '$lib/derived/earning.derived';
import { TokenCategoryTagValue, TokenTagType } from '$lib/enums/token-tag';
import { hideTokenCategoryFilterStore, tokenCategoryFilterStore } from '$lib/stores/settings.store';
import { tokenListStore } from '$lib/stores/token-list.store';
import type { Token } from '$lib/types/token';
import type { TokenToggleable } from '$lib/types/token-toggleable';
import { formatStakeApyNumber } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { transactionsUrl } from '$lib/utils/nav.utils';
import type { filterTokenGroups } from '$lib/utils/token-group.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import en from '$tests/mocks/i18n.mock';
import { mockValidIcrcToken } from '$tests/mocks/ic-tokens.mock';
import { mockValidToken } from '$tests/mocks/tokens.mock';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { readable } from 'svelte/store';

const mockStores = vi.hoisted(() => ({
	setAllFungibleNetworkTokens: (_v: Token[]) => {},
	setSortedTokens: (_v: unknown[]) => {}
}));

vi.mock('$app/navigation', () => ({
	goto: vi.fn()
}));

vi.mock('$lib/derived/all-network-tokens.derived', async () => {
	const { writable } = await import('svelte/store');
	const store = writable<Token[]>([]);
	mockStores.setAllFungibleNetworkTokens = (v) => store.set(v);
	return { allFungibleNetworkTokens: store };
});

vi.mock('$lib/derived/network-tokens-ui.derived', async () => {
	const { writable } = await import('svelte/store');
	const store = writable<unknown[]>([]);
	mockStores.setSortedTokens = (v) => store.set(v);
	return { sortedEnabledNetworkTokenUiOrGroupUi: store };
});

vi.mock(import('$lib/utils/token-group.utils'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		filterTokenGroups: vi
			.fn<typeof filterTokenGroups>()
			.mockImplementation(({ groupedTokens }) => groupedTokens)
	};
});

describe('TokensList', () => {
	const mkToggleableToken = ({
		category,
		enabled
	}: {
		category: TokenCategoryTagValue;
		enabled: boolean;
	}): TokenToggleable<Token> => ({
		...mockValidToken,
		tags: [{ type: TokenTagType.CATEGORY, value: category }],
		enabled
	});

	beforeEach(() => {
		vi.clearAllMocks();

		hideTokenCategoryFilterStore.reset({ key: 'hide-token-category-filter' });
		tokenCategoryFilterStore.reset({ key: 'token-category-filter' });
		tokenListStore.set({ filter: '' });

		mockStores.setSortedTokens([]);
		mockStores.setAllFungibleNetworkTokens([]);
	});

	describe('two tokens with the same symbol on one network', () => {
		it('should show both', async () => {
			const listed = { ...mockValidIcrcToken, id: parseTokenId('ckBTC'), symbol: 'ckBTC' };
			const other = {
				...listed,
				id: parseTokenId('ckBTC'),
				ledgerCanisterId: 'rrkah-fqaaa-aaaaa-aaaaq-cai'
			};

			mockStores.setSortedTokens([{ token: listed }, { token: other }]);

			const { getAllByText } = render(TokensList);

			await waitFor(() => expect(getAllByText('ckBTC').length).toBeGreaterThanOrEqual(2));
		});
	});

	describe('category filter placeholder', () => {
		it('should show lowercased category name in the placeholder title', async () => {
			tokenCategoryFilterStore.set({
				key: 'token-category-filter',
				value: { value: TokenCategoryTagValue.STABLECOIN }
			});

			const { container } = render(TokensList);

			await waitFor(() => {
				const title = container.querySelector('p.font-bold');

				expect(title).not.toBeNull();
				expect(title?.textContent).toContain(
					en.token_tag.category.stablecoin.toLocaleLowerCase('en')
				);
			});
		});

		it('should use the proper label text when disabledCategoryTokenCount is 0', async () => {
			tokenCategoryFilterStore.set({
				key: 'token-category-filter',
				value: { value: TokenCategoryTagValue.CRYPTO }
			});

			const { container } = render(TokensList);

			await waitFor(() => {
				const title = container.querySelector('p.font-bold');

				expect(title).not.toBeNull();
				expect(title?.textContent).toContain(en.token_tag.category.crypto.toLocaleLowerCase('en'));
				expect(title?.textContent).toContain('in the selected network');
			});
		});

		it('should use the in-sentence form of Compute in the placeholder title', async () => {
			tokenCategoryFilterStore.set({
				key: 'token-category-filter',
				value: { value: TokenCategoryTagValue.COMPUTE }
			});

			const { container } = render(TokensList);

			await waitFor(() => {
				const title = container.querySelector('p.font-bold');

				expect(title).not.toBeNull();
				expect(title?.textContent).toBe(
					en.tokens.text.no_tokens_for_asset_type_zero_tokens.replace(
						'$asset_type',
						en.token_tag.category_in_sentence.compute
					)
				);
			});
		});

		it('should use the proper label text when there are disabled tokens to enable', async () => {
			const disabledStablecoin = mkToggleableToken({
				category: TokenCategoryTagValue.STABLECOIN,
				enabled: false
			});

			mockStores.setAllFungibleNetworkTokens([disabledStablecoin]);

			tokenCategoryFilterStore.set({
				key: 'token-category-filter',
				value: { value: TokenCategoryTagValue.STABLECOIN }
			});

			const { container } = render(TokensList);

			await waitFor(() => {
				const title = container.querySelector('p.font-bold');

				expect(title).not.toBeNull();
				expect(title?.textContent).toContain(
					en.token_tag.category.stablecoin.toLocaleLowerCase('en')
				);
				expect(title?.textContent).toContain('in your wallet');
			});
		});

		it('should show description with token count when there are disabled tokens to enable', async () => {
			const disabledTokens = [
				mkToggleableToken({ category: TokenCategoryTagValue.COMMODITY, enabled: false }),
				mkToggleableToken({ category: TokenCategoryTagValue.COMMODITY, enabled: false })
			];

			mockStores.setAllFungibleNetworkTokens(disabledTokens);

			tokenCategoryFilterStore.set({
				key: 'token-category-filter',
				value: { value: TokenCategoryTagValue.COMMODITY }
			});

			const { container } = render(TokensList);

			await waitFor(() => {
				expect(container).toHaveTextContent('2 supported tokens');
				expect(container.querySelector('strong')).toBeInTheDocument();
			});
		});

		it('should not show description when there are no disabled tokens to enable', async () => {
			tokenCategoryFilterStore.set({
				key: 'token-category-filter',
				value: { value: TokenCategoryTagValue.STOCK }
			});

			const { container } = render(TokensList);

			await waitFor(() => {
				const title = container.querySelector('p.font-bold');

				expect(title).not.toBeNull();
			});

			const paragraphs = container.querySelectorAll('p');

			expect(paragraphs).toHaveLength(1);
		});
	});

	describe('top-rate tag on a token', () => {
		const token = mockValidIcrcToken;
		const rowTestId = `${TOKEN_CARD}-${token.symbol}-${token.network.id.description}`;

		const label = `${formatStakeApyNumber(6.47)}% ${en.earning.card_fields.apy}`;
		const tagName = replacePlaceholders(en.earning.text.top_rate_tag, { $apy: label });

		beforeEach(() => {
			vi.spyOn(earningDerived, 'earningTopRateApyByTokenId', 'get').mockReturnValue(
				readable(new Map([[token.id, 6.47]]))
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('shows the top rate on a token the user holds', async () => {
			mockStores.setSortedTokens([{ token: { ...token, balance: 1n } }]);

			const { findByRole } = render(TokensList);

			await expect(findByRole('button', { name: tagName })).resolves.toHaveTextContent(label);
		});

		it('shows no top rate on a token the user does not hold', async () => {
			mockStores.setSortedTokens([{ token: { ...token, balance: ZERO } }]);

			const { findByTestId, queryByRole } = render(TokensList);

			await findByTestId(rowTestId);

			expect(queryByRole('button', { name: tagName })).not.toBeInTheDocument();
		});

		it('opens the Earn page from the tag and the token from the rest of the row', async () => {
			mockStores.setSortedTokens([{ token: { ...token, balance: 1n } }]);

			const { findByRole, getByTestId } = render(TokensList);

			await fireEvent.click(await findByRole('button', { name: tagName }));

			expect(goto).toHaveBeenCalledExactlyOnceWith(AppPath.Earn);

			vi.mocked(goto).mockClear();

			await fireEvent.click(getByTestId(rowTestId));

			expect(goto).toHaveBeenCalledExactlyOnceWith(transactionsUrl({ token }));
		});
	});

	describe('unverified balance on a token', () => {
		const token = mockValidIcrcToken;
		const rowTestId = `${TOKEN_CARD}-${token.symbol}-${token.network.id.description}`;

		afterEach(() => {
			btcUnverifiedBalancesStore.reset(token.id);
		});

		it('shows no info button while the balance is verified', async () => {
			mockStores.setSortedTokens([{ token }]);

			const { findByTestId, queryByTestId } = render(TokensList);

			await findByTestId(rowTestId);

			expect(queryByTestId(BTC_UNVERIFIED_BALANCE_INFO)).not.toBeInTheDocument();
		});

		it('opens the info from the button and the token from the rest of the row', async () => {
			btcUnverifiedBalancesStore.set({ tokenId: token.id, unverified: true });

			mockStores.setSortedTokens([{ token }]);

			const { findByTestId, getByTestId } = render(TokensList);

			const info = await findByTestId(BTC_UNVERIFIED_BALANCE_INFO);

			await fireEvent.click(info);

			expect(info).toHaveAttribute('aria-expanded', 'true');
			expect(goto).not.toHaveBeenCalled();

			await fireEvent.click(getByTestId(rowTestId));

			expect(goto).toHaveBeenCalledExactlyOnceWith(transactionsUrl({ token }));
		});
	});
});
