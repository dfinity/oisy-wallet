import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { ZERO } from '$lib/constants/app.constants';
import {
	assertLifiSolTransaction,
	lifiSolQuoteCallsUnpinnedProgram,
	lifiSolTransactionCeiling,
	loadLifiSolQuoteCeiling
} from '$lib/services/lifi-sol-transaction.services';
import {
	LifiQuoteRejectedError,
	LifiRouteUnsupportedError,
	LifiSolFeeChangedError
} from '$lib/types/errors';
import {
	getAccountData,
	getMultipleAccountsInfo,
	getSolCreateAccountFee
} from '$sol/api/solana.api';
import { LIFI_SOLANA_FEE_WALLET } from '$sol/constants/lifi.constants';
import {
	SOLANA_SIMULATION_TIMEOUT_MILLISECONDS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import { simulateSolTransaction } from '$sol/services/sol-simulation.services';
import { calculateAssociatedTokenAddress } from '$sol/services/spl-accounts.services';
import type { SolAddress } from '$sol/types/address';
import type { SolInstruction } from '$sol/types/sol-instructions';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SolSimulationPreview } from '$sol/types/sol-simulation';
import type { CompilableTransactionMessage } from '$sol/types/sol-transaction-message';
import { selectSolSimulationAddresses } from '$sol/utils/sol-simulation.utils';
import { parseSolBase64TransactionMessage } from '$sol/utils/sol-transactions.utils';
import {
	mockJupiterEventInstructions,
	mockJupiterSwapsEventData,
	mockLifiSolSolToPyusd,
	mockLifiSolSolToUsdc,
	mockLifiSolSolToUsdcWithWsolAccount,
	mockLifiSolTransactionMessage,
	mockLifiSolUsdcToSol,
	mockLifiSolUsdcToUsdt,
	mockLifiSolUser,
	mockLifiSolWrappedSolUser,
	type LifiSolTransactionFixture
} from '$tests/mocks/lifi-sol-transaction.mock';
import { mockSolAddress2 } from '$tests/mocks/sol.mock';
import { assertNonNullish } from '@dfinity/utils';
import type { LiFiStep } from '@lifi/sdk';
import { getMintDecoder, type Extension, type Mint } from '@solana-program/token-2022';
import {
	AccountRole,
	address,
	appendTransactionMessageInstruction,
	blockhash,
	compileTransaction,
	createTransactionMessage,
	getBase64EncodedWireTransaction,
	lamports,
	none,
	pipe,
	setTransactionMessageFeePayer,
	setTransactionMessageLifetimeUsingBlockhash,
	some
} from '@solana/kit';

vi.mock('$sol/api/solana.api', () => ({
	getAccountData: vi.fn(),
	getMultipleAccountsInfo: vi.fn(),
	getSolCreateAccountFee: vi.fn()
}));

vi.mock('$sol/services/sol-simulation.services', () => ({
	simulateSolTransaction: vi.fn()
}));

vi.mock(import('$sol/utils/sol-transactions.utils'), async (importOriginal) => ({
	...(await importOriginal()),
	parseSolBase64TransactionMessage: vi.fn()
}));

vi.mock(import('@solana-program/token-2022'), async (importOriginal) => ({
	...(await importOriginal()),
	getMintDecoder: vi.fn()
}));

