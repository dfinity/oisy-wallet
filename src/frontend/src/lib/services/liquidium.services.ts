import type { OptionBtcAddress } from '$btc/types/address';
import type { EthAddress, OptionEthAddress } from '$eth/types/address';
import {
	getLiquidiumEthDepositAddress,
	getLiquidiumWalletProfile,
	liquidiumClient,
	listLiquidiumPools,
	listLiquidiumProfileWallets
} from '$lib/api/liquidium.api';
import type {
	LiquidiumLendingPool,
	LiquidiumLendingWallet
} from '$lib/canisters/liquidium-lending.canister';
import { LIQUIDIUM_INFLOW_SUBACCOUNT_PURPOSES } from '$lib/constants/liquidium.constants';
import { btcAddressMainnet, solAddressMainnet } from '$lib/derived/address.derived';
import { liquidiumWalletAdapter } from '$lib/services/liquidium-wallet-adapter.services';
import { i18n } from '$lib/stores/i18n.store';
import { liquidiumStore } from '$lib/stores/liquidium.store';
import {
	LiquidiumDestinationNotConfirmedError,
	LiquidiumProfileWithOtherWalletsError
} from '$lib/types/errors';
import type { NullishIdentity } from '$lib/types/identity';
import { consoleError } from '$lib/utils/console.utils';
import {
	encodeLiquidiumInflowSubaccount,
	isLiquidiumInflowSubaccount,
	mapLiquidiumMarketRails,
	mapLiquidiumPortfolio
} from '$lib/utils/liquidium.utils';
import type { OptionSolAddress } from '$sol/types/address';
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

const isOwnLiquidiumWallet = ({
	wallet: {
		chain: [chain],
		address
	},
	ethAddress,
	solAddress,
	btcAddress,
	principal
}: {
	wallet: LiquidiumLendingWallet;
	ethAddress: EthAddress;
	solAddress: OptionSolAddress;
	btcAddress: OptionBtcAddress;
	principal: Principal;
}): boolean => {
	if (isNullish(chain)) {
		return false;
	}

	if (Chain.ETH in chain.Wallet) {
		return address.toLowerCase() === ethAddress.toLowerCase();
	}

	// OISY's Bitcoin address is a bech32 one, and bech32 ignores case.
	if (Chain.BTC in chain.Wallet) {
		return nonNullish(btcAddress) && address.toLowerCase() === btcAddress.toLowerCase();
	}

	// A Solana address is case-sensitive.
	if (Chain.SOL in chain.Wallet) {
		return nonNullish(solAddress) && address === solAddress;
	}

	// Liquidium stores an ICP wallet as the plain principal, with no subaccount.
	return Chain.ICP in chain.Wallet && address === principal.toText();
};

// A profile OISY creates has the user's Ethereum address as its only wallet, and OISY never links
// another one to it. The user may link more on Liquidium itself, and Liquidium lets every wallet of a
// profile withdraw what the profile holds: so every wallet must be one of the user's own OISY
// addresses: the Ethereum one, the Bitcoin and Solana mainnet ones, or the principal.
const isOwnLiquidiumProfile = async ({
	identity,
	profileId,
	ethAddress
}: {
	identity: Identity;
	profileId: Principal;
	ethAddress: EthAddress;
}): Promise<boolean> => {
	const wallets = await listLiquidiumProfileWallets({ identity, profileId });

	const solAddress = get(solAddressMainnet);
	const btcAddress = get(btcAddressMainnet);
	const principal = identity.getPrincipal();

	return (
		wallets.length > 0 &&
		wallets.every((wallet) =>
			isOwnLiquidiumWallet({ wallet, ethAddress, solAddress, btcAddress, principal })
		)
	);
};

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
 * with certified calls, answered by the subnet as a whole: the profile and the pool. Every wallet of
 * the profile must be one of the user's own OISY addresses (Ethereum, Bitcoin or Solana mainnet, or
 * the principal), since every wallet of it can withdraw what it holds. On Ethereum, where the
 * destination is an address the deposit canister gives, it then reads that address certified too and
 * refuses one that differs.
 */
export const loadLiquidiumSupplyFlow = async ({
	identity,
	ethAddress,
	poolId,
	chain,
	asset,
	action,
	otherWalletsAccepted = false
}: {
	identity: Identity;
	ethAddress: EthAddress;
	poolId: string;
	chain: Chain;
	asset: string;
	action: SupplyAction;
	otherWalletsAccepted?: boolean;
}): Promise<{ profileId: string; flow: SupplyFlow }> => {
	const [profileId, pools] = await Promise.all([
		getOrCreateLiquidiumProfile({ identity, ethAddress }),
		listLiquidiumPools({ identity })
	]);

	if (!isListedLiquidiumPool({ pools, poolId, asset })) {
		throw destinationNotConfirmed(`Liquidium lists no ${asset} pool ${poolId}`);
	}

	// A repayment the user confirmed on a review that warned of the other wallets goes ahead without
	// the wallet check: it pays off the user's debt, and refusing it could leave the position to be
	// liquidated.
	if (
		!(action === SupplyAction.repayment && otherWalletsAccepted) &&
		!(await isOwnLiquidiumProfile({
			identity,
			profileId: Principal.fromText(profileId),
			ethAddress
		}))
	) {
		throw new LiquidiumProfileWithOtherWalletsError(
			get(i18n).liquidium.text.profile_with_other_wallets
		);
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

/**
 * Whether the user's Liquidium profile has wallets other than the user's own OISY addresses, read
 * certified, as the supply and repayment flow does. The repayment review warns of them, since every
 * wallet of the profile can withdraw the collateral a repayment frees. `false` when the user has no
 * profile.
 */
export const loadLiquidiumProfileHasOtherWallets = async ({
	identity,
	ethAddress
}: {
	identity: Identity;
	ethAddress: EthAddress;
}): Promise<boolean> => {
	const profileId = await getLiquidiumWalletProfile({ identity, ethAddress });

	if (isNullish(profileId)) {
		return false;
	}

	return !(await isOwnLiquidiumProfile({ identity, profileId, ethAddress }));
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
 * has no profile, the subaccount credits another, or the profile has wallets other than the user's
 * own OISY addresses, which OISY's own supply would not pay into either.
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

	if (!isLiquidiumInflowSubaccount({ subaccount, profileId })) {
		return;
	}

	return (await isOwnLiquidiumProfile({ identity, profileId, ethAddress })) ? pool : undefined;
};
