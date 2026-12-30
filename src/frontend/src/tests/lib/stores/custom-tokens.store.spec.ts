import { ARBITRUM_MAINNET_NETWORK } from '$env/networks/networks-evm/networks.evm.arbitrum.env';
import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { PEPE_TOKEN } from '$env/tokens/tokens-erc20/tokens.pepe.env';
import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { BONK_TOKEN } from '$env/tokens/tokens-spl/tokens.bonk.env';
import { TRUMP_TOKEN } from '$env/tokens/tokens-spl/tokens.trump.env';
import { BTC_MAINNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import {
	initCertifiedCustomTokensStore,
	type CertifiedCustomTokensStore
} from '$lib/stores/custom-tokens.store';
import type { CustomToken } from '$lib/types/custom-token';
import type { CertifiedData } from '$lib/types/store';
import type { Token } from '$lib/types/token';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import {
	AZUKI_ELEMENTAL_BEANS_TOKEN,
	DE_GODS_TOKEN,
	mockValidErc721Token
} from '$tests/mocks/erc721-tokens.mock';
import { mockValidExtV2Token } from '$tests/mocks/ext-tokens.mock';
import { mockValidIcrcToken } from '$tests/mocks/ic-tokens.mock';
import { mockValidSplToken } from '$tests/mocks/spl-tokens.mock';
import { get } from 'svelte/store';

describe('custom-token.store', () => {
	const certified = false;
	const enabled = true;

	describe('initCertifiedCustomTokensStore', () => {
		let mockStore: CertifiedCustomTokensStore<Token>;

		beforeEach(() => {
			mockStore = initCertifiedCustomTokensStore<Token>();
		});

		describe('setAll', () => {
			it('should set all tokens correctly', () => {
				const tokens = [BTC_MAINNET_TOKEN, ETHEREUM_TOKEN, ICP_TOKEN, SOLANA_TOKEN];
				const mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);

				expect(get(mockStore)).toEqual(mockTokens);
			});

			it('should add new tokens', () => {
				const tokens = [BTC_MAINNET_TOKEN, ETHEREUM_TOKEN, ICP_TOKEN];
				const mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);

				const otherTokens = [SOLANA_TOKEN];
				const otherMockTokens = otherTokens.map((token) => ({
					data: { ...token, enabled: false },
					certified
				}));
				mockStore.setAll(otherMockTokens);

				const expectedResults = [...mockTokens, ...otherMockTokens];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should update existing tokens', () => {
				const tokens = [BTC_MAINNET_TOKEN, ETHEREUM_TOKEN, ICP_TOKEN];
				const mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);

				const otherTokens = [BTC_MAINNET_TOKEN];
				const otherMockTokens = otherTokens.map((token) => ({
					data: { ...token, enabled: false },
					certified
				}));
				mockStore.setAll(otherMockTokens);

				const expectedResults = [...mockTokens.slice(1), ...otherMockTokens];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should add new tokens without duplicating them', () => {
				const tokens = [BTC_MAINNET_TOKEN, ETHEREUM_TOKEN, ICP_TOKEN];
				const mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);

				const otherTokens = [BTC_MAINNET_TOKEN, SOLANA_TOKEN];
				const otherMockTokens = otherTokens.map((token) => ({
					data: { ...token, enabled: false },
					certified
				}));
				mockStore.setAll(otherMockTokens);

				const expectedResults = [...mockTokens.slice(1), ...otherMockTokens];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should use the token address as identifier for ERC20 tokens', () => {
				mockStore.setAll([{ data: { ...USDC_TOKEN, enabled }, certified }]);
				const erc20Token2 = { ...PEPE_TOKEN, address: USDC_TOKEN.address };
				mockStore.setAll([{ data: { ...erc20Token2, enabled }, certified }]);

				const expectedResults = [
					{ data: { ...erc20Token2, enabled, id: USDC_TOKEN.id }, certified }
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should use the token address as identifier for ERC721 tokens', () => {
				mockStore.setAll([{ data: { ...AZUKI_ELEMENTAL_BEANS_TOKEN, enabled }, certified }]);
				const erc721Token2 = { ...DE_GODS_TOKEN, address: AZUKI_ELEMENTAL_BEANS_TOKEN.address };
				mockStore.setAll([{ data: { ...erc721Token2, enabled }, certified }]);

				const expectedResults = [
					{ data: { ...erc721Token2, enabled, id: AZUKI_ELEMENTAL_BEANS_TOKEN.id }, certified }
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should use the token address as identifier for SPL tokens', () => {
				mockStore.setAll([{ data: { ...BONK_TOKEN, enabled }, certified }]);
				const erc20Token2 = { ...TRUMP_TOKEN, address: BONK_TOKEN.address };
				mockStore.setAll([{ data: { ...erc20Token2, enabled }, certified }]);

				const expectedResults = [
					{ data: { ...erc20Token2, enabled, id: BONK_TOKEN.id }, certified }
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should use the canister ID as identifier for EXT tokens', () => {
				mockStore.setAll([{ data: { ...mockValidExtV2Token, enabled }, certified }]);
				const extToken2 = {
					...TRUMP_TOKEN,
					standard: { code: 'ext' as const },
					canisterId: mockValidExtV2Token.canisterId
				};
				mockStore.setAll([{ data: { ...extToken2, enabled }, certified }]);

				const expectedResults = [
					{ data: { ...extToken2, enabled, id: mockValidExtV2Token.id }, certified }
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should keep the id of an IC token whose index is unchanged', () => {
				const token = { ...mockValidIcrcToken, indexCanisterId: 'qsgjb-riaaa-aaaaa-aaaga-cai' };

				mockStore.setAll([{ data: { ...token, enabled }, certified }]);
				mockStore.setAll([
					{ data: { ...token, id: parseTokenId('NewTokenId'), enabled }, certified: true }
				]);

				expect(get(mockStore)).toEqual([{ data: { ...token, enabled }, certified: true }]);
			});

			it('should give an IC token whose index changed a new id', () => {
				const token = { ...mockValidIcrcToken, indexCanisterId: 'qsgjb-riaaa-aaaaa-aaaga-cai' };
				const tokenWithOtherIndex = {
					...token,
					id: parseTokenId('NewTokenId'),
					indexCanisterId: 'renrk-eyaaa-aaaaa-aaada-cai'
				};

				mockStore.setAll([{ data: { ...token, enabled }, certified }]);
				mockStore.setAll([{ data: { ...tokenWithOtherIndex, enabled }, certified: true }]);

				const [{ data }] = get(mockStore) ?? [];

				expect(get(mockStore)).toHaveLength(1);
				expect(data.id).toBe(tokenWithOtherIndex.id);
				expect(data.id).not.toBe(token.id);
			});

			it('should give an IC token whose index was added a new id', () => {
				const tokenWithoutIndex = { ...mockValidIcrcToken, indexCanisterId: undefined };
				const tokenWithIndex = {
					...mockValidIcrcToken,
					id: parseTokenId('NewTokenId'),
					indexCanisterId: 'qsgjb-riaaa-aaaaa-aaaga-cai'
				};

				mockStore.setAll([{ data: { ...tokenWithoutIndex, enabled }, certified }]);
				mockStore.setAll([{ data: { ...tokenWithIndex, enabled }, certified: true }]);

				const [{ data }] = get(mockStore) ?? [];

				expect(data.id).toBe(tokenWithIndex.id);
			});

			it('should not save ERC20 tokens with same address and same networks as different tokens', () => {
				mockStore.setAll([
					{ data: { ...mockValidErc20Token, network: BASE_NETWORK, enabled }, certified }
				]);
				mockStore.setAll([
					{ data: { ...mockValidErc20Token, network: BASE_NETWORK, enabled }, certified }
				]);

				const expectedResults = [
					{ data: { ...mockValidErc20Token, network: BASE_NETWORK, enabled }, certified }
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should not save ERC721 tokens with same address and same networks as different tokens', () => {
				mockStore.setAll([
					{ data: { ...mockValidErc721Token, network: BASE_NETWORK, enabled }, certified }
				]);
				mockStore.setAll([
					{ data: { ...mockValidErc721Token, network: BASE_NETWORK, enabled }, certified }
				]);

				const expectedResults = [
					{ data: { ...mockValidErc721Token, network: BASE_NETWORK, enabled }, certified }
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should save ERC20 tokens with same address but different networks as different tokens', () => {
				mockStore.setAll([
					{ data: { ...mockValidErc20Token, network: BASE_NETWORK, enabled }, certified }
				]);
				mockStore.setAll([
					{
						data: { ...mockValidErc20Token, network: ARBITRUM_MAINNET_NETWORK, enabled },
						certified
					}
				]);

				const expectedResults = [
					{ data: { ...mockValidErc20Token, network: BASE_NETWORK, enabled }, certified },
					{
						data: { ...mockValidErc20Token, network: ARBITRUM_MAINNET_NETWORK, enabled },
						certified
					}
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should save ERC721 tokens with same address but different networks as different tokens', () => {
				mockStore.setAll([
					{ data: { ...mockValidErc721Token, network: BASE_NETWORK, enabled }, certified }
				]);
				mockStore.setAll([
					{
						data: { ...mockValidErc721Token, network: ARBITRUM_MAINNET_NETWORK, enabled },
						certified
					}
				]);

				const expectedResults = [
					{ data: { ...mockValidErc721Token, network: BASE_NETWORK, enabled }, certified },
					{
						data: { ...mockValidErc721Token, network: ARBITRUM_MAINNET_NETWORK, enabled },
						certified
					}
				];

				expect(get(mockStore)).toEqual(expectedResults);
			});

			it('should not duplicate a token if it is already given as a duplicate within the same call', () => {
				const tokens = [BTC_MAINNET_TOKEN, BTC_MAINNET_TOKEN];
				const mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);

				expect(get(mockStore)).toEqual([mockTokens[0]]);
			});

			it('should keep only the last entry when two different tokens in the same call share an identifier', () => {
				const erc20TokenA = { ...mockValidErc20Token, network: BASE_NETWORK, enabled };
				const erc20TokenB = {
					...mockValidErc20Token,
					network: BASE_NETWORK,
					enabled: false,
					name: 'Duplicate'
				};

				mockStore.setAll([
					{ data: erc20TokenA, certified },
					{ data: erc20TokenB, certified }
				]);

				expect(get(mockStore)).toEqual([{ data: erc20TokenB, certified }]);
			});
		});

		describe('reset', () => {
			let mockTokens: CertifiedData<CustomToken<Token>>[];

			beforeEach(() => {
				const tokens = [BTC_MAINNET_TOKEN, ETHEREUM_TOKEN, ICP_TOKEN, SOLANA_TOKEN];
				mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);
			});

			it('should remove a token given its ID', () => {
				mockStore.reset(mockTokens[0].data.id);

				expect(get(mockStore)).toEqual(mockTokens.slice(1));
			});

			it('should do nothing if the token does not exist', () => {
				mockStore.reset(parseTokenId('non-existing-token-id'));

				expect(get(mockStore)).toEqual(mockTokens);
			});

			it('should return an empty array if all tokens are removed', () => {
				mockTokens.forEach(({ data: { id } }) => {
					mockStore.reset(id);
				});

				expect(get(mockStore)).toEqual([]);
			});
		});

		describe('resetByIdentifier', () => {
			let mockTokens: CertifiedData<CustomToken<Token>>[];

			beforeEach(() => {
				const tokens = [
					mockValidSplToken,
					mockValidErc20Token,
					mockValidIcrcToken,
					mockValidExtV2Token,
					ICP_TOKEN,
					ETHEREUM_TOKEN,
					SOLANA_TOKEN
				];
				mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);
			});

			it('should remove a token given its identifier', () => {
				mockStore.resetByIdentifier(mockValidSplToken.address);

				expect(get(mockStore)).toEqual(mockTokens.slice(1));

				mockStore.resetByIdentifier(
					`${mockValidErc20Token.address}#${mockValidErc20Token.network.chainId}`
				);

				expect(get(mockStore)).toEqual(mockTokens.slice(2));

				mockStore.resetByIdentifier(mockValidIcrcToken.ledgerCanisterId);

				expect(get(mockStore)).toEqual(mockTokens.slice(3));

				mockStore.resetByIdentifier(mockValidExtV2Token.canisterId);

				expect(get(mockStore)).toEqual(mockTokens.slice(4));

				mockStore.resetByIdentifier(ICP_TOKEN.ledgerCanisterId);

				expect(get(mockStore)).toEqual(mockTokens.slice(5));
			});

			it('should do nothing if the token does not exist', () => {
				mockStore.resetByIdentifier('non-existing-token-identifier');

				expect(get(mockStore)).toEqual(mockTokens);
			});
		});

		describe('resetAll', () => {
			beforeEach(() => {
				const tokens = [BTC_MAINNET_TOKEN, ETHEREUM_TOKEN, ICP_TOKEN, SOLANA_TOKEN];
				const mockTokens = tokens.map((token) => ({
					data: { ...token, enabled },
					certified
				}));
				mockStore.setAll(mockTokens);
			});

			it('should remove all tokens', () => {
				mockStore.resetAll();

				expect(get(mockStore)).toBeNull();
			});

			it('should do nothing if there are no tokens', () => {
				mockStore.resetAll();
				mockStore.resetAll();

				expect(get(mockStore)).toBeNull();
			});
		});
	});
});
