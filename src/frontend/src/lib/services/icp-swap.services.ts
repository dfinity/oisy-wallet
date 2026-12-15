import type { LedgerCanisterIdText } from '$icp/types/canister';
import { getAllPools, getPoolCanister } from '$lib/api/icp-swap-factory.api';
import { getAvailabilityState, getQuote } from '$lib/api/icp-swap-pool.api';
import { ICP_SWAP_POOL_FEE } from '$lib/constants/swap.constants';
import type { ICPSwapAmountReply, ICPSwapQuoteParams } from '$lib/types/api';
import { IcpSwapPoolPausedError } from '$lib/types/errors';
import { SwapProvider, type SwapQuoteObserver } from '$lib/types/swap';
import type { Identity } from '@icp-sdk/core/agent';

export const icpSwapAmounts = async ({
	identity,
	sourceToken,
	destinationToken,
	sourceAmount,
	onProviderParticipating,
	fee = ICP_SWAP_POOL_FEE // The only supported pool fee on ICPSwap at the moment (0.3%)
}: ICPSwapQuoteParams & SwapQuoteObserver): Promise<ICPSwapAmountReply> => {
	// A quote moves no funds, and this pool is never reused: the swap resolves its own, certified,
	// before approving or depositing anything. The quote itself comes from an uncertified pool
	// query, so certifying this lookup alone would not make it trustworthy - it would only slow
	// down every quote refresh.
	const pool = await getPoolCanister({
		identity,
		token0: { address: sourceToken.ledgerCanisterId, standard: sourceToken.standard.code },
		token1: {
			address: destinationToken.ledgerCanisterId,
			standard: destinationToken.standard.code
		},
		fee,
		certified: false
	});

	onProviderParticipating?.(SwapProvider.ICP_SWAP);

	const canisterId = pool.canisterId.toString();

	// A paused pool still answers quotes but refuses the deposit, so its quote is no offer. The
	// pause is thrown rather than returned empty, so the form can name it when nothing else is
	// offered. A pool in withdraw-only mode refuses the quote itself, and `quote` throws that as
	// the same pause.
	const [quote, { available }] = await Promise.all([
		getQuote({
			identity,
			canisterId,
			amountIn: sourceAmount.toString(),
			zeroForOne: pool.token0.address === sourceToken.ledgerCanisterId,
			amountOutMinimum: '0' // No minimum here as this is just a quote; slippage protection applies only during actual swap
		}),
		getAvailabilityState({ identity, canisterId })
	]);

	if (!available) {
		throw new IcpSwapPoolPausedError();
	}

	return { receiveAmount: quote };
};

export const icpSwapSupportedTokens = async ({
	identity
}: {
	identity: Identity;
}): Promise<Set<LedgerCanisterIdText>> => {
	const pools = await getAllPools({ identity });

	return new Set(pools.flatMap(({ token0, token1 }) => [token0.address, token1.address]));
};
