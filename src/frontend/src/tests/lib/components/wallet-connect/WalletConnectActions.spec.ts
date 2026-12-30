import WalletConnectActions from '$lib/components/wallet-connect/WalletConnectActions.svelte';
import en from '$tests/mocks/i18n.mock';
import { walletConnectApproveHold } from '$tests/utils/wallet-connect-approve-hold.test-utils';
import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';

describe('WalletConnectActions', () => {
	const props = {
		onApprove: vi.fn(),
		onReject: vi.fn()
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should enable the approve button by default', () => {
		const { getByRole } = render(WalletConnectActions, { props });

		expect(getByRole('button', { name: en.core.text.approve })).toBeEnabled();
	});

	it('should disable the approve button when approveDisabled is true', () => {
		const { getByRole } = render(WalletConnectActions, {
			props: { ...props, approveDisabled: true }
		});

		expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
	});

	describe('right after the review opens', () => {
		const holdMs = 1_000;

		beforeEach(() => {
			vi.useFakeTimers();

			walletConnectApproveHold.ms = holdMs;
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('should hold Approve when the review opens', () => {
			const { getByRole } = render(WalletConnectActions, { props });

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should keep Approve held until the hold has passed', async () => {
			const { getByRole } = render(WalletConnectActions, { props });

			await vi.advanceTimersByTimeAsync(holdMs - 1);
			await tick();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should approve once the hold has passed', async () => {
			const { getByRole } = render(WalletConnectActions, { props });

			await vi.advanceTimersByTimeAsync(holdMs);
			await tick();

			const approveButton = getByRole('button', { name: en.core.text.approve });

			expect(approveButton).toBeEnabled();

			await fireEvent.click(approveButton);

			expect(props.onApprove).toHaveBeenCalledOnce();
		});

		it('should keep Approve disabled after the hold when approveDisabled is true', async () => {
			const { getByRole } = render(WalletConnectActions, {
				props: { ...props, approveDisabled: true }
			});

			await vi.advanceTimersByTimeAsync(holdMs);
			await tick();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should hold Approve again when it is shown after the review opened', async () => {
			const { getByRole, rerender } = render(WalletConnectActions, {
				props: { ...props, approve: false }
			});

			await vi.advanceTimersByTimeAsync(holdMs);

			await rerender({ ...props, approve: true });

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

			await vi.advanceTimersByTimeAsync(holdMs - 1);
			await tick();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

			await vi.advanceTimersByTimeAsync(1);
			await tick();

			expect(getByRole('button', { name: en.core.text.approve })).toBeEnabled();
		});

		it('should hold Approve again when the review stops disabling it', async () => {
			const { getByRole, rerender } = render(WalletConnectActions, {
				props: { ...props, approveDisabled: true }
			});

			await vi.advanceTimersByTimeAsync(holdMs * 2);

			await rerender({ ...props, approveDisabled: false });

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

			await vi.advanceTimersByTimeAsync(holdMs);
			await tick();

			expect(getByRole('button', { name: en.core.text.approve })).toBeEnabled();
		});

		it('should hold Approve again when it becomes usable a second time', async () => {
			const { getByRole, rerender } = render(WalletConnectActions, { props });

			await vi.advanceTimersByTimeAsync(holdMs);
			await rerender({ ...props, approveDisabled: true });
			await rerender({ ...props, approveDisabled: false });

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

			await vi.advanceTimersByTimeAsync(holdMs);
			await tick();

			expect(getByRole('button', { name: en.core.text.approve })).toBeEnabled();
		});

		it('should let Reject be pressed while Approve is held', async () => {
			const { getByRole } = render(WalletConnectActions, { props });

			await fireEvent.click(getByRole('button', { name: en.core.text.reject }));

			expect(props.onReject).toHaveBeenCalledOnce();
		});
	});
});
