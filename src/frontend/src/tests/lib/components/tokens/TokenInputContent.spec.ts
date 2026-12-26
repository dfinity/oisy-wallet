import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import TokenInputContent from '$lib/components/tokens/TokenInputContent.svelte';
import {
	TOKEN_INPUT_CURRENCY_FIAT,
	TOKEN_INPUT_CURRENCY_TOKEN
} from '$lib/constants/test-ids.constants';
import en from '$tests/mocks/i18n.mock';
import { mockSnippet } from '$tests/mocks/snippet.mock';
import { render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';

describe('TokenInputContent', () => {
	const props = {
		token: ICP_TOKEN,
		amount: '1',
		amountInfo: mockSnippet,
		balance: mockSnippet
	};

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('checks the amount once typing pauses', async () => {
		const onCustomValidate = vi.fn();

		render(TokenInputContent, { props: { ...props, onCustomValidate } });

		expect(onCustomValidate).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(300);

		expect(onCustomValidate).toHaveBeenCalledOnce();
	});

	it('drops a pending check when the input goes away', async () => {
		const onCustomValidate = vi.fn();

		const { unmount } = render(TokenInputContent, { props: { ...props, onCustomValidate } });

		unmount();

		await vi.advanceTimersByTimeAsync(300);

		expect(onCustomValidate).not.toHaveBeenCalled();
	});

	describe('title', () => {
		const titleSnippet = (text: string) =>
			createRawSnippet(() => ({
				render: () => `<span>${text}</span>`
			}));

		const title = titleSnippet(en.core.text.amount);

		it('names the token amount field', () => {
			const { getByLabelText, getByTestId } = render(TokenInputContent, {
				props: { ...props, title }
			});

			expect(getByLabelText(en.core.text.amount)).toBe(getByTestId(TOKEN_INPUT_CURRENCY_TOKEN));
		});

		it('names the fiat amount field', () => {
			const { getByLabelText, getByTestId } = render(TokenInputContent, {
				props: { ...props, title, displayUnit: 'usd', exchangeRate: 1 }
			});

			expect(getByLabelText(en.core.text.amount)).toBe(getByTestId(TOKEN_INPUT_CURRENCY_FIAT));
		});

		it('names the field after its own name', () => {
			const { getByLabelText } = render(TokenInputContent, {
				props: { ...props, title, name: 'custom-amount' }
			});

			expect(getByLabelText(en.core.text.amount)).toHaveAttribute('id', 'custom-amount');
		});

		it('names each field after its own title when two share a screen', () => {
			render(TokenInputContent, {
				props: { ...props, title: titleSnippet(en.tokens.text.source_token_title) }
			});
			render(TokenInputContent, {
				props: { ...props, title: titleSnippet(en.tokens.text.destination_token_title) }
			});

			const [payInput, receiveInput] = screen.getAllByTestId(TOKEN_INPUT_CURRENCY_TOKEN);

			expect(screen.getByLabelText(en.tokens.text.source_token_title)).toBe(payInput);
			expect(screen.getByLabelText(en.tokens.text.destination_token_title)).toBe(receiveInput);
		});
	});
});
