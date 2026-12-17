import { getAgent } from '$lib/actors/agents.ic';
import type { CreateCanisterOptions } from '$lib/types/canister';
import { Canister, createServices, toNullable, type QueryParams } from '@dfinity/utils';
import type { ActorMethod } from '@icp-sdk/core/agent';
import type { IDL } from '@icp-sdk/core/candid';
import type { Principal } from '@icp-sdk/core/principal';

interface LiquidiumEthDepositAccount {
	owner: Principal;
	subaccount: [] | [Uint8Array];
}

export interface LiquidiumEthDepositService {
	get_deposit_address: ActorMethod<
		[LiquidiumEthDepositAccount, [] | [string]],
		{ Ok: string } | { Err: null }
	>;
}

// Only the read OISY makes itself, with the error left undecoded: OISY needs the address or nothing.
// The canister marks the method as a query; called as an update call it is answered by the subnet as
// a whole, which the canister allows for any caller but the anonymous one.
export const liquidiumEthDepositIdlFactory =
	(annotations: string[]): IDL.InterfaceFactory =>
	({ IDL }) => {
		const Account = IDL.Record({
			owner: IDL.Principal,
			subaccount: IDL.Opt(IDL.Vec(IDL.Nat8))
		});

		return IDL.Service({
			get_deposit_address: IDL.Func(
				[Account, IDL.Opt(IDL.Text)],
				[IDL.Variant({ Ok: IDL.Text, Err: IDL.Reserved })],
				annotations
			)
		});
	};

export class LiquidiumEthDepositCanister extends Canister<LiquidiumEthDepositService> {
	static async create({
		identity,
		...options
	}: CreateCanisterOptions<LiquidiumEthDepositService>): Promise<LiquidiumEthDepositCanister> {
		const agent = await getAgent({ identity });

		const { service, certifiedService, canisterId } = createServices<LiquidiumEthDepositService>({
			options: { ...options, agent },
			idlFactory: liquidiumEthDepositIdlFactory(['query']),
			certifiedIdlFactory: liquidiumEthDepositIdlFactory([])
		});

		return new LiquidiumEthDepositCanister(canisterId, service, certifiedService);
	}

	/**
	 * The Ethereum address a deposit of a token to a pool account is sent to, `undefined` when the
	 * canister has none. No token is ETH itself.
	 *
	 * Certified by default: OISY sends a native ETH, USDC or USDT supply or repayment to this address.
	 */
	getDepositAddress = async ({
		owner,
		subaccount,
		token,
		certified = true
	}: {
		owner: Principal;
		subaccount: Uint8Array;
		token?: string;
	} & QueryParams): Promise<string | undefined> => {
		const { get_deposit_address } = this.caller({ certified });

		const result = await get_deposit_address(
			{ owner, subaccount: [subaccount] },
			toNullable(token)
		);

		return 'Ok' in result ? result.Ok : undefined;
	};
}
