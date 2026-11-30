import PrivateIcpOverview from '$icp/components/private-icp/PrivateIcpOverview.svelte';
import { ZERO } from '$lib/constants/app.constants';
import {
	PRIVATE_ICP_BALANCE,
	PRIVATE_ICP_MAKE_PRIVATE_BUTTON,
	PRIVATE_ICP_MOVE_OUT_BUTTON,
	PRIVATE_ICP_SEND_BUTTON
} from '$lib/constants/test-ids.constants';
import en from '$tests/mocks/i18n.mock';
import { mockPrivateIcpSnapshot } from '$tests/mocks/private-icp.mock';
import { fireEvent, render } from '@testing-library/svelte';

describe('PrivateIcpOverview', () => {
	const onMakePrivate = vi.fn();
	const onMoveOut = vi.fn();
	const onSend = vi.fn();

	beforeEach(() => {
		onMakePrivate.mockClear();
		onMoveOut.mockClear();
		onSend.mockClear();
	});

	it('shows that it is opening, with both actions disabled, until there is a snapshot', () => {
		const { container, getByTestId } = render(PrivateIcpOverview, {
			props: { onMakePrivate, onMoveOut, onSend }
		});

		expect(container).toHaveTextContent(en.private_icp.text.opening);
		expect(getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON)).toBeDisabled();
		expect(getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON)).toBeDisabled();
	});

	it('shows why it could not open', () => {
		const { container } = render(PrivateIcpOverview, {
			props: { error: 'directory unreachable', onMakePrivate, onMoveOut, onSend }
		});

		expect(container).toHaveTextContent('directory unreachable');
		expect(container).not.toHaveTextContent(en.private_icp.text.opening);
	});

	it('shows the private and ICP balances', () => {
		const { container, getByTestId } = render(PrivateIcpOverview, {
			props: { snapshot: mockPrivateIcpSnapshot(), onMakePrivate, onMoveOut, onSend }
		});

		expect(getByTestId(PRIVATE_ICP_BALANCE)).toHaveTextContent('2.5 ICP');
		expect(container).toHaveTextContent('10 ICP');
	});

	it('runs the chosen action', async () => {
		const { getByTestId } = render(PrivateIcpOverview, {
			props: { snapshot: mockPrivateIcpSnapshot(), onMakePrivate, onMoveOut, onSend }
		});

		await fireEvent.click(getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON));
		await fireEvent.click(getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON));
		await fireEvent.click(getByTestId(PRIVATE_ICP_SEND_BUTTON));

		expect(onSend).toHaveBeenCalledOnce();
		expect(onMakePrivate).toHaveBeenCalledOnce();
		expect(onMoveOut).toHaveBeenCalledOnce();
	});

	it('cannot move out of or send from an empty private balance', () => {
		const { getByTestId } = render(PrivateIcpOverview, {
			props: {
				snapshot: mockPrivateIcpSnapshot({ privateE8s: ZERO }),
				onMakePrivate,
				onMoveOut,
				onSend
			}
		});

		expect(getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON)).toBeDisabled();
		expect(getByTestId(PRIVATE_ICP_SEND_BUTTON)).toBeDisabled();
		expect(getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON)).toBeEnabled();
	});
});
