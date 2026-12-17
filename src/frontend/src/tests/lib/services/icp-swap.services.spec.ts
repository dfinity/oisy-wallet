import type { PoolData } from '$declarations/icp_swap_factory/icp_swap_factory.did';
import type { PoolMetadata } from '$declarations/icp_swap_pool/icp_swap_pool.did';
import { approve } from '$icp/api/icrc-ledger.api';
import { sendIcrc } from '$icp/services/ic-send.services';
import { hasSufficientIcrcAllowance } from '$icp/services/icrc.services';
import type { IcToken } from '$icp/types/ic-token';
import type { IcTokenToggleable } from '$icp/types/ic-token-toggleable';
import * as factoryApi from '$lib/api/icp-swap-factory.api';
import { getPoolCanister } from '$lib/api/icp-swap-factory.api';
import * as poolApi from '$lib/api/icp-swap-pool.api';
import {
	deposit,
	depositFrom,
	getUserUnusedBalance,
	swap as swapIcp,
	withdraw
} from '$lib/api/icp-swap-pool.api';
import { ZERO } from '$lib/constants/app.constants';
import { ICP_SWAP_POOL_FEE } from '$lib/constants/swap.constants';
import { icpSwapAmounts, icpSwapSupportedTokens } from '$lib/services/icp-swap.services';
import { fetchIcpSwap } from '$lib/services/swap.services';
import { IcpSwapPoolPausedError } from '$lib/types/errors';
import { SwapErrorCodes, SwapProvider } from '$lib/types/swap';
import * as swapUtils from '$lib/utils/swap.utils';
import { isSwapError } from '$lib/utils/swap.utils';
import { waitAndTriggerWallet } from '$lib/utils/wallet.utils';
import en from '$tests/mocks/i18n.mock';
import { mockValidIcToken, mockValidIcrcToken } from '$tests/mocks/ic-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { Principal } from '@icp-sdk/core/principal';

const mockPool = {
	canisterId: Principal.fromText('aaaaa-aa'),
	token0: { address: 'token0', standard: 'icrc' },
	token1: { address: 'token1', standard: 'icrc' },
	fee: 3000n,
	key: 'key',
	tickSpacing: 60n
};

