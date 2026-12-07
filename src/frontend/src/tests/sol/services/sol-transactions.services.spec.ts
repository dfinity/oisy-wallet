import { USDC_DECIMALS, USDC_TOKEN } from '$env/tokens/tokens-spl/tokens.usdc.env';
import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { SOLANA_TOKEN_ID } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import * as solanaApi from '$sol/api/solana.api';
import { SOLANA_MAX_MULTIPLE_ACCOUNTS } from '$sol/constants/sol.constants';
import {
	fetchSolTransactionsForSignature,
	loadSolTransactionMints,
	waitForSolTransactionMints
} from '$sol/services/sol-transactions.services';
import * as splScaledUiAmountServices from '$sol/services/spl-scaled-ui-amount.services';
import * as splTokenMetadataServices from '$sol/services/spl-token-metadata.services';
import { solTransactionsStore } from '$sol/stores/sol-transactions.store';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import type { SolanaNetworkType } from '$sol/types/network';
import {
	SolTransactionReadError,
	type SolRpcTransaction,
	type SolSignature
} from '$sol/types/sol-transaction';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockSolSignatureResponse } from '$tests/mocks/sol-signatures.mock';
import {
	createMockSolTransferToOwnAccountDetail,
	mockSolTransactionDetail
} from '$tests/mocks/sol-transactions.mock';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { runResolvedPromises } from '$tests/utils/timers.test-utils';
import { lamports } from '@solana/kit';
import type { MockInstance } from 'vitest';

vi.mock('$env/user-transactions.env', () => ({
	USER_TRANSACTIONS_LOAD_FROM_BACKEND_ENABLED: true
}));

vi.mock('$sol/services/sol-user-transactions.services', () => ({
	saveSolFinalizedTransactions: vi.fn().mockResolvedValue({ success: true })
}));

vi.mock(import('$sol/api/solana.api'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		getAccountOwner: vi.fn()
	};
});

