import {
	IC_CKETH_LEDGER_CANISTER_ID,
	IC_CKETH_MINTER_CANISTER_ID
} from '$env/tokens/tokens-icrc/tokens.icrc.ck.eth.env';
import { minterInfo } from '$icp-eth/api/cketh-minter.api';
import { transactionFee } from '$icp/api/icrc-ledger.api';
import { ZERO } from '$lib/constants/app.constants';
import { getLiquidiumEthNativeOutflowMinimum } from '$lib/services/liquidium-eth.services';
import { mockCkMinterInfo } from '$tests/mocks/ck-minter.mock';
import { toNullable } from '@dfinity/utils';

vi.mock('$icp-eth/api/cketh-minter.api', () => ({ minterInfo: vi.fn() }));
vi.mock(import('$icp/api/icrc-ledger.api'), async (importOriginal) => ({
	...(await importOriginal()),
	transactionFee: vi.fn()
}));

describe('liquidium-eth.services', () => {
	describe('getLiquidiumEthNativeOutflowMinimum', () => {
		// Mainnet today: a 0.005 ETH minimum withdrawal and a 0.000002 ETH ckETH ledger fee.
		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(minterInfo).mockResolvedValue({
				...mockCkMinterInfo,
				minimum_withdrawal_amount: toNullable(5_000_000_000_000_000n)
			});
			vi.mocked(transactionFee).mockResolvedValue(2_000_000_000_000n);
		});

		// 0.005 + 2 × 0.000002 ETH + 1 wei, rounded up to 0.000001 ETH. A withdrawal Liquidium accepted at
		// 0.005 ETH reached the minter as 4,995,999,999,999,999 wei and stayed stuck in the pool.
		it("is the minter's minimum withdrawal plus two ckETH ledger fees and a wei, rounded up", async () => {
			await expect(getLiquidiumEthNativeOutflowMinimum()).resolves.toBe(5_005_000_000_000_000n);
		});

		it('keeps a minimum that is already whole', async () => {
			vi.mocked(transactionFee).mockResolvedValue(ZERO);
			vi.mocked(minterInfo).mockResolvedValue({
				...mockCkMinterInfo,
				minimum_withdrawal_amount: toNullable(4_999_999_999_999_999n)
			});

			await expect(getLiquidiumEthNativeOutflowMinimum()).resolves.toBe(5_000_000_000_000_000n);
		});

		it('is undefined when the minter reports no minimum', async () => {
			vi.mocked(minterInfo).mockResolvedValue({
				...mockCkMinterInfo,
				minimum_withdrawal_amount: []
			});

			await expect(getLiquidiumEthNativeOutflowMinimum()).resolves.toBeUndefined();
		});

		it('reads the ckETH minter and ledger uncertified', async () => {
			await getLiquidiumEthNativeOutflowMinimum();

			expect(minterInfo).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					minterCanisterId: IC_CKETH_MINTER_CANISTER_ID,
					certified: false
				})
			);
			expect(transactionFee).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					ledgerCanisterId: IC_CKETH_LEDGER_CANISTER_ID,
					certified: false
				})
			);
		});

		it('fails when the minter cannot be read', async () => {
			const err = new Error('minter unreachable');
			vi.mocked(minterInfo).mockRejectedValue(err);

			await expect(getLiquidiumEthNativeOutflowMinimum()).rejects.toBe(err);
		});
	});
});
