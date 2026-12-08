import LogoButton from '$lib/components/ui/LogoButton.svelte';
import type { Nullish } from '@dfinity/zod-schemas';
import { fireEvent, render } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';

describe('LogoButton', () => {
	// The row paints its hover and pressed fill on the wrapper around the button.
	const row = (container: HTMLElement): Nullish<HTMLElement> =>
		container.querySelector('button')?.parentElement;

	it('should darken the row at once while pressed when it has a click', () => {
		const { container } = render(LogoButton, { props: { onClick: vi.fn() } });

		expect(row(container)).toHaveClass(
			'child-pressed:bg-brand-subtle-20',
			'child-pressed:duration-0'
		);
	});

	it('should not show a pressed state when there is nothing to click', () => {
		const { container } = render(LogoButton, { props: {} });

		expect(row(container)).not.toHaveClass('child-pressed:bg-brand-subtle-20');
	});

	it('should hover by default', () => {
		const { container } = render(LogoButton, { props: { onClick: vi.fn() } });

		expect(row(container)).toHaveClass('hover:bg-brand-subtle-10');
	});

	it('should not hover when hover is off', () => {
		const { container } = render(LogoButton, { props: { onClick: vi.fn(), hover: false } });

		expect(row(container)).not.toHaveClass('hover:bg-brand-subtle-10');
	});

	describe('when disabled', () => {
		// A disabled button takes no click in a browser; jsdom still runs Svelte's delegated handler.
		it('should disable the button', () => {
			const { container } = render(LogoButton, { props: { onClick: vi.fn(), disabled: true } });

			expect(container.querySelector('button')).toBeDisabled();
		});

		it('should dim the row and show no hover or pressed fill', () => {
			const { container } = render(LogoButton, { props: { onClick: vi.fn(), disabled: true } });

			expect(row(container)).toHaveClass('opacity-50');
			expect(row(container)).not.toHaveClass('hover:bg-brand-subtle-10');
			expect(row(container)).not.toHaveClass('child-pressed:bg-brand-subtle-20');
		});
	});

	describe('with an end action', () => {
		const endAction = createRawSnippet(() => ({
			render: () => '<button type="button">Tag</button>'
		}));

		const title = createRawSnippet(() => ({ render: () => '<span>USDT</span>' }));

		it('keeps the end action out of the row button', () => {
			const { getByRole } = render(LogoButton, {
				props: { onClick: vi.fn(), title, endAction, testId: 'row' }
			});

			const rowButton = getByRole('button', { name: /USDT/ });

			expect(rowButton).not.toContainElement(getByRole('button', { name: 'Tag' }));
		});

		it('names the row button by the rest of the row, without the end action', () => {
			const subtitle = createRawSnippet(() => ({ render: () => '<span>Tether</span>' }));
			const titleEnd = createRawSnippet(() => ({ render: () => '<span>$5.00</span>' }));

			const { getByTestId } = render(LogoButton, {
				props: { onClick: vi.fn(), title, subtitle, titleEnd, endAction, testId: 'row' }
			});

			expect(getByTestId('row')).toHaveAccessibleName('USDT Tether $5.00');
		});

		it('opens the row only from the row button', async () => {
			const onClick = vi.fn();
			const onTag = vi.fn();
			const tag = createRawSnippet(() => ({
				render: () => '<button type="button">Tag</button>',
				setup: (node: Element) => {
					node.addEventListener('click', onTag);
				}
			}));

			const { getByRole, getByTestId } = render(LogoButton, {
				props: { onClick, title, endAction: tag, testId: 'row' }
			});

			await fireEvent.click(getByRole('button', { name: 'Tag' }));

			expect(onTag).toHaveBeenCalledOnce();
			expect(onClick).not.toHaveBeenCalled();

			await fireEvent.click(getByTestId('row'));

			expect(onClick).toHaveBeenCalledOnce();
		});

		it('puts the end action just before the end values, centred with them', () => {
			const titleEnd = createRawSnippet(() => ({ render: () => '<span>$5.00</span>' }));

			const { getByRole, getByText } = render(LogoButton, {
				props: { onClick: vi.fn(), title, titleEnd, endAction, testId: 'row' }
			});

			const actionWrapper = getByRole('button', { name: 'Tag' }).parentElement;

			expect(actionWrapper).toHaveClass('shrink-0');
			expect(actionWrapper?.nextElementSibling).toContainElement(getByText('$5.00'));
			expect(actionWrapper?.parentElement).toHaveClass('items-center');
		});

		it('keeps the end action out of the title line, which still truncates', () => {
			const { container, getByRole } = render(LogoButton, {
				props: { onClick: vi.fn(), title, endAction, testId: 'row' }
			});

			const titleLine = container.querySelector('.logo-button-title')?.parentElement;

			expect(titleLine).toHaveClass('truncate');
			expect(titleLine).not.toContainElement(getByRole('button', { name: 'Tag' }));
		});

		it('keeps the row fill on the wrapper of the row button', () => {
			const { getByTestId } = render(LogoButton, {
				props: { onClick: vi.fn(), title, endAction, testId: 'row' }
			});

			expect(getByTestId('row').parentElement).toHaveClass('child-pressed:bg-brand-subtle-20');
		});

		it('keeps the focused row button when the end action comes or goes', async () => {
			const onClick = vi.fn();

			const { getByTestId, rerender } = render(LogoButton, {
				props: { onClick, title, testId: 'row' }
			});

			const rowButton = getByTestId('row');
			rowButton.focus();

			await rerender({ onClick, title, endAction, testId: 'row' });

			expect(getByTestId('row')).toBe(rowButton);
			expect(rowButton).toHaveFocus();
			expect(rowButton).toHaveAccessibleName('USDT');

			await rerender({ onClick, title, endAction: undefined, testId: 'row' });

			expect(getByTestId('row')).toBe(rowButton);
			expect(rowButton).toHaveFocus();
			expect(rowButton).toHaveTextContent('USDT');
		});
	});
});
