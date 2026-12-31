import type { EthAddress } from '$eth/types/address';
import * as liquidiumApi from '$lib/api/liquidium.api';
import type { LiquidiumLendingWallet } from '$lib/canisters/liquidium-lending.canister';
import {
	getOrCreateLiquidiumProfile,
	loadLiquidium,
	loadLiquidiumInflowPool,
	loadLiquidiumProfileHasOtherWallets,
	loadLiquidiumSupplyFlow
} from '$lib/services/liquidium.services';
import { btcAddressMainnetStore, solAddressMainnetStore } from '$lib/stores/address.store';
import { liquidiumStore } from '$lib/stores/liquidium.store';
import {
	LiquidiumDestinationNotConfirmedError,
	LiquidiumProfileWithOtherWalletsError
} from '$lib/types/errors';
import type { LiquidiumMarket, LiquidiumPortfolio } from '$lib/types/liquidium';
import * as liquidiumUtils from '$lib/utils/liquidium.utils';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import en from '$tests/mocks/i18n.mock';
import {
	mockIdentity,
	mockPrincipal,
	mockPrincipalText,
	mockPrincipalText2
} from '$tests/mocks/identity.mock';
import {
	mockLiquidiumProfileId,
	mockLiquidiumRepaySubaccount,
	mockLiquidiumSupplySubaccount,
	mockLiquidiumUsdtPoolId
} from '$tests/mocks/liquidium-inflow.mock';
import { mockSolAddress, mockSolAddress2 } from '$tests/mocks/sol.mock';
import { encodeIcrcAccount } from '@icp-sdk/canisters/ledger/icrc';
import { Principal } from '@icp-sdk/core/principal';
import { USDT_CONTRACT_ADDRESS, type Pool } from '@liquidium/client';
import { get } from 'svelte/store';

vi.mock('$lib/api/liquidium.api', () => ({
	liquidiumClient: vi.fn(),
	getLiquidiumWalletProfile: vi.fn(),
	listLiquidiumPools: vi.fn(),
	listLiquidiumProfileWallets: vi.fn(),
	getLiquidiumEthDepositAddress: vi.fn()
}));

vi.mock(import('$lib/utils/liquidium.utils'), async (importOriginal) => ({
	...(await importOriginal()),
	mapLiquidiumMarketRails: vi.fn(),
	mapLiquidiumPortfolio: vi.fn()
}));

