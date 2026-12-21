import {
	LiquidiumEthDepositCanister,
	liquidiumEthDepositIdlFactory,
	type LiquidiumEthDepositService
} from '$lib/canisters/liquidium-eth-deposit.canister';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	mockLiquidiumSupplySubaccount,
	mockLiquidiumUsdtPoolId
} from '$tests/mocks/liquidium-inflow.mock';
import type { ActorSubclass } from '@icp-sdk/core/agent';
import { IDL } from '@icp-sdk/core/candid';
import { Principal } from '@icp-sdk/core/principal';
import { mock } from 'vitest-mock-extended';

describe('liquidium-eth-deposit.canister', () => {
	const service = mock<ActorSubclass<LiquidiumEthDepositService>>();
	const certifiedService = mock<ActorSubclass<LiquidiumEthDepositService>>();

	const createDeposit = () =>
		LiquidiumEthDepositCanister.create({
			canisterId: Principal.fromText('z5jz7-nyaaa-aaaar-qb6pq-cai'),
			identity: mockIdentity,
			serviceOverride: service,
			certifiedServiceOverride: certifiedService
		});

	const owner = Principal.fromText(mockLiquidiumUsdtPoolId);
	const token = '0xdac17f958d2ee523a2206206994597c13d831ec7';
	const address = '0x2222222222222222222222222222222222222222';

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('getDepositAddress', () => {
		it('reads the address with a certified call by default', async () => {
			certifiedService.get_deposit_address.mockResolvedValue({ Ok: address });

			const { getDepositAddress } = await createDeposit();

			await expect(
				getDepositAddress({ owner, subaccount: mockLiquidiumSupplySubaccount, token })
			).resolves.toBe(address);

			expect(certifiedService.get_deposit_address).toHaveBeenCalledExactlyOnceWith(
				{ owner, subaccount: [mockLiquidiumSupplySubaccount] },
				[token]
			);
			expect(service.get_deposit_address).not.toHaveBeenCalled();
		});

		it('names no token when none is given', async () => {
			certifiedService.get_deposit_address.mockResolvedValue({ Ok: address });

			const { getDepositAddress } = await createDeposit();

			await getDepositAddress({ owner, subaccount: mockLiquidiumSupplySubaccount });

			expect(certifiedService.get_deposit_address).toHaveBeenCalledExactlyOnceWith(
				{ owner, subaccount: [mockLiquidiumSupplySubaccount] },
				[]
			);
		});

		it('reads the address with a query when certified is false', async () => {
			service.get_deposit_address.mockResolvedValue({ Ok: address });

			const { getDepositAddress } = await createDeposit();

			await expect(
				getDepositAddress({
					owner,
					subaccount: mockLiquidiumSupplySubaccount,
					token,
					certified: false
				})
			).resolves.toBe(address);

			expect(certifiedService.get_deposit_address).not.toHaveBeenCalled();
		});

		it('returns undefined when the canister answers with an error', async () => {
			certifiedService.get_deposit_address.mockResolvedValue({ Err: null });

			const { getDepositAddress } = await createDeposit();

			await expect(
				getDepositAddress({ owner, subaccount: mockLiquidiumSupplySubaccount, token })
			).resolves.toBeUndefined();
		});
	});

	describe('liquidiumEthDepositIdlFactory', () => {
		const funcOf = (annotations: string[]): IDL.FuncClass => {
			const [, func] =
				liquidiumEthDepositIdlFactory(annotations)({ IDL })._fields.find(
					([field]) => field === 'get_deposit_address'
				) ?? [];

			assert(func instanceof IDL.FuncClass);

			return func;
		};

		it('marks the method as a query only in the query variant', () => {
			expect(funcOf(['query']).annotations).toEqual(['query']);
			expect(funcOf([]).annotations).toEqual([]);
		});

		it('decodes any error without its details', () => {
			const WireResult = IDL.Variant({
				Ok: IDL.Text,
				Err: IDL.Variant({ NotFound: IDL.Null, InvalidEvmAddress: IDL.Text })
			});

			const bytes = IDL.encode([WireResult], [{ Err: { InvalidEvmAddress: 'x' } }]);

			expect(IDL.decode(funcOf([]).retTypes, bytes)).toEqual([{ Err: null }]);
		});
	});
});
