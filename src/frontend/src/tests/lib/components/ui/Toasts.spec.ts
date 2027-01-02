import Modal from '$lib/components/ui/Modal.svelte';
import { toastsStore } from '$lib/stores/toasts.store';
import ToastsTest from '$tests/lib/components/ui/ToastsTest.svelte';
import { createMockSnippet, mockSnippet } from '$tests/mocks/snippet.mock';
import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';

describe('Toasts', () => {
	beforeEach(() => {
		toastsStore.reset();
	});

	it('renders nothing when there are no toasts', () => {
		const { queryByTestId } = render(ToastsTest);

		expect(queryByTestId('toasts-component')).toBeNull();
	});

	it('renders a toast message', () => {
		toastsStore.show({ level: 'info', text: 'Hello toast' });

		const { getByTestId } = render(ToastsTest);

		expect(getByTestId('toasts-component')).toBeInTheDocument();
		expect(getByTestId('toast-message').textContent).toContain('Hello toast');
	});

	it('renders a Learn more link after the text', () => {
		toastsStore.show({
			level: 'warn',
			text: 'Hello toast',
			link: { href: 'https://docs.oisy.com', label: 'Learn more' }
		});

		const { getByRole } = render(ToastsTest);

		expect(getByRole('link', { name: 'Learn more' })).toHaveAttribute(
			'href',
			'https://docs.oisy.com'
		);
	});

	it('stays reachable by keyboard while an overlay is open', () => {
		toastsStore.show({ level: 'info', text: 'Hello toast' });

		const { getByTestId } = render(ToastsTest);

		expect(getByTestId('toasts-component')).toHaveAttribute('data-overlay-reachable');
	});

	it('applies the error class when a toast is an error or warning', () => {
		toastsStore.show({ level: 'error', text: 'boom' });

		const { container } = render(ToastsTest);

		expect(container.querySelector('.wrapper')?.classList).toContain('error');
	});

	it('does not apply the elevated class by default', () => {
		toastsStore.show({ level: 'success', text: 'copied' });

		const { container } = render(ToastsTest);

		expect(container.querySelector('.wrapper')?.classList).not.toContain('elevated');
	});

	it('applies the elevated class when a modal is open', () => {
		toastsStore.show({ level: 'success', text: 'copied' });

		const { container } = render(ToastsTest, { props: { elevated: true } });

		expect(container.querySelector('.wrapper')?.classList).toContain('elevated');
	});

	it('renders a toast per level with its icon', () => {
		(['success', 'warn', 'error', 'info'] as const).forEach((level) =>
			toastsStore.show({ level, text: level })
		);

		const { getAllByTestId, container } = render(ToastsTest);

		expect(getAllByTestId('toast-component')).toHaveLength(4);
		// each toast renders a level icon (svg) inside the .icon wrapper
		expect(container.querySelectorAll('.icon svg')).toHaveLength(4);
	});

	it('renders a spinner instead of an icon when requested', () => {
		toastsStore.show({ level: 'info', text: 'loading', spinner: true });

		const { container } = render(ToastsTest);

		expect(container.querySelector('[data-tid="spinner"]')).toBeInTheDocument();
	});

	it('renders a title and html content', () => {
		toastsStore.show({ level: 'info', text: '<b>bold</b>', title: 'A title', renderAsHtml: true });

		const { container } = render(ToastsTest);

		expect(container.querySelector('.title')?.textContent).toBe('A title');
		expect(container.querySelector('.msg b')?.textContent).toBe('bold');
	});

	it('scrolls a long text by default', () => {
		toastsStore.show({ level: 'info', text: 'long' });

		const { getByTestId } = render(ToastsTest);

		expect(getByTestId('toast-message')).toHaveClass('scroll');
	});

	it('shows the whole text when its overflow is visible', () => {
		toastsStore.show({ level: 'info', text: 'long', overflow: 'visible' });

		const { getByTestId } = render(ToastsTest);

		expect(getByTestId('toast-message')).toHaveClass('visible');
		expect(getByTestId('toast-message')).not.toHaveClass('scroll');
	});

	it('filters by position', () => {
		toastsStore.show({ level: 'info', text: 'bottom one' });
		toastsStore.show({ level: 'info', text: 'top one', position: 'top' });

		const { getAllByTestId } = render(ToastsTest, { props: { position: 'bottom' } });

		const messages = getAllByTestId('toast-message');

		expect(messages).toHaveLength(1);
		expect(messages[0].textContent).toContain('bottom one');
	});

	it('caps the number of visible toasts with maxVisible', () => {
		toastsStore.show({ level: 'info', text: 'a' });
		toastsStore.show({ level: 'info', text: 'b' });
		toastsStore.show({ level: 'info', text: 'c' });

		const { getAllByTestId } = render(ToastsTest, { props: { maxVisible: 2 } });

		expect(getAllByTestId('toast-message')).toHaveLength(2);
	});

	it('hides the toast when the close button is clicked', async () => {
		toastsStore.show({ level: 'success', text: 'closable' });

		const { getByTestId } = render(ToastsTest);

		await fireEvent.click(getByTestId('close-button'));

		expect(get(toastsStore)).toHaveLength(0);
	});

	describe('screen reader announcements', () => {
		const assertiveRegion = 'toasts-live-region-assertive';
		const politeRegion = 'toasts-live-region-polite';

		it('keeps both live regions mounted while no toast is shown', () => {
			const { getByTestId, queryByTestId } = render(ToastsTest);

			expect(queryByTestId('toasts-component')).toBeNull();
			expect(getByTestId(assertiveRegion)).toHaveAttribute('aria-live', 'assertive');
			expect(getByTestId(politeRegion)).toHaveAttribute('aria-live', 'polite');
			expect(getByTestId(assertiveRegion).textContent?.trim()).toBe('');
			expect(getByTestId(politeRegion).textContent?.trim()).toBe('');
		});

		it('reads errors and warnings assertively and the other levels politely', () => {
			toastsStore.show({ level: 'error', text: 'error text' });
			toastsStore.show({ level: 'warn', text: 'warn text' });
			toastsStore.show({ level: 'success', text: 'success text' });
			toastsStore.show({ level: 'info', text: 'info text' });
			toastsStore.show({ level: 'custom', text: 'custom text' });

			const { getByTestId } = render(ToastsTest, { props: { maxVisible: 5 } });

			const assertive = getByTestId(assertiveRegion);
			const polite = getByTestId(politeRegion);

			expect(assertive).toHaveTextContent('error text');
			expect(assertive).toHaveTextContent('warn text');
			expect(assertive).not.toHaveTextContent(/success|info|custom/);

			expect(polite).toHaveTextContent('success text');
			expect(polite).toHaveTextContent('info text');
			expect(polite).toHaveTextContent('custom text');
			expect(polite).not.toHaveTextContent(/error|warn/);
		});

		it('announces a toast shown later in the region already mounted, without moving focus', async () => {
			const { getByTestId } = render(ToastsTest);

			const region = getByTestId(assertiveRegion);

			const focused = document.createElement('button');
			document.body.appendChild(focused);
			focused.focus();

			toastsStore.show({ level: 'error', text: 'Something failed' });
			await tick();

			expect(getByTestId(assertiveRegion)).toBe(region);
			expect(region).toHaveTextContent('Something failed');
			expect(document.activeElement).toBe(focused);

			focused.remove();
		});

		it('reads the title and the text of an html toast as plain text', () => {
			toastsStore.show({
				level: 'error',
				title: 'A title',
				text: 'First line<br>Second line',
				renderAsHtml: true
			});

			const { getByTestId } = render(ToastsTest);

			const region = getByTestId(assertiveRegion);

			expect(region).toHaveTextContent('A title');
			expect(region).toHaveTextContent('First line');
			expect(region).toHaveTextContent('Second line');
			expect(region.textContent).not.toContain('<br>');
		});

		it('reads only the toasts on screen', () => {
			toastsStore.show({ level: 'info', text: 'first' });
			toastsStore.show({ level: 'info', text: 'second' });
			toastsStore.show({ level: 'info', text: 'top one', position: 'top' });

			const { getByTestId } = render(ToastsTest, { props: { maxVisible: 1 } });

			const polite = getByTestId(politeRegion);

			expect(polite).toHaveTextContent('first');
			expect(polite).not.toHaveTextContent(/second|top one/);
		});

		it('announces inside an open dialog and returns home once it closes', async () => {
			const { getByTestId, container } = render(ToastsTest);

			const region = getByTestId(assertiveRegion);

			const dialog = render(Modal, {
				props: { title: createMockSnippet('modal-title-content'), children: mockSnippet }
			});

			expect(dialog.getByRole('dialog').contains(region)).toBeTruthy();

			toastsStore.show({ level: 'error', text: 'Send failed' });
			await tick();

			expect(region).toHaveTextContent('Send failed');

			dialog.unmount();

			expect(container.contains(region)).toBeTruthy();

			toastsStore.show({ level: 'error', text: 'Second failure' });
			await tick();

			expect(region).toHaveTextContent('Second failure');
		});

		it('follows a toast whose text is updated and drops it once hidden', async () => {
			const id = toastsStore.show({ level: 'info', text: 'Loading', spinner: true });

			const { getByTestId } = render(ToastsTest);

			const polite = getByTestId(politeRegion);

			toastsStore.update({ id, content: { text: 'Done' } });
			await tick();

			expect(polite).toHaveTextContent('Done');
			expect(polite).not.toHaveTextContent('Loading');

			toastsStore.hide(id);
			await tick();

			expect(polite.textContent?.trim()).toBe('');
		});
	});
});
