/* eslint-disable vitest/require-top-level-describe */

// Backs the `$lib/constants/wallet-connect.constants` mock in `vitest.setup.ts`. Specs of the
// WalletConnect reviews press Approve right after rendering, so every test starts without the hold
// on Approve, and a spec covering the hold sets `ms` in its own `beforeEach`.
export const walletConnectApproveHold = { ms: 0 };

export const resetWalletConnectApproveHoldBeforeEachTest = () => {
	beforeEach(() => {
		walletConnectApproveHold.ms = 0;
	});
};
