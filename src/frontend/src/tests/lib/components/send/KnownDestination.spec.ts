import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import KnownDestination from '$lib/components/send/KnownDestination.svelte';
import { MAX_DISPLAYED_KNOWN_DESTINATION_AMOUNTS } from '$lib/constants/app.constants';
import type { ContactUi } from '$lib/types/contact';
import { formatToken, shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { SolanaNetworks } from '$sol/types/network';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { getMockContactsUi, mockContactBtcAddressUi } from '$tests/mocks/contacts.mock';
import en from '$tests/mocks/i18n.mock';
import { mockValidSplToken } from '$tests/mocks/spl-tokens.mock';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';

describe('KnownDestination', () => {
	const [contact] = getMockContactsUi({
		n: 1,
		name: 'Multiple Addresses Contact',
		addresses: [mockContactBtcAddressUi]
	}) as unknown as ContactUi[];
	const props = {
		destination: mockBtcAddress,
		onClick: () => {},
		amounts: [
			{ value: 10000000n, token: BTC_MAINNET_TOKEN },
			{ value: 20000000n, token: BTC_MAINNET_TOKEN },
			{ value: 30000000n, token: BTC_MAINNET_TOKEN }
		]
	};

	it('renders all amounts if the array length is smaller than the max amount', () => {
		const { container } = render(KnownDestination, {
			props
		});

		props.amounts.forEach(({ value, token }) => {
			expect(container).toHaveTextContent(
				`${formatToken({
					value,
					unitName: BTC_MAINNET_TOKEN.decimals,
					displayDecimals: BTC_MAINNET_TOKEN.decimals
				})} ${token.symbol}`
			);
		});
	});

	it('renders all amounts and more label if the array length is greater than the max amount', () => {
		const newProps = {
			...props,
			amounts: [...props.amounts, ...props.amounts]
		};
		const { container } = render(KnownDestination, {
			props: newProps
		});

		props.amounts.forEach(({ value, token }) => {
			expect(container).toHaveTextContent(
				`${formatToken({
					value,
					unitName: BTC_MAINNET_TOKEN.decimals,
					displayDecimals: BTC_MAINNET_TOKEN.decimals
				})} ${token.symbol}`
			);
		});

		expect(container).toHaveTextContent(
			replacePlaceholders(en.core.text.more_items, {
				$items: `${newProps.amounts.length - MAX_DISPLAYED_KNOWN_DESTINATION_AMOUNTS}`
			})
		);
	});

	it('renders destination if no contact provided', () => {
		const { getByText } = render(KnownDestination, {
			props
		});

		expect(getByText(shortenWithMiddleEllipsis({ text: props.destination }))).toBeInTheDocument();
	});

	it('renders contact data if contact is provided', () => {
		const { container } = render(KnownDestination, {
			props: {
				...props,
				contact
			}
		});

		expect(container).toHaveTextContent(contact.name);
	});

	it('renders an amount of a token with a scaled UI amount in its scaled terms', () => {
		erc20ScaledUiAmountStore.set({
			tokenId: USDC_TOKEN.id,
			multiplier: 4_000_000_000_000_000_000n
		});

		const { container } = render(KnownDestination, {
			props: { ...props, amounts: [{ value: 1_000_000n, token: USDC_TOKEN }] }
		});

		expect(container).toHaveTextContent(`4 ${USDC_TOKEN.symbol}`);
		expect(container).not.toHaveTextContent(`1 ${USDC_TOKEN.symbol}`);

		erc20ScaledUiAmountStore.reset();
	});

	describe('an SPL amount of a mint with a scaled UI amount', () => {
		const token = { ...mockValidSplToken, owner: TOKEN_2022_PROGRAM_ADDRESS };

		const amountText = (value: bigint): string =>
			`${formatToken({ value, unitName: token.decimals, displayDecimals: token.decimals })} ${token.symbol}`;

		afterEach(() => {
			splScaledUiAmountStore.reset();
		});

		it('renders the amount in the scaled terms of the mint once its scaled UI amount is read', async () => {
			const { container } = render(KnownDestination, {
				props: { ...props, amounts: [{ value: 100_000_000n, token }] }
			});

			expect(container).toHaveTextContent(amountText(100_000_000n));

			splScaledUiAmountStore.set({
				network: SolanaNetworks.mainnet,
				reads: {
					[token.address]: {
						config: {
							multiplier: 5,
							newMultiplier: 5,
							newMultiplierEffectiveTimestamp: 0,
							decimals: token.decimals
						},
						slot: 1n
					}
				}
			});

			await tick();

			expect(container).toHaveTextContent(amountText(500_000_000n));
			expect(container).not.toHaveTextContent(amountText(100_000_000n));
		});
	});
});