describe('lifi-sol-transaction.services', () => {
	// What mainnet charged a token account to exist on 2026-10-06.
	const rentExemptMinimum = 1_488_440n;

	const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
	const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
	const PYUSD = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';

	// PYUSD's extensions on chain (2026-10-23), whose accounts are 187 bytes.
	const pyusdExtensions: Extension['__kind'][] = [
		'MintCloseAuthority',
		'PermanentDelegate',
		'TransferFeeConfig',
		'ConfidentialTransferMint',
		'ConfidentialTransferFee',
		'TransferHook',
		'MetadataPointer',
		'TokenMetadata'
	];

	const mintWith = (kinds: Extension['__kind'][]) =>
		({
			extensions: kinds.length > 0 ? some(kinds.map((__kind) => ({ __kind }))) : none()
		}) as unknown as Mint;

	const mockMintDecoder = (kinds: Extension['__kind'][]) =>
		vi.mocked(getMintDecoder).mockReturnValue({
			decode: () => mintWith(kinds)
		} as unknown as ReturnType<typeof getMintDecoder>);

	// SOL → USDC: 1,400,000 units at 263,157 micro-lamports and one signature, then the rent of the
	// wrapped SOL and USDC accounts it creates.
	const solToUsdcNetworkFee = 5_000n + 368_420n;
	const solToUsdcCeiling = solToUsdcNetworkFee + 2n * rentExemptMinimum;

	const ataOf = (mint: string) =>
		calculateAssociatedTokenAddress({
			owner: mockLifiSolUser,
			tokenAddress: mint,
			tokenOwnerAddress: TOKEN_PROGRAM_ADDRESS
		});

	// What the run of SOL → USDC shows when it pays the minimum and costs the network fee and the USDC
	// account's rent; the temporary wrapped SOL account's rent comes back when it is closed.
	const solToUsdcPreview = async (): Promise<SolSimulationPreview> => {
		const usdcAccount = await ataOf(USDC);

		return {
			solDelta: -100_000_000n - solToUsdcNetworkFee - rentExemptMinimum,
			tokenDeltas: [
				{
					account: usdcAccount,
					tokenAddress: USDC,
					decimals: 6,
					delta: mockLifiSolSolToUsdc.toAmountMin
				}
			],
			controlChanges: [],
			createdAccounts: [{ account: usdcAccount, owner: mockLifiSolUser }]
		};
	};

	const assertFixture = ({
		fixture: { quote, request, toAmountMin },
		reviewedCeiling = solToUsdcCeiling
	}: {
		fixture: LifiSolTransactionFixture;
		reviewedCeiling?: bigint;
	}) =>
		assertLifiSolTransaction({
			quote,
			request,
			displayedToAmountMin: toAmountMin,
			reviewedCeiling
		});

	const mockFixture = (fixture: LifiSolTransactionFixture) =>
		vi
			.mocked(parseSolBase64TransactionMessage)
			.mockResolvedValue(mockLifiSolTransactionMessage(fixture));

	// What the chain holds at each address; any other account does not exist.
	const mockAccounts = (accounts: Partial<Record<SolAddress, SolanaParsedAccountInfo>>) =>
		vi
			.mocked(getMultipleAccountsInfo)
			.mockImplementation(({ addresses }) =>
				Promise.resolve(addresses.map((address) => accounts[address] ?? null))
			);

	// A token account as the RPC parses it, holding `amount`.
	const tokenAccountHolding = ({
		mint,
		owner,
		amount
	}: {
		mint: SolAddress;
		owner: SolAddress;
		amount: bigint;
	}): NonNullable<SolanaParsedAccountInfo> => ({
		executable: false,
		lamports: lamports(rentExemptMinimum + amount),
		owner: address(TOKEN_PROGRAM_ADDRESS),
		space: 165n,
		data: {
			program: 'spl-token',
			space: 165n,
			parsed: {
				type: 'account',
				info: { mint, owner, tokenAmount: { amount: `${amount}`, decimals: 9 } }
			}
		}
	});

	const WHIRLPOOL = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';

	// Jupiter's record of a route with legs selling `inputMint` for `outputMint`, made by the route at
	// top-level `index`.
	const recordOf = ({
		legs,
		index
	}: {
		legs: { inputMint: string; outputMint: string }[];
		index: number;
	}) =>
		mockJupiterEventInstructions({
			data: mockJupiterSwapsEventData(
				legs.map((leg) => ({ ...leg, inputAmount: 1_000n, outputAmount: 1_000n, amm: WHIRLPOOL }))
			),
			index
		});

	// The fixtures' one-leg routes, at the index each transaction calls Jupiter.
	const solToUsdcRecord = recordOf({
		legs: [{ inputMint: WSOL_TOKEN.address, outputMint: USDC }],
		index: 8
	});

	const usdcToSolRecord = recordOf({
		legs: [{ inputMint: USDC, outputMint: WSOL_TOKEN.address }],
		index: 5
	});

	beforeAll(() => {
		// The derivation of associated token accounts hashes, which the kit refuses outside a secure
		// context.
		vi.stubGlobal('isSecureContext', true);
	});

	beforeEach(async () => {
		vi.clearAllMocks();

		vi.mocked(getSolCreateAccountFee).mockResolvedValue(lamports(rentExemptMinimum));
		mockFixture(mockLifiSolSolToUsdc);
		mockAccounts({});
		vi.mocked(simulateSolTransaction).mockResolvedValue({
			preview: await solToUsdcPreview(),
			parties: { sources: [], destinations: [], partial: false },
			unreadPrograms: [],
			innerInstructions: solToUsdcRecord
		});
	});

	afterAll(() => {
		vi.unstubAllGlobals();
	});

	describe('lifiSolTransactionCeiling', () => {
		it('should add the rent of an SPL Token account at its size', async () => {
			await expect(
				lifiSolTransactionCeiling({
					networkFee: 10_000n,
					createdAccounts: [
						{ account: mockSolAddress2, mint: USDC, tokenProgram: TOKEN_PROGRAM_ADDRESS }
					],
					rentExemptMinimum
				})
			).resolves.toBe(10_000n + rentExemptMinimum);

			expect(getAccountData).not.toHaveBeenCalled();
		});

		// 187 bytes cost 315 of the 293 bytes' worth a 165-byte account costs, its header included.
		it("should add the rent of a Token-2022 account at the size its mint's extensions give", async () => {
			vi.mocked(getAccountData).mockResolvedValue(new Uint8Array([1]));
			mockMintDecoder(pyusdExtensions);

			await expect(
				lifiSolTransactionCeiling({
					networkFee: 10_000n,
					createdAccounts: [
						{ account: mockSolAddress2, mint: PYUSD, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }
					],
					rentExemptMinimum
				})
			).resolves.toBe(10_000n + 1_600_200n);

			expect(getAccountData).toHaveBeenCalledExactlyOnceWith({
				address: PYUSD,
				network: 'mainnet'
			});
		});

		it('should size a Token-2022 account of a mint without extensions', async () => {
			vi.mocked(getAccountData).mockResolvedValue(new Uint8Array([1]));
			mockMintDecoder([]);

			await expect(
				lifiSolTransactionCeiling({
					networkFee: ZERO,
					createdAccounts: [
						{ account: mockSolAddress2, mint: PYUSD, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }
					],
					rentExemptMinimum
				})
			).resolves.toBe((rentExemptMinimum * (128n + 170n)) / (128n + 165n));
		});

		it('should be the network fee alone without accounts created', async () => {
			await expect(
				lifiSolTransactionCeiling({ networkFee: 10_000n, createdAccounts: [], rentExemptMinimum })
			).resolves.toBe(10_000n);
		});

		describe('a Token-2022 mint whose accounts cannot be sized', () => {
			const ceilingFor = () =>
				lifiSolTransactionCeiling({
					networkFee: 10_000n,
					createdAccounts: [
						{ account: mockSolAddress2, mint: USDC, tokenProgram: TOKEN_PROGRAM_ADDRESS },
						{ account: mockSolAddress2, mint: PYUSD, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }
					],
					rentExemptMinimum
				});

			it('should give none for a mint that does not exist', async () => {
				vi.mocked(getAccountData).mockResolvedValue(undefined);

				await expect(ceilingFor()).resolves.toBeUndefined();
			});

			// A failure of the chain, not of the route.
			it('should reject as it is when the mint cannot be read', async () => {
				const failure = new Error('rpc');
				vi.mocked(getAccountData).mockRejectedValue(failure);

				await expect(ceilingFor()).rejects.toBe(failure);
			});

			it('should give none for a mint that does not decode', async () => {
				vi.mocked(getAccountData).mockResolvedValue(new Uint8Array([1]));
				vi.mocked(getMintDecoder).mockReturnValue({
					decode: () => {
						throw new Error('Union variant out of range.');
					}
				} as unknown as ReturnType<typeof getMintDecoder>);

				await expect(ceilingFor()).resolves.toBeUndefined();
			});

			it('should give none for a mint with an extension the sizing does not place', async () => {
				vi.mocked(getAccountData).mockResolvedValue(new Uint8Array([1]));
				mockMintDecoder(['PermissionedBurn']);

				await expect(ceilingFor()).resolves.toBeUndefined();
			});
		});
	});

	describe('assertLifiSolTransaction', () => {
		it('should accept a LI.FI transaction that binds and simulates within the bounds', async () => {
			await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).resolves.toBeDefined();
		});

		it('should give the slot its simulation ran at, where the blockhash was valid', async () => {
			vi.mocked(simulateSolTransaction).mockResolvedValue({
				preview: await solToUsdcPreview(),
				parties: { sources: [], destinations: [], partial: false },
				unreadPrograms: [],
				innerInstructions: solToUsdcRecord,
				slot: 461_778_178n
			});

			await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).resolves.toEqual({
				simulationSlot: 461_778_178n
			});
		});

		it("should simulate LI.FI's own bytes, with their blockhash, at one slot", async () => {
			await assertFixture({ fixture: mockLifiSolSolToUsdc });

			expect(simulateSolTransaction).toHaveBeenCalledExactlyOnceWith({
				base64EncodedTransactionMessage: mockLifiSolSolToUsdc.quote.transactionRequest?.data,
				transactionMessage: mockLifiSolTransactionMessage(mockLifiSolSolToUsdc),
				address: mockLifiSolUser,
				network: 'mainnet',
				rentExemptMinimumRequest: expect.any(Promise),
				replaceRecentBlockhash: false,
				consistentSnapshot: true
			});

			await expect(
				vi.mocked(simulateSolTransaction).mock.calls[0]?.[0].rentExemptMinimumRequest
			).resolves.toBe(rentExemptMinimum);
		});

		it('should decompile the message with the lookup tables it reads', async () => {
			await assertFixture({ fixture: mockLifiSolSolToUsdc });

			expect(parseSolBase64TransactionMessage).toHaveBeenCalledExactlyOnceWith({
				transactionMessage: mockLifiSolSolToUsdc.quote.transactionRequest?.data,
				rpc: expect.anything()
			});
		});

		it('should refuse a quote without a transaction', async () => {
			await expect(
				assertFixture({
					fixture: {
						...mockLifiSolSolToUsdc,
						quote: { ...mockLifiSolSolToUsdc.quote, transactionRequest: {} }
					}
				})
			).rejects.toThrow(LifiQuoteRejectedError);
		});

		// A transaction of the user's with one instruction, and another signer if given.
		const wireTransaction = ({
			version,
			signer
		}: {
			version: 'legacy' | 0;
			signer?: string;
		}): LiFiStep =>
			({
				transactionRequest: {
					data: getBase64EncodedWireTransaction(
						compileTransaction(
							pipe(
								createTransactionMessage({ version }),
								(message) => setTransactionMessageFeePayer(address(mockLifiSolUser), message),
								(message) =>
									setTransactionMessageLifetimeUsingBlockhash(
										{
											blockhash: blockhash('EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N'),
											lastValidBlockHeight: ZERO
										},
										message
									),
								(message) =>
									appendTransactionMessageInstruction(
										{
											programAddress: address(SYSTEM_PROGRAM_ADDRESS),
											...(signer !== undefined && {
												accounts: [{ address: address(signer), role: AccountRole.READONLY_SIGNER }]
											})
										},
										message
									)
							)
						)
					)
				}
			}) as unknown as LiFiStep;

		it('should refuse a transaction that is not a version 0 message', async () => {
			await expect(
				assertFixture({
					fixture: { ...mockLifiSolSolToUsdc, quote: wireTransaction({ version: 'legacy' }) }
				})
			).rejects.toThrow(LifiQuoteRejectedError);

			expect(parseSolBase64TransactionMessage).not.toHaveBeenCalled();
		});

		it('should refuse a transaction for another signer than the user', async () => {
			await expect(
				assertFixture({
					fixture: {
						...mockLifiSolSolToUsdc,
						request: { ...mockLifiSolSolToUsdc.request, fromAddress: mockSolAddress2 }
					}
				})
			).rejects.toThrow(LifiQuoteRejectedError);

			expect(parseSolBase64TransactionMessage).not.toHaveBeenCalled();
		});

		it('should refuse a transaction for another signer besides the user', async () => {
			await expect(
				assertFixture({
					fixture: {
						...mockLifiSolSolToUsdc,
						quote: wireTransaction({ version: 0, signer: mockSolAddress2 })
					}
				})
			).rejects.toThrow(LifiQuoteRejectedError);

			expect(parseSolBase64TransactionMessage).not.toHaveBeenCalled();
		});

		it('should go on to the instructions of a transaction the user alone signs', async () => {
			await expect(
				assertFixture({
					fixture: { ...mockLifiSolSolToUsdc, quote: wireTransaction({ version: 0 }) }
				})
			).resolves.toBeDefined();

			expect(parseSolBase64TransactionMessage).toHaveBeenCalledOnce();
		});

		it('should refuse a transaction whose instructions do not bind, before simulating it', async () => {
			await expect(
				assertLifiSolTransaction({
					quote: mockLifiSolSolToUsdc.quote,
					request: mockLifiSolSolToUsdc.request,
					displayedToAmountMin: mockLifiSolSolToUsdc.toAmountMin + 1n,
					reviewedCeiling: solToUsdcCeiling
				})
			).rejects.toThrow(LifiQuoteRejectedError);

			expect(simulateSolTransaction).not.toHaveBeenCalled();
		});

		describe("the user's token accounts it names", () => {
			const message = () => mockLifiSolTransactionMessage(mockLifiSolSolToUsdc);

			// A writable account of the transaction that is neither the user's wallet nor one of the
			// accounts the binding derives: a pool's, say.
			const otherWritableAccount = async (): Promise<SolAddress> => {
				const derived = [mockLifiSolUser, await ataOf(WSOL_TOKEN.address), await ataOf(USDC)];
				const account = selectSolSimulationAddresses(message()).find(
					(writable) => !derived.includes(writable)
				);

				assertNonNullish(account);

				return account;
			};

			it('should read the writable accounts of the transaction, on Solana mainnet', async () => {
				await assertFixture({ fixture: mockLifiSolSolToUsdc });

				expect(getMultipleAccountsInfo).toHaveBeenCalledExactlyOnceWith({
					addresses: selectSolSimulationAddresses(message()),
					network: 'mainnet'
				});
			});

			it("should refuse one more token account of the user's holding a balance, before simulating", async () => {
				mockAccounts({
					[await otherWritableAccount()]: tokenAccountHolding({
						mint: PYUSD,
						owner: mockLifiSolUser,
						amount: 1n
					})
				});

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).rejects.toThrow(
					LifiQuoteRejectedError
				);

				expect(simulateSolTransaction).not.toHaveBeenCalled();
			});

			it('should accept the destination account holding a balance', async () => {
				mockAccounts({
					[await ataOf(USDC)]: tokenAccountHolding({
						mint: USDC,
						owner: mockLifiSolUser,
						amount: 1_000_000n
					})
				});

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).resolves.toBeDefined();
			});

			// A failure of the chain, not of the route.
			it('should reject as it is when the accounts cannot be read', async () => {
				const failure = new Error('accounts unavailable');
				vi.mocked(getMultipleAccountsInfo).mockRejectedValue(failure);

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).rejects.toBe(failure);

				expect(simulateSolTransaction).not.toHaveBeenCalled();
			});
		});

		// The fee wallet's USDC account is derived, so the fixture's transfer to it binds.
		it('should bind the fee of an SPL source to the derived fee account', async () => {
			mockFixture(mockLifiSolUsdcToSol);
			vi.mocked(simulateSolTransaction).mockResolvedValue({
				preview: {
					solDelta: mockLifiSolUsdcToSol.toAmountMin,
					tokenDeltas: [
						{
							account: await ataOf(USDC),
							tokenAddress: USDC,
							decimals: 6,
							delta: -20_000_000n
						}
					],
					controlChanges: []
				},
				parties: { sources: [], destinations: [], partial: false },
				unreadPrograms: [],
				innerInstructions: usdcToSolRecord
			});

			await expect(assertFixture({ fixture: mockLifiSolUsdcToSol })).resolves.toBeDefined();
		});

		// The program the transfer calls decides which of the fee wallet's accounts it must pay.
		it("should bind a Token-2022 source's fee to the fee account under Token-2022", async () => {
			const feeAccount = await calculateAssociatedTokenAddress({
				owner: LIFI_SOLANA_FEE_WALLET,
				tokenAddress: USDC,
				tokenOwnerAddress: TOKEN_2022_PROGRAM_ADDRESS
			});

			const message = mockLifiSolTransactionMessage(mockLifiSolUsdcToSol);

			// The fixture's fee transfer, the fourth instruction, moved to Token-2022.
			vi.mocked(parseSolBase64TransactionMessage).mockResolvedValue({
				...message,
				instructions: [...message.instructions].map((instruction: SolInstruction, index) =>
					index === 3
						? {
								...instruction,
								programAddress: address(TOKEN_2022_PROGRAM_ADDRESS),
								accounts: (instruction.accounts ?? []).map((meta, metaIndex) =>
									metaIndex === 2 ? { ...meta, address: address(feeAccount) } : meta
								)
							}
						: instruction
				)
			} as CompilableTransactionMessage);
			vi.mocked(simulateSolTransaction).mockResolvedValue({
				preview: {
					solDelta: mockLifiSolUsdcToSol.toAmountMin,
					tokenDeltas: [],
					controlChanges: []
				},
				parties: { sources: [], destinations: [], partial: false },
				unreadPrograms: [],
				innerInstructions: usdcToSolRecord
			});

			await expect(assertFixture({ fixture: mockLifiSolUsdcToSol })).resolves.toBeDefined();
		});

		describe('ceiling', () => {
			it('should accept a ceiling no higher than the one reviewed', async () => {
				await expect(
					assertFixture({ fixture: mockLifiSolSolToUsdc, reviewedCeiling: solToUsdcCeiling })
				).resolves.toBeDefined();
			});

			// With the network fee doubled, as the displayed quote's is: the retry's re-quote must fit it.
			it('should carry a ceiling above the one reviewed back with headroom, without simulating', async () => {
				const error = await assertFixture({
					fixture: mockLifiSolSolToUsdc,
					reviewedCeiling: solToUsdcCeiling - 1n
				}).catch((err: unknown) => err);

				expect(error).toBeInstanceOf(LifiSolFeeChangedError);
				expect((error as LifiSolFeeChangedError).ceiling).toBe(
					solToUsdcCeiling + solToUsdcNetworkFee
				);
				expect(simulateSolTransaction).not.toHaveBeenCalled();
			});

			// 1,400,000 units at 200,018 micro-lamports, the wrapped SOL and USDC accounts at 165 bytes
			// and the PYUSD one at 187, the network fee doubled.
			it("should size a Token-2022 account from its mint's extensions", async () => {
				mockFixture(mockLifiSolSolToPyusd);
				vi.mocked(getAccountData).mockResolvedValue(new Uint8Array([1]));
				mockMintDecoder(pyusdExtensions);

				const error = await assertFixture({
					fixture: mockLifiSolSolToPyusd,
					reviewedCeiling: ZERO
				}).catch((err: unknown) => err);

				expect((error as LifiSolFeeChangedError).ceiling).toBe(
					2n * (5_000n + 280_026n) + 2n * rentExemptMinimum + 1_600_200n
				);
				expect(getAccountData).toHaveBeenCalledExactlyOnceWith({
					address: PYUSD,
					network: 'mainnet'
				});
			});

			it('should refuse a transaction creating an account whose rent cannot be bounded', async () => {
				mockFixture(mockLifiSolSolToPyusd);
				vi.mocked(getAccountData).mockResolvedValue(undefined);

				await expect(
					assertFixture({ fixture: mockLifiSolSolToPyusd, reviewedCeiling: 10n ** 18n })
				).rejects.toThrow(LifiQuoteRejectedError);

				expect(simulateSolTransaction).not.toHaveBeenCalled();
			});
		});

		describe('simulation', () => {
			it('should refuse when the simulation fails or times out', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue(undefined);

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).rejects.toThrow(
					LifiQuoteRejectedError
				);
			});

			it('should hold the run to the ceiling of the transaction', async () => {
				const preview = await solToUsdcPreview();

				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: { ...preview, solDelta: -100_000_000n - solToUsdcCeiling - 1n },
					parties: { sources: [], destinations: [], partial: false },
					unreadPrograms: [],
					innerInstructions: solToUsdcRecord
				});

				await expect(
					assertFixture({ fixture: mockLifiSolSolToUsdc, reviewedCeiling: solToUsdcCeiling + 1n })
				).rejects.toThrow(LifiQuoteRejectedError);
			});

			it("should hold the user's wrapped SOL account to the derived one", async () => {
				const { solDelta = ZERO, ...preview } = await solToUsdcPreview();
				const wrappedSolAccount = await ataOf(WSOL_TOKEN.address);

				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: {
						...preview,
						solDelta: solDelta + rentExemptMinimum,
						closedAccounts: [{ account: wrappedSolAccount, lamports: rentExemptMinimum }]
					},
					parties: { sources: [], destinations: [], partial: false },
					unreadPrograms: [],
					innerInstructions: solToUsdcRecord
				});

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).resolves.toBeDefined();
			});

			it("should hold what the run receives to the user's derived account for the destination token", async () => {
				const preview = await solToUsdcPreview();

				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: {
						...preview,
						tokenDeltas: preview.tokenDeltas.map((delta) => ({
							...delta,
							account: mockSolAddress2
						}))
					},
					parties: { sources: [], destinations: [], partial: false },
					unreadPrograms: [],
					innerInstructions: solToUsdcRecord
				});

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).rejects.toThrow(
					LifiQuoteRejectedError
				);
			});

			// What the first leg pays in, the second could take back once the transaction lands.
			it('should hold the run to legs that do not sell the destination token', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: await solToUsdcPreview(),
					parties: { sources: [], destinations: [], partial: false },
					unreadPrograms: [],
					innerInstructions: recordOf({ legs: [{ inputMint: USDC, outputMint: USDC }], index: 8 })
				});

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).rejects.toThrow(
					LifiQuoteRejectedError
				);
			});

			// The fixture's route plan has one step.
			it("should hold the run's record to the route plan's steps", async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: await solToUsdcPreview(),
					parties: { sources: [], destinations: [], partial: false },
					unreadPrograms: [],
					innerInstructions: recordOf({
						legs: [
							{ inputMint: WSOL_TOKEN.address, outputMint: USDC },
							{ inputMint: WSOL_TOKEN.address, outputMint: USDC }
						],
						index: 8
					})
				});

				await expect(assertFixture({ fixture: mockLifiSolSolToUsdc })).rejects.toThrow(
					LifiQuoteRejectedError
				);
			});
		});
	});

	describe('loadLifiSolQuoteCeiling', () => {
		const loadFixture = ({ quote, request }: LifiSolTransactionFixture) =>
			loadLifiSolQuoteCeiling({ quote, request });

		// The user's wrapped SOL account as the RPC parses it, holding `amount` of wrapped SOL.
		const wrappedSolAccountHolding = (amount: bigint): NonNullable<SolanaParsedAccountInfo> =>
			tokenAccountHolding({ mint: WSOL_TOKEN.address, owner: mockLifiSolWrappedSolUser, amount });

		// The network fee doubled, the rent as it is.
		it("should give the ceiling of the quote's own transaction with headroom on its network fee, without simulating it", async () => {
			await expect(loadFixture(mockLifiSolSolToUsdc)).resolves.toBe(
				solToUsdcCeiling + solToUsdcNetworkFee
			);

			expect(simulateSolTransaction).not.toHaveBeenCalled();
		});

		// An idempotent creation leaves an account that exists as it is.
		it('should read the wrapped SOL account a route creates before closing it', async () => {
			await loadFixture(mockLifiSolSolToUsdc);

			expect(getMultipleAccountsInfo).toHaveBeenCalledWith({
				addresses: [await ataOf(WSOL_TOKEN.address)],
				network: 'mainnet'
			});
		});

		it('should not offer a route that creates and closes a wrapped SOL account already holding wrapped SOL', async () => {
			mockAccounts({ [await ataOf(WSOL_TOKEN.address)]: wrappedSolAccountHolding(1n) });

			const err = await loadFixture(mockLifiSolSolToUsdc).catch((error: unknown) => error);

			expect(err).toBeInstanceOf(LifiRouteUnsupportedError);
			expect(err).toHaveProperty('cause', undefined);
		});

		it('should not read a wrapped SOL account a route does not touch', async () => {
			mockFixture(mockLifiSolUsdcToUsdt);

			await expect(loadFixture(mockLifiSolUsdcToUsdt)).resolves.toBeGreaterThan(ZERO);

			expect(getMultipleAccountsInfo).not.toHaveBeenCalledWith({
				addresses: [await ataOf(WSOL_TOKEN.address)],
				network: 'mainnet'
			});
		});

		describe("a route closing the user's existing wrapped SOL account", () => {
			const fixture = mockLifiSolSolToUsdcWithWsolAccount;

			const wrappedSolAccount = () =>
				calculateAssociatedTokenAddress({
					owner: mockLifiSolWrappedSolUser,
					tokenAddress: WSOL_TOKEN.address,
					tokenOwnerAddress: TOKEN_PROGRAM_ADDRESS
				});

			beforeEach(() => {
				mockFixture(fixture);
			});

			it('should read that account, on Solana mainnet', async () => {
				mockAccounts({ [await wrappedSolAccount()]: wrappedSolAccountHolding(ZERO) });

				await loadFixture(fixture);

				expect(getMultipleAccountsInfo).toHaveBeenCalledWith({
					addresses: [await wrappedSolAccount()],
					network: 'mainnet'
				});
			});

			it('should be offered while the account holds no wrapped SOL', async () => {
				mockAccounts({ [await wrappedSolAccount()]: wrappedSolAccountHolding(ZERO) });

				await expect(loadFixture(fixture)).resolves.toBeGreaterThan(ZERO);
			});

			it('should be offered when the account is gone', async () => {
				await expect(loadFixture(fixture)).resolves.toBeGreaterThan(ZERO);
			});

			// A route OISY cannot take, not a forged one: no cause, tracked as no route.
			it('should not be offered while the account holds wrapped SOL, which closing it would unwrap', async () => {
				mockAccounts({ [await wrappedSolAccount()]: wrappedSolAccountHolding(1n) });

				const err = await loadFixture(fixture).catch((error: unknown) => error);

				expect(err).toBeInstanceOf(LifiRouteUnsupportedError);
				expect(err).toHaveProperty('cause', undefined);
			});

			it('should not be offered when the account does not read as a token account', async () => {
				mockAccounts({
					[await wrappedSolAccount()]: {
						...wrappedSolAccountHolding(ZERO),
						data: { program: 'spl-token', space: 82n, parsed: { type: 'mint', info: {} } }
					}
				});

				await expect(loadFixture(fixture)).rejects.toThrow(LifiRouteUnsupportedError);
			});
		});

		it("should not offer a route naming one more token account of the user's holding a balance, the binding's refusal the cause", async () => {
			mockFixture(mockLifiSolUsdcToUsdt);

			const derived = [mockLifiSolUser, await ataOf(USDC), await ataOf(USDT)];
			const account = selectSolSimulationAddresses(
				mockLifiSolTransactionMessage(mockLifiSolUsdcToUsdt)
			).find((writable) => !derived.includes(writable));

			assertNonNullish(account);

			mockAccounts({
				[account]: tokenAccountHolding({ mint: PYUSD, owner: mockLifiSolUser, amount: 1n })
			});

			const err = await loadFixture(mockLifiSolUsdcToUsdt).catch((error: unknown) => error);

			expect(err).toBeInstanceOf(LifiRouteUnsupportedError);
			expect(err).toHaveProperty('cause', expect.any(LifiQuoteRejectedError));
		});

		// The pinned instructions are the only check of what the transaction does when the quote is
		// fetched, so their refusal travels as the cause, for the quote to be tracked as rejected.
		it('should not offer a route the binding would refuse, its refusal the cause', async () => {
			const { quote, request } = mockLifiSolSolToUsdc;

			const err = await loadLifiSolQuoteCeiling({
				quote,
				request: { ...request, toToken: PYUSD }
			}).catch((error: unknown) => error);

			expect(err).toBeInstanceOf(LifiRouteUnsupportedError);
			expect(err).toHaveProperty('route', quote);
			expect(err).toHaveProperty('cause', expect.any(LifiQuoteRejectedError));
		});

		it('should not offer a route whose rent cannot be bounded, the mint gone', async () => {
			mockFixture(mockLifiSolSolToPyusd);
			vi.mocked(getAccountData).mockResolvedValue(undefined);

			await expect(loadFixture(mockLifiSolSolToPyusd)).rejects.toThrow(LifiRouteUnsupportedError);
		});

		it('should reject as it is when the lookup tables cannot be read', async () => {
			const failure = new Error('lookup tables unavailable');
			vi.mocked(parseSolBase64TransactionMessage).mockRejectedValue(failure);

			await expect(loadFixture(mockLifiSolSolToUsdc)).rejects.toBe(failure);
		});

		// A failure of the chain, not of the route: tracked as a failed request.
		it('should reject as it is when a Token-2022 mint cannot be read', async () => {
			const failure = new Error('mint unavailable');
			mockFixture(mockLifiSolSolToPyusd);
			vi.mocked(getAccountData).mockRejectedValue(failure);

			await expect(loadFixture(mockLifiSolSolToPyusd)).rejects.toBe(failure);
		});
	});

	describe('lifiSolQuoteCallsUnpinnedProgram', () => {
		// A venue Jupiter publishes, which `LIFI_SOLANA_PROGRAM_ADDRESSES` pins.
		const PINNED_VENUE = 'HBVw6bZtcCaezhcBrmfyXBSBRWCdv72271xQ4GPvms2z';

		const check = () =>
			lifiSolQuoteCallsUnpinnedProgram({
				quote: mockLifiSolSolToUsdc.quote,
				userAddress: mockLifiSolUser
			});

		const mockUnreadPrograms = async (unreadPrograms: string[]) =>
			vi.mocked(simulateSolTransaction).mockResolvedValue({
				preview: await solToUsdcPreview(),
				parties: { sources: [], destinations: [], partial: false },
				unreadPrograms
			});

		it("should simulate the quote's own bytes, its blockhash replaced", async () => {
			await check();

			expect(simulateSolTransaction).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					base64EncodedTransactionMessage: mockLifiSolSolToUsdc.quote.transactionRequest?.data,
					address: mockLifiSolUser,
					network: 'mainnet'
				})
			);
			expect(vi.mocked(simulateSolTransaction).mock.calls[0][0]).not.toHaveProperty(
				'replaceRecentBlockhash'
			);
		});

		it('should find no unpinned program when the route reaches known and pinned ones only', async () => {
			await mockUnreadPrograms([PINNED_VENUE]);

			await expect(check()).resolves.toBeFalsy();
		});

		it('should find a program neither known nor pinned', async () => {
			await mockUnreadPrograms([PINNED_VENUE, mockSolAddress2]);

			await expect(check()).resolves.toBeTruthy();
		});

		it('should have no answer when the simulation gives none', async () => {
			vi.mocked(simulateSolTransaction).mockResolvedValue(undefined);

			await expect(check()).resolves.toBeUndefined();
		});

		it('should have no answer when the lookup tables cannot be read', async () => {
			vi.mocked(parseSolBase64TransactionMessage).mockRejectedValue(new Error('unavailable'));

			await expect(check()).resolves.toBeUndefined();

			expect(simulateSolTransaction).not.toHaveBeenCalled();
		});

		// The review waits for the answer, and the simulation's own timeout starts only after the read.
		it('should have no answer once the lookup tables have not been read within the simulation timeout', async () => {
			vi.useFakeTimers();

			try {
				vi.mocked(parseSolBase64TransactionMessage).mockReturnValue(new Promise(() => {}));

				const answer = check();

				await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS);

				await expect(answer).resolves.toBeUndefined();
			} finally {
				vi.useRealTimers();
			}
		});

		it('should have no answer for a quote without a transaction', async () => {
			await expect(
				lifiSolQuoteCallsUnpinnedProgram({
					quote: { ...mockLifiSolSolToUsdc.quote, transactionRequest: undefined },
					userAddress: mockLifiSolUser
				})
			).resolves.toBeUndefined();

			expect(simulateSolTransaction).not.toHaveBeenCalled();
		});
	});
});
