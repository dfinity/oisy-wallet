import type { EthAddress, OptionEthAddress } from '$eth/types/address';
import {
	getLiquidiumEthDepositAddress,
	getLiquidiumWalletProfile,
	liquidiumClient,
	listLiquidiumPools
} from '$lib/api/liquidium.api';
import type { LiquidiumLendingPool } from '$lib/canisters/liquidium-lending.canister';
import { LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES } from '$lib/constants/liquidium.constants';
import { liquidiumWalletAdapter } from '$lib/services/liquidium-wallet-adapter.services';
import { i18n } from '$lib/stores/i18n.store';
import { liquidiumStore } from '$lib/stores/liquidium.store';
import { LiquidiumDestinationNotConfirmedError } from '$lib/types/errors';
import type { NullishIdentity } from '$lib/types/identity';
import { consoleError } from '$lib/utils/console.utils';
import {
	encodeLiquidiumInflowSubaccount,
	isLiquidiumInflowSubaccount,
	mapLiquidiumMarketRails,
	mapLiquidiumPortfolio
} from '$lib/utils/liquidium.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';
import {
	Asset,
	Chain,
	SupplyAction,
	USDC_CONTRACT_ADDRESS,
	USDT_CONTRACT_ADDRESS,
	type AssetPrices,
	type Pool,
	type SupplyFlow
} from '@liquidium/client';
import { get } from 'svelte/store';

// Resolves the (single, ETH-owned) Liquidium profile, creating one if absent.
// Creation is signature-gated via the wallet adapter's `signMessage`.
//
// Read certified: a supply or a repayment is sent to the account that credits this profile.
export const getOrCreateLiquidiumProfile = async ({
	identity,
	ethAddress
}: {
	identity: Identity;
	ethAddress: EthAddress;
}): Promise<string> => {
	const profileId = await getLiquidiumWalletProfile({ identity, ethAddress });

	if (nonNullish(profileId)) {
		return profileId.toText();
	}

	const { accounts } = liquidiumClient({ identity });

	return accounts.createProfile({
		account: ethAddress,
		chain: Chain.ETH,
		walletAdapter: liquidiumWalletAdapter({ identity })
	});
};

const isListedLiquidiumPool = ({
	pools,
	poolId,
	asset
}: {
	pools: LiquidiumLendingPool[];
	poolId: string;
	asset: string;
}): boolean =>
	pools.some(
		({ principal, asset: [poolAsset] }) =>
			principal.toText() === poolId && nonNullish(poolAsset) && asset in poolAsset
	);

const destinationNotConfirmed = (reason: string): LiquidiumDestinationNotConfirmedError => {
	consoleError(reason);

	return new LiquidiumDestinationNotConfirmedError(
		get(i18n).liquidium.text.destination_not_confirmed
	);
};

// The token contract the deposit canister names an Ethereum deposit of each stablecoin by, as the
// Liquidium client does. A native ETH deposit names none.
const LIQUIDIUM_ETH_DEPOSIT_TOKENS: Partial<Record<string, string>> = {
	[Asset.USDC]: USDC_CONTRACT_ADDRESS,
	[Asset.USDT]: USDT_CONTRACT_ADDRESS
};

const assertLiquidiumEthDepositAddress = async ({
	identity,
	poolId,
	profileId,
	asset,
	action,
	address
}: {
	identity: Identity;
	poolId: string;
	profileId: string;
	asset: string;
	action: SupplyAction;
	address: string;
}) => {
	const subaccount = encodeLiquidiumInflowSubaccount({
		purpose:
			action === SupplyAction.deposit
				? LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES.supply
				: LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES.repay,
		profileId: Principal.fromText(profileId)
	});

	const token = LIQUIDIUM_ETH_DEPOSIT_TOKENS[asset];

	if (isNullish(subaccount) || (asset !== Asset.ETH && isNullish(token))) {
		throw destinationNotConfirmed(
			`The Liquidium deposit address for ${asset} could not be confirmed`
		);
	}

	const depositAddress = await getLiquidiumEthDepositAddress({
		identity,
		owner: Principal.fromText(poolId),
		subaccount,
		token
	});

	if (depositAddress?.toLowerCase() !== address.toLowerCase()) {
		throw destinationNotConfirmed(
			`The Liquidium deposit address for ${asset} could not be confirmed`
		);
	}
};

/**
 * The supply or repayment flow of `asset` into the pool `poolId` on `chain`, and the user's Liquidium
 * profile it is credited to, created first when there is none.
 *
 * The Liquidium client works out where the funds go from query answers, each given by a single node,
 * and nothing after the review checks that destination again. So OISY first reads what decides it
 * with certified calls, answered by the subnet as a whole: the profile and the pool. On Ethereum,
 * where the destination is an address the deposit canister gives, it then reads that address
 * certified too and refuses one that differs.
 */
