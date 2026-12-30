import { JUP_TOKEN } from '$env/tokens/tokens-spl/tokens.jup.env';
import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { ZERO } from '$lib/constants/app.constants';
import { ATA_SIZE } from '$sol/constants/ata.constants';
import {
	BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS,
	STAKE_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS,
	VOTE_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import type { MappedSolTransaction } from '$sol/types/sol-transaction';
import * as solInstructionsUtils from '$sol/utils/sol-instructions.utils';
import {
	countSolRequiredSignatures,
	isSolCompiledTransactionMessage,
	isSolTransactionMessageWithDurableNonce,
	mapSolTransactionMessage,
	parseSolBase64TransactionMessage
} from '$sol/utils/sol-transactions.utils';
import { bn1Bi, bn3Bi } from '$tests/mocks/balances.mock';
import {
	createMockSolBase64Transaction,
	createMockSolCompiledTransactionMessageBytes,
	mockSolAdvanceNonceLayouts,
	mockSolParsedTransactionMessage
} from '$tests/mocks/sol-transactions.mock';
import {
	mockAtaAddress,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3
} from '$tests/mocks/sol.mock';
import {
	getRequestUnitsInstruction,
	getSetComputeUnitLimitInstruction,
	getSetComputeUnitPriceInstruction
} from '@solana-program/compute-budget';
import {
	getInitializeCheckedInstruction,
	getInitializeInstruction,
	getSetLockupInstruction,
	getWithdrawInstruction
} from '@solana-program/stake';
import {
	getCreateAccountInstruction,
	getCreateAccountWithSeedInstruction,
	getTransferSolInstruction
} from '@solana-program/system';
import {
	AuthorityType,
	getApproveCheckedInstruction,
	getApproveInstruction,
	getBatchInstruction,
	getBurnInstruction,
	getCloseAccountInstruction,
	getInitializeAccount3Instruction,
	getInitializeAccountInstruction,
	getInitializeMint2Instruction,
	getSetAuthorityInstruction,
	getTransferCheckedInstruction
} from '@solana-program/token';
import {
	getApproveInstruction as getToken2022ApproveInstruction,
	getBatchInstruction as getToken2022BatchInstruction,
	getBurnInstruction as getToken2022BurnInstruction,
	getSetAuthorityInstruction as getToken2022SetAuthorityInstruction,
	getTransferCheckedInstruction as getToken2022TransferCheckedInstruction,
	AuthorityType as Token2022AuthorityType
} from '@solana-program/token-2022';
import {
	AccountRole,
	address,
	appendTransactionMessageInstructions,
	blockhash,
	compileTransaction,
	createNoopSigner,
	createSolanaRpc,
	createTransactionMessage,
	getBase64Decoder,
	getBase64EncodedWireTransaction,
	getBase64Encoder,
	getCompiledTransactionMessageEncoder,
	getTransactionEncoder,
	pipe,
	setTransactionMessageConfig,
	setTransactionMessageFeePayer,
	setTransactionMessageLifetimeUsingBlockhash,
	type Instruction,
	type SignaturesMap,
	type TransactionMessage,
	type TransactionMessageBytes,
	type V1TransactionConfig
} from '@solana/kit';
import type { MockInstance } from 'vitest';

describe('sol-transactions.utils', () => {
	describe('mapSolTransactionMessage', () => {
		const [instruction1, instruction2, instruction3] = mockSolParsedTransactionMessage.instructions;
		const mockParams: TransactionMessage = {
			...mockSolParsedTransactionMessage,
			instructions: [instruction1, instruction2, instruction3]
		};

		let spyMapSolInstruction: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();

			spyMapSolInstruction = vi.spyOn(solInstructionsUtils, 'mapSolInstruction');
		});

		it('should map a sol transaction message', () => {
			// The message's close names the signer as its destination, so it states nothing rather
			// than failing closed. Passing anybody else here is covered in `mapSolInstruction`. Its
			// creation is funded with the reserve the chain charged when it was recorded.
			expect(
				mapSolTransactionMessage({
					transactionMessage: mockSolParsedTransactionMessage,
					userAddress: '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q',
					rentExemptMinimum: 2_039_280n
				})
			).toStrictEqual({
				amount: 2044380n,
				unreviewed: true,
				destination: 'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
				payer: '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q',
				source: '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q',
				prioritizationFee: 238_217n,
				computeUnitLimit: 152_343n
			});
		});

		it('should handle empty instructions', () => {
			expect(
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions: [] }
				})
			).toStrictEqual({ amount: undefined });

			expect(spyMapSolInstruction).not.toHaveBeenCalled();
		});

		it('should map a single instruction with full fields', () => {
			const expected: MappedSolTransaction = {
				amount: 125n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				payer: mockSolAddress3
			};

			spyMapSolInstruction.mockReturnValue(expected);

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1]
					}
				})
			).toStrictEqual(expected);

			expect(spyMapSolInstruction).toHaveBeenCalledExactlyOnceWith({
				instruction: instruction1,
				userAddress: undefined,
				returnsToWallet: false,
				initialised: false
			});
		});

		it('should hold every instruction to the reserve it is given', () => {
			spyMapSolInstruction.mockReturnValue({ amount: undefined });

			mapSolTransactionMessage({ transactionMessage: mockParams, rentExemptMinimum: 1_488_440n });

			expect(spyMapSolInstruction).toHaveBeenCalledTimes(3);

			[instruction1, instruction2, instruction3].forEach((instruction, index) =>
				expect(spyMapSolInstruction).toHaveBeenNthCalledWith(index + 1, {
					instruction,
					userAddress: undefined,
					rentExemptMinimum: 1_488_440n,
					returnsToWallet: false,
					initialised: false
				})
			);
		});

		it('should sum amounts across multiple instructions', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 100n })
				.mockReturnValueOnce({ amount: 250n })
				.mockReturnValueOnce({ amount: 50n });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: 400n
			});

			expect(spyMapSolInstruction).toHaveBeenCalledTimes(3);
			expect(spyMapSolInstruction).toHaveBeenNthCalledWith(1, {
				instruction: instruction1,
				userAddress: undefined,
				returnsToWallet: false,
				initialised: false
			});
			expect(spyMapSolInstruction).toHaveBeenNthCalledWith(2, {
				instruction: instruction2,
				userAddress: undefined,
				returnsToWallet: false,
				initialised: false
			});
			expect(spyMapSolInstruction).toHaveBeenNthCalledWith(3, {
				instruction: instruction3,
				userAddress: undefined,
				returnsToWallet: false,
				initialised: false
			});
		});

		it('should propagate the tokenAddress of an SPL token instruction', () => {
			spyMapSolInstruction.mockReturnValueOnce({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: mockSolAddress3
			});

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1]
					}
				})
			).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: mockSolAddress3
			});
		});

		it('should propagate the isApproval flag of an approval instruction', () => {
			spyMapSolInstruction.mockReturnValueOnce({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				isApproval: true
			});

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1]
					}
				})
			).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				isApproval: true
			});
		});

		it('should flag a transaction as ambiguous when it bundles a transfer and an approval', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({
					amount: 100n,
					source: mockSolAddress,
					destination: mockSolAddress2,
					tokenAddress: mockSolAddress3
				})
				.mockReturnValueOnce({
					amount: ZERO,
					source: mockSolAddress,
					destination: mockSolAddress2,
					tokenAddress: mockSolAddress3,
					isApproval: true
				});

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: mockSolAddress3,
				isApproval: true,
				ambiguous: true
			});
		});

		it('should flag a transaction as ambiguous when it bundles different SPL mints', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 1n, tokenAddress: mockSolAddress2 })
				.mockReturnValueOnce({ amount: 2n, tokenAddress: mockSolAddress3 });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual(expect.objectContaining({ ambiguous: true }));
		});

		it('should flag a transaction as ambiguous when it mixes an SPL token with a native movement', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 5n, tokenAddress: mockSolAddress2 })
				.mockReturnValueOnce({ amount: 10n });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual(expect.objectContaining({ ambiguous: true }));
		});

		it('should not flag ignored setup instructions before a reviewed transfer as ambiguous', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined })
				.mockReturnValueOnce({ amount: undefined })
				.mockReturnValueOnce({
					amount: 5100n,
					source: mockSolAddress,
					destination: mockSolAddress2
				});

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2, instruction3]
					}
				})
			).toStrictEqual({
				amount: 5100n,
				source: mockSolAddress,
				destination: mockSolAddress2
			});
		});

		it('should surface an unreviewed instruction as a warning, not reject it', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({
					amount: 1n,
					source: mockSolAddress,
					destination: mockSolAddress2
				})
				.mockReturnValueOnce({ amount: undefined, unreviewed: true });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({
				amount: 1n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				unreviewed: true
			});
		});

		it('should surface a wholly unreviewed transaction as unreviewed without an amount', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined, unreviewed: true })
				.mockReturnValueOnce({ amount: undefined, unreviewed: true });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({ amount: undefined, unreviewed: true });
		});

		it('should not report a prioritization fee when no compute budget is requested', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 1n })
				.mockReturnValueOnce({ amount: undefined });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({ amount: 1n });
		});

		it('should report a prioritization fee from a compute unit price alone', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined, computeUnitPrice: 1_000_000n })
				.mockReturnValueOnce({ amount: 1n });

			// no explicit limit, so the runtime default of 200_000 compute units per instruction
			// applies to both instructions
			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({ amount: 1n, prioritizationFee: 400_000n, computeUnitLimit: 400_000n });
		});

		it('should report a prioritization fee from a compute unit price and limit', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined, computeUnitPrice: 1_000_000n })
				.mockReturnValueOnce({ amount: undefined, computeUnitLimit: 50_000n })
				.mockReturnValueOnce({ amount: 1n });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: 1n,
				prioritizationFee: 50_000n,
				computeUnitLimit: 50_000n
			});
		});

		it('should report a balance-draining prioritization fee alongside a modest transfer', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined, computeUnitPrice: 1_000_000_000_000n })
				.mockReturnValueOnce({ amount: undefined, computeUnitLimit: 1_400_000n })
				.mockReturnValueOnce({
					amount: 1_000n,
					source: mockSolAddress,
					destination: mockSolAddress2
				});

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: 1_000n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				prioritizationFee: 1_400_000_000_000n,
				computeUnitLimit: 1_400_000n
			});
		});

		it('should propagate an instruction that declares itself unpriceable as ambiguous', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined, ambiguous: true })
				.mockReturnValueOnce({ amount: 1n });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({ amount: 1n, ambiguous: true });
		});

		it('should surface the prioritization fee of a transfer that hides one behind a dust amount', () => {
			// the surrounding suite stubs the instruction mapper; this case exercises the real one
			spyMapSolInstruction.mockRestore();

			const instructions = [
				getSetComputeUnitLimitInstruction({ units: 1_400_000 }),
				getSetComputeUnitPriceInstruction({ microLamports: 714_285_715 }),
				getTransferSolInstruction({
					source: createNoopSigner(address(mockSolAddress)),
					destination: address(mockSolAddress2),
					amount: 1n
				})
			];

			// The transfer is worth 1 lamport, while the compute budget claims 1_000_000_001 lamports
			// on top of the 5_000 lamport base fee
			expect(
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions }
				})
			).toStrictEqual({
				amount: 1n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				prioritizationFee: 1_000_000_001n,
				computeUnitLimit: 1_400_000n
			});
		});

		it('should refuse a System-owned account creation bundled behind a dust transfer', () => {
			// the surrounding suite stubs the instruction mapper; this case exercises the real one
			spyMapSolInstruction.mockRestore();

			// The shape reported as a way to take SOL: the creation funds a key the dApp holds, the
			// transfer is worth a single lamport and exists to give the summary a destination to show.
			// Summed, the two read as one 1.000000001 SOL send to the transfer's destination.
			const instructions = [
				getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress3)),
					lamports: 1_000_000_000n,
					space: ZERO,
					programAddress: address(SYSTEM_PROGRAM_ADDRESS)
				}),
				getTransferSolInstruction({
					source: createNoopSigner(address(mockSolAddress)),
					destination: address(mockSolAddress2),
					amount: 1n
				})
			];

			const mapped = mapSolTransactionMessage({
				transactionMessage: { ...mockSolParsedTransactionMessage, instructions }
			});

			expect(mapped).toStrictEqual({
				amount: 1n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				ambiguous: true
			});

			// The lamports of the creation are not folded into the transfer the review shows.
			expect(mapped.amount).not.toBe(1_000_000_001n);
		});

		it('should refuse a System-owned account creation that states nothing else', () => {
			// the surrounding suite stubs the instruction mapper; this case exercises the real one
			spyMapSolInstruction.mockRestore();

			// Without a transfer beside it there is no conflict to notice, so the refusal has to come
			// from the instruction itself.
			const instructions = [
				getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress3)),
					lamports: 1_000_000_000n,
					space: ZERO,
					programAddress: address(SYSTEM_PROGRAM_ADDRESS)
				})
			];

			expect(
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions }
				})
			).toStrictEqual({ amount: undefined, ambiguous: true });
		});

		it('should refuse a creation that opens the wallet itself for a program, paid by the dApp', () => {
			// the surrounding suite stubs the instruction mapper; this case exercises the real one
			spyMapSolInstruction.mockRestore();

			// Funded with exactly its rent and paid by someone else, it reads as nothing the user pays
			// for, so the refusal has to come from the address it opens.
			const instructions = [
				getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress2)),
					newAccount: createNoopSigner(address(mockSolAddress)),
					lamports: 1_666_240n,
					space: 200n,
					programAddress: address(STAKE_PROGRAM_ADDRESS)
				})
			];

			expect(
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions },
					userAddress: mockSolAddress,
					rentExemptMinimum: 1_488_440n
				})
			).toStrictEqual({ amount: undefined, ambiguous: true });
		});

		it('should refuse a stake withdrawal that pays anywhere but the wallet', () => {
			// the surrounding suite stubs the instruction mapper; this case exercises the real one
			spyMapSolInstruction.mockRestore();

			// The stake account is not the wallet, so neither what leaves it nor where it goes appears
			// on the review: the refusal has to come from the instruction itself.
			const instructions = [
				getWithdrawInstruction({
					stake: address(mockSolAddress3),
					recipient: address(mockSolAddress2),
					withdrawAuthority: createNoopSigner(address(mockSolAddress)),
					args: 10_000_000_000n
				})
			];

			expect(
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions },
					userAddress: mockSolAddress
				})
			).toStrictEqual({ amount: undefined, ambiguous: true });
		});

		it('should state a stake withdrawal that pays the wallet', () => {
			// the surrounding suite stubs the instruction mapper; this case exercises the real one
			spyMapSolInstruction.mockRestore();

			const instructions = [
				getWithdrawInstruction({
					stake: address(mockSolAddress3),
					recipient: address(mockSolAddress),
					withdrawAuthority: createNoopSigner(address(mockSolAddress)),
					args: 10_000_000_000n
				})
			];

			expect(
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions },
					userAddress: mockSolAddress
				})
			).toStrictEqual({
				amount: 10_000_000_000n,
				source: mockSolAddress3,
				destination: mockSolAddress
			});
		});

		// A dApp wraps the SOL a trade spends by funding the wrapped SOL account it opens with it, and
		// closes the account back to the wallet at the end. Raydium opens it at a seed-derived address.
		describe('a wrapped SOL account the message closes back to the wallet', () => {
			const user = mockSolAddress;
			const account = mockAtaAddress;
			const reserve = 2_039_280n;
			const funding = 1_002_039_280n;

			beforeEach(() => {
				// the surrounding suite stubs the instruction mapper; these cases exercise the real one
				spyMapSolInstruction.mockRestore();
			});

			const seeded = ({ amount = funding, space = ATA_SIZE } = {}) =>
				getCreateAccountWithSeedInstruction({
					payer: createNoopSigner(address(user)),
					newAccount: address(account),
					base: address(user),
					seed: 'wsol',
					amount,
					space,
					programAddress: address(TOKEN_PROGRAM_ADDRESS)
				});

			const plain = () =>
				getCreateAccountInstruction({
					payer: createNoopSigner(address(user)),
					newAccount: createNoopSigner(address(account)),
					lamports: funding,
					space: ATA_SIZE,
					programAddress: address(TOKEN_PROGRAM_ADDRESS)
				});

			const initialisation = ({ mint = WSOL_TOKEN.address, owner = user } = {}) =>
				getInitializeAccount3Instruction({
					account: address(account),
					mint: address(mint),
					owner: address(owner)
				});

			const close = () =>
				getCloseAccountInstruction({
					account: address(account),
					destination: address(user),
					owner: createNoopSigner(address(user))
				});

			const map = (instructions: Instruction[]) =>
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions },
					userAddress: user,
					rentExemptMinimum: reserve
				});

			it.each([
				{ form: 'a seed', opening: () => seeded() },
				{ form: 'a key of its own', opening: plain }
			])('should accept the funding of one opened at $form', ({ opening }) => {
				const mapped = map([opening(), initialisation(), close()]);

				expect(mapped.ambiguous).toBeUndefined();
				expect(mapped.amount).toBe(funding);
				expect(mapped.payer).toBe(user);
			});

			it('should accept one initialised by the original instruction', () => {
				expect(
					map([
						seeded(),
						getInitializeAccountInstruction({
							account: address(account),
							mint: address(WSOL_TOKEN.address),
							owner: address(user)
						}),
						close()
					]).ambiguous
				).toBeUndefined();
			});

			it('should refuse one the message does not close', () => {
				expect(map([seeded(), initialisation()]).ambiguous).toBeTruthy();
			});

			it('should refuse one closed before it is initialised', () => {
				expect(map([seeded(), close(), initialisation()]).ambiguous).toBeTruthy();
			});

			it('should refuse an account of another mint', () => {
				expect(
					map([seeded(), initialisation({ mint: JUP_TOKEN.address }), close()]).ambiguous
				).toBeTruthy();
			});

			it('should refuse an account held by someone else', () => {
				expect(
					map([seeded(), initialisation({ owner: mockSolAddress2 }), close()]).ambiguous
				).toBeTruthy();
			});

			it('should refuse an account of another size', () => {
				expect(map([seeded({ space: 170n }), initialisation(), close()]).ambiguous).toBeTruthy();
			});

			// An address closed and opened again is a second account. The close answers for the first
			// opening only, so the second one's funding still has nowhere to go.
			it('should refuse an opening at the same address that no close answers for', () => {
				expect(
					map([seeded(), initialisation(), close(), seeded(), initialisation()]).ambiguous
				).toBeTruthy();
			});

			// Without the reserve nothing separates the account's rent from the SOL it wraps, so it is
			// refused as any creation for a program is.
			it.each([
				{ form: 'a seed', opening: () => seeded() },
				{ form: 'a key of its own', opening: plain }
			])('should refuse one opened at $form without the reserve', ({ opening }) => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [opening(), initialisation(), close()]
						},
						userAddress: user
					}).ambiguous
				).toBeTruthy();
			});
		});

		// A dApp opens a token account for the user and initialises it in the same request. Left
		// uninitialised, the account is anybody's to make theirs and close.
		describe('an account the message opens for a token program', () => {
			const user = mockSolAddress;
			const account = mockSolAddress3;
			const reserve = 1_488_440n;

			beforeEach(() => {
				// the surrounding suite stubs the instruction mapper; these cases exercise the real one
				spyMapSolInstruction.mockRestore();
			});

			const opening = ({ programAddress = TOKEN_PROGRAM_ADDRESS } = {}) =>
				getCreateAccountInstruction({
					payer: createNoopSigner(address(user)),
					newAccount: createNoopSigner(address(account)),
					lamports: reserve,
					space: ATA_SIZE,
					programAddress: address(programAddress)
				});

			const initialisation = () =>
				getInitializeAccount3Instruction({
					account: address(account),
					mint: address(JUP_TOKEN.address),
					owner: address(user)
				});

			const map = (instructions: Instruction[]) =>
				mapSolTransactionMessage({
					transactionMessage: { ...mockSolParsedTransactionMessage, instructions },
					userAddress: user,
					rentExemptMinimum: reserve
				});

			it('should state the rent of one the message initialises', () => {
				const mapped = map([opening(), initialisation()]);

				expect(mapped.ambiguous).toBeUndefined();
				expect(mapped.amount).toBe(reserve);
				expect(mapped.payer).toBe(user);
			});

			it('should accept one initialised by an instruction a token batch carries', () => {
				expect(map([opening(), getBatchInstruction([initialisation()])]).ambiguous).toBeUndefined();
			});

			it('should leave one initialised as a mint to the warning that initialisation carries', () => {
				// 82 bytes, at the reserve scaled to that size.
				const mapped = map([
					getCreateAccountInstruction({
						payer: createNoopSigner(address(user)),
						newAccount: createNoopSigner(address(account)),
						lamports: 1_066_800n,
						space: 82n,
						programAddress: address(TOKEN_PROGRAM_ADDRESS)
					}),
					getInitializeMint2Instruction({
						mint: address(account),
						decimals: 6,
						mintAuthority: address(user)
					})
				]);

				expect(mapped.ambiguous).toBeUndefined();
				expect(mapped.unreviewed).toBeTruthy();
			});

			it.each([
				{ program: 'Token', programAddress: TOKEN_PROGRAM_ADDRESS },
				{ program: 'Token-2022', programAddress: TOKEN_2022_PROGRAM_ADDRESS }
			])(
				'should refuse one for the $program program the message leaves uninitialised',
				({ programAddress }) => {
					expect(map([opening({ programAddress })])).toStrictEqual({
						amount: undefined,
						ambiguous: true
					});
				}
			);

			// Sized as the request likes: 10 MiB at its exact rent, with nothing else in the message
			// that OISY cannot read, so nothing else would hold it.
			it('should refuse a large Token-2022 one opened at a seed and left uninitialised', () => {
				expect(
					map([
						getCreateAccountWithSeedInstruction({
							payer: createNoopSigner(address(user)),
							newAccount: address(account),
							base: address(user),
							seed: 'vault',
							amount: 53_268_311_040n,
							space: 10_485_760n,
							programAddress: address(TOKEN_2022_PROGRAM_ADDRESS)
						})
					])
				).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should refuse one initialised by the other token program', () => {
				expect(
					map([opening({ programAddress: TOKEN_2022_PROGRAM_ADDRESS }), initialisation()]).ambiguous
				).toBeTruthy();
			});

			// An address closed and opened again is a second account, which the first initialisation
			// does not set up.
			it('should refuse a second opening at the address that nothing initialises', () => {
				expect(
					map([
						opening(),
						initialisation(),
						getCloseAccountInstruction({
							account: address(account),
							destination: address(user),
							owner: createNoopSigner(address(user))
						}),
						opening()
					]).ambiguous
				).toBeTruthy();
			});
		});

		it('should ignore instructions with undefined amount (no change to accumulator)', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined })
				.mockReturnValueOnce({ amount: 5n })
				.mockReturnValueOnce({});

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: 5n
			});
		});

		it('should treat zero amounts correctly (sum remains accurate)', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: ZERO })
				.mockReturnValueOnce({ amount: 10n });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({ amount: 10n });
		});

		it('should handle negative amounts (deductions) as part of the sum', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 200n })
				.mockReturnValueOnce({ amount: -50n });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({ amount: 150n });
		});

		it('should keep the first defined source/destination/payer and not overwrite with later undefineds', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({
					amount: 10n,
					source: mockSolAddress,
					destination: mockSolAddress2,
					payer: mockSolAddress3
				})
				.mockReturnValueOnce({
					amount: 20n,
					source: undefined,
					destination: undefined,
					payer: undefined
				})
				.mockReturnValueOnce({ amount: 30n });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: 60n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				payer: mockSolAddress3
			});
		});

		it('should flag a transaction as ambiguous when the source changes across instructions', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: bn1Bi })
				.mockReturnValueOnce({
					amount: bn1Bi,
					source: mockSolAddress,
					destination: mockSolAddress2,
					payer: mockSolAddress3
				})
				.mockReturnValueOnce({ amount: bn1Bi, source: mockAtaAddress });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: bn3Bi,
				source: mockAtaAddress,
				destination: mockSolAddress2,
				payer: mockSolAddress3,
				ambiguous: true
			});
		});

		it('should flag a transaction as ambiguous when the destination changes across instructions', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: bn1Bi })
				.mockReturnValueOnce({
					amount: bn1Bi,
					source: mockSolAddress,
					destination: mockSolAddress2,
					payer: mockSolAddress3
				})
				.mockReturnValueOnce({ amount: bn1Bi, destination: mockAtaAddress });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: bn3Bi,
				source: mockSolAddress,
				destination: mockAtaAddress,
				payer: mockSolAddress3,
				ambiguous: true
			});
		});

		it('should flag a transaction as ambiguous when the payer changes across instructions', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: bn1Bi })
				.mockReturnValueOnce({
					amount: bn1Bi,
					source: mockSolAddress,
					destination: mockSolAddress2,
					payer: mockSolAddress3
				})
				.mockReturnValueOnce({ amount: bn1Bi, payer: mockAtaAddress });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: bn3Bi,
				source: mockSolAddress,
				destination: mockSolAddress2,
				payer: mockAtaAddress,
				ambiguous: true
			});
		});

		it('should flag an attacker transfer hidden behind a benign trailing transfer as ambiguous', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 9n, source: mockSolAddress, destination: mockSolAddress2 })
				.mockReturnValueOnce({ amount: 1n, source: mockSolAddress, destination: mockAtaAddress });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({
				amount: 10n,
				source: mockSolAddress,
				destination: mockAtaAddress,
				ambiguous: true
			});
		});

		it('should not flag repeated transfers to the same destination as ambiguous', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: 9n, source: mockSolAddress, destination: mockSolAddress2 })
				.mockReturnValueOnce({ amount: 1n, source: mockSolAddress, destination: mockSolAddress2 });

			expect(
				mapSolTransactionMessage({
					transactionMessage: {
						...mockSolParsedTransactionMessage,
						instructions: [instruction1, instruction2]
					}
				})
			).toStrictEqual({
				amount: 10n,
				source: mockSolAddress,
				destination: mockSolAddress2
			});
		});

		it('should not crash if mapSolInstruction returns an object without fields', () => {
			spyMapSolInstruction.mockReturnValue({});

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: undefined
			});
		});

		describe('with an approval', () => {
			// The real instruction mapper, since whether an instruction is an approval, and whether it
			// names its token, is decided by the instruction it decodes.
			beforeEach(() => {
				spyMapSolInstruction.mockRestore();
			});

			const approve = getApproveInstruction({
				source: address(mockAtaAddress),
				delegate: address(mockSolAddress2),
				owner: createNoopSigner(address(mockSolAddress)),
				amount: 1_000_000n
			});

			const mappedApproval = {
				amount: 1_000_000n,
				source: mockAtaAddress,
				destination: mockSolAddress2,
				isApproval: true
			};

			it('should flag an `Approve` as an approval', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: { ...mockSolParsedTransactionMessage, instructions: [approve] },
						userAddress: mockSolAddress
					})
				).toStrictEqual(mappedApproval);
			});

			it('should flag a Token-2022 `Approve` as an approval', () => {
				const token2022Approve = getToken2022ApproveInstruction({
					source: address(mockAtaAddress),
					delegate: address(mockSolAddress2),
					owner: createNoopSigner(address(mockSolAddress)),
					amount: 1_000_000n
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [token2022Approve]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual(mappedApproval);
			});

			it('should flag an `Approve` carried in a token batch as an approval', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [getBatchInstruction([approve])]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual(mappedApproval);
			});

			it('should flag an `ApproveChecked` as an approval of its mint', () => {
				const approveChecked = getApproveCheckedInstruction({
					source: address(mockAtaAddress),
					mint: address(JUP_TOKEN.address),
					delegate: address(mockSolAddress2),
					owner: createNoopSigner(address(mockSolAddress)),
					amount: 1_000_000n,
					decimals: 6
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [approveChecked]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual({ ...mappedApproval, tokenAddress: JUP_TOKEN.address });
			});
		});

		describe('with a dust transfer hiding a takeover or a burn', () => {
			// These exercise the real instruction mapper end to end, which is the point: the attack
			// lives in how a decoded instruction is reduced, not in a stubbed verdict.
			beforeEach(() => {
				spyMapSolInstruction.mockRestore();
			});

			const dustTransfer = getTransferCheckedInstruction({
				source: address(mockAtaAddress),
				mint: address(JUP_TOKEN.address),
				destination: address(mockSolAddress2),
				authority: address(mockSolAddress),
				amount: 1n,
				decimals: 6
			});

			const token2022DustTransfer = getToken2022TransferCheckedInstruction({
				source: address(mockAtaAddress),
				mint: address(JUP_TOKEN.address),
				destination: address(mockSolAddress2),
				authority: address(mockSolAddress),
				amount: 1n,
				decimals: 6
			});

			it('should reject a `SetAuthority` handing the source account to an attacker', () => {
				const setAuthority = getSetAuthorityInstruction({
					owned: address(mockAtaAddress),
					owner: address(mockSolAddress),
					authorityType: AuthorityType.AccountOwner,
					newAuthority: address(mockSolAddress3)
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [dustTransfer, setAuthority]
						}
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});

			it('should reject a `Burn` of the balance the summary does not show', () => {
				const burn = getBurnInstruction({
					account: address(mockAtaAddress),
					mint: address(JUP_TOKEN.address),
					authority: address(mockSolAddress),
					amount: 1_000_000n
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [dustTransfer, burn]
						}
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});

			it('should reject a Token-2022 `SetAuthority` handing the source account to an attacker', () => {
				const setAuthority = getToken2022SetAuthorityInstruction({
					owned: address(mockAtaAddress),
					owner: address(mockSolAddress),
					authorityType: Token2022AuthorityType.AccountOwner,
					newAuthority: address(mockSolAddress3)
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [token2022DustTransfer, setAuthority]
						}
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});

			it('should reject a Token-2022 `Burn` of the balance the summary does not show', () => {
				const burn = getToken2022BurnInstruction({
					account: address(mockAtaAddress),
					mint: address(JUP_TOKEN.address),
					authority: address(mockSolAddress),
					amount: 1_000_000n
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [token2022DustTransfer, burn]
						}
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});

			it('should reject a `SetAuthority` carried in a token batch', () => {
				const setAuthority = getSetAuthorityInstruction({
					owned: address(mockAtaAddress),
					owner: address(mockSolAddress),
					authorityType: AuthorityType.AccountOwner,
					newAuthority: address(mockSolAddress3)
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [dustTransfer, getBatchInstruction([setAuthority])]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});

			it('should reject a Token-2022 `Burn` carried in a token batch', () => {
				const burn = getToken2022BurnInstruction({
					account: address(mockAtaAddress),
					mint: address(JUP_TOKEN.address),
					authority: address(mockSolAddress),
					amount: 1_000_000n
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [token2022DustTransfer, getToken2022BatchInstruction([burn])]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});

			it('should keep a lone dust transfer signable', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [dustTransfer]
						}
					})
				).toStrictEqual({
					amount: 1n,
					source: mockAtaAddress,
					destination: mockSolAddress2,
					tokenAddress: JUP_TOKEN.address
				});
			});

			it('should read a token batch carrying a transfer as that transfer', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [getBatchInstruction([dustTransfer])]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual({
					amount: 1n,
					source: mockAtaAddress,
					destination: mockSolAddress2,
					tokenAddress: JUP_TOKEN.address
				});
			});

			it('should reject a token batch whose transfer disagrees with one the message states', () => {
				const elsewhere = getTransferCheckedInstruction({
					source: address(mockAtaAddress),
					mint: address(JUP_TOKEN.address),
					destination: address(mockSolAddress3),
					authority: address(mockSolAddress),
					amount: 5n,
					decimals: 6
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [dustTransfer, getBatchInstruction([elsewhere])]
						},
						userAddress: mockSolAddress
					})
				).toStrictEqual(expect.objectContaining({ ambiguous: true }));
			});
		});

		describe('with a stake account opened and initialised', () => {
			// These exercise the real instruction mapper end to end.
			beforeEach(() => {
				spyMapSolInstruction.mockRestore();
			});

			// A stake account is 200 bytes. With a token account's 165 costing 2_039_280 lamports, its
			// rent is 2_039_280 * (128 + 200) / (128 + 165) = 2_282_880 lamports.
			const rentExemptMinimum = 2_039_280n;

			const createStakeAccount = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress3)),
				lamports: 2_282_880n,
				space: 200n,
				programAddress: address(STAKE_PROGRAM_ADDRESS)
			});

			const initialize = ({ withdrawer }: { withdrawer: string }) =>
				getInitializeInstruction({
					stake: address(mockSolAddress3),
					arg0: { staker: address(mockSolAddress), withdrawer: address(withdrawer) },
					arg1: { unixTimestamp: ZERO, epoch: ZERO, custodian: address(SYSTEM_PROGRAM_ADDRESS) }
				});

			it('should refuse one initialised with somebody else as the withdraw authority', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [createStakeAccount, initialize({ withdrawer: mockSolAddress2 })]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					})
				).toStrictEqual({
					amount: 2_282_880n,
					payer: mockSolAddress,
					ambiguous: true
				});
			});

			it('should keep one initialised for the user signable, with the review marked incomplete', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [createStakeAccount, initialize({ withdrawer: mockSolAddress })]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					})
				).toStrictEqual({
					amount: 2_282_880n,
					payer: mockSolAddress,
					unreviewed: true
				});
			});

			it('should refuse one initialised with somebody else as both authorities by the checked form', () => {
				const initializeChecked = getInitializeCheckedInstruction({
					stake: address(mockSolAddress3),
					stakeAuthority: address(mockSolAddress2),
					withdrawAuthority: createNoopSigner(address(mockSolAddress2))
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [createStakeAccount, initializeChecked]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					})
				).toStrictEqual({
					amount: 2_282_880n,
					payer: mockSolAddress,
					ambiguous: true
				});
			});

			// While no lockup is in force the withdraw authority sets one alone, so an initialisation
			// without a lockup does not keep the account free of one.
			it('should refuse one initialised for the user and locked by the next instruction', () => {
				const setLockup = getSetLockupInstruction({
					stake: address(mockSolAddress3),
					authority: createNoopSigner(address(mockSolAddress)),
					unixTimestamp: null,
					epoch: 1_000n,
					custodian: address(mockSolAddress2)
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [
								createStakeAccount,
								initialize({ withdrawer: mockSolAddress }),
								setLockup
							]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					})
				).toStrictEqual({
					amount: 2_282_880n,
					payer: mockSolAddress,
					unreviewed: true,
					ambiguous: true
				});
			});

			it('should keep one initialised for the user by the checked form signable, with the review marked incomplete', () => {
				const initializeChecked = getInitializeCheckedInstruction({
					stake: address(mockSolAddress3),
					stakeAuthority: address(mockSolAddress),
					withdrawAuthority: createNoopSigner(address(mockSolAddress))
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [createStakeAccount, initializeChecked]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					})
				).toStrictEqual({
					amount: 2_282_880n,
					payer: mockSolAddress,
					unreviewed: true
				});
			});

			// Left uninitialised, the account names no authority yet, and whoever initialises it first
			// names one for themselves without the account's signature, then withdraws its rent.
			it('should refuse one the message leaves uninitialised', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [createStakeAccount]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					})
				).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should refuse a second one the message leaves uninitialised next to one it initialises', () => {
				const secondStakeAccount = getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress2)),
					lamports: 2_282_880n,
					space: 200n,
					programAddress: address(STAKE_PROGRAM_ADDRESS)
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: {
							...mockSolParsedTransactionMessage,
							instructions: [
								createStakeAccount,
								initialize({ withdrawer: mockSolAddress }),
								secondStakeAccount
							]
						},
						userAddress: mockSolAddress,
						rentExemptMinimum
					}).ambiguous
				).toBeTruthy();
			});
		});

		// The review reads neither program, so nothing in a message can show one of their accounts set
		// up for the user. Each at the reserve scaled to its size.
		it.each([
			{ program: 'Vote', programAddress: VOTE_PROGRAM_ADDRESS, space: 3_762n, rent: 19_761_200n },
			{
				program: 'upgradeable loader',
				programAddress: BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS,
				space: 37n,
				rent: 838_200n
			}
		])(
			'should refuse an account opened for the $program program',
			({ programAddress, space, rent }) => {
				// the surrounding suite stubs the instruction mapper; this case exercises the real one
				spyMapSolInstruction.mockRestore();

				const instructions = [
					getCreateAccountInstruction({
						payer: createNoopSigner(address(mockSolAddress)),
						newAccount: createNoopSigner(address(mockSolAddress3)),
						lamports: rent,
						space,
						programAddress: address(programAddress)
					})
				];

				expect(
					mapSolTransactionMessage({
						transactionMessage: { ...mockSolParsedTransactionMessage, instructions },
						userAddress: mockSolAddress,
						rentExemptMinimum: 1_488_440n
					})
				).toStrictEqual({ amount: undefined, ambiguous: true });
			}
		);

		describe('with a version 1 message', () => {
			// The real instruction mapper, so that a Compute Budget instruction is priced as it would
			// be in an older message.
			beforeEach(() => {
				spyMapSolInstruction.mockRestore();
			});

			const transfer = getTransferSolInstruction({
				source: createNoopSigner(address(mockSolAddress)),
				destination: address(mockSolAddress2),
				amount: 1n
			});

			const mappedTransfer = {
				amount: 1n,
				source: mockSolAddress,
				destination: mockSolAddress2
			};

			const v1Message = ({
				instructions = [transfer],
				config
			}: {
				instructions?: readonly Instruction[];
				config: V1TransactionConfig;
			}) =>
				pipe(
					createTransactionMessage({ version: 1 }),
					(tx) => appendTransactionMessageInstructions(instructions, tx),
					(tx) => setTransactionMessageConfig(config, tx)
				);

			it('should report the priority fee and the compute unit limit its config states', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: v1Message({
							config: { priorityFeeLamports: 1_000_000_001n, computeUnitLimit: 300_000 }
						})
					})
				).toStrictEqual({
					...mappedTransfer,
					prioritizationFee: 1_000_000_001n,
					computeUnitLimit: 300_000n
				});
			});

			it('should not report a priority fee when its config sets none', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: v1Message({ config: { computeUnitLimit: 300_000 } })
					})
				).toStrictEqual(mappedTransfer);
			});

			it('should budget a compute unit limit its config leaves unset at zero', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: v1Message({ config: { priorityFeeLamports: 10_000n } })
					})
				).toStrictEqual({ ...mappedTransfer, prioritizationFee: 10_000n, computeUnitLimit: ZERO });
			});

			// The network ignores them in a version 1 message: a price they state is never charged, and
			// they cannot lower the fee the config states.
			it('should not price the message from its Compute Budget instructions', () => {
				const instructions = [
					getSetComputeUnitLimitInstruction({ units: 1_400_000 }),
					getSetComputeUnitPriceInstruction({ microLamports: 714_285_715 }),
					transfer
				];

				expect(
					mapSolTransactionMessage({
						transactionMessage: v1Message({
							instructions,
							config: { priorityFeeLamports: 5_000n, computeUnitLimit: 200_000 }
						})
					})
				).toStrictEqual({
					...mappedTransfer,
					prioritizationFee: 5_000n,
					computeUnitLimit: 200_000n
				});

				expect(
					mapSolTransactionMessage({
						transactionMessage: v1Message({ instructions, config: { computeUnitLimit: 200_000 } })
					})
				).toStrictEqual(mappedTransfer);
			});

			it('should not refuse a Compute Budget instruction it cannot price, which the network runs as a no-op', () => {
				expect(
					mapSolTransactionMessage({
						transactionMessage: v1Message({
							instructions: [
								getRequestUnitsInstruction({ units: 300_000, additionalFee: 1_000 }),
								transfer
							],
							config: { computeUnitLimit: 300_000 }
						})
					})
				).toStrictEqual(mappedTransfer);
			});

			it('should read the config of a request decoded from its wire format', async () => {
				const transactionMessage = pipe(
					createTransactionMessage({ version: 1 }),
					(tx) => setTransactionMessageFeePayer(address(mockSolAddress), tx),
					(tx) =>
						setTransactionMessageLifetimeUsingBlockhash(
							{
								blockhash: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
								lastValidBlockHeight: 100n
							},
							tx
						),
					(tx) => appendTransactionMessageInstructions([transfer], tx),
					(tx) =>
						setTransactionMessageConfig(
							{ priorityFeeLamports: 50_000n, computeUnitLimit: 300_000 },
							tx
						)
				);

				// A version 1 message has no lookup tables, so decoding it never reaches the RPC.
				const decoded = await parseSolBase64TransactionMessage({
					transactionMessage: getBase64EncodedWireTransaction(
						compileTransaction(transactionMessage)
					),
					rpc: createSolanaRpc('http://127.0.0.1:8899')
				});

				expect(mapSolTransactionMessage({ transactionMessage: decoded })).toStrictEqual({
					...mappedTransfer,
					prioritizationFee: 50_000n,
					computeUnitLimit: 300_000n
				});
			});
		});

		it('should correctly initialise sum from ZERO', () => {
			spyMapSolInstruction
				.mockReturnValueOnce({ amount: undefined })
				.mockReturnValueOnce({ amount: 42n })
				.mockReturnValueOnce({ amount: 18n });

			expect(mapSolTransactionMessage({ transactionMessage: mockParams })).toStrictEqual({
				amount: 60n
			});
		});
	});

	describe('parseSolBase64TransactionMessage', () => {
		// A version 1 message has no lookup tables, so decoding it never reaches the RPC.
		const rpc = createSolanaRpc('http://127.0.0.1:8899');

		const v1Request = getBase64EncodedWireTransaction(
			compileTransaction(
				pipe(
					createTransactionMessage({ version: 1 }),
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
							[
								getTransferSolInstruction({
									source: createNoopSigner(address(mockSolAddress)),
									destination: address(mockSolAddress2),
									amount: 1n
								})
							],
							tx
						),
					(tx) =>
						setTransactionMessageConfig(
							{ priorityFeeLamports: 50_000n, computeUnitLimit: 300_000 },
							tx
						)
				)
			)
		);

		// A version 1 transaction opens with its message: the version byte and the three header bytes,
		// then the config mask, a little-endian u32. The config values stay as they are, which is the
		// layout the decoder reads for a bit it does not know.
		const withConfigBits = ({ request, bits }: { request: string; bits: number }): string => {
			const bytes = new Uint8Array(getBase64Encoder().encode(request));
			const view = new DataView(bytes.buffer);

			view.setUint32(4, view.getUint32(4, true) | bits, true);

			return getBase64Decoder().decode(bytes);
		};

		it('should decode a version 1 request that sets only the config bits the network accepts', async () => {
			const decoded = await parseSolBase64TransactionMessage({
				transactionMessage: v1Request,
				rpc
			});

			expect(decoded.version === 1 && decoded.config).toStrictEqual({
				priorityFeeLamports: 50_000n,
				computeUnitLimit: 300_000
			});
		});

		it.each([5, 31])(
			'should refuse a version 1 request whose config mask sets bit %i, which the network refuses',
			async (bit) => {
				await expect(
					parseSolBase64TransactionMessage({
						transactionMessage: withConfigBits({ request: v1Request, bits: 1 << bit }),
						rpc
					})
				).rejects.toThrow('Unsupported Solana version 1 transaction config mask');
			}
		);
	});

	describe('isSolCompiledTransactionMessage', () => {
		const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

		it.each(['legacy', 0] as const)(
			'should detect a compiled transaction message of version %s',
			(version) => {
				expect(
					isSolCompiledTransactionMessage(createMockSolCompiledTransactionMessageBytes(version))
				).toBeTruthy();
			}
		);

		it('should detect a compiled transaction message padded with trailing bytes', () => {
			const bytes = createMockSolCompiledTransactionMessageBytes('legacy');

			expect(
				isSolCompiledTransactionMessage(Uint8Array.from([...bytes, 1, 2, 3, 4, 5]))
			).toBeTruthy();
		});

		it.each([
			'Sign in with Solana',
			'example.com wants you to sign in with your Solana account:\n7q6RDbnn2SWnvews2qYCCAMCZzntDLM8scJfUEBmEMf1\n\nNonce: 32891756',
			'{"domain":"example.com","statement":"Log in","nonce":"abc123"}',
			'a'
		])('should not flag the plain text message %j', (text) => {
			expect(isSolCompiledTransactionMessage(encode(text))).toBeFalsy();
		});

		it('should not flag empty bytes', () => {
			expect(isSolCompiledTransactionMessage(new Uint8Array(0))).toBeFalsy();
		});

		it('should not flag a truncated transaction message', () => {
			const bytes = createMockSolCompiledTransactionMessageBytes('legacy');

			expect(isSolCompiledTransactionMessage(bytes.slice(0, bytes.length - 3))).toBeFalsy();
		});

		// The guard refuses everything the decoder accepts, so its cost is what it does to genuine
		// messages. Solana message signing carries UTF-8 text, and no printable-ASCII string is
		// shaped like a compiled message, so a sign-in challenge is never caught by it.
		it('should not flag any printable-ASCII message', () => {
			const texts = Array.from({ length: 2000 }, (_, i) =>
				Array.from({ length: 1 + (i % 400) }, (_, j) =>
					String.fromCharCode(32 + ((i * 31 + j * 17) % 95))
				).join('')
			);

			expect(texts.filter((text) => isSolCompiledTransactionMessage(encode(text)))).toStrictEqual(
				[]
			);
		});
	});

	describe('isSolTransactionMessageWithDurableNonce', () => {
		const [{ instruction: advanceNonce }] = mockSolAdvanceNonceLayouts;

		const [nonceAccount, ...otherAccounts] = advanceNonce.accounts ?? [];

		const transfer = getTransferSolInstruction({
			source: createNoopSigner(address(mockSolAddress)),
			destination: address(mockSolAddress2),
			amount: 1n
		});

		it.each(mockSolAdvanceNonceLayouts)(
			'should find a durable nonce in a first instruction $layout',
			({ instruction }) => {
				expect(
					isSolTransactionMessageWithDurableNonce({ instructions: [instruction, transfer] })
				).toBeTruthy();
			}
		);

		// What the review reads is the message the dApp sent, decompiled; the layouts above must come
		// through that unchanged, whichever version the message is.
		it.each(['legacy', 0] as const)(
			'should find a durable nonce in every layout of a version %s request',
			async (version) => {
				const rpc = createSolanaRpc('http://127.0.0.1:8899');

				const parsed = await Promise.all(
					mockSolAdvanceNonceLayouts.map(({ instruction }) =>
						parseSolBase64TransactionMessage({
							transactionMessage: getBase64EncodedWireTransaction(
								compileTransaction(
									pipe(
										createTransactionMessage({ version }),
										(tx) => setTransactionMessageFeePayer(address(mockSolAddress), tx),
										(tx) =>
											setTransactionMessageLifetimeUsingBlockhash(
												{
													blockhash: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
													lastValidBlockHeight: 100n
												},
												tx
											),
										(tx) => appendTransactionMessageInstructions([instruction, transfer], tx)
									)
								)
							),
							rpc
						})
					)
				);

				expect(parsed.map(isSolTransactionMessageWithDurableNonce)).toStrictEqual(
					mockSolAdvanceNonceLayouts.map(() => true)
				);
			}
		);

		it('should find none in a message with a recent blockhash', () => {
			expect(isSolTransactionMessageWithDurableNonce({ instructions: [transfer] })).toBeFalsy();
		});

		it('should find none in a message without instructions', () => {
			expect(isSolTransactionMessageWithDurableNonce({ instructions: [] })).toBeFalsy();
		});

		// Only the first instruction makes the nonce the message's lifetime: advancing one later
		// leaves the blockhash in place.
		it('should find none when the nonce is advanced after the first instruction', () => {
			expect(
				isSolTransactionMessageWithDurableNonce({ instructions: [transfer, advanceNonce] })
			).toBeFalsy();
		});

		it('should find none when the first instruction calls another program', () => {
			expect(
				isSolTransactionMessageWithDurableNonce({
					instructions: [{ ...advanceNonce, programAddress: address(STAKE_PROGRAM_ADDRESS) }]
				})
			).toBeFalsy();
		});

		it('should find none when the first instruction is another System instruction', () => {
			expect(
				isSolTransactionMessageWithDurableNonce({
					instructions: [{ ...advanceNonce, data: transfer.data }]
				})
			).toBeFalsy();
		});

		it('should find none when the data is shorter than the discriminator', () => {
			expect(
				isSolTransactionMessageWithDurableNonce({
					instructions: [{ ...advanceNonce, data: Uint8Array.from([4, 0, 0]) }]
				})
			).toBeFalsy();
		});

		it('should find none when the nonce account is read-only', () => {
			expect(
				isSolTransactionMessageWithDurableNonce({
					instructions: [
						{
							...advanceNonce,
							accounts: [{ ...nonceAccount, role: AccountRole.READONLY }, ...otherAccounts]
						}
					]
				})
			).toBeFalsy();
		});

		it('should find none when the instruction names no account', () => {
			expect(
				isSolTransactionMessageWithDurableNonce({
					instructions: [{ ...advanceNonce, accounts: [] }]
				})
			).toBeFalsy();
		});
	});

	describe('countSolRequiredSignatures', () => {
		it.each(['legacy', 0, 1] as const)(
			'should count the fee payer alone as one signature in a message of version %s',
			(version) => {
				expect(countSolRequiredSignatures(createMockSolBase64Transaction({ version }))).toBe(1);
			}
		);

		it.each(['legacy', 0, 1] as const)(
			'should count a co-signer the message requires in a message of version %s',
			(version) => {
				expect(
					countSolRequiredSignatures(
						createMockSolBase64Transaction({ version, coSigners: [mockSolAddress3] })
					)
				).toBe(2);
			}
		);

		// No message built through kit lists a signer its instructions do not name, so this one is
		// encoded by hand. Decompiling it would lose the second signer, which the network still
		// requires and still charges for.
		it('should count a signer that no instruction names', () => {
			const messageBytes = getCompiledTransactionMessageEncoder().encode({
				version: 'legacy',
				header: {
					numSignerAccounts: 2,
					numReadonlySignerAccounts: 1,
					numReadonlyNonSignerAccounts: 1
				},
				staticAccounts: [
					address(mockSolAddress),
					address(mockSolAddress3),
					address(SYSTEM_PROGRAM_ADDRESS)
				],
				lifetimeToken: blockhash('HSR6rNUUeh6Grf2mVzP6u33wEfvXeLt7rNaTqkQoFLtN'),
				instructions: [{ programAddressIndex: 2, accountIndices: [0] }]
			});

			const transaction = getBase64Decoder().decode(
				getTransactionEncoder().encode({
					messageBytes: messageBytes as TransactionMessageBytes,
					signatures: { [mockSolAddress]: null, [mockSolAddress3]: null } as SignaturesMap
				})
			);

			expect(countSolRequiredSignatures(transaction)).toBe(2);
		});
	});
});