describe('sol-transactions.services', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		solTransactionsStore.reset(SOLANA_TOKEN_ID);

		mockAuthStore();
	});

	describe('fetchSolTransactionsForSignature', () => {
		const network: SolanaNetworkType = 'mainnet';

		const mockSignature: SolSignature = {
			...mockSolSignatureResponse(),
			signature: mockSolTransactionDetail.signature
		};

		const mockParams = {
			identity: mockIdentity,
			signature: mockSignature,
			network,
			address: mockSolAddress
		};

		// A minimal executed transfer: the user pays the fee and sends lamports to the recipient.
		const detailWith = ({
			instructions = [
				{
					program: 'system',
					programId: '11111111111111111111111111111111',
					parsed: {
						type: 'transfer',
						info: { source: mockSolAddress, destination: mockSolAddress2, lamports: 1_000_000 }
					}
				}
			],
			accountKeys = [
				{ pubkey: mockSolAddress, signer: true, writable: true, source: 'transaction' },
				{ pubkey: mockSolAddress2, signer: false, writable: true, source: 'transaction' }
			],
			fee = 5000n,
			preBalances = [10_000_000n, ZERO],
			postBalances = [8_995_000n, 1_000_000n],
			innerInstructions = [],
			preTokenBalances = [],
			postTokenBalances = []
		}: {
			instructions?: unknown[];
			accountKeys?: unknown[];
			fee?: bigint;
			preBalances?: bigint[];
			postBalances?: bigint[];
			innerInstructions?: unknown[];
			preTokenBalances?: unknown[];
			postTokenBalances?: unknown[];
		} = {}): SolRpcTransaction =>
			({
				...mockSolTransactionDetail,
				transaction: {
					...mockSolTransactionDetail.transaction,
					message: {
						...mockSolTransactionDetail.transaction.message,
						instructions,
						accountKeys
					}
				},
				meta: {
					...mockSolTransactionDetail.meta,
					fee: lamports(fee),
					preBalances: preBalances.map((balance) => lamports(balance)),
					postBalances: postBalances.map((balance) => lamports(balance)),
					innerInstructions,
					preTokenBalances,
					postTokenBalances
				}
			}) as SolRpcTransaction;

		let spyFetchTransactionDetailForSignature: MockInstance;
		let spyGetAccountOwner: MockInstance;

		beforeEach(() => {
			spyFetchTransactionDetailForSignature = vi.spyOn(
				solanaApi,
				'fetchTransactionDetailForSignature'
			);
			spyFetchTransactionDetailForSignature.mockResolvedValue(detailWith());

			spyGetAccountOwner = vi.spyOn(solanaApi, 'getAccountOwner').mockResolvedValue(undefined);
		});

		it('should return an empty array if transaction detail is nullish', async () => {
			spyFetchTransactionDetailForSignature.mockResolvedValueOnce(null);

			await expect(fetchSolTransactionsForSignature(mockParams)).resolves.toEqual([]);
		});

		describe('failures', () => {
			// Only a failure to read what the RPC returned fails again however often it is retried, so
			// only that one is told apart.
			it('should throw a read error, with the cause, when it cannot read what the RPC returned', async () => {
				spyFetchTransactionDetailForSignature.mockResolvedValueOnce(
					detailWith({ accountKeys: [null] })
				);

				const result = fetchSolTransactionsForSignature(mockParams);

				await expect(result).rejects.toBeInstanceOf(SolTransactionReadError);
				await expect(result).rejects.toHaveProperty('cause', expect.any(TypeError));
			});

			it('should let a failed fetch through unchanged', async () => {
				const err = new Error('Failed to fetch');

				spyFetchTransactionDetailForSignature.mockRejectedValueOnce(err);

				await expect(fetchSolTransactionsForSignature(mockParams)).rejects.toBe(err);
			});

			it('should let a failed lookup of the counterparty owner through unchanged', async () => {
				const err = new Error('Failed to fetch');

				spyGetAccountOwner.mockRejectedValueOnce(err);

				await expect(fetchSolTransactionsForSignature(mockParams)).rejects.toBe(err);

				expect(spyGetAccountOwner).toHaveBeenCalledExactlyOnceWith({
					address: mockSolAddress2,
					network
				});
			});
		});

		it('should return a single record per signature', async () => {
			const result = await fetchSolTransactionsForSignature(mockParams);

			expect(result).toHaveLength(1);
			expect(result[0].id).toBe(mockSignature.signature);
			expect(result[0].signature).toBe(mockSignature.signature);
		});

		it('should describe a send with its counterparty and net value', async () => {
			const [record] = await fetchSolTransactionsForSignature(mockParams);

			expect(record.type).toBe('send');
			expect(record.from).toBe(mockSolAddress);
			expect(record.to).toBe(mockSolAddress2);
			// The fee is the fee: the value is what was sent, not what left the wallet in total.
			expect(record.value).toBe(1_000_000n);
			expect(record.fee).toBe(5000n);
		});

		it('should describe a receive from the sender', async () => {
			spyFetchTransactionDetailForSignature.mockResolvedValueOnce(
				detailWith({
					instructions: [
						{
							program: 'system',
							programId: '11111111111111111111111111111111',
							parsed: {
								type: 'transfer',
								info: { source: mockSolAddress2, destination: mockSolAddress, lamports: 1_000_000 }
							}
						}
					],
					accountKeys: [
						{ pubkey: mockSolAddress2, signer: true, writable: true, source: 'transaction' },
						{ pubkey: mockSolAddress, signer: false, writable: true, source: 'transaction' }
					],
					preBalances: [10_000_000n, ZERO],
					postBalances: [8_995_000n, 1_000_000n]
				})
			);

			const [record] = await fetchSolTransactionsForSignature(mockParams);

			expect(record.type).toBe('receive');
			expect(record.from).toBe(mockSolAddress2);
			expect(record.to).toBe(mockSolAddress);
			expect(record.value).toBe(1_000_000n);
			// Somebody else paid the fee, so none is charged to this record.
			expect(record.fee).toBe(ZERO);
		});

		it('should carry the summary, the net changes and the instruction list for the modal', async () => {
			const [record] = await fetchSolTransactionsForSignature(mockParams);

			expect(record.summary?.kind).toBe('send');
			expect(record.summary?.counterparty).toBe(mockSolAddress2);
			expect(record.netChanges).toStrictEqual([{ delta: -1_000_000n }]);
			expect(record.instructions).toHaveLength(1);
			expect(record.instructions?.[0].kind).toBe('send');
		});

		// The lamports were threaded through this path and the token balances were not, so every
		// close in the activity list held an unknown amount and read as an unwrap of it.
		it('should read what a closed account held from the pre-token balances', async () => {
			spyFetchTransactionDetailForSignature.mockResolvedValueOnce(
				detailWith({
					instructions: [
						{
							program: 'spl-token',
							programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
							parsed: {
								type: 'closeAccount',
								info: {
									account: mockAtaAddress,
									destination: mockSolAddress,
									owner: mockSolAddress
								}
							}
						}
					],
					accountKeys: [
						{ pubkey: mockSolAddress, signer: true, writable: true, source: 'transaction' },
						{ pubkey: mockAtaAddress, signer: false, writable: true, source: 'transaction' }
					],
					preBalances: [10_000_000n, 2_039_280n],
					postBalances: [12_034_280n, ZERO],
					preTokenBalances: [
						{
							accountIndex: 1,
							mint: WSOL_TOKEN.address,
							owner: mockSolAddress,
							uiTokenAmount: { amount: '0', decimals: 9 }
						}
					]
				})
			);

			const [record] = await fetchSolTransactionsForSignature(mockParams);

			const close = record.instructions?.find(({ kind }) => kind === 'closeTokenAccount');

			expect(close?.wrapped).toBe(ZERO);
		});

		// An unchecked transfer states no decimals, and one to another account of the user's own moves
		// nothing on balance: only the token balances around it say how its amount is scaled.
		it('should scale an unchecked transfer to another account of the user by its token balances', async () => {
			spyFetchTransactionDetailForSignature.mockResolvedValueOnce(
				createMockSolTransferToOwnAccountDetail({
					mint: USDC_TOKEN.address,
					decimals: USDC_DECIMALS,
					amount: 1_000_000_000n
				})
			);
			// Naming and scaling the record's mints asks the network, and neither changes the decimals
			// the amount is stated in.
			vi.spyOn(splTokenMetadataServices, 'loadSplTokenMetadata').mockResolvedValueOnce(undefined);
			vi.spyOn(splScaledUiAmountServices, 'loadSplScaledUiAmounts').mockResolvedValueOnce(
				undefined
			);

			const [record] = await fetchSolTransactionsForSignature(mockParams);

			expect(record.summary).toStrictEqual({
				kind: 'self',
				spent: {
					delta: -1_000_000_000n,
					tokenAddress: USDC_TOKEN.address,
					decimals: USDC_DECIMALS
				},
				counterparty: mockAtaAddress2
			});
			expect(record.instructions).toMatchObject([
				{ kind: 'send', own: true, decimals: USDC_DECIMALS }
			]);
		});

		it('should return nothing for a transaction the user has no part in', async () => {
			spyFetchTransactionDetailForSignature.mockResolvedValueOnce(
				detailWith({
					instructions: [
						{
							program: 'system',
							programId: '11111111111111111111111111111111',
							parsed: {
								type: 'transfer',
								info: { source: mockSolAddress2, destination: mockSolAddress3, lamports: 7 }
							}
						}
					],
					accountKeys: [
						{ pubkey: mockSolAddress2, signer: true, writable: true, source: 'transaction' },
						{ pubkey: mockSolAddress3, signer: false, writable: true, source: 'transaction' }
					],
					preBalances: [10_000n, ZERO],
					postBalances: [ZERO, 10_000n]
				})
			);

			await expect(fetchSolTransactionsForSignature(mockParams)).resolves.toEqual([]);
		});

		// An approval reduces to kind other: naming the wallet as its own recipient would fabricate
		// a transfer to self that never happened.
		it('should leave the recipient empty for a transaction that is neither send nor receive', async () => {
			spyFetchTransactionDetailForSignature.mockResolvedValueOnce(
				detailWith({
					instructions: [
						{
							program: 'spl-token',
							programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
							parsed: {
								type: 'approve',
								info: {
									source: mockSolAddress,
									delegate: mockSolAddress2,
									owner: mockSolAddress,
									amount: '5'
								}
							}
						}
					],
					preBalances: [10_000n, ZERO],
					postBalances: [10_000n, ZERO]
				})
			);

			const [record] = await fetchSolTransactionsForSignature(mockParams);

			expect(record.summary?.kind).toBe('other');
			expect(record.to).toBeUndefined();
			expect(record.from).toBe(mockSolAddress);
		});

		describe('with the token accounts of the user passed in', () => {
			// Somebody else pays into a token account of the user that holds no balance on either side:
			// only the accounts the caller names can tell that the account is theirs.
			const detail = () =>
				detailWith({
					instructions: [
						{
							program: 'spl-token',
							programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
							parsed: {
								type: 'transfer',
								info: {
									source: mockSolAddress3,
									destination: mockAtaAddress,
									authority: mockSolAddress2,
									amount: '5'
								}
							}
						}
					],
					accountKeys: [
						{ pubkey: mockSolAddress2, signer: true, writable: true, source: 'transaction' },
						{ pubkey: mockSolAddress3, signer: false, writable: true, source: 'transaction' },
						{ pubkey: mockAtaAddress, signer: false, writable: true, source: 'transaction' }
					],
					preBalances: [10_000n, ZERO, ZERO],
					postBalances: [5_000n, ZERO, ZERO]
				});

			it('should return nothing when the account is not named', async () => {
				spyFetchTransactionDetailForSignature.mockResolvedValueOnce(detail());

				await expect(fetchSolTransactionsForSignature(mockParams)).resolves.toEqual([]);
			});

			it('should treat every account named as the user own', async () => {
				spyFetchTransactionDetailForSignature.mockResolvedValueOnce(detail());

				const result = await fetchSolTransactionsForSignature({
					...mockParams,
					ownedTokenAccounts: [mockSplAddress, mockAtaAddress]
				});

				expect(result).toHaveLength(1);
				expect(result[0].instructions).toHaveLength(1);
			});
		});

		it('should resolve the owner of the counterparty for the record', async () => {
			spyGetAccountOwner.mockResolvedValueOnce(mockSolAddress3);

			const [record] = await fetchSolTransactionsForSignature(mockParams);

			expect(record.toOwner).toBe(mockSolAddress3);
		});
	});

	describe('loadSolTransactionMints', () => {
		const network: SolanaNetworkType = 'mainnet';

		// A read that stays under way until the test finishes it.
		const pendingRead = () => {
			let finish: () => void = () => undefined;

			const promise = new Promise<void>((resolve) => {
				finish = resolve;
			});

			return { promise, finish };
		};

		let spyLoadSplTokenMetadata: MockInstance<typeof splTokenMetadataServices.loadSplTokenMetadata>;
		let spyLoadSplScaledUiAmounts: MockInstance<
			typeof splScaledUiAmountServices.loadSplScaledUiAmounts
		>;

		beforeEach(() => {
			// A call waits only for the mints the stores do not hold yet.
			splTokenMetadataStore.reset();
			splScaledUiAmountStore.reset();

			spyLoadSplTokenMetadata = vi
				.spyOn(splTokenMetadataServices, 'loadSplTokenMetadata')
				.mockResolvedValue(undefined);
			spyLoadSplScaledUiAmounts = vi
				.spyOn(splScaledUiAmountServices, 'loadSplScaledUiAmounts')
				.mockResolvedValue(undefined);
		});

		afterEach(() => {
			spyLoadSplTokenMetadata.mockRestore();
			spyLoadSplScaledUiAmounts.mockRestore();

			splTokenMetadataStore.reset();
			splScaledUiAmountStore.reset();
		});

		it('should read a mint two overlapping calls share once, the second waiting for it', async () => {
			const firstRead = pendingRead();
			const secondRead = pendingRead();

			spyLoadSplTokenMetadata
				.mockReturnValueOnce(firstRead.promise)
				.mockReturnValueOnce(secondRead.promise);
			spyLoadSplScaledUiAmounts
				.mockReturnValueOnce(firstRead.promise)
				.mockReturnValueOnce(secondRead.promise);

			const first = loadSolTransactionMints({
				tokenAddresses: [mockSplAddress, mockSolAddress2],
				network
			});

			let secondDone = false;

			const second = loadSolTransactionMints({
				tokenAddresses: [mockSolAddress2, mockSolAddress3],
				network
			}).then(() => {
				secondDone = true;
			});

			expect(spyLoadSplTokenMetadata).toHaveBeenCalledTimes(2);
			expect(spyLoadSplTokenMetadata).toHaveBeenLastCalledWith({
				tokenAddresses: [mockSolAddress3],
				network
			});
			expect(spyLoadSplScaledUiAmounts).toHaveBeenCalledTimes(2);
			expect(spyLoadSplScaledUiAmounts).toHaveBeenLastCalledWith({
				tokenAddresses: [mockSolAddress3],
				network
			});

			secondRead.finish();

			await runResolvedPromises();

			expect(secondDone).toBeFalsy();

			firstRead.finish();

			await Promise.all([first, second]);

			expect(secondDone).toBeTruthy();
		});

		it('should not wait for a read of other mints for a mint the stores hold', async () => {
			const read = pendingRead();

			spyLoadSplTokenMetadata.mockReturnValueOnce(read.promise);
			spyLoadSplScaledUiAmounts.mockReturnValueOnce(read.promise);

			splTokenMetadataStore.set({
				network,
				metadata: { [mockSplAddress]: { name: 'Held', symbol: 'HELD' } }
			});
			splScaledUiAmountStore.set({
				network,
				reads: { [mockSplAddress]: { config: null, slot: 1n } }
			});

			const background = loadSolTransactionMints({
				tokenAddresses: [mockSplAddress, mockSolAddress3],
				network
			});

			let done = false;

			const foreground = loadSolTransactionMints({
				tokenAddresses: [mockSplAddress],
				network
			}).then(() => {
				done = true;
			});

			await runResolvedPromises();

			expect(done).toBeTruthy();

			read.finish();

			await Promise.all([background, foreground]);
		});

		it('should wait for the request that reads its mint, not for the rest of the batch', async () => {
			const slow = pendingRead();

			const mints = Array.from(
				{ length: SOLANA_MAX_MULTIPLE_ACCOUNTS + 1 },
				(_, index) => `mint-${index}`
			);
			const first = 'mint-0';
			const last = `mint-${SOLANA_MAX_MULTIPLE_ACCOUNTS}`;

			// The request that reads the last mint stays under way; every other one answers at once.
			const answer = ({ tokenAddresses }: { tokenAddresses: string[] }) =>
				tokenAddresses.includes(last) ? slow.promise : Promise.resolve();

			spyLoadSplTokenMetadata.mockImplementation(answer);
			spyLoadSplScaledUiAmounts.mockImplementation(answer);

			const background = loadSolTransactionMints({ tokenAddresses: mints, network });

			let done = false;

			const foreground = loadSolTransactionMints({
				tokenAddresses: [first],
				network
			}).then(() => {
				done = true;
			});

			await runResolvedPromises();

			expect(done).toBeTruthy();
			expect(spyLoadSplTokenMetadata).toHaveBeenCalledTimes(2);

			slow.finish();

			await Promise.all([background, foreground]);
		});

		it('should wait for a read another call started, and start none', async () => {
			const read = pendingRead();

			spyLoadSplTokenMetadata.mockReturnValueOnce(read.promise);
			spyLoadSplScaledUiAmounts.mockReturnValueOnce(read.promise);

			const reading = loadSolTransactionMints({ tokenAddresses: [mockSplAddress], network });

			let done = false;

			const waiting = waitForSolTransactionMints({
				tokenAddresses: [mockSplAddress, mockSolAddress3],
				network
			}).then(() => {
				done = true;
			});

			await runResolvedPromises();

			expect(done).toBeFalsy();

			read.finish();

			await Promise.all([reading, waiting]);

			expect(done).toBeTruthy();
			expect(spyLoadSplTokenMetadata).toHaveBeenCalledOnce();
			expect(spyLoadSplScaledUiAmounts).toHaveBeenCalledOnce();
		});

		it('should read a mint again once its read is done', async () => {
			await loadSolTransactionMints({ tokenAddresses: [mockAtaAddress], network });
			await loadSolTransactionMints({ tokenAddresses: [mockAtaAddress], network });

			expect(spyLoadSplTokenMetadata).toHaveBeenCalledTimes(2);
			expect(spyLoadSplScaledUiAmounts).toHaveBeenCalledTimes(2);
		});
	});
});
