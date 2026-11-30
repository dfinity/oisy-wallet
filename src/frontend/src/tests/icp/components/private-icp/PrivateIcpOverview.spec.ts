import PrivateIcpOverview from '$icp/components/private-icp/PrivateIcpOverview.svelte';
import { ZERO } from '$lib/constants/app.constants';
import {
	PRIVATE_ICP_BALANCE,
	PRIVATE_ICP_CLAIM_BUTTON,
	PRIVATE_ICP_INCOMING,
	PRIVATE_ICP_MAKE_PRIVATE_BUTTON,
	PRIVATE_ICP_MOVE_OUT_BUTTON,
	PRIVATE_ICP_PENDING_SENT,
	PRIVATE_ICP_SEND_BUTTON,
	PRIVATE_ICP_TAKE_BACK_BUTTON
} from '$lib/constants/test-ids.constants';
import en from '$tests/mocks/i18n.mock';
import { mockPrivateIcpSnapshot } from '$tests/mocks/private-icp.mock';
import { fireEvent, render } from '@testing-library/svelte';

describe('PrivateIcpOverview', () => {
	const actions = {
		onMakePrivate: vi.fn(),
		onMoveOut: vi.fn(),
		onSend: vi.fn(),
		onClaim: vi.fn(),
		onTakeBack: vi.fn()
	};

	const incoming = { id: 'otk-in', amountE8s: 40_000_000n, reference: '7-2-1', receivedAt: 1 };
	const pendingSent = {
		id: 'otk-out',
		to: 'fnpyv-uis4m-k44er-rkmzg-geafl-jpurz-55cq2-vcdkm-q66js-taqiz-pqe',
		amountE8s: 30_000_000n
	};

	beforeEach(() => {
		Object.values(actions).forEach((action) => action.mockClear());
	});

	it('shows that it is opening, with both actions disabled, until there is a snapshot', () => {
		const { container, getByTestId } = render(PrivateIcpOverview, { props: actions });

		expect(container).toHaveTextContent(en.private_icp.text.opening);
		expect(getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON)).toBeDisabled();
		expect(getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON)).toBeDisabled();
	});

	it('shows why it could not open', () => {
		const { container } = render(PrivateIcpOverview, {
			props: { error: 'directory unreachable', ...actions }
		});

		expect(container).toHaveTextContent('directory unreachable');
		expect(container).not.toHaveTextContent(en.private_icp.text.opening);
	});

	it('shows the private and ICP balances', () => {
		const { container, getByTestId } = render(PrivateIcpOverview, {
			props: { snapshot: mockPrivateIcpSnapshot(), ...actions }
		});

		expect(getByTestId(PRIVATE_ICP_BALANCE)).toHaveTextContent('2.5 ICP');
		expect(container).toHaveTextContent('10 ICP');
	});

	it('runs the chosen action', async () => {
		const { getByTestId } = render(PrivateIcpOverview, {
			props: { snapshot: mockPrivateIcpSnapshot(), ...actions }
		});

		await fireEvent.click(getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON));
		await fireEvent.click(getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON));
		await fireEvent.click(getByTestId(PRIVATE_ICP_SEND_BUTTON));

		expect(actions.onSend).toHaveBeenCalledOnce();
		expect(actions.onMakePrivate).toHaveBeenCalledOnce();
		expect(actions.onMoveOut).toHaveBeenCalledOnce();
	});

	it('cannot move out of or send from an empty private balance', () => {
		const { getByTestId } = render(PrivateIcpOverview, {
			props: { snapshot: mockPrivateIcpSnapshot({ privateE8s: ZERO }), ...actions }
		});

		expect(getByTestId(PRIVATE_ICP_MOVE_OUT_BUTTON)).toBeDisabled();
		expect(getByTestId(PRIVATE_ICP_SEND_BUTTON)).toBeDisabled();
		expect(getByTestId(PRIVATE_ICP_MAKE_PRIVATE_BUTTON)).toBeEnabled();
	});

	it('lists the payments to claim and the unclaimed sends, each with its action', async () => {
		const { container, getByTestId } = render(PrivateIcpOverview, {
			props: {
				snapshot: mockPrivateIcpSnapshot({ incoming: [incoming], pendingSent: [pendingSent] }),
				...actions
			}
		});

		expect(container).toHaveTextContent(en.private_icp.text.payments_to_you);
		expect(getByTestId(PRIVATE_ICP_INCOMING)).toHaveTextContent('0.4 ICP');
		expect(getByTestId(PRIVATE_ICP_INCOMING)).toHaveTextContent('Reference: 7-2-1');

		expect(container).toHaveTextContent(en.private_icp.text.your_unclaimed_sends);
		expect(getByTestId(PRIVATE_ICP_PENDING_SENT)).toHaveTextContent('0.3 ICP');
		expect(getByTestId(PRIVATE_ICP_PENDING_SENT)).toHaveTextContent('To fnpyv-u...qiz-pqe');

		await fireEvent.click(getByTestId(PRIVATE_ICP_CLAIM_BUTTON));
		await fireEvent.click(getByTestId(PRIVATE_ICP_TAKE_BACK_BUTTON));

		expect(actions.onClaim).toHaveBeenCalledExactlyOnceWith(incoming);
		expect(actions.onTakeBack).toHaveBeenCalledExactlyOnceWith(pendingSent);
	});

	it('shows no lists when there is nothing to claim or take back', () => {
		const { container, queryByTestId } = render(PrivateIcpOverview, {
			props: { snapshot: mockPrivateIcpSnapshot(), ...actions }
		});

		expect(queryByTestId(PRIVATE_ICP_INCOMING)).not.toBeInTheDocument();
		expect(queryByTestId(PRIVATE_ICP_PENDING_SENT)).not.toBeInTheDocument();
		expect(container).not.toHaveTextContent(en.private_icp.text.payments_to_you);
		expect(container).not.toHaveTextContent(en.private_icp.text.your_unclaimed_sends);
	});
});
