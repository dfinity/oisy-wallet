import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { ZERO } from '$lib/constants/app.constants';
import {
	getMultipleAccountsInfo,
	getMultipleAccountsInfoWithContext,
	simulateTransactionAccounts
} from '$sol/api/solana.api';
import {
	SOLANA_SIMULATION_MAX_ACCOUNTS,
	SOLANA_SIMULATION_MAX_CLOSE_RUNS,
	SOLANA_SIMULATION_SNAPSHOT_ATTEMPTS,
	SOLANA_SIMULATION_TIMEOUT_MILLISECONDS,
	SPL_TOKEN_MAX_AMOUNT,
	STAKE_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import { simulateSolTransaction } from '$sol/services/sol-simulation.services';
import type { SolAddress } from '$sol/types/address';
import type {
	SolanaParsedAccountsInfo,
	SolanaSimulatedInnerInstructions
} from '$sol/types/sol-rpc';
import type { CompilableTransactionMessage } from '$sol/types/sol-transaction-message';
import * as solInstructionSummaryUtils from '$sol/utils/sol-instruction-summary.utils';
import { mockBase64Account, mockParsedMintAccount } from '$tests/mocks/sol-rpc.mock';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockAtaAddress3,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSolAddress4,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { getCreateAssociatedTokenIdempotentInstruction } from '@solana-program/token';
import {
	getBatchInstruction as getToken2022BatchInstruction,
	getTransferCheckedInstruction as getToken2022TransferCheckedInstruction
} from '@solana-program/token-2022';
import {
	AccountRole,
	address,
	appendTransactionMessageInstruction,
	appendTransactionMessageInstructions,
	blockhash,
	createNoopSigner,
	createTransactionMessage,
	pipe,
	setTransactionMessageFeePayer,
	setTransactionMessageLifetimeUsingBlockhash,
	SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
	SolanaError,
	type Base58EncodedBytes
} from '@solana/kit';

vi.mock('$sol/api/solana.api', () => ({
	getMultipleAccountsInfo: vi.fn(),
	getMultipleAccountsInfoWithContext: vi.fn(),
	simulateTransactionAccounts: vi.fn()
}));

describe('sol-simulation.services', () => {
	const base64EncodedTransactionMessage = 'mockBase64Transaction';
	const network = 'mainnet' as const;

	const message = (writable: SolAddress[]): CompilableTransactionMessage =>
		({
			feePayer: { address: mockSolAddress },
			instructions: [
				{ accounts: writable.map((address) => ({ address, role: AccountRole.WRITABLE })) }
			]
		}) as unknown as CompilableTransactionMessage;

	const systemAccount = (lamports: bigint) =>
		({
			executable: false,
			lamports,
			owner: '11111111111111111111111111111111',
			space: ZERO,
			data: ['', 'base64']
		}) as unknown as SolanaParsedAccountsInfo[number];

	const tokenAccount = ({
		owner,
		amount,
		delegate,
		delegatedAmount,
		closeAuthority
	}: {
		owner: SolAddress;
		amount: bigint;
		delegate?: SolAddress;
		delegatedAmount?: bigint;
		closeAuthority?: SolAddress;
	}) =>
		({
			executable: false,
			lamports: 2_039_280n,
			owner: TOKEN_PROGRAM_ADDRESS,
			space: 165n,
			data: {
				parsed: {
					type: 'account',
					info: {
						mint: mockSplAddress,
						owner,
						...(delegate !== undefined && { delegate }),
						...(delegatedAmount !== undefined && {
							delegatedAmount: { amount: `${delegatedAmount}`, decimals: 6 }
						}),
						...(closeAuthority !== undefined && { closeAuthority }),
						tokenAmount: { amount: `${amount}`, decimals: 6 }
					}
				}
			}
		}) as unknown as SolanaParsedAccountsInfo[number];

	// A cross-program invocation as the RPC reports it, which is where a routed swap performs every
	// one of its transfers.
	const innerTransfer = ({
		source,
		destination
	}: {
		source: SolAddress;
		destination: SolAddress;
	}): SolanaSimulatedInnerInstructions =>
		[
			{
				index: 0,
				instructions: [
					{
						program: 'spl-token',
						programId: TOKEN_PROGRAM_ADDRESS,
						parsed: {
							type: 'transfer',
							info: { source, destination, amount: '1000' }
						}
					}
				]
			}
		] as unknown as SolanaSimulatedInnerInstructions;

	const params = (transactionMessage: CompilableTransactionMessage) => ({
		base64EncodedTransactionMessage,
		transactionMessage,
		address: mockSolAddress,
		network,
		rentExemptMinimumRequest: Promise.resolve(2_039_280n)
	});

	const simulated = ({
		err = null,
		accounts,
		innerInstructions = [],
		fee,
		slot = ZERO
	}: {
		err?: string | null;
		accounts: SolanaParsedAccountsInfo;
		innerInstructions?: SolanaSimulatedInnerInstructions;
		fee?: bigint;
		slot?: bigint;
	}) =>
		({ err, accounts, innerInstructions, fee, slot }) as unknown as Awaited<
			ReturnType<typeof simulateTransactionAccounts>
		>;

	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(simulated({ accounts: [] }));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('should diff the pre-state against the simulated post-state', async () => {
		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n)]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(
			simulated({ accounts: [systemAccount(994_000n)] })
		);

		const result = await simulateSolTransaction(params(message([])));

		expect(result?.preview).toEqual({ solDelta: -6_000n, tokenDeltas: [], controlChanges: [] });
	});

	// What a program records of its own run, by calling itself, is only there.
	it("should return the run's nested calls as the RPC gave them", async () => {
		const innerInstructions = [
			{
				index: 0,
				instructions: [
					{
						programId: address(mockSolAddress2),
						accounts: [],
						data: '3Bfod' as Base58EncodedBytes,
						stackHeight: 2
					}
				]
			}
		] satisfies SolanaSimulatedInnerInstructions;

		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n)]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(
			simulated({ accounts: [systemAccount(994_000n)], innerInstructions })
		);

		const result = await simulateSolTransaction(params(message([])));

		expect(result?.innerInstructions).toBe(innerInstructions);
	});

	it('should issue the pre-state read and the simulation for the same bounded address list', async () => {
		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([null, null]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(simulated({ accounts: [null, null] }));

		await simulateSolTransaction(params(message([mockAtaAddress])));

		const addresses = [mockSolAddress, mockAtaAddress];

		expect(getMultipleAccountsInfo).toHaveBeenCalledExactlyOnceWith({ addresses, network });
		expect(simulateTransactionAccounts).toHaveBeenCalledExactlyOnceWith({
			base64EncodedTransactionMessage,
			addresses,
			network
		});
	});

	it('should not simulate at all when the message names more writable accounts than the bound', async () => {
		const tooMany = Array.from(
			{ length: SOLANA_SIMULATION_MAX_ACCOUNTS + 1 },
			(_, index) => `${mockAtaAddress}${index}` as SolAddress
		);

		const result = await simulateSolTransaction(params(message(tooMany)));

		expect(result).toBeUndefined();
		expect(simulateTransactionAccounts).not.toHaveBeenCalled();
	});

	it('should yield nothing when the simulated transaction would itself fail', async () => {
		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n)]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(
			simulated({ err: 'AccountNotFound', accounts: [systemAccount(1n)] })
		);

		const result = await simulateSolTransaction(params(message([])));

		expect(result).toBeUndefined();
	});

	it('should fail open when the RPC throws', async () => {
		vi.mocked(getMultipleAccountsInfo).mockRejectedValue(new Error('rpc down'));
		vi.mocked(simulateTransactionAccounts).mockRejectedValue(new Error('rpc down'));

		await expect(simulateSolTransaction(params(message([])))).resolves.toBeUndefined();
	});

	// A caller signing exactly the bytes it simulates: an expired blockhash must fail the run.
	it('should keep the blockhash when asked to', async () => {
		await simulateSolTransaction({ ...params(message([])), replaceRecentBlockhash: false });

		expect(simulateTransactionAccounts).toHaveBeenCalledExactlyOnceWith({
			base64EncodedTransactionMessage,
			addresses: [mockSolAddress],
			network,
			replaceRecentBlockhash: false
		});
	});

	// Read side by side, the pre-state and the run can see different slots, and whatever reached the
	// user's accounts in between would be folded into the deltas.
	describe('a snapshot read at one slot', () => {
		const snapshotParams = () => ({ ...params(message([])), consistentSnapshot: true });

		const preState = ({ slot, lamports }: { slot: bigint; lamports: bigint }) => ({
			slot,
			value: [systemAccount(lamports)]
		});

		const slotNotReached = () =>
			new SolanaError(SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED, {
				contextSlot: 99n
			});

		it('should read the pre-state first and run at that very slot', async () => {
			vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValue(
				preState({ slot: 100n, lamports: 1_000_000n })
			);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n)], slot: 100n })
			);

			const result = await simulateSolTransaction(snapshotParams());

			expect(result?.preview?.solDelta).toBe(-6_000n);
			expect(result?.slot).toBe(100n);
			expect(simulateTransactionAccounts).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ minContextSlot: 100n })
			);
			expect(
				vi.mocked(getMultipleAccountsInfoWithContext).mock.invocationCallOrder[0]
			).toBeLessThan(vi.mocked(simulateTransactionAccounts).mock.invocationCallOrder[0] ?? 0);
			expect(getMultipleAccountsInfo).not.toHaveBeenCalled();
		});

		it('should read the pair again when the run lands on a later slot', async () => {
			vi.mocked(getMultipleAccountsInfoWithContext)
				.mockResolvedValueOnce(preState({ slot: 100n, lamports: 1_000_000n }))
				.mockResolvedValueOnce(preState({ slot: 102n, lamports: 999_000n }));
			vi.mocked(simulateTransactionAccounts)
				.mockResolvedValueOnce(simulated({ accounts: [systemAccount(994_000n)], slot: 101n }))
				.mockResolvedValueOnce(simulated({ accounts: [systemAccount(994_000n)], slot: 102n }));

			const result = await simulateSolTransaction(snapshotParams());

			// From the second pair alone.
			expect(result?.preview?.solDelta).toBe(-5_000n);
			expect(simulateTransactionAccounts).toHaveBeenLastCalledWith(
				expect.objectContaining({ minContextSlot: 102n })
			);
		});

		it('should read the pair again when the node has not reached the slot', async () => {
			vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValue(
				preState({ slot: 100n, lamports: 1_000_000n })
			);
			vi.mocked(simulateTransactionAccounts)
				.mockRejectedValueOnce(slotNotReached())
				.mockResolvedValueOnce(simulated({ accounts: [systemAccount(994_000n)], slot: 100n }));

			const result = await simulateSolTransaction(snapshotParams());

			expect(result?.preview?.solDelta).toBe(-6_000n);
			expect(simulateTransactionAccounts).toHaveBeenCalledTimes(2);
		});

		it('should yield nothing when no attempt lands on one slot', async () => {
			vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValue(
				preState({ slot: 100n, lamports: 1_000_000n })
			);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n)], slot: 101n })
			);

			await expect(simulateSolTransaction(snapshotParams())).resolves.toBeUndefined();

			expect(simulateTransactionAccounts).toHaveBeenCalledTimes(
				SOLANA_SIMULATION_SNAPSHOT_ATTEMPTS
			);
		});

		it('should yield nothing on any other failure of the run, without reading again', async () => {
			vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValue(
				preState({ slot: 100n, lamports: 1_000_000n })
			);
			vi.mocked(simulateTransactionAccounts).mockRejectedValue(new Error('rpc down'));

			await expect(simulateSolTransaction(snapshotParams())).resolves.toBeUndefined();

			expect(simulateTransactionAccounts).toHaveBeenCalledOnce();
		});
	});

	// A creation may fund a token account with more than its reserve and let the initialisation read
	// the difference as the balance, so the list can only split the two with the reserve the decode
	// read, which it is handed rather than asking the chain again.
	it('should hand the reserve it is given to the instruction list', async () => {
		const spyMapSolInstructionSummaries = vi.spyOn(
			solInstructionSummaryUtils,
			'mapSolInstructionSummaries'
		);

		await simulateSolTransaction({
			...params(message([])),
			rentExemptMinimumRequest: Promise.resolve(1_488_440n)
		});

		expect(spyMapSolInstructionSummaries).toHaveBeenCalledWith(
			expect.objectContaining({ rentExemptMinimum: 1_488_440n })
		);
	});

	// The decode starts the run before the reserve arrives, so waiting for it has to fall inside the
	// run's own timeout: otherwise a stalled reserve would hold the review past it.
	it('should give up on a reserve that never arrives within its own timeout', async () => {
		vi.useFakeTimers();

		const pending = simulateSolTransaction({
			...params(message([])),
			rentExemptMinimumRequest: new Promise(() => undefined)
		});

		await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS);

		await expect(pending).resolves.toBeUndefined();
	});

	it('should yield nothing without a wallet address', async () => {
		const result = await simulateSolTransaction({
			...params(message([])),
			address: undefined
		});

		expect(result).toBeUndefined();
		expect(simulateTransactionAccounts).not.toHaveBeenCalled();
	});

	it('should yield no preview when nothing about the user accounts changes', async () => {
		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n)]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(
			simulated({ accounts: [systemAccount(1_000_000n)] })
		);

		const result = await simulateSolTransaction(params(message([])));

		expect(result?.preview).toBeUndefined();
	});

	// An account the message opens has no state before the run, and opened empty it holds no balance
	// either, so what the run grants on it is the one thing left to state.
	it('should yield a preview when the run grants a delegate on an account it opens', async () => {
		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n), null]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(
			simulated({
				accounts: [
					systemAccount(1_000_000n),
					tokenAccount({
						owner: mockSolAddress,
						amount: ZERO,
						delegate: mockSolAddress2,
						delegatedAmount: SPL_TOKEN_MAX_AMOUNT
					})
				]
			})
		);

		const result = await simulateSolTransaction(params(message([mockAtaAddress])));

		expect(result?.preview?.controlChanges).toEqual([
			{
				account: mockAtaAddress,
				field: 'delegate',
				to: mockSolAddress2,
				allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: SPL_TOKEN_MAX_AMOUNT }
			}
		]);
	});

	// An idempotent creation of an account that is already there does nothing, so a run of a
	// message made of nothing else has nothing to list. That is its answer rather than a gap: left
	// out, the review rebuilt the list from the message alone, which cannot tell that the account
	// was there and listed the creation as one.
	// An account a program opens inside its own instruction reaches the review through the run alone,
	// so it is the run that says whether one was funded above its rent.
	// The network has no account of a mint the request creates until it runs, so the run is what
	// reads it.
	describe('mints the run creates', () => {
		const mintAccount = (scaledUiAmountConfig?: Record<string, unknown>) =>
			mockParsedMintAccount({ scaledUiAmountConfig });

		const scaledUiAmountConfig = {
			multiplier: '2',
			newMultiplier: '2',
			newMultiplierEffectiveTimestamp: 0
		};

		it('should return the scaled UI amount of each mint the run creates, from its state after the run', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n), null, null]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(994_000n), mintAccount(scaledUiAmountConfig), mintAccount()]
				})
			);

			const result = await simulateSolTransaction(
				params(message([mockSplAddress, mockSolAddress2]))
			);

			expect(result?.createdMints).toStrictEqual({
				[mockSplAddress]: {
					multiplier: 2,
					newMultiplier: 2,
					newMultiplierEffectiveTimestamp: 0,
					decimals: 6
				},
				[mockSolAddress2]: null
			});
		});

		it('should not count a mint that existed before the run', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				mintAccount()
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n), mintAccount()] })
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result).not.toHaveProperty('createdMints');
		});

		it('should count a mint account a previous transaction allocated and the run initializes', async () => {
			// Not initialized yet, the account is one the RPC cannot parse, so it answers its data as base64.
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				mockBase64Account
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n), mintAccount()] })
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result?.createdMints).toStrictEqual({ [mockSplAddress]: null });
		});

		it('should leave out a created mint whose configuration does not parse', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n), null]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(994_000n), mintAccount({ multiplier: 'x' })]
				})
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result).not.toHaveProperty('createdMints');
		});
	});

	// Only the mint's multiplier authority can sign for a change of its scaled UI amount, and the
	// review cannot state the amounts of such a mint at one multiplier.
	describe('mints whose scaled UI amount the run changes', () => {
		const mintAccount = (multiplier: string) =>
			mockParsedMintAccount({
				scaledUiAmountConfig: {
					multiplier,
					newMultiplier: multiplier,
					newMultiplierEffectiveTimestamp: 0
				}
			});

		it('should return a mint whose multiplier the run changes', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				mintAccount('1')
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n), mintAccount('0.001')] })
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result?.rescaledMints).toStrictEqual([mockSplAddress]);
			expect(result).not.toHaveProperty('createdMints');
		});

		it('should not return a mint whose scaled UI amount the run leaves as it was', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				mintAccount('2')
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n), mintAccount('2')] })
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result).not.toHaveProperty('rescaledMints');
		});

		it('should not return a mint the run creates', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n), null]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n), mintAccount('2')] })
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result).not.toHaveProperty('rescaledMints');
		});

		it('should return a mint whose configuration does not parse after the run', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				mintAccount('1')
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [systemAccount(994_000n), mintAccount('x')] })
			);

			const result = await simulateSolTransaction(params(message([mockSplAddress])));

			expect(result?.rescaledMints).toStrictEqual([mockSplAddress]);
		});

		// Read side by side, the state before and the run can see different slots, and a multiplier the
		// issuer changed in between would read as one the run changes.
		describe('read at one slot', () => {
			const snapshotParams = () => ({
				...params(message([mockSplAddress])),
				consistentSnapshot: true
			});

			it('should not return a mint whose multiplier changed between two reads on different slots', async () => {
				vi.mocked(getMultipleAccountsInfoWithContext)
					.mockResolvedValueOnce({
						slot: 100n,
						value: [systemAccount(1_000_000n), mintAccount('1')]
					})
					.mockResolvedValueOnce({
						slot: 101n,
						value: [systemAccount(1_000_000n), mintAccount('2')]
					});
				vi.mocked(simulateTransactionAccounts).mockResolvedValue(
					simulated({ accounts: [systemAccount(994_000n), mintAccount('2')], slot: 101n })
				);

				const result = await simulateSolTransaction(snapshotParams());

				expect(simulateTransactionAccounts).toHaveBeenCalledTimes(2);
				expect(result?.slot).toBe(101n);
				expect(result).not.toHaveProperty('rescaledMints');
			});

			it('should return a mint whose multiplier the run changes', async () => {
				vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValue({
					slot: 100n,
					value: [systemAccount(1_000_000n), mintAccount('1')]
				});
				vi.mocked(simulateTransactionAccounts).mockResolvedValue(
					simulated({ accounts: [systemAccount(994_000n), mintAccount('0.001')], slot: 100n })
				);

				const result = await simulateSolTransaction(snapshotParams());

				expect(result?.rescaledMints).toStrictEqual([mockSplAddress]);
			});
		});
	});

	// The run alone shows data left in the wallet, and the review has to hear of it whatever else the
	// run does, and even when it does nothing else.
	describe('data the run leaves in the wallet', () => {
		const innerCalls = (
			calls: { type: string; info: object }[]
		): SolanaSimulatedInnerInstructions =>
			[
				{
					index: 0,
					instructions: calls.map((parsed) => ({
						program: 'system',
						programId: address(SYSTEM_PROGRAM_ADDRESS),
						parsed
					}))
				}
			] satisfies SolanaSimulatedInnerInstructions;

		const transfer = {
			type: 'transfer',
			info: { source: mockSolAddress, destination: mockSolAddress2, lamports: 1_000 }
		};

		it('should say so for a nonce account, next to a transfer the run lists', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(5_000_000n)]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [
						{
							...systemAccount(4_994_000n),
							space: 80n,
							data: {
								program: 'nonce',
								space: 80n,
								parsed: {
									type: 'initialized',
									info: {
										authority: mockSolAddress2,
										blockhash: mockSolAddress2,
										feeCalculator: { lamportsPerSignature: '5000' }
									}
								}
							}
						} as unknown as SolanaParsedAccountsInfo[number]
					],
					innerInstructions: innerCalls([
						transfer,
						{ type: 'allocate', info: { account: mockSolAddress, space: 80 } },
						{
							type: 'initializeNonce',
							info: { nonceAccount: mockSolAddress, nonceAuthority: mockSolAddress2 }
						}
					])
				})
			);

			const result = await simulateSolTransaction(params(message([])));

			// The transfer accounts for the whole instruction, so nothing in the list is unknown.
			expect(result?.instructions).toEqual([
				{ kind: 'route', children: [expect.objectContaining({ kind: 'send', amount: 1_000n })] }
			]);
			expect(result?.preview).toEqual({
				solDelta: -6_000n,
				tokenDeltas: [],
				controlChanges: [],
				walletHoldsData: true
			});
		});

		it('should say so when the run changes nothing else the user owns', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(5_000_000n),
				systemAccount(5_000_000n)
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [
						systemAccount(4_995_000n),
						{
							...systemAccount(5_000_000n),
							space: 80n,
							data: [Buffer.alloc(80).toString('base64'), 'base64']
						} as unknown as SolanaParsedAccountsInfo[number]
					],
					innerInstructions: innerCalls([
						{ type: 'allocate', info: { account: mockSolAddress, space: 80 } }
					])
				})
			);

			const paidByOthers = {
				...message([mockSolAddress]),
				feePayer: { address: mockSolAddress2 }
			} as unknown as CompilableTransactionMessage;

			const result = await simulateSolTransaction(params(paidByOthers));

			expect(result?.preview).toEqual({
				tokenDeltas: [],
				controlChanges: [],
				walletHoldsData: true
			});
		});

		// Opening an associated token account on top of lamports it already holds sizes and assigns it
		// with the same calls, at its own address.
		it('should say nothing when the run sizes a token account it opens', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(5_000_000n), null]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [
						systemAccount(2_955_720n),
						tokenAccount({ owner: mockSolAddress, amount: ZERO })
					],
					innerInstructions: innerCalls([
						{
							type: 'transfer',
							info: { source: mockSolAddress, destination: mockAtaAddress, lamports: 2_039_280 }
						},
						{ type: 'allocate', info: { account: mockAtaAddress, space: 165 } },
						{ type: 'assign', info: { account: mockAtaAddress, owner: TOKEN_PROGRAM_ADDRESS } }
					])
				})
			);

			const result = await simulateSolTransaction(params(message([mockAtaAddress])));

			expect(result?.preview?.solDelta).toBe(-2_044_280n);
			expect(result?.preview).not.toHaveProperty('walletHoldsData');
		});
	});

	describe('accounts opened inside an instruction', () => {
		const innerOpening = (lamports: number): SolanaSimulatedInnerInstructions =>
			[
				{
					index: 0,
					instructions: [
						{
							program: 'system',
							programId: address(SYSTEM_PROGRAM_ADDRESS),
							parsed: {
								type: 'createAccount',
								info: {
									source: mockSolAddress,
									newAccount: mockSolAddress2,
									lamports,
									space: 165,
									owner: TOKEN_PROGRAM_ADDRESS
								}
							}
						}
					]
				}
			] satisfies SolanaSimulatedInnerInstructions;

		it('should say so when one is funded above its rent', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [], innerInstructions: innerOpening(2_039_281) })
			);

			const result = await simulateSolTransaction(params(message([])));

			expect(result?.opensAccountBeyondRent).toBeTruthy();
		});

		it('should say nothing when one is funded with exactly its rent', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [], innerInstructions: innerOpening(2_039_280) })
			);

			const result = await simulateSolTransaction(params(message([])));

			expect(result).not.toHaveProperty('opensAccountBeyondRent');
		});
	});

	// A token call a program makes inside its own instruction reaches the review through the run alone,
	// so it is the run that says whether the wallet signs one for a multisig.
	describe('token calls signed for a multisig inside an instruction', () => {
		const innerApproval = (info: object): SolanaSimulatedInnerInstructions =>
			[
				{
					index: 0,
					instructions: [
						{
							program: 'spl-token',
							programId: address(TOKEN_PROGRAM_ADDRESS),
							parsed: {
								type: 'approve',
								info: {
									source: mockSolAddress3,
									delegate: mockSolAddress2,
									amount: '18446744073709551615',
									...info
								}
							}
						}
					]
				}
			] satisfies SolanaSimulatedInnerInstructions;

		it('should say so when the wallet is among the keys signing for a multisig', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [],
					innerInstructions: innerApproval({
						multisigOwner: mockSolAddress4,
						signers: [mockSolAddress]
					})
				})
			);

			const result = await simulateSolTransaction(params(message([])));

			expect(result?.signsForMultisig).toBeTruthy();
		});

		it('should say nothing when the wallet signs as the owner', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [], innerInstructions: innerApproval({ owner: mockSolAddress }) })
			);

			const result = await simulateSolTransaction(params(message([])));

			expect(result).not.toHaveProperty('signsForMultisig');
		});
	});

	// Who can close an account is read from its state before the run, which the review reads anyway.
	describe('payments into token accounts someone else can close', () => {
		const run = async (closeAuthority: SolAddress) => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				tokenAccount({ owner: mockSolAddress, amount: 100n }),
				tokenAccount({ owner: mockSolAddress, amount: ZERO, closeAuthority })
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [
						systemAccount(1_000_000n),
						tokenAccount({ owner: mockSolAddress, amount: ZERO }),
						tokenAccount({ owner: mockSolAddress, amount: 100n, closeAuthority })
					]
				})
			);

			return await simulateSolTransaction(params(message([mockAtaAddress, mockAtaAddress2])));
		};

		it('should say so when the run pays into an account of the user that someone else can close', async () => {
			const result = await run(mockSolAddress2);

			expect(result?.paysAccountOthersCanClose).toBeTruthy();
		});

		it('should say nothing when the user is its close authority', async () => {
			const result = await run(mockSolAddress);

			expect(result).not.toHaveProperty('paysAccountOthersCanClose');
		});
	});

	// The run returns the calls a step of a token batch makes, such as a transfer running its mint's
	// hook, after all of the batch's steps, so nothing puts them in order and the list keeps the batch
	// whole. That holds however fully the message's own mapping reads the steps.
	describe('a token batch', () => {
		const transfer = (amount: bigint) =>
			getToken2022TransferCheckedInstruction({
				source: address(mockAtaAddress),
				mint: address(mockSplAddress),
				destination: address(mockAtaAddress2),
				authority: address(mockSolAddress),
				amount,
				decimals: 6
			});

		const batchMessage = {
			feePayer: { address: mockSolAddress },
			instructions: [getToken2022BatchInstruction([transfer(1n), transfer(2n)])]
		} as unknown as CompilableTransactionMessage;

		const hookCall = [
			{
				index: 0,
				instructions: [
					{
						programId: 'Hook111111111111111111111111111111111111111',
						accounts: [],
						data: '',
						stackHeight: 2
					}
				]
			}
		] as unknown as SolanaSimulatedInnerInstructions;

		it('should say so when the run keeps a batch of transfers between the same accounts whole', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({ accounts: [], innerInstructions: hookCall })
			);

			const result = await simulateSolTransaction(params(batchMessage));

			expect(result?.keepsBatchWhole).toBeTruthy();
		});

		it('should say nothing when the run makes no calls inside the batch', async () => {
			const result = await simulateSolTransaction(params(batchMessage));

			expect(result).not.toHaveProperty('keepsBatchWhole');
		});
	});

	// An application closing an account of its own moves the lamports itself, and only the account's
	// state before and after the run says so. It is listed when the wallet's change shows that every
	// lamport of it came home.
	describe('accounts an application closes', () => {
		const application = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
		const rent = 41_899_840n;
		const fee = 5_000n;

		const closing = {
			feePayer: { address: mockSolAddress },
			instructions: [
				{
					programAddress: application,
					accounts: [
						{ address: mockSolAddress2, role: AccountRole.WRITABLE },
						{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER }
					]
				}
			]
		} as unknown as CompilableTransactionMessage;

		const appAccount = {
			executable: false,
			lamports: rent,
			owner: application,
			space: 8120n,
			data: ['', 'base64']
		} as unknown as SolanaParsedAccountsInfo[number];

		// The instruction's only call is the program logging an event about itself.
		const eventLog = [
			{ index: 0, instructions: [{ programId: application, accounts: [], data: '' }] }
		] as unknown as SolanaSimulatedInnerInstructions;

		const run = async ({
			walletAfter,
			withFee = true
		}: {
			walletAfter: bigint;
			withFee?: boolean;
		}) => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n), appAccount]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(walletAfter), null],
					innerInstructions: eventLog,
					...(withFee && { fee })
				})
			);

			return await simulateSolTransaction(params(closing));
		};

		it('should list the close under its instruction when the rent came home', async () => {
			const result = await run({ walletAfter: 1_000_000n + rent - fee });

			expect(result?.instructions).toStrictEqual([
				{
					kind: 'route',
					program: application,
					children: [
						{ kind: 'closeAccount', account: mockSolAddress2, program: application, returned: rent }
					]
				}
			]);
		});

		// Without the fee the wallet paid, the comparison is off by that fee: here an inflow from
		// elsewhere as large as the fee would make it pass.
		it('should list no close from a run that leaves out the fee', async () => {
			const result = await run({ walletAfter: 1_000_000n + rent, withFee: false });

			expect(result?.instructions).toStrictEqual([{ kind: 'unknown', program: application }]);
		});

		describe('when several instructions call the program with the account', () => {
			// Two calls of the application's program with the account: which one emptied it, only a
			// second run up to the last of them can say.
			const twice = pipe(
				createTransactionMessage({ version: 0 }),
				(tx) => setTransactionMessageFeePayer(address(mockSolAddress), tx),
				(tx) =>
					setTransactionMessageLifetimeUsingBlockhash(
						{
							blockhash: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
							lastValidBlockHeight: 100n
						},
						tx
					),
				(tx) =>
					appendTransactionMessageInstructions(
						[0, 1].map(() => ({
							programAddress: address(application),
							accounts: [
								{ address: address(mockSolAddress2), role: AccountRole.WRITABLE },
								{ address: address(mockSolAddress), role: AccountRole.WRITABLE_SIGNER }
							]
						})),
						tx
					)
			);

			const eventLogs = [0, 1].map((index) => ({
				index,
				instructions: [{ programId: application, accounts: [], data: '' }]
			})) as unknown as SolanaSimulatedInnerInstructions;

			const runTwice = async (beforeLastCall: bigint) => {
				vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
					systemAccount(1_000_000n),
					appAccount
				]);
				vi.mocked(simulateTransactionAccounts)
					.mockResolvedValueOnce(
						simulated({
							accounts: [systemAccount(1_000_000n + rent - fee), null],
							innerInstructions: eventLogs,
							fee
						})
					)
					.mockResolvedValueOnce(
						simulated({
							accounts: [
								{
									...appAccount,
									lamports: beforeLastCall
								} as unknown as SolanaParsedAccountsInfo[number]
							]
						})
					);

				return await simulateSolTransaction(params(twice));
			};

			it('should give the close to the last call when the account held its lamports until then', async () => {
				const result = await runTwice(rent);

				expect(simulateTransactionAccounts).toHaveBeenLastCalledWith(
					expect.objectContaining({ addresses: [mockSolAddress2] })
				);
				expect(result?.instructions).toStrictEqual([
					{ kind: 'unknown', program: application },
					{
						kind: 'route',
						program: application,
						children: [
							{
								kind: 'closeAccount',
								account: mockSolAddress2,
								program: application,
								returned: rent
							}
						]
					}
				]);
			});

			// The account was emptied by the first call, and the second one names it again: it must not
			// borrow the close and with it a line.
			it('should leave the close without an instruction when the account was already empty', async () => {
				const result = await runTwice(ZERO);

				expect(result?.instructions).toStrictEqual([
					{ kind: 'unknown', program: application },
					{ kind: 'unknown', program: application }
				]);
			});

			// The first call took part of the balance and the second closes the rest: the line under
			// the second would credit it with the share the first one moved.
			it('should leave the close without an instruction when an earlier call took part of it', async () => {
				const result = await runTwice(rent / 2n);

				expect(result?.instructions).toStrictEqual([
					{ kind: 'unknown', program: application },
					{ kind: 'unknown', program: application }
				]);
			});

			// Accounts whose last call is the same instruction share the run up to it, so a message
			// closing many of them behind the same calls costs one second run rather than one each.
			it('should check accounts that share their last call in a single run', async () => {
				const both = pipe(
					createTransactionMessage({ version: 0 }),
					(tx) => setTransactionMessageFeePayer(address(mockSolAddress), tx),
					(tx) =>
						setTransactionMessageLifetimeUsingBlockhash(
							{
								blockhash: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
								lastValidBlockHeight: 100n
							},
							tx
						),
					(tx) =>
						appendTransactionMessageInstructions(
							[0, 1].map(() => ({
								programAddress: address(application),
								accounts: [
									{ address: address(mockSolAddress2), role: AccountRole.WRITABLE },
									{ address: address(mockSolAddress3), role: AccountRole.WRITABLE },
									{ address: address(mockSolAddress), role: AccountRole.WRITABLE_SIGNER }
								]
							})),
							tx
						)
				);

				vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
					systemAccount(1_000_000n),
					appAccount,
					appAccount
				]);
				vi.mocked(simulateTransactionAccounts)
					.mockResolvedValueOnce(
						simulated({
							accounts: [systemAccount(1_000_000n + rent * 2n - fee), null, null],
							innerInstructions: eventLogs,
							fee
						})
					)
					.mockResolvedValueOnce(simulated({ accounts: [appAccount, appAccount] }));

				const result = await simulateSolTransaction(params(both));

				expect(simulateTransactionAccounts).toHaveBeenCalledTimes(2);
				expect(simulateTransactionAccounts).toHaveBeenLastCalledWith(
					expect.objectContaining({ addresses: [mockSolAddress2, mockSolAddress3] })
				);
				expect(result?.instructions).toStrictEqual([
					{ kind: 'unknown', program: application },
					{
						kind: 'route',
						program: application,
						children: [mockSolAddress2, mockSolAddress3].map((account) => ({
							kind: 'closeAccount',
							account,
							program: application,
							returned: rent
						}))
					}
				]);
			});

			describe('when each account has a last call of its own', () => {
				// The first call names every account and one call after it names each alone, so every
				// account needs a second run of its own.
				const closingEach = (accounts: SolAddress[]) =>
					pipe(
						createTransactionMessage({ version: 0 }),
						(tx) => setTransactionMessageFeePayer(address(mockSolAddress), tx),
						(tx) =>
							setTransactionMessageLifetimeUsingBlockhash(
								{
									blockhash: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
									lastValidBlockHeight: 100n
								},
								tx
							),
						(tx) =>
							appendTransactionMessageInstructions(
								[accounts, ...accounts.map((account) => [account])].map((named) => ({
									programAddress: address(application),
									accounts: [
										...named.map((account) => ({
											address: address(account),
											role: AccountRole.WRITABLE
										})),
										{ address: address(mockSolAddress), role: AccountRole.WRITABLE_SIGNER }
									]
								})),
								tx
							)
					);

				const runEach = async (accounts: SolAddress[]) => {
					vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
						systemAccount(1_000_000n),
						...accounts.map(() => appAccount)
					]);
					vi.mocked(simulateTransactionAccounts).mockResolvedValueOnce(
						simulated({
							accounts: [
								systemAccount(1_000_000n + rent * BigInt(accounts.length) - fee),
								...accounts.map(() => null)
							],
							fee
						})
					);

					return await simulateSolTransaction(params(closingEach(accounts)));
				};

				const closed = [
					mockSolAddress2,
					mockSolAddress3,
					mockSolAddress4,
					mockAtaAddress,
					mockAtaAddress2,
					mockAtaAddress3
				];

				it('should start a run for each of as many as the cap allows', async () => {
					await runEach(closed.slice(0, SOLANA_SIMULATION_MAX_CLOSE_RUNS));

					expect(simulateTransactionAccounts).toHaveBeenCalledTimes(
						SOLANA_SIMULATION_MAX_CLOSE_RUNS + 1
					);
				});

				// Past the cap a crafted message is the likelier reading: none of its runs starts, and
				// its closes stay unlisted as they would without them.
				it('should start no run past the cap and list none of those closes', async () => {
					const accounts = closed.slice(0, SOLANA_SIMULATION_MAX_CLOSE_RUNS + 1);

					const result = await runEach(accounts);

					expect(simulateTransactionAccounts).toHaveBeenCalledOnce();
					expect(result?.instructions?.map(({ kind }) => kind)).toStrictEqual(
						Array(accounts.length + 1).fill('unknown')
					);
				});
			});
		});

		// The closed account pays somebody else, and a second app account that stays open pays the
		// wallet the same amount: the wallet's change alone would credit the close with it.
		it('should list no close when an open app account pays the wallet', async () => {
			const other = mockSolAddress3;

			const withOther = {
				feePayer: { address: mockSolAddress },
				instructions: [
					{
						programAddress: application,
						accounts: [
							{ address: mockSolAddress2, role: AccountRole.WRITABLE },
							{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER },
							{ address: other, role: AccountRole.WRITABLE }
						]
					}
				]
			} as unknown as CompilableTransactionMessage;

			const holding = (lamports: bigint) =>
				({ ...appAccount, lamports }) as unknown as SolanaParsedAccountsInfo[number];

			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				systemAccount(1_000_000n),
				appAccount,
				holding(100_000_000n)
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(1_000_000n + rent - fee), null, holding(100_000_000n - rent)],
					innerInstructions: eventLog,
					fee
				})
			);

			const result = await simulateSolTransaction(params(withOther));

			expect(result?.instructions).toStrictEqual([{ kind: 'unknown', program: application }]);
		});

		// The program also pays the wallet out of a wrapped SOL account of its own, as much as the
		// closed account held. That inflow is the unwrap's, and only what the wallet gains beyond it
		// can be the close's.
		describe('next to an unwrap paying the wallet', () => {
			const vault = mockAtaAddress3;

			const withUnwrap = {
				feePayer: { address: mockSolAddress },
				instructions: [
					{
						programAddress: application,
						accounts: [
							{ address: mockSolAddress2, role: AccountRole.WRITABLE },
							{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER },
							{ address: vault, role: AccountRole.WRITABLE }
						]
					}
				]
			} as unknown as CompilableTransactionMessage;

			const wrapped = (lamports: bigint) =>
				({
					executable: false,
					lamports,
					owner: TOKEN_PROGRAM_ADDRESS,
					space: 165n,
					data: {
						parsed: {
							type: 'account',
							info: {
								mint: WSOL_TOKEN.address,
								owner: mockSolAddress3,
								isNative: true,
								tokenAmount: { amount: `${lamports - 2_039_280n}`, decimals: 9 }
							}
						}
					}
				}) as unknown as SolanaParsedAccountsInfo[number];

			const unwrapping = [
				{
					index: 0,
					instructions: [
						{
							program: 'spl-token',
							programId: TOKEN_PROGRAM_ADDRESS,
							parsed: {
								type: 'unwrapLamports',
								info: {
									source: vault,
									destination: mockSolAddress,
									authority: mockSolAddress3,
									amount: `${rent}`
								}
							}
						}
					]
				}
			] as unknown as SolanaSimulatedInnerInstructions;

			const unwrapped = {
				kind: 'receive',
				amount: rent,
				tokenAddress: WSOL_TOKEN.address,
				decimals: WSOL_TOKEN.decimals,
				counterparty: vault,
				own: false,
				unwrapsToWallet: true
			};

			const run = async (walletAfter: bigint) => {
				vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
					systemAccount(1_000_000n),
					appAccount,
					wrapped(100_000_000n)
				]);
				vi.mocked(simulateTransactionAccounts).mockResolvedValue(
					simulated({
						accounts: [systemAccount(walletAfter), null, wrapped(100_000_000n - rent)],
						innerInstructions: unwrapping,
						fee
					})
				);

				return await simulateSolTransaction(params(withUnwrap));
			};

			it('should list no close when the account paid somebody else', async () => {
				const result = await run(1_000_000n + rent - fee);

				expect(result?.instructions).toStrictEqual([
					{ kind: 'route', program: application, children: [unwrapped] }
				]);
			});

			it('should list the close when the account paid the wallet too', async () => {
				const result = await run(1_000_000n + rent + rent - fee);

				expect(result?.instructions).toStrictEqual([
					{
						kind: 'route',
						program: application,
						children: [
							unwrapped,
							{
								kind: 'closeAccount',
								account: mockSolAddress2,
								program: application,
								returned: rent
							}
						]
					}
				]);
			});
		});

		// The program also has the wallet paid as much as the closed account held, out of an account
		// no application holds: a seed-derived account, a nonce account, or a token account handing
		// over its excess lamports. That inflow is the payout's, and only what the wallet gains
		// beyond it can be the close's.
		describe('next to SOL paid into the wallet out of a System or token account', () => {
			const payer = mockAtaAddress3;

			const withPayer = {
				feePayer: { address: mockSolAddress },
				instructions: [
					{
						programAddress: application,
						accounts: [
							{ address: mockSolAddress2, role: AccountRole.WRITABLE },
							{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER },
							{ address: payer, role: AccountRole.WRITABLE }
						]
					}
				]
			} as unknown as CompilableTransactionMessage;

			const SYSTEM = '11111111111111111111111111111111';

			const withSeed = {
				program: 'system',
				programId: SYSTEM,
				parsed: {
					type: 'transferWithSeed',
					info: {
						source: payer,
						sourceBase: mockSolAddress3,
						destination: mockSolAddress,
						lamports: Number(rent),
						sourceSeed: 'vault',
						sourceOwner: SYSTEM
					}
				}
			};

			const fromNonce = {
				program: 'system',
				programId: SYSTEM,
				parsed: {
					type: 'withdrawFromNonce',
					info: {
						nonceAccount: payer,
						destination: mockSolAddress,
						nonceAuthority: mockSolAddress3,
						lamports: Number(rent)
					}
				}
			};

			const excess = {
				program: 'spl-token',
				programId: TOKEN_PROGRAM_ADDRESS,
				parsed: {
					type: 'withdrawExcessLamports',
					info: { source: payer, destination: mockSolAddress, authority: mockSolAddress3 }
				}
			};

			// A token account holds its excess on top of its rent, and hands over that alone.
			const run = async ({ payout, walletAfter }: { payout: object; walletAfter: bigint }) => {
				const fromToken = payout === excess;
				const tokenHolding = tokenAccount({ owner: mockSolAddress3, amount: ZERO });

				vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
					systemAccount(1_000_000n),
					appAccount,
					fromToken
						? ({
								...tokenHolding,
								lamports: 2_039_280n + rent
							} as unknown as SolanaParsedAccountsInfo[number])
						: systemAccount(100_000_000n)
				]);
				vi.mocked(simulateTransactionAccounts).mockResolvedValue(
					simulated({
						accounts: [
							systemAccount(walletAfter),
							null,
							fromToken ? tokenHolding : systemAccount(100_000_000n - rent)
						],
						innerInstructions: [
							{ index: 0, instructions: [payout] }
						] as unknown as SolanaSimulatedInnerInstructions,
						fee
					})
				);

				return await simulateSolTransaction(params(withPayer));
			};

			it.each([
				{ name: 'a seed-derived account', payout: withSeed, stated: { amount: rent } },
				{ name: 'a nonce account', payout: fromNonce, stated: { amount: rent } },
				{
					name: 'a token account handing over its excess lamports',
					payout: excess,
					stated: { withdrawsExcess: true }
				}
			])(
				'should list no close paid somebody else next to SOL paid by $name',
				async ({ payout, stated }) => {
					const result = await run({ payout, walletAfter: 1_000_000n + rent - fee });

					expect(result?.instructions).toStrictEqual([
						{
							kind: 'route',
							program: application,
							children: [{ kind: 'receive', ...stated, counterparty: payer, own: false }]
						}
					]);
				}
			);

			it.each([
				{ name: 'a seed-derived account', payout: withSeed },
				{ name: 'a nonce account', payout: fromNonce }
			])(
				'should list the close when it paid the wallet next to SOL paid by $name',
				async ({ payout }) => {
					const result = await run({ payout, walletAfter: 1_000_000n + rent + rent - fee });

					expect(result?.instructions).toStrictEqual([
						{
							kind: 'route',
							program: application,
							children: [
								{ kind: 'receive', amount: rent, counterparty: payer, own: false },
								{
									kind: 'closeAccount',
									account: mockSolAddress2,
									program: application,
									returned: rent
								}
							]
						}
					]);
				}
			);
		});

		// Nothing then says where the rent went, and the instruction stays one nothing describes.
		it('should leave the instruction undescribed when the rent went elsewhere', async () => {
			const result = await run({ walletAfter: 1_000_000n - fee });

			expect(result?.instructions).toStrictEqual([{ kind: 'unknown', program: application }]);
		});
	});

	// The reserve a wrapped SOL account states for itself tells its amount apart from lamports paid in
	// that no sync counted yet, which a sync in the message folds in.
	it('should read what a wrapped SOL account held unsynced going in from the reserve it states', async () => {
		const application = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
		const fee = 5_000n;
		const wrapped = mockAtaAddress3;

		const wrappedAccount = ({ lamports, amount }: { lamports: bigint; amount: bigint }) =>
			({
				executable: false,
				lamports,
				owner: TOKEN_PROGRAM_ADDRESS,
				space: 165n,
				data: {
					parsed: {
						type: 'account',
						info: {
							mint: WSOL_TOKEN.address,
							owner: mockSolAddress,
							isNative: true,
							tokenAmount: { amount: `${amount}`, decimals: 9 },
							rentExemptReserve: { amount: '2039280', decimals: 9 }
						}
					}
				}
			}) as unknown as SolanaParsedAccountsInfo[number];

		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
			systemAccount(1_000_000n),
			wrappedAccount({ lamports: 2_051_280n, amount: 7_000n })
		]);
		vi.mocked(simulateTransactionAccounts).mockResolvedValue(
			simulated({
				accounts: [
					systemAccount(1_000_000n + 12_000n - fee),
					wrappedAccount({ lamports: 2_039_280n, amount: ZERO })
				],
				innerInstructions: [
					{
						index: 0,
						instructions: [
							{
								program: 'spl-token',
								programId: TOKEN_PROGRAM_ADDRESS,
								parsed: { type: 'syncNative', info: { account: wrapped } }
							},
							{
								program: 'spl-token',
								programId: TOKEN_PROGRAM_ADDRESS,
								parsed: {
									type: 'unwrapLamports',
									info: { source: wrapped, destination: mockSolAddress, authority: mockSolAddress }
								}
							}
						]
					}
				] as unknown as SolanaSimulatedInnerInstructions,
				fee
			})
		);

		const result = await simulateSolTransaction(
			params({
				feePayer: { address: mockSolAddress },
				instructions: [
					{
						programAddress: application,
						accounts: [
							{ address: wrapped, role: AccountRole.WRITABLE },
							{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER }
						]
					}
				]
			} as unknown as CompilableTransactionMessage)
		);

		const unwrapped = (result?.instructions ?? [])
			.flatMap(({ children = [] }) => children)
			.find(({ unwrapsToWallet }) => unwrapsToWallet === true);

		expect(unwrapped?.amount).toBe(12_000n);
	});

	it('should keep an empty list for a run with nothing to list', async () => {
		const accountAt = ({ addresses }: { addresses: SolAddress[] }) =>
			addresses.map((account) =>
				account === mockAtaAddress
					? tokenAccount({ owner: mockSolAddress, amount: ZERO })
					: systemAccount(1_000_000n)
			);

		vi.mocked(getMultipleAccountsInfo).mockImplementation((params) =>
			Promise.resolve(accountAt(params))
		);
		vi.mocked(simulateTransactionAccounts).mockImplementation((params) =>
			Promise.resolve(simulated({ accounts: accountAt(params) }))
		);

		const transactionMessage = pipe(
			createTransactionMessage({ version: 0 }),
			(tx) => setTransactionMessageFeePayer(address(mockSolAddress), tx),
			(tx) =>
				setTransactionMessageLifetimeUsingBlockhash(
					{
						blockhash: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
						lastValidBlockHeight: 100n
					},
					tx
				),
			(tx) =>
				appendTransactionMessageInstruction(
					getCreateAssociatedTokenIdempotentInstruction({
						payer: createNoopSigner(address(mockSolAddress)),
						ata: address(mockAtaAddress),
						owner: address(mockSolAddress),
						mint: address(mockSplAddress)
					}),
					tx
				)
		);

		const result = await simulateSolTransaction(params(transactionMessage));

		expect(result?.instructions).toStrictEqual([]);
	});

	describe('transfer parties', () => {
		it('should derive the lists from the transfers made inside cross-program invocations', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				null,
				tokenAccount({ owner: mockSolAddress, amount: 5_000n })
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [null, tokenAccount({ owner: mockSolAddress, amount: 4_000n })],
					innerInstructions: innerTransfer({
						source: mockAtaAddress,
						destination: mockSolAddress2
					})
				})
			);

			const result = await simulateSolTransaction(params(message([mockAtaAddress])));

			expect(result?.parties).toEqual({
				sources: [{ address: mockAtaAddress, owner: mockSolAddress, own: true }],
				destinations: [{ address: mockSolAddress2, own: false }],
				partial: false
			});
		});

		// The run reports the state after the transaction, where an address closed and opened for the
		// user within it is theirs. A transfer made from it before that was somebody else's.
		it('should read whose an account was at the transfer, not after the transaction', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				null,
				tokenAccount({ owner: mockSolAddress2, amount: 1_000n })
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [null, tokenAccount({ owner: mockSolAddress, amount: ZERO })],
					innerInstructions: [
						{
							index: 0,
							instructions: [
								{
									program: 'spl-token',
									programId: address(TOKEN_PROGRAM_ADDRESS),
									parsed: {
										type: 'transfer',
										info: {
											source: mockAtaAddress,
											destination: mockAtaAddress2,
											authority: mockSolAddress2,
											amount: '1000'
										}
									}
								},
								{
									program: 'spl-token',
									programId: address(TOKEN_PROGRAM_ADDRESS),
									parsed: {
										type: 'closeAccount',
										info: {
											account: mockAtaAddress,
											destination: mockSolAddress2,
											owner: mockSolAddress2
										}
									}
								},
								{
									program: 'spl-token',
									programId: address(TOKEN_PROGRAM_ADDRESS),
									parsed: {
										type: 'initializeAccount3',
										info: { account: mockAtaAddress, mint: mockSplAddress, owner: mockSolAddress }
									}
								}
							]
						}
					]
				})
			);

			const result = await simulateSolTransaction(params(message([mockAtaAddress])));

			expect(result?.parties).toEqual({ sources: [], destinations: [], partial: false });
		});

		// A close ends the account, and until something opens the address again nothing of the
		// user's is there: SOL leaving it is not theirs, whoever held the account before.
		it('should not list an address the user closed as a source of what leaves it', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				null,
				tokenAccount({ owner: mockSolAddress, amount: ZERO })
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [null, null],
					innerInstructions: [
						{
							index: 0,
							instructions: [
								{
									program: 'spl-token',
									programId: address(TOKEN_PROGRAM_ADDRESS),
									parsed: {
										type: 'closeAccount',
										info: {
											account: mockAtaAddress,
											destination: mockSolAddress,
											owner: mockSolAddress
										}
									}
								},
								{
									program: 'system',
									programId: address(SYSTEM_PROGRAM_ADDRESS),
									parsed: {
										type: 'transfer',
										info: { source: mockAtaAddress, destination: mockSolAddress2, lamports: 1_000 }
									}
								}
							]
						}
					]
				})
			);

			const result = await simulateSolTransaction(params(message([mockAtaAddress])));

			expect(result?.parties.sources).toEqual([]);
		});

		// Nothing is open at an address the message opens only later, so nothing of the user's can
		// leave it before then, even when the account opened there is theirs.
		it('should not list an address as a source of what leaves it before its opening', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([null, null]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [null, tokenAccount({ owner: mockSolAddress, amount: ZERO })],
					innerInstructions: [
						{
							index: 0,
							instructions: [
								{
									program: 'system',
									programId: address(SYSTEM_PROGRAM_ADDRESS),
									parsed: {
										type: 'transfer',
										info: { source: mockAtaAddress, destination: mockSolAddress2, lamports: 1_000 }
									}
								},
								{
									program: 'spl-token',
									programId: address(TOKEN_PROGRAM_ADDRESS),
									parsed: {
										type: 'initializeAccount3',
										info: { account: mockAtaAddress, mint: mockSplAddress, owner: mockSolAddress }
									}
								}
							]
						}
					]
				})
			);

			const result = await simulateSolTransaction(params(message([mockAtaAddress])));

			expect(result?.parties.sources).toEqual([]);
		});

		it('should not mark the lists partial when the simulation supplied them', async () => {
			const result = await simulateSolTransaction(params(message([])));

			expect(result?.parties).toEqual({ sources: [], destinations: [], partial: false });
		});

		it('should keep a counterparty out of the sources of a leg it pays into', async () => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				null,
				tokenAccount({ owner: mockSolAddress, amount: ZERO })
			]);
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [null, tokenAccount({ owner: mockSolAddress, amount: 1_000n })],
					// The user receives here: a pool pays into an account of theirs.
					innerInstructions: innerTransfer({
						source: mockSolAddress2,
						destination: mockAtaAddress
					})
				})
			);

			const result = await simulateSolTransaction(params(message([mockAtaAddress])));

			expect(result?.parties).toEqual({
				sources: [],
				destinations: [{ address: mockAtaAddress, owner: mockSolAddress, own: true }],
				partial: false
			});
		});
	});

	describe('unread programs', () => {
		// Calls the run makes inside a router, handed over raw: a router's own call and one to a
		// program the wallet does not know.
		const nested = (programs: SolAddress[]) =>
			[
				{
					index: 0,
					instructions: programs.map((programId) => ({ programId, accounts: [], data: '' }))
				}
			] as unknown as SolanaSimulatedInnerInstructions;

		const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

		// A message calling one program with the wallet, the way a dApp hands over a routed swap.
		const calling = (program: SolAddress): CompilableTransactionMessage =>
			({
				feePayer: { address: mockSolAddress },
				instructions: [
					{
						programAddress: program,
						accounts: [{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER }],
						data: new Uint8Array([1])
					}
				]
			}) as unknown as CompilableTransactionMessage;

		beforeEach(() => {
			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([systemAccount(1_000_000n)]);
		});

		it('should name a program a nested call reaches that is not among the known ones', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(994_000n)],
					innerInstructions: nested([JUPITER, STAKE_PROGRAM_ADDRESS])
				})
			);

			const result = await simulateSolTransaction(params(calling(JUPITER)));

			expect(result?.unreadPrograms).toEqual([STAKE_PROGRAM_ADDRESS]);
		});

		it('should name none when every nested call reaches a known program', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(994_000n)],
					innerInstructions: nested([JUPITER, SYSTEM_PROGRAM_ADDRESS])
				})
			);

			const result = await simulateSolTransaction(params(calling(JUPITER)));

			expect(result?.unreadPrograms).toEqual([]);
		});

		// One lamport out of the wallet is a line, and the line accounts for the whole instruction;
		// the pool it then calls is a known one.
		it('should name a program the message calls itself whose run makes one transfer of the wallet', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(993_999n)],
					innerInstructions: [
						{
							index: 0,
							instructions: [
								{
									program: 'system',
									programId: SYSTEM_PROGRAM_ADDRESS,
									parsed: {
										type: 'transfer',
										info: { source: mockSolAddress, destination: mockSolAddress2, lamports: 1 }
									},
									stackHeight: 2
								},
								{
									programId: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
									accounts: [],
									data: '',
									stackHeight: 2
								}
							]
						}
					] as unknown as SolanaSimulatedInnerInstructions
				})
			);

			const result = await simulateSolTransaction(params(calling(mockSolAddress4)));

			expect(result?.instructions?.some(({ kind }) => kind === 'unknown')).toBeFalsy();
			expect(result?.unreadPrograms).toEqual([mockSolAddress4]);
		});

		// A withdrawal from a position the wallet owns: nothing paid to the user's account, which is
		// the line that accounts for the instruction, and the rest paid into somebody else's.
		describe('a known pool that, called with the wallet, pays out of its vault elsewhere', () => {
			const WHIRLPOOL = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';

			const withdrawal = {
				programAddress: WHIRLPOOL,
				accounts: [
					{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER },
					{ address: mockAtaAddress, role: AccountRole.WRITABLE },
					{ address: mockAtaAddress2, role: AccountRole.WRITABLE },
					{ address: mockAtaAddress3, role: AccountRole.WRITABLE }
				],
				data: new Uint8Array([1])
			};

			beforeEach(() => {
				vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
					systemAccount(1_000_000n),
					tokenAccount({ owner: mockSolAddress, amount: ZERO }),
					tokenAccount({ owner: mockSolAddress2, amount: 1_000_000_000n }),
					tokenAccount({ owner: mockSolAddress3, amount: ZERO })
				]);
				vi.mocked(simulateTransactionAccounts).mockResolvedValue(
					simulated({
						accounts: [
							systemAccount(995_000n),
							tokenAccount({ owner: mockSolAddress, amount: ZERO }),
							tokenAccount({ owner: mockSolAddress2, amount: 750_000_000n }),
							tokenAccount({ owner: mockSolAddress3, amount: 250_000_000n })
						],
						innerInstructions: [
							{
								index: 0,
								instructions: [mockAtaAddress, mockAtaAddress3].map((destination, leg) => ({
									program: 'spl-token',
									programId: TOKEN_PROGRAM_ADDRESS,
									parsed: {
										type: 'transfer',
										info: {
											source: mockAtaAddress2,
											destination,
											authority: mockSolAddress2,
											amount: leg === 0 ? '0' : '250000000'
										}
									},
									stackHeight: 2
								}))
							}
						] as unknown as SolanaSimulatedInnerInstructions
					})
				);
			});

			it('should name the pool', async () => {
				const result = await simulateSolTransaction(
					params({
						feePayer: { address: mockSolAddress },
						instructions: [withdrawal]
					} as unknown as CompilableTransactionMessage)
				);

				expect(result?.instructions?.some(({ kind }) => kind === 'unknown')).toBeFalsy();
				expect(result?.preview?.tokenDeltas ?? []).toEqual([]);
				expect(result?.unreadPrograms).toEqual([WHIRLPOOL]);
			});

			// The notice names both kinds in the order the run reaches them.
			it('should name the pool before a program OISY cannot read that a later instruction calls', async () => {
				const result = await simulateSolTransaction(
					params({
						feePayer: { address: mockSolAddress },
						instructions: [
							withdrawal,
							{ programAddress: mockSolAddress4, accounts: [], data: new Uint8Array([1]) }
						]
					} as unknown as CompilableTransactionMessage)
				);

				expect(result?.unreadPrograms).toEqual([WHIRLPOOL, mockSolAddress4]);
			});
		});

		it('should yield nothing when a nested call does not name its program', async () => {
			vi.mocked(simulateTransactionAccounts).mockResolvedValue(
				simulated({
					accounts: [systemAccount(994_000n)],
					innerInstructions: [
						{ index: 0, instructions: [{ programIdIndex: 3, accounts: [], data: '' }] }
					] as unknown as SolanaSimulatedInnerInstructions
				})
			);

			const result = await simulateSolTransaction(params(message([])));

			expect(result).toBeUndefined();
		});
	});
});
