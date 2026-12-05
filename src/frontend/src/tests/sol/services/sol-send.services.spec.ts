import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { DEVNET_USDC_TOKEN } from '$env/tokens/tokens-spl/tokens.usdc.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { signWithSchnorr } from '$lib/api/signer.api';
import { ZERO } from '$lib/constants/app.constants';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import * as solanaApi from '$sol/api/solana.api';
import { TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import { solanaHttpRpc, solanaWebSocketRpc } from '$sol/providers/sol-rpc.providers';
import { sendSol } from '$sol/services/sol-send.services';
import * as accountServices from '$sol/services/spl-accounts.services';
import type { SolAddress } from '$sol/types/address';
import { SolanaNetworks } from '$sol/types/network';
import type { SolInstruction } from '$sol/types/sol-instructions';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SplToken } from '$sol/types/spl';
import * as networkUtils from '$sol/utils/safe-network.utils';
import { toScaledUiAmount } from '$sol/utils/spl-scaled-ui-amount.utils';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockAtaAddress3,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3
} from '$tests/mocks/sol.mock';
import { estimateComputeUnitLimitFactory } from '@solana-program/compute-budget';
import { getTransferSolInstruction } from '@solana-program/system';
import { getTransferCheckedInstruction, getTransferInstruction } from '@solana-program/token';
import * as solanaWeb3 from '@solana/kit';
import {
	appendTransactionMessageInstructions,
	getSignatureFromTransaction,
	pipe,
	sendTransactionWithoutConfirmingFactory,
	signTransactionMessageWithSigners,
	type Rpc,
	type RpcSubscriptions,
	type Signature,
	type SolanaRpcApi,
	type SolanaRpcSubscriptionsApi
} from '@solana/kit';
import {
	createBlockHeightExceedencePromiseFactory,
	createRecentSignatureConfirmationPromiseFactory,
	waitForRecentTransactionConfirmation
} from '@solana/transaction-confirmation';
import type { MockInstance } from 'vitest';

vi.mock(import('@solana/kit'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		appendTransactionMessageInstructions: vi.fn(),
		assertIsFullySignedTransaction: vi.fn(),
		assertIsTransactionPartialSigner: vi.fn(),
		assertIsTransactionSigner: vi.fn(),
		assertIsTransactionWithBlockhashLifetime: vi.fn(),
		assertIsTransactionWithinSizeLimit: vi.fn(),
		createTransactionMessage: vi.fn().mockReturnValue('mock-transaction-message'),
		getSignatureFromTransaction: vi.fn(),
		prependTransactionMessageInstruction: vi.fn(),
		sendTransactionWithoutConfirmingFactory: vi.fn(),
		setTransactionMessageFeePayer: vi.fn((message) => message),
		setTransactionMessageFeePayerSigner: vi.fn((message) => message),
		setTransactionMessageLifetimeUsingBlockhash: vi.fn((message) => message),
		signTransactionMessageWithSigners: vi.fn()
	};
});

vi.mock(import('@solana/transaction-confirmation'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		createBlockHeightExceedencePromiseFactory: vi.fn(),
		createRecentSignatureConfirmationPromiseFactory: vi.fn(),
		waitForRecentTransactionConfirmation: vi.fn()
	};
});

vi.mock('@solana-program/compute-budget', () => ({
	estimateComputeUnitLimitFactory: vi.fn(),
	getSetComputeUnitPriceInstruction: vi.fn().mockReturnValue('mock-compute-unit-price-instruction')
}));

vi.mock('@solana-program/system', () => ({
	getTransferSolInstruction: vi.fn().mockReturnValue('mock-transfer-sol-instruction')
}));

vi.mock('@solana-program/token', () => ({
	getTransferInstruction: vi.fn().mockReturnValue('mock-transfer-instruction'),
	getTransferCheckedInstruction: vi.fn().mockReturnValue('mock-transfer-checked-instruction')
}));

