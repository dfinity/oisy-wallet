import { SUPPORTED_EVM_NETWORKS } from '$env/networks/networks-evm/networks.evm.env';
import {
	ETHEREUM_NETWORK,
	SEPOLIA_NETWORK,
	SUPPORTED_ETHEREUM_NETWORKS
} from '$env/networks/networks.eth.env';
import { ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import { PEPE_TOKEN } from '$env/tokens/tokens-erc20/tokens.pepe.env';
import { Erc165Identifier } from '$eth/constants/erc.constants';
import {
	ERC20_ABI,
	ERC20_PERMIT_ABI,
	ERC20_SCALED_UI_AMOUNT_ABI
} from '$eth/constants/erc20.constants';
import { InfuraErc20Provider, infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import type { EthAddress } from '$eth/types/address';
import type { EthereumNetwork } from '$eth/types/network';
import { ZERO } from '$lib/constants/app.constants';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import {
	mockEthCallMissingResponse,
	mockEthCallNodeFailure,
	mockEthCallRevertWithData,
	mockEthCallRevertWithoutData,
	mockEthCallUndecodableResult
} from '$tests/mocks/eth-call-errors.mock';
import { mockEthAddress, mockEthAddress2 } from '$tests/mocks/eth.mock';
import en from '$tests/mocks/i18n.mock';
import { nonNullish } from '@dfinity/utils';
import { Contract, type ContractTransaction } from 'ethers/contract';
import { TypedDataEncoder } from 'ethers/hash';
import { InfuraProvider, InfuraProvider as InfuraProviderLib } from 'ethers/providers';
import { makeError } from 'ethers/utils';

vi.mock('$env/rest/infura.env', () => ({
	INFURA_API_KEY: 'test-api-key'
}));

vi.mock('ethers/contract', () => ({
	Contract: vi.fn()
}));

describe('infura-erc20.providers', () => {
	const INFURA_API_KEY = 'test-api-key';

	const networks: EthereumNetwork[] = [...SUPPORTED_ETHEREUM_NETWORKS, ...SUPPORTED_EVM_NETWORKS];

	it('should create the correct map of providers', () => {
		// The shared setup mock gives `InfuraProvider` and `JsonRpcProvider` one implementation, so
		// both transports land on this same spy. Every supported network still produces exactly one
		// call; the arguments are what say which transport it took.
		expect(InfuraProviderLib).toHaveBeenCalledTimes(networks.length);

		networks.forEach(({ providers: { infura, alchemyJsonRpcUrl } }, index) => {
			if (nonNullish(infura)) {
				expect(InfuraProviderLib).toHaveBeenNthCalledWith(index + 1, infura, INFURA_API_KEY);

				return;
			}

			expect(InfuraProviderLib).toHaveBeenNthCalledWith(
				index + 1,
				expect.stringContaining(alchemyJsonRpcUrl),
				expect.anything(),
				{ staticNetwork: true }
			);
		});
	});

	describe('InfuraErc20Provider', () => {
		const {
			providers: { infura }
		} = ETHEREUM_NETWORK;
		const { address: contractAddress } = PEPE_TOKEN;

		const mockProvider = vi.mocked(InfuraProviderLib);
		const expectedContractParams = [contractAddress, ERC20_ABI];

		const mockContract = vi.mocked(Contract);

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should initialise the provider with the correct network and API key', () => {
			const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

			expect(provider).toBeDefined();
			expect(InfuraProviderLib).toHaveBeenCalledWith(infura, INFURA_API_KEY);
		});

		describe('metadata method', () => {
			const mockName = vi.fn();
			const mockSymbol = vi.fn();
			const mockDecimals = vi.fn();

			const mockParams = {
				address: contractAddress
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockName.mockResolvedValue('mock-name');
				mockSymbol.mockResolvedValue('mock-symbol');
				mockDecimals.mockResolvedValue('18');

				mockContract.prototype.name = mockName as unknown as typeof mockContract.prototype.name;
				mockContract.prototype.symbol =
					mockSymbol as unknown as typeof mockContract.prototype.symbol;
				mockContract.prototype.decimals =
					mockDecimals as unknown as typeof mockContract.prototype.decimals;
			});

			it('should return the fetched metadata', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.metadata(mockParams);

				expect(result).toStrictEqual({
					name: 'mock-name',
					symbol: 'mock-symbol',
					decimals: 18
				});
			});

			it('should call the metadata methods of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.metadata(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockName).toHaveBeenCalledOnce();
				expect(mockSymbol).toHaveBeenCalledOnce();
				expect(mockDecimals).toHaveBeenCalledOnce();
			});

			it('should handle errors gracefully', async () => {
				const errorMessage = 'Error fetching metadata';
				mockName.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.metadata(mockParams)).rejects.toThrow(errorMessage);
			});
		});

		describe('decimals and symbol methods', () => {
			const mockName = vi.fn();
			const mockSymbol = vi.fn();
			const mockDecimals = vi.fn();

			const mockParams = {
				address: contractAddress
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockName.mockRejectedValue(new Error('no name'));
				mockSymbol.mockResolvedValue('mock-symbol');
				mockDecimals.mockResolvedValue(18n);

				mockContract.prototype.name = mockName as unknown as typeof mockContract.prototype.name;
				mockContract.prototype.symbol =
					mockSymbol as unknown as typeof mockContract.prototype.symbol;
				mockContract.prototype.decimals =
					mockDecimals as unknown as typeof mockContract.prototype.decimals;
			});

			it('should return the decimals as a number, without asking for the name', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.decimals(mockParams)).resolves.toBe(18);

				expect(mockContract).toHaveBeenCalledExactlyOnceWith(
					...expectedContractParams,
					new mockProvider()
				);
				expect(mockName).not.toHaveBeenCalled();
			});

			it('should return the symbol, without asking for the name', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.symbol(mockParams)).resolves.toBe('mock-symbol');

				expect(mockName).not.toHaveBeenCalled();
			});

			it('should reject when the contract does not answer', async () => {
				mockDecimals.mockRejectedValue(new Error('no decimals'));
				mockSymbol.mockRejectedValue(new Error('no symbol'));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.decimals(mockParams)).rejects.toThrow('no decimals');
				await expect(provider.symbol(mockParams)).rejects.toThrow('no symbol');
			});
		});

		describe('balance method', () => {
			const mockBalanceOf = vi.fn();

			const mockParams = {
				contract: { address: contractAddress },
				address: mockEthAddress
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockBalanceOf.mockResolvedValue(123456n);

				mockContract.prototype.balanceOf =
					mockBalanceOf as unknown as typeof mockContract.prototype.balanceOf;
			});

			it('should return the fetched balance', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.balance(mockParams);

				expect(result).toBe(123456n);
			});

			it('should call the balance method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.balance(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockBalanceOf).toHaveBeenCalledOnce();
			});

			it('should handle errors gracefully', async () => {
				const errorMessage = 'Error fetching balance';
				mockBalanceOf.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.balance(mockParams)).rejects.toThrow(errorMessage);
			});
		});

		describe('scaled UI amount methods', () => {
			const mockSupportsInterface = vi.fn();
			const mockUiMultiplier = vi.fn();

			beforeEach(() => {
				mockSupportsInterface.mockImplementation((interfaceId: string) =>
					Promise.resolve(interfaceId === Erc165Identifier.ERC8056_SCALED_UI_AMOUNT)
				);
				mockUiMultiplier.mockResolvedValue(4_000_000_000_000_000_000n);

				mockContract.prototype.supportsInterface =
					mockSupportsInterface as unknown as typeof mockContract.prototype.supportsInterface;
				mockContract.prototype.uiMultiplier =
					mockUiMultiplier as unknown as typeof mockContract.prototype.uiMultiplier;
			});

			it('should find a token with a scaled UI amount through ERC-165', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(
					provider.supportsScaledUiAmount({ address: contractAddress })
				).resolves.toBeTruthy();

				expect(mockContract).toHaveBeenCalledWith(
					contractAddress,
					ERC20_SCALED_UI_AMOUNT_ABI,
					new mockProvider()
				);
				expect(mockSupportsInterface).toHaveBeenCalledWith(
					Erc165Identifier.ERC8056_SCALED_UI_AMOUNT
				);
				expect(mockSupportsInterface).toHaveBeenCalledWith(Erc165Identifier.INVALID);
			});

			it('should not count a contract that claims every interface', async () => {
				mockSupportsInterface.mockResolvedValue(true);

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(
					provider.supportsScaledUiAmount({ address: contractAddress })
				).resolves.toBeFalsy();
			});

			it.each([
				{ answer: 'refuses the call with data', error: mockEthCallRevertWithData() },
				{ answer: 'refuses the call without data', error: mockEthCallRevertWithoutData() },
				{
					answer: 'answers no boolean',
					error: mockEthCallUndecodableResult(
						'function supportsInterface(bytes4 interfaceId) view returns (bool)'
					)
				}
			])('should count a contract that $answer as one without', async ({ error }) => {
				mockSupportsInterface.mockRejectedValue(error);

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(
					provider.supportsScaledUiAmount({ address: contractAddress })
				).resolves.toBeFalsy();
			});

			it.each([
				{ answer: 'a node that failed the call', error: mockEthCallNodeFailure() },
				{ answer: 'a response missing from the node', error: mockEthCallMissingResponse() },
				{ answer: 'a timeout', error: makeError('timeout', 'TIMEOUT') }
			])('should reject an answer that did not arrive: $answer', async ({ error }) => {
				mockSupportsInterface.mockRejectedValue(error);

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.supportsScaledUiAmount({ address: contractAddress })).rejects.toBe(
					error
				);
			});

			it('should read the multiplier in effect', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.uiMultiplier({ address: contractAddress })).resolves.toBe(
					4_000_000_000_000_000_000n
				);

				expect(mockUiMultiplier).toHaveBeenCalledOnce();
			});
		});

		describe('getFeeData method', () => {
			const mockApproveEstimateGas = vi.fn();
			const mockTransferEstimateGas = vi.fn();
			const mockApprove = vi.fn() as unknown as typeof mockContract.prototype.approve;
			const mockTransfer = vi.fn() as unknown as typeof mockContract.prototype.transfer;

			const mockApproveGas = 100n;
			const mockTransferGas = 200n;

			const mockAmount = 123456n;

			const mockParams = {
				contract: { address: contractAddress },
				to: mockEthAddress,
				from: mockEthAddress2,
				amount: mockAmount
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockApproveEstimateGas.mockResolvedValue(mockApproveGas);
				mockTransferEstimateGas.mockResolvedValue(mockTransferGas);

				mockApprove.estimateGas = mockApproveEstimateGas;
				mockTransfer.estimateGas = mockTransferEstimateGas;

				mockContract.prototype.approve = mockApprove;
				mockContract.prototype.transfer = mockTransfer;
			});

			it('should return the highest estimated fee', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.getFeeData(mockParams);

				expect(result).toStrictEqual(mockTransferGas);
			});

			it('should call the approve method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.getFeeData(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockApprove.estimateGas).toHaveBeenCalledOnce();
				expect(mockApprove.estimateGas).toHaveBeenNthCalledWith(1, mockEthAddress, mockAmount, {
					from: mockEthAddress2
				});
			});

			it('should call the transfer method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.getFeeData(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockTransfer.estimateGas).toHaveBeenCalledOnce();
				expect(mockTransfer.estimateGas).toHaveBeenNthCalledWith(1, mockEthAddress, mockAmount, {
					from: mockEthAddress2
				});
			});

			it('should ignore errors raised by the approve method', async () => {
				const errorMessage = 'Error fetching approve fee data';
				mockApproveEstimateGas.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.getFeeData(mockParams);

				expect(result).toStrictEqual(mockTransferGas);
			});

			it('should ignore errors raised by the transfer method', async () => {
				const errorMessage = 'Error fetching transfer fee data';
				mockTransferEstimateGas.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.getFeeData(mockParams);

				expect(result).toStrictEqual(mockApproveGas);
			});

			it('should handle all errors gracefully', async () => {
				const errorMessage = 'Error fetching fee data';
				mockApproveEstimateGas.mockRejectedValue(new Error(errorMessage));
				mockTransferEstimateGas.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.getFeeData(mockParams);

				expect(result).toStrictEqual(ZERO);
			});
		});

		describe('populateTransaction method', () => {
			const mockPopulateTransaction = vi.fn();
			const mockTransfer = vi.fn() as unknown as typeof mockContract.prototype.transfer;

			const mockContractTransaction: ContractTransaction = {
				to: mockEthAddress,
				data: '0x',
				from: mockEthAddress2
			};

			const mockAmount = 123456n;

			const mockParams = {
				contract: { address: contractAddress },
				to: mockEthAddress,
				amount: mockAmount
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockPopulateTransaction.mockResolvedValue(mockContractTransaction);

				mockTransfer.populateTransaction = mockPopulateTransaction;

				mockContract.prototype.transfer = mockTransfer;
			});

			it('should return a populated transfer transaction', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.populateTransaction(mockParams);

				expect(result).toStrictEqual(mockContractTransaction);
			});

			it('should call the transfer method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.populateTransaction(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockTransfer.populateTransaction).toHaveBeenCalledOnce();
				expect(mockTransfer.populateTransaction).toHaveBeenNthCalledWith(
					1,
					mockEthAddress,
					mockAmount
				);
			});

			it('should handle errors gracefully', async () => {
				const errorMessage = 'Error populating transfer transaction';
				mockPopulateTransaction.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.populateTransaction(mockParams)).rejects.toThrow(errorMessage);
			});
		});

		describe('populateApprove method', () => {
			const mockPopulateTransaction = vi.fn();
			const mockApprove = vi.fn() as unknown as typeof mockContract.prototype.approve;

			const mockContractTransaction: ContractTransaction = {
				to: mockEthAddress,
				data: '0x',
				from: mockEthAddress2
			};

			const mockAmount = 123456n;

			const mockParams = {
				contract: { address: contractAddress },
				spender: mockEthAddress2,
				amount: mockAmount
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockPopulateTransaction.mockResolvedValue(mockContractTransaction);

				mockApprove.populateTransaction = mockPopulateTransaction;

				mockContract.prototype.approve = mockApprove;
			});

			it('should return a populated approve transaction', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.populateApprove(mockParams);

				expect(result).toStrictEqual(mockContractTransaction);
			});

			it('should call the approve method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.populateApprove(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockApprove.populateTransaction).toHaveBeenCalledOnce();
				expect(mockApprove.populateTransaction).toHaveBeenNthCalledWith(
					1,
					mockEthAddress2,
					mockAmount
				);
			});

			it('should handle errors gracefully', async () => {
				const errorMessage = 'Error populating approve transaction';
				mockPopulateTransaction.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.populateApprove(mockParams)).rejects.toThrow(errorMessage);
			});
		});

		describe('allowance method', () => {
			const mockAllowance = vi.fn();

			const mockParams = {
				contract: { address: contractAddress },
				owner: mockEthAddress,
				spender: mockEthAddress2
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockAllowance.mockResolvedValue(123456n);

				mockContract.prototype.allowance =
					mockAllowance as unknown as typeof mockContract.prototype.allowance;
			});

			it('should return the fetched allowance', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.allowance(mockParams);

				expect(result).toBe(123456n);
			});

			it('should call the allowance method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.allowance(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();
				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockAllowance).toHaveBeenCalledOnce();
				expect(mockAllowance).toHaveBeenNthCalledWith(1, mockEthAddress, mockEthAddress2);
			});

			it('should handle errors gracefully', async () => {
				const errorMessage = 'Error fetching balance';
				mockAllowance.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await expect(provider.allowance(mockParams)).rejects.toThrow(errorMessage);
			});
		});

		describe('isErc20', () => {
			const mockDecimals = vi.fn();

			const mockParams = {
				contractAddress
			};

			beforeEach(() => {
				vi.clearAllMocks();

				mockDecimals.mockResolvedValue('18');

				mockContract.prototype.decimals =
					mockDecimals as unknown as typeof mockContract.prototype.decimals;
			});

			it('should return true if contract is erc20', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.isErc20(mockParams);

				expect(result).toBeTruthy();
			});

			it('should return false on error', async () => {
				const errorMessage = 'Error fetching decimals';
				mockDecimals.mockRejectedValue(new Error(errorMessage));

				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				const result = await provider.isErc20(mockParams);

				expect(result).toBeFalsy();
			});

			it('should call the decimals method of the contract', async () => {
				const provider = new InfuraErc20Provider(ETHEREUM_NETWORK);

				await provider.isErc20(mockParams);

				expect(provider).toBeDefined();

				expect(mockContract).toHaveBeenCalledOnce();

				expect(mockContract).toHaveBeenNthCalledWith(
					1,
					...expectedContractParams,
					new mockProvider()
				);

				expect(mockDecimals).toHaveBeenCalledOnce();
			});
		});

		describe('isErc20SupportsPermit', () => {
			const mockUserAddress = '0x1234567890123456789012345678901234567890' as EthAddress;
			const mockContractAddress = '0x0987654321098765432109876543210987654321';
			const mockChainId = 11155111n;
			const mockTokenName = 'Test Token';
			const mockTokenVersion = '2';

			// The real domain hash of the mocked getters: what a standard EIP-2612 token would
			// store as its DOMAIN_SEPARATOR.
			const matchingDomainSeparator = TypedDataEncoder.hashDomain({
				name: mockTokenName,
				version: mockTokenVersion,
				chainId: mockChainId,
				verifyingContract: mockContractAddress
			});

			const mockPermitGetters = ({
				domainSeparator = matchingDomainSeparator
			}: { domainSeparator?: string } = {}) => {
				const mockNonces = vi.fn().mockResolvedValue(BigInt(0));
				const mockDomainSeparator = vi.fn().mockResolvedValue(domainSeparator);
				const mockVersion = vi.fn().mockResolvedValue(mockTokenVersion);
				const mockName = vi.fn().mockResolvedValue(mockTokenName);

				mockContract.prototype.nonces =
					mockNonces as unknown as typeof mockContract.prototype.nonces;
				mockContract.prototype.DOMAIN_SEPARATOR =
					mockDomainSeparator as unknown as typeof mockContract.prototype.DOMAIN_SEPARATOR;
				mockContract.prototype.version =
					mockVersion as unknown as typeof mockContract.prototype.version;
				mockContract.prototype.name = mockName as unknown as typeof mockContract.prototype.name;

				return { mockNonces, mockDomainSeparator, mockVersion, mockName };
			};

			it('should return true when the EIP-2612 domain reproduces the DOMAIN_SEPARATOR', async () => {
				const { mockNonces, mockDomainSeparator } = mockPermitGetters();

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(result).toBeTruthy();
				expect(mockNonces).toHaveBeenCalledWith(mockUserAddress);
				expect(mockDomainSeparator).toHaveBeenCalled();
			});

			it('should return false when the domain does not reproduce the DOMAIN_SEPARATOR', async () => {
				mockPermitGetters({ domainSeparator: `0x${'cd'.repeat(32)}` });

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(result).toBeFalsy();
			});

			it('should return false for a matching domain on the wrong chain', async () => {
				mockPermitGetters();

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: 1n
				});

				expect(result).toBeFalsy();
			});

			it('should return false when nonces method throws error', async () => {
				const { mockNonces } = mockPermitGetters();
				mockNonces.mockRejectedValue(new Error('Method not found'));

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(result).toBeFalsy();
				expect(mockNonces).toHaveBeenCalledWith(mockUserAddress);
			});

			it('should return false when DOMAIN_SEPARATOR method throws error', async () => {
				const { mockDomainSeparator } = mockPermitGetters();
				mockDomainSeparator.mockRejectedValue(new Error('Method not found'));

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(result).toBeFalsy();
				expect(mockDomainSeparator).toHaveBeenCalled();
			});

			it('should return false when name method throws error', async () => {
				const { mockName } = mockPermitGetters();
				mockName.mockRejectedValue(new Error('Method not found'));

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(result).toBeFalsy();
			});

			it('should return false when all methods throw errors', async () => {
				const { mockNonces, mockDomainSeparator, mockVersion, mockName } = mockPermitGetters();
				mockNonces.mockRejectedValue(new Error('nonces not found'));
				mockDomainSeparator.mockRejectedValue(new Error('DOMAIN_SEPARATOR not found'));
				mockVersion.mockRejectedValue(new Error('version not found'));
				mockName.mockRejectedValue(new Error('name not found'));

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				const result = await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(result).toBeFalsy();
			});

			it('should use ERC20_PERMIT_ABI for contract instantiation', async () => {
				mockPermitGetters();

				const provider = new InfuraErc20Provider(SEPOLIA_NETWORK);
				await provider.isErc20SupportsPermit({
					contractAddress: mockContractAddress,
					userAddress: mockUserAddress,
					chainId: mockChainId
				});

				expect(Contract).toHaveBeenCalledWith(
					mockContractAddress,
					ERC20_PERMIT_ABI,
					expect.any(InfuraProvider)
				);
			});
		});
	});

	describe('infuraErc20Providers', () => {
		networks.forEach(({ id, name }) => {
			it(`should return the correct provider for ${name} network`, () => {
				const provider = infuraErc20Providers(id);

				expect(provider).toBeInstanceOf(InfuraErc20Provider);

				expect(provider).toHaveProperty('network');
			});
		});

		it('should throw an error for an unsupported network ID', () => {
			expect(() => infuraErc20Providers(ICP_NETWORK_ID)).toThrow(
				replacePlaceholders(en.init.error.no_infura_erc20_provider, {
					$network: ICP_NETWORK_ID.toString()
				})
			);
		});
	});
});
