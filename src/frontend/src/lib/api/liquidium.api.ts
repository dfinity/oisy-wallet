import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { alchemyProviders } from '$eth/providers/alchemy.providers';
import { CanisterApi } from '$lib/api/canister.api';
import { LiquidiumEthDepositCanister } from '$lib/canisters/liquidium-eth-deposit.canister';
import {
	LiquidiumLendingCanister,
	type LiquidiumLendingPool,
	type LiquidiumLendingWallet
} from '$lib/canisters/liquidium-lending.canister';
import {
	LIQUIDIUM_ETH_DEPOSIT_CANISTER_ID,
	LIQUIDIUM_LENDING_CANISTER_ID,
	LIQUIDIUM_PARTNER_ID
} from '$lib/constants/liquidium.constants';
import type { CanisterApiFunctionParams } from '$lib/types/canister';
import { assertNonNullish } from '@dfinity/utils';
import type { Principal } from '@icp-sdk/core/principal';
import { LiquidiumClient, type LiquidiumClientConfig } from '@liquidium/client';
import { getAddress } from 'ethers/address';

// Liquidium SDK client for the signed-in identity, reusing oisy's Alchemy viem
// client for the SDK's EVM reads (no extra RPC secret). Environment defaults to mainnet.
export const liquidiumClient = ({
	identity,
	nullishIdentityErrorMessage
}: CanisterApiFunctionParams): LiquidiumClient => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	return new LiquidiumClient({
		// @icp-sdk/core v4 (oisy) ↔ v5 (SDK, isolated via package.json `overrides`) seam:
		// the Identity types are structurally identical but nominally distinct, so the SDK
		// boundary needs this cast — the one sanctioned exception to the no-`as unknown as` rule.
		identity: identity as unknown as LiquidiumClientConfig['identity'],
		evmPublicClient: alchemyProviders(ETHEREUM_NETWORK_ID).readContractClient,
		partner: LIQUIDIUM_PARTNER_ID,
		canisterIds: {
			lending: LIQUIDIUM_LENDING_CANISTER_ID,
			ethDeposit: LIQUIDIUM_ETH_DEPOSIT_CANISTER_ID
		}
	});
};

const lendingApi = new CanisterApi<LiquidiumLendingCanister>();
const ethDepositApi = new CanisterApi<LiquidiumEthDepositCanister>();

/**
 * The Liquidium profile linked to an Ethereum address, read certified. The address is checksummed
 * first, as the Liquidium client does before it reads or creates a profile.
 */
export const getLiquidiumWalletProfile = async ({
	identity,
	nullishIdentityErrorMessage,
	ethAddress
}: CanisterApiFunctionParams<{ ethAddress: string }>): Promise<Principal | undefined> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	const { getWalletProfile } = await lendingApi.getCanister({
		identity,
		canisterId: LIQUIDIUM_LENDING_CANISTER_ID,
		create: LiquidiumLendingCanister.create
	});

	return getWalletProfile({ account: getAddress(ethAddress), certified: true });
};

/**
 * The wallets linked to a Liquidium profile, read certified.
 */
export const listLiquidiumProfileWallets = async ({
	identity,
	nullishIdentityErrorMessage,
	profileId
}: CanisterApiFunctionParams<{ profileId: Principal }>): Promise<LiquidiumLendingWallet[]> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	const { getProfileWallets } = await lendingApi.getCanister({
		identity,
		canisterId: LIQUIDIUM_LENDING_CANISTER_ID,
		create: LiquidiumLendingCanister.create
	});

	return getProfileWallets({ profileId, certified: true });
};

/**
 * The pools Liquidium lists, read certified.
 */
export const listLiquidiumPools = async ({
	identity,
	nullishIdentityErrorMessage
}: CanisterApiFunctionParams): Promise<LiquidiumLendingPool[]> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	const { listPools } = await lendingApi.getCanister({
		identity,
		canisterId: LIQUIDIUM_LENDING_CANISTER_ID,
		create: LiquidiumLendingCanister.create
	});

	return listPools({ certified: true });
};

/**
 * The Ethereum address a deposit of a token to a pool account is sent to, read certified. No token
 * is ETH itself.
 */
export const getLiquidiumEthDepositAddress = async ({
	identity,
	nullishIdentityErrorMessage,
	owner,
	subaccount,
	token
}: CanisterApiFunctionParams<{
	owner: Principal;
	subaccount: Uint8Array;
	token?: string;
}>): Promise<string | undefined> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	const { getDepositAddress } = await ethDepositApi.getCanister({
		identity,
		canisterId: LIQUIDIUM_ETH_DEPOSIT_CANISTER_ID,
		create: LiquidiumEthDepositCanister.create
	});

	return getDepositAddress({ owner, subaccount, token, certified: true });
};
