import {
	LiquidiumLendingCanister,
	liquidiumLendingIdlFactory,
	type LiquidiumLendingService
} from '$lib/canisters/liquidium-lending.canister';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	mockLiquidiumProfileId,
	mockLiquidiumUsdtPoolId
} from '$tests/mocks/liquidium-inflow.mock';
import type { ActorSubclass } from '@icp-sdk/core/agent';
import { IDL } from '@icp-sdk/core/candid';
import { Principal } from '@icp-sdk/core/principal';
import { mock } from 'vitest-mock-extended';

describe('liquidium-lending.canister', () => {
	const service = mock<ActorSubclass<LiquidiumLendingService>>();
	const certifiedService = mock<ActorSubclass<LiquidiumLendingService>>();

	const createLending = () =>
		LiquidiumLendingCanister.create({
			canisterId: Principal.fromText('hyk4r-jqaaa-aaaar-qb4ca-cai'),
			identity: mockIdentity,
			serviceOverride: service,
			certifiedServiceOverride: certifiedService
		});

	const account = '0x1111111111111111111111111111111111111111';

	const pools = [
		{
			principal: Principal.fromText(mockLiquidiumUsdtPoolId),
			asset: [{ USDT: null }] as [{ USDT: null }]
		}
	];

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('getWalletProfile', () => {
		it('reads the profile with a certified call by default', async () => {
			certifiedService.get_wallet_profile.mockResolvedValue([mockLiquidiumProfileId]);

			const { getWalletProfile } = await createLending();

			await expect(getWalletProfile({ account })).resolves.toEqual(mockLiquidiumProfileId);

			expect(certifiedService.get_wallet_profile).toHaveBeenCalledExactlyOnceWith(account);
			expect(service.get_wallet_profile).not.toHaveBeenCalled();
		});

		it('reads the profile with a query when certified is false', async () => {
			service.get_wallet_profile.mockResolvedValue([mockLiquidiumProfileId]);

			const { getWalletProfile } = await createLending();

			await expect(getWalletProfile({ account, certified: false })).resolves.toEqual(
				mockLiquidiumProfileId
			);

			expect(certifiedService.get_wallet_profile).not.toHaveBeenCalled();
		});

		it('returns undefined when the address has no profile', async () => {
			certifiedService.get_wallet_profile.mockResolvedValue([]);

			const { getWalletProfile } = await createLending();

			await expect(getWalletProfile({ account })).resolves.toBeUndefined();
		});
	});

	describe('getProfileWallets', () => {
		const wallets = [
			{ chain: [{ Wallet: { ETH: null } }] as [{ Wallet: { ETH: null } }], address: account }
		];

		it('lists the wallets of the profile with a certified call by default', async () => {
			certifiedService.get_profile_wallets.mockResolvedValue(wallets);

			const { getProfileWallets } = await createLending();

			await expect(getProfileWallets({ profileId: mockLiquidiumProfileId })).resolves.toEqual(
				wallets
			);

			expect(certifiedService.get_profile_wallets).toHaveBeenCalledExactlyOnceWith(
				mockLiquidiumProfileId
			);
			expect(service.get_profile_wallets).not.toHaveBeenCalled();
		});

		it('lists them with a query when certified is false', async () => {
			service.get_profile_wallets.mockResolvedValue(wallets);

			const { getProfileWallets } = await createLending();

			await expect(
				getProfileWallets({ profileId: mockLiquidiumProfileId, certified: false })
			).resolves.toEqual(wallets);

			expect(certifiedService.get_profile_wallets).not.toHaveBeenCalled();
		});
	});

	describe('listPools', () => {
		it('lists the pools with a certified call by default', async () => {
			certifiedService.list_pools.mockResolvedValue(pools);

			const { listPools } = await createLending();

			await expect(listPools()).resolves.toEqual(pools);

			expect(certifiedService.list_pools).toHaveBeenCalledOnce();
			expect(service.list_pools).not.toHaveBeenCalled();
		});

		it('lists the pools with a query when certified is false', async () => {
			service.list_pools.mockResolvedValue(pools);

			const { listPools } = await createLending();

			await expect(listPools({ certified: false })).resolves.toEqual(pools);

			expect(certifiedService.list_pools).not.toHaveBeenCalled();
		});
	});

	describe('liquidiumLendingIdlFactory', () => {
		const funcOf = ({
			annotations,
			name
		}: {
			annotations: string[];
			name: string;
		}): IDL.FuncClass => {
			const [, func] =
				liquidiumLendingIdlFactory(annotations)({ IDL })._fields.find(
					([field]) => field === name
				) ?? [];

			assert(func instanceof IDL.FuncClass);

			return func;
		};

		it('marks the methods as queries only in the query variant', () => {
			expect(funcOf({ annotations: ['query'], name: 'get_wallet_profile' }).annotations).toEqual([
				'query'
			]);
			expect(funcOf({ annotations: ['query'], name: 'list_pools' }).annotations).toEqual(['query']);
			expect(funcOf({ annotations: [], name: 'get_wallet_profile' }).annotations).toEqual([]);
			expect(funcOf({ annotations: [], name: 'list_pools' }).annotations).toEqual([]);
			expect(funcOf({ annotations: ['query'], name: 'get_profile_wallets' }).annotations).toEqual([
				'query'
			]);
			expect(funcOf({ annotations: [], name: 'get_profile_wallets' }).annotations).toEqual([]);
		});

		// A wallet as the canister sends it, on a chain that may be newer than OISY's list.
		const WireWallet = IDL.Record({
			chain: IDL.Variant({
				Wallet: IDL.Variant({
					BTC: IDL.Null,
					ETH: IDL.Null,
					ICP: IDL.Null,
					SOL: IDL.Null,
					DOGE: IDL.Null
				})
			}),
			address: IDL.Text
		});

		it('decodes the chain and address of each wallet, and no chain for one it does not list', () => {
			const bytes = IDL.encode(
				[IDL.Vec(WireWallet)],
				[
					[
						{ chain: { Wallet: { ETH: null } }, address: account },
						{ chain: { Wallet: { DOGE: null } }, address: 'D-address' }
					]
				]
			);

			expect(
				IDL.decode(funcOf({ annotations: [], name: 'get_profile_wallets' }).retTypes, bytes)
			).toEqual([
				[
					{ chain: [{ Wallet: { ETH: null } }], address: account },
					{ chain: [], address: 'D-address' }
				]
			]);
		});

		// A pool as the canister sends it: more fields than OISY reads, and an asset that may be newer
		// than OISY's list.
		const WirePool = IDL.Record({
			principal: IDL.Principal,
			asset: IDL.Variant({
				BTC: IDL.Null,
				ETH: IDL.Null,
				ICP: IDL.Null,
				SOL: IDL.Null,
				USDC: IDL.Null,
				USDT: IDL.Null,
				DOGE: IDL.Null
			}),
			chain: IDL.Variant({ BTC: IDL.Null, ETH: IDL.Null, ICP: IDL.Null, SOL: IDL.Null }),
			frozen: IDL.Bool,
			supply_cap: IDL.Opt(IDL.Nat)
		});

		it('decodes the principal and asset of each pool, and no asset for one it does not list', () => {
			const dogePool = Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai');

			const bytes = IDL.encode(
				[IDL.Vec(WirePool)],
				[
					[
						{
							principal: Principal.fromText(mockLiquidiumUsdtPoolId),
							asset: { USDT: null },
							chain: { ETH: null },
							frozen: false,
							supply_cap: []
						},
						{
							principal: dogePool,
							asset: { DOGE: null },
							chain: { ICP: null },
							frozen: false,
							supply_cap: [1n]
						}
					]
				]
			);

			expect(IDL.decode(funcOf({ annotations: [], name: 'list_pools' }).retTypes, bytes)).toEqual([
				[
					{ principal: Principal.fromText(mockLiquidiumUsdtPoolId), asset: [{ USDT: null }] },
					{ principal: dogePool, asset: [] }
				]
			]);
		});
	});
});
