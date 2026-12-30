import { goto } from '$app/navigation';
import { btcUnverifiedBalancesStore } from '$btc/stores/btc-unverified-balances.store';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import TokenGroupCard from '$lib/components/tokens/TokenGroupCard.svelte';
import { ZERO } from '$lib/constants/app.constants';
import { AppPath } from '$lib/constants/routes.constants';
import { BTC_UNVERIFIED_BALANCE_INFO } from '$lib/constants/test-ids.constants';
import * as earningDerived from '$lib/derived/earning.derived';
import { TokenCategoryTagValue, TokenTagType } from '$lib/enums/token-tag';
import { hideTokenCategoryFilterStore, tokenCategoryFilterStore } from '$lib/stores/settings.store';
import { tokenGroupStore } from '$lib/stores/token-group.store';
import { tokenListStore } from '$lib/stores/token-list.store';
import type { TokenUi } from '$lib/types/token-ui';
import type { TokenUiGroup } from '$lib/types/token-ui-group';
import { formatStakeApyNumber } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { parseTokenGroupId } from '$lib/validation/token-group.validation';
import { parseTokenId } from '$lib/validation/token.validation';
import en from '$tests/mocks/i18n.mock';
import { mockValidToken } from '$tests/mocks/tokens.mock';
import { assertNonNullish } from '@dfinity/utils';
import { fireEvent, render } from '@testing-library/svelte';
import { readable } from 'svelte/store';

vi.mock('$app/navigation', () => ({
	goto: vi.fn()
}));