describe('icp-swap.services', () => {
	describe('icpSwapAmounts', () => {
		const params = {
			identity: mockIdentity,
			sourceToken: { ledgerCanisterId: 'token0', standard: { code: 'icrc' } } as IcToken,
			destinationToken: { ledgerCanisterId: 'token1', standard: { code: 'icrc' } } as IcToken,
			sourceAmount: 1000n
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.restoreAllMocks();

			vi.spyOn(poolApi, 'getAvailabilityState').mockResolvedValue({
				available: true,
				whiteList: []
			});
		});

		it('names the pause instead of offering when the pool is paused', async () => {
			vi.spyOn(factoryApi, 'getPoolCanister').mockResolvedValue(mockPool);
			vi.spyOn(poolApi, 'getQuote').mockResolvedValue(999n);
			const getAvailabilityStateSpy = vi
				.spyOn(poolApi, 'getAvailabilityState')
				.mockResolvedValue({ available: false, whiteList: [] });

			await expect(icpSwapAmounts(params)).rejects.toBeInstanceOf(IcpSwapPoolPausedError);

			expect(getAvailabilityStateSpy).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				canisterId: 'aaaaa-aa'
			});
		});

		// A withdraw-only pool still reports itself available; only its quote names the mode.
		it('names the pause when a withdraw-only pool refuses the quote', async () => {
			vi.spyOn(factoryApi, 'getPoolCanister').mockResolvedValue(mockPool);
			vi.spyOn(poolApi, 'getQuote').mockRejectedValue(new IcpSwapPoolPausedError());

			await expect(icpSwapAmounts(params)).rejects.toBeInstanceOf(IcpSwapPoolPausedError);
		});

		it('fails the quote when the availability check fails', async () => {
			vi.spyOn(factoryApi, 'getPoolCanister').mockResolvedValue(mockPool);
			vi.spyOn(poolApi, 'getQuote').mockResolvedValue(999n);
			vi.spyOn(poolApi, 'getAvailabilityState').mockRejectedValue(new Error('no state'));

			await expect(icpSwapAmounts(params)).rejects.toThrow('no state');
		});

		it('reports pricing only after resolving a pool', async () => {
			const onProviderParticipating = vi.fn();
			vi.spyOn(factoryApi, 'getPoolCanister')
				.mockResolvedValueOnce(mockPool)
				.mockRejectedValueOnce(new Error('no pool'));
			vi.spyOn(poolApi, 'getQuote').mockImplementationOnce(() => {
				expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.ICP_SWAP);

				return Promise.resolve(999n);
			});

			await expect(icpSwapAmounts({ ...params, onProviderParticipating })).resolves.toEqual({
				receiveAmount: 999n
			});

			onProviderParticipating.mockClear();

			await expect(icpSwapAmounts({ ...params, onProviderParticipating })).rejects.toThrow(
				'no pool'
			);
			expect(onProviderParticipating).not.toHaveBeenCalled();
		});

		it('returns receiveAmount when everything succeeds', async () => {
			vi.spyOn(factoryApi, 'getPoolCanister').mockResolvedValue(mockPool);
			vi.spyOn(poolApi, 'getQuote').mockResolvedValue(999n);

			const result = await icpSwapAmounts(params);

			expect(result.receiveAmount).toBe(999n);
		});

		it('resolves the pool with a query, since a quote moves no funds', async () => {
			const getPoolCanisterSpy = vi
				.spyOn(factoryApi, 'getPoolCanister')
				.mockResolvedValue(mockPool);
			vi.spyOn(poolApi, 'getQuote').mockResolvedValue(999n);

			await icpSwapAmounts(params);

			expect(getPoolCanisterSpy).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				token0: { address: 'token0', standard: 'icrc' },
				token1: { address: 'token1', standard: 'icrc' },
				fee: ICP_SWAP_POOL_FEE,
				certified: false
			});
		});

		it('uses correct zeroForOne = true when source is token0', async () => {
			const getQuoteSpy = vi.spyOn(poolApi, 'getQuote').mockResolvedValue(888n);
			vi.spyOn(factoryApi, 'getPoolCanister').mockResolvedValue(mockPool);

			await icpSwapAmounts(params);

			expect(getQuoteSpy).toHaveBeenCalledWith({
				identity: mockIdentity,
				canisterId: 'aaaaa-aa',
				amountIn: '1000',
				zeroForOne: true,
				amountOutMinimum: '0'
			});
		});

		it('uses correct zeroForOne = false when source is token1', async () => {
			const flippedPool = {
				...mockPool,
				token0: { address: 'token1', standard: 'icrc' },
				token1: { address: 'token0', standard: 'icrc' }
			};

			const getQuoteSpy = vi.spyOn(poolApi, 'getQuote').mockResolvedValue(888n);
			vi.spyOn(factoryApi, 'getPoolCanister').mockResolvedValue(flippedPool);

			await icpSwapAmounts(params);

			expect(getQuoteSpy).toHaveBeenCalledWith({
				identity: mockIdentity,
				canisterId: 'aaaaa-aa',
				amountIn: '1000',
				zeroForOne: false,
				amountOutMinimum: '0'
			});
		});
	});

	vi.mock('$lib/api/icp-swap-factory.api');
	vi.mock('$lib/api/icp-swap-pool.api');
	vi.mock('$icp/api/icrc-ledger.api');
	vi.mock('$icp/services/ic-send.services');
	vi.mock('$icp/services/icrc.services');
	vi.mock('$lib/utils/wallet.utils');
	vi.mock('$lib/api/backend.api');

	describe('fetchIcpSwap', () => {
		const swapArgs = {
			identity: mockIdentity,
			progress: vi.fn(),
			sourceToken: mockValidIcToken as IcTokenToggleable,
			destinationToken: { ...mockValidIcrcToken, enabled: true } as IcTokenToggleable,
			swapAmount: 8,
			receiveAmount: 900n,
			slippageValue: 0.5,
			sourceTokenFee: 100n,
			isSourceTokenIcrc2: true
		};

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('Refuses an ICRC-1 source before transferring anything', async () => {
			// ICPSwap is only quoted for ICRC-2 sources. The ICRC-1 transfer-then-deposit flow would
			// leave the tokens uncredited in the pool if `deposit` failed, where
			// `getUserUnusedBalance` does not see them.
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);

			await expect(
				fetchIcpSwap({
					...swapArgs,
					sourceToken: mockValidIcrcToken as IcTokenToggleable,
					isSourceTokenIcrc2: false
				})
			).rejects.toThrow(en.swap.error.deposit_error);

			expect(sendIcrc).not.toHaveBeenCalled();
			expect(deposit).not.toHaveBeenCalled();
			expect(depositFrom).not.toHaveBeenCalled();
			expect(swapIcp).not.toHaveBeenCalled();
		});

		it('Success swap for ICRC2 with sufficient allowance', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(true);

			vi.mocked(depositFrom).mockResolvedValue(1n);
			vi.mocked(swapIcp).mockResolvedValue(1n);
			vi.mocked(withdraw).mockResolvedValue(1n);
			vi.mocked(waitAndTriggerWallet).mockResolvedValue();

			await expect(fetchIcpSwap({ ...swapArgs, isSourceTokenIcrc2: true })).resolves.not.toThrow();

			expect(hasSufficientIcrcAllowance).toHaveBeenCalled();
			expect(approve).not.toHaveBeenCalled();
			expect(depositFrom).toHaveBeenCalled();
			expect(swapIcp).toHaveBeenCalled();
			expect(withdraw).toHaveBeenCalled();
		});

		it('Success swap for ICRC2 with insufficient allowance', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(false);

			vi.mocked(approve).mockResolvedValue(1n);
			vi.mocked(depositFrom).mockResolvedValue(1n);
			vi.mocked(swapIcp).mockResolvedValue(1n);
			vi.mocked(withdraw).mockResolvedValue(1n);
			vi.mocked(waitAndTriggerWallet).mockResolvedValue();

			await expect(fetchIcpSwap({ ...swapArgs, isSourceTokenIcrc2: true })).resolves.not.toThrow();

			expect(hasSufficientIcrcAllowance).toHaveBeenCalled();
			expect(approve).toHaveBeenCalled();
			expect(depositFrom).toHaveBeenCalled();
			expect(swapIcp).toHaveBeenCalled();
			expect(withdraw).toHaveBeenCalled();
		});

		it('resolves the pool through a certified call before approving it and depositing into it', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(false);

			vi.mocked(approve).mockResolvedValue(1n);
			vi.mocked(depositFrom).mockResolvedValue(1n);
			vi.mocked(swapIcp).mockResolvedValue(1n);
			vi.mocked(withdraw).mockResolvedValue(1n);
			vi.mocked(waitAndTriggerWallet).mockResolvedValue();

			await fetchIcpSwap(swapArgs);

			expect(getPoolCanister).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					identity: mockIdentity,
					token0: expect.objectContaining({ address: swapArgs.sourceToken.ledgerCanisterId }),
					token1: expect.objectContaining({ address: swapArgs.destinationToken.ledgerCanisterId }),
					fee: ICP_SWAP_POOL_FEE,
					certified: true
				})
			);
			expect(approve).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ spender: { owner: mockPool.canisterId } })
			);
			expect(depositFrom).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ canisterId: mockPool.canisterId.toText() })
			);

			const [lookupOrder] = vi.mocked(getPoolCanister).mock.invocationCallOrder;
			const [approveOrder] = vi.mocked(approve).mock.invocationCallOrder;
			const [depositOrder] = vi.mocked(depositFrom).mock.invocationCallOrder;

			expect(lookupOrder).toBeLessThan(approveOrder);
			expect(approveOrder).toBeLessThan(depositOrder);
		});

		it('Success swap for ICRC2 when allowance check fails', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockRejectedValue(new Error('Network error'));

			vi.mocked(approve).mockResolvedValue(1n);
			vi.mocked(depositFrom).mockResolvedValue(1n);
			vi.mocked(swapIcp).mockResolvedValue(1n);
			vi.mocked(withdraw).mockResolvedValue(1n);
			vi.mocked(waitAndTriggerWallet).mockResolvedValue();

			await expect(fetchIcpSwap({ ...swapArgs, isSourceTokenIcrc2: true })).resolves.not.toThrow();

			expect(hasSufficientIcrcAllowance).toHaveBeenCalled();
			// Should still proceed with approval on error (safe fallback)
			expect(approve).toHaveBeenCalled();
			expect(depositFrom).toHaveBeenCalled();
		});

		it('Swap failed. Pool not found', async () => {
			vi.mocked(getPoolCanister).mockRejectedValue(new Error('Swap failed. Pool not found.'));

			await expect(fetchIcpSwap({ ...swapArgs })).rejects.toThrow(en.swap.error.pool_not_found);
		});

		it('Swap failed. Deposit failed', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(true);
			vi.mocked(depositFrom).mockRejectedValue(new Error('fail'));

			await expect(fetchIcpSwap({ ...swapArgs })).rejects.toThrow(en.swap.error.deposit_error);
		});

		it('Swap failed. Withdraw Success', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(true);
			vi.mocked(depositFrom).mockResolvedValue(1n);
			vi.mocked(swapIcp).mockRejectedValue(new Error('swap fail'));
			vi.mocked(withdraw).mockResolvedValue(1n);

			await expect(fetchIcpSwap({ ...swapArgs })).rejects.toThrow(
				en.swap.error.swap_failed_withdraw_success
			);
		});

		it('Swap and withdraw both failed', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);
			vi.mocked(hasSufficientIcrcAllowance).mockResolvedValue(true);
			vi.mocked(depositFrom).mockResolvedValue(1n);
			vi.mocked(swapIcp).mockRejectedValue(new Error('swap fail'));
			vi.mocked(withdraw).mockRejectedValue(new Error('withdraw fail'));

			try {
				await fetchIcpSwap({ ...swapArgs });
			} catch (err: unknown) {
				if (isSwapError(err)) {
					expect(err.code).toBe(SwapErrorCodes.SWAP_FAILED_WITHDRAW_FAILED);
				}
			}
		});

		it('Handles tryToWithdraw with withdrawDestinationTokens = false', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);

			vi.mocked(poolApi.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: 'token0', standard: 'icrc' },
				token1: { address: 'token1', standard: 'icrc' }
			} as PoolMetadata);

			vi.mocked(getUserUnusedBalance).mockResolvedValueOnce({ balance0: 1n, balance1: ZERO });

			vi.spyOn(swapUtils, 'getWithdrawableToken').mockReturnValueOnce({
				ledgerCanisterId: 'ledger-0',
				fee: ZERO
			} as unknown as IcTokenToggleable);

			vi.mocked(withdraw).mockResolvedValueOnce(1n);

			try {
				await fetchIcpSwap({
					...swapArgs,
					tryToWithdraw: true,
					withdrawDestinationTokens: false
				});
			} catch (err: unknown) {
				if (isSwapError(err)) {
					expect(err.code).toBe(SwapErrorCodes.ICP_SWAP_WITHDRAW_SUCCESS);
				}
			}
		});

		it('Handles tryToWithdraw with withdrawDestinationTokens = true', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);

			vi.mocked(poolApi.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: 'token0', standard: 'icrc' },
				token1: { address: 'token1', standard: 'icrc' }
			} as PoolMetadata);

			vi.mocked(getUserUnusedBalance).mockResolvedValueOnce({ balance0: ZERO, balance1: 1n });

			vi.spyOn(swapUtils, 'getWithdrawableToken').mockReturnValueOnce({
				ledgerCanisterId: 'ledger-1',
				fee: ZERO
			} as unknown as IcTokenToggleable);

			vi.mocked(withdraw).mockResolvedValueOnce(1n);

			try {
				await fetchIcpSwap({
					...swapArgs,
					tryToWithdraw: true,
					withdrawDestinationTokens: true
				});
			} catch (err: unknown) {
				if (isSwapError(err)) {
					expect(err.code).toBe(SwapErrorCodes.ICP_SWAP_WITHDRAW_SUCCESS);
				}
			}
		});

		it('Handles tryToWithdraw with assets for sourceToken and destinationToken', async () => {
			vi.mocked(getPoolCanister).mockResolvedValue(mockPool);

			vi.mocked(poolApi.getPoolMetadata).mockResolvedValueOnce({
				token0: { address: 'token0', standard: 'icrc' },
				token1: { address: 'token1', standard: 'icrc' }
			} as PoolMetadata);

			vi.mocked(getUserUnusedBalance).mockResolvedValueOnce({ balance0: 1n, balance1: 1n });

			const tokenFor0: IcTokenToggleable = {
				...mockValidIcToken,
				ledgerCanisterId: 'ledger-0',
				fee: ZERO
			} as IcTokenToggleable;

			const tokenFor1: IcTokenToggleable = {
				...mockValidIcrcToken,
				ledgerCanisterId: 'ledger-1',
				fee: ZERO
			} as IcTokenToggleable;

			const getWithdrawableTokenSpy = vi
				.spyOn(swapUtils, 'getWithdrawableToken')
				.mockImplementation(({ tokenAddress }) => {
					if (tokenAddress === 'token0') {
						return tokenFor0;
					}
					if (tokenAddress === 'token1') {
						return tokenFor1;
					}
					throw new Error('Unknown token address');
				});

			vi.mocked(withdraw).mockResolvedValueOnce(1n).mockResolvedValueOnce(1n);

			try {
				await fetchIcpSwap({
					...swapArgs,
					tryToWithdraw: true,
					withdrawDestinationTokens: true
				});
			} catch (err: unknown) {
				if (isSwapError(err)) {
					expect(err.code).toBe(SwapErrorCodes.ICP_SWAP_WITHDRAW_SUCCESS);
				}
			}

			expect(getWithdrawableTokenSpy).toHaveBeenCalledTimes(2);
			expect(withdraw).toHaveBeenCalledTimes(2);

			expect(withdraw).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({
					token: 'ledger-0',
					amount: 1n,
					fee: ZERO
				})
			);

			expect(withdraw).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					token: 'ledger-1',
					amount: 1n,
					fee: ZERO
				})
			);
		});
	});

	describe('icpSwapSupportedTokens', () => {
		beforeEach(() => {
			vi.restoreAllMocks();
		});

		it('should return unique token addresses from all pools', async () => {
			const mockPools: PoolData[] = [
				{
					...mockPool,
					token0: { address: 'canister-a', standard: 'icrc' },
					token1: { address: 'canister-b', standard: 'icrc' }
				},
				{
					...mockPool,
					token0: { address: 'canister-b', standard: 'icrc' },
					token1: { address: 'canister-c', standard: 'icrc' }
				}
			];

			vi.spyOn(factoryApi, 'getAllPools').mockResolvedValue(mockPools);

			const result = await icpSwapSupportedTokens({ identity: mockIdentity });

			expect(result).toEqual(new Set(['canister-a', 'canister-b', 'canister-c']));
		});

		it('should return an empty set when there are no pools', async () => {
			vi.spyOn(factoryApi, 'getAllPools').mockResolvedValue([]);

			const result = await icpSwapSupportedTokens({ identity: mockIdentity });

			expect(result).toEqual(new Set());
		});
	});
});
