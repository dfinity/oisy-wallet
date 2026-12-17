import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { buildNewErcTokens } from '$eth/services/erc-custom-tokens.services';
import type { SaveCustomErc1155Variant, SaveCustomErc721Variant } from '$lib/types/custom-token';
import type { OwnedContract } from '$lib/types/nft';
import type { TokenStandardCode } from '$lib/types/token';
import { mockCustomTokensErc1155, mockCustomTokensErc721 } from '$tests/mocks/custom-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';

describe('erc-custom-tokens.services', () => {
	describe('buildNewErcTokens', () => {
		// We need contract addresses that are not already in our mocked for the saved custom tokens
		const mockOwnedContractsErc721: OwnedContract[] = [
			{ address: '0xA245fe89Af4573Bc53f4BeA5Ae4c38db431d9123', isSpam: false, standard: 'erc721' },
			{ address: '0xa2BbA9d9AD87FAee2848516bf79C0106bdB9Ce59', isSpam: false, standard: 'erc721' }
		];
		const mockOwnedContractsErc1155: OwnedContract[] = [
			{ address: '0x206571b68c66E1d112b74d65695043ad2b5F95D5', isSpam: false, standard: 'erc1155' }
		];
		const mockOwnedContracts: OwnedContract[] = [
			...mockOwnedContractsErc721,
			...mockOwnedContractsErc1155
		];

		const mockCustomTokens = [...mockCustomTokensErc721, ...mockCustomTokensErc1155];

		const mockNetwork = ETHEREUM_NETWORK;

		const mockParams = {
			contracts: mockOwnedContracts,
			customTokens: mockCustomTokens,
			network: mockNetwork
		};

		const expectedErc721Tokens: SaveCustomErc721Variant[] = mockOwnedContractsErc721.map(
			({ address }) => ({
				address,
				chainId: mockNetwork.chainId,
				networkKey: 'Erc721',
				enabled: true
			})
		);

		const expectedErc1155Tokens: SaveCustomErc1155Variant[] = mockOwnedContractsErc1155.map(
			({ address }) => ({
				address,
				chainId: mockNetwork.chainId,
				networkKey: 'Erc1155',
				enabled: true
			})
		);

		const expectedErcTokens = [...expectedErc721Tokens, ...expectedErc1155Tokens];

		it('should return all new ERC tokens for the specified network', () => {
			expect(buildNewErcTokens(mockParams)).toStrictEqual(expectedErcTokens);
		});

		it('should return no ERC721 tokens if there are none', () => {
			expect(
				buildNewErcTokens({ ...mockParams, contracts: mockOwnedContractsErc1155 })
			).toStrictEqual(expectedErc1155Tokens);
		});

		it('should return no ERC1155 tokens if there are none', () => {
			expect(
				buildNewErcTokens({ ...mockParams, contracts: mockOwnedContractsErc721 })
			).toStrictEqual(expectedErc721Tokens);
		});

		it('should return no tokens if there are no contracts', () => {
			expect(buildNewErcTokens({ ...mockParams, contracts: [] })).toStrictEqual([]);
		});

		it('should not return tokens that are already saved', () => {
			assert('Erc721' in mockCustomTokensErc721[0].token);

			expect(
				buildNewErcTokens({
					...mockParams,
					contracts: [
						...mockOwnedContracts,
						{
							address: mockCustomTokensErc721[0].token.Erc721.token_address,
							isSpam: false,
							standard: 'erc721'
						}
					]
				})
			).toStrictEqual(expectedErcTokens);
		});

		it('should not return non-ERC721 and non-ERC1155 tokens', () => {
			expect(
				buildNewErcTokens({
					...mockParams,
					contracts: [{ address: mockEthAddress, isSpam: false, standard: 'erc20' }]
				})
			).toStrictEqual([]);
		});

		it('should handle mixed-case standards', () => {
			const mixedCaseContracts: OwnedContract[] = [
				{ ...mockOwnedContracts[0], standard: 'eRc721' as TokenStandardCode },
				{ ...mockOwnedContracts[1], standard: 'ERC721' as TokenStandardCode },
				{ ...mockOwnedContracts[2], standard: 'eRC1155' as TokenStandardCode }
			];

			expect(buildNewErcTokens({ ...mockParams, contracts: mixedCaseContracts })).toStrictEqual(
				expectedErcTokens
			);
		});
	});
});
