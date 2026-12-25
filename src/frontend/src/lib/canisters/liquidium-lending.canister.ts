import { getAgent } from '$lib/actors/agents.ic';
import type { CreateCanisterOptions } from '$lib/types/canister';
import { Canister, createServices, fromNullable, type QueryParams } from '@dfinity/utils';
import type { ActorMethod } from '@icp-sdk/core/agent';
import type { IDL } from '@icp-sdk/core/candid';
import type { Principal } from '@icp-sdk/core/principal';

type LiquidiumLendingAsset =
	{ BTC: null } | { ETH: null } | { ICP: null } | { SOL: null } | { USDC: null } | { USDT: null };

export interface LiquidiumLendingPool {
	principal: Principal;
	// Not an option on the canister: an asset this type does not list yet decodes as none.
	asset: [] | [LiquidiumLendingAsset];
}

type LiquidiumLendingWalletChain = { BTC: null } | { ETH: null } | { ICP: null } | { SOL: null };

export interface LiquidiumLendingWallet {
	// Not an option on the canister: a chain this type does not list yet decodes as none.
	chain: [] | [{ Wallet: LiquidiumLendingWalletChain }];
	address: string;
}

export interface LiquidiumLendingService {
	get_profile_wallets: ActorMethod<[Principal], LiquidiumLendingWallet[]>;
	get_wallet_profile: ActorMethod<[string], [] | [Principal]>;
	list_pools: ActorMethod<[], LiquidiumLendingPool[]>;
}

// Only the reads OISY makes itself, and of a pool only its principal and asset: Candid leaves out
// the other fields when decoding. The canister marks these methods as queries; called as update calls
// they are answered by the subnet as a whole, which the canister allows for any caller but the
// anonymous one.
export const liquidiumLendingIdlFactory =
	(annotations: string[]): IDL.InterfaceFactory =>
	({ IDL }) => {
		const Asset = IDL.Variant({
			BTC: IDL.Null,
			ETH: IDL.Null,
			ICP: IDL.Null,
			SOL: IDL.Null,
			USDC: IDL.Null,
			USDT: IDL.Null
		});

		const Pool = IDL.Record({ principal: IDL.Principal, asset: IDL.Opt(Asset) });

		const WalletChain = IDL.Variant({
			BTC: IDL.Null,
			ETH: IDL.Null,
			ICP: IDL.Null,
			SOL: IDL.Null
		});

		const Wallet = IDL.Record({
			chain: IDL.Opt(IDL.Variant({ Wallet: WalletChain })),
			address: IDL.Text
		});

		return IDL.Service({
			get_profile_wallets: IDL.Func([IDL.Principal], [IDL.Vec(Wallet)], annotations),
			get_wallet_profile: IDL.Func([IDL.Text], [IDL.Opt(IDL.Principal)], annotations),
			list_pools: IDL.Func([], [IDL.Vec(Pool)], annotations)
		});
	};

export class LiquidiumLendingCanister extends Canister<LiquidiumLendingService> {
	static async create({
		identity,
		...options
	}: CreateCanisterOptions<LiquidiumLendingService>): Promise<LiquidiumLendingCanister> {
		const agent = await getAgent({ identity });

		const { service, certifiedService, canisterId } = createServices<LiquidiumLendingService>({
			options: { ...options, agent },
			idlFactory: liquidiumLendingIdlFactory(['query']),
			certifiedIdlFactory: liquidiumLendingIdlFactory([])
		});

		return new LiquidiumLendingCanister(canisterId, service, certifiedService);
	}

	/**
	 * The Liquidium profile linked to a wallet address, `undefined` when there is none.
	 *
	 * Certified by default: a supply or repayment is sent to the account that credits this profile.
	 */
	getWalletProfile = async ({
		account,
		certified = true
	}: { account: string } & QueryParams): Promise<Principal | undefined> => {
		const { get_wallet_profile } = this.caller({ certified });

		return fromNullable(await get_wallet_profile(account));
	};

	/**
	 * The wallets linked to a profile.
	 *
	 * Certified by default: a supply or repayment goes only to a profile whose one wallet is the user's.
	 */
	getProfileWallets = ({
		profileId,
		certified = true
	}: { profileId: Principal } & QueryParams): Promise<LiquidiumLendingWallet[]> => {
		const { get_profile_wallets } = this.caller({ certified });

		return get_profile_wallets(profileId);
	};

	/**
	 * The pools Liquidium lists.
	 *
	 * Certified by default: a supply or repayment of ICP or a ck token is sent to an account of its pool.
	 */
	listPools = ({ certified = true }: QueryParams = {}): Promise<LiquidiumLendingPool[]> => {
		const { list_pools } = this.caller({ certified });

		return list_pools();
	};
}