vi.mock('$sol/providers/sol-rpc.providers', () => ({
	solanaHttpRpc: vi.fn(),
	solanaWebSocketRpc: vi.fn()
}));

vi.mock('$lib/api/signer.api', () => ({
	signWithSchnorr: vi.fn()
}));

describe('sol-send.services', () => {
	// TODO: add more practical tests deploying the Solana local node
	describe('sendSol', () => {
		const mockAmount = 1000000n;
		const mockSource = mockSolAddress;
		const mockSigner = expect.objectContaining({
			address: mockSolAddress,
			signTransactions: expect.any(Function)
		});
		const mockDestination = mockSolAddress2;
		const mockPrioritizationFee = ZERO;
		const mockParams = {
			identity: mockIdentity,
			amount: mockAmount,
			prioritizationFee: mockPrioritizationFee,
			source: mockSource,
			destination: mockDestination,
			progress: vi.fn()
		};

		const mockBlockhash = 'mock-blockhash';
		const mockTx = { blockhash: mockBlockhash, lastValidBlockHeight: undefined };

		const mockRpc = {
			getLatestBlockhash: vi.fn(() => ({
				send: vi.fn(() => Promise.resolve({ value: { blockhash: mockBlockhash } }))
			})),
			getTokenAccountsByOwner: vi.fn((address: SolAddress) => ({
				send: vi.fn(() =>
					Promise.resolve({
						value: [
							{
								pubkey:
									address === mockSolAddress
										? mockAtaAddress
										: address === mockSolAddress2
											? mockAtaAddress2
											: undefined
							}
						]
					})
				)
			})),
			getAccountInfo: vi.fn(() => ({
				send: vi.fn(() => Promise.resolve({}))
			}))
		} as unknown as Rpc<SolanaRpcApi>;
		const mockRpcSubscriptions = {} as RpcSubscriptions<SolanaRpcSubscriptionsApi>;

		const token2022 = { ...DEVNET_USDC_TOKEN, owner: TOKEN_2022_PROGRAM_ADDRESS } as SplToken;

		const mintAccount = (
			scaledUiAmountConfig?: Record<string, unknown>
		): NonNullable<SolanaParsedAccountInfo> =>
			({
				data: {
					parsed: {
						type: 'mint',
						info: {
							decimals: token2022.decimals,
							...(scaledUiAmountConfig !== undefined && {
								extensions: [{ extension: 'scaledUiAmountConfig', state: scaledUiAmountConfig }]
							})
						}
					}
				}
			}) as unknown as NonNullable<SolanaParsedAccountInfo>;

		const tokenAccount = (amount: bigint): NonNullable<SolanaParsedAccountInfo> =>
			({
				data: {
					parsed: {
						type: 'account',
						info: {
							mint: token2022.address,
							owner: mockSolAddress,
							tokenAmount: { amount: `${amount}`, decimals: token2022.decimals }
						}
					}
				}
			}) as unknown as NonNullable<SolanaParsedAccountInfo>;

		let spyMapNetworkIdToNetwork: MockInstance;
		let spyGetMultipleAccountsInfo: MockInstance<typeof solanaApi.getMultipleAccountsInfo>;

		let spyCalculateAssociatedTokenAddress: MockInstance;
		let spyCreateAtaInstruction: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(solanaWeb3, 'pipe');

			vi.mocked(solanaHttpRpc).mockReturnValue(mockRpc);
			vi.mocked(solanaWebSocketRpc).mockReturnValue(mockRpcSubscriptions);
			vi.mocked(signWithSchnorr).mockResolvedValue(new Uint8Array([0, 1, 2, 3]));
			vi.mocked(sendTransactionWithoutConfirmingFactory).mockReturnValue(() => Promise.resolve());
			vi.mocked(createBlockHeightExceedencePromiseFactory).mockReturnValue(() => Promise.resolve());
			vi.mocked(createRecentSignatureConfirmationPromiseFactory).mockReturnValue(() =>
				Promise.resolve()
			);
			vi.mocked(waitForRecentTransactionConfirmation).mockResolvedValue();

			vi.mocked(estimateComputeUnitLimitFactory).mockReturnValue(() => Promise.resolve(123));

			spyMapNetworkIdToNetwork = vi.spyOn(networkUtils, 'safeMapNetworkIdToNetwork');

			spyGetMultipleAccountsInfo = vi
				.spyOn(solanaApi, 'getMultipleAccountsInfo')
				.mockResolvedValue([mintAccount(), null]);

			spyCalculateAssociatedTokenAddress = vi
				.spyOn(accountServices, 'calculateAssociatedTokenAddress')
				.mockImplementation(({ owner }: { owner: SolAddress }) =>
					Promise.resolve(
						owner === mockSolAddress
							? mockAtaAddress
							: owner === mockSolAddress2
								? mockAtaAddress2
								: ''
					)
				);
			spyCreateAtaInstruction = vi
				.spyOn(accountServices, 'createAtaInstruction')
				.mockResolvedValue({ keys: 'mock-ata-creation-instruction' } as unknown as SolInstruction);
		});

		it('should send SOL successfully', async () => {
			await expect(
				sendSol({
					...mockParams,
					token: SOLANA_TOKEN
				})
			).resolves.not.toThrow();

			expect(spyMapNetworkIdToNetwork).toHaveBeenCalledExactlyOnceWith(SOLANA_TOKEN.network.id);

			expect(pipe).toHaveBeenCalledTimes(4);
			expect(appendTransactionMessageInstructions).toHaveBeenCalledExactlyOnceWith(
				['mock-transfer-sol-instruction'],
				mockTx
			);
			expect(getTransferSolInstruction).toHaveBeenCalledExactlyOnceWith({
				source: mockSigner,
				destination: mockDestination,
				amount: mockAmount
			});
		});

		it('should send SPL tokens successfully', async () => {
			await expect(
				sendSol({
					...mockParams,
					token: DEVNET_USDC_TOKEN
				})
			).resolves.not.toThrow();

			expect(spyMapNetworkIdToNetwork).toHaveBeenCalledWith(DEVNET_USDC_TOKEN.network.id);

			expect(pipe).toHaveBeenCalledTimes(4);
			expect(appendTransactionMessageInstructions).toHaveBeenCalledExactlyOnceWith(
				['mock-transfer-instruction'],
				mockTx
			);
			expect(getTransferInstruction).toHaveBeenCalledWith(
				{
					source: mockAtaAddress,
					destination: mockAtaAddress2,
					authority: mockSigner,
					amount: mockAmount
				},
				{ programAddress: DEVNET_USDC_TOKEN.owner }
			);
		});

		it('should send SPL tokens with mint authority successfully', async () => {
			await expect(
				sendSol({
					...mockParams,
					token: { ...DEVNET_USDC_TOKEN, mintAuthority: mockSolAddress3 } as SplToken
				})
			).resolves.not.toThrow();

			expect(spyMapNetworkIdToNetwork).toHaveBeenCalledWith(DEVNET_USDC_TOKEN.network.id);

			expect(pipe).toHaveBeenCalledTimes(4);
			expect(appendTransactionMessageInstructions).toHaveBeenCalledExactlyOnceWith(
				['mock-transfer-checked-instruction'],
				mockTx
			);
			expect(getTransferCheckedInstruction).toHaveBeenCalledWith(
				{
					source: mockAtaAddress,
					destination: mockAtaAddress2,
					mint: DEVNET_USDC_TOKEN.address,
					decimals: DEVNET_USDC_TOKEN.decimals,
					authority: mockSigner,
					amount: mockAmount
				},
				{ programAddress: DEVNET_USDC_TOKEN.owner }
			);
		});

		it('should send Token-2022 SPL tokens successfully', async () => {
			await expect(
				sendSol({
					...mockParams,
					token: token2022
				})
			).resolves.not.toThrow();

			expect(spyGetMultipleAccountsInfo).toHaveBeenCalledExactlyOnceWith({
				addresses: [token2022.address, mockAtaAddress],
				network: SolanaNetworks.devnet
			});

			expect(spyMapNetworkIdToNetwork).toHaveBeenCalledWith(DEVNET_USDC_TOKEN.network.id);

			expect(pipe).toHaveBeenCalledTimes(4);
			expect(appendTransactionMessageInstructions).toHaveBeenCalledExactlyOnceWith(
				['mock-transfer-checked-instruction'],
				mockTx
			);
			expect(getTransferCheckedInstruction).toHaveBeenCalledWith(
				{
					source: mockAtaAddress,
					destination: mockAtaAddress2,
					mint: DEVNET_USDC_TOKEN.address,
					decimals: DEVNET_USDC_TOKEN.decimals,
					authority: mockSigner,
					amount: mockAmount
				},
				{ programAddress: TOKEN_2022_PROGRAM_ADDRESS }
			);
		});

		describe('with a scaled UI amount', () => {
			const transferredAmount = () =>
				vi.mocked(getTransferCheckedInstruction).mock.calls[0]?.[0].amount;

			it('should transfer the raw amount for the scaled amount typed', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({ multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 0 }),
					tokenAccount(5_000_000n)
				]);

				await sendSol({ ...mockParams, amount: 1_000_000n, token: token2022 });

				expect(transferredAmount()).toBe(100_000n);
			});

			it('should convert with the multiplier in effect now', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({
						multiplier: '2',
						newMultiplier: '10',
						newMultiplierEffectiveTimestamp: Date.now() / 1000 + 3_600
					}),
					tokenAccount(5_000_000n)
				]);

				await sendSol({ ...mockParams, amount: 1_000_000n, token: token2022 });

				expect(transferredAmount()).toBe(500_000n);
			});

			it('should transfer the whole raw balance for the whole scaled balance', async () => {
				const multiplier = 1.0039051234;
				const balance = 1_234_567n;

				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({
						multiplier: `${multiplier}`,
						newMultiplier: `${multiplier}`,
						newMultiplierEffectiveTimestamp: 0
					}),
					tokenAccount(balance)
				]);

				await sendSol({
					...mockParams,
					amount: toScaledUiAmount({ amount: balance, multiplier, decimals: token2022.decimals }),
					token: token2022
				});

				expect(transferredAmount()).toBe(balance);
			});

			it('should transfer no raw units for an amount of zero, also when the balance shows as zero', async () => {
				// One raw unit at half each is stated as zero, as the amount of zero is.
				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({
						multiplier: '0.5',
						newMultiplier: '0.5',
						newMultiplierEffectiveTimestamp: 0
					}),
					tokenAccount(1n)
				]);

				await sendSol({ ...mockParams, amount: ZERO, token: token2022 });

				expect(transferredAmount()).toBe(ZERO);
			});

			it('should transfer the smallest raw amount that states the scaled amount typed', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({
						multiplier: '0.5111362527152737',
						newMultiplier: '0.5111362527152737',
						newMultiplierEffectiveTimestamp: 0
					}),
					tokenAccount(5_000_000n)
				]);

				await sendSol({ ...mockParams, amount: 1n, token: token2022 });

				// 2 raw units are 1.02 scaled units, stated as 1; 1 raw unit is stated as 0.
				expect(transferredAmount()).toBe(2n);
			});

			it('should refuse an amount below what one raw unit is worth', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({
						multiplier: '10',
						newMultiplier: '10',
						newMultiplierEffectiveTimestamp: 0
					}),
					tokenAccount(5_000_000n)
				]);

				// One raw unit is 10 scaled units, so 1 scaled unit converts to none of the token.
				await expect(sendSol({ ...mockParams, amount: 1n, token: token2022 })).rejects.toThrow(
					`The amount 1 is below one raw unit of ${token2022.address}.`
				);

				expect(getTransferCheckedInstruction).not.toHaveBeenCalled();
				expect(signWithSchnorr).not.toHaveBeenCalled();
			});

			it('should refuse to send when the mint cannot be read', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([null, tokenAccount(5_000_000n)]);

				await expect(sendSol({ ...mockParams, token: token2022 })).rejects.toThrow();

				expect(getTransferCheckedInstruction).not.toHaveBeenCalled();
				expect(signWithSchnorr).not.toHaveBeenCalled();
			});

			it('should refuse to send when the RPC did not parse the mint', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([
					{ data: ['', 'base64'] } as unknown as NonNullable<SolanaParsedAccountInfo>,
					tokenAccount(5_000_000n)
				]);

				await expect(sendSol({ ...mockParams, token: token2022 })).rejects.toThrow(
					'Unreadable scaled UI amount configuration.'
				);

				expect(getTransferCheckedInstruction).not.toHaveBeenCalled();
				expect(signWithSchnorr).not.toHaveBeenCalled();
			});

			it('should refuse to send when the scaled UI amount cannot be read', async () => {
				spyGetMultipleAccountsInfo.mockResolvedValue([
					mintAccount({ multiplier: 'x', newMultiplier: '1', newMultiplierEffectiveTimestamp: 0 }),
					tokenAccount(5_000_000n)
				]);

				await expect(sendSol({ ...mockParams, token: token2022 })).rejects.toThrow();

				expect(getTransferCheckedInstruction).not.toHaveBeenCalled();
			});
		});

		it('should not read the mint of a legacy SPL token', async () => {
			await sendSol({ ...mockParams, token: DEVNET_USDC_TOKEN });

			expect(spyGetMultipleAccountsInfo).not.toHaveBeenCalled();
		});

		it('should send add ATA creation instructions if needed', async () => {
			// Removing the mocked ATA address for the destination address
			vi.mocked(solanaHttpRpc).mockReturnValue({
				...mockRpc,
				getTokenAccountsByOwner: vi.fn((address: SolAddress) => ({
					send: vi.fn(() =>
						Promise.resolve({
							value: [{ pubkey: address === mockSolAddress ? mockAtaAddress : undefined }]
						})
					)
				}))
			} as unknown as Rpc<SolanaRpcApi>);

			await expect(
				sendSol({
					...mockParams,
					token: DEVNET_USDC_TOKEN
				})
			).resolves.not.toThrow();

			expect(spyCalculateAssociatedTokenAddress).toHaveBeenCalledTimes(2);
			expect(spyCreateAtaInstruction).toHaveBeenCalledExactlyOnceWith({
				signer: mockSigner,
				destination: mockSolAddress2,
				tokenAddress: DEVNET_USDC_TOKEN.address,
				tokenOwnerAddress: DEVNET_USDC_TOKEN.owner
			});

			expect(pipe).toHaveBeenCalledTimes(4);
			expect(appendTransactionMessageInstructions).toHaveBeenCalledExactlyOnceWith(
				[{ keys: 'mock-ata-creation-instruction' }, 'mock-transfer-instruction'],
				mockTx
			);
			expect(getTransferInstruction).toHaveBeenCalledWith(
				{
					source: mockAtaAddress,
					destination: mockAtaAddress2,
					authority: mockSigner,
					amount: mockAmount
				},
				{ programAddress: DEVNET_USDC_TOKEN.owner }
			);
		});

		it('should use the destination address if it is an ATA address already', async () => {
			// Providing an owner for the destination address so that it is considered an ATA address
			vi.mocked(solanaHttpRpc).mockReturnValue({
				...mockRpc,
				getAccountInfo: vi.fn((address: SolAddress) => ({
					send: vi.fn(() =>
						Promise.resolve({
							value: {
								data: {
									parsed: {
										info: { owner: address === mockAtaAddress3 ? mockSolAddress2 : undefined }
									}
								}
							}
						})
					)
				}))
			} as unknown as Rpc<SolanaRpcApi>);

			await expect(
				sendSol({
					...mockParams,
					destination: mockAtaAddress3,
					token: DEVNET_USDC_TOKEN
				})
			).resolves.not.toThrow();

			expect(spyMapNetworkIdToNetwork).toHaveBeenCalledWith(DEVNET_USDC_TOKEN.network.id);
			expect(spyCalculateAssociatedTokenAddress).toHaveBeenCalledOnce();
			expect(spyCreateAtaInstruction).toHaveBeenCalledOnce();

			expect(pipe).toHaveBeenCalledTimes(4);
			expect(appendTransactionMessageInstructions).toHaveBeenCalledExactlyOnceWith(
				['mock-transfer-instruction'],
				mockTx
			);
			expect(getTransferInstruction).toHaveBeenCalledExactlyOnceWith(
				{
					source: mockAtaAddress,
					destination: mockAtaAddress3,
					authority: expect.objectContaining({
						address: mockSolAddress,
						signTransactions: expect.any(Function)
					}),
					amount: mockAmount
				},
				{ programAddress: DEVNET_USDC_TOKEN.owner }
			);
		});

		it('should not estimate compute units when prioritization fee is zero', async () => {
			await sendSol({
				...mockParams,
				token: SOLANA_TOKEN
			});

			expect(estimateComputeUnitLimitFactory).not.toHaveBeenCalled();
		});

		it('should estimate compute units and set price when prioritization fee is positive', async () => {
			await sendSol({
				...mockParams,
				prioritizationFee: 100_000n,
				token: SOLANA_TOKEN
			});

			expect(estimateComputeUnitLimitFactory).toHaveBeenCalledOnce();
		});

		describe('with a hook before the broadcast', () => {
			const mockSignature = 'mock-signature' as Signature;

			const sendTransaction = vi.fn(() => Promise.resolve());

			beforeEach(() => {
				vi.mocked(sendTransactionWithoutConfirmingFactory).mockReturnValue(sendTransaction);
				vi.mocked(signTransactionMessageWithSigners).mockResolvedValue({
					lifetimeConstraint: mockTx
				} as unknown as Awaited<ReturnType<typeof signTransactionMessageWithSigners>>);
				vi.mocked(getSignatureFromTransaction).mockReturnValue(mockSignature);
			});

			it('should hand over the signed transfer before broadcasting it', async () => {
				const beforeBroadcast = vi.fn(() => Promise.resolve());

				await sendSol({ ...mockParams, token: SOLANA_TOKEN, beforeBroadcast });

				expect(beforeBroadcast).toHaveBeenCalledExactlyOnceWith({
					signature: mockSignature,
					blockhash: mockBlockhash
				});
				expect(beforeBroadcast.mock.invocationCallOrder[0]).toBeLessThan(
					sendTransaction.mock.invocationCallOrder[0]
				);
			});

			it('should broadcast nothing when the hook rejects', async () => {
				const err = new Error('row refused');

				await expect(
					sendSol({
						...mockParams,
						token: SOLANA_TOKEN,
						beforeBroadcast: () => Promise.reject(err)
					})
				).rejects.toBe(err);

				expect(sendTransaction).not.toHaveBeenCalled();
			});
		});

		it('should throw an error if network is invalid', async () => {
			await expect(
				sendSol({
					...mockParams,
					token: { ...SOLANA_TOKEN, network: ETHEREUM_NETWORK }
				})
			).rejects.toThrow(
				replacePlaceholders(en.init.error.no_solana_network, {
					$network: ETHEREUM_NETWORK.id.description ?? ''
				})
			);
		});

		it('should throw an error if the destination ATA address is different from the calculated one', async () => {
			vi.mocked(solanaHttpRpc).mockReturnValue({
				...mockRpc,
				getTokenAccountsByOwner: vi.fn(() => ({
					send: vi.fn(() => Promise.resolve({ value: [{ pubkey: 'different-address' }] }))
				}))
			} as unknown as Rpc<SolanaRpcApi>);

			await expect(sendSol({ ...mockParams, token: DEVNET_USDC_TOKEN })).rejects.toThrow(
				`Destination ATA address is different from the calculated one. Destination: different-address, Calculated: ${mockAtaAddress2}`
			);
		});
	});
});
