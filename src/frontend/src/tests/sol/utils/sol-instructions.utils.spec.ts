import { JUP_TOKEN } from '$env/tokens/tokens-spl/tokens.jup.env';
import { ZERO } from '$lib/constants/app.constants';
import {
	ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
	ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS,
	BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS,
	COMPUTE_BUDGET_PROGRAM_ADDRESS,
	MEMO_LEGACY_PROGRAM_ADDRESS,
	MEMO_PROGRAM_ADDRESS,
	SPL_TOKEN_MAX_AMOUNT,
	STAKE_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS,
	VOTE_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import { solanaHttpRpc } from '$sol/providers/sol-rpc.providers';
import type { SolanaNetworkType } from '$sol/types/network';
import type { SolInstruction, SolRpcInstruction } from '$sol/types/sol-instructions';
import type { SplTokenAddress } from '$sol/types/spl';
import * as solInstructionsAtaUtils from '$sol/utils/sol-instructions-ata.utils';
import { parseSolAtaInstruction } from '$sol/utils/sol-instructions-ata.utils';
import * as solInstructionsComputeBudgetUtils from '$sol/utils/sol-instructions-compute-budget.utils';
import { parseSolComputeBudgetInstruction } from '$sol/utils/sol-instructions-compute-budget.utils';
import * as solInstructionsLookupTableUtils from '$sol/utils/sol-instructions-lookup-table.utils';
import { parseSolLookupTableInstruction } from '$sol/utils/sol-instructions-lookup-table.utils';
import * as solInstructionsMemoUtils from '$sol/utils/sol-instructions-memo.utils';
import { parseSolMemoInstruction } from '$sol/utils/sol-instructions-memo.utils';
import * as solInstructionsStakeUtils from '$sol/utils/sol-instructions-stake.utils';
import { parseSolStakeInstruction } from '$sol/utils/sol-instructions-stake.utils';
import * as solInstructionsSystemUtils from '$sol/utils/sol-instructions-system.utils';
import { parseSolSystemInstruction } from '$sol/utils/sol-instructions-system.utils';
import * as solInstructionsToken2022Utils from '$sol/utils/sol-instructions-token-2022.utils';
import { parseSolToken2022Instruction } from '$sol/utils/sol-instructions-token-2022.utils';
import * as solInstructionsTokenUtils from '$sol/utils/sol-instructions-token.utils';
import { parseSolTokenInstruction } from '$sol/utils/sol-instructions-token.utils';
import {
	asSolParsedRpcInstruction,
	mapSolInstruction,
	mapSolParsedInstruction,
	solClaimableOpeningsInitialised,
	solUnbatchedInstructions
} from '$sol/utils/sol-instructions.utils';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockSolParsedTransactionMessage } from '$tests/mocks/sol-transactions.mock';
import {
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSolAddress4
} from '$tests/mocks/sol.mock';
import { assertNonNullish } from '@dfinity/utils';
import {
	getCloseLookupTableInstruction,
	getCreateLookupTableInstruction,
	getDeactivateLookupTableInstruction,
	getExtendLookupTableInstruction,
	getFreezeLookupTableInstruction
} from '@solana-program/address-lookup-table';
import {
	getRequestUnitsInstruction,
	getSetLoadedAccountsDataSizeLimitInstruction
} from '@solana-program/compute-budget';
import { getAddMemoInstruction } from '@solana-program/memo';
import {
	getAuthorizeCheckedInstruction,
	getAuthorizeCheckedWithSeedInstruction,
	getAuthorizeInstruction,
	getAuthorizeWithSeedInstruction,
	getDelegateStakeInstruction,
	getGetMinimumDelegationInstruction,
	getInitializeCheckedInstruction,
	getInitializeInstruction,
	getSetLockupCheckedInstruction,
	getSetLockupInstruction,
	getWithdrawInstruction,
	StakeAuthorize,
	type LockupArgs
} from '@solana-program/stake';
import {
	getAdvanceNonceAccountInstruction,
	getAllocateInstruction,
	getAllocateWithSeedInstruction,
	getAssignInstruction,
	getAssignWithSeedInstruction,
	getAuthorizeNonceAccountInstruction,
	getCreateAccountAllowPrefundInstruction,
	getCreateAccountInstruction,
	getCreateAccountWithSeedInstruction,
	getInitializeNonceAccountInstruction,
	getTransferSolWithSeedInstruction,
	getUpgradeNonceAccountInstruction,
	getWithdrawNonceAccountInstruction
} from '@solana-program/system';
import {
	AuthorityType,
	getApproveCheckedInstruction,
	getApproveInstruction,
	getBatchInstruction,
	getBatchInstructionDataEncoder,
	getBurnCheckedInstruction,
	getBurnInstruction,
	getCloseAccountInstruction,
	getCreateAssociatedTokenIdempotentInstruction,
	getCreateAssociatedTokenInstruction,
	getInitializeAccount2Instruction,
	getInitializeAccount3Instruction,
	getInitializeAccountInstruction,
	getInitializeMint2Instruction,
	getInitializeMintInstruction,
	getInitializeMultisig2Instruction,
	getSetAuthorityInstruction,
	getTransferCheckedInstruction,
	getUnwrapLamportsInstruction,
	TokenInstruction
} from '@solana-program/token';
import {
	getApproveCheckedInstruction as getToken2022ApproveCheckedInstruction,
	getApproveInstruction as getToken2022ApproveInstruction,
	getBatchInstruction as getToken2022BatchInstruction,
	getBurnCheckedInstruction as getToken2022BurnCheckedInstruction,
	getBurnInstruction as getToken2022BurnInstruction,
	getCloseAccountInstruction as getToken2022CloseAccountInstruction,
	getInitializeAccount3Instruction as getToken2022InitializeAccount3Instruction,
	getInitializeImmutableOwnerInstruction as getToken2022InitializeImmutableOwnerInstruction,
	getPermissionedBurnInstruction as getToken2022PermissionedBurnInstruction,
	getSetAuthorityInstruction as getToken2022SetAuthorityInstruction,
	getTransferCheckedInstruction as getToken2022TransferCheckedInstruction,
	getUnwrapLamportsInstruction as getToken2022UnwrapLamportsInstruction,
	AuthorityType as Token2022AuthorityType
} from '@solana-program/token-2022';
import {
	AccountRole,
	address,
	createNoopSigner,
	type Base58EncodedBytes,
	type ProgramDerivedAddress,
	type Rpc,
	type SolanaRpcApi
} from '@solana/kit';
import type { MockInstance } from 'vitest';

vi.mock('$sol/providers/sol-rpc.providers', () => ({
	solanaHttpRpc: vi.fn(),
	solanaWebSocketRpc: vi.fn()
}));

