import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { CKETH_ABI } from '$eth/constants/cketh.constants';
import { ETH_BASE_FEE } from '$eth/constants/eth.constants';
import {
	infuraCkETHProviders,
	type InfuraCkETHProvider
} from '$eth/providers/infura-cketh.providers';
import {
	infuraErc20Providers,
	type InfuraErc20Provider
} from '$eth/providers/infura-erc20.providers';
import * as approveServices from '$eth/services/approve.services';
import { toErc20TransferAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import * as ethTransactionServices from '$eth/services/eth-transaction.services';
import * as prepareServices from '$eth/services/prepare.services';
import { erc20PrepareTransaction, ethPrepareTransaction, send } from '$eth/services/send.services';
import * as signerApi from '$lib/api/signer.api';
import { ZERO } from '$lib/constants/app.constants';
import { ProgressStepsSend } from '$lib/enums/progress-steps';
import { i18n } from '$lib/stores/i18n.store';
import {
	mockCkMinterInfo,
	mockErc20HelperContractAddress,
	mockEthHelperContractAddress
} from '$tests/mocks/ck-minter.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { toNullable } from '@dfinity/utils';
import { encodePrincipalToEthAddress } from '@icp-sdk/canisters/cketh';
import { Interface } from 'ethers/abi';
import { keccak256 } from 'ethers/crypto';
import { get } from 'svelte/store';

const { mockSendTransaction } = vi.hoisted(() => ({
	mockSendTransaction: vi.fn()
}));

vi.mock('$eth/services/approve.services');
vi.mock('$eth/services/erc20-scaled-ui-amount.services', () => ({
	toErc20TransferAmount: vi.fn()
}));
vi.mock('$eth/services/eth-transaction.services');
vi.mock('$eth/services/prepare.services');
vi.mock('$lib/api/signer.api');

vi.mock('$eth/providers/infura.providers', () => ({
	infuraProviders: vi.fn(() => ({
		sendTransaction: mockSendTransaction
	}))
}));

vi.mock('$eth/providers/infura-cketh.providers', () => ({
	infuraCkETHProviders: vi.fn(() => ({
		populateTransaction: vi.fn().mockResolvedValue({ data: '0xdata' })
	}))
}));

vi.mock('$eth/providers/infura-erc20.providers', () => ({
	InfuraErc20Provider: vi.fn(class {}),
	infuraErc20Providers: vi.fn(() => ({
		populateTransaction: vi.fn().mockResolvedValue({ data: '0xerc20data' })
	}))
}));

vi.mock('$eth/providers/infura-erc20-icp.providers', () => ({
	infuraErc20IcpProviders: vi.fn(() => ({
		populateTransaction: vi.fn().mockResolvedValue({ data: '0xerc20icpdata' })
	}))
}));

vi.mock('$eth/providers/infura-ckerc20.providers', () => ({
	infuraCkErc20Providers: vi.fn(() => ({
		populateTransaction: vi.fn().mockResolvedValue({ data: '0xckerc20data' })
	}))
}));

describe('send.services', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(toErc20TransferAmount).mockImplementation(({ amount }) => Promise.resolve(amount));
	});

	describe('ethPrepareTransaction', () => {
		it('should create transaction request with all fields', () => {
			const result = ethPrepareTransaction({
				from: '0xSender',
				to: '0xRecipient',
				amount: 1_000_000n,
				maxPriorityFeePerGas: 100n,
				maxFeePerGas: 200n,
				nonce: 5,
				gas: 21_000n,
				data: '0xsomedata',
				chainId: 1n
			});

			expect(result).toEqual({
				to: '0xRecipient',
				value: 1_000_000n,
				chain_id: 1n,
				nonce: 5n,
				gas: 21_000n,
				max_fee_per_gas: 200n,
				max_priority_fee_per_gas: 100n,
				data: toNullable('0xsomedata')
			});
		});

		it('should use ETH_BASE_FEE when gas is undefined', () => {
			const result = ethPrepareTransaction({
				from: '0xSender',
				to: '0xRecipient',
				amount: 1_000_000n,
				maxPriorityFeePerGas: 100n,
				maxFeePerGas: 200n,
				nonce: 0,
				gas: undefined,
				data: undefined,
				chainId: 1n
			});

			expect(result.gas).toBe(ETH_BASE_FEE);
			expect(result.data).toEqual(toNullable(undefined));
		});

		it('should convert nonce to bigint', () => {
			const result = ethPrepareTransaction({
				from: '0xSender',
				to: '0xRecipient',
				amount: ZERO,
				maxPriorityFeePerGas: ZERO,
				maxFeePerGas: ZERO,
				nonce: 42,
				gas: 21_000n,
				data: undefined,
				chainId: 1n
			});

			expect(result.nonce).toBe(42n);
		});
	});

	describe('erc20PrepareTransaction', () => {
		it('should prepare ERC20 transaction with populated data', async () => {
			const mockPopulate = vi.fn().mockResolvedValue({ data: '0xpopulateddata' });

			vi.mocked(prepareServices.prepare).mockReturnValue({
				to: mockValidErc20Token.address,
				value: ZERO,
				chain_id: 1n,
				nonce: ZERO,
				gas: 60_000n,
				max_fee_per_gas: 200n,
				max_priority_fee_per_gas: 100n,
				data: toNullable('0xpopulateddata')
			});

			await erc20PrepareTransaction({
				from: '0xSender',
				to: '0xRecipient',
				amount: 1_000_000n,
				maxPriorityFeePerGas: 100n,
				maxFeePerGas: 200n,
				nonce: 0,
				gas: 60_000n,
				chainId: 1n,
				token: mockValidErc20Token,
				populate: mockPopulate
			});

			expect(mockPopulate).toHaveBeenCalledWith({
				contract: mockValidErc20Token,
				to: '0xRecipient',
				amount: 1_000_000n
			});

			expect(prepareServices.prepare).toHaveBeenCalledWith(
				expect.objectContaining({
					data: '0xpopulateddata',
					to: mockValidErc20Token.address,
					amount: ZERO
				})
			);
		});

		it('should keep the populated data when the caller passes data alongside', async () => {
			const mockPopulate = vi.fn().mockResolvedValue({ data: '0xpopulateddata' });

			await erc20PrepareTransaction({
				from: '0xSender',
				to: '0xRecipient',
				amount: 1_000_000n,
				maxPriorityFeePerGas: 100n,
				maxFeePerGas: 200n,
				nonce: 0,
				gas: 60_000n,
				chainId: 1n,
				token: mockValidErc20Token,
				populate: mockPopulate,
				data: '0xcallerdata'
			});

			expect(prepareServices.prepare).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					data: '0xpopulateddata',
					to: mockValidErc20Token.address,
					amount: ZERO
				})
			);
		});

		it('should populate the amount it is given as raw units, without converting it', async () => {
			const mockPopulate = vi.fn().mockResolvedValue({ data: '0xpopulateddata' });

			// What a conversion would make of the amount for a token with a multiplier of four.
			vi.mocked(toErc20TransferAmount).mockResolvedValue(250_000n);

			await erc20PrepareTransaction({
				from: '0xSender',
				to: '0xRecipient',
				amount: 1_000_000n,
				maxPriorityFeePerGas: 100n,
				maxFeePerGas: 200n,
				nonce: 0,
				gas: 60_000n,
				chainId: 1n,
				token: mockValidErc20Token,
				populate: mockPopulate
			});

			expect(toErc20TransferAmount).not.toHaveBeenCalled();

			expect(mockPopulate).toHaveBeenCalledExactlyOnceWith({
				contract: mockValidErc20Token,
				to: '0xRecipient',
				amount: 1_000_000n
			});
		});

		it('should throw when data is undefined', async () => {
			const mockPopulate = vi.fn().mockResolvedValue({ data: undefined });

			await expect(
				erc20PrepareTransaction({
					from: '0xSender',
					to: '0xRecipient',
					amount: 1_000_000n,
					maxPriorityFeePerGas: 100n,
					maxFeePerGas: 200n,
					nonce: 0,
					gas: 60_000n,
					chainId: 1n,
					token: mockValidErc20Token,
					populate: mockPopulate
				})
			).rejects.toThrow(get(i18n).send.error.erc20_data_undefined);
		});
	});

	describe('send', () => {
		const mockProgress = vi.fn();

		beforeEach(() => {
			mockSendTransaction.mockResolvedValue({ hash: '0xhash123' });
			vi.mocked(signerApi.signTransaction).mockResolvedValue('0xsignedtx');
			vi.mocked(ethTransactionServices.processTransactionSent).mockResolvedValue(undefined);
		});

		it('should execute the full send flow', async () => {
			vi.mocked(approveServices.approve).mockResolvedValue({
				transactionNeededApproval: false,
				nonce: 5
			});

			const result = await send({
				progress: mockProgress,
				token: mockValidErc20Token,
				identity: mockIdentity,
				to: '0xRecipient',
				amount: 1_000_000n,
				from: '0xSender',
				sourceNetwork: ETHEREUM_NETWORK,
				targetNetwork: ETHEREUM_NETWORK,
				maxFeePerGas: 200n,
				maxPriorityFeePerGas: 100n,
				gas: 21_000n,
				minterInfo: undefined,
				lastProgressStep: ProgressStepsSend.DONE
			});

			expect(result).toEqual({ hash: expect.any(String), nonce: 5 });
			expect(mockProgress).toHaveBeenCalledWith(ProgressStepsSend.INITIALIZATION);
			expect(approveServices.approve).toHaveBeenCalledOnce();
		});

		it('should increment nonce when approval was needed', async () => {
			vi.mocked(approveServices.approve).mockResolvedValue({
				transactionNeededApproval: true,
				nonce: 5
			});

			const result = await send({
				progress: mockProgress,
				token: mockValidErc20Token,
				identity: mockIdentity,
				to: '0xRecipient',
				amount: 1_000_000n,
				from: '0xSender',
				sourceNetwork: ETHEREUM_NETWORK,
				targetNetwork: ETHEREUM_NETWORK,
				maxFeePerGas: 200n,
				maxPriorityFeePerGas: 100n,
				gas: 21_000n,
				minterInfo: undefined,
				lastProgressStep: ProgressStepsSend.DONE
			});

			expect(approveServices.approve).toHaveBeenCalledOnce();
			// The send takes the slot after the approval's, and that is the nonce it returns.
			expect(result.nonce).toBe(6);
		});

		it('should call processTransactionSent fire-and-forget', async () => {
			vi.mocked(approveServices.approve).mockResolvedValue({
				transactionNeededApproval: false,
				nonce: 0
			});

			await send({
				progress: mockProgress,
				token: mockValidErc20Token,
				identity: mockIdentity,
				to: '0xRecipient',
				amount: 1_000_000n,
				from: '0xSender',
				sourceNetwork: ETHEREUM_NETWORK,
				targetNetwork: ETHEREUM_NETWORK,
				maxFeePerGas: 200n,
				maxPriorityFeePerGas: 100n,
				gas: 21_000n,
				minterInfo: undefined,
				lastProgressStep: ProgressStepsSend.DONE
			});

			expect(ethTransactionServices.processTransactionSent).toHaveBeenCalledOnce();
		});

		it('should call progress with the last step', async () => {
			vi.mocked(approveServices.approve).mockResolvedValue({
				transactionNeededApproval: false,
				nonce: 0
			});

			await send({
				progress: mockProgress,
				token: mockValidErc20Token,
				identity: mockIdentity,
				to: '0xRecipient',
				amount: 1_000_000n,
				from: '0xSender',
				sourceNetwork: ETHEREUM_NETWORK,
				targetNetwork: ETHEREUM_NETWORK,
				maxFeePerGas: 200n,
				maxPriorityFeePerGas: 100n,
				gas: 21_000n,
				minterInfo: undefined,
				lastProgressStep: ProgressStepsSend.DONE
			});

			expect(mockProgress).toHaveBeenCalledWith(ProgressStepsSend.DONE);
		});

		describe('an ERC-20 amount as typed', () => {
			const sendParams = {
				progress: mockProgress,
				token: mockValidErc20Token,
				identity: mockIdentity,
				to: '0xRecipient',
				amount: 1_000_000n,
				from: '0xSender',
				sourceNetwork: ETHEREUM_NETWORK,
				targetNetwork: ETHEREUM_NETWORK,
				maxFeePerGas: 200n,
				maxPriorityFeePerGas: 100n,
				gas: 21_000n,
				minterInfo: undefined,
				lastProgressStep: ProgressStepsSend.DONE
			};

			beforeEach(() => {
				vi.mocked(approveServices.approve).mockResolvedValue({
					transactionNeededApproval: false,
					nonce: 0
				});
			});

			it('should transfer the raw amount the typed amount stands for', async () => {
				const mockPopulate = vi.fn().mockResolvedValue({ data: '0xerc20data' });

				vi.mocked(infuraErc20Providers).mockReturnValueOnce({
					populateTransaction: mockPopulate
				} as unknown as InfuraErc20Provider);
				vi.mocked(toErc20TransferAmount).mockResolvedValue(250_000n);

				await send(sendParams);

				expect(toErc20TransferAmount).toHaveBeenCalledExactlyOnceWith({
					token: mockValidErc20Token,
					amount: 1_000_000n,
					from: '0xSender'
				});

				expect(mockPopulate).toHaveBeenCalledExactlyOnceWith({
					contract: mockValidErc20Token,
					to: '0xRecipient',
					amount: 250_000n
				});
			});

			it('should sign nothing when the typed amount cannot be converted', async () => {
				vi.mocked(toErc20TransferAmount).mockRejectedValue(new Error('no multiplier'));

				await expect(send(sendParams)).rejects.toThrow('no multiplier');

				expect(signerApi.signTransaction).not.toHaveBeenCalled();
			});
		});

		describe('beforeBroadcast', () => {
			// A signed transaction is hex: the hook is handed the hash of its bytes.
			const signed = `0x${'ab'.repeat(110)}`;

			const sendWith = (
				beforeBroadcast: (params: { hash: string; nonce: number }) => Promise<void>
			) =>
				send({
					progress: mockProgress,
					token: mockValidErc20Token,
					identity: mockIdentity,
					to: '0xRecipient',
					amount: 1_000_000n,
					from: '0xSender',
					sourceNetwork: ETHEREUM_NETWORK,
					targetNetwork: ETHEREUM_NETWORK,
					maxFeePerGas: 200n,
					maxPriorityFeePerGas: 100n,
					gas: 21_000n,
					minterInfo: undefined,
					beforeBroadcast
				});

			beforeEach(() => {
				vi.mocked(signerApi.signTransaction).mockResolvedValue(signed);
				vi.mocked(approveServices.approve).mockResolvedValue({
					transactionNeededApproval: false,
					nonce: 5
				});
			});

			it("runs with the signed transaction's hash and nonce, before the broadcast", async () => {
				const beforeBroadcast = vi.fn().mockResolvedValue(undefined);

				await sendWith(beforeBroadcast);

				expect(beforeBroadcast).toHaveBeenCalledExactlyOnceWith({
					hash: keccak256(signed),
					nonce: 5
				});
				expect(beforeBroadcast.mock.invocationCallOrder[0]).toBeLessThan(
					mockSendTransaction.mock.invocationCallOrder[0]
				);
			});

			it('broadcasts nothing when it rejects', async () => {
				const err = new Error('no row');

				await expect(sendWith(vi.fn().mockRejectedValue(err))).rejects.toThrow(err);

				expect(mockSendTransaction).not.toHaveBeenCalled();
				expect(ethTransactionServices.processTransactionSent).not.toHaveBeenCalled();
			});

			// An approval is a transaction of its own, which the hook is not about.
			it('runs for the send only, with its nonce after an approval', async () => {
				vi.mocked(approveServices.approve).mockResolvedValue({
					transactionNeededApproval: true,
					nonce: 5
				});
				const beforeBroadcast = vi.fn().mockResolvedValue(undefined);

				await sendWith(beforeBroadcast);

				expect(approveServices.approve).toHaveBeenCalledWith(
					expect.not.objectContaining({ beforeBroadcast: expect.anything() })
				);
				expect(beforeBroadcast).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ nonce: 6 })
				);
			});

			// The prepared request goes to the signer canister, whose Candid has no function.
			it('stays out of the transaction it signs', async () => {
				await sendWith(vi.fn().mockResolvedValue(undefined));

				expect(prepareServices.prepare).toHaveBeenCalledWith(
					expect.not.objectContaining({ beforeBroadcast: expect.anything() })
				);
			});
		});

		describe('conversions to the Internet Computer', () => {
			const minterInfo = { data: mockCkMinterInfo, certified: true };

			const userPrincipalBytes32 = encodePrincipalToEthAddress(mockIdentity.getPrincipal());

			const convertParams = {
				progress: mockProgress,
				identity: mockIdentity,
				amount: 1_000_000n,
				from: '0xSender',
				sourceNetwork: ETHEREUM_NETWORK,
				targetNetwork: ICP_NETWORK,
				maxFeePerGas: 200n,
				maxPriorityFeePerGas: 100n,
				gas: 21_000n,
				minterInfo,
				lastProgressStep: ProgressStepsSend.DONE
			};

			beforeEach(() => {
				vi.mocked(approveServices.approve).mockResolvedValue({
					transactionNeededApproval: false,
					nonce: 0
				});
			});

			it('should deposit ETH to the ckETH helper contract for the principal of the user', async () => {
				await send({
					...convertParams,
					token: ETHEREUM_TOKEN,
					to: mockEthHelperContractAddress
				});

				const [{ value: provider }] = vi.mocked(infuraCkETHProviders).mock.results;

				expect(provider.populateTransaction).toHaveBeenCalledExactlyOnceWith({
					contract: { address: mockEthHelperContractAddress },
					to: userPrincipalBytes32
				});

				expect(prepareServices.prepare).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						data: '0xdata',
						to: mockEthHelperContractAddress,
						amount: 1_000_000n
					})
				);
			});

			it('should keep the populated ckETH deposit when data is passed alongside', async () => {
				await send({
					...convertParams,
					token: ETHEREUM_TOKEN,
					to: mockEthHelperContractAddress,
					data: '0xcallerdata'
				});

				expect(prepareServices.prepare).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						data: '0xdata',
						to: mockEthHelperContractAddress
					})
				);
			});

			// A WalletConnect request to the helper is only approvable when it is this very deposit, so
			// the transaction signed carries the calldata the app sent, byte for byte.
			it('should sign the calldata of a deposit to the principal of the user unchanged', async () => {
				const ckEthInterface = new Interface(CKETH_ABI);

				const { prepare } = await vi.importActual<typeof prepareServices>(
					'$eth/services/prepare.services'
				);
				vi.mocked(prepareServices.prepare).mockImplementationOnce(prepare);

				vi.mocked(infuraCkETHProviders).mockReturnValueOnce({
					populateTransaction: ({ to }: { to: string }) =>
						Promise.resolve({ data: ckEthInterface.encodeFunctionData('deposit', [to]) })
				} as unknown as InfuraCkETHProvider);

				const data = ckEthInterface.encodeFunctionData('deposit', [userPrincipalBytes32]);

				await send({
					...convertParams,
					token: ETHEREUM_TOKEN,
					to: mockEthHelperContractAddress,
					data
				});

				expect(signerApi.signTransaction).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						transaction: expect.objectContaining({
							to: mockEthHelperContractAddress,
							data: toNullable(data),
							value: 1_000_000n
						})
					})
				);
			});

			it('should keep the populated ckERC20 deposit when data is passed alongside', async () => {
				await send({
					...convertParams,
					token: mockValidErc20Token,
					to: mockErc20HelperContractAddress,
					data: '0xcallerdata'
				});

				expect(prepareServices.prepare).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						data: '0xckerc20data',
						to: mockErc20HelperContractAddress,
						amount: ZERO
					})
				);
			});
		});
	});
});
