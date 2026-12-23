import { BONK_TOKEN } from '$env/tokens/tokens-spl/tokens.bonk.env';
import { DEVNET_EURC_TOKEN } from '$env/tokens/tokens-spl/tokens.eurc.env';
import { GMEX_TOKEN } from '$env/tokens/tokens-spl/tokens.gmex.env';
import { GOOGLX_TOKEN } from '$env/tokens/tokens-spl/tokens.googlx.env';
import { PENGU_TOKEN } from '$env/tokens/tokens-spl/tokens.pengu.env';
import { TRUMP_TOKEN } from '$env/tokens/tokens-spl/tokens.trump.env';
import { WALLET_PAGINATION, ZERO } from '$lib/constants/app.constants';
import {
	getIdbSolTransactionDetail,
	setIdbSolTransactionDetail
} from '$sol/api/idb-sol-transaction-details.api';
import {
	checkIfAccountExists,
	estimatePriorityFee,
	fetchSignatures,
	fetchTransactionDetailForSignature,
	getAccountData,
	getAccountInfo,
	getAccountOwner,
	getMultipleAccountsInfo,
	getMultipleAccountsInfoWithContext,
	getSignatureStatus,
	getSolBalance,
	getSolCreateAccountFee,
	getTokenInfo,
	isBlockhashValid,
	loadTokenAccount,
	simulateTransactionAccounts
} from '$sol/api/solana.api';
import { ATA_SIZE } from '$sol/constants/ata.constants';
import { TOKEN_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import * as solRpcProviders from '$sol/providers/sol-rpc.providers';
import { SolanaNetworks } from '$sol/types/network';
import type { SolanaSignatureStatus } from '$sol/types/sol-rpc';
import {
	mockSolSignature,
	mockSolSignatureResponse,
	mockSolSignatureResponses,
	mockSolSignatureWithErrorResponse
} from '$tests/mocks/sol-signatures.mock';
import { mockSolTransactionDetail } from '$tests/mocks/sol-transactions.mock';
import {
	mockAtaAddress,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSolAddress4,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { address, lamports, type SolanaRpcResponse } from '@solana/kit';
import type { Mock, MockInstance } from 'vitest';

vi.mock('$sol/providers/sol-rpc.providers');

vi.mock('$sol/api/idb-sol-transaction-details.api', () => ({
	getIdbSolTransactionDetail: vi.fn(),
	setIdbSolTransactionDetail: vi.fn()
}));

describe('solana.api', () => {
	let mockGetSignaturesForAddress: MockInstance;
	let mockGetMinimumBalanceForRentExemption: MockInstance;
	let mockGetBalance: MockInstance;
	let mockGetRecentPrioritizationFees: MockInstance;
	let mockGetAccountInfo: MockInstance;
	let mockGetMultipleAccounts: MockInstance;
	let mockSimulateTransaction: MockInstance;

	let originalMapGet = Map.prototype.get;

	const mockAddresses = [mockSolAddress, mockSolAddress2];
	const mockBalance = 500000n;
	const mockCreateAccountFee = 123n;
	const mockPriorityFee = 100n;
	const mockRecentPriorityFees = [
		{
			prioritizationFee: mockPriorityFee - 1n
		},
		{
			prioritizationFee: mockPriorityFee
		},
		{
			prioritizationFee: mockPriorityFee - 2n
		}
	];
	const mockTokenAccountInfo = {
		value: {
			owner: TOKEN_PROGRAM_ADDRESS,
			data: {
				parsed: {
					info: {
						decimals: 6,
						mintAuthority: mockSolAddress3,
						freezeAuthority: mockSolAddress4
					}
				}
			}
		}
	};
	const mockTokenAccountInfoWithExtensions = {
		value: {
			data: {
				parsed: {
					info: {
						decimals: 8,
						extensions: [
							{
								extension: 'metadataPointer',
								state: {
									authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
									metadataAddress: 'XsyZcb97BzETAqi9BoP2C9D196MiMNBisGMVNje2Thz'
								}
							},
							{
								extension: 'permanentDelegate',
								state: {
									delegate: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq'
								}
							},
							{
								extension: 'defaultAccountState',
								state: {
									accountState: 'initialized'
								}
							},
							{
								extension: 'scaledUiAmountConfig',
								state: {
									authority: 'S7vYFFWH6BjJyEsdrPQpqpYTqLTrPRK6KW3VwsJuRaS',
									multiplier: '1',
									newMultiplier: '1',
									newMultiplierEffectiveTimestamp: 0
								}
							},
							{
								extension: 'pausableConfig',
								state: {
									authority: 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs',
									paused: false
								}
							},
							{
								extension: 'confidentialTransferMint',
								state: {
									auditorElgamalPubkey: null,
									authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
									autoApproveNewAccounts: false
								}
							},
							{
								extension: 'transferHook',
								state: {
									authority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
									programId: null
								}
							},
							{
								extension: 'tokenMetadata',
								state: {
									additionalMetadata: [],
									mint: 'XsyZcb97BzETAqi9BoP2C9D196MiMNBisGMVNje2Thz',
									name: 'S&P Small Cap xStock',
									symbol: 'IJRx',
									updateAuthority: '5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq',
									uri: 'https://xstocks-metadata.backed.fi/tokens/Solana/IJRx/metadata.json'
								}
							}
						],
						freezeAuthority: 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs',
						isInitialized: true,
						mintAuthority: 'JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs',
						supply: '0'
					},
					type: 'mint'
				},
				program: 'spl-token-2022',
				space: 684
			},
			executable: false,
			lamports: 5651520,
			owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
			rentEpoch: 18446744073709552000,
			space: 684
		}
	};
	const mockAtaInfo = {
		value: {
			data: {
				parsed: {
					info: {
						owner: mockSolAddress
					}
				}
			}
		}
	};
	const mockOwnerInfo = { value: { lamports: mockBalance } };
	let mockAccountInfo = {};

	const mockError = new Error('RPC Error');

	beforeEach(() => {
		vi.clearAllMocks();

		mockAccountInfo = {};

		mockGetSignaturesForAddress = vi.fn().mockReturnValue({
			send: () => Promise.resolve([mockSolSignatureResponse(), mockSolSignatureResponse()])
		});

		mockGetMinimumBalanceForRentExemption = vi.fn().mockReturnValue({
			send: () => Promise.resolve(lamports(mockCreateAccountFee))
		});

		mockGetRecentPrioritizationFees = vi.fn().mockReturnValue({
			send: () => Promise.resolve(mockRecentPriorityFees)
		});

		mockGetBalance = vi.fn().mockReturnValue({
			send: () => Promise.resolve({ context: { slot: 100n }, value: lamports(mockBalance) })
		});

		mockGetAccountInfo = vi.fn().mockReturnValue({
			send: () => Promise.resolve(mockAccountInfo)
		});

		mockGetMultipleAccounts = vi.fn().mockReturnValue({
			send: () => Promise.resolve({ context: { slot: 100n }, value: [mockOwnerInfo.value, null] })
		});

		mockSimulateTransaction = vi.fn().mockReturnValue({
			send: () =>
				Promise.resolve({
					context: { slot: 101n },
					value: { err: null, accounts: [null], innerInstructions: [], fee: null }
				})
		});

		const mockSolanaHttpRpc = vi.fn().mockReturnValue({
			getSignaturesForAddress: mockGetSignaturesForAddress,
			getMinimumBalanceForRentExemption: mockGetMinimumBalanceForRentExemption,
			getRecentPrioritizationFees: mockGetRecentPrioritizationFees,
			getBalance: mockGetBalance,
			getAccountInfo: mockGetAccountInfo,
			getMultipleAccounts: mockGetMultipleAccounts,
			simulateTransaction: mockSimulateTransaction
		});
		vi.mocked(solRpcProviders.solanaHttpRpc).mockImplementation(mockSolanaHttpRpc);

		originalMapGet = Map.prototype.get;
	});

	afterEach(() => {
		Map.prototype.get = originalMapGet;
	});

	describe('fetchSignatures', () => {
		it('should fetch transactions in multiple batches until limit is reached', async () => {
			const lastSignatureFromFirstBatch = mockSolSignatureResponse();

			mockGetSignaturesForAddress
				.mockReturnValueOnce({
					send: () =>
						Promise.resolve([
							mockSolSignatureResponse(),
							mockSolSignatureResponse(),
							mockSolSignatureResponse(),
							mockSolSignatureWithErrorResponse(),
							lastSignatureFromFirstBatch
						])
				})
				.mockReturnValueOnce({
					send: () => Promise.resolve([mockSolSignatureResponse(), mockSolSignatureResponse()])
				});

			const transactions = await fetchSignatures({
				wallet: address(mockSolAddress),
				network: SolanaNetworks.mainnet,
				limit: 5
			});

			expect(transactions).toHaveLength(5);
			expect(mockGetSignaturesForAddress).toHaveBeenCalledTimes(2);
			// Verify the second call uses the last signature from the first batch for pagination
			expect(mockGetSignaturesForAddress).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({
					before: lastSignatureFromFirstBatch.signature
				})
			);
		});

		it('should stop fetching when no more signatures are available', async () => {
			mockGetSignaturesForAddress
				.mockReturnValueOnce({
					send: () => Promise.resolve([mockSolSignatureResponse(), mockSolSignatureResponse()])
				})
				// Second batch returns empty array
				.mockReturnValueOnce({
					send: () => Promise.resolve([])
				});

			const transactions = await fetchSignatures({
				wallet: address(mockSolAddress),
				network: SolanaNetworks.mainnet,
				limit: 5
			});

			expect(transactions).toHaveLength(2);
			expect(mockGetSignaturesForAddress).toHaveBeenCalledOnce();
		});

		it('should handle empty signatures response', async () => {
			mockGetSignaturesForAddress.mockReturnValue({
				send: () => Promise.resolve([])
			});

			const transactions = await fetchSignatures({
				wallet: address(mockSolAddress),
				network: SolanaNetworks.mainnet,
				limit: Number(WALLET_PAGINATION)
			});

			expect(transactions).toHaveLength(0);
		});

		it('should filter out signatures with errors', async () => {
			mockGetSignaturesForAddress.mockReturnValue({
				send: () =>
					Promise.resolve([mockSolSignatureResponse(), mockSolSignatureWithErrorResponse()])
			});

			const transactions = await fetchSignatures({
				wallet: address(mockSolAddress),
				network: SolanaNetworks.mainnet,
				limit: Number(WALLET_PAGINATION)
			});

			expect(transactions).toHaveLength(1);
		});

		it('should keep paging until it holds limit successful signatures, in order', async () => {
			const [first, second, third, fourth] = mockSolSignatureResponses(4);

			mockGetSignaturesForAddress
				.mockReturnValueOnce({
					send: () =>
						Promise.resolve([
							first,
							mockSolSignatureWithErrorResponse(),
							mockSolSignatureWithErrorResponse()
						])
				})
				.mockReturnValueOnce({
					send: () =>
						Promise.resolve([
							mockSolSignatureWithErrorResponse(),
							second,
							mockSolSignatureWithErrorResponse()
						])
				})
				.mockReturnValueOnce({
					send: () => Promise.resolve([third, fourth, mockSolSignatureWithErrorResponse()])
				});

			const signatures = await fetchSignatures({
				wallet: address(mockSolAddress),
				network: SolanaNetworks.mainnet,
				limit: 3
			});

			expect(signatures).toEqual([first, second, third]);
			expect(mockGetSignaturesForAddress).toHaveBeenCalledTimes(3);
		});

		it('should page on from the last fetched signature even when it errored', async () => {
			const start = mockSolSignature();
			const erroredLast = mockSolSignatureWithErrorResponse();

			mockGetSignaturesForAddress
				.mockReturnValueOnce({
					send: () =>
						Promise.resolve([mockSolSignatureResponse(), mockSolSignatureResponse(), erroredLast])
				})
				.mockReturnValueOnce({
					send: () => Promise.resolve([])
				});

			await fetchSignatures({
				wallet: address(mockSolAddress),
				network: SolanaNetworks.mainnet,
				before: start,
				limit: 3
			});

			expect(mockGetSignaturesForAddress).toHaveBeenCalledTimes(2);
			expect(mockGetSignaturesForAddress).toHaveBeenNthCalledWith(1, address(mockSolAddress), {
				before: start,
				limit: 3
			});
			expect(mockGetSignaturesForAddress).toHaveBeenNthCalledWith(2, address(mockSolAddress), {
				before: erroredLast.signature,
				limit: 3
			});
		});
	});

	describe('fetchTransactionDetailForSignature', () => {
		let mockGetTransaction: MockInstance;

		beforeEach(() => {
			// Nothing kept from an earlier session, and keeping succeeds: each test that cares sets its
			// own answer.
			vi.mocked(getIdbSolTransactionDetail).mockResolvedValue(undefined);
			vi.mocked(setIdbSolTransactionDetail).mockResolvedValue(undefined);

			mockGetTransaction = vi.fn().mockReturnValue({
				send: () => Promise.resolve(mockSolTransactionDetail)
			});

			const mockSolanaHttpRpc = vi.fn().mockReturnValue({
				getTransaction: mockGetTransaction
			});

			vi.mocked(solRpcProviders.solanaHttpRpc).mockImplementation(mockSolanaHttpRpc);
		});

		it('should cache a finalized transaction per network', async () => {
			const signature = mockSolSignatureResponse();

			const first = await fetchTransactionDetailForSignature({
				signature,
				network: SolanaNetworks.mainnet
			});

			expect(first).toEqual({
				...mockSolTransactionDetail,
				confirmationStatus: 'finalized',
				// The id is the signature itself, not the `[object Object]` a stringified signature gave.
				id: signature.signature,
				signature: signature.signature
			});
			expect(mockGetTransaction).toHaveBeenCalledExactlyOnceWith(signature.signature, {
				maxSupportedTransactionVersion: 1,
				encoding: 'jsonParsed'
			});

			const second = await fetchTransactionDetailForSignature({
				signature,
				network: SolanaNetworks.mainnet
			});

			expect(second).toBe(first);
			expect(mockGetTransaction).toHaveBeenCalledOnce();

			await fetchTransactionDetailForSignature({ signature, network: SolanaNetworks.devnet });

			expect(mockGetTransaction).toHaveBeenCalledTimes(2);
		});

		it('should not cache a confirmed transaction', async () => {
			const signature = mockSolSignatureResponse({ confirmationStatus: 'confirmed' });

			const first = await fetchTransactionDetailForSignature({
				signature,
				network: SolanaNetworks.mainnet
			});

			expect(first?.confirmationStatus).toBe('confirmed');

			await fetchTransactionDetailForSignature({ signature, network: SolanaNetworks.mainnet });

			expect(mockGetTransaction).toHaveBeenCalledTimes(2);
		});

		it('should return null when the RPC has no transaction', async () => {
			mockGetTransaction.mockReturnValue({ send: () => Promise.resolve(null) });

			const signature = mockSolSignatureResponse();

			await expect(
				fetchTransactionDetailForSignature({ signature, network: SolanaNetworks.mainnet })
			).resolves.toBeNull();

			await fetchTransactionDetailForSignature({ signature, network: SolanaNetworks.mainnet });

			expect(mockGetTransaction).toHaveBeenCalledTimes(2);
		});

		// The worker and the main thread hold a map each, and neither survives a reload. What the one
		// fetched is therefore read back by the other from IndexedDB rather than fetched again.
		describe('the cache it shares with the other realms', () => {
			it('should return what it kept, without asking the RPC', async () => {
				const signature = mockSolSignatureResponse();

				const stored = {
					...mockSolTransactionDetail,
					version: mockSolTransactionDetail.version,
					confirmationStatus: 'finalized' as const,
					id: signature.signature,
					signature: signature.signature
				};

				vi.mocked(getIdbSolTransactionDetail).mockResolvedValue(stored);

				const transaction = await fetchTransactionDetailForSignature({
					signature,
					network: SolanaNetworks.mainnet
				});

				expect(transaction).toEqual(stored);
				expect(getIdbSolTransactionDetail).toHaveBeenCalledExactlyOnceWith({
					network: SolanaNetworks.mainnet,
					signature
				});
				expect(mockGetTransaction).not.toHaveBeenCalled();
			});

			it('should keep a finalized transaction it fetched', async () => {
				const signature = mockSolSignatureResponse();

				await fetchTransactionDetailForSignature({
					signature,
					network: SolanaNetworks.mainnet
				});

				expect(setIdbSolTransactionDetail).toHaveBeenCalledExactlyOnceWith({
					network: SolanaNetworks.mainnet,
					transaction: expect.objectContaining({
						confirmationStatus: 'finalized',
						signature: signature.signature
					})
				});
			});

			it('should not keep a transaction that is not finalized yet', async () => {
				const signature = mockSolSignatureResponse({ confirmationStatus: 'confirmed' });

				await fetchTransactionDetailForSignature({
					signature,
					network: SolanaNetworks.mainnet
				});

				expect(setIdbSolTransactionDetail).not.toHaveBeenCalled();
			});

			// The cache is worth nothing to the call that filled it, so a browser that refuses to store
			// must not fail the load.
			it('should load the transaction even when it cannot be kept', async () => {
				vi.mocked(setIdbSolTransactionDetail).mockRejectedValue(new Error('Quota exceeded'));

				const signature = mockSolSignatureResponse();

				const transaction = await fetchTransactionDetailForSignature({
					signature,
					network: SolanaNetworks.mainnet
				});

				expect(transaction?.signature).toBe(signature.signature);
			});
		});
	});

	describe('loadTokenAccount', () => {
		let mockGetTokenAccountsByOwner: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			mockGetTokenAccountsByOwner = vi.fn().mockReturnValue({
				send: () =>
					Promise.resolve({
						value: [
							{
								pubkey: mockSplAddress,
								account: {
									data: {
										parsed: {
											info: {
												tokenAmount: {
													amount: '123'
												}
											}
										}
									}
								}
							}
						]
					})
			});

			const mockSolanaHttpRpc = vi.fn().mockReturnValue({
				getTokenAccountsByOwner: mockGetTokenAccountsByOwner
			});

			vi.mocked(solRpcProviders.solanaHttpRpc).mockImplementation(mockSolanaHttpRpc);
		});

		it('should load token account successfully', async () => {
			const account = await loadTokenAccount({
				address: mockSolAddress,
				network: SolanaNetworks.devnet,
				tokenAddress: DEVNET_EURC_TOKEN.address
			});

			expect(account).toEqual(mockSplAddress);
			expect(mockGetTokenAccountsByOwner).toHaveBeenCalledOnce();
		});

		it('should return undefined if no token account exists', async () => {
			mockGetTokenAccountsByOwner.mockReturnValueOnce({
				send: () => Promise.resolve({ value: [] })
			});

			const account = await loadTokenAccount({
				address: mockSolAddress,
				network: SolanaNetworks.mainnet,
				tokenAddress: DEVNET_EURC_TOKEN.address
			});

			expect(account).toBeUndefined();
		});

		it('should throw an error if RPC call fails', async () => {
			mockGetTokenAccountsByOwner.mockReturnValueOnce({
				send: () => Promise.reject(mockError)
			});

			await expect(
				loadTokenAccount({
					address: mockSolAddress,
					network: SolanaNetworks.mainnet,
					tokenAddress: DEVNET_EURC_TOKEN.address
				})
			).rejects.toThrow(mockError);
		});

		it('should throw an error when address is empty', async () => {
			await expect(
				loadTokenAccount({
					address: '',
					network: SolanaNetworks.mainnet,
					tokenAddress: DEVNET_EURC_TOKEN.address
				})
			).rejects.toThrow();
		});

		it('should throw an error when token address is empty', async () => {
			await expect(
				loadTokenAccount({
					address: mockSolAddress,
					network: SolanaNetworks.mainnet,
					tokenAddress: ''
				})
			).rejects.toThrow();
		});
	});

	describe('getMultipleAccountsInfoWithContext', () => {
		it('should return the accounts with the slot the node read them at', async () => {
			await expect(
				getMultipleAccountsInfoWithContext({
					addresses: mockAddresses,
					network: SolanaNetworks.mainnet
				})
			).resolves.toEqual({ slot: 100n, value: [mockOwnerInfo.value, null] });

			expect(mockGetMultipleAccounts).toHaveBeenCalledExactlyOnceWith(mockAddresses, {
				encoding: 'jsonParsed'
			});
		});
	});

	describe('getMultipleAccountsInfo', () => {
		it('should return the accounts alone', async () => {
			await expect(
				getMultipleAccountsInfo({ addresses: mockAddresses, network: SolanaNetworks.mainnet })
			).resolves.toEqual([mockOwnerInfo.value, null]);
		});
	});

	describe('simulateTransactionAccounts', () => {
		const simulate = (
			options: { replaceRecentBlockhash?: boolean; minContextSlot?: bigint } = {}
		) =>
			simulateTransactionAccounts({
				base64EncodedTransactionMessage: 'mockBase64Transaction',
				addresses: [mockSolAddress],
				network: SolanaNetworks.mainnet,
				...options
			});

		it('should replace the blockhash and set no slot by default, as the WalletConnect review needs', async () => {
			await simulate();

			expect(mockSimulateTransaction).toHaveBeenCalledExactlyOnceWith('mockBase64Transaction', {
				encoding: 'base64',
				innerInstructions: true,
				replaceRecentBlockhash: true,
				accounts: { encoding: 'jsonParsed', addresses: [mockSolAddress] }
			});
		});

		it('should keep the blockhash and ask for no earlier slot when told to', async () => {
			await simulate({ replaceRecentBlockhash: false, minContextSlot: 100n });

			expect(mockSimulateTransaction).toHaveBeenCalledExactlyOnceWith(
				'mockBase64Transaction',
				expect.objectContaining({ replaceRecentBlockhash: false, minContextSlot: 100n })
			);
		});

		it('should return the slot the run used', async () => {
			await expect(simulate()).resolves.toEqual({
				err: null,
				accounts: [null],
				innerInstructions: [],
				fee: undefined,
				slot: 101n
			});
		});
	});

	describe('the source-transaction reads', () => {
		const signature = mockSolSignature();
		const blockhash = 'HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN';

		const confirmedStatus: NonNullable<SolanaSignatureStatus> = {
			confirmationStatus: 'confirmed',
			confirmations: 3n,
			err: null,
			slot: 100n,
			status: { Ok: null }
		};

		// The node's answers, typed as the kit types them, so that a change of shape fails here.
		const statusesAnswer = ({
			slot = 100n,
			value
		}: {
			slot?: bigint;
			value: readonly SolanaSignatureStatus[];
		}) => ({
			send: (): Promise<SolanaRpcResponse<readonly SolanaSignatureStatus[]>> =>
				Promise.resolve({ context: { slot }, value })
		});

		const validityAnswer = ({ slot = 100n, value }: { slot?: bigint; value: boolean }) => ({
			send: (): Promise<SolanaRpcResponse<boolean>> => Promise.resolve({ context: { slot }, value })
		});

		let mockGetSignatureStatuses: Mock;
		let mockIsBlockhashValid: Mock;

		beforeEach(() => {
			mockGetSignatureStatuses = vi
				.fn()
				.mockReturnValue(statusesAnswer({ value: [confirmedStatus] }));
			mockIsBlockhashValid = vi.fn().mockReturnValue(validityAnswer({ value: false }));

			// A partial mock: only the two reads under test are stubbed.
			vi.mocked(solRpcProviders.solanaHttpRpc, { partial: true }).mockReturnValue({
				getSignatureStatuses: mockGetSignatureStatuses,
				isBlockhashValid: mockIsBlockhashValid
			});
		});

		describe('getSignatureStatus', () => {
			it('should return the status of the signature with the slot it was read at, searching the history', async () => {
				await expect(
					getSignatureStatus({ signature, network: SolanaNetworks.mainnet })
				).resolves.toEqual({ slot: 100n, status: confirmedStatus });

				expect(solRpcProviders.solanaHttpRpc).toHaveBeenCalledExactlyOnceWith(
					SolanaNetworks.mainnet
				);
				expect(mockGetSignatureStatuses).toHaveBeenCalledExactlyOnceWith([signature], {
					searchTransactionHistory: true
				});
			});

			it('should return null for a signature the node does not know', async () => {
				mockGetSignatureStatuses.mockReturnValue(statusesAnswer({ value: [null] }));

				await expect(
					getSignatureStatus({ signature, network: SolanaNetworks.mainnet })
				).resolves.toEqual({ slot: 100n, status: null });
			});

			it('should return null when the node answers with no entry at all', async () => {
				mockGetSignatureStatuses.mockReturnValue(statusesAnswer({ value: [] }));

				await expect(
					getSignatureStatus({ signature, network: SolanaNetworks.mainnet })
				).resolves.toEqual({ slot: 100n, status: null });
			});

			it('should refuse a string that is not a signature, without asking the node', async () => {
				await expect(
					getSignatureStatus({ signature: 'not-a-signature', network: SolanaNetworks.mainnet })
				).rejects.toThrow();

				expect(mockGetSignatureStatuses).not.toHaveBeenCalled();
			});
		});

		describe('isBlockhashValid', () => {
			it('should return whether the blockhash is valid as of the confirmed slot, with that slot', async () => {
				await expect(
					isBlockhashValid({ blockhash, network: SolanaNetworks.mainnet })
				).resolves.toEqual({ slot: 100n, valid: false });

				expect(solRpcProviders.solanaHttpRpc).toHaveBeenCalledExactlyOnceWith(
					SolanaNetworks.mainnet
				);
				expect(mockIsBlockhashValid).toHaveBeenCalledExactlyOnceWith(blockhash, {
					commitment: 'confirmed'
				});
			});

			it('should return true for a blockhash still valid', async () => {
				mockIsBlockhashValid.mockReturnValue(validityAnswer({ slot: 101n, value: true }));

				await expect(
					isBlockhashValid({ blockhash, network: SolanaNetworks.mainnet })
				).resolves.toEqual({ slot: 101n, valid: true });
			});

			it('should ask for no earlier slot than the one given', async () => {
				await isBlockhashValid({ blockhash, network: SolanaNetworks.mainnet, minContextSlot: 90n });

				expect(mockIsBlockhashValid).toHaveBeenCalledExactlyOnceWith(blockhash, {
					commitment: 'confirmed',
					minContextSlot: 90n
				});
			});

			it('should read at the given commitment', async () => {
				await isBlockhashValid({
					blockhash,
					network: SolanaNetworks.mainnet,
					minContextSlot: 90n,
					commitment: 'finalized'
				});

				expect(mockIsBlockhashValid).toHaveBeenCalledExactlyOnceWith(blockhash, {
					commitment: 'finalized',
					minContextSlot: 90n
				});
			});

			it('should refuse a string that is not a blockhash, without asking the node', async () => {
				await expect(
					isBlockhashValid({ blockhash: 'not-a-blockhash', network: SolanaNetworks.mainnet })
				).rejects.toThrow();

				expect(mockIsBlockhashValid).not.toHaveBeenCalled();
			});
		});
	});

	describe('getSolCreateAccountFee', () => {
		it('should get the fee to create a new account', async () => {
			const fee = await getSolCreateAccountFee(SolanaNetworks.mainnet);

			expect(fee).toEqual(mockCreateAccountFee);
			expect(mockGetMinimumBalanceForRentExemption).toHaveBeenCalledWith(ATA_SIZE);
		});

		it('should throw error when RPC call fails', async () => {
			mockGetMinimumBalanceForRentExemption.mockReturnValueOnce({
				send: () => Promise.reject(mockError)
			});

			await expect(getSolCreateAccountFee(SolanaNetworks.mainnet)).rejects.toThrow(mockError);
		});
	});

	describe('getSolBalance', () => {
		it('should read the lamports the address holds', async () => {
			await expect(
				getSolBalance({ address: mockSolAddress, network: SolanaNetworks.mainnet })
			).resolves.toBe(mockBalance);
			expect(solRpcProviders.solanaHttpRpc).toHaveBeenCalledExactlyOnceWith(SolanaNetworks.mainnet);
			expect(mockGetBalance).toHaveBeenCalledExactlyOnceWith(address(mockSolAddress));
		});

		it('should read no earlier than the given slot', async () => {
			await expect(
				getSolBalance({
					address: mockSolAddress,
					network: SolanaNetworks.mainnet,
					minContextSlot: 345_000_000n
				})
			).resolves.toBe(mockBalance);
			expect(mockGetBalance).toHaveBeenCalledExactlyOnceWith(address(mockSolAddress), {
				minContextSlot: 345_000_000n
			});
		});

		it('should read at the given commitment', async () => {
			await expect(
				getSolBalance({
					address: mockSolAddress,
					network: SolanaNetworks.mainnet,
					minContextSlot: 345_000_000n,
					commitment: 'finalized'
				})
			).resolves.toBe(mockBalance);
			expect(mockGetBalance).toHaveBeenCalledExactlyOnceWith(address(mockSolAddress), {
				commitment: 'finalized',
				minContextSlot: 345_000_000n
			});
		});

		it('should throw error when RPC call fails', async () => {
			mockGetBalance.mockReturnValueOnce({
				send: () => Promise.reject(mockError)
			});

			await expect(
				getSolBalance({ address: mockSolAddress, network: SolanaNetworks.mainnet })
			).rejects.toThrow(mockError);
		});
	});

	describe('estimatePriorityFee', () => {
		it('should estimate the recent max priority fee', async () => {
			const fee = await estimatePriorityFee({ network: SolanaNetworks.mainnet });

			expect(fee).toEqual(mockPriorityFee);
			expect(mockGetRecentPrioritizationFees).toHaveBeenCalledWith(undefined);
		});

		it('should estimate the recent max priority fee if addresses are passed too', async () => {
			const fee = await estimatePriorityFee({
				network: SolanaNetworks.mainnet,
				addresses: mockAddresses
			});

			expect(fee).toEqual(mockPriorityFee);
			expect(mockGetRecentPrioritizationFees).toHaveBeenCalledWith(mockAddresses);
		});

		it('should handle gracefully when addresses are empty', async () => {
			const fee = await estimatePriorityFee({
				network: SolanaNetworks.mainnet,
				addresses: []
			});

			expect(fee).toEqual(mockPriorityFee);
			expect(mockGetRecentPrioritizationFees).toHaveBeenCalledWith([]);
		});

		it('should handle gracefully the return of an empty array of fees', async () => {
			mockGetRecentPrioritizationFees.mockReturnValueOnce({
				send: () => Promise.resolve([])
			});

			const fee = await estimatePriorityFee({ network: SolanaNetworks.mainnet });

			expect(fee).toEqual(ZERO);
			expect(mockGetRecentPrioritizationFees).toHaveBeenCalledOnce();
		});

		it('should throw error when RPC call fails', async () => {
			mockGetRecentPrioritizationFees.mockReturnValueOnce({
				send: () => Promise.reject(mockError)
			});

			await expect(estimatePriorityFee({ network: SolanaNetworks.mainnet })).rejects.toThrow(
				mockError
			);
		});
	});

	describe('getAccountInfo', () => {
		// We need to use mock addresses different from the ones used in other tests
		// That is because the cache is based on address and network for all of them
		const mockAddress1 = BONK_TOKEN.address;
		const mockAddress2 = TRUMP_TOKEN.address;
		const mockAddress3 = PENGU_TOKEN.address;
		const mockAddress4 = GMEX_TOKEN.address;
		const mockAddress5 = GOOGLX_TOKEN.address;

		beforeEach(() => {
			mockAccountInfo = mockTokenAccountInfo;
		});

		it('should get account info successfully', async () => {
			const info = await getAccountInfo({
				address: mockAddress1,
				network: SolanaNetworks.mainnet
			});

			expect(info).toEqual(mockAccountInfo);
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockAddress1, { encoding: 'jsonParsed' });
		});

		it('should cache account info by address and network', async () => {
			vi.clearAllMocks();

			const firstCall = await getAccountInfo({
				address: mockAddress2,
				network: SolanaNetworks.mainnet
			});

			expect(firstCall).toEqual(mockAccountInfo);

			const secondCall = await getAccountInfo({
				address: mockAddress2,
				network: SolanaNetworks.mainnet
			});

			expect(secondCall).toEqual(firstCall);
			expect(mockGetAccountInfo).toHaveBeenCalledOnce();

			const thirdCall = await getAccountInfo({
				address: mockAddress2,
				network: SolanaNetworks.devnet
			});

			expect(thirdCall).toEqual(mockAccountInfo);
			expect(mockGetAccountInfo).toHaveBeenCalledTimes(2);
			expect(mockGetAccountInfo).toHaveBeenNthCalledWith(2, mockAddress2, {
				encoding: 'jsonParsed'
			});
		});

		it('should throw error when RPC call fails', async () => {
			mockGetAccountInfo.mockReturnValueOnce({ send: () => Promise.reject(mockError) });

			await expect(
				getAccountInfo({
					address: mockAddress3,
					network: SolanaNetworks.mainnet
				})
			).rejects.toThrow(mockError);
		});

		it('should not throw error when RPC call fails but the info was already cached', async () => {
			const firstCall = await getAccountInfo({
				address: mockAddress4,
				network: SolanaNetworks.mainnet
			});

			expect(firstCall).toEqual(mockAccountInfo);

			mockGetAccountInfo.mockReturnValueOnce({ send: () => Promise.reject(mockError) });

			const secondCall = await getAccountInfo({
				address: mockAddress4,
				network: SolanaNetworks.mainnet
			});

			expect(secondCall).toEqual(firstCall);
			expect(mockGetAccountInfo).toHaveBeenCalledOnce();
		});

		it('should re-cache account if the cache is nullish', async () => {
			vi.clearAllMocks();

			mockAccountInfo = { value: null };

			const firstCall = await getAccountInfo({
				address: mockAddress5,
				network: SolanaNetworks.mainnet
			});

			expect(firstCall).toEqual(mockAccountInfo);
			expect(mockGetAccountInfo).toHaveBeenCalledExactlyOnceWith(mockAddress5, {
				encoding: 'jsonParsed'
			});

			mockAccountInfo = mockTokenAccountInfo;

			const secondCall = await getAccountInfo({
				address: mockAddress5,
				network: SolanaNetworks.mainnet
			});

			expect(secondCall).toEqual(mockAccountInfo);
			expect(mockGetAccountInfo).toHaveBeenCalledTimes(2);
			expect(mockGetAccountInfo).toHaveBeenNthCalledWith(1, mockAddress5, {
				encoding: 'jsonParsed'
			});
			expect(mockGetAccountInfo).toHaveBeenNthCalledWith(2, mockAddress5, {
				encoding: 'jsonParsed'
			});

			const thirdCall = await getAccountInfo({
				address: mockAddress5,
				network: SolanaNetworks.mainnet
			});

			expect(thirdCall).toEqual(mockAccountInfo);
			expect(mockGetAccountInfo).toHaveBeenCalledTimes(2);
			expect(mockGetAccountInfo).toHaveBeenNthCalledWith(1, mockAddress5, {
				encoding: 'jsonParsed'
			});
			expect(mockGetAccountInfo).toHaveBeenNthCalledWith(2, mockAddress5, {
				encoding: 'jsonParsed'
			});
		});
	});

	describe('getTokenInfo', () => {
		beforeEach(() => {
			mockAccountInfo = mockTokenAccountInfo;

			vi.spyOn(Map.prototype, 'get').mockReturnValue(undefined);
		});

		it('should get token info successfully', async () => {
			const info = await getTokenInfo({
				address: mockSplAddress,
				network: SolanaNetworks.mainnet
			});

			expect(info).toEqual({
				owner: TOKEN_PROGRAM_ADDRESS,
				decimals: 6,
				mintAuthority: mockSolAddress3,
				freezeAuthority: mockSolAddress4
			});
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockSplAddress, { encoding: 'jsonParsed' });
		});

		it('should throw error when RPC call fails', async () => {
			mockGetAccountInfo.mockReturnValueOnce({ send: () => Promise.reject(mockError) });

			await expect(
				getTokenInfo({
					address: mockSplAddress,
					network: SolanaNetworks.mainnet
				})
			).rejects.toThrow(mockError);
		});

		it('should handle correctly when info are not complete', async () => {
			mockGetAccountInfo.mockReturnValueOnce({
				send: () => Promise.resolve({})
			});

			await expect(
				getTokenInfo({ address: mockSplAddress, network: SolanaNetworks.mainnet })
			).resolves.toEqual({ owner: undefined, decimals: 0 });

			mockGetAccountInfo.mockReturnValueOnce({
				send: () => Promise.resolve({ value: {} })
			});

			await expect(
				getTokenInfo({ address: mockSplAddress, network: SolanaNetworks.mainnet })
			).resolves.toEqual({ owner: undefined, decimals: 0 });

			mockGetAccountInfo.mockReturnValueOnce({
				send: () => Promise.resolve({ value: { data: {} } })
			});

			await expect(
				getTokenInfo({ address: mockSplAddress, network: SolanaNetworks.mainnet })
			).resolves.toEqual({ owner: undefined, decimals: 0 });

			mockGetAccountInfo.mockReturnValueOnce({
				send: () => Promise.resolve({ value: { data: { parsed: {} } } })
			});

			await expect(
				getTokenInfo({ address: mockSplAddress, network: SolanaNetworks.mainnet })
			).resolves.toEqual({ owner: undefined, decimals: 0 });
		});

		it('should handle correctly missing info fields', async () => {
			mockAccountInfo = {
				value: {
					owner: TOKEN_PROGRAM_ADDRESS,
					data: {
						parsed: {
							info: {
								decimals: 8
							}
						}
					}
				}
			};

			const info = await getTokenInfo({
				address: mockSplAddress,
				network: SolanaNetworks.mainnet
			});

			expect(info).toEqual({
				owner: TOKEN_PROGRAM_ADDRESS,
				decimals: 8
			});
		});

		describe('with extensions', () => {
			const {
				value: {
					owner,
					data: {
						parsed: {
							info: { decimals, mintAuthority, freezeAuthority, extensions }
						}
					}
				}
			} = mockTokenAccountInfoWithExtensions;

			beforeEach(() => {
				mockAccountInfo = mockTokenAccountInfoWithExtensions;

				vi.spyOn(Map.prototype, 'get').mockReturnValue(undefined);
			});

			it('should parse the metadata extensions if present', async () => {
				const info = await getTokenInfo({
					address: mockSplAddress,
					network: SolanaNetworks.mainnet
				});

				expect(info).toEqual({
					owner,
					decimals,
					mintAuthority,
					freezeAuthority,
					symbol: extensions.find((ext) => ext.extension === 'tokenMetadata')?.state.symbol,
					name: extensions.find((ext) => ext.extension === 'tokenMetadata')?.state.name
				});
				expect(mockGetAccountInfo).toHaveBeenCalledWith(mockSplAddress, { encoding: 'jsonParsed' });
			});

			it('should not raise if the token metadata extension is missing', async () => {
				const mockAccountInfoModified = { ...mockTokenAccountInfoWithExtensions };

				mockAccountInfoModified.value.data.parsed.info.extensions = [
					...mockAccountInfoModified.value.data.parsed.info.extensions.filter(
						(ext) => ext.extension !== 'tokenMetadata'
					)
				];

				const info = await getTokenInfo({
					address: mockSplAddress,
					network: SolanaNetworks.mainnet
				});

				expect(info).toEqual({
					owner,
					decimals,
					mintAuthority,
					freezeAuthority
				});
				expect(mockGetAccountInfo).toHaveBeenCalledWith(mockSplAddress, { encoding: 'jsonParsed' });
			});
		});
	});

	describe('getAccountOwner', () => {
		beforeEach(() => {
			mockAccountInfo = mockAtaInfo;

			vi.spyOn(Map.prototype, 'get').mockReturnValue(undefined);
		});

		it('should get token owner successfully', async () => {
			const owner = await getAccountOwner({
				address: mockAtaAddress,
				network: SolanaNetworks.mainnet
			});

			expect(owner).toEqual(mockSolAddress);
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockAtaAddress, { encoding: 'jsonParsed' });
		});

		it('should throw error when RPC call fails', async () => {
			mockGetAccountInfo.mockReturnValueOnce({ send: () => Promise.reject(mockError) });

			await expect(
				getAccountOwner({
					address: mockSplAddress,
					network: SolanaNetworks.mainnet
				})
			).rejects.toThrow(mockError);
		});

		it('should return undefined when owner is not found', async () => {
			mockGetAccountInfo.mockReturnValueOnce({
				send: () => Promise.resolve({})
			});

			const owner = await getAccountOwner({
				address: mockSplAddress,
				network: SolanaNetworks.mainnet
			});

			expect(owner).toBeUndefined();
		});
	});

	describe('checkIfAccountExists', () => {
		beforeEach(() => {
			vi.spyOn(Map.prototype, 'get').mockReturnValue(undefined);
		});

		it('should return true if the ATA address has info data', async () => {
			mockAccountInfo = mockAtaInfo;

			const result = await checkIfAccountExists({
				address: mockAtaAddress,
				network: SolanaNetworks.mainnet
			});

			expect(result).toBeTruthy();
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockAtaAddress, { encoding: 'jsonParsed' });
		});

		it('should return true if it is a non-ATA address', async () => {
			mockAccountInfo = mockOwnerInfo;

			const result = await checkIfAccountExists({
				address: mockSolAddress,
				network: SolanaNetworks.mainnet
			});

			expect(result).toBeTruthy();
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockSolAddress, { encoding: 'jsonParsed' });
		});

		it('should return false if the ATA address has no info data', async () => {
			mockAccountInfo = {};

			const result = await checkIfAccountExists({
				address: mockAtaAddress,
				network: SolanaNetworks.mainnet
			});

			expect(result).toBeFalsy();
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockAtaAddress, { encoding: 'jsonParsed' });
		});

		it('should return false if the ATA address if the info data are nullish', async () => {
			mockAccountInfo = { value: null };

			const result = await checkIfAccountExists({
				address: mockAtaAddress,
				network: SolanaNetworks.mainnet
			});

			expect(result).toBeFalsy();
			expect(mockGetAccountInfo).toHaveBeenCalledWith(mockAtaAddress, { encoding: 'jsonParsed' });
		});

		it('should throw error when RPC call fails', async () => {
			mockGetAccountInfo.mockReturnValueOnce({ send: () => Promise.reject(mockError) });

			await expect(
				checkIfAccountExists({
					address: mockSplAddress,
					network: SolanaNetworks.mainnet
				})
			).rejects.toThrow(mockError);
		});
	});

	describe('getAccountData', () => {
		beforeEach(() => {
			mockGetAccountInfo.mockReturnValue({
				send: () => Promise.resolve({ value: { data: ['AQID', 'base64'] } })
			});
		});

		it('should return the raw bytes of the account', async () => {
			await expect(
				getAccountData({ address: mockSolAddress, network: SolanaNetworks.mainnet })
			).resolves.toStrictEqual(new Uint8Array([1, 2, 3]));

			expect(mockGetAccountInfo).toHaveBeenCalledExactlyOnceWith(mockSolAddress, {
				encoding: 'base64'
			});
		});

		it('should fetch only the slice asked for', async () => {
			await getAccountData({
				address: mockSolAddress,
				network: SolanaNetworks.mainnet,
				dataSlice: { offset: 0, length: 3 }
			});

			expect(mockGetAccountInfo).toHaveBeenCalledExactlyOnceWith(mockSolAddress, {
				encoding: 'base64',
				dataSlice: { offset: 0, length: 3 }
			});
		});

		it('should return undefined for an account that does not exist', async () => {
			mockGetAccountInfo.mockReturnValueOnce({ send: () => Promise.resolve({ value: null }) });

			await expect(
				getAccountData({ address: mockSolAddress, network: SolanaNetworks.mainnet })
			).resolves.toBeUndefined();
		});
	});
});