describe('sol-instructions.utils', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('mapSolParsedInstruction', () => {
		const network: SolanaNetworkType = 'mainnet';

		const mockInstruction: SolRpcInstruction = {
			parsed: { type: 'mock-type', info: {} },
			program: 'mock-program',
			programId: address(mockSolAddress),
			programAddress: address(mockSolAddress)
		};

		let originalMapGet = Map.prototype.get;

		beforeEach(() => {
			vi.clearAllMocks();

			originalMapGet = Map.prototype.get;

			vi.spyOn(Map.prototype, 'get').mockReturnValue(undefined);
		});

		afterEach(() => {
			Map.prototype.get = originalMapGet;
		});

		it('should return undefined if instruction does not have parsed data', async () => {
			const instruction: SolRpcInstruction = {
				data: 'mock-data' as Base58EncodedBytes,
				programId: address(SYSTEM_PROGRAM_ADDRESS),
				programAddress: address(SYSTEM_PROGRAM_ADDRESS),
				accounts: [address(mockSolAddress), address(mockSolAddress2)]
			};

			const result = await mapSolParsedInstruction({
				identity: mockIdentity,
				instruction,
				network
			});

			expect(result).toBeUndefined();
		});

		it('should return undefined if info is nullish', async () => {
			const instruction: SolRpcInstruction = {
				...mockInstruction,
				parsed: { ...mockInstruction.parsed, info: undefined }
			};

			const result = await mapSolParsedInstruction({
				identity: mockIdentity,
				instruction,
				network
			});

			expect(result).toBeUndefined();
		});

		it('should log a warning if the program address is unrecognized', async () => {
			const instruction: SolRpcInstruction = {
				...mockInstruction,
				programId: address(mockSolAddress),
				programAddress: address(mockSolAddress)
			};

			const result = await mapSolParsedInstruction({
				identity: mockIdentity,
				instruction,
				network
			});

			expect(result).toBeUndefined();
			expect(console.warn).toHaveBeenCalledWith(
				`Could not map Solana instruction of type ${instruction.parsed.type} for program ${instruction.programAddress}`,
				instruction
			);
		});

		describe('with a System parsed instruction', () => {
			it('should map a valid `createAccount` instruction', async () => {
				const mockCreateAccountInstruction: SolRpcInstruction = {
					...mockInstruction,
					programAddress: address(SYSTEM_PROGRAM_ADDRESS),
					parsed: {
						type: 'createAccount',
						info: {
							newAccount: 'toAddress',
							lamports: 100n,
							source: 'fromAddress'
						}
					}
				};

				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: mockCreateAccountInstruction,
					network
				});

				expect(result).toEqual({
					value: 100n,
					from: 'fromAddress',
					to: 'toAddress'
				});
			});

			it('should map a valid `transfer` instruction', async () => {
				const mockTransferInstruction: SolRpcInstruction = {
					...mockInstruction,
					programAddress: address(SYSTEM_PROGRAM_ADDRESS),
					parsed: {
						type: 'transfer',
						info: {
							destination: 'toAddress',
							lamports: 100n,
							source: 'fromAddress'
						}
					}
				};

				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: mockTransferInstruction,
					network
				});

				expect(result).toEqual({
					value: 100n,
					from: 'fromAddress',
					to: 'toAddress'
				});
			});

			it('should return undefined for non-mapped instruction', async () => {
				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: {
						...mockInstruction,
						programAddress: address(SYSTEM_PROGRAM_ADDRESS),
						parsed: { type: 'other-type', info: {} }
					},
					network
				});

				expect(result).toBeUndefined();
			});
		});

		describe('with a Token parsed instruction', () => {
			let mockGetAccountInfo: MockInstance;

			const mockTokenAddress: SplTokenAddress = JUP_TOKEN.address;

			const mockTokenInstruction: SolRpcInstruction = {
				...mockInstruction,
				programAddress: address(TOKEN_PROGRAM_ADDRESS),
				parsed: {
					type: 'transfer',
					info: {
						destination: mockSolAddress2,
						amount: '50',
						source: mockSolAddress
					}
				}
			};

			beforeEach(() => {
				mockGetAccountInfo = vi.fn(() => ({
					send: vi.fn(() => ({
						value: {
							data: { parsed: { info: { mint: mockTokenAddress } } }
						}
					}))
				}));

				const mockRpc = { getAccountInfo: mockGetAccountInfo } as unknown as Rpc<SolanaRpcApi>;

				vi.mocked(solanaHttpRpc).mockReturnValue(mockRpc);
			});

			describe('with `transfer` instruction', () => {
				it('should map a valid `transfer` instruction', async () => {
					const result = await mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockTokenInstruction,
						network
					});

					expect(result).toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});

					expect(mockGetAccountInfo).toHaveBeenCalledExactlyOnceWith(mockSolAddress, {
						encoding: 'jsonParsed'
					});
				});

				it('should fetch token address from destination account info if not provided by source info', async () => {
					mockGetAccountInfo.mockReturnValueOnce({
						send: vi.fn(() => ({ value: { data: {} } }))
					});

					const result = await mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockTokenInstruction,
						network
					});

					expect(result).toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});

					expect(mockGetAccountInfo).toHaveBeenCalledTimes(2);
					expect(mockGetAccountInfo).toHaveBeenNthCalledWith(1, mockSolAddress, {
						encoding: 'jsonParsed'
					});
					expect(mockGetAccountInfo).toHaveBeenNthCalledWith(2, mockSolAddress2, {
						encoding: 'jsonParsed'
					});
				});

				it('should not call getAccountInfo for `transfer` instruction if token address is already mapped', async () => {
					await expect(
						mapSolParsedInstruction({
							identity: mockIdentity,
							instruction: mockTokenInstruction,
							network,
							addressToToken: { [mockSolAddress]: mockTokenAddress }
						})
					).resolves.toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});

					expect(mockGetAccountInfo).not.toHaveBeenCalled();

					await expect(
						mapSolParsedInstruction({
							identity: mockIdentity,
							instruction: mockTokenInstruction,
							network,
							addressToToken: { [mockSolAddress2]: mockTokenAddress }
						})
					).resolves.toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});
				});
			});

			it('should map a valid `transferChecked` instruction', async () => {
				const mockTransferCheckedInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'transferChecked',
						info: {
							destination: mockSolAddress2,
							tokenAmount: {
								amount: '50'
							},
							source: mockSolAddress,
							mint: mockTokenAddress
						}
					}
				};

				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: mockTransferCheckedInstruction,
					network
				});

				expect(result).toEqual({
					value: 50n,
					from: mockSolAddress,
					to: mockSolAddress2,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `closeAccount` instruction', async () => {
				const mockCloseAccountInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'closeAccount',
						info: {
							destination: mockSolAddress2,
							account: mockSolAddress
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockCloseAccountInstruction,
						network
					})
				).resolves.toEqual({
					value: ZERO,
					from: mockSolAddress,
					to: mockSolAddress2
				});

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockCloseAccountInstruction,
						network,
						cumulativeBalances: { [mockSolAddress]: 100n }
					})
				).resolves.toEqual({
					value: 100n,
					from: mockSolAddress,
					to: mockSolAddress2
				});

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockCloseAccountInstruction,
						network,
						cumulativeBalances: { [mockSolAddress2]: 100n }
					})
				).resolves.toEqual({
					value: -100n,
					from: mockSolAddress,
					to: mockSolAddress2
				});
			});

			it('should map a valid `mintTo` instruction', async () => {
				const mockMintToInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'mintTo',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							amount: '12345'
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockMintToInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockTokenAddress,
					to: mockSolAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `burn` instruction', async () => {
				const mockBurnInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'burn',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							amount: '12345'
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockBurnInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockSolAddress,
					to: mockTokenAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `mintToChecked` instruction', async () => {
				const mockMintToCheckedInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'mintToChecked',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							tokenAmount: { amount: '12345' }
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockMintToCheckedInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockTokenAddress,
					to: mockSolAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `burnChecked` instruction', async () => {
				const mockBurnCheckedInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'burnChecked',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							tokenAmount: { amount: '12345' }
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockBurnCheckedInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockSolAddress,
					to: mockTokenAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should return undefined for non-mapped instruction', async () => {
				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: { ...mockTokenInstruction, parsed: { type: 'other-type', info: {} } },
					network
				});

				expect(result).toBeUndefined();
			});
		});

		describe('with a Token-2022 parsed instruction', () => {
			let mockGetAccountInfo: MockInstance;

			const mockTokenAddress: SplTokenAddress = JUP_TOKEN.address;

			const mockTokenInstruction: SolRpcInstruction = {
				...mockInstruction,
				programAddress: address(TOKEN_2022_PROGRAM_ADDRESS),
				parsed: {
					type: 'transfer',
					info: {
						destination: mockSolAddress2,
						amount: '50',
						source: mockSolAddress
					}
				}
			};

			beforeEach(() => {
				mockGetAccountInfo = vi.fn(() => ({
					send: vi.fn(() => ({
						value: {
							data: { parsed: { info: { mint: mockTokenAddress } } }
						}
					}))
				}));

				const mockRpc = { getAccountInfo: mockGetAccountInfo } as unknown as Rpc<SolanaRpcApi>;

				vi.mocked(solanaHttpRpc).mockReturnValue(mockRpc);
			});

			describe('with `transfer` instruction', () => {
				it('should map a valid `transfer` instruction', async () => {
					const result = await mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockTokenInstruction,
						network
					});

					expect(result).toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});

					expect(mockGetAccountInfo).toHaveBeenCalledExactlyOnceWith(mockSolAddress, {
						encoding: 'jsonParsed'
					});
				});

				it('should fetch token address from destination account info if not provided by source info', async () => {
					mockGetAccountInfo.mockReturnValueOnce({
						send: vi.fn(() => ({ value: { data: {} } }))
					});

					const result = await mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockTokenInstruction,
						network
					});

					expect(result).toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});

					expect(mockGetAccountInfo).toHaveBeenCalledTimes(2);
					expect(mockGetAccountInfo).toHaveBeenNthCalledWith(1, mockSolAddress, {
						encoding: 'jsonParsed'
					});
					expect(mockGetAccountInfo).toHaveBeenNthCalledWith(2, mockSolAddress2, {
						encoding: 'jsonParsed'
					});
				});

				it('should not call getAccountInfo for `transfer` instruction if token address is already mapped', async () => {
					await expect(
						mapSolParsedInstruction({
							identity: mockIdentity,
							instruction: mockTokenInstruction,
							network,
							addressToToken: { [mockSolAddress]: mockTokenAddress }
						})
					).resolves.toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});

					expect(mockGetAccountInfo).not.toHaveBeenCalled();

					await expect(
						mapSolParsedInstruction({
							identity: mockIdentity,
							instruction: mockTokenInstruction,
							network,
							addressToToken: { [mockSolAddress2]: mockTokenAddress }
						})
					).resolves.toEqual({
						value: 50n,
						from: mockSolAddress,
						to: mockSolAddress2,
						tokenAddress: mockTokenAddress
					});
				});
			});

			it('should map a valid `transferChecked` instruction', async () => {
				const mockTransferCheckedInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'transferChecked',
						info: {
							destination: mockSolAddress2,
							tokenAmount: {
								amount: '50'
							},
							source: mockSolAddress,
							mint: mockTokenAddress
						}
					}
				};

				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: mockTransferCheckedInstruction,
					network
				});

				expect(result).toEqual({
					value: 50n,
					from: mockSolAddress,
					to: mockSolAddress2,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `closeAccount` instruction', async () => {
				const mockCloseAccountInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'closeAccount',
						info: {
							destination: mockSolAddress2,
							account: mockSolAddress
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockCloseAccountInstruction,
						network
					})
				).resolves.toEqual({
					value: ZERO,
					from: mockSolAddress,
					to: mockSolAddress2
				});

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockCloseAccountInstruction,
						network,
						cumulativeBalances: { [mockSolAddress]: 100n }
					})
				).resolves.toEqual({
					value: 100n,
					from: mockSolAddress,
					to: mockSolAddress2
				});

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockCloseAccountInstruction,
						network,
						cumulativeBalances: { [mockSolAddress2]: 100n }
					})
				).resolves.toEqual({
					value: -100n,
					from: mockSolAddress,
					to: mockSolAddress2
				});
			});

			it('should map a valid `mintTo` instruction', async () => {
				const mockMintToInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'mintTo',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							amount: '12345'
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockMintToInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockTokenAddress,
					to: mockSolAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `burn` instruction', async () => {
				const mockBurnInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'burn',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							amount: '12345'
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockBurnInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockSolAddress,
					to: mockTokenAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `mintToChecked` instruction', async () => {
				const mockMintToCheckedInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'mintToChecked',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							tokenAmount: { amount: '12345' }
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockMintToCheckedInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockTokenAddress,
					to: mockSolAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should map a valid `burnChecked` instruction', async () => {
				const mockBurnCheckedInstruction: SolRpcInstruction = {
					...mockTokenInstruction,
					parsed: {
						type: 'burnChecked',
						info: {
							account: mockSolAddress,
							mint: mockTokenAddress,
							tokenAmount: { amount: '12345' }
						}
					}
				};

				await expect(
					mapSolParsedInstruction({
						identity: mockIdentity,
						instruction: mockBurnCheckedInstruction,
						network
					})
				).resolves.toEqual({
					value: 12345n,
					from: mockSolAddress,
					to: mockTokenAddress,
					tokenAddress: mockTokenAddress
				});
			});

			it('should return undefined for non-mapped instruction', async () => {
				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: { ...mockTokenInstruction, parsed: { type: 'other-type', info: {} } },
					network
				});

				expect(result).toBeUndefined();
			});
		});

		describe('with an Associated Token Account parsed instruction', () => {
			const mockAtaInstruction: SolRpcInstruction = {
				...mockInstruction,
				programAddress: address(ASSOCIATED_TOKEN_ACCOUNT_PROGRAM_ADDRESS),
				parsed: { type: 'create', info: {} }
			};

			it('should map a valid `create` instruction with inner instructions', async () => {
				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: mockAtaInstruction,
					network
				});

				expect(result).toBeUndefined();
			});

			it('should map a valid `createIdempotent` instruction with inner instructions', async () => {
				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: { ...mockAtaInstruction, parsed: { type: 'createIdempotent', info: {} } },
					network
				});

				expect(result).toBeUndefined();
			});

			it('should return undefined for non-mapped instruction', async () => {
				const result = await mapSolParsedInstruction({
					identity: mockIdentity,
					instruction: { ...mockAtaInstruction, parsed: { type: 'other-type', info: {} } },
					network
				});

				expect(result).toBeUndefined();
			});
		});
	});

	describe('mapSolInstruction', () => {
		const { instructions: mockInstructions } = mockSolParsedTransactionMessage;

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(solInstructionsComputeBudgetUtils, 'parseSolComputeBudgetInstruction');
			vi.spyOn(solInstructionsSystemUtils, 'parseSolSystemInstruction');
			vi.spyOn(solInstructionsTokenUtils, 'parseSolTokenInstruction');
			vi.spyOn(solInstructionsToken2022Utils, 'parseSolToken2022Instruction');
			vi.spyOn(solInstructionsAtaUtils, 'parseSolAtaInstruction');
			vi.spyOn(solInstructionsStakeUtils, 'parseSolStakeInstruction');
			vi.spyOn(solInstructionsLookupTableUtils, 'parseSolLookupTableInstruction');
			vi.spyOn(solInstructionsMemoUtils, 'parseSolMemoInstruction');
		});

		it('should surface the directives of a Compute Budget instruction', () => {
			const [mockInstruction1, mockInstruction2, mockInstruction3] = mockInstructions.filter(
				({ programAddress }) => programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS
			);

			assertNonNullish(mockInstruction1, 'Compute Budget instruction 1 not found');
			assertNonNullish(mockInstruction2, 'Compute Budget instruction 2 not found');

			expect(mockInstruction3).toBeUndefined();

			expect(mapSolInstruction({ instruction: mockInstruction1 })).toStrictEqual({
				amount: undefined,
				computeUnitLimit: 152_343n
			});
			expect(mapSolInstruction({ instruction: mockInstruction2 })).toStrictEqual({
				amount: undefined,
				computeUnitPrice: 1_563_686n
			});

			expect(parseSolComputeBudgetInstruction).toHaveBeenCalledTimes(2);

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should ignore a Compute Budget instruction that does not price the transaction', () => {
			const instruction = getSetLoadedAccountsDataSizeLimitInstruction({
				accountDataSizeLimit: 64_000
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on the deprecated RequestUnits instruction, which it cannot price', () => {
			const instruction = getRequestUnitsInstruction({ units: 200_000, additionalFee: 1_000_000 });

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a malformed Compute Budget instruction instead of throwing', () => {
			const malformedInstruction: SolInstruction = {
				programAddress: address(COMPUTE_BUDGET_PROGRAM_ADDRESS)
			};

			expect(mapSolInstruction({ instruction: malformedInstruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).toHaveBeenCalledOnce();
		});

		it('should map a valid System instruction', () => {
			const [mockInstruction1, mockInstruction2, mockInstruction3] = mockInstructions.filter(
				({ programAddress }) => programAddress === SYSTEM_PROGRAM_ADDRESS
			);

			assertNonNullish(mockInstruction1, 'System instruction 1 not found');
			assertNonNullish(mockInstruction2, 'System instruction 2 not found');

			expect(mockInstruction3).toBeUndefined();

			expect(mapSolInstruction({ instruction: mockInstruction1 })).toStrictEqual({
				amount: 5100n,
				destination: 'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
				source: '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q'
			});
			// The recorded message opens a token account with the reserve the chain charged at the time,
			// and initialises it right after.
			expect(
				mapSolInstruction({
					instruction: mockInstruction2,
					rentExemptMinimum: 2_039_280n,
					initialised: true
				})
			).toStrictEqual({
				amount: 2039280n,
				payer: '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q'
			});

			expect(parseSolSystemInstruction).toHaveBeenCalledTimes(2);
			expect(parseSolSystemInstruction).toHaveBeenNthCalledWith(1, mockInstruction1);
			expect(parseSolSystemInstruction).toHaveBeenNthCalledWith(2, mockInstruction2);

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccount` instruction that opens a System-owned account', () => {
			// Nothing governs such an account but the key it is opened at, so its lamports are spendable
			// by whoever holds that key. The review has no counterparty to name it as, which is what let
			// it ride along inside a neighbouring transfer's figure.
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_000_000_000n,
				space: ZERO,
				programAddress: address(SYSTEM_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should state the rent of a `CreateAccount` instruction that opens an account for a program', () => {
			// How a dApp legitimately asks for an account: a swap routed through Whirlpool opens its
			// wrapped SOL account this way before initialising it. The token program governs what leaves
			// it, so the lamports are the rent of that operation rather than a transfer.
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_488_440n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(
				mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n, initialised: true })
			).toStrictEqual({
				amount: 1_488_440n,
				payer: mockSolAddress
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it.each([
			{ program: 'Token', programAddress: TOKEN_PROGRAM_ADDRESS },
			{ program: 'Token-2022', programAddress: TOKEN_2022_PROGRAM_ADDRESS }
		])(
			'should fail closed on a `CreateAccount` instruction for the $program program the message does not initialise',
			({ programAddress }) => {
				// Nobody holds such an account yet, and initialising one needs nobody's signature, so
				// whoever later names themselves its holder can close it and take its lamports.
				const instruction = getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress2)),
					lamports: 1_488_440n,
					space: 165n,
					programAddress: address(programAddress)
				});

				expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			}
		);

		it.each([
			{ program: 'Stake', programAddress: STAKE_PROGRAM_ADDRESS, space: 200n, rent: 1_666_240n },
			{ program: 'Vote', programAddress: VOTE_PROGRAM_ADDRESS, space: 3_762n, rent: 19_761_200n },
			// A program buffer's header, before any program data.
			{
				program: 'upgradeable loader',
				programAddress: BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS,
				space: 37n,
				rent: 838_200n
			}
		])(
			'should fail closed on a `CreateAccount` instruction for the $program program the message does not initialise',
			({ programAddress, space, rent }) => {
				// Each names who can take everything the account holds when it is initialised, or lets
				// anyone close it before, without the account's signature, so whoever comes first can
				// empty what the user paid.
				const instruction = getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress2)),
					lamports: rent,
					space,
					programAddress: address(programAddress)
				});

				expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			}
		);

		it('should state the rent of a `CreateAccount` instruction for the Stake program the message initialises', () => {
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_666_240n,
				space: 200n,
				programAddress: address(STAKE_PROGRAM_ADDRESS)
			});

			expect(
				mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n, initialised: true })
			).toStrictEqual({
				amount: 1_666_240n,
				payer: mockSolAddress
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountWithSeed` instruction opening a stake account the message does not initialise', () => {
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: address(mockSolAddress2),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'stake',
				amount: 1_666_240n,
				space: 200n,
				programAddress: address(STAKE_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountWithSeed` instruction that opens a System-owned account', () => {
			// No key signs for a derived address, but System `transferSolWithSeed` spends such an account
			// against a signature from its base, so this funds a native wallet just as a plain creation
			// does - and the review can name it no better.
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: address(mockSolAddress2),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'vault',
				amount: 1_000_000_000n,
				space: ZERO,
				programAddress: address(SYSTEM_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should state the rent of a `CreateAccountWithSeed` instruction that opens an account for a program', () => {
			// The owning program governs what leaves it, so the lamports are the rent of the operation
			// the creation belongs to, exactly as for the plain form.
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: address(mockSolAddress2),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'vault',
				amount: 1_488_440n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(
				mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n, initialised: true })
			).toStrictEqual({
				amount: 1_488_440n,
				payer: mockSolAddress
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountWithSeed` instruction opening a Token-2022 account the message does not initialise', () => {
			// The size is the request's own choice and the rent is measured by it: 10 MiB at its exact
			// rent is 53_268_311_040 lamports while a token account costs 1_488_440.
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: address(mockSolAddress2),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'vault',
				amount: 53_268_311_040n,
				space: 10_485_760n,
				programAddress: address(TOKEN_2022_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountAllowPrefund` instruction that opens a System-owned account', () => {
			// A third opcode onto the same spendable account. It needs no payer of its own, which is why
			// only the owner is read.
			const instruction = getCreateAccountAllowPrefundInstruction({
				newAccount: createNoopSigner(address(mockSolAddress2)),
				payer: createNoopSigner(address(mockSolAddress)),
				lamports: 1_000_000_000n,
				space: ZERO,
				programAddress: address(SYSTEM_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountAllowPrefund` instruction opening an account for a program', () => {
			// Refused whatever the owner: the field it states is what it adds, not what the account
			// ends up holding, and the pre-state that would settle the difference is not available here.
			const instruction = getCreateAccountAllowPrefundInstruction({
				newAccount: createNoopSigner(address(mockSolAddress2)),
				payer: createNoopSigner(address(mockSolAddress)),
				lamports: 2_039_280n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountAllowPrefund` instruction that states no payer', () => {
			// The account prefunds itself, so there is no payer meta at all. The refusal must not depend
			// on reading one.
			const instruction = getCreateAccountAllowPrefundInstruction({
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_000_000_000n,
				space: ZERO,
				programAddress: address(SYSTEM_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on an `Assign` instruction, which hands an account to a program', () => {
			// The account is the instruction's only meta and a required signer, and the connected wallet
			// signs every message it is sent, so a request can name the wallet itself. The System
			// program's version of the authority change already refused for a token account.
			const instruction = getAssignInstruction({
				account: createNoopSigner(address(mockSolAddress)),
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on an `AssignWithSeed` instruction', () => {
			const instruction = getAssignWithSeedInstruction({
				account: address(mockSolAddress2),
				baseAccount: createNoopSigner(address(mockSolAddress)),
				base: address(mockSolAddress),
				seed: 'vault',
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it.each([
			{ program: 'the Stake program', owner: STAKE_PROGRAM_ADDRESS, space: 200n, rent: 1_666_240n },
			{ program: 'an application program', owner: mockSolAddress3, space: ZERO, rent: 650_240n }
		])(
			'should fail closed on a `CreateAccount` instruction that opens the wallet itself for $program',
			({ owner, space, rent }) => {
				// Paid by the dApp, funded with exactly the rent of its size and initialised by the message,
				// so the same creation at any other address reads as that rent. At the wallet's address it
				// hands the wallet over.
				const creation = (newAccount: string) =>
					getCreateAccountInstruction({
						payer: createNoopSigner(address(mockSolAddress2)),
						newAccount: createNoopSigner(address(newAccount)),
						lamports: rent,
						space,
						programAddress: address(owner)
					});

				expect(
					mapSolInstruction({
						instruction: creation(mockSolAddress4),
						userAddress: mockSolAddress,
						rentExemptMinimum: 1_488_440n,
						initialised: true
					})
				).toStrictEqual({ amount: rent, payer: mockSolAddress2 });

				expect(
					mapSolInstruction({
						instruction: creation(mockSolAddress),
						userAddress: mockSolAddress,
						rentExemptMinimum: 1_488_440n
					})
				).toStrictEqual({ amount: undefined, ambiguous: true });

				expect(console.warn).not.toHaveBeenCalled();
			}
		);

		it('should fail closed on a `CreateAccountWithSeed` instruction that opens the wallet itself', () => {
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress2)),
				newAccount: address(mockSolAddress),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'vault',
				amount: 1_666_240n,
				space: 200n,
				programAddress: address(STAKE_PROGRAM_ADDRESS)
			});

			expect(
				mapSolInstruction({
					instruction,
					userAddress: mockSolAddress,
					rentExemptMinimum: 1_488_440n
				})
			).toStrictEqual({ amount: undefined, ambiguous: true });

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccount` instruction that funds beyond the rent of its size', () => {
			// A token account opened, initialised and closed in one message hands its whole balance to
			// whoever the close names, so anything above rent is a payment the creation states no
			// destination for. 165 bytes cost what the chain charges a token account, here 1_488_440.
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_000_000_000n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a rent-exact creation over-funded by a single lamport', () => {
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_488_441n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});
		});

		it('should fail closed on a creation funded at the rent the chain charged before lowering it', () => {
			// 2_039_280 lamports was a token account's reserve at 6_960 lamports per byte. The network
			// lowers that price in steps, and a price kept in the wallet let each cut pass as rent.
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 2_039_280n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});
		});

		it('should hold a creation of another size to the reserve scaled to it', () => {
			// A Meteora DLMM position is 8_120 bytes, which mainnet charged 41_899_840 lamports for while
			// a token account cost 1_488_440.
			const creation = (lamports: bigint) =>
				getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress2)),
					lamports,
					space: 8_120n,
					programAddress: address(mockSolAddress3)
				});

			expect(
				mapSolInstruction({ instruction: creation(41_899_840n), rentExemptMinimum: 1_488_440n })
			).toStrictEqual({ amount: 41_899_840n, payer: mockSolAddress });

			expect(
				mapSolInstruction({ instruction: creation(41_899_841n), rentExemptMinimum: 1_488_440n })
			).toStrictEqual({ amount: undefined, ambiguous: true });
		});

		it('should fail closed on a creation for a program when the chain did not say what rent costs', () => {
			// Without the chain's figure there is no line to hold the creation to.
			const instruction = getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(mockSolAddress2)),
				lamports: 1_488_440n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});
		});

		it('should fail closed on a `CreateAccountWithSeed` instruction that funds beyond its rent', () => {
			// The seed form pays out the same way the plain one does, so the bound has to hold here too:
			// stating an over-funded creation as rent would call a payment the cost of an operation.
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: address(mockSolAddress2),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'vault',
				amount: 1_000_000_000n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, rentExemptMinimum: 1_488_440n })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `CreateAccountWithSeed` instruction when the chain did not say what rent costs', () => {
			const instruction = getCreateAccountWithSeedInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: address(mockSolAddress2),
				base: address(mockSolAddress3),
				baseAccount: createNoopSigner(address(mockSolAddress3)),
				seed: 'vault',
				amount: 1_488_440n,
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});
		});

		it('should state a `WithdrawNonceAccount` instruction that pays the wallet as the transfer it is', () => {
			const instruction = getWithdrawNonceAccountInstruction({
				nonceAccount: address(mockSolAddress2),
				recipientAccount: address(mockSolAddress),
				nonceAuthority: createNoopSigner(address(mockSolAddress)),
				withdrawAmount: 5_000n
			});

			expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
				amount: 5_000n,
				source: mockSolAddress2,
				destination: mockSolAddress
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		// The nonce account is not one the balance changes read, so lamports it pays anywhere but the
		// wallet would leave without a line on the review saying so.
		it('should fail closed on a `WithdrawNonceAccount` instruction that pays anywhere but the wallet', () => {
			const instruction = getWithdrawNonceAccountInstruction({
				nonceAccount: address(mockSolAddress2),
				recipientAccount: address(mockSolAddress3),
				nonceAuthority: createNoopSigner(address(mockSolAddress)),
				withdrawAmount: 5_000n
			});

			expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should state a `TransferSolWithSeed` instruction that pays the wallet as the transfer it is', () => {
			const instruction = getTransferSolWithSeedInstruction({
				source: address(mockSolAddress2),
				baseAccount: createNoopSigner(address(mockSolAddress)),
				destination: address(mockSolAddress),
				amount: 7_000n,
				fromSeed: 'vault',
				fromOwner: address(SYSTEM_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
				amount: 7_000n,
				source: mockSolAddress2,
				destination: mockSolAddress
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		// The seed-derived source is never the wallet itself, so the same holds as for a nonce account.
		it('should fail closed on a `TransferSolWithSeed` instruction that pays anywhere but the wallet', () => {
			const instruction = getTransferSolWithSeedInstruction({
				source: address(mockSolAddress2),
				baseAccount: createNoopSigner(address(mockSolAddress)),
				destination: address(mockSolAddress3),
				amount: 7_000n,
				fromSeed: 'vault',
				fromOwner: address(SYSTEM_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on an `InitializeNonceAccount` instruction, which names who may withdraw', () => {
			const instruction = getInitializeNonceAccountInstruction({
				nonceAccount: address(mockSolAddress2),
				nonceAuthority: address(mockSolAddress3)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on an `AuthorizeNonceAccount` instruction, which changes who may withdraw', () => {
			const instruction = getAuthorizeNonceAccountInstruction({
				nonceAccount: address(mockSolAddress2),
				nonceAuthority: createNoopSigner(address(mockSolAddress)),
				newNonceAuthority: address(mockSolAddress3)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on an `Allocate` instruction, which states only a length', () => {
			const instruction = getAllocateInstruction({
				newAccount: createNoopSigner(address(mockSolAddress)),
				space: 165n
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on an `AllocateWithSeed` instruction', () => {
			const instruction = getAllocateWithSeedInstruction({
				newAccount: address(mockSolAddress2),
				baseAccount: createNoopSigner(address(mockSolAddress)),
				base: address(mockSolAddress),
				seed: 'vault',
				space: 165n,
				programAddress: address(TOKEN_PROGRAM_ADDRESS)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should ignore an `AdvanceNonceAccount` instruction, which uses a nonce rather than deciding anything', () => {
			const instruction = getAdvanceNonceAccountInstruction({
				nonceAccount: address(mockSolAddress2),
				nonceAuthority: createNoopSigner(address(mockSolAddress))
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should ignore an `UpgradeNonceAccount` instruction', () => {
			const instruction = getUpgradeNonceAccountInstruction({
				nonceAccount: address(mockSolAddress2)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a System instruction the parser does not know', () => {
			// The parsers end in an exhaustive switch that throws, and the System set is closed, so the
			// mapper's own fallthrough is unreachable: an instruction added to the program in future
			// arrives as a throw. It has to become a refusal rather than crash the decode.
			const instruction: SolInstruction = {
				programAddress: address(SYSTEM_PROGRAM_ADDRESS),
				accounts: [],
				data: Uint8Array.from([99, 0, 0, 0])
			};

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).toHaveBeenCalledOnce();
		});

		it('should map a valid Token instruction', () => {
			const [mockInstruction1, mockInstruction2, mockInstruction3] = mockInstructions.filter(
				({ programAddress }) => programAddress === TOKEN_PROGRAM_ADDRESS
			);

			assertNonNullish(mockInstruction1, 'Token instruction 1 not found');
			assertNonNullish(mockInstruction2, 'Token instruction 2 not found');

			expect(mockInstruction3).toBeUndefined();

			expect(mapSolInstruction({ instruction: mockInstruction1 })).toStrictEqual({
				amount: undefined,
				unreviewed: true
			});

			expect(parseSolTokenInstruction).toHaveBeenCalledOnce();
			expect(parseSolTokenInstruction).toHaveBeenNthCalledWith(1, mockInstruction1);

			expect(console.warn).toHaveBeenCalledOnce();
			expect(console.warn).toHaveBeenNthCalledWith(
				1,
				`Could not map Solana Token instruction of type ${TokenInstruction.InitializeAccount}`
			);
		});

		it('should ignore a close that pays the user back', () => {
			// The swap this message performs closes the wrapped SOL account it opened and names the
			// signer as the destination, which is the shape every routed swap ends in. Nothing leaves
			// the user, so there is nothing for the summary to state.
			const [_, closeInstruction] = mockInstructions.filter(
				({ programAddress }) => programAddress === TOKEN_PROGRAM_ADDRESS
			);

			assertNonNullish(closeInstruction, 'Close instruction not found');

			expect(
				mapSolInstruction({
					instruction: closeInstruction,
					userAddress: '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q'
				})
			).toStrictEqual({ amount: undefined });

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a close that pays somebody else', () => {
			// Closing hands the account's whole lamport balance to the destination the instruction
			// names - the rent, and for a wrapped SOL account everything wrapped in it. A destination
			// that is not the user's is value leaving with no amount the summary could carry.
			const [_, closeInstruction] = mockInstructions.filter(
				({ programAddress }) => programAddress === TOKEN_PROGRAM_ADDRESS
			);

			assertNonNullish(closeInstruction, 'Close instruction not found');

			expect(
				mapSolInstruction({ instruction: closeInstruction, userAddress: mockSolAddress })
			).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});
		});

		it('should fail closed on a close when the user is not known', () => {
			const [_, closeInstruction] = mockInstructions.filter(
				({ programAddress }) => programAddress === TOKEN_PROGRAM_ADDRESS
			);

			assertNonNullish(closeInstruction, 'Close instruction not found');

			expect(mapSolInstruction({ instruction: closeInstruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});
		});

		it('should forward the delegate as destination and flag an `Approve` instruction as an approval', () => {
			const instruction = getApproveInstruction({
				source: address(mockSolAddress),
				delegate: address(mockSolAddress2),
				owner: address(mockSolAddress),
				amount: 100n
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				isApproval: true
			});
		});

		it('should surface the mint as tokenAddress for a `TransferChecked` instruction', () => {
			const instruction = getTransferCheckedInstruction({
				source: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				destination: address(mockSolAddress2),
				authority: address(mockSolAddress),
				amount: 100n,
				decimals: 6
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: JUP_TOKEN.address
			});
		});

		it('should forward the delegate as destination, surface the mint and flag an `ApproveChecked` instruction as an approval', () => {
			const instruction = getApproveCheckedInstruction({
				source: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				delegate: address(mockSolAddress2),
				owner: address(mockSolAddress),
				amount: 100n,
				decimals: 6
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: JUP_TOKEN.address,
				isApproval: true
			});
		});

		it('should surface the mint as tokenAddress for a Token-2022 `TransferChecked` instruction', () => {
			const instruction = getToken2022TransferCheckedInstruction({
				source: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				destination: address(mockSolAddress2),
				authority: address(mockSolAddress),
				amount: 100n,
				decimals: 6
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: JUP_TOKEN.address
			});
		});

		it('should forward the delegate and flag a Token-2022 `Approve` instruction as an approval', () => {
			const instruction = getToken2022ApproveInstruction({
				source: address(mockSolAddress),
				delegate: address(mockSolAddress2),
				owner: address(mockSolAddress),
				amount: 100n
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				isApproval: true
			});
		});

		it('should forward the delegate, surface the mint and flag a Token-2022 `ApproveChecked` instruction as an approval', () => {
			const instruction = getToken2022ApproveCheckedInstruction({
				source: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				delegate: address(mockSolAddress2),
				owner: address(mockSolAddress),
				amount: 100n,
				decimals: 6
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: 100n,
				source: mockSolAddress,
				destination: mockSolAddress2,
				tokenAddress: JUP_TOKEN.address,
				isApproval: true
			});
		});

		it('should fail closed on a `SetAuthority` instruction', () => {
			const instruction = getSetAuthorityInstruction({
				owned: address(mockSolAddress),
				owner: address(mockSolAddress),
				authorityType: AuthorityType.AccountOwner,
				newAuthority: address(mockSolAddress2)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `Burn` instruction', () => {
			const instruction = getBurnInstruction({
				account: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				authority: address(mockSolAddress),
				amount: 100n
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a `BurnChecked` instruction', () => {
			const instruction = getBurnCheckedInstruction({
				account: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				authority: address(mockSolAddress),
				amount: 100n,
				decimals: 6
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a Token-2022 `SetAuthority` instruction', () => {
			const instruction = getToken2022SetAuthorityInstruction({
				owned: address(mockSolAddress),
				owner: address(mockSolAddress),
				authorityType: Token2022AuthorityType.AccountOwner,
				newAuthority: address(mockSolAddress2)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		// The Token-2022 close decides a refusal just as the Token program's does, so it is read the
		// same way: a payout to the user states nothing, anywhere else is refused.
		describe('a Token-2022 `CloseAccount` instruction', () => {
			const closeTo = (destination: string) =>
				getToken2022CloseAccountInstruction({
					account: address(mockSolAddress3),
					destination: address(destination),
					owner: address(mockSolAddress)
				});

			it('should state nothing for a close that pays the user back', () => {
				expect(
					mapSolInstruction({ instruction: closeTo(mockSolAddress), userAddress: mockSolAddress })
				).toStrictEqual({ amount: undefined });

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should fail closed on a close that pays somebody else', () => {
				expect(
					mapSolInstruction({ instruction: closeTo(mockSolAddress2), userAddress: mockSolAddress })
				).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a close when the user is not known', () => {
				expect(mapSolInstruction({ instruction: closeTo(mockSolAddress) })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});
		});

		it('should fail closed on a Token-2022 `Burn` instruction', () => {
			const instruction = getToken2022BurnInstruction({
				account: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				authority: address(mockSolAddress),
				amount: 100n
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should fail closed on a Token-2022 `BurnChecked` instruction', () => {
			const instruction = getToken2022BurnCheckedInstruction({
				account: address(mockSolAddress),
				mint: address(JUP_TOKEN.address),
				authority: address(mockSolAddress),
				amount: 100n,
				decimals: 6
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({
				amount: undefined,
				ambiguous: true
			});

			expect(console.warn).not.toHaveBeenCalled();
		});

		describe('an `UnwrapLamports` instruction', () => {
			const unwrapTo = (destination: string) =>
				getUnwrapLamportsInstruction({
					source: address(mockSolAddress3),
					destination: address(destination),
					authority: address(mockSolAddress),
					amount: 100n
				});

			it('should fail closed on an unwrap that pays somebody else', () => {
				expect(
					mapSolInstruction({ instruction: unwrapTo(mockSolAddress2), userAddress: mockSolAddress })
				).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on an unwrap when the user is not known', () => {
				expect(mapSolInstruction({ instruction: unwrapTo(mockSolAddress) })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should state nothing for an unwrap that pays the user', () => {
				expect(
					mapSolInstruction({ instruction: unwrapTo(mockSolAddress), userAddress: mockSolAddress })
				).toStrictEqual({ amount: undefined });
			});

			it('should fail closed on a Token-2022 unwrap that pays somebody else', () => {
				const instruction = getToken2022UnwrapLamportsInstruction({
					source: address(mockSolAddress3),
					destination: address(mockSolAddress2),
					authority: address(mockSolAddress),
					amount: 100n
				});

				expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should state nothing for a Token-2022 unwrap that pays the user', () => {
				const instruction = getToken2022UnwrapLamportsInstruction({
					source: address(mockSolAddress3),
					destination: address(mockSolAddress),
					authority: address(mockSolAddress),
					amount: 100n
				});

				expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
					amount: undefined
				});
			});
		});

		describe('a token instruction signed for a multisig', () => {
			const multisig = address(mockSolAddress4);
			const wallet = createNoopSigner(address(mockSolAddress));
			const other = createNoopSigner(address(mockSolAddress2));

			const approve = ({
				owner = multisig,
				delegate = address(mockSolAddress2),
				multiSigners = [wallet]
			}: {
				owner?: typeof multisig;
				delegate?: typeof multisig;
				multiSigners?: (typeof wallet)[];
			} = {}) =>
				getApproveInstruction({
					source: address(mockSolAddress3),
					delegate,
					owner,
					amount: SPL_TOKEN_MAX_AMOUNT,
					multiSigners
				});

			const closeToWallet = getCloseAccountInstruction({
				account: address(mockSolAddress3),
				destination: address(mockSolAddress),
				owner: multisig,
				multiSigners: [wallet]
			});

			const map = (instruction: SolInstruction) =>
				mapSolInstruction({ instruction, userAddress: mockSolAddress });

			it('should fail closed on an `Approve` the wallet signs for a multisig', () => {
				expect(map(approve())).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on an `Approve` the wallet signs for a multisig among other keys', () => {
				expect(map(approve({ multiSigners: [other, wallet] }))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on an `ApproveChecked` the wallet signs for a multisig', () => {
				const instruction = getApproveCheckedInstruction({
					source: address(mockSolAddress3),
					mint: address(JUP_TOKEN.address),
					delegate: address(mockSolAddress2),
					owner: multisig,
					amount: 1n,
					decimals: 6,
					multiSigners: [wallet]
				});

				expect(map(instruction)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a Token-2022 `Approve` the wallet signs for a multisig', () => {
				const instruction = getToken2022ApproveInstruction({
					source: address(mockSolAddress3),
					delegate: address(mockSolAddress2),
					owner: multisig,
					amount: 1n,
					multiSigners: [wallet]
				});

				expect(map(instruction)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a transfer the wallet signs for a multisig', () => {
				const instruction = getTransferCheckedInstruction({
					source: address(mockSolAddress3),
					mint: address(JUP_TOKEN.address),
					destination: address(mockSolAddress2),
					authority: multisig,
					amount: 1n,
					decimals: 6,
					multiSigners: [wallet]
				});

				expect(map(instruction)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a batch carrying an `Approve` the wallet signs for a multisig', () => {
				expect(map(getBatchInstruction([approve()]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on an `Approve` naming the wallet as the delegate that it signs for a multisig', () => {
				expect(map(approve({ delegate: address(mockSolAddress) }))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on a close paying the wallet that it signs for a multisig', () => {
				expect(map(closeToWallet)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a batch carrying instructions naming the wallet that it signs for a multisig', () => {
				expect(
					map(getBatchInstruction([approve({ delegate: address(mockSolAddress) }), closeToWallet]))
				).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on an `Approve` naming the wallet as the owner and listing it again after the named accounts', () => {
				expect(
					map(approve({ owner: address(mockSolAddress), multiSigners: [wallet] }))
				).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should read an `Approve` for a multisig the wallet does not sign for as before', () => {
				expect(map(approve({ multiSigners: [other] }))).toStrictEqual({
					amount: SPL_TOKEN_MAX_AMOUNT,
					source: mockSolAddress3,
					destination: mockSolAddress2,
					isApproval: true
				});
			});

			it('should read an `Approve` the wallet signs for as the owner as before', () => {
				expect(map(approve({ owner: address(mockSolAddress), multiSigners: [] }))).toStrictEqual({
					amount: SPL_TOKEN_MAX_AMOUNT,
					source: mockSolAddress3,
					destination: mockSolAddress2,
					isApproval: true
				});
			});

			it('should read a close paying the wallet as before', () => {
				const instruction = getCloseAccountInstruction({
					account: address(mockSolAddress3),
					destination: address(mockSolAddress),
					owner: address(mockSolAddress)
				});

				expect(map(instruction)).toStrictEqual({ amount: undefined });
			});

			it('should read the instruction as before when the user is not known', () => {
				expect(mapSolInstruction({ instruction: approve() })).toStrictEqual({
					amount: SPL_TOKEN_MAX_AMOUNT,
					source: mockSolAddress3,
					destination: mockSolAddress2,
					isApproval: true
				});
			});
		});

		describe('a token batch', () => {
			const setAuthority = getSetAuthorityInstruction({
				owned: address(mockSolAddress3),
				owner: address(mockSolAddress),
				authorityType: AuthorityType.AccountOwner,
				newAuthority: address(mockSolAddress2)
			});

			const transfer = getTransferCheckedInstruction({
				source: address(mockSolAddress3),
				mint: address(JUP_TOKEN.address),
				destination: address(mockSolAddress2),
				authority: address(mockSolAddress),
				amount: 1n,
				decimals: 6
			});

			const closeTo = (destination: string) =>
				getCloseAccountInstruction({
					account: address(mockSolAddress3),
					destination: address(destination),
					owner: address(mockSolAddress)
				});

			const map = (instruction: SolInstruction) =>
				mapSolInstruction({ instruction, userAddress: mockSolAddress });

			it('should fail closed on a batch carrying an authority change', () => {
				expect(map(getBatchInstruction([setAuthority]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on a batch carrying a burn', () => {
				const burn = getBurnInstruction({
					account: address(mockSolAddress3),
					mint: address(JUP_TOKEN.address),
					authority: address(mockSolAddress),
					amount: 100n
				});

				expect(map(getBatchInstruction([burn]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on a batch carrying a checked burn', () => {
				const burn = getBurnCheckedInstruction({
					account: address(mockSolAddress3),
					mint: address(JUP_TOKEN.address),
					authority: address(mockSolAddress),
					amount: 100n,
					decimals: 6
				});

				expect(map(getBatchInstruction([burn]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on a batch carrying a close that pays somebody else', () => {
				expect(map(getBatchInstruction([closeTo(mockSolAddress2)]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on a batch carrying an unwrap that pays somebody else', () => {
				const unwrap = getUnwrapLamportsInstruction({
					source: address(mockSolAddress3),
					destination: address(mockSolAddress2),
					authority: address(mockSolAddress),
					amount: 100n
				});

				expect(map(getBatchInstruction([unwrap]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed when any one of the instructions it carries is refused', () => {
				expect(map(getBatchInstruction([transfer, setAuthority]))).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should leave a batch carrying only instructions that pass unread', () => {
				expect(map(getBatchInstruction([transfer, closeTo(mockSolAddress)]))).toStrictEqual({
					amount: undefined,
					unreviewed: true
				});
			});

			it('should fail closed on a batch nested in a batch', () => {
				const inner = getBatchInstruction([transfer]);

				const nested: SolInstruction = {
					programAddress: inner.programAddress,
					accounts: inner.accounts,
					data: getBatchInstructionDataEncoder().encode({
						data: [{ numberOfAccounts: inner.accounts.length, instructionData: inner.data }]
					})
				};

				expect(map(nested)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a batch naming more accounts than it carries', () => {
				const batch = getBatchInstruction([transfer]);

				expect(map({ ...batch, accounts: batch.accounts.slice(0, -1) })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			it('should fail closed on a batch carrying no instruction', () => {
				const empty: SolInstruction = {
					programAddress: address(TOKEN_PROGRAM_ADDRESS),
					accounts: [],
					data: getBatchInstructionDataEncoder().encode({ data: [] })
				};

				expect(map(empty)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a Token-2022 batch carrying an authority change', () => {
				const instruction = getToken2022BatchInstruction([
					getToken2022SetAuthorityInstruction({
						owned: address(mockSolAddress3),
						owner: address(mockSolAddress),
						authorityType: Token2022AuthorityType.AccountOwner,
						newAuthority: address(mockSolAddress2)
					})
				]);

				expect(map(instruction)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should fail closed on a Token-2022 batch carrying a permissioned burn', () => {
				const instruction = getToken2022BatchInstruction([
					getToken2022PermissionedBurnInstruction({
						account: address(mockSolAddress3),
						mint: address(JUP_TOKEN.address),
						permissionedBurnAuthority: createNoopSigner(address(mockSolAddress2)),
						authority: address(mockSolAddress),
						amount: 100n
					})
				]);

				expect(map(instruction)).toStrictEqual({ amount: undefined, ambiguous: true });
			});

			it('should leave a Token-2022 batch carrying only transfers unread', () => {
				const instruction = getToken2022BatchInstruction([
					getToken2022TransferCheckedInstruction({
						source: address(mockSolAddress3),
						mint: address(JUP_TOKEN.address),
						destination: address(mockSolAddress2),
						authority: address(mockSolAddress),
						amount: 1n,
						decimals: 6
					})
				]);

				expect(map(instruction)).toStrictEqual({ amount: undefined, unreviewed: true });
			});
		});

		it('should ignore a Create Associated Token instruction', () => {
			const instruction = getCreateAssociatedTokenInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				ata: address(mockSolAddress2),
				owner: address(mockSolAddress),
				mint: address(JUP_TOKEN.address)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(parseSolAtaInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should ignore a Create Associated Token Idempotent instruction', () => {
			const instruction = getCreateAssociatedTokenIdempotentInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				ata: address(mockSolAddress2),
				owner: address(mockSolAddress),
				mint: address(JUP_TOKEN.address)
			});

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(parseSolAtaInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should ignore a Memo instruction', () => {
			// The client now defaults to the Memo v4 program; pin the v3 one we recognise.
			const instruction = getAddMemoInstruction(
				{ memo: 'Deposit 42' },
				{ programAddress: address(MEMO_PROGRAM_ADDRESS) }
			);

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(parseSolMemoInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
			expect(console.warn).not.toHaveBeenCalled();
		});

		it('should ignore a Memo instruction addressed to the legacy program', () => {
			const instruction = getAddMemoInstruction(
				{ memo: 'Deposit 42' },
				{ programAddress: address(MEMO_LEGACY_PROGRAM_ADDRESS) }
			);

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(parseSolMemoInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
			expect(console.warn).not.toHaveBeenCalled();
		});

		// A memo cannot move value whatever its bytes say, so an undecodable one is still nothing
		// to review rather than a hole in the review.
		it('should ignore a Memo instruction that carries no data instead of throwing', () => {
			const instruction: SolInstruction = {
				programAddress: address(MEMO_PROGRAM_ADDRESS)
			};

			expect(mapSolInstruction({ instruction })).toStrictEqual({ amount: undefined });

			expect(console.warn).not.toHaveBeenCalled();
		});

		describe('with an Address Lookup Table instruction', () => {
			const mockAuthority = createNoopSigner(address(mockSolAddress));

			// Deriving the table's address needs SubtleCrypto, which the test environment does not
			// offer; the mapping never looks at it.
			const mockLookupTable = [address(mockSolAddress2), 254] as unknown as ProgramDerivedAddress;

			it('should ignore a CreateLookupTable instruction', () => {
				const instruction = getCreateLookupTableInstruction({
					address: mockLookupTable,
					authority: address(mockSolAddress),
					payer: mockAuthority,
					recentSlot: 123n
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined
				});

				expect(parseSolLookupTableInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should ignore an ExtendLookupTable instruction', () => {
				const instruction = getExtendLookupTableInstruction({
					address: address(mockSolAddress2),
					authority: mockAuthority,
					payer: mockAuthority,
					addresses: [address(mockSolAddress)]
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should ignore a FreezeLookupTable instruction', () => {
				const instruction = getFreezeLookupTableInstruction({
					address: address(mockSolAddress2),
					authority: mockAuthority
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should ignore a DeactivateLookupTable instruction', () => {
				const instruction = getDeactivateLookupTableInstruction({
					address: address(mockSolAddress2),
					authority: mockAuthority
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			// The balance it returns is the user's rent and the recipient is the instruction's own
			// choice, neither of which the single-value summary can carry.
			it('should fail closed on a CloseLookupTable instruction', () => {
				const instruction = getCloseLookupTableInstruction({
					address: address(mockSolAddress2),
					authority: mockAuthority,
					recipient: address(mockSolAddress)
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			});
		});

		describe('with a Stake instruction', () => {
			const mockStakeAuthority = createNoopSigner(address(mockSolAddress));
			// Distinct from the recipient, so a parser reading the wrong position cannot pass unnoticed.
			const mockWithdrawAuthority = createNoopSigner(address(mockSolAddress3));

			it('should state a Withdraw instruction that pays the wallet in full', () => {
				const instruction = getWithdrawInstruction({
					stake: address(mockSolAddress2),
					recipient: address(mockSolAddress),
					withdrawAuthority: mockStakeAuthority,
					args: 5_000_000n
				});

				expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
					amount: 5_000_000n,
					source: mockSolAddress2,
					destination: mockSolAddress
				});

				expect(parseSolStakeInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
				expect(console.warn).not.toHaveBeenCalled();
			});

			// The stake account is not one the balance changes read, so lamports it pays anywhere but
			// the wallet would leave without a line on the review saying so.
			it('should fail closed on a Withdraw instruction that pays anywhere but the wallet', () => {
				const instruction = getWithdrawInstruction({
					stake: address(mockSolAddress2),
					recipient: address(mockSolAddress3),
					withdrawAuthority: mockStakeAuthority,
					args: 5_000_000n
				});

				expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should fail closed on a Withdraw instruction when the wallet is not known', () => {
				const instruction = getWithdrawInstruction({
					stake: address(mockSolAddress2),
					recipient: address(mockSolAddress),
					withdrawAuthority: mockWithdrawAuthority,
					args: 5_000_000n
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});
			});

			// Since stake program v5 the sysvar accounts are optional and the builders no longer emit
			// them, but dApps on older clients still send the legacy layout. The parser reads accounts
			// by position, so the review must keep stating the same parties for both layouts.
			describe('in the legacy account layout', () => {
				const clockSysvar = {
					address: address('SysvarC1ock11111111111111111111111111111111'),
					role: AccountRole.READONLY
				};
				const stakeHistorySysvar = {
					address: address('SysvarStakeHistory1111111111111111111111111'),
					role: AccountRole.READONLY
				};
				const stakeConfig = {
					address: address('StakeConfig11111111111111111111111111111111'),
					role: AccountRole.READONLY
				};

				it('should state a Withdraw instruction that pays the wallet in full', () => {
					const withdraw = getWithdrawInstruction({
						stake: address(mockSolAddress2),
						recipient: address(mockSolAddress),
						withdrawAuthority: mockWithdrawAuthority,
						args: 5_000_000n
					});
					const [stake, recipient, withdrawAuthority] = withdraw.accounts;
					const instruction = {
						...withdraw,
						accounts: [stake, recipient, clockSysvar, stakeHistorySysvar, withdrawAuthority]
					};

					expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
						amount: 5_000_000n,
						source: mockSolAddress2,
						destination: mockSolAddress
					});

					expect(console.warn).not.toHaveBeenCalled();
				});

				it('should mark a DelegateStake instruction unreviewed', () => {
					const delegateStake = getDelegateStakeInstruction({
						stake: address(mockSolAddress2),
						vote: address(mockSolAddress),
						stakeAuthority: mockStakeAuthority
					});
					const [stake, vote, stakeAuthority] = delegateStake.accounts;
					const instruction = {
						...delegateStake,
						accounts: [stake, vote, clockSysvar, stakeHistorySysvar, stakeConfig, stakeAuthority]
					};

					expect(mapSolInstruction({ instruction })).toStrictEqual({
						amount: undefined,
						unreviewed: true
					});

					expect(console.warn).not.toHaveBeenCalled();
				});
			});

			// Handing over the withdraw authority hands over everything the account holds, and the
			// summary has no field that would show it.
			it.each([StakeAuthorize.Staker, StakeAuthorize.Withdrawer])(
				'should fail closed on an Authorize instruction (%s)',
				(stakeAuthorize) => {
					const instruction = getAuthorizeInstruction({
						stake: address(mockSolAddress2),
						authority: mockStakeAuthority,
						arg0: address(mockSolAddress),
						arg1: stakeAuthorize
					});

					expect(mapSolInstruction({ instruction })).toStrictEqual({
						amount: undefined,
						ambiguous: true
					});

					expect(console.warn).not.toHaveBeenCalled();
				}
			);

			it.each([
				{
					name: 'AuthorizeChecked',
					instruction: getAuthorizeCheckedInstruction({
						stake: address(mockSolAddress2),
						authority: mockStakeAuthority,
						newAuthority: createNoopSigner(address(mockSolAddress3)),
						stakeAuthorize: StakeAuthorize.Withdrawer
					})
				},
				{
					name: 'AuthorizeWithSeed',
					instruction: getAuthorizeWithSeedInstruction({
						stake: address(mockSolAddress2),
						base: mockStakeAuthority,
						newAuthorizedPubkey: address(mockSolAddress3),
						stakeAuthorize: StakeAuthorize.Withdrawer,
						authoritySeed: 'seed',
						authorityOwner: address(SYSTEM_PROGRAM_ADDRESS)
					})
				},
				{
					name: 'AuthorizeCheckedWithSeed',
					instruction: getAuthorizeCheckedWithSeedInstruction({
						stake: address(mockSolAddress2),
						base: mockStakeAuthority,
						newAuthority: createNoopSigner(address(mockSolAddress3)),
						stakeAuthorize: StakeAuthorize.Withdrawer,
						authoritySeed: 'seed',
						authorityOwner: address(SYSTEM_PROGRAM_ADDRESS)
					})
				}
			])('should fail closed on an $name instruction', ({ instruction }) => {
				expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should ignore a GetMinimumDelegation instruction', () => {
				const instruction = getGetMinimumDelegationInstruction();

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			// Decoded, but with no vocabulary to state it, so the review says it is incomplete
			// rather than showing a message that delegates stake as one that does nothing.
			it('should mark a DelegateStake instruction unreviewed', () => {
				const instruction = getDelegateStakeInstruction({
					stake: address(mockSolAddress2),
					vote: address(mockSolAddress),
					stakeAuthority: mockStakeAuthority
				});

				expect(mapSolInstruction({ instruction })).toStrictEqual({
					amount: undefined,
					unreviewed: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			describe('initialising a stake account', () => {
				// What every staking flow passes: no date, no epoch, and the all-zero address as custodian.
				const noLockup: LockupArgs = {
					unixTimestamp: ZERO,
					epoch: ZERO,
					custodian: address(SYSTEM_PROGRAM_ADDRESS)
				};

				const initialize = ({
					staker = mockSolAddress,
					withdrawer = mockSolAddress,
					lockup = noLockup
				}: {
					staker?: string;
					withdrawer?: string;
					lockup?: LockupArgs;
				} = {}) =>
					getInitializeInstruction({
						stake: address(mockSolAddress2),
						arg0: { staker: address(staker), withdrawer: address(withdrawer) },
						arg1: lockup
					});

				// Nothing is handed to anybody, and the account then holds stake the summary has no
				// vocabulary for, which is what every other stake operation says too.
				it('should mark an Initialize instruction naming the user for both authorities unreviewed', () => {
					const instruction = initialize();

					expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
						amount: undefined,
						unreviewed: true
					});

					expect(parseSolStakeInstruction).toHaveBeenCalledExactlyOnceWith(instruction);
					expect(console.warn).not.toHaveBeenCalled();
				});

				// The same handover an Authorize instruction makes, made when the account is set up.
				it.each([
					{ role: 'stake authority', authorities: { staker: mockSolAddress3 } },
					{ role: 'withdraw authority', authorities: { withdrawer: mockSolAddress3 } },
					{
						role: 'stake and withdraw authority',
						authorities: { staker: mockSolAddress3, withdrawer: mockSolAddress3 }
					}
				])(
					'should fail closed on an Initialize instruction naming somebody else as the $role',
					({ authorities }) => {
						expect(
							mapSolInstruction({
								instruction: initialize(authorities),
								userAddress: mockSolAddress
							})
						).toStrictEqual({
							amount: undefined,
							ambiguous: true
						});

						expect(console.warn).not.toHaveBeenCalled();
					}
				);

				it('should fail closed on an Initialize instruction when the user is not known', () => {
					expect(mapSolInstruction({ instruction: initialize() })).toStrictEqual({
						amount: undefined,
						ambiguous: true
					});
				});

				// A lockup holds the balance until its date or epoch, and only the custodian can lift or
				// extend it meanwhile. The summary cannot state when the balance becomes withdrawable.
				it.each([
					{
						until: 'a date',
						lockup: { unixTimestamp: 1_900_000_000n, custodian: address(mockSolAddress3) }
					},
					{ until: 'an epoch', lockup: { epoch: 1_000n, custodian: address(mockSolAddress3) } },
					{
						until: 'a date, with the user as custodian',
						lockup: { unixTimestamp: 1_900_000_000n, custodian: address(mockSolAddress) }
					}
				])(
					'should fail closed on an Initialize instruction setting a lockup until $until',
					({ lockup }) => {
						expect(
							mapSolInstruction({
								instruction: initialize({ lockup: { ...noLockup, ...lockup } }),
								userAddress: mockSolAddress
							})
						).toStrictEqual({
							amount: undefined,
							ambiguous: true
						});
					}
				);

				// A custodian decides only while a lockup is in force, and one with no date and no epoch
				// never is.
				it('should read a custodian with no lockup set as no lockup', () => {
					expect(
						mapSolInstruction({
							instruction: initialize({
								lockup: { ...noLockup, custodian: address(mockSolAddress3) }
							}),
							userAddress: mockSolAddress
						})
					).toStrictEqual({
						amount: undefined,
						unreviewed: true
					});
				});

				const initializeChecked = ({
					stakeAuthority = mockSolAddress,
					withdrawAuthority = mockSolAddress
				}: {
					stakeAuthority?: string;
					withdrawAuthority?: string;
				} = {}) =>
					getInitializeCheckedInstruction({
						stake: address(mockSolAddress2),
						stakeAuthority: address(stakeAuthority),
						withdrawAuthority: createNoopSigner(address(withdrawAuthority))
					});

				it('should mark an InitializeChecked instruction naming the user for both authorities unreviewed', () => {
					expect(
						mapSolInstruction({ instruction: initializeChecked(), userAddress: mockSolAddress })
					).toStrictEqual({
						amount: undefined,
						unreviewed: true
					});

					expect(console.warn).not.toHaveBeenCalled();
				});

				it.each([
					{ role: 'stake authority', authorities: { stakeAuthority: mockSolAddress3 } },
					{ role: 'withdraw authority', authorities: { withdrawAuthority: mockSolAddress3 } },
					{
						role: 'stake and withdraw authority',
						authorities: { stakeAuthority: mockSolAddress3, withdrawAuthority: mockSolAddress3 }
					}
				])(
					'should fail closed on an InitializeChecked instruction naming somebody else as the $role',
					({ authorities }) => {
						expect(
							mapSolInstruction({
								instruction: initializeChecked(authorities),
								userAddress: mockSolAddress
							})
						).toStrictEqual({
							amount: undefined,
							ambiguous: true
						});

						expect(console.warn).not.toHaveBeenCalled();
					}
				);
			});

			// A lockup set once the account exists holds the balance as one set at initialisation
			// does, and while none is in force the withdraw authority sets it alone. Refused whatever
			// it sets, the wallet as custodian included.
			it.each([
				{
					name: 'SetLockup instruction',
					instruction: getSetLockupInstruction({
						stake: address(mockSolAddress2),
						authority: mockStakeAuthority,
						unixTimestamp: null,
						epoch: 1_000n,
						custodian: address(mockSolAddress3)
					})
				},
				{
					name: 'SetLockupChecked instruction',
					instruction: getSetLockupCheckedInstruction({
						stake: address(mockSolAddress2),
						authority: mockStakeAuthority,
						newAuthority: createNoopSigner(address(mockSolAddress3)),
						unixTimestamp: null,
						epoch: 1_000n
					})
				},
				{
					name: 'SetLockup instruction naming the wallet as custodian',
					instruction: getSetLockupInstruction({
						stake: address(mockSolAddress2),
						authority: mockStakeAuthority,
						unixTimestamp: 1_900_000_000n,
						epoch: null,
						custodian: address(mockSolAddress)
					})
				}
			])('should fail closed on a $name', ({ instruction }) => {
				expect(mapSolInstruction({ instruction, userAddress: mockSolAddress })).toStrictEqual({
					amount: undefined,
					ambiguous: true
				});

				expect(console.warn).not.toHaveBeenCalled();
			});
		});

		it('should return undefined for unrecognized instruction', () => {
			const [mockInstruction1, mockInstruction2] = mockInstructions.filter(
				({ programAddress }) =>
					![
						COMPUTE_BUDGET_PROGRAM_ADDRESS,
						SYSTEM_PROGRAM_ADDRESS,
						TOKEN_PROGRAM_ADDRESS,
						TOKEN_2022_PROGRAM_ADDRESS,
						ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
						MEMO_PROGRAM_ADDRESS,
						MEMO_LEGACY_PROGRAM_ADDRESS,
						STAKE_PROGRAM_ADDRESS
					].includes(programAddress)
			);

			assertNonNullish(mockInstruction1, 'Unrecognized instruction 1 not found');

			expect(mockInstruction2).toBeUndefined();

			expect(mapSolInstruction({ instruction: mockInstruction1 })).toStrictEqual({
				amount: undefined,
				unreviewed: true
			});

			expect(parseSolComputeBudgetInstruction).not.toHaveBeenCalled();
			expect(parseSolSystemInstruction).not.toHaveBeenCalled();
			expect(parseSolTokenInstruction).not.toHaveBeenCalled();
			expect(parseSolToken2022Instruction).not.toHaveBeenCalled();
			expect(parseSolAtaInstruction).not.toHaveBeenCalled();
			expect(parseSolLookupTableInstruction).not.toHaveBeenCalled();
			expect(parseSolMemoInstruction).not.toHaveBeenCalled();
			expect(parseSolStakeInstruction).not.toHaveBeenCalled();

			expect(console.warn).toHaveBeenCalledExactlyOnceWith(
				`Could not parse Solana instruction for program ${mockInstruction1.programAddress}`
			);
		});
	});

	describe('solClaimableOpeningsInitialised', () => {
		const account = mockSolAddress2;

		const opening = ({ programAddress = TOKEN_PROGRAM_ADDRESS } = {}) =>
			getCreateAccountInstruction({
				payer: createNoopSigner(address(mockSolAddress)),
				newAccount: createNoopSigner(address(account)),
				lamports: 1_488_440n,
				space: 165n,
				programAddress: address(programAddress)
			});

		const initialisation = ({ of = account } = {}) =>
			getInitializeAccount3Instruction({
				account: address(of),
				mint: address(JUP_TOKEN.address),
				owner: address(mockSolAddress)
			});

		const initialised = (instructions: unknown[]) =>
			solClaimableOpeningsInitialised({ instructions });

		it('should find the opening the recorded message initialises', () => {
			// A swap routed through Whirlpool opens its wrapped SOL account, then initialises it.
			expect(initialised([...mockSolParsedTransactionMessage.instructions])).toStrictEqual(
				new Set([3])
			);
		});

		it.each([
			{ as: 'a token account', initialise: () => initialisation() },
			{
				as: 'a token account in the original form',
				initialise: () =>
					getInitializeAccountInstruction({
						account: address(account),
						mint: address(JUP_TOKEN.address),
						owner: address(mockSolAddress)
					})
			},
			{
				as: 'a token account in the second form',
				initialise: () =>
					getInitializeAccount2Instruction({
						account: address(account),
						mint: address(JUP_TOKEN.address),
						owner: address(mockSolAddress)
					})
			},
			{
				as: 'a mint',
				initialise: () =>
					getInitializeMint2Instruction({
						mint: address(account),
						decimals: 6,
						mintAuthority: address(mockSolAddress)
					})
			},
			{
				as: 'a mint in the original form',
				initialise: () =>
					getInitializeMintInstruction({
						mint: address(account),
						decimals: 6,
						mintAuthority: address(mockSolAddress)
					})
			},
			{
				as: 'a multisig',
				initialise: () =>
					getInitializeMultisig2Instruction({
						multisig: address(account),
						m: 1,
						signers: [address(mockSolAddress)]
					})
			}
		])('should find an opening the message initialises as $as', ({ initialise }) => {
			expect(initialised([opening(), initialise()])).toStrictEqual(new Set([0]));
		});

		it('should find a Token-2022 opening the Token-2022 program initialises', () => {
			expect(
				initialised([
					opening({ programAddress: TOKEN_2022_PROGRAM_ADDRESS }),
					getToken2022InitializeAccount3Instruction({
						account: address(account),
						mint: address(JUP_TOKEN.address),
						owner: address(mockSolAddress)
					})
				])
			).toStrictEqual(new Set([0]));
		});

		it('should not find an opening the message leaves uninitialised', () => {
			expect(initialised([opening()]).size).toBe(0);
		});

		it('should not find an opening the other token program initialises', () => {
			// Only the program an account is opened for can initialise it.
			expect(
				initialised([opening({ programAddress: TOKEN_2022_PROGRAM_ADDRESS }), initialisation()])
					.size
			).toBe(0);
		});

		it('should not find an opening initialised before it', () => {
			expect(initialised([initialisation(), opening()]).size).toBe(0);
		});

		it('should not count an initialisation of another account', () => {
			expect(initialised([opening(), initialisation({ of: mockSolAddress3 })]).size).toBe(0);
		});

		it('should not count a Token-2022 extension set up on its own', () => {
			// Setting up an extension leaves the account itself uninitialised.
			expect(
				initialised([
					opening({ programAddress: TOKEN_2022_PROGRAM_ADDRESS }),
					getToken2022InitializeImmutableOwnerInstruction({ account: address(account) })
				]).size
			).toBe(0);
		});

		it('should not count an opening for another program', () => {
			expect(
				initialised([opening({ programAddress: mockSolAddress3 }), initialisation()]).size
			).toBe(0);
		});

		// An address closed and opened again is a second account, which the first initialisation does
		// not set up.
		it('should find only the opening an initialisation follows at a reopened address', () => {
			expect(
				initialised([
					opening(),
					initialisation(),
					getCloseAccountInstruction({
						account: address(account),
						destination: address(mockSolAddress),
						owner: createNoopSigner(address(mockSolAddress))
					}),
					opening()
				])
			).toStrictEqual(new Set([0]));
		});

		describe('for the Stake program', () => {
			const stakeOpening = () => opening({ programAddress: STAKE_PROGRAM_ADDRESS });

			const stakeInitialisation = ({ of = account } = {}) =>
				getInitializeInstruction({
					stake: address(of),
					arg0: { staker: address(mockSolAddress), withdrawer: address(mockSolAddress) },
					arg1: { unixTimestamp: ZERO, epoch: ZERO, custodian: address(SYSTEM_PROGRAM_ADDRESS) }
				});

			it.each([
				{ form: 'Initialize', initialise: () => stakeInitialisation() },
				{
					form: 'InitializeChecked',
					initialise: () =>
						getInitializeCheckedInstruction({
							stake: address(account),
							stakeAuthority: address(mockSolAddress),
							withdrawAuthority: createNoopSigner(address(mockSolAddress))
						})
				}
			])('should find an opening the message initialises with $form', ({ initialise }) => {
				expect(initialised([stakeOpening(), initialise()])).toStrictEqual(new Set([0]));
			});

			it('should not find an opening the message leaves uninitialised', () => {
				expect(initialised([stakeOpening()]).size).toBe(0);
			});

			it('should not find an opening initialised before it', () => {
				expect(initialised([stakeInitialisation(), stakeOpening()]).size).toBe(0);
			});

			it('should not count a stake initialisation of another account', () => {
				expect(
					initialised([stakeOpening(), stakeInitialisation({ of: mockSolAddress3 })]).size
				).toBe(0);
			});

			// Only the program an account is opened for can initialise it.
			it('should not find a stake opening a token program initialises', () => {
				expect(initialised([stakeOpening(), initialisation()]).size).toBe(0);
			});

			it('should not find a token opening a stake initialisation names', () => {
				expect(initialised([opening(), stakeInitialisation()]).size).toBe(0);
			});
		});

		// The review reads neither program, so nothing vouches for their accounts.
		it.each([
			{ program: 'Vote', programAddress: VOTE_PROGRAM_ADDRESS },
			{ program: 'upgradeable loader', programAddress: BPF_LOADER_UPGRADEABLE_PROGRAM_ADDRESS }
		])('should never find an opening for the $program program', ({ programAddress }) => {
			expect(initialised([opening({ programAddress }), initialisation()]).size).toBe(0);
		});
	});

	describe('a token batch read through its instructions', () => {
		const transferTo = (destination: string) =>
			getTransferCheckedInstruction({
				source: address(mockSolAddress3),
				mint: address(JUP_TOKEN.address),
				destination: address(destination),
				authority: address(mockSolAddress),
				amount: 1n,
				decimals: 6
			});

		const nest = (inner: SolInstruction): SolInstruction => ({
			programAddress: inner.programAddress,
			accounts: inner.accounts,
			data: getBatchInstructionDataEncoder().encode({
				data: [
					{
						numberOfAccounts: inner.accounts?.length ?? 0,
						instructionData: inner.data ?? new Uint8Array()
					}
				]
			})
		});

		describe('solUnbatchedInstructions', () => {
			it('should give the instructions a batch carries, each with its own accounts', () => {
				const first = transferTo(mockSolAddress2);
				const second = transferTo(mockSolAddress);

				const unbatched = solUnbatchedInstructions(getBatchInstruction([first, second]));

				expect(unbatched).toHaveLength(2);
				expect(unbatched.map(({ accounts }) => accounts)).toStrictEqual([
					first.accounts,
					second.accounts
				]);
				expect(unbatched.map(({ data }) => data)).toStrictEqual([first.data, second.data]);
			});

			it('should leave any other instruction as it is', () => {
				const transfer = transferTo(mockSolAddress2);

				expect(solUnbatchedInstructions(transfer)).toStrictEqual([transfer]);
			});

			it('should leave a batch nested in a batch whole', () => {
				const nested = nest(getBatchInstruction([transferTo(mockSolAddress2)]));

				expect(solUnbatchedInstructions(nested)).toStrictEqual([nested]);
			});

			it('should leave a batch naming more accounts than it carries whole', () => {
				const batch = getBatchInstruction([transferTo(mockSolAddress2)]);
				const short = { ...batch, accounts: batch.accounts.slice(0, -1) };

				expect(solUnbatchedInstructions(short)).toStrictEqual([short]);
			});
		});

		describe('asSolParsedRpcInstruction', () => {
			it('should state a batch the way the RPC returns one', () => {
				expect(
					asSolParsedRpcInstruction(
						getBatchInstruction([transferTo(mockSolAddress2), transferTo(mockSolAddress)])
					)
				).toStrictEqual({
					program: 'spl-token',
					programId: TOKEN_PROGRAM_ADDRESS,
					parsed: {
						type: 'batch',
						info: {
							instructions: [mockSolAddress2, mockSolAddress].map((destination) => ({
								type: 'transferChecked',
								info: expect.objectContaining({
									source: mockSolAddress3,
									mint: JUP_TOKEN.address,
									destination,
									authority: mockSolAddress
								})
							}))
						}
					}
				});
			});

			it('should leave a batch nested in a batch unread', () => {
				expect(
					asSolParsedRpcInstruction(nest(getBatchInstruction([transferTo(mockSolAddress2)])))
				).toBeUndefined();
			});
		});
	});

	// The RPC names both after what they do, and the effects are read against its names.
	describe('asSolParsedRpcInstruction', () => {
		it('should state a seed-derived transfer the way the RPC returns one', () => {
			expect(
				asSolParsedRpcInstruction(
					getTransferSolWithSeedInstruction({
						source: address(mockSolAddress2),
						baseAccount: createNoopSigner(address(mockSolAddress)),
						destination: address(mockSolAddress3),
						amount: 7_000n,
						fromSeed: 'vault',
						fromOwner: address(SYSTEM_PROGRAM_ADDRESS)
					})
				)
			).toStrictEqual({
				program: 'system',
				programId: SYSTEM_PROGRAM_ADDRESS,
				parsed: {
					type: 'transferWithSeed',
					info: expect.objectContaining({
						source: mockSolAddress2,
						destination: mockSolAddress3,
						lamports: 7_000n
					})
				}
			});
		});

		it('should state a withdrawal from a nonce account the way the RPC returns one', () => {
			expect(
				asSolParsedRpcInstruction(
					getWithdrawNonceAccountInstruction({
						nonceAccount: address(mockSolAddress2),
						recipientAccount: address(mockSolAddress3),
						nonceAuthority: createNoopSigner(address(mockSolAddress)),
						withdrawAmount: 5_000n
					})
				)
			).toStrictEqual({
				program: 'system',
				programId: SYSTEM_PROGRAM_ADDRESS,
				parsed: {
					type: 'withdrawFromNonce',
					info: expect.objectContaining({
						nonceAccount: mockSolAddress2,
						destination: mockSolAddress3,
						lamports: 5_000n
					})
				}
			});
		});
	});
});
