import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import {
	ETHEREUM_NETWORK,
	ETHEREUM_NETWORK_ID,
	SEPOLIA_NETWORK
} from '$env/networks/networks.eth.env';
import { ICP_NETWORK, ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import { SOLANA_DEVNET_NETWORK } from '$env/networks/networks.sol.env';
import { ONRAMPER_API_KEY, ONRAMPER_BASE_URL } from '$env/rest/onramper.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import type { Erc20Token } from '$eth/types/erc20';
import * as backendApi from '$lib/api/backend.api';
import { ONRAMPER_IDS_WAIT_MS } from '$lib/constants/onramper.constants';
import type {
	OnramperIdsByAddress,
	OnramperIdsLoading,
	OnramperNetworkWallet,
	OnramperWalletAddress
} from '$lib/types/onramper';
import type { Token } from '$lib/types/token';
import {
	buildOnramperLink,
	findOnramperId,
	indexOnramperIds,
	mapOnramperNetworkWallets,
	needsOnramperIdLookup,
	toOnramperTokenParams,
	type OnramperLinkParams
} from '$lib/utils/onramper.utils';
import type { SplToken } from '$sol/types/spl';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import { mockValidIcToken } from '$tests/mocks/ic-tokens.mock';
import { mockAccountIdentifierText, mockIdentity } from '$tests/mocks/identity.mock';
import { mockValidSplToken } from '$tests/mocks/spl-tokens.mock';
import type { Nullish } from '@dfinity/zod-schemas';

describe('onramper.utils', () => {
	describe('buildOnramperLink', () => {
		const mockSignature = 'a'.repeat(64);
		const mockV2Query =
			'apiKey=pk_test_x&mode=buy&sigV2=v2%3Aabc%3D%3D&sigV2Timestamp=2026-12-15T10%3A00%3A00.000Z' +
			'&sigV2Nonce=550e8400-e29b-41d4-a716-446655440000&sigV2Fields=apiKey%2Cmode';

		const networkWallets: OnramperNetworkWallet[] = [
			{ networkId: 'bitcoin', wallet: mockBtcAddress },
			{ networkId: 'icp', wallet: mockAccountIdentifierText }
		];

		const allParams: OnramperLinkParams = {
			mode: 'buy,sell',
			defaultCrypto: 'icp',
			defaultPaymentMethod: 'creditcard',
			onlyCryptos: ['btc', 'eth', 'icp'],
			onlyCryptoNetworks: ['bitcoin', 'ethereum'],
			sell_defaultCrypto: 'eth',
			sell_onlyCryptos: ['eth'],
			sell_onlyCryptoNetworks: ['ethereum'],
			supportRecurringPayments: true,
			enableCountrySelector: false,
			themeName: 'dark'
		};

		const minimalParams: OnramperLinkParams = {
			mode: 'buy',
			onlyCryptos: [],
			onlyCryptoNetworks: [],
			sell_onlyCryptos: [],
			supportRecurringPayments: false,
			enableCountrySelector: true,
			themeName: 'dark'
		};

		const mockSignedV2 = () =>
			vi
				.spyOn(backendApi, 'signOnramperWidgetUrlV2')
				.mockResolvedValue({ V2: { query: mockV2Query } });

		// The backend signs with V1 until it holds a V2 key: only the network wallets, which it returns
		// as the exact fragment it signed.
		const mockSignedV1 = (signedQuery: string) =>
			vi
				.spyOn(backendApi, 'signOnramperWidgetUrlV2')
				.mockResolvedValue({ V1: { signature: mockSignature, signed_query: signedQuery } });

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('sends the API key and every parameter but the theme to be signed', async () => {
			mockSignedV2();

			await buildOnramperLink({
				identity: mockIdentity,
				networkWallets,
				toParams: () => allParams
			});

			expect(backendApi.signOnramperWidgetUrlV2).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				networkWallets,
				params: {
					apiKey: ONRAMPER_API_KEY,
					mode: 'buy,sell',
					defaultCrypto: 'icp',
					defaultPaymentMethod: 'creditcard',
					onlyCryptos: 'btc,eth,icp',
					onlyCryptoNetworks: 'bitcoin,ethereum',
					sell_defaultCrypto: 'eth',
					sell_onlyCryptos: 'eth',
					sell_onlyCryptoNetworks: 'ethereum',
					supportRecurringPayments: 'true',
					enableCountrySelector: 'false'
				}
			});
		});

		it('leaves out the parameters without a value and the empty lists', async () => {
			mockSignedV2();

			await buildOnramperLink({
				identity: mockIdentity,
				networkWallets: [],
				toParams: () => minimalParams
			});

			expect(backendApi.signOnramperWidgetUrlV2).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				networkWallets: [],
				params: {
					apiKey: ONRAMPER_API_KEY,
					mode: 'buy',
					supportRecurringPayments: 'false',
					enableCountrySelector: 'true'
				}
			});
		});

		it('builds the link from the V2-signed query and the theme', async () => {
			mockSignedV2();

			await expect(
				buildOnramperLink({ identity: mockIdentity, networkWallets, toParams: () => allParams })
			).resolves.toBe(`${ONRAMPER_BASE_URL}?${mockV2Query}&themeName=dark`);
		});

		it('builds the link from the V1 signature while the backend holds no V2 key', async () => {
			const signedQuery = `networkWallets=bitcoin:${mockBtcAddress},icp:${mockAccountIdentifierText}`;
			mockSignedV1(signedQuery);

			await expect(
				buildOnramperLink({ identity: mockIdentity, networkWallets, toParams: () => allParams })
			).resolves.toBe(
				`${ONRAMPER_BASE_URL}?apiKey=${ONRAMPER_API_KEY}` +
					`&mode=buy,sell&defaultCrypto=icp&defaultPaymentMethod=creditcard` +
					`&onlyCryptos=btc,eth,icp&onlyCryptoNetworks=bitcoin,ethereum` +
					`&sell_defaultCrypto=eth&sell_onlyCryptos=eth&sell_onlyCryptoNetworks=ethereum` +
					`&supportRecurringPayments=true&enableCountrySelector=false&themeName=dark` +
					`&${signedQuery}` +
					`&signature=${mockSignature}`
			);
		});

		it('adds no signed fragment with V1 when there are no network wallets', async () => {
			mockSignedV1('');

			await expect(
				buildOnramperLink({
					identity: mockIdentity,
					networkWallets: [],
					toParams: () => minimalParams
				})
			).resolves.toBe(
				`${ONRAMPER_BASE_URL}?apiKey=${ONRAMPER_API_KEY}` +
					`&mode=buy&supportRecurringPayments=false&enableCountrySelector=true&themeName=dark` +
					`&signature=${mockSignature}`
			);
		});

		it('propagates errors from the backend signing call', async () => {
			vi.spyOn(backendApi, 'signOnramperWidgetUrlV2').mockRejectedValue(
				new Error('No OnRamper signing key or secret is configured on the backend canister.')
			);

			await expect(
				buildOnramperLink({
					identity: mockIdentity,
					networkWallets,
					toParams: () => minimalParams
				})
			).rejects.toThrow(/No OnRamper signing key or secret is configured/);
		});

		describe('with ids from OnRamper lists', () => {
			const listParams: OnramperLinkParams = {
				mode: 'buy,sell',
				onlyCryptos: ['aave_ethereum'],
				onlyCryptoNetworks: ['ethereum'],
				supportRecurringPayments: false,
				enableCountrySelector: false,
				themeName: 'dark'
			};

			const buyIds: OnramperIdsByAddress = new Map([['ethereum:0xaave', 'aave_ethereum']]);
			const sellIds: OnramperIdsByAddress = new Map([['ethereum:0xaave', 'aave_ethereum']]);

			const never = new Promise<OnramperIdsByAddress | undefined>(() => {});

			const arriving = ({ ids, after }: { ids: OnramperIdsByAddress; after: number }) =>
				new Promise<OnramperIdsByAddress>((resolve) => setTimeout(() => resolve(ids), after));

			beforeEach(() => {
				vi.useFakeTimers();

				mockSignedV2();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			const build = (onramperIds?: OnramperIdsLoading) => {
				const toParams = vi.fn(() => listParams);

				const state: { url?: string } = {};

				const link = buildOnramperLink({
					identity: mockIdentity,
					networkWallets: [],
					onramperIds,
					toParams
				}).then((url) => {
					state.url = url;
					return url;
				});

				return { toParams, state, link };
			};

			it('signs with the lists that came in', async () => {
				const { toParams, link } = build({
					buy: Promise.resolve(buyIds),
					sell: Promise.resolve(sellIds)
				});

				await expect(link).resolves.toBe(`${ONRAMPER_BASE_URL}?${mockV2Query}&themeName=dark`);

				expect(toParams).toHaveBeenCalledExactlyOnceWith({ buy: buyIds, sell: sellIds });
			});

			it('signs right away when no list is loading', async () => {
				const { toParams, link } = build();

				await link;

				expect(toParams).toHaveBeenCalledExactlyOnceWith(undefined);
			});

			it('waits for lists that arrive in time before signing', async () => {
				const { toParams, state, link } = build({
					buy: arriving({ ids: buyIds, after: ONRAMPER_IDS_WAIT_MS - 1 }),
					sell: arriving({ ids: sellIds, after: ONRAMPER_IDS_WAIT_MS - 1 })
				});

				await vi.advanceTimersByTimeAsync(ONRAMPER_IDS_WAIT_MS - 2);

				expect(state.url).toBeUndefined();
				expect(backendApi.signOnramperWidgetUrlV2).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1);
				await link;

				expect(toParams).toHaveBeenCalledExactlyOnceWith({ buy: buyIds, sell: sellIds });
				expect(backendApi.signOnramperWidgetUrlV2).toHaveBeenCalledOnce();
			});

			it('signs without the lists once the wait is over', async () => {
				const { toParams, state, link } = build({ buy: never, sell: never });

				await vi.advanceTimersByTimeAsync(ONRAMPER_IDS_WAIT_MS - 1);

				expect(state.url).toBeUndefined();
				expect(toParams).not.toHaveBeenCalled();
				expect(backendApi.signOnramperWidgetUrlV2).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1);
				await link;

				expect(toParams).toHaveBeenCalledExactlyOnceWith({ buy: undefined, sell: undefined });
				expect(backendApi.signOnramperWidgetUrlV2).toHaveBeenCalledOnce();
			});

			it('keeps a list that came in when the other is late', async () => {
				const { toParams, state, link } = build({ buy: Promise.resolve(buyIds), sell: never });

				await vi.advanceTimersByTimeAsync(ONRAMPER_IDS_WAIT_MS - 1);

				expect(state.url).toBeUndefined();

				await vi.advanceTimersByTimeAsync(1);
				await link;

				expect(toParams).toHaveBeenCalledExactlyOnceWith({ buy: buyIds, sell: undefined });
			});
		});
	});

	const aaveAddress = '0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9';
	const pyusdMint = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';

	// Imported tokens: no built-in OnRamper id.
	const aaveToken: Erc20Token = {
		...mockValidErc20Token,
		address: '0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9'
	};
	const pyusdToken: SplToken = { ...mockValidSplToken, address: pyusdMint };

	describe('indexOnramperIds', () => {
		it('finds an EVM address in any letter case', () => {
			const ids = indexOnramperIds([
				{ id: 'aave_ethereum', network: 'ethereum', address: aaveAddress.toUpperCase() }
			]);

			expect(findOnramperId({ token: aaveToken, ids })).toBe('aave_ethereum');
		});

		it('finds a Solana mint only in its own letter case', () => {
			expect(
				findOnramperId({
					token: pyusdToken,
					ids: indexOnramperIds([{ id: 'pyusd_solana', network: 'solana', address: pyusdMint }])
				})
			).toBe('pyusd_solana');

			expect(
				findOnramperId({
					token: pyusdToken,
					ids: indexOnramperIds([
						{ id: 'pyusd_solana', network: 'solana', address: pyusdMint.toLowerCase() }
					])
				})
			).toBeUndefined();
		});

		it('matches the network too', () => {
			const ids = indexOnramperIds([{ id: 'aave_base', network: 'base', address: aaveAddress }]);

			expect(findOnramperId({ token: aaveToken, ids })).toBeUndefined();
		});

		it('leaves out the tokens without an address', () => {
			const ids = indexOnramperIds([
				{ id: 'usdt_arbitrum', network: 'arbitrum', address: null },
				{ id: 'steth_ethereum', network: 'ethereum' },
				{ id: 'btc', network: 'bitcoin', address: '' }
			]);

			expect(ids.size).toBe(0);
		});

		it('leaves out an address listed under more than one id', () => {
			const ids = indexOnramperIds([
				{ id: 'eurc_ethereum', network: 'ethereum', address: aaveAddress },
				{ id: 'euroc_ethereum', network: 'ethereum', address: aaveAddress },
				{ id: 'eurc_ethereum', network: 'ethereum', address: aaveAddress }
			]);

			expect(findOnramperId({ token: aaveToken, ids })).toBeUndefined();
		});

		it('keeps an address listed twice under the same id', () => {
			const ids = indexOnramperIds([
				{ id: 'aave_ethereum', network: 'ethereum', address: aaveAddress },
				{ id: 'aave_ethereum', network: 'ethereum', address: aaveAddress }
			]);

			expect(findOnramperId({ token: aaveToken, ids })).toBe('aave_ethereum');
		});
	});

	describe('findOnramperId', () => {
		const ids: OnramperIdsByAddress = indexOnramperIds([
			{ id: 'aave_ethereum', network: 'ethereum', address: aaveAddress },
			{ id: 'pyusd_solana', network: 'solana', address: pyusdMint },
			{ id: 'ckbtc_icp', network: 'icp', address: mockValidIcToken.ledgerCanisterId }
		]);

		it('prefers the id from the list over a built-in one', () => {
			const token: Erc20Token = { ...aaveToken, buy: { onramperId: 'stale_id' } };

			expect(findOnramperId({ token, ids })).toBe('aave_ethereum');
		});

		it('falls back to the built-in id when the list has no match or is missing', () => {
			const token: Erc20Token = { ...mockValidErc20Token, buy: { onramperId: 'built_in' } };

			expect(findOnramperId({ token, ids })).toBe('built_in');
			expect(findOnramperId({ token: { ...aaveToken, buy: { onramperId: 'built_in' } } })).toBe(
				'built_in'
			);
		});

		it('keeps the built-in id of a native coin', () => {
			expect(findOnramperId({ token: ETHEREUM_TOKEN, ids })).toBe(ETHEREUM_TOKEN.buy?.onramperId);
		});

		it('finds an ERC-20 token by its contract address', () => {
			expect(findOnramperId({ token: aaveToken, ids })).toBe('aave_ethereum');
		});

		it('finds an SPL token by its mint', () => {
			expect(findOnramperId({ token: pyusdToken, ids })).toBe('pyusd_solana');
		});

		it('does not look up an ICRC token', () => {
			expect(findOnramperId({ token: mockValidIcToken, ids })).toBeUndefined();
		});

		it('does not look up a token on a network OnRamper does not cover', () => {
			expect(
				findOnramperId({ token: { ...pyusdToken, network: SOLANA_DEVNET_NETWORK }, ids })
			).toBeUndefined();

			expect(
				findOnramperId({ token: { ...aaveToken, network: SEPOLIA_NETWORK }, ids })
			).toBeUndefined();
		});

		it('finds nothing without a list', () => {
			expect(findOnramperId({ token: aaveToken })).toBeUndefined();
		});
	});

	describe('needsOnramperIdLookup', () => {
		it('is false for native coins', () => {
			expect(needsOnramperIdLookup([ETHEREUM_TOKEN, ICP_TOKEN])).toBeFalsy();
		});

		it('is true with an ERC-20 or SPL token, with or without a built-in id', () => {
			expect(needsOnramperIdLookup([ETHEREUM_TOKEN, aaveToken])).toBeTruthy();
			expect(needsOnramperIdLookup([pyusdToken])).toBeTruthy();
			expect(
				needsOnramperIdLookup([{ ...aaveToken, buy: { onramperId: 'aave_ethereum' } }])
			).toBeTruthy();
		});

		it('is false for an ICRC token without a built-in id', () => {
			expect(needsOnramperIdLookup([ICP_TOKEN, mockValidIcToken])).toBeFalsy();
		});

		it('is false for a token on a network OnRamper does not cover', () => {
			expect(needsOnramperIdLookup([{ ...aaveToken, network: SEPOLIA_NETWORK }])).toBeFalsy();
		});
	});

	describe('toOnramperTokenParams', () => {
		const ids = indexOnramperIds([
			{ id: 'aave_ethereum', network: 'ethereum', address: aaveAddress },
			{ id: 'pyusd_solana', network: 'solana', address: pyusdMint }
		]);

		it('offers the tokens of the selected network that have an id', () => {
			expect(
				toOnramperTokenParams({
					selectedNetworkTokens: [ETHEREUM_TOKEN, aaveToken, mockValidErc20Token],
					enabledTokens: [ETHEREUM_TOKEN, aaveToken, ICP_TOKEN, pyusdToken],
					openTokens: [],
					ids
				})
			).toEqual({
				defaultCrypto: undefined,
				onlyCryptos: [ETHEREUM_TOKEN.buy?.onramperId, 'aave_ethereum']
			});
		});

		it('offers every enabled token with an id when the selected network has none', () => {
			expect(
				toOnramperTokenParams({
					selectedNetworkTokens: [mockValidErc20Token],
					enabledTokens: [ICP_TOKEN, pyusdToken, mockValidIcToken],
					openTokens: [],
					ids
				}).onlyCryptos
			).toEqual([ICP_TOKEN.buy?.onramperId, 'pyusd_solana']);
		});

		it('offers the tokens with a built-in id only, without a list', () => {
			expect(
				toOnramperTokenParams({
					selectedNetworkTokens: [ETHEREUM_TOKEN, aaveToken],
					enabledTokens: [],
					openTokens: [aaveToken]
				})
			).toEqual({ defaultCrypto: undefined, onlyCryptos: [ETHEREUM_TOKEN.buy?.onramperId] });
		});

		it('opens on the first open token that has an id', () => {
			const params = (openTokens: Token[]) =>
				toOnramperTokenParams({
					selectedNetworkTokens: [],
					enabledTokens: [],
					openTokens,
					ids
				}).defaultCrypto;

			expect(params([aaveToken, ICP_TOKEN])).toBe('aave_ethereum');
			expect(params([mockValidErc20Token, ICP_TOKEN])).toBe(ICP_TOKEN.buy?.onramperId);
			expect(params([mockValidIcToken])).toBeUndefined();
		});
	});

	describe('mapOnramperNetworkWallets', () => {
		const walletMap: Map<symbol, Nullish<OnramperWalletAddress>> = new Map([
			[BTC_MAINNET_NETWORK_ID, mockBtcAddress],
			[ETHEREUM_NETWORK_ID, mockEthAddress],
			[ICP_NETWORK_ID, mockAccountIdentifierText]
		]);

		it('should return correct wallets when tokens have valid cryptoIds and wallets', () => {
			const networks = [ICP_NETWORK, ETHEREUM_NETWORK, SEPOLIA_NETWORK];

			const expectedWallets: OnramperNetworkWallet[] = [
				{ networkId: ICP_NETWORK.buy?.onramperId ?? 'icp', wallet: mockAccountIdentifierText },
				{ networkId: ETHEREUM_NETWORK.buy?.onramperId ?? 'icp', wallet: mockEthAddress }
			];

			const result = mapOnramperNetworkWallets({ networks, walletMap });

			expect(result).toEqual(expectedWallets);
		});

		it('should return an empty array if no valid tokens are present', () => {
			const networks = [SEPOLIA_NETWORK];

			const result = mapOnramperNetworkWallets({ networks, walletMap });

			expect(result).toEqual([]);
		});

		it('should handle cases where wallet addresses are null or undefined', () => {
			const networks = [ICP_NETWORK, ETHEREUM_NETWORK];

			const newWalletMap: Map<symbol, Nullish<OnramperWalletAddress>> = new Map(walletMap);
			newWalletMap.set(ETHEREUM_NETWORK_ID, undefined);

			const expectedWallets: OnramperNetworkWallet[] = [
				{ networkId: ICP_NETWORK.buy?.onramperId ?? 'icp', wallet: mockAccountIdentifierText }
			];

			const result = mapOnramperNetworkWallets({ networks, walletMap: newWalletMap });

			expect(result).toEqual(expectedWallets);
		});
	});
});