describe('liquidium.services', () => {
	const ethAddress = '0x1111111111111111111111111111111111111111' as EthAddress;
	const profileId = 'profile-principal-text';

	const getProfileId = vi.fn();
	const createProfile = vi.fn();
	const listPools = vi.fn();
	const getAssetPrices = vi.fn();
	const getUserReserves = vi.fn();
	const getUserPositionSummary = vi.fn();
	const supply = vi.fn();

	const market: LiquidiumMarket = {
		poolId: 'pool-btc',
		asset: 'BTC',
		chain: 'BTC',
		supplyApy: 5,
		borrowApy: 9,
		frozen: false,
		available: true
	};
	const portfolio = { netValueUsd: 60 } as LiquidiumPortfolio;

	beforeEach(() => {
		vi.clearAllMocks();
		liquidiumStore.reset();
		vi.mocked(liquidiumApi.liquidiumClient).mockReturnValue({
			accounts: { getProfileId, createProfile },
			market: { listPools, getAssetPrices },
			positions: { getUserReserves, getUserPositionSummary },
			lending: { supply }
		} as unknown as ReturnType<typeof liquidiumApi.liquidiumClient>);
		vi.mocked(liquidiumUtils.mapLiquidiumMarketRails).mockReturnValue([market]);
		vi.mocked(liquidiumUtils.mapLiquidiumPortfolio).mockReturnValue(portfolio);
		getAssetPrices.mockResolvedValue({});
		vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
			{ chain: [{ Wallet: { ETH: null } }], address: ethAddress }
		]);
		solAddressMainnetStore.set({ data: mockSolAddress, certified: true });
		btcAddressMainnetStore.set({ data: mockBtcAddress, certified: true });
	});

	const ownEthWallet: LiquidiumLendingWallet = {
		chain: [{ Wallet: { ETH: null } }],
		address: ethAddress
	};

	const otherEthWallet = {
		chain: [{ Wallet: { ETH: null } }] as [{ Wallet: { ETH: null } }],
		address: '0x3333333333333333333333333333333333333333'
	};

	const ownSolWallet: LiquidiumLendingWallet = {
		chain: [{ Wallet: { SOL: null } }],
		address: mockSolAddress
	};

	const ownBtcWallet: LiquidiumLendingWallet = {
		chain: [{ Wallet: { BTC: null } }],
		address: mockBtcAddress
	};

	const ownIcpWallet: LiquidiumLendingWallet = {
		chain: [{ Wallet: { ICP: null } }],
		address: mockPrincipalText
	};

	describe('getOrCreateLiquidiumProfile', () => {
		it('returns the existing profile, read certified, without creating one', async () => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(mockLiquidiumProfileId);

			const result = await getOrCreateLiquidiumProfile({ identity: mockIdentity, ethAddress });

			expect(result).toBe(mockLiquidiumProfileId.toText());
			expect(liquidiumApi.getLiquidiumWalletProfile).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ethAddress
			});
			expect(getProfileId).not.toHaveBeenCalled();
			expect(createProfile).not.toHaveBeenCalled();
		});

		it('creates an ETH-owned profile when none exists', async () => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(undefined);
			createProfile.mockResolvedValue(profileId);

			const result = await getOrCreateLiquidiumProfile({ identity: mockIdentity, ethAddress });

			expect(result).toBe(profileId);
			expect(createProfile).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ account: ethAddress, chain: 'ETH' })
			);
		});
	});

	describe('loadLiquidium', () => {
		it('resets the store and does not call the SDK when there is no identity', async () => {
			liquidiumStore.set({ markets: [market], portfolio, assetPrices: {} });

			await loadLiquidium({ identity: null, ethAddress });

			expect(get(liquidiumStore)).toEqual({
				markets: [],
				portfolio: null,
				assetPrices: {},
				loaded: false
			});
			expect(liquidiumApi.liquidiumClient).not.toHaveBeenCalled();
		});

		it('loads markets only when the user has no profile', async () => {
			listPools.mockResolvedValue([{ id: 'pool-btc' }]);
			getProfileId.mockResolvedValue(null);

			await loadLiquidium({ identity: mockIdentity, ethAddress });

			expect(get(liquidiumStore)).toEqual({
				markets: [market],
				portfolio: null,
				assetPrices: {},
				loaded: true
			});
			expect(getUserReserves).not.toHaveBeenCalled();
			expect(getUserPositionSummary).not.toHaveBeenCalled();
		});

		it('skips the profile lookup entirely when no ETH address is available', async () => {
			listPools.mockResolvedValue([{ id: 'pool-btc' }]);

			await loadLiquidium({ identity: mockIdentity, ethAddress: undefined });

			expect(get(liquidiumStore).portfolio).toBeNull();
			expect(getProfileId).not.toHaveBeenCalled();
		});

		it('loads markets and portfolio when a profile exists', async () => {
			listPools.mockResolvedValue([{ id: 'pool-btc' }]);
			getProfileId.mockResolvedValue(profileId);
			getUserReserves.mockResolvedValue([]);
			getUserPositionSummary.mockResolvedValue({});

			await loadLiquidium({ identity: mockIdentity, ethAddress });

			expect(getUserReserves).toHaveBeenCalledExactlyOnceWith(profileId);
			expect(getUserPositionSummary).toHaveBeenCalledExactlyOnceWith(profileId);
			expect(get(liquidiumStore)).toEqual({
				markets: [market],
				portfolio,
				assetPrices: {},
				loaded: true
			});
		});

		it('still refreshes markets/portfolio when only the asset-prices call fails', async () => {
			listPools.mockResolvedValue([{ id: 'pool-btc' }]);
			getProfileId.mockResolvedValue(profileId);
			getUserReserves.mockResolvedValue([]);
			getUserPositionSummary.mockResolvedValue({});
			getAssetPrices.mockRejectedValue(new Error('prices down'));

			await loadLiquidium({ identity: mockIdentity, ethAddress });

			expect(get(liquidiumStore)).toEqual({
				markets: [market],
				portfolio,
				assetPrices: {},
				loaded: true
			});
		});

		it('swallows SDK errors and leaves the data unchanged, but settles the loaded flag', async () => {
			listPools.mockRejectedValue(new Error('rpc down'));

			await expect(loadLiquidium({ identity: mockIdentity, ethAddress })).resolves.toBeUndefined();

			expect(get(liquidiumStore)).toEqual({
				markets: [],
				portfolio: null,
				assetPrices: {},
				loaded: true
			});
		});

		it('keeps already-loaded positions when a refresh fails', async () => {
			listPools.mockResolvedValue([{ id: 'pool-btc' }]);
			getProfileId.mockResolvedValue(profileId);
			getUserReserves.mockResolvedValue([]);
			getUserPositionSummary.mockResolvedValue({});

			await loadLiquidium({ identity: mockIdentity, ethAddress });

			listPools.mockRejectedValue(new Error('rpc down'));

			await loadLiquidium({ identity: mockIdentity, ethAddress });

			expect(get(liquidiumStore)).toEqual({
				markets: [market],
				portfolio,
				assetPrices: {},
				loaded: true
			});
		});
	});

	describe('loadLiquidiumInflowPool', () => {
		const pool = { id: mockLiquidiumUsdtPoolId, asset: 'USDT' } as Pool;

		const params = {
			identity: mockIdentity,
			ethAddress,
			owner: Principal.fromText(mockLiquidiumUsdtPoolId),
			subaccount: mockLiquidiumSupplySubaccount,
			ckTokenSymbol: 'ckUSDT'
		};

		beforeEach(() => {
			listPools.mockResolvedValue([pool]);
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText(mockLiquidiumUsdtPoolId), asset: [{ USDT: null }] }
			]);
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(mockLiquidiumProfileId);
		});

		it('returns the pool for the subaccount that credits the profile of the user', async () => {
			await expect(loadLiquidiumInflowPool(params)).resolves.toEqual(pool);

			expect(liquidiumApi.listLiquidiumPools).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity
			});
			expect(liquidiumApi.getLiquidiumWalletProfile).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ethAddress
			});
			expect(liquidiumApi.listLiquidiumProfileWallets).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				profileId: mockLiquidiumProfileId
			});
			expect(getProfileId).not.toHaveBeenCalled();
		});

		it('returns undefined when the profile of the user has another wallet too', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				{ chain: [{ Wallet: { ETH: null } }], address: ethAddress },
				otherEthWallet
			]);

			await expect(loadLiquidiumInflowPool(params)).resolves.toBeUndefined();
		});

		it('returns the pool when the other wallet of the profile is the Solana address of the user', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				ownSolWallet
			]);

			await expect(loadLiquidiumInflowPool(params)).resolves.toEqual(pool);
		});

		it('returns the pool when the other wallets of the profile are the Bitcoin, Solana and ICP addresses of the user', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				ownBtcWallet,
				ownSolWallet,
				ownIcpWallet
			]);

			await expect(loadLiquidiumInflowPool(params)).resolves.toEqual(pool);
		});

		it('returns undefined when the certified pools do not list the pool', async () => {
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai'), asset: [{ USDT: null }] }
			]);

			await expect(loadLiquidiumInflowPool(params)).resolves.toBeUndefined();
		});

		it('returns undefined when the certified pools list the pool for another asset', async () => {
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText(mockLiquidiumUsdtPoolId), asset: [{ USDC: null }] }
			]);

			await expect(loadLiquidiumInflowPool(params)).resolves.toBeUndefined();
		});

		it('returns undefined for an account that is not a Liquidium pool, without reading the profile', async () => {
			await expect(
				loadLiquidiumInflowPool({
					...params,
					owner: Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai')
				})
			).resolves.toBeUndefined();

			expect(liquidiumApi.listLiquidiumPools).not.toHaveBeenCalled();
			expect(liquidiumApi.getLiquidiumWalletProfile).not.toHaveBeenCalled();
		});

		it('returns undefined for a deposit of another ck token than the pool holds', async () => {
			await expect(
				loadLiquidiumInflowPool({ ...params, ckTokenSymbol: 'ckUSDC' })
			).resolves.toBeUndefined();

			expect(liquidiumApi.listLiquidiumPools).not.toHaveBeenCalled();
			expect(liquidiumApi.getLiquidiumWalletProfile).not.toHaveBeenCalled();
		});

		it('returns undefined when the address has no Liquidium profile', async () => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(undefined);

			await expect(loadLiquidiumInflowPool(params)).resolves.toBeUndefined();
		});

		it('returns undefined for the subaccount of another profile, without reading its wallets', async () => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(
				Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai')
			);

			await expect(loadLiquidiumInflowPool(params)).resolves.toBeUndefined();

			expect(liquidiumApi.listLiquidiumProfileWallets).not.toHaveBeenCalled();
		});

		it('rejects when Liquidium does not answer', async () => {
			listPools.mockRejectedValue(new Error('unavailable'));

			await expect(loadLiquidiumInflowPool(params)).rejects.toThrow('unavailable');
		});

		it('rejects when a certified read fails', async () => {
			vi.mocked(liquidiumApi.listLiquidiumPools).mockRejectedValue(new Error('unavailable'));

			await expect(loadLiquidiumInflowPool(params)).rejects.toThrow('unavailable');
		});
	});

	describe('loadLiquidiumProfileHasOtherWallets', () => {
		const params = { identity: mockIdentity, ethAddress };

		beforeEach(() => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(mockLiquidiumProfileId);
		});

		it('reads the wallets of the certified profile', async () => {
			await expect(loadLiquidiumProfileHasOtherWallets(params)).resolves.toBeFalsy();

			expect(liquidiumApi.getLiquidiumWalletProfile).toHaveBeenCalledExactlyOnceWith(params);
			expect(liquidiumApi.listLiquidiumProfileWallets).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				profileId: mockLiquidiumProfileId
			});
		});

		it("is true when the profile has another wallet besides the user's own", async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				otherEthWallet
			]);

			await expect(loadLiquidiumProfileHasOtherWallets(params)).resolves.toBeTruthy();
		});

		it('is false when the user has no profile, without reading wallets', async () => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(undefined);

			await expect(loadLiquidiumProfileHasOtherWallets(params)).resolves.toBeFalsy();

			expect(liquidiumApi.listLiquidiumProfileWallets).not.toHaveBeenCalled();
		});

		it('rejects when the wallets cannot be read', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockRejectedValue(
				new Error('unavailable')
			);

			await expect(loadLiquidiumProfileHasOtherWallets(params)).rejects.toThrow('unavailable');
		});
	});

	describe('loadLiquidiumSupplyFlow', () => {
		const poolId = mockLiquidiumUsdtPoolId;
		const depositAddress = '0x2222222222222222222222222222222222222222';

		const flowFor = (target: { asset: string; chain: string; address: string }) => ({
			type: 'transfer',
			target: { poolId, action: 'deposit', ...target },
			status: 'pending',
			submit: vi.fn()
		});

		// Shown in the toast in the user's language; the reason is only logged.
		const notConfirmed = new LiquidiumDestinationNotConfirmedError(
			en.liquidium.text.destination_not_confirmed
		);

		const icpFlow = flowFor({ asset: 'USDT', chain: 'ICP', address: `${poolId}-abc.0100` });
		const ethFlow = flowFor({ asset: 'USDT', chain: 'ETH', address: depositAddress });

		const params = {
			identity: mockIdentity,
			ethAddress,
			poolId,
			chain: 'ICP',
			asset: 'USDT',
			action: 'deposit'
		} as const;

		beforeEach(() => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockResolvedValue(mockLiquidiumProfileId);
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText(poolId), asset: [{ USDT: null }] }
			]);
			vi.mocked(liquidiumApi.getLiquidiumEthDepositAddress).mockResolvedValue(depositAddress);
			supply.mockResolvedValue(icpFlow);
		});

		it('builds the flow for the certified profile and pool', async () => {
			await expect(loadLiquidiumSupplyFlow(params)).resolves.toEqual({
				profileId: mockLiquidiumProfileId.toText(),
				flow: icpFlow
			});

			expect(liquidiumApi.getLiquidiumWalletProfile).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ethAddress
			});
			expect(liquidiumApi.listLiquidiumPools).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity
			});
			expect(supply).toHaveBeenCalledExactlyOnceWith({
				profileId: mockLiquidiumProfileId.toText(),
				poolId,
				chain: 'ICP',
				action: 'deposit'
			});
			expect(liquidiumApi.listLiquidiumProfileWallets).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				profileId: mockLiquidiumProfileId
			});
			expect(getProfileId).not.toHaveBeenCalled();
			expect(liquidiumApi.getLiquidiumEthDepositAddress).not.toHaveBeenCalled();
		});

		it('keeps a profile whose one wallet is the address in another letter case', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				{ chain: [{ Wallet: { ETH: null } }], address: ethAddress.toUpperCase() }
			]);

			await expect(loadLiquidiumSupplyFlow(params)).resolves.toEqual({
				profileId: mockLiquidiumProfileId.toText(),
				flow: icpFlow
			});
		});

		it('keeps a profile whose other wallet is the Solana address of the user', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				ownSolWallet
			]);

			await expect(loadLiquidiumSupplyFlow(params)).resolves.toEqual({
				profileId: mockLiquidiumProfileId.toText(),
				flow: icpFlow
			});
		});

		it('keeps a profile whose other wallets are the Bitcoin, Solana and ICP addresses of the user', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				ownBtcWallet,
				ownSolWallet,
				ownIcpWallet
			]);

			await expect(loadLiquidiumSupplyFlow(params)).resolves.toEqual({
				profileId: mockLiquidiumProfileId.toText(),
				flow: icpFlow
			});
		});

		it('keeps a profile whose Bitcoin wallet is the address of the user in upper case', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				{ chain: [{ Wallet: { BTC: null } }], address: mockBtcAddress.toUpperCase() }
			]);

			await expect(loadLiquidiumSupplyFlow(params)).resolves.toEqual({
				profileId: mockLiquidiumProfileId.toText(),
				flow: icpFlow
			});
		});

		it('sends nothing to a profile with a Bitcoin wallet while the Bitcoin address of the user is not loaded', async () => {
			btcAddressMainnetStore.reset();

			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				ownBtcWallet
			]);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toBeInstanceOf(
				LiquidiumProfileWithOtherWalletsError
			);

			expect(supply).not.toHaveBeenCalled();
		});

		it('sends nothing to a profile with a Solana wallet while the Solana address of the user is not loaded', async () => {
			solAddressMainnetStore.reset();

			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				ownSolWallet
			]);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toBeInstanceOf(
				LiquidiumProfileWithOtherWalletsError
			);

			expect(supply).not.toHaveBeenCalled();
		});

		it.each([
			{
				description: 'another Ethereum wallet besides the address',
				wallets: [{ chain: [{ Wallet: { ETH: null } }], address: ethAddress }, otherEthWallet]
			},
			{ description: 'only another Ethereum wallet', wallets: [otherEthWallet] },
			{
				description: 'another Bitcoin wallet',
				wallets: [
					{ chain: [{ Wallet: { ETH: null } }], address: ethAddress },
					{
						chain: [{ Wallet: { BTC: null } }],
						address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
					}
				]
			},
			{
				description: 'another ICP wallet',
				wallets: [ownEthWallet, { chain: [{ Wallet: { ICP: null } }], address: mockPrincipalText2 }]
			},
			{
				description: 'the principal of the user with a subaccount',
				wallets: [
					ownEthWallet,
					{
						chain: [{ Wallet: { ICP: null } }],
						address: encodeIcrcAccount({
							owner: mockPrincipal,
							subaccount: new Uint8Array(32).fill(1)
						})
					}
				]
			},
			{
				description: 'the principal of the user as a Solana wallet',
				wallets: [ownEthWallet, { chain: [{ Wallet: { SOL: null } }], address: mockPrincipalText }]
			},
			{
				description: 'another Solana wallet',
				wallets: [ownEthWallet, { chain: [{ Wallet: { SOL: null } }], address: mockSolAddress2 }]
			},
			{
				description: 'the Solana address of the user in another letter case',
				wallets: [
					ownEthWallet,
					{ chain: [{ Wallet: { SOL: null } }], address: mockSolAddress.toLowerCase() }
				]
			},
			{
				description: 'the Solana address of the user as an Ethereum wallet',
				wallets: [ownEthWallet, { chain: [{ Wallet: { ETH: null } }], address: mockSolAddress }]
			},
			{
				description: 'a wallet on a chain OISY does not know',
				wallets: [{ chain: [], address: ethAddress }]
			},
			{ description: 'no wallet at all', wallets: [] }
		] as { description: string; wallets: LiquidiumLendingWallet[] }[])(
			'sends nothing to a profile with $description',
			async ({ wallets }) => {
				vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue(wallets);

				const result = loadLiquidiumSupplyFlow(params);

				await expect(result).rejects.toBeInstanceOf(LiquidiumProfileWithOtherWalletsError);
				await expect(result).rejects.toThrow(en.liquidium.text.profile_with_other_wallets);

				expect(supply).not.toHaveBeenCalled();
			}
		);

		it('repays a profile with other wallets once the user accepted them, without reading its wallets', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				otherEthWallet
			]);

			await expect(
				loadLiquidiumSupplyFlow({
					...params,
					action: 'repayment',
					otherWalletsAccepted: true
				})
			).resolves.toEqual({ profileId: mockLiquidiumProfileId.toText(), flow: icpFlow });

			expect(liquidiumApi.listLiquidiumProfileWallets).not.toHaveBeenCalled();
		});

		it('sends no supply to a profile with other wallets, even with them accepted', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				otherEthWallet
			]);

			await expect(
				loadLiquidiumSupplyFlow({ ...params, otherWalletsAccepted: true })
			).rejects.toBeInstanceOf(LiquidiumProfileWithOtherWalletsError);

			expect(supply).not.toHaveBeenCalled();
		});

		it('sends no repayment to a profile with other wallets the user did not accept', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockResolvedValue([
				ownEthWallet,
				otherEthWallet
			]);

			await expect(
				loadLiquidiumSupplyFlow({ ...params, action: 'repayment' })
			).rejects.toBeInstanceOf(LiquidiumProfileWithOtherWalletsError);

			expect(supply).not.toHaveBeenCalled();
		});

		it('rejects when the wallets of the profile cannot be read', async () => {
			vi.mocked(liquidiumApi.listLiquidiumProfileWallets).mockRejectedValue(
				new Error('unavailable')
			);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toThrow('unavailable');

			expect(supply).not.toHaveBeenCalled();
		});

		it('refuses a pool the certified pools do not list', async () => {
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai'), asset: [{ USDT: null }] }
			]);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toThrow(notConfirmed);

			expect(supply).not.toHaveBeenCalled();
		});

		it('refuses with the translated error and logs the reason', async () => {
			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([]);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toBeInstanceOf(
				LiquidiumDestinationNotConfirmedError
			);

			expect(consoleErrorSpy).toHaveBeenCalledExactlyOnceWith(
				`Liquidium lists no USDT pool ${poolId}`
			);
		});

		it('refuses a pool the certified pools list for another asset', async () => {
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText(poolId), asset: [{ USDC: null }] }
			]);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toThrow(notConfirmed);

			expect(supply).not.toHaveBeenCalled();
		});

		it('refuses a pool whose asset OISY does not know', async () => {
			vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
				{ principal: Principal.fromText(poolId), asset: [] }
			]);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toThrow(notConfirmed);

			expect(supply).not.toHaveBeenCalled();
		});

		it('refuses a flow the client built for another asset', async () => {
			supply.mockResolvedValue(
				flowFor({ asset: 'USDC', chain: 'ICP', address: `${poolId}-abc.0100` })
			);

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toThrow(notConfirmed);
		});

		it('rejects when a certified read fails', async () => {
			vi.mocked(liquidiumApi.getLiquidiumWalletProfile).mockRejectedValue(new Error('unavailable'));

			await expect(loadLiquidiumSupplyFlow(params)).rejects.toThrow('unavailable');

			expect(supply).not.toHaveBeenCalled();
		});

		describe('on Ethereum', () => {
			const ethParams = { ...params, chain: 'ETH' } as const;

			beforeEach(() => {
				supply.mockResolvedValue(ethFlow);
			});

			it('reads the deposit address of the supply subaccount certified and keeps an equal one', async () => {
				vi.mocked(liquidiumApi.getLiquidiumEthDepositAddress).mockResolvedValue(
					depositAddress.toUpperCase().replace('0X', '0x')
				);

				await expect(loadLiquidiumSupplyFlow(ethParams)).resolves.toEqual({
					profileId: mockLiquidiumProfileId.toText(),
					flow: ethFlow
				});

				expect(liquidiumApi.getLiquidiumEthDepositAddress).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					owner: Principal.fromText(poolId),
					subaccount: mockLiquidiumSupplySubaccount,
					token: USDT_CONTRACT_ADDRESS
				});
			});

			it('reads the deposit address of the repay subaccount for a repayment', async () => {
				await loadLiquidiumSupplyFlow({ ...ethParams, action: 'repayment' });

				expect(liquidiumApi.getLiquidiumEthDepositAddress).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					owner: Principal.fromText(poolId),
					subaccount: mockLiquidiumRepaySubaccount,
					token: USDT_CONTRACT_ADDRESS
				});
			});

			it('names no token for native ETH', async () => {
				vi.mocked(liquidiumApi.listLiquidiumPools).mockResolvedValue([
					{ principal: Principal.fromText(poolId), asset: [{ ETH: null }] }
				]);
				supply.mockResolvedValue(flowFor({ asset: 'ETH', chain: 'ETH', address: depositAddress }));

				await loadLiquidiumSupplyFlow({ ...ethParams, asset: 'ETH' });

				expect(liquidiumApi.getLiquidiumEthDepositAddress).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					owner: Principal.fromText(poolId),
					subaccount: mockLiquidiumSupplySubaccount,
					token: undefined
				});
			});

			it('refuses an address that differs from the certified one', async () => {
				vi.mocked(liquidiumApi.getLiquidiumEthDepositAddress).mockResolvedValue(
					'0x3333333333333333333333333333333333333333'
				);

				await expect(loadLiquidiumSupplyFlow(ethParams)).rejects.toThrow(notConfirmed);
			});

			it('refuses when the deposit canister has no address', async () => {
				vi.mocked(liquidiumApi.getLiquidiumEthDepositAddress).mockResolvedValue(undefined);

				await expect(loadLiquidiumSupplyFlow(ethParams)).rejects.toThrow(notConfirmed);
			});
		});
	});
});