export const loadLiquidiumSupplyFlow = async ({
	identity,
	ethAddress,
	poolId,
	chain,
	asset,
	action
}: {
	identity: Identity;
	ethAddress: EthAddress;
	poolId: string;
	chain: Chain;
	asset: string;
	action: SupplyAction;
}): Promise<{ profileId: string; flow: SupplyFlow }> => {
	const [profileId, pools] = await Promise.all([
		getOrCreateLiquidiumProfile({ identity, ethAddress }),
		listLiquidiumPools({ identity })
	]);

	if (!isListedLiquidiumPool({ pools, poolId, asset })) {
		throw destinationNotConfirmed(`Liquidium lists no ${asset} pool ${poolId}`);
	}

	const flow = await liquidiumClient({ identity }).lending.supply({
		profileId,
		poolId,
		chain,
		action
	});

	if (flow.target.asset !== asset) {
		throw destinationNotConfirmed(`The Liquidium pool ${poolId} is not the ${asset} pool`);
	}

	if (chain === Chain.ETH) {
		await assertLiquidiumEthDepositAddress({
			identity,
			poolId,
			profileId,
			asset,
			action,
			address: flow.target.address
		});
	}

	return { profileId, flow };
};

// Best-effort load of markets + portfolio into `liquidiumStore`; errors are
// logged so a transient SDK/RPC failure never breaks the dashboard. Read-only:
// the profile is only created on the first write action.
export const loadLiquidium = async ({
	identity,
	ethAddress
}: {
	identity: NullishIdentity;
	ethAddress: OptionEthAddress;
}): Promise<void> => {
	if (isNullish(identity)) {
		liquidiumStore.reset();
		return;
	}

	try {
		const { market, accounts, positions } = liquidiumClient({ identity });

		// Prices feed only the Borrow form's USD math; a price-fetch failure must not block the
		// markets/portfolio refresh the Supply dashboard relies on — default to empty and log.
		const [pools, assetPrices] = await Promise.all([
			market.listPools(),
			market.getAssetPrices().catch((err: unknown): AssetPrices => {
				consoleError(err);
				return {};
			})
		]);
		const markets = pools.flatMap(mapLiquidiumMarketRails);

		const profileId = nonNullish(ethAddress) ? await accounts.getProfileId(ethAddress) : null;

		const portfolio = nonNullish(profileId)
			? mapLiquidiumPortfolio({
					reserves: await positions.getUserReserves(profileId),
					summary: await positions.getUserPositionSummary(profileId)
				})
			: null;

		liquidiumStore.set({ markets, portfolio, assetPrices });
	} catch (err: unknown) {
		consoleError(err);
	} finally {
		liquidiumStore.setLoaded(true);
	}
};

/**
 * The Liquidium pool a deposit of a ck token to an account reaches, when the account is the one that
 * credits it to the user's own Liquidium profile.
 *
 * Read from Liquidium the way OISY's own supply reads the pool and the profile it supplies to: the
 * pools Liquidium lists and the profile linked to the user's Ethereum address, both certified. The
 * listed pools are first looked up with a query, so a deposit to any other account is told apart
 * without waiting for the certified reads. `undefined` when the owner is not the Liquidium pool of
 * that ck token's asset (a pool holds the ck token of its own asset, as ckUSDT for USDT), the address
 * has no profile, or the subaccount credits another.
 */
export const loadLiquidiumInflowPool = async ({
	identity,
	ethAddress,
	owner,
	subaccount,
	ckTokenSymbol
}: {
	identity: Identity;
	ethAddress: EthAddress;
	owner: Principal;
	subaccount: Uint8Array;
	ckTokenSymbol: string;
}): Promise<Pool | undefined> => {
	const { market } = liquidiumClient({ identity });

	const pool = (await market.listPools()).find(
		({ id, asset }) => id === owner.toText() && `ck${asset}` === ckTokenSymbol
	);

	if (isNullish(pool)) {
		return;
	}

	const [pools, profileId] = await Promise.all([
		listLiquidiumPools({ identity }),
		getLiquidiumWalletProfile({ identity, ethAddress })
	]);

	if (
		!isListedLiquidiumPool({ pools, poolId: pool.id, asset: pool.asset }) ||
		isNullish(profileId)
	) {
		return;
	}

	return isLiquidiumInflowSubaccount({ subaccount, profileId }) ? pool : undefined;
};
