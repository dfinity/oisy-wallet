import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import NftHero from '$lib/components/nfts/NftHero.svelte';
import { NFT_HIDDEN_BADGE } from '$lib/constants/test-ids.constants';
import { currentLanguage } from '$lib/derived/i18n.derived';
import { CustomTokenSection } from '$lib/enums/custom-token-section';
import { MediaStatusEnum } from '$lib/enums/media-status';
import { extractMediaUrls } from '$lib/services/url.services';
import { i18n } from '$lib/stores/i18n.store';
import { modalStore } from '$lib/stores/modal.store';
import { userSelectedNetworkStore } from '$lib/stores/user-selected-network.store';
import type { Nft } from '$lib/types/nft';
import { formatSecondsToDate, shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
import * as navUtils from '$lib/utils/nav.utils';
import { AZUKI_ELEMENTAL_BEANS_TOKEN } from '$tests/mocks/erc721-tokens.mock';
import { mockValidErc1155Nft } from '$tests/mocks/nfts.mock';
import { assertNonNullish } from '@dfinity/utils';
import type { AfterNavigate } from '@sveltejs/kit';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

let afterNavigateCallbacks: Array<(navigation: AfterNavigate) => void> = [];

const mockGoto = vi.fn();
const mockBack = vi.fn();

vi.mock('$app/navigation', () => ({
	afterNavigate: (fn: (navigation: AfterNavigate) => void) => {
		afterNavigateCallbacks.push(fn);
	},
	goto: (...args: unknown[]) => mockGoto(...args)
}));

vi.mock('$lib/services/url.services', () => ({
	extractMediaUrls: vi.fn()
}));

describe('NftHero', () => {
	let openFullscreenSpy: MockInstance;

	let openSendSpy: MockInstance;

	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(extractMediaUrls).mockResolvedValue([]);

		userSelectedNetworkStore.set(undefined);
		afterNavigateCallbacks = [];
		mockBack.mockReset();
		vi.spyOn(navUtils, 'back').mockImplementation(mockBack);

		openFullscreenSpy = vi
			.spyOn(modalStore, 'openNftFullscreenDisplay')
			.mockImplementation(() => {});

		openSendSpy = vi.spyOn(modalStore, 'openSend');
	});

	it('should render the nft data', async () => {
		const mockNft: Nft = {
			...mockValidErc1155Nft,
			description: 'Test description about the NFT',
			collection: {
				...mockValidErc1155Nft.collection,
				standard: {
					...mockValidErc1155Nft.collection.standard,
					version: 'vMock'
				}
			}
		};

		const { getByText } = render(NftHero, {
			props: {
				nft: mockNft
			}
		});

		await waitFor(() => {
			assertNonNullish(mockNft.name);

			const name: HTMLElement | null = getByText(`${mockNft.name} #${String(mockNft.id)}`);

			expect(name).toBeInTheDocument();

			const description: HTMLElement | null = getByText('Test description about the NFT');

			assertNonNullish(description);

			expect(description).toBeInTheDocument();

			const standard: HTMLElement | null = getByText(mockNft.collection.standard.code);

			expect(standard).toBeInTheDocument();

			assertNonNullish(mockNft.collection.standard.version);

			const standardVersion: HTMLElement | null = getByText(mockNft.collection.standard.version);

			expect(standardVersion).toBeInTheDocument();

			const address: HTMLElement | null = getByText(
				shortenWithMiddleEllipsis({ text: mockNft.collection.address })
			);

			expect(address).toBeInTheDocument();

			const network: HTMLElement | null = getByText(mockNft.collection.network.name);

			expect(network).toBeInTheDocument();

			assertNonNullish(mockNft.imageUrl);

			const imageUrl: HTMLElement | null = getByText(
				shortenWithMiddleEllipsis({ text: mockNft.imageUrl, splitLength: 20 })
			);

			expect(imageUrl).toBeInTheDocument();

			assertNonNullish(mockNft.acquiredAt);

			const acquired_at: HTMLElement | null = getByText(
				formatSecondsToDate({
					seconds: mockNft.acquiredAt.getTime() / 1000,
					language: get(currentLanguage)
				})
			);

			expect(acquired_at).toBeInTheDocument();

			mockNft.attributes?.forEach((attr) => {
				const attrTypeEl: HTMLElement | null = getByText(attr.traitType);

				expect(attrTypeEl).toBeInTheDocument();

				assertNonNullish(attr.value);

				const attrValEl: HTMLElement | null = getByText(attr.value);

				expect(attrValEl).toBeInTheDocument();
			});
		});
	});

	it('should render the nft image in the banner', () => {
		const { container } = render(NftHero, {
			props: {
				nft: mockValidErc1155Nft
			}
		});

		const imageElement: HTMLImageElement | null = container.querySelector('img');

		assertNonNullish(imageElement);

		expect(imageElement.getAttribute('src')).toContain(mockValidErc1155Nft.imageUrl);
	});

	it('should contain the painting of the banner background within its box', () => {
		const { container } = render(NftHero, {
			props: {
				nft: mockValidErc1155Nft
			}
		});

		const background: HTMLDivElement | null = container.querySelector('.h-64 div.blur');

		assertNonNullish(background);

		expect(background.parentElement).toHaveClass('contain-paint');
	});

	it('should render the nft thumbnail in the banner if it exists', () => {
		const thumbnailUrl =
			'https://ipfs.io/ipfs/QmUYeQEm8FquanaaiGKkubmvRwKLnMV8T3c4Ph9Eoup9Gy/10.png';

		// We need a different thumbnail url than the image url to test that the thumbnail is rendered instead of the image
		expect(thumbnailUrl).not.toBe(mockValidErc1155Nft.imageUrl);

		const { container } = render(NftHero, {
			props: {
				nft: {
					...mockValidErc1155Nft,
					thumbnailUrl,
					mediaStatus: { ...mockValidErc1155Nft.mediaStatus, thumbnail: MediaStatusEnum.OK }
				}
			}
		});

		const imageElement: HTMLImageElement | null = container.querySelector('img');

		assertNonNullish(imageElement);

		expect(imageElement.getAttribute('src')).toContain(thumbnailUrl);
	});

	it('should render the hidden badge in the banner', () => {
		const hiddenBadgeSelector = `span[data-tid="${NFT_HIDDEN_BADGE}"]`;

		const { container } = render(NftHero, {
			props: {
				token: { ...AZUKI_ELEMENTAL_BEANS_TOKEN, section: CustomTokenSection.HIDDEN },
				nft: mockValidErc1155Nft
			}
		});

		const hiddenBadge: HTMLSpanElement | null = container.querySelector(hiddenBadgeSelector);

		expect(hiddenBadge).toBeInTheDocument();
	});

	it('should open the Nft in a fullscreen modal when clicked', () => {
		const { container } = render(NftHero, {
			props: {
				token: { ...AZUKI_ELEMENTAL_BEANS_TOKEN, section: CustomTokenSection.HIDDEN },
				nft: mockValidErc1155Nft
			}
		});

		const nftImageButton = container.querySelector('.h-64 button.block');

		assertNonNullish(nftImageButton);

		fireEvent.click(nftImageButton);

		expect(openFullscreenSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				data: mockValidErc1155Nft,
				id: expect.any(Symbol)
			})
		);
	});

	it('should open the send modal in Nft send flow when send button is clicked', async () => {
		const { getByTestId, getByText } = render(NftHero, {
			props: {
				token: { ...AZUKI_ELEMENTAL_BEANS_TOKEN },
				nft: mockValidErc1155Nft
			}
		});

		const nftSendButton = getByText(get(i18n).send.text.send);

		assertNonNullish(nftSendButton);

		fireEvent.click(nftSendButton);

		await waitFor(() => {
			const modalTitle = getByTestId('modal-title');

			expect(modalTitle).toHaveTextContent(get(i18n).send.text.select_nft);
		});

		expect(openSendSpy).toHaveBeenCalledOnce();
	});

	it('should render the root breadcrumb with network query param if userSelectedNetwork is defined', async () => {
		userSelectedNetworkStore.set(ETHEREUM_NETWORK_ID);

		const { container } = render(NftHero, {
			props: {
				token: { ...AZUKI_ELEMENTAL_BEANS_TOKEN },
				nft: mockValidErc1155Nft
			}
		});

		await waitFor(() => {
			const firstBreadcrumElmt = container.querySelector(
				'div.text-xs.font-bold a.no-underline:first-of-type'
			);

			expect(firstBreadcrumElmt?.getAttribute('href')).toContain(
				`network=${ETHEREUM_NETWORK_ID.description}`
			);
		});
	});

	it('should render the root breadcrumb without network query param if userSelectedNetwork is not defined', async () => {
		const { container } = render(NftHero, {
			props: {
				token: { ...AZUKI_ELEMENTAL_BEANS_TOKEN },
				nft: mockValidErc1155Nft
			}
		});

		await waitFor(() => {
			const firstBreadcrumElmt = container.querySelector(
				'div.text-xs.font-bold a.no-underline:first-of-type'
			);

			expect(firstBreadcrumElmt?.getAttribute('href')).not.toContain('network=');
		});
	});

	it('should render the acquiredAt', async () => {
		const { getByText } = render(NftHero, {
			props: {
				nft: { ...mockValidErc1155Nft }
			}
		});

		await waitFor(() => {
			const acquired_at: HTMLElement | null = getByText(
				formatSecondsToDate({
					seconds: (mockValidErc1155Nft.acquiredAt as Date).getTime() / 1000,
					language: get(currentLanguage)
				})
			);

			expect(acquired_at).toBeInTheDocument();
		});
	});

	it('should render a dash instead of the acquiredAt if the date is nullish or timestamp is 0', async () => {
		const { queryByText } = render(NftHero, {
			props: {
				nft: { ...mockValidErc1155Nft, acquiredAt: new Date(0) }
			}
		});

		await waitFor(() => {
			const acquired_at: HTMLElement | null = queryByText(
				formatSecondsToDate({
					seconds: (mockValidErc1155Nft.acquiredAt as Date).getTime() / 1000,
					language: get(currentLanguage)
				})
			);

			expect(acquired_at).not.toBeInTheDocument();
		});
	});

	it('should call back with pop true when the close button is clicked and there is a previous route', async () => {
		const { getByLabelText } = render(NftHero, {
			props: {
				nft: mockValidErc1155Nft
			}
		});

		flushSync(() => {
			for (const cb of afterNavigateCallbacks) {
				cb({
					from: { route: { id: '/nfts' }, url: new URL('https://oisy.com/nfts'), params: {} },
					to: {
						route: { id: '/nfts' },
						url: new URL('https://oisy.com/nfts?nft=1'),
						params: {}
					},
					type: 'goto',
					willUnload: false,
					complete: Promise.resolve()
				} as unknown as AfterNavigate);
			}
		});

		const closeButton = getByLabelText(get(i18n).core.text.close);

		await fireEvent.click(closeButton);

		expect(mockBack).toHaveBeenCalledWith({ pop: true });
	});

	it('should call back with pop false when the close button is clicked and there is no previous route', async () => {
		const { getByLabelText } = render(NftHero, {
			props: {
				nft: mockValidErc1155Nft
			}
		});

		const closeButton = getByLabelText(get(i18n).core.text.close);

		await fireEvent.click(closeButton);

		expect(mockBack).toHaveBeenCalledWith({ pop: false });
	});

	it('should navigate one level up when the back arrow button is clicked', async () => {
		const { getByLabelText } = render(NftHero, {
			props: {
				nft: mockValidErc1155Nft
			}
		});

		const backButton = getByLabelText(get(i18n).core.alt.up_one_level);

		await fireEvent.click(backButton);

		expect(mockGoto).toHaveBeenCalledWith(expect.stringContaining('/collectibles'));
		expect(mockGoto).toHaveBeenCalledWith(expect.stringContaining('collection='));
	});
});
