import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { ZERO } from '$lib/constants/app.constants';
import {
	ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
	COMPUTE_BUDGET_PROGRAM_ADDRESS,
	MEMO_LEGACY_PROGRAM_ADDRESS,
	SPL_TOKEN_MAX_AMOUNT,
	STAKE_PROGRAM_ADDRESS,
	SYSTEM_PROGRAM_ADDRESS,
	TOKEN_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import type { SolAddress } from '$sol/types/address';
import type { SolanaParsedAccountInfo, SolanaSimulatedInnerInstructions } from '$sol/types/sol-rpc';
import type { SolSimulationPreview } from '$sol/types/sol-simulation';
import type { CompilableTransactionMessage } from '$sol/types/sol-transaction-message';
import {
	findSolClosedAppAccounts,
	findSolUnreadPrograms,
	isEmptySolSimulationPreview,
	mapSolSimulationAccountOwners,
	mapSolSimulationPreview,
	selectSolSimulationAddresses,
	solClosedAccountsReachWallet,
	solOpenAppAccountsLostLamports,
	solPaysAccountOthersCanClose,
	solSimulationReassignsWallet,
	solUnreviewedNotDescribed,
	sortSolProgramsByRun
} from '$sol/utils/sol-simulation.utils';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { AccountRole, address } from '@solana/kit';

describe('sol-simulation.utils', () => {
	const systemAccount = ({
		lamports
	}: {
		lamports: bigint;
	}): NonNullable<SolanaParsedAccountInfo> =>
		({
			executable: false,
			lamports,
			owner: '11111111111111111111111111111111',
			space: ZERO,
			data: ['', 'base64']
		}) as unknown as NonNullable<SolanaParsedAccountInfo>;

	const tokenAccount = ({
		amount,
		owner,
		delegate,
		delegatedAmount,
		closeAuthority,
		program = TOKEN_PROGRAM_ADDRESS,
		lamports = 2_039_280n,
		mint = mockSplAddress,
		rentExemptReserve
	}: {
		amount: bigint;
		owner: SolAddress;
		delegate?: SolAddress;
		delegatedAmount?: bigint;
		closeAuthority?: SolAddress;
		program?: SolAddress;
		lamports?: bigint;
		mint?: SolAddress;
		rentExemptReserve?: bigint;
	}): NonNullable<SolanaParsedAccountInfo> =>
		({
			executable: false,
			lamports,
			owner: program,
			space: 165n,
			data: {
				program: 'spl-token',
				space: 165n,
				parsed: {
					type: 'account',
					info: {
						mint,
						owner,
						...(delegate !== undefined && { delegate }),
						...(delegatedAmount !== undefined && {
							delegatedAmount: { amount: `${delegatedAmount}`, decimals: 6 }
						}),
						...(closeAuthority !== undefined && { closeAuthority }),
						...(rentExemptReserve !== undefined && {
							rentExemptReserve: { amount: `${rentExemptReserve}`, decimals: 9 }
						}),
						tokenAmount: { amount: `${amount}`, decimals: 6 }
					}
				}
			}
		}) as unknown as NonNullable<SolanaParsedAccountInfo>;

	// The states the network returns for an account of the System program that holds data: a nonce
	// account comes back parsed, and any other data as it is.
	const nonceAccount = ({ lamports }: { lamports: bigint }): NonNullable<SolanaParsedAccountInfo> =>
		({
			...systemAccount({ lamports }),
			space: 80n,
			data: {
				program: 'nonce',
				space: 80n,
				parsed: {
					type: 'initialized',
					info: {
						authority: mockSolAddress2,
						blockhash: mockSolAddress3,
						feeCalculator: { lamportsPerSignature: '5000' }
					}
				}
			}
		}) as unknown as NonNullable<SolanaParsedAccountInfo>;

	const allocatedAccount = ({
		lamports,
		space
	}: {
		lamports: bigint;
		space: number;
	}): NonNullable<SolanaParsedAccountInfo> =>
		({
			...systemAccount({ lamports }),
			space: BigInt(space),
			data: [Buffer.alloc(space).toString('base64'), 'base64']
		}) as unknown as NonNullable<SolanaParsedAccountInfo>;

	describe('selectSolSimulationAddresses', () => {
		const message = ({
			instructions
		}: {
			instructions: { accounts?: { address: SolAddress; role: AccountRole }[] }[];
		}): CompilableTransactionMessage =>
			({
				feePayer: { address: mockSolAddress },
				instructions
			}) as unknown as CompilableTransactionMessage;

		it('should always include the fee payer', () => {
			expect(selectSolSimulationAddresses(message({ instructions: [] }))).toEqual([mockSolAddress]);
		});

		it('should keep writable accounts and drop read-only ones', () => {
			const addresses = selectSolSimulationAddresses(
				message({
					instructions: [
						{
							accounts: [
								{ address: mockAtaAddress, role: AccountRole.WRITABLE },
								{ address: mockSolAddress2, role: AccountRole.READONLY },
								{ address: mockAtaAddress2, role: AccountRole.WRITABLE_SIGNER }
							]
						}
					]
				})
			);

			expect(addresses).toEqual([mockSolAddress, mockAtaAddress, mockAtaAddress2]);
		});

		it('should deduplicate an account named by several instructions', () => {
			const addresses = selectSolSimulationAddresses(
				message({
					instructions: [
						{ accounts: [{ address: mockAtaAddress, role: AccountRole.WRITABLE }] },
						{ accounts: [{ address: mockAtaAddress, role: AccountRole.WRITABLE }] },
						{ accounts: [{ address: mockSolAddress, role: AccountRole.WRITABLE_SIGNER }] }
					]
				})
			);

			expect(addresses).toEqual([mockSolAddress, mockAtaAddress]);
		});

		it('should tolerate an instruction without accounts', () => {
			expect(selectSolSimulationAddresses(message({ instructions: [{}] }))).toEqual([
				mockSolAddress
			]);
		});
	});

	describe('mapSolSimulationPreview', () => {
		it('should report the fee payer lamport delta', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockSolAddress],
				preAccounts: [systemAccount({ lamports: 1_000_000n })],
				postAccounts: [systemAccount({ lamports: 990_000n })],
				userAddress: mockSolAddress
			});

			expect(preview).toEqual({ solDelta: -10_000n, tokenDeltas: [], controlChanges: [] });
		});

		it('should report token deltas for the token accounts the user owns', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress })],
				postAccounts: [tokenAccount({ amount: 1_000_000n, owner: mockSolAddress })],
				userAddress: mockSolAddress
			});

			expect(preview).toEqual({
				tokenDeltas: [
					{
						account: mockAtaAddress,
						tokenAddress: mockSplAddress,
						decimals: 6,
						delta: -4_000_000n
					}
				],
				controlChanges: []
			});
		});

		it('should ignore accounts the user does not own', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress2 })],
				postAccounts: [tokenAccount({ amount: 9_000_000n, owner: mockSolAddress2 })],
				userAddress: mockSolAddress
			});

			expect(isEmptySolSimulationPreview(preview)).toBeTruthy();
		});

		// The whole reason control fields are diffed: the balance is untouched, so an
		// amount-only preview would describe the takeover as nothing happening.
		it('should report an owner takeover that moves no tokens at all', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress })],
				postAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress2 })],
				userAddress: mockSolAddress
			});

			expect(preview).toEqual({
				tokenDeltas: [],
				controlChanges: [{ account: mockAtaAddress, field: 'owner', to: mockSolAddress2 }]
			});
			expect(isEmptySolSimulationPreview(preview)).toBeFalsy();
		});

		it('should report a new delegate', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress })],
				postAccounts: [
					tokenAccount({ amount: 5_000_000n, owner: mockSolAddress, delegate: mockSolAddress2 })
				],
				userAddress: mockSolAddress
			});

			expect(preview.controlChanges).toEqual([
				{ account: mockAtaAddress, field: 'delegate', to: mockSolAddress2 }
			]);
		});

		it('should state what a new delegate may spend', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress })],
				postAccounts: [
					tokenAccount({
						amount: 5_000_000n,
						owner: mockSolAddress,
						delegate: mockSolAddress2,
						delegatedAmount: 1_000_000n
					})
				],
				userAddress: mockSolAddress
			});

			expect(preview.controlChanges).toEqual([
				{
					account: mockAtaAddress,
					field: 'delegate',
					to: mockSolAddress2,
					allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: 1_000_000n }
				}
			]);
		});

		// The delegate stays the same, so a diff of the delegate alone reads this as no change at all.
		it('should report a raised allowance of the same delegate', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [
					tokenAccount({
						amount: 5_000_000n,
						owner: mockSolAddress,
						delegate: mockSolAddress2,
						delegatedAmount: 1n
					})
				],
				postAccounts: [
					tokenAccount({
						amount: 5_000_000n,
						owner: mockSolAddress,
						delegate: mockSolAddress2,
						delegatedAmount: SPL_TOKEN_MAX_AMOUNT
					})
				],
				userAddress: mockSolAddress
			});

			expect(preview).toEqual({
				tokenDeltas: [],
				controlChanges: [
					{
						account: mockAtaAddress,
						field: 'allowance',
						to: mockSolAddress2,
						allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: SPL_TOKEN_MAX_AMOUNT }
					}
				]
			});
			expect(isEmptySolSimulationPreview(preview)).toBeFalsy();
		});

		it('should report nothing when the delegate and its allowance stay the same', () => {
			const account = tokenAccount({
				amount: 5_000_000n,
				owner: mockSolAddress,
				delegate: mockSolAddress2,
				delegatedAmount: 1_000_000n
			});

			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [account],
				postAccounts: [account],
				userAddress: mockSolAddress
			});

			expect(isEmptySolSimulationPreview(preview)).toBeTruthy();
		});

		it('should report a replaced delegate once, with what the new one may spend', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [
					tokenAccount({
						amount: 5_000_000n,
						owner: mockSolAddress,
						delegate: mockSolAddress2,
						delegatedAmount: 1n
					})
				],
				postAccounts: [
					tokenAccount({
						amount: 5_000_000n,
						owner: mockSolAddress,
						delegate: mockSolAddress3,
						delegatedAmount: 2n
					})
				],
				userAddress: mockSolAddress
			});

			expect(preview.controlChanges).toEqual([
				{
					account: mockAtaAddress,
					field: 'delegate',
					to: mockSolAddress3,
					allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: 2n }
				}
			]);
		});

		it('should report a removed delegate without a new value', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [
					tokenAccount({ amount: 5_000_000n, owner: mockSolAddress, delegate: mockSolAddress2 })
				],
				postAccounts: [tokenAccount({ amount: 5_000_000n, owner: mockSolAddress })],
				userAddress: mockSolAddress
			});

			expect(preview.controlChanges).toEqual([{ account: mockAtaAddress, field: 'delegate' }]);
		});

		it('should report a new close authority', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 1n, owner: mockSolAddress })],
				postAccounts: [
					tokenAccount({ amount: 1n, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
				],
				userAddress: mockSolAddress
			});

			expect(preview.controlChanges).toEqual([
				{ account: mockAtaAddress, field: 'closeAuthority', to: mockSolAddress2 }
			]);
		});

		it('should report a reassigned owning program', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [tokenAccount({ amount: 1n, owner: mockSolAddress })],
				postAccounts: [
					tokenAccount({ amount: 1n, owner: mockSolAddress, program: mockSolAddress2 })
				],
				userAddress: mockSolAddress
			});

			expect(preview.controlChanges).toEqual([
				{ account: mockAtaAddress, field: 'program', to: mockSolAddress2 }
			]);
		});

		it('should keep a token account the message creates, which has no pre-state', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockAtaAddress],
				preAccounts: [null],
				postAccounts: [tokenAccount({ amount: 3_000_000n, owner: mockSolAddress })],
				userAddress: mockSolAddress
			});

			expect(preview).toEqual({
				tokenDeltas: [
					{
						account: mockAtaAddress,
						tokenAddress: mockSplAddress,
						decimals: 6,
						delta: 3_000_000n
					}
				],
				controlChanges: [],
				createdAccounts: [{ account: mockAtaAddress, owner: mockSolAddress }]
			});
		});

		// A created account has no state before the run, so who controls it is listed apart; what the
		// run grants on it beyond opening it is compared with the account it was opened as.
		describe('accounts the run creates', () => {
			it('should state a delegate granted on one it opens empty, with its allowance', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress, mockAtaAddress],
					preAccounts: [systemAccount({ lamports: 1_000_000_000n }), null],
					postAccounts: [
						systemAccount({ lamports: 1_000_000_000n }),
						tokenAccount({
							amount: ZERO,
							owner: mockSolAddress,
							delegate: mockSolAddress2,
							delegatedAmount: SPL_TOKEN_MAX_AMOUNT
						})
					],
					userAddress: mockSolAddress
				});

				expect(preview.controlChanges).toEqual([
					{
						account: mockAtaAddress,
						field: 'delegate',
						to: mockSolAddress2,
						allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: SPL_TOKEN_MAX_AMOUNT }
					}
				]);
				expect(isEmptySolSimulationPreview(preview)).toBeFalsy();
			});

			it('should state a delegate granted on one it opens and funds', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [null],
					postAccounts: [
						tokenAccount({
							amount: 3_000_000n,
							owner: mockSolAddress,
							delegate: mockSolAddress2,
							delegatedAmount: 3_000_000n
						})
					],
					userAddress: mockSolAddress
				});

				expect(preview.tokenDeltas).toEqual([
					{ account: mockAtaAddress, tokenAddress: mockSplAddress, decimals: 6, delta: 3_000_000n }
				]);
				expect(preview.controlChanges).toEqual([
					{
						account: mockAtaAddress,
						field: 'delegate',
						to: mockSolAddress2,
						allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: 3_000_000n }
					}
				]);
			});

			it('should state a close authority set on one it opens', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [null],
					postAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					userAddress: mockSolAddress
				});

				expect(preview.controlChanges).toEqual([
					{ account: mockAtaAddress, field: 'closeAuthority', to: mockSolAddress2 }
				]);
			});

			it('should state no control change for one opened for the user alone', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [null],
					postAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					userAddress: mockSolAddress
				});

				expect(preview.controlChanges).toEqual([]);
				expect(isEmptySolSimulationPreview(preview)).toBeTruthy();
			});

			it('should state no control change for a wallet the run funds into existence', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress],
					preAccounts: [null],
					postAccounts: [systemAccount({ lamports: 1_000_000n })],
					userAddress: mockSolAddress
				});

				expect(preview).toEqual({ solDelta: 1_000_000n, tokenDeltas: [], controlChanges: [] });
			});

			it('should state a wallet handed over when the run opens it for another program', () => {
				// A wallet holding nothing has no account before the run, and the network opens one at its
				// address for whichever program a creation names. Compared with the empty System account it
				// amounts to, the owning program changes, as for an assignment of a funded wallet.
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress2, mockSolAddress],
					preAccounts: [systemAccount({ lamports: 1_000_000_000n }), null],
					postAccounts: [
						systemAccount({ lamports: 998_328_760n }),
						{ ...systemAccount({ lamports: 1_666_240n }), owner: address(STAKE_PROGRAM_ADDRESS) }
					],
					userAddress: mockSolAddress
				});

				expect(preview.controlChanges).toEqual([
					{ account: mockSolAddress, field: 'program', to: STAKE_PROGRAM_ADDRESS }
				]);
				expect(solSimulationReassignsWallet({ preview, userAddress: mockSolAddress })).toBeTruthy();
			});

			it('should list one created for the user with who controls it', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [null],
					postAccounts: [
						tokenAccount({
							amount: ZERO,
							owner: mockSolAddress,
							delegate: mockSolAddress2,
							delegatedAmount: 1n,
							closeAuthority: mockSolAddress3
						})
					],
					userAddress: mockSolAddress
				});

				expect(preview.createdAccounts).toEqual([
					{
						account: mockAtaAddress,
						owner: mockSolAddress,
						delegate: mockSolAddress2,
						closeAuthority: mockSolAddress3
					}
				]);
			});

			it('should not list one created for somebody else', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [null],
					postAccounts: [tokenAccount({ amount: 3_000_000n, owner: mockSolAddress2 })],
					userAddress: mockSolAddress
				});

				expect(preview.createdAccounts).toBeUndefined();
			});

			it('should not list one that existed before the run', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					postAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress, delegate: mockSolAddress2 })
					],
					userAddress: mockSolAddress
				});

				expect(preview.createdAccounts).toBeUndefined();
			});
		});

		// An empty account closed shows no token delta and no control change.
		describe('accounts the run closes', () => {
			it("should list one of the user's that existed before the run", () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					postAccounts: [null],
					userAddress: mockSolAddress
				});

				expect(preview).toEqual({
					tokenDeltas: [],
					controlChanges: [],
					closedAccounts: [{ account: mockAtaAddress, lamports: 2_039_280n }]
				});
				expect(isEmptySolSimulationPreview(preview)).toBeTruthy();
			});

			// The run may report a closed account as an empty one rather than as none.
			it('should list one the run reports as holding no lamports', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					postAccounts: [systemAccount({ lamports: ZERO })],
					userAddress: mockSolAddress
				});

				expect(preview.closedAccounts).toEqual([{ account: mockAtaAddress, lamports: 2_039_280n }]);
			});

			it('should not list one the run did not report on', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					postAccounts: [],
					userAddress: mockSolAddress
				});

				expect(preview.closedAccounts).toBeUndefined();
			});

			it('should not list one of somebody else', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress2 })],
					postAccounts: [null],
					userAddress: mockSolAddress
				});

				expect(preview.closedAccounts).toBeUndefined();
			});

			it('should not list one the run creates and closes, which has no pre-state', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockAtaAddress],
					preAccounts: [null],
					postAccounts: [null],
					userAddress: mockSolAddress
				});

				expect(preview.closedAccounts).toBeUndefined();
			});

			// The wallet is the user's whatever its state, so only the missing state before rules it out.
			it('should not list an account that did not exist before the run either', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress],
					preAccounts: [null],
					postAccounts: [null],
					userAddress: mockSolAddress
				});

				expect(preview.closedAccounts).toBeUndefined();
			});
		});

		// A wallet is an account of the System program without data. Its owning program says nothing of
		// data the run leaves in it, and neither does any amount.
		describe('data in the wallet', () => {
			const lamports = 5_000_000n;

			it.each([
				{ state: 'a nonce account', post: nonceAccount({ lamports }) },
				{ state: 'an account sized for a nonce', post: allocatedAccount({ lamports, space: 80 }) },
				{ state: 'an account with a single byte', post: allocatedAccount({ lamports, space: 1 }) }
			])('should say so for a wallet the run leaves as $state', ({ post }) => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress2, mockSolAddress],
					preAccounts: [systemAccount({ lamports }), systemAccount({ lamports })],
					postAccounts: [systemAccount({ lamports: 4_995_000n }), post],
					userAddress: mockSolAddress
				});

				expect(preview).toEqual({ tokenDeltas: [], controlChanges: [], walletHoldsData: true });
				expect(isEmptySolSimulationPreview(preview)).toBeFalsy();
				expect(solSimulationReassignsWallet({ preview, userAddress: mockSolAddress })).toBeTruthy();
			});

			it('should say so for a wallet that held nothing before the run', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress],
					preAccounts: [null],
					postAccounts: [nonceAccount({ lamports })],
					userAddress: mockSolAddress
				});

				expect(preview.controlChanges).toEqual([]);
				expect(preview.walletHoldsData).toBeTruthy();
			});

			it('should say so next to a payment the run makes', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress, mockSolAddress2],
					preAccounts: [systemAccount({ lamports }), systemAccount({ lamports })],
					postAccounts: [
						nonceAccount({ lamports: 4_000_000n }),
						systemAccount({ lamports: 6_000_000n })
					],
					userAddress: mockSolAddress
				});

				expect(preview.solDelta).toBe(-1_000_000n);
				expect(preview.walletHoldsData).toBeTruthy();
			});

			// An associated token account the run opens is sized and assigned at its own address.
			it('should not say so when the run opens a token account of the user', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress, mockAtaAddress],
					preAccounts: [systemAccount({ lamports }), null],
					postAccounts: [
						systemAccount({ lamports: 2_955_720n }),
						tokenAccount({ amount: ZERO, owner: mockSolAddress })
					],
					userAddress: mockSolAddress
				});

				expect(preview).not.toHaveProperty('walletHoldsData');
				expect(solSimulationReassignsWallet({ preview, userAddress: mockSolAddress })).toBeFalsy();
			});

			it('should not say so for an account other than the wallet', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress, mockSolAddress2],
					preAccounts: [systemAccount({ lamports }), null],
					postAccounts: [systemAccount({ lamports }), nonceAccount({ lamports })],
					userAddress: mockSolAddress
				});

				expect(preview).not.toHaveProperty('walletHoldsData');
				expect(isEmptySolSimulationPreview(preview)).toBeTruthy();
			});

			it('should not say so for a wallet the run returns no account for', () => {
				const preview = mapSolSimulationPreview({
					addresses: [mockSolAddress],
					preAccounts: [systemAccount({ lamports })],
					postAccounts: [null],
					userAddress: mockSolAddress
				});

				expect(preview).not.toHaveProperty('walletHoldsData');
			});
		});

		it('should omit a zero SOL delta', () => {
			const preview = mapSolSimulationPreview({
				addresses: [mockSolAddress],
				preAccounts: [systemAccount({ lamports: 1_000_000n })],
				postAccounts: [systemAccount({ lamports: 1_000_000n })],
				userAddress: mockSolAddress
			});

			expect(preview).not.toHaveProperty('solDelta');
			expect(isEmptySolSimulationPreview(preview)).toBeTruthy();
		});
	});

	describe('solSimulationReassignsWallet', () => {
		const preview = (
			controlChanges: SolSimulationPreview['controlChanges']
		): SolSimulationPreview => ({ tokenDeltas: [], controlChanges });

		it('should be true when the run hands the wallet to another program', () => {
			expect(
				solSimulationReassignsWallet({
					preview: preview([
						{ account: mockSolAddress, field: 'program', to: STAKE_PROGRAM_ADDRESS }
					]),
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		it('should be true when the run leaves data in the wallet', () => {
			expect(
				solSimulationReassignsWallet({
					preview: { ...preview([]), walletHoldsData: true },
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		// Only the wallet: a change to another of the user's accounts is shown by the preview, but is
		// not this question.
		it('should be false when another account of the user changes program', () => {
			expect(
				solSimulationReassignsWallet({
					preview: preview([{ account: mockAtaAddress, field: 'program', to: mockSolAddress2 }]),
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should be false for a control change other than the owning program', () => {
			expect(
				solSimulationReassignsWallet({
					preview: preview([{ account: mockSolAddress, field: 'owner', to: mockSolAddress2 }]),
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should be false without a preview', () => {
			expect(
				solSimulationReassignsWallet({ preview: undefined, userAddress: mockSolAddress })
			).toBeFalsy();
		});

		it('should be false without a wallet', () => {
			expect(
				solSimulationReassignsWallet({
					preview: preview([{ account: mockSolAddress, field: 'program', to: mockSolAddress2 }]),
					userAddress: undefined
				})
			).toBeFalsy();
		});

		// End to end through the diff: a System-owned wallet the run leaves owned by another program.
		it('should be true for the diff of a wallet assigned during the run', () => {
			const diffed = mapSolSimulationPreview({
				addresses: [mockSolAddress],
				preAccounts: [systemAccount({ lamports: 1_000_000n })],
				postAccounts: [
					{
						...systemAccount({ lamports: 995_000n }),
						owner: mockSolAddress3
					} as NonNullable<SolanaParsedAccountInfo>
				],
				userAddress: mockSolAddress
			});

			expect(
				solSimulationReassignsWallet({ preview: diffed, userAddress: mockSolAddress })
			).toBeTruthy();
		});
	});

	// The run reads every account as it stands, so a payment into an account somebody else can close
	// reads as one arriving with the user, whoever holds the account by the time the message runs.
	describe('solPaysAccountOthersCanClose', () => {
		it('should say so when the run pays into an account of the user that someone else can close', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						systemAccount({ lamports: 1_000_000n }),
						tokenAccount({ amount: 100n, owner: mockSolAddress }),
						tokenAccount({ amount: ZERO, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					postAccounts: [
						systemAccount({ lamports: 1_000_000n }),
						tokenAccount({ amount: ZERO, owner: mockSolAddress }),
						tokenAccount({ amount: 100n, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		it('should say so when that account already holds tokens', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						tokenAccount({ amount: 5n, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					postAccounts: [
						tokenAccount({ amount: 105n, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		// A System transfer into a wrapped SOL account raises its lamports, and only a sync counts them
		// into its token amount.
		it('should say so when the run pays SOL into a wrapped SOL account without syncing it', () => {
			const wrappedSol = ({ lamports }: { lamports: bigint }) =>
				tokenAccount({
					amount: ZERO,
					owner: mockSolAddress,
					closeAuthority: mockSolAddress2,
					mint: WSOL_TOKEN.address,
					lamports,
					rentExemptReserve: 2_039_280n
				});

			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [wrappedSol({ lamports: 2_039_280n })],
					postAccounts: [wrappedSol({ lamports: 1_002_039_280n })],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		it('should say so when the run pays SOL into such an account of another token', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					postAccounts: [
						tokenAccount({
							amount: ZERO,
							owner: mockSolAddress,
							closeAuthority: mockSolAddress2,
							lamports: 1_002_039_280n
						})
					],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		it('should say nothing when SOL is paid into an account of the user that nobody else can close', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					postAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress, lamports: 1_002_039_280n })
					],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should say nothing when the user is the close authority', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress, closeAuthority: mockSolAddress })
					],
					postAccounts: [
						tokenAccount({ amount: 100n, owner: mockSolAddress, closeAuthority: mockSolAddress })
					],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should say nothing when the account names no close authority', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
					postAccounts: [tokenAccount({ amount: 100n, owner: mockSolAddress })],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		// The review already names somebody else's account as a destination of its own.
		it('should say nothing when the account is somebody else', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress2, closeAuthority: mockSolAddress3 })
					],
					postAccounts: [
						tokenAccount({ amount: 100n, owner: mockSolAddress2, closeAuthority: mockSolAddress3 })
					],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should say nothing for an account the run opens', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [null],
					postAccounts: [
						tokenAccount({ amount: 100n, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it.each([
			{ name: 'takes tokens out of it', after: ZERO },
			{ name: 'leaves its balance as it is', after: 100n }
		])('should say nothing when the run $name', ({ after }) => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						tokenAccount({ amount: 100n, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					postAccounts: [
						tokenAccount({ amount: after, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should say nothing when the run closes it', () => {
			expect(
				solPaysAccountOthersCanClose({
					preAccounts: [
						tokenAccount({ amount: ZERO, owner: mockSolAddress, closeAuthority: mockSolAddress2 })
					],
					postAccounts: [null],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});
	});

	describe('solUnreviewedNotDescribed', () => {
		it('should hold an instruction nobody read that no run described', () => {
			expect(solUnreviewedNotDescribed({ unreviewed: true, simulated: false })).toBeTruthy();
		});

		it('should let an instruction nobody read through once a run described it', () => {
			expect(solUnreviewedNotDescribed({ unreviewed: true, simulated: true })).toBeFalsy();
		});

		// The simulation stays best effort for a message OISY read in full.
		it('should let a message read in full through without a run', () => {
			expect(solUnreviewedNotDescribed({ unreviewed: false, simulated: false })).toBeFalsy();
		});

		it('should treat a message the mapper flagged nothing on as read', () => {
			expect(solUnreviewedNotDescribed({ unreviewed: undefined, simulated: false })).toBeFalsy();
		});
	});

	describe('mapSolSimulationAccountOwners', () => {
		it('should own the token accounts the user owns, not only their wallet', () => {
			const { ownedAddresses } = mapSolSimulationAccountOwners({
				addresses: [mockSolAddress, mockAtaAddress, mockAtaAddress2],
				preAccounts: [
					systemAccount({ lamports: 1_000_000n }),
					tokenAccount({ amount: 5_000n, owner: mockSolAddress }),
					tokenAccount({ amount: 5_000n, owner: mockSolAddress2 })
				],
				postAccounts: [
					systemAccount({ lamports: 900_000n }),
					tokenAccount({ amount: 4_000n, owner: mockSolAddress }),
					tokenAccount({ amount: 6_000n, owner: mockSolAddress2 })
				],
				userAddress: mockSolAddress
			});

			expect(ownedAddresses).toEqual([mockSolAddress, mockAtaAddress]);
		});

		it('should own an account the message creates, which has no pre-state to read', () => {
			const { ownedAddresses, addressToOwner } = mapSolSimulationAccountOwners({
				addresses: [mockAtaAddress],
				preAccounts: [null],
				postAccounts: [tokenAccount({ amount: ZERO, owner: mockSolAddress })],
				userAddress: mockSolAddress
			});

			expect(ownedAddresses).toEqual([mockAtaAddress]);
			expect(addressToOwner).toEqual({ [mockAtaAddress]: mockSolAddress });
		});

		it('should name the owner and the mint of every token account it saw', () => {
			const { addressToOwner, addressToToken } = mapSolSimulationAccountOwners({
				addresses: [mockSolAddress, mockAtaAddress2],
				preAccounts: [
					systemAccount({ lamports: 1_000_000n }),
					tokenAccount({ amount: 5_000n, owner: mockSolAddress2 })
				],
				postAccounts: [
					systemAccount({ lamports: 1_000_000n }),
					tokenAccount({ amount: 5_000n, owner: mockSolAddress2 })
				],
				userAddress: mockSolAddress
			});

			// A wallet has no owner of its own, so it contributes to neither map.
			expect(addressToOwner).toEqual({ [mockAtaAddress2]: mockSolAddress2 });
			expect(addressToToken).toEqual({ [mockAtaAddress2]: mockSplAddress });
		});
	});

	describe('findSolUnreadPrograms', () => {
		const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

		// The RPC parses the calls of the programs it knows and hands the rest over as raw data;
		// both name their program the same way.
		const parsed = (programId: SolAddress) => ({
			program: 'spl-token',
			programId,
			parsed: { type: 'transfer', info: {} },
			stackHeight: 2
		});
		const raw = (programId: SolAddress) => ({ programId, accounts: [], data: '', stackHeight: 2 });

		const run = (groups: { index: number; instructions: unknown[] }[]) =>
			groups as unknown as SolanaSimulatedInnerInstructions;

		// The message's own instructions, by the program each one calls.
		const message = (programs: SolAddress[]) =>
			programs.map((programAddress) => ({
				programAddress,
				accounts: [],
				data: new Uint8Array()
			})) as unknown as CompilableTransactionMessage['instructions'];

		it('should find nothing in a run whose nested calls all reach known programs', () => {
			expect(
				findSolUnreadPrograms({
					instructions: message([SYSTEM_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS, JUPITER]),
					innerInstructions: run([
						{
							index: 2,
							instructions: [
								parsed(TOKEN_PROGRAM_ADDRESS),
								raw(JUPITER),
								parsed(SYSTEM_PROGRAM_ADDRESS)
							]
						}
					])
				})
			).toEqual([]);
		});

		it('should find nothing in a run without nested calls', () => {
			expect(
				findSolUnreadPrograms({ instructions: message([JUPITER]), innerInstructions: run([]) })
			).toEqual([]);
		});

		it('should name each other program once, in the order the run first reaches it', () => {
			expect(
				findSolUnreadPrograms({
					instructions: message([JUPITER, JUPITER]),
					innerInstructions: run([
						{
							index: 0,
							instructions: [
								parsed(TOKEN_PROGRAM_ADDRESS),
								raw(mockSolAddress3),
								parsed(STAKE_PROGRAM_ADDRESS),
								raw(mockSolAddress3)
							]
						},
						{ index: 1, instructions: [raw(mockSolAddress2), parsed(STAKE_PROGRAM_ADDRESS)] }
					])
				})
			).toEqual([mockSolAddress3, STAKE_PROGRAM_ADDRESS, mockSolAddress2]);
		});

		// A single transfer the program makes inside itself would otherwise account for its whole
		// instruction, and it would run with the wallet's signature unnamed.
		it('should name a program the message calls itself that is not among the known ones', () => {
			expect(
				findSolUnreadPrograms({
					instructions: message([SYSTEM_PROGRAM_ADDRESS, mockSolAddress3]),
					innerInstructions: run([
						{ index: 1, instructions: [parsed(SYSTEM_PROGRAM_ADDRESS), raw(JUPITER)] }
					])
				})
			).toEqual([mockSolAddress3]);
		});

		// An order placed in an order book trades the balance the user deposited there, and moves no
		// token, so the lamports its program moves inside the instruction are all the run shows of it.
		describe('with the Manifest order book', () => {
			const MANIFEST = 'MNFSTqtC93rEfYHB6hF82sKdZpUDFWkViLByLd1k1Ms';

			it('should name it when the message calls it itself', () => {
				expect(
					findSolUnreadPrograms({
						instructions: message([COMPUTE_BUDGET_PROGRAM_ADDRESS, MANIFEST]),
						innerInstructions: run([{ index: 1, instructions: [parsed(SYSTEM_PROGRAM_ADDRESS)] }])
					})
				).toEqual([MANIFEST]);
			});

			it('should name it when a router calls it', () => {
				expect(
					findSolUnreadPrograms({
						instructions: message([JUPITER]),
						innerInstructions: run([
							{
								index: 0,
								instructions: [raw(MANIFEST), parsed(TOKEN_PROGRAM_ADDRESS)]
							}
						])
					})
				).toEqual([MANIFEST]);
			});
		});

		it('should name a program the message calls before the programs it calls itself', () => {
			expect(
				findSolUnreadPrograms({
					instructions: message([mockSolAddress3]),
					innerInstructions: run([
						{ index: 0, instructions: [raw(mockSolAddress2), raw(mockSolAddress3)] }
					])
				})
			).toEqual([mockSolAddress3, mockSolAddress2]);
		});

		it('should not name a program the message calls itself that the review decodes', () => {
			expect(
				findSolUnreadPrograms({
					instructions: message([
						STAKE_PROGRAM_ADDRESS,
						ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
						MEMO_LEGACY_PROGRAM_ADDRESS,
						COMPUTE_BUDGET_PROGRAM_ADDRESS,
						JUPITER
					]),
					innerInstructions: run([])
				})
			).toEqual([]);
		});

		// A call that only points into the account list could reach anything, and an empty list
		// would say it reaches a known program.
		it('should find nothing to rely on when a nested call does not name its program', () => {
			expect(
				findSolUnreadPrograms({
					instructions: message([JUPITER]),
					innerInstructions: run([
						{
							index: 0,
							instructions: [raw(JUPITER), { programIdIndex: 7, accounts: [], data: '' }]
						}
					])
				})
			).toBeUndefined();
		});
	});

	describe('sortSolProgramsByRun', () => {
		const raw = (programId: SolAddress) => ({ programId, accounts: [], data: '', stackHeight: 2 });

		const run = (groups: { index: number; instructions: unknown[] }[]) =>
			groups as unknown as SolanaSimulatedInnerInstructions;

		const message = (programs: SolAddress[]) =>
			programs.map((programAddress) => ({
				programAddress,
				accounts: [],
				data: new Uint8Array()
			})) as unknown as CompilableTransactionMessage['instructions'];

		it('should order programs by the instruction of the message that first calls them', () => {
			expect(
				sortSolProgramsByRun({
					programs: [mockSolAddress3, mockSolAddress2],
					instructions: message([mockSolAddress2, mockSolAddress3]),
					innerInstructions: run([])
				})
			).toEqual([mockSolAddress2, mockSolAddress3]);
		});

		it('should order a program first reached inside an instruction before the instructions after it', () => {
			expect(
				sortSolProgramsByRun({
					programs: [mockSolAddress3, mockSplAddress],
					instructions: message([mockSolAddress2, mockSolAddress3]),
					innerInstructions: run([{ index: 0, instructions: [raw(mockSplAddress)] }])
				})
			).toEqual([mockSplAddress, mockSolAddress3]);
		});

		it('should name each program once', () => {
			expect(
				sortSolProgramsByRun({
					programs: [mockSolAddress2, mockSolAddress2],
					instructions: message([mockSolAddress2]),
					innerInstructions: run([])
				})
			).toEqual([mockSolAddress2]);
		});
	});

	describe('findSolClosedAppAccounts', () => {
		const application = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';

		const appAccount = (lamports: bigint): NonNullable<SolanaParsedAccountInfo> =>
			({
				executable: false,
				lamports,
				owner: application,
				space: 8120n,
				data: ['', 'base64']
			}) as unknown as NonNullable<SolanaParsedAccountInfo>;

		it('should find an application account the run empties', () => {
			expect(
				findSolClosedAppAccounts({
					addresses: [mockSolAddress2],
					preAccounts: [appAccount(41_899_840n)],
					postAccounts: [systemAccount({ lamports: ZERO })]
				})
			).toStrictEqual([{ account: mockSolAddress2, program: application, lamports: 41_899_840n }]);
		});

		it('should find one the run leaves no account of at all', () => {
			expect(
				findSolClosedAppAccounts({
					addresses: [mockSolAddress2],
					preAccounts: [appAccount(41_899_840n)],
					postAccounts: [null]
				})
			).toHaveLength(1);
		});

		it('should leave out an account that keeps lamports', () => {
			expect(
				findSolClosedAppAccounts({
					addresses: [mockSolAddress2],
					preAccounts: [appAccount(41_899_840n)],
					postAccounts: [appAccount(1n)]
				})
			).toStrictEqual([]);
		});

		// What leaves a wallet does so by a transfer the run states, and a token account is closed by
		// an instruction that names where its balance goes.
		it('should leave out wallets and token accounts', () => {
			expect(
				findSolClosedAppAccounts({
					addresses: [mockSolAddress, mockAtaAddress],
					preAccounts: [
						systemAccount({ lamports: 1_000_000n }),
						tokenAccount({ amount: ZERO, owner: mockSolAddress })
					],
					postAccounts: [null, null]
				})
			).toStrictEqual([]);
		});

		it('should say nothing of an account the run did not report on', () => {
			expect(
				findSolClosedAppAccounts({
					addresses: [mockSolAddress2],
					preAccounts: [appAccount(41_899_840n)],
					postAccounts: []
				})
			).toStrictEqual([]);
		});
	});

	describe('solOpenAppAccountsLostLamports', () => {
		const appAccount = (lamports: bigint): NonNullable<SolanaParsedAccountInfo> =>
			({
				executable: false,
				lamports,
				owner: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
				space: 8120n,
				data: ['', 'base64']
			}) as unknown as NonNullable<SolanaParsedAccountInfo>;

		const lost = ({
			pre,
			post
		}: {
			pre: NonNullable<SolanaParsedAccountInfo>;
			post: SolanaParsedAccountInfo;
		}) =>
			solOpenAppAccountsLostLamports({
				addresses: [mockSolAddress2],
				preAccounts: [pre],
				postAccounts: [post]
			});

		// Its program could pay the wallet from it, which no line states.
		it('should say so of an app account that stays open with fewer lamports', () => {
			expect(lost({ pre: appAccount(100_000_000n), post: appAccount(58_100_160n) })).toBeTruthy();
		});

		it('should not of one that keeps its lamports', () => {
			expect(lost({ pre: appAccount(41_899_840n), post: appAccount(41_899_840n) })).toBeFalsy();
		});

		// An emptied account is a close, which is checked on its own.
		it('should not of one the run empties', () => {
			expect(lost({ pre: appAccount(41_899_840n), post: null })).toBeFalsy();
		});

		it('should not of wallets and token accounts', () => {
			expect(
				lost({
					pre: systemAccount({ lamports: 2_000_000n }),
					post: systemAccount({ lamports: 1n })
				})
			).toBeFalsy();
		});
	});

	describe('solClosedAccountsReachWallet', () => {
		const closedAccounts = [
			{ account: mockSolAddress2, program: mockSolAddress3, lamports: 41_899_840n }
		];

		it('should hold when the rest of the wallet’s change is exactly what the accounts held', () => {
			expect(
				solClosedAccountsReachWallet({
					closedAccounts,
					walletChange: 41_894_840n - 19_028n,
					statedChange: -19_028n,
					fee: 5_000n
				})
			).toBeTruthy();
		});

		it('should not hold when part of it went elsewhere', () => {
			expect(
				solClosedAccountsReachWallet({
					closedAccounts,
					walletChange: 41_000_000n,
					statedChange: ZERO,
					fee: 5_000n
				})
			).toBeFalsy();
		});

		it('should not hold when a line moves the wallet by an amount nobody read', () => {
			expect(
				solClosedAccountsReachWallet({
					closedAccounts,
					walletChange: 41_894_840n,
					statedChange: undefined,
					fee: 5_000n
				})
			).toBeFalsy();
		});

		it('should not hold when nothing was closed', () => {
			expect(
				solClosedAccountsReachWallet({
					closedAccounts: [],
					walletChange: -5_000n,
					statedChange: ZERO,
					fee: 5_000n
				})
			).toBeFalsy();
		});
	});
});
