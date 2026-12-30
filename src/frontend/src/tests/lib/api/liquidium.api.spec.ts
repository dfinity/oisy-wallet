import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { alchemyProviders, type AlchemyProvider } from '$eth/providers/alchemy.providers';
import {
	getLiquidiumEthDepositAddress,
	getLiquidiumWalletProfile,
	liquidiumClient,
	listLiquidiumPools,
	listLiquidiumProfileWallets
} from '$lib/api/liquidium.api';
import { LiquidiumEthDepositCanister } from '$lib/canisters/liquidium-eth-deposit.canister';
import { LiquidiumLendingCanister } from '$lib/canisters/liquidium-lending.canister';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	mockLiquidiumProfileId,
	mockLiquidiumSupplySubaccount,
	mockLiquidiumUsdtPoolId
} from '$tests/mocks/liquidium-inflow.mock';
import { Principal } from '@icp-sdk/core/principal';
import type * as liquidiumSdk from '@liquidium/client';
import { LiquidiumClient } from '@liquidium/client';
import { mock } from 'vitest-mock-extended';

vi.mock('$eth/providers/alchemy.providers', () => ({
	alchemyProviders: vi.fn()
}));

vi.mock('@liquidium/client', async (importOriginal) => ({
	...(await importOriginal<typeof liquidiumSdk>()),
	LiquidiumClient: vi.fn()
}));

describe('liquidium.api', () => {
	describe('liquidiumClient', () => {
		const readContractClient = mock<AlchemyProvider['readContractClient']>();

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(alchemyProviders).mockReturnValue(mock<AlchemyProvider>({ readContractClient }));
		});

		it('should create the client with the identity, the Alchemy read client and the oisy partner id', () => {
			const client = liquidiumClient({ identity: mockIdentity });

			expect(client).toBeInstanceOf(LiquidiumClient);
			expect(alchemyProviders).toHaveBeenCalledExactlyOnceWith(ETHEREUM_NETWORK_ID);
			expect(LiquidiumClient).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				evmPublicClient: readContractClient,
				partner: 'oisy',
				canisterIds: {
					lending: 'hyk4r-jqaaa-aaaar-qb4ca-cai',
					ethDeposit: 'z5jz7-nyaaa-aaaar-qb6pq-cai'
				}
			});
		});

		it('should throw without an identity', () => {
			expect(() =>
				liquidiumClient({ identity: undefined, nullishIdentityErrorMessage: 'No identity' })
			).toThrow('No identity');

			expect(LiquidiumClient).not.toHaveBeenCalled();
		});
	});

	describe('certified reads', () => {
		const lending = mock<LiquidiumLendingCanister>();
		const ethDeposit = mock<LiquidiumEthDepositCanister>();

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(LiquidiumLendingCanister, 'create').mockResolvedValue(lending);
			vi.spyOn(LiquidiumEthDepositCanister, 'create').mockResolvedValue(ethDeposit);
		});

		describe('getLiquidiumWalletProfile', () => {
			it('reads the profile of the checksummed address certified', async () => {
				lending.getWalletProfile.mockResolvedValue(mockLiquidiumProfileId);

				await expect(
					getLiquidiumWalletProfile({
						identity: mockIdentity,
						ethAddress: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045'
					})
				).resolves.toEqual(mockLiquidiumProfileId);

				expect(lending.getWalletProfile).toHaveBeenCalledExactlyOnceWith({
					account: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
					certified: true
				});
			});

			it('throws without an identity', async () => {
				await expect(
					getLiquidiumWalletProfile({
						identity: undefined,
						ethAddress: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045'
					})
				).rejects.toThrow();

				expect(lending.getWalletProfile).not.toHaveBeenCalled();
			});
		});

		describe('listLiquidiumProfileWallets', () => {
			it('lists the wallets of the profile certified', async () => {
				const wallets = [
					{
						chain: [{ Wallet: { ETH: null } }] as [{ Wallet: { ETH: null } }],
						address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
					}
				];

				lending.getProfileWallets.mockResolvedValue(wallets);

				await expect(
					listLiquidiumProfileWallets({ identity: mockIdentity, profileId: mockLiquidiumProfileId })
				).resolves.toEqual(wallets);

				expect(lending.getProfileWallets).toHaveBeenCalledExactlyOnceWith({
					profileId: mockLiquidiumProfileId,
					certified: true
				});
			});

			it('throws without an identity', async () => {
				await expect(
					listLiquidiumProfileWallets({ identity: undefined, profileId: mockLiquidiumProfileId })
				).rejects.toThrow();

				expect(lending.getProfileWallets).not.toHaveBeenCalled();
			});
		});

		describe('listLiquidiumPools', () => {
			it('lists the pools certified', async () => {
				const pools = [
					{
						principal: Principal.fromText(mockLiquidiumUsdtPoolId),
						asset: [{ USDT: null }] as [{ USDT: null }]
					}
				];

				lending.listPools.mockResolvedValue(pools);

				await expect(listLiquidiumPools({ identity: mockIdentity })).resolves.toEqual(pools);

				expect(lending.listPools).toHaveBeenCalledExactlyOnceWith({ certified: true });
			});

			it('throws without an identity', async () => {
				await expect(listLiquidiumPools({ identity: undefined })).rejects.toThrow();

				expect(lending.listPools).not.toHaveBeenCalled();
			});
		});

		describe('getLiquidiumEthDepositAddress', () => {
			const params = {
				owner: Principal.fromText(mockLiquidiumUsdtPoolId),
				subaccount: mockLiquidiumSupplySubaccount,
				token: '0xdac17f958d2ee523a2206206994597c13d831ec7'
			};

			it('reads the deposit address certified', async () => {
				ethDeposit.getDepositAddress.mockResolvedValue(
					'0x2222222222222222222222222222222222222222'
				);

				await expect(
					getLiquidiumEthDepositAddress({ identity: mockIdentity, ...params })
				).resolves.toBe('0x2222222222222222222222222222222222222222');

				expect(ethDeposit.getDepositAddress).toHaveBeenCalledExactlyOnceWith({
					...params,
					certified: true
				});
			});

			it('throws without an identity', async () => {
				await expect(
					getLiquidiumEthDepositAddress({ identity: undefined, ...params })
				).rejects.toThrow();

				expect(ethDeposit.getDepositAddress).not.toHaveBeenCalled();
			});
		});
	});
});