describe('TokenGroupCard', () => {
	const mkTokenUi = ({
		tags,
		name,
		symbol,
		network,
		usdBalance
	}: {
		tags: TokenUi['tags'];
		name: string;
		symbol: string;
		network?: TokenUi['network'];
		usdBalance?: number;
	}): TokenUi =>
		({
			...mockValidToken,
			id: parseTokenId(symbol),
			tags,
			name,
			symbol,
			network: network ?? ICP_NETWORK,
			usdBalance: usdBalance ?? 0
		}) as TokenUi;

	const cryptoTag: TokenUi['tags'] = [
		{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.CRYPTO }
	];
	const stablecoinTag: TokenUi['tags'] = [
		{ type: TokenTagType.CATEGORY, value: TokenCategoryTagValue.STABLECOIN }
	];

	const cryptoTokenA = mkTokenUi({
		tags: cryptoTag,
		name: 'Crypto A',
		symbol: 'CRYA',
		network: ICP_NETWORK
	});
	const cryptoTokenB = mkTokenUi({
		tags: cryptoTag,
		name: 'Crypto B',
		symbol: 'CRYB',
		network: ETHEREUM_NETWORK
	});
	const stableToken = mkTokenUi({
		tags: stablecoinTag,
		name: 'Stable C',
		symbol: 'STBC',
		network: ICP_NETWORK
	});

	const groupId = parseTokenGroupId('test-group');

	const tokenGroup: TokenUiGroup = {
		id: groupId,
		decimals: 8,
		groupData: { id: groupId, symbol: 'GRP', name: 'TestGroup' },
		tokens: [cryptoTokenA, cryptoTokenB, stableToken],
		balance: 100n,
		usdBalance: 300
	};

	beforeEach(() => {
		hideTokenCategoryFilterStore.reset({ key: 'hide-token-category-filter' });
		tokenCategoryFilterStore.reset({ key: 'token-category-filter' });
		tokenListStore.set({ filter: '' });
		tokenGroupStore.reset(groupId);
	});

	const getTokenCountBadge = (container: HTMLElement): HTMLElement | null =>
		container.querySelector('[data-tid^="token-count"]');

	it('announces expanded state on the keyboard-focusable group header', async () => {
		const { container } = render(TokenGroupCard, { tokenGroup });
		const header = container.querySelector('button');

		assertNonNullish(header);

		expect(header.tabIndex).toBe(0);
		expect(header).toHaveAttribute('aria-expanded', 'false');

		await fireEvent.click(header);

		expect(header).toHaveAttribute('aria-expanded', 'true');
	});

	describe('header hover', () => {
		const card = (container: HTMLElement): Element | null =>
			container.querySelector(':scope > div');

		it('should hover the header with the page background while collapsed', () => {
			const { container } = render(TokenGroupCard, { props: { tokenGroup } });

			expect(card(container)?.firstElementChild).toHaveClass('hover:bg-primary');
			expect(card(container)).not.toHaveClass('expanded');
		});

		it('should mark the whole card for the hover outline once expanded', async () => {
			const { container } = render(TokenGroupCard, { props: { tokenGroup } });

			const header = container.querySelector('button');
			assertNonNullish(header);

			await fireEvent.click(header);

			// The outline itself is CSS (:has(> .group-header:hover)); the card opts in by class.
			expect(card(container)).toHaveClass('expanded');
			expect(card(container)?.firstElementChild).not.toHaveClass('hover:bg-primary');
		});
	});

	it('should show total token count when no category filter is active', () => {
		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const badge = getTokenCountBadge(container);

		expect(badge).toBeInTheDocument();
		expect(badge?.textContent?.trim()).toBe('3');
	});

	it('should show filtered token count when category filter is active', () => {
		tokenCategoryFilterStore.set({
			key: 'token-category-filter',
			value: { value: TokenCategoryTagValue.CRYPTO }
		});

		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const badge = getTokenCountBadge(container);

		expect(badge).toBeInTheDocument();
		expect(badge?.textContent?.trim()).toBe('2');
	});

	it('should show count of 1 when only one token matches the category', () => {
		tokenCategoryFilterStore.set({
			key: 'token-category-filter',
			value: { value: TokenCategoryTagValue.STABLECOIN }
		});

		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const badge = getTokenCountBadge(container);

		expect(badge?.textContent?.trim()).toBe('1');
	});

	it('should show full count when category filter feature is hidden', () => {
		hideTokenCategoryFilterStore.set({
			key: 'hide-token-category-filter',
			value: { enabled: true }
		});
		tokenCategoryFilterStore.set({
			key: 'token-category-filter',
			value: { value: TokenCategoryTagValue.CRYPTO }
		});

		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const badge = getTokenCountBadge(container);

		expect(badge?.textContent?.trim()).toBe('3');
	});

	it('should combine category and text filters for the token count', () => {
		tokenCategoryFilterStore.set({
			key: 'token-category-filter',
			value: { value: TokenCategoryTagValue.CRYPTO }
		});
		tokenListStore.set({ filter: 'Crypto A' });

		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const badge = getTokenCountBadge(container);

		expect(badge?.textContent?.trim()).toBe('1');
	});

	it('should show no badge when count would be zero after category filtering', () => {
		const allStableGroup: TokenUiGroup = {
			...tokenGroup,
			tokens: [stableToken]
		};

		tokenCategoryFilterStore.set({
			key: 'token-category-filter',
			value: { value: TokenCategoryTagValue.CRYPTO }
		});

		const { container } = render(TokenGroupCard, { props: { tokenGroup: allStableGroup } });

		const badge = getTokenCountBadge(container);

		expect(badge).toBeNull();
	});

	it('should only render matching tokens when expanded with category filter active', async () => {
		tokenCategoryFilterStore.set({
			key: 'token-category-filter',
			value: { value: TokenCategoryTagValue.CRYPTO }
		});

		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const header = container.querySelector('[data-tid^="token-group"]');

		expect(header).not.toBeNull();

		assertNonNullish(header);

		await fireEvent.click(header);

		const cryptoCardA = container.querySelector('[data-tid="token-card-CRYA-ICP"]');
		const cryptoCardB = container.querySelector('[data-tid="token-card-CRYB-ETH"]');
		const stableCard = container.querySelector('[data-tid="token-card-STBC-ICP"]');

		expect(cryptoCardA).toBeInTheDocument();
		expect(cryptoCardB).toBeInTheDocument();
		expect(stableCard).not.toBeInTheDocument();
	});

	it('should show the group name in the collapsed header without listing member networks', () => {
		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		expect(container).toHaveTextContent(tokenGroup.groupData.name);
		expect(container).not.toHaveTextContent(ICP_NETWORK.name);
		expect(container).not.toHaveTextContent(ETHEREUM_NETWORK.name);
	});

	it('should render all tokens when expanded without category filter', async () => {
		const { container } = render(TokenGroupCard, { props: { tokenGroup } });

		const header = container.querySelector('[data-tid^="token-group"]');

		expect(header).not.toBeNull();

		assertNonNullish(header);

		await fireEvent.click(header);

		const cryptoCardA = container.querySelector('[data-tid="token-card-CRYA-ICP"]');
		const cryptoCardB = container.querySelector('[data-tid="token-card-CRYB-ETH"]');
		const stableCard = container.querySelector('[data-tid="token-card-STBC-ICP"]');

		expect(cryptoCardA).toBeInTheDocument();
		expect(cryptoCardB).toBeInTheDocument();
		expect(stableCard).toBeInTheDocument();
	});

	describe('top-rate tag', () => {
		const label = `${formatStakeApyNumber(6.47)}% ${en.earning.card_fields.apy}`;
		const tagName = replacePlaceholders(en.earning.text.top_rate_tag, { $apy: label });

		const heldGroup = (balance: bigint): TokenUiGroup => ({
			...tokenGroup,
			tokens: [
				{ ...cryptoTokenA, balance },
				{ ...cryptoTokenB, balance }
			]
		});

		beforeEach(() => {
			vi.spyOn(earningDerived, 'earningTopRateApyByTokenId', 'get').mockReturnValue(
				readable(
					new Map([
						[cryptoTokenA.id, 5.75],
						[cryptoTokenB.id, 6.47]
					])
				)
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
			btcUnverifiedBalancesStore.reset(cryptoTokenA.id);
		});

		it('shows the best top rate among the tokens the user holds', () => {
			const { getByRole } = render(TokenGroupCard, { props: { tokenGroup: heldGroup(1n) } });

			expect(getByRole('button', { name: tagName })).toHaveTextContent(label);
		});

		it('keeps the best held rate of the whole group while a search leaves only some tokens', () => {
			tokenListStore.set({ filter: cryptoTokenA.symbol });

			const { getByRole } = render(TokenGroupCard, { props: { tokenGroup: heldGroup(1n) } });

			expect(getByRole('button', { name: tagName })).toHaveTextContent(label);
		});

		it('opens the Earn page from the tag, without expanding the group', async () => {
			const { getByRole, getByTestId } = render(TokenGroupCard, {
				props: { tokenGroup: heldGroup(1n) }
			});

			await fireEvent.click(getByRole('button', { name: tagName }));

			expect(goto).toHaveBeenCalledExactlyOnceWith(AppPath.Earn);
			expect(getByTestId(/^token-group-/)).toHaveAttribute('aria-expanded', 'false');
		});

		it('shows no tag when the user holds none of them', () => {
			const { queryByRole } = render(TokenGroupCard, { props: { tokenGroup: heldGroup(ZERO) } });

			expect(queryByRole('button', { name: tagName })).not.toBeInTheDocument();
		});

		it('still expands the group from the rest of the row', async () => {
			const { getByTestId } = render(TokenGroupCard, { props: { tokenGroup: heldGroup(1n) } });

			const header = getByTestId(/^token-group-/);

			await fireEvent.click(header);

			expect(header).toHaveAttribute('aria-expanded', 'true');
		});

		it('shows the unverified-balance info button beside the tag', () => {
			btcUnverifiedBalancesStore.set({ tokenId: cryptoTokenA.id, unverified: true });

			const { getByRole, getAllByTestId } = render(TokenGroupCard, {
				props: { tokenGroup: heldGroup(1n) }
			});

			expect(getByRole('button', { name: tagName })).toBeInTheDocument();
			expect(getAllByTestId(BTC_UNVERIFIED_BALANCE_INFO)).toHaveLength(1);
		});
	});

	describe('unverified balance', () => {
		afterEach(() => {
			btcUnverifiedBalancesStore.reset(cryptoTokenA.id);
		});

		it('shows no info button while every balance is verified', () => {
			const { queryByTestId } = render(TokenGroupCard, { props: { tokenGroup } });

			expect(queryByTestId(BTC_UNVERIFIED_BALANCE_INFO)).not.toBeInTheDocument();
		});

		it('shows the info button on the header while one of the balances is unverified', () => {
			btcUnverifiedBalancesStore.set({ tokenId: cryptoTokenA.id, unverified: true });

			const { getAllByTestId } = render(TokenGroupCard, { props: { tokenGroup } });

			expect(getAllByTestId(BTC_UNVERIFIED_BALANCE_INFO)).toHaveLength(1);
		});

		it('opens the info without expanding the group', async () => {
			btcUnverifiedBalancesStore.set({ tokenId: cryptoTokenA.id, unverified: true });

			const { getByTestId } = render(TokenGroupCard, { props: { tokenGroup } });

			await fireEvent.click(getByTestId(BTC_UNVERIFIED_BALANCE_INFO));

			expect(getByTestId(BTC_UNVERIFIED_BALANCE_INFO)).toHaveAttribute('aria-expanded', 'true');
			expect(getByTestId(/^token-group-/)).toHaveAttribute('aria-expanded', 'false');
		});

		it('shows the info button on the unverified token row once expanded, and only there', async () => {
			btcUnverifiedBalancesStore.set({ tokenId: cryptoTokenA.id, unverified: true });

			const { container, getAllByTestId, getByTestId } = render(TokenGroupCard, {
				props: { tokenGroup }
			});

			await fireEvent.click(getByTestId(/^token-group-/));

			const infoButtons = getAllByTestId(BTC_UNVERIFIED_BALANCE_INFO);

			// The header's and the unverified token's.
			expect(infoButtons).toHaveLength(2);

			const unverifiedRow = container.querySelector(
				'[data-tid="token-card-CRYA-ICP"]'
			)?.parentElement;
			const verifiedRow = container.querySelector(
				'[data-tid="token-card-CRYB-ETH"]'
			)?.parentElement;

			expect(
				unverifiedRow?.querySelector(`[data-tid="${BTC_UNVERIFIED_BALANCE_INFO}"]`)
			).not.toBeNull();
			expect(verifiedRow?.querySelector(`[data-tid="${BTC_UNVERIFIED_BALANCE_INFO}"]`)).toBeNull();
		});
	});
});
