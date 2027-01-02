import {
	SOLANA_DEVNET_NETWORK_ID,
	SOLANA_MAINNET_NETWORK_ID
} from '$env/networks/networks.sol.env';
import { WSOL_TOKEN } from '$env/tokens/tokens-spl/tokens.wsol.env';
import { SOLANA_DEFAULT_DECIMALS } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import { shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { SPL_TOKEN_MAX_AMOUNT } from '$sol/constants/sol.constants';
import type { SolAddress } from '$sol/types/address';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolTransactionSummary } from '$sol/types/sol-transaction-summary';
import { mapSolInstructionSummaries } from '$sol/utils/sol-instruction-summary.utils';
import { mapSolNetBalanceChanges } from '$sol/utils/sol-net-changes.utils';
import {
	deriveSolTransactionSummary,
	formatSolCkSolConversion,
	formatSolInstructionSummary,
	formatSolTransactionSummary,
	solAppAccountCost,
	solAtaFee,
	solClosesPayOthers,
	solPaysWalletFromOthers,
	solTransactionTokenAddresses,
	solWalletLamportsStated
} from '$sol/utils/sol-transaction-summary.utils';
import en from '$tests/mocks/i18n.mock';
import { MOCK_SOL_BALANCES } from '$tests/mocks/sol-balances.mock';
import { MOCK_SOL_INSTRUCTIONS } from '$tests/mocks/sol-instructions.mock';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockAtaAddress3,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { isNullish, nonNullish } from '@dfinity/utils';

const USER = '5Dqoon9MdWRgwmJ839FJ2ZTpTAcc1MMprZeNyaxpaV1Q';

describe('sol-transaction-summary.utils', () => {
	describe('deriveSolTransactionSummary', () => {
		// The mint of an unchecked transfer comes from the token balances, exactly as the service
		// derives it in production: the instruction itself does not name one.
		const addressToToken = (fixture: keyof typeof MOCK_SOL_BALANCES): Record<string, string> => {
			const { accountKeys, preTokenBalances, postTokenBalances } = MOCK_SOL_BALANCES[fixture];

			return [...preTokenBalances, ...postTokenBalances].reduce(
				(acc, { accountIndex, mint }) => ({ ...acc, [accountKeys[accountIndex].pubkey]: mint }),
				{}
			);
		};

		const summary = (fixture: keyof typeof MOCK_SOL_INSTRUCTIONS) =>
			deriveSolTransactionSummary({
				netChanges: mapSolNetBalanceChanges({ address: USER, ...MOCK_SOL_BALANCES[fixture] }),
				instructions: mapSolInstructionSummaries({
					...MOCK_SOL_INSTRUCTIONS[fixture],
					addressToToken: addressToToken(fixture)
				}),
				userAddress: mockSolAddress
			});

		// The wallet also loses the rent of the account it opens for the recipient, but rent is not
		// a traded asset: counting it would turn every such send into a swap.
		it('should call an SPL send with an account creation a send, not a swap', () => {
			const result = summary('SPL_SEND_WITH_ATA');

			expect(result.kind).toBe('send');
			expect(result.spent?.delta).toBe(-5_000_000n);
			expect(result.counterparty).toBe('DkngoujigUiRtizQViQPpHUSgJWMg3o3dLVAfj7eEjT2');
		});

		// Taken from 469iBc7...VprPgtP on mainnet. The wallet address falls by 0.00310888 SOL, of
		// which only 0.001 was wrapped and traded: the rest is the rent of the PUMP account the
		// swap opened on the way. Stating the fall as the amount traded overstates the trade, and
		// it does so on every swap that opens an account.
		it('should state what a swap traded, not the rent it paid on the way', () => {
			const wsol = mockAtaAddress;
			const pump = mockAtaAddress2;

			const result = deriveSolTransactionSummary({
				netChanges: [
					{ delta: -3_108_880n },
					{
						tokenAddress: 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn',
						delta: 37_272_943n,
						decimals: 6
					}
				],
				instructions: [
					{ kind: 'createTokenAccount', account: wsol, rent: 2_039_280n },
					{ kind: 'wrap', amount: 1_000_000n },
					{ kind: 'unwrap', account: wsol, returned: 3_039_280n },
					{ kind: 'createTokenAccount', account: pump, rent: 2_108_880n }
				],
				userAddress: mockSolAddress
			});

			expect(result.kind).toBe('swap');
			expect(result.spent?.delta).toBe(-1_000_000n);
			expect(result.received?.delta).toBe(37_272_943n);
		});

		// The rent came straight back, so it never cost the transaction anything and the amount
		// traded is the fall in the balance exactly.
		it('should leave a swap alone when the accounts it opens are all closed again', () => {
			const wsol = mockAtaAddress;

			const result = deriveSolTransactionSummary({
				netChanges: [
					{ delta: -1_000_000n },
					{
						tokenAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
						delta: 250_000n,
						decimals: 6
					}
				],
				instructions: [
					{ kind: 'createTokenAccount', account: wsol, rent: 2_039_280n },
					{ kind: 'wrap', amount: 1_000_000n },
					{ kind: 'unwrap', account: wsol, returned: 3_039_280n }
				],
				userAddress: mockSolAddress
			});

			expect(result.spent?.delta).toBe(-1_000_000n);
		});

		it('should call a routed swap a swap with the pair at its ends', () => {
			const result = summary('JUPITER_SWAP');

			expect(result.kind).toBe('swap');
			expect(result.spent?.tokenAddress).toBe('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
			expect(result.received?.tokenAddress).toBe('4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R');
		});

		it('should net a swap split across pools into a single swap', () => {
			const result = summary('ORCA_SPLIT_SWAP');

			expect(result.kind).toBe('swap');
			expect(result.spent?.delta).toBe(-100_000n);
			expect(result.received?.delta).toBe(86_102n);
		});

		it('should call a swap paid in SOL a swap, since the SOL was traded', () => {
			const result = summary('DFLOW_SWAP');

			expect(result.kind).toBe('swap');
			expect(result.spent?.tokenAddress).toBeUndefined();
			expect(result.received?.tokenAddress).toBe('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
		});

		// The lines of every instruction the wallet cannot read hang under a heading, a tip's
		// included. Only a heading over something leaving and something arriving is the trade.
		it('should not take a tip paid under its own instruction for the trade', () => {
			const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
			const orca = 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE';

			const result = deriveSolTransactionSummary({
				netChanges: [
					{ tokenAddress: usdc, decimals: 6, delta: -1_000_000n },
					{ delta: -5_000_000n },
					{ tokenAddress: orca, decimals: 6, delta: 2_000_000n }
				],
				instructions: [
					{
						kind: 'route',
						program: mockSolAddress3,
						children: [{ kind: 'send', amount: 5_000_000n, counterparty: mockSolAddress2 }]
					},
					{
						kind: 'route',
						program: mockSolAddress2,
						children: [
							{
								kind: 'send',
								amount: 1_000_000n,
								tokenAddress: usdc,
								counterparty: mockAtaAddress
							},
							{
								kind: 'receive',
								amount: 2_000_000n,
								tokenAddress: orca,
								counterparty: mockAtaAddress2
							}
						]
					}
				],
				userAddress: mockSolAddress
			});

			expect(result.kind).toBe('swap');
			expect(result.spent?.tokenAddress).toBe(usdc);
			expect(result.received?.tokenAddress).toBe(orca);
		});

		// A program can run its legs in a token batch, whose lines hang under a heading of their own
		// beneath its instruction. They are still that instruction's trade, and the tip is not.
		it('should not take a tip for the trade when the swap runs its legs in a token batch', () => {
			const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
			const orca = 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE';

			const result = deriveSolTransactionSummary({
				netChanges: [
					{ tokenAddress: usdc, decimals: 6, delta: -1_000_000n },
					{ delta: -5_000_000n },
					{ tokenAddress: orca, decimals: 6, delta: 2_000_000n }
				],
				instructions: [
					{
						kind: 'route',
						program: mockSolAddress3,
						children: [{ kind: 'send', amount: 5_000_000n, counterparty: mockSolAddress2 }]
					},
					{
						kind: 'route',
						program: mockSolAddress2,
						children: [
							{
								kind: 'batch',
								program: mockSolAddress3,
								children: [
									{
										kind: 'send',
										amount: 1_000_000n,
										tokenAddress: usdc,
										counterparty: mockAtaAddress
									},
									{
										kind: 'receive',
										amount: 2_000_000n,
										tokenAddress: orca,
										counterparty: mockAtaAddress2
									}
								]
							}
						]
					}
				],
				userAddress: mockSolAddress
			});

			expect(result.kind).toBe('swap');
			expect(result.spent?.tokenAddress).toBe(usdc);
			expect(result.received?.tokenAddress).toBe(orca);
		});

		// The line names the wrapped SOL that leaves a program's account; what the wallet gains is
		// SOL itself.
		describe('with SOL a program unwraps into the wallet', () => {
			const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

			const payout: SolInstructionSummary = {
				kind: 'receive',
				amount: 5_000_000n,
				tokenAddress: WSOL_TOKEN.address,
				counterparty: mockAtaAddress3,
				own: false,
				unwrapsToWallet: true
			};

			it('should call the payout alone a receive', () => {
				const result = deriveSolTransactionSummary({
					netChanges: [{ delta: 5_000_000n }],
					instructions: [{ kind: 'route', program: mockSolAddress3, children: [payout] }],
					userAddress: mockSolAddress
				});

				expect(result.kind).toBe('receive');
				expect(result.received?.delta).toBe(5_000_000n);
				// The account the SOL left is the sender, not the wallet it arrived in.
				expect(result.counterparty).toBe(mockAtaAddress3);
			});

			it('should call a swap that pays out that way a swap for SOL', () => {
				const result = deriveSolTransactionSummary({
					netChanges: [
						{ tokenAddress: usdc, decimals: 6, delta: -1_000_000n },
						{ delta: 5_000_000n }
					],
					instructions: [
						{
							kind: 'route',
							program: mockSolAddress3,
							children: [
								{
									kind: 'send',
									amount: 1_000_000n,
									tokenAddress: usdc,
									counterparty: mockAtaAddress
								},
								payout
							]
						}
					],
					userAddress: mockSolAddress
				});

				expect(result.kind).toBe('swap');
				expect(result.spent?.tokenAddress).toBe(usdc);
				expect(result.received?.tokenAddress).toBeUndefined();
			});
		});

		it('should call a transaction that touches nothing of the user’s other', () => {
			expect(summary('THIRD_PARTY').kind).toBe('other');
		});

		it('should call a plain incoming transfer a receive with its sender', () => {
			const result = deriveSolTransactionSummary({
				netChanges: [{ tokenAddress: 'mint', decimals: 6, delta: 42_000_000n }],
				instructions: [
					{ kind: 'receive', amount: 42_000_000n, tokenAddress: 'mint', counterparty: 'sender' }
				],
				userAddress: mockSolAddress
			});

			expect(result.kind).toBe('receive');
			expect(result.counterparty).toBe('sender');
		});

		// The asset never left, so the net is zero: without the legs this reads as a transaction
		// that did nothing at all.
		it("should call a transfer between the user's own accounts a self-transfer", () => {
			const result = deriveSolTransactionSummary({
				netChanges: [],
				instructions: [
					{
						kind: 'send',
						amount: 5_000_000n,
						tokenAddress: 'mint',
						decimals: 6,
						counterparty: 'my-other-ata',
						own: true
					}
				],
				userAddress: mockSolAddress
			});

			expect(result.kind).toBe('self');
			expect(result.spent?.delta).toBe(-5_000_000n);
			expect(result.counterparty).toBe('my-other-ata');
		});

		it('should not call a transfer to a stranger a self-transfer', () => {
			const result = deriveSolTransactionSummary({
				netChanges: [{ tokenAddress: 'mint', decimals: 6, delta: -5_000_000n }],
				instructions: [
					{
						kind: 'send',
						amount: 5_000_000n,
						tokenAddress: 'mint',
						counterparty: 'stranger',
						own: false
					}
				],
				userAddress: mockSolAddress
			});

			expect(result.kind).toBe('send');
		});

		// An approval moves nothing, so the net is empty; claiming a send or a receive would
		// invent a movement the transaction never made.
		it('should call a transaction with no net movement other', () => {
			expect(
				deriveSolTransactionSummary({
					netChanges: [],
					instructions: [{ kind: 'approve', counterparty: 'spender', account: 'ata' }],
					userAddress: mockSolAddress
				}).kind
			).toBe('other');
		});

		// Closing an empty wrapped SOL account hands back its rent and unwraps nothing. Read as an
		// unwrap it is SOL the transaction trades, and a send beside it reads as a swap.
		it('should call a send beside the close of an empty wrapped SOL account a send', () => {
			const wallet = 'ownerWa11etAddress1111111111111111111111111';
			const wsol = 'wso1Account11111111111111111111111111111111';
			const bonk = 'bonkAccount11111111111111111111111111111111';

			const result = deriveSolTransactionSummary({
				netChanges: [
					{ delta: -1_000n, tokenAddress: mockSplAddress, decimals: 5 },
					{ delta: 2_039_280n }
				],
				instructions: mapSolInstructionSummaries({
					instructions: [
						{
							program: 'spl-token',
							programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
							parsed: {
								type: 'transferChecked',
								info: {
									source: bonk,
									destination: mockAtaAddress2,
									mint: mockSplAddress,
									authority: wallet,
									tokenAmount: { amount: '1000', decimals: 5, uiAmountString: '0.01' }
								}
							}
						},
						{
							program: 'spl-token',
							programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
							parsed: {
								type: 'closeAccount',
								info: { account: wsol, destination: wallet, owner: wallet }
							}
						}
					],
					ownedAddresses: [wallet, bonk, wsol],
					userAddress: wallet,
					rentExemptMinimum: 2_039_280n,
					accountLamports: { [wsol]: 2_039_280n },
					accountTokenAmounts: { [wsol]: ZERO },
					accountHolders: { [wsol]: wallet },
					accountMintsBefore: { [wsol]: WSOL_TOKEN.address },
					addressToToken: {
						[wsol]: WSOL_TOKEN.address,
						[bonk]: mockSplAddress,
						[mockAtaAddress2]: mockSplAddress
					}
				}),
				userAddress: wallet
			});

			expect(result.kind).toBe('send');
		});
	});

	describe('solTransactionTokenAddresses', () => {
		it('should list the mints whose balance changed', () => {
			expect(
				solTransactionTokenAddresses({
					netChanges: [{ delta: -5_000n }, { tokenAddress: mockSplAddress, delta: 7n }]
				})
			).toStrictEqual([mockSplAddress]);
		});

		it('should list the mint a transfer to self moved, which changed no balance', () => {
			expect(
				solTransactionTokenAddresses({
					netChanges: [{ delta: -5_000n }],
					summary: { kind: 'self', spent: { tokenAddress: mockSplAddress, delta: -7n } }
				})
			).toStrictEqual([mockSplAddress]);
		});

		it('should list the mint of an approval, made inside another instruction too', () => {
			expect(
				solTransactionTokenAddresses({
					netChanges: [{ delta: -5_000n }],
					instructions: [
						{
							kind: 'route',
							program: mockSolAddress2,
							children: [
								{
									kind: 'approve',
									account: mockAtaAddress,
									amount: 1n,
									tokenAddress: mockSplAddress
								}
							]
						}
					]
				})
			).toStrictEqual([mockSplAddress]);
		});

		it('should list each mint once', () => {
			expect(
				solTransactionTokenAddresses({
					netChanges: [{ tokenAddress: mockSplAddress, delta: 7n }],
					summary: { kind: 'receive', received: { tokenAddress: mockSplAddress, delta: 7n } },
					instructions: [
						{ kind: 'receive', amount: 7n, tokenAddress: mockSplAddress },
						{ kind: 'approve', account: mockAtaAddress, amount: 1n, tokenAddress: mockAtaAddress2 }
					]
				})
			).toStrictEqual([mockSplAddress, mockAtaAddress2]);
		});
	});

	describe('solClosesPayOthers', () => {
		const close = (counterparty?: SolAddress): SolInstructionSummary => ({
			kind: 'closeTokenAccount',
			account: mockAtaAddress,
			...(nonNullish(counterparty) && { counterparty })
		});

		it('should accept a close that pays the wallet', () => {
			expect(
				solClosesPayOthers({
					instructions: [close(mockSolAddress)],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});

		it('should catch a close that pays anybody else', () => {
			expect(
				solClosesPayOthers({
					instructions: [close(mockSolAddress2)],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		// An account of the user's own still holds lamports under its rent reserve rather than as a
		// balance, so a close paying into one is not the balance coming back.
		it('should catch a close that pays another account of the user', () => {
			expect(
				solClosesPayOthers({
					instructions: [close(mockAtaAddress)],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		it('should catch an unwrap that pays somebody else', () => {
			expect(
				solClosesPayOthers({
					instructions: [{ ...close(mockSolAddress2), kind: 'unwrap' }],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		// The reason this lives here rather than with the message: a program's own calls reach the
		// review only through this list, nested under the instruction that made them.
		it('should catch a close made inside a routed swap', () => {
			expect(
				solClosesPayOthers({
					instructions: [
						{ kind: 'route', children: [close(mockSolAddress2)] } as SolInstructionSummary
					],
					userAddress: mockSolAddress
				})
			).toBeTruthy();
		});

		it('should leave a close whose destination was never read alone', () => {
			expect(
				solClosesPayOthers({ instructions: [close()], userAddress: mockSolAddress })
			).toBeFalsy();
		});

		// Refusing on an address nobody has would refuse every close in a review the wallet could
		// not attribute, the routine end of a swap included.
		it('should catch a close when the wallet address is not known', () => {
			expect(
				solClosesPayOthers({ instructions: [close(mockSolAddress)], userAddress: undefined })
			).toBeTruthy();
		});

		it('should accept a list with no close in it', () => {
			expect(
				solClosesPayOthers({
					instructions: [{ kind: 'createTokenAccount', account: mockAtaAddress }],
					userAddress: mockSolAddress
				})
			).toBeFalsy();
		});
	});

	describe('solAppAccountCost', () => {
		const opening = (rent: bigint): SolInstructionSummary => ({
			kind: 'createAccount',
			account: mockAtaAddress,
			program: mockSolAddress3,
			rent
		});

		// The opening sits under the instruction that made it, like every line of an instruction
		// the wallet cannot read.
		it('should add up the rent of every account opened for an application', () => {
			expect(
				solAppAccountCost({
					instructions: [
						{ kind: 'route', program: mockSolAddress3, children: [opening(41_899_840n)] },
						opening(1_000_000n)
					]
				})
			).toBe(42_899_840n);
		});

		it('should leave the rent of a token account to the account rent', () => {
			expect(
				solAppAccountCost({
					instructions: [{ kind: 'createTokenAccount', account: mockAtaAddress, rent: 2_039_280n }]
				})
			).toBe(ZERO);
		});

		it('should cost nothing when no application account is opened', () => {
			expect(solAppAccountCost({ instructions: [] })).toBe(ZERO);
		});
	});

	describe('solWalletLamportsStated', () => {
		const WALLET = mockSolAddress;

		const stated = (instructions: SolInstructionSummary[]) =>
			solWalletLamportsStated({ instructions, userAddress: WALLET });

		it('should add up what the lines move in and out of the wallet', () => {
			expect(
				stated([
					{ kind: 'send', amount: 19_028n, counterparty: mockSolAddress2 },
					{ kind: 'receive', amount: 1_000n, counterparty: mockSolAddress2 },
					{ kind: 'createTokenAccount', account: mockAtaAddress, rent: 1_488_440n, payer: WALLET },
					{ kind: 'wrap', amount: 500_000n, account: mockAtaAddress },
					{ kind: 'unwrap', returned: 2_000_000n, counterparty: WALLET },
					{
						kind: 'route',
						children: [
							{ kind: 'createAccount', program: mockSolAddress3, rent: 41_899_840n, payer: WALLET }
						]
					}
				])
			).toBe(-19_028n + 1_000n - 1_488_440n - 500_000n + 2_000_000n - 41_899_840n);
		});

		// A sender opening the recipient's account pays its rent, and so can any other signer.
		it('should leave out the rent of an opening another signer paid', () => {
			expect(
				stated([
					{
						kind: 'createTokenAccount',
						account: mockAtaAddress,
						rent: 1_488_440n,
						payer: mockSolAddress2
					},
					{
						kind: 'createAccount',
						program: mockSolAddress3,
						rent: 41_899_840n,
						payer: mockSolAddress2
					},
					{ kind: 'createTokenAccount', account: mockAtaAddress2, payer: mockSolAddress2 }
				])
			).toBe(ZERO);
		});

		it('should know nothing of an opening whose funder nobody read', () => {
			expect(
				stated([{ kind: 'createTokenAccount', account: mockAtaAddress, rent: 1_488_440n }])
			).toBeUndefined();
		});

		// Wrapped SOL and every other token move between token accounts, not the wallet.
		it('should leave token transfers out', () => {
			expect(
				stated([
					{
						kind: 'send',
						amount: 9_000n,
						tokenAddress: mockSplAddress,
						counterparty: mockSolAddress2
					}
				])
			).toBe(ZERO);
		});

		// Except for an unwrap paying the wallet: what leaves the wrapped SOL account, the user's or
		// somebody else's, arrives there as SOL itself.
		it('should add what an unwrap pays into the wallet', () => {
			expect(
				stated([
					{
						kind: 'send',
						amount: 5_000n,
						tokenAddress: WSOL_TOKEN.address,
						counterparty: WALLET,
						own: true,
						unwrapsToWallet: true
					},
					{
						kind: 'receive',
						amount: 3_000n,
						tokenAddress: WSOL_TOKEN.address,
						counterparty: mockAtaAddress3,
						own: false,
						unwrapsToWallet: true
					}
				])
			).toBe(5_000n + 3_000n);
		});

		it('should leave out a close that pays somebody else', () => {
			expect(
				stated([{ kind: 'closeTokenAccount', returned: 2_039_280n, counterparty: mockSolAddress2 }])
			).toBe(ZERO);
		});

		it('should know nothing when a line moves the wallet by an amount nobody read', () => {
			expect(stated([{ kind: 'send', counterparty: mockSolAddress2 }])).toBeUndefined();
			expect(
				stated([{ kind: 'createTokenAccount', account: mockAtaAddress, payer: WALLET }])
			).toBeUndefined();
			expect(
				stated([
					{
						kind: 'send',
						tokenAddress: WSOL_TOKEN.address,
						counterparty: WALLET,
						own: true,
						unwrapsToWallet: true
					}
				])
			).toBeUndefined();
		});

		it('should know nothing of a close whose destination nobody read', () => {
			expect(stated([{ kind: 'closeTokenAccount', returned: 2_039_280n }])).toBeUndefined();
		});
	});

	describe('solPaysWalletFromOthers', () => {
		const WALLET = mockSolAddress;
		const RESERVE = 2_039_280n;

		const pays = ({ instructions }: { instructions: SolInstructionSummary[] }) =>
			solPaysWalletFromOthers({ instructions, userAddress: WALLET, rentExemptMinimum: RESERVE });

		const close = (returned?: bigint): SolInstructionSummary => ({
			kind: 'closeTokenAccount',
			account: mockAtaAddress,
			...(nonNullish(returned) && { returned }),
			ownAccount: false,
			counterparty: WALLET,
			own: true
		});

		// Everything above the rent can leave the account before the transaction runs.
		it('should flag a close of somebody else’s account paying the wallet more than its rent', () => {
			expect(pays({ instructions: [close(RESERVE + 1n)] })).toBeTruthy();
		});

		// The rent stays for as long as the account is open: an application handing back an escrow's
		// rent as it closes it.
		it('should leave alone a close paying the wallet no more than its rent', () => {
			expect(pays({ instructions: [close(RESERVE)] })).toBeFalsy();
		});

		// Its holder can close a larger account and open a 165-byte one at the same address before the
		// transaction runs.
		it('should flag a close handing back the rent of an account larger than 165 bytes', () => {
			expect(pays({ instructions: [close(2_074_080n)] })).toBeTruthy();
		});

		it('should flag a close whose payout nobody read', () => {
			expect(pays({ instructions: [close()] })).toBeTruthy();
		});

		it('should flag a close when nobody read the rent', () => {
			expect(
				solPaysWalletFromOthers({
					instructions: [close(RESERVE)],
					userAddress: WALLET,
					rentExemptMinimum: undefined
				})
			).toBeTruthy();
		});

		it('should leave alone a close of the user’s own account', () => {
			const { ownAccount: _, ...own } = close(RESERVE + 1_000_000n);

			expect(pays({ instructions: [own] })).toBeFalsy();
		});

		it('should leave alone a close of somebody else’s account paying somebody else', () => {
			expect(
				pays({
					instructions: [
						{ ...close(RESERVE + 1_000_000n), counterparty: mockSolAddress2, own: false }
					]
				})
			).toBeFalsy();
		});

		it('should flag an unwrap paying the wallet out of somebody else’s account', () => {
			expect(
				pays({
					instructions: [
						{
							kind: 'receive',
							amount: 5_000n,
							tokenAddress: WSOL_TOKEN.address,
							counterparty: mockSolAddress3,
							own: false,
							unwrapsToWallet: true
						}
					]
				})
			).toBeTruthy();
		});

		it('should leave alone an unwrap paying the wallet out of the user’s own account', () => {
			expect(
				pays({
					instructions: [
						{
							kind: 'send',
							amount: 5_000n,
							tokenAddress: WSOL_TOKEN.address,
							counterparty: WALLET,
							own: true,
							unwrapsToWallet: true
						}
					]
				})
			).toBeFalsy();
		});

		it('should flag excess lamports paid to the wallet out of somebody else’s account', () => {
			expect(
				pays({
					instructions: [
						{ kind: 'receive', withdrawsExcess: true, counterparty: mockSolAddress3, own: false }
					]
				})
			).toBeTruthy();
		});

		it('should leave alone excess lamports paid to the wallet out of the user’s own account', () => {
			expect(
				pays({
					instructions: [
						{ kind: 'receive', withdrawsExcess: true, counterparty: mockAtaAddress, own: true }
					]
				})
			).toBeFalsy();
		});

		it('should read the lines an instruction holds', () => {
			expect(
				pays({ instructions: [{ kind: 'route', children: [close(RESERVE + 1n)] }] })
			).toBeTruthy();
		});

		// The mapper itself, on a wrapped SOL account somebody else holds, closed into the wallet.
		describe('with the lines the mapper reads', () => {
			const theirs = mockAtaAddress2;

			const closing = (wrapped: bigint) =>
				mapSolInstructionSummaries({
					instructions: [
						{
							program: 'spl-token',
							programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
							parsed: {
								type: 'closeAccount',
								info: { account: theirs, destination: WALLET, owner: mockSolAddress2 }
							}
						}
					],
					ownedAddresses: [WALLET],
					userAddress: WALLET,
					accountHolders: { [theirs]: mockSolAddress2 },
					accountMintsBefore: { [theirs]: WSOL_TOKEN.address },
					accountLamports: { [theirs]: RESERVE + wrapped },
					accountTokenAmounts: { [theirs]: wrapped },
					rentExemptMinimum: RESERVE
				});

			it('should flag a funded wrapped SOL account somebody else holds closing into the wallet', () => {
				expect(pays({ instructions: closing(1_000_000_000n) })).toBeTruthy();
			});

			it('should leave alone an empty one handing back its rent', () => {
				expect(pays({ instructions: closing(ZERO) })).toBeFalsy();
			});

			// Paid into a token account of the user's first, which the user's own close then passes
			// on to the wallet.
			describe('through a token account of the user’s', () => {
				const mine = mockAtaAddress3;
				const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

				const into = {
					close: {
						type: 'closeAccount',
						info: { account: theirs, destination: mine, owner: mockSolAddress2 }
					},
					withdraw: {
						type: 'withdrawExcessLamports',
						info: { source: theirs, destination: mine, authority: mockSolAddress2 }
					},
					unwrapAll: {
						type: 'unwrapLamports',
						info: { source: theirs, destination: mine, authority: mockSolAddress2 }
					},
					unwrapAmount: {
						type: 'unwrapLamports',
						info: {
							source: theirs,
							destination: mine,
							authority: mockSolAddress2,
							amount: '1000000000'
						}
					}
				};

				const through = ({
					wrapped,
					via = 'close'
				}: {
					wrapped: bigint;
					via?: keyof typeof into;
				}) =>
					mapSolInstructionSummaries({
						instructions: [
							{ program: 'spl-token', programId: TOKEN_PROGRAM, parsed: into[via] },
							{
								program: 'spl-token',
								programId: TOKEN_PROGRAM,
								parsed: {
									type: 'closeAccount',
									info: { account: mine, destination: WALLET, owner: WALLET }
								}
							}
						],
						ownedAddresses: [WALLET, mine],
						userAddress: WALLET,
						accountHolders: { [theirs]: mockSolAddress2, [mine]: WALLET },
						accountMintsBefore: { [theirs]: WSOL_TOKEN.address, [mine]: WSOL_TOKEN.address },
						accountLamports: { [theirs]: RESERVE + wrapped, [mine]: RESERVE },
						accountTokenAmounts: { [theirs]: wrapped, [mine]: ZERO },
						rentExemptMinimum: RESERVE
					});

				it('should flag a funded one closed into it', () => {
					expect(pays({ instructions: through({ wrapped: 1_000_000_000n }) })).toBeTruthy();
				});

				it('should leave alone an empty one closed into it, handing back its rent', () => {
					expect(pays({ instructions: through({ wrapped: ZERO }) })).toBeFalsy();
				});

				it('should flag excess lamports withdrawn out of one into it', () => {
					expect(
						pays({ instructions: through({ wrapped: 1_000_000_000n, via: 'withdraw' }) })
					).toBeTruthy();
				});

				it('should flag an unwrap of everything one wraps into it', () => {
					expect(
						pays({ instructions: through({ wrapped: 1_000_000_000n, via: 'unwrapAll' }) })
					).toBeTruthy();
				});

				// It pays the amount it names or fails.
				it('should leave alone an unwrap naming its amount into it', () => {
					expect(
						pays({ instructions: through({ wrapped: 1_000_000_000n, via: 'unwrapAmount' }) })
					).toBeFalsy();
				});
			});
		});
	});

	describe('solAtaFee', () => {
		const RENT = 2_039_280n;
		const WALLET = mockSolAddress;
		const STRANGER = mockSolAddress2;

		const fee = (instructions: SolInstructionSummary[]): bigint =>
			solAtaFee({ instructions, userAddress: WALLET });

		const create = (rent = RENT): SolInstructionSummary => ({
			kind: 'createTokenAccount',
			account: mockAtaAddress,
			rent
		});

		const close = (returned = RENT): SolInstructionSummary => ({
			kind: 'closeTokenAccount',
			account: mockAtaAddress,
			returned
		});

		it('should charge the rent of an account it only opens', () => {
			expect(fee([create()])).toBe(RENT);
		});

		it('should charge the rent of each of several accounts', () => {
			expect(fee([create(), create()])).toBe(RENT * 2n);
		});

		// A sender opening the recipient's account pays its rent, and so can any other signer.
		it('should not charge the rent of an opening another signer paid', () => {
			expect(fee([{ ...create(), payer: STRANGER }])).toBe(ZERO);
		});

		it('should charge the rent of an opening the wallet paid', () => {
			expect(fee([{ ...create(), payer: WALLET }])).toBe(RENT);
		});

		// Without the wallet's address nothing says who another signer is, and the fee keeps the
		// conservative reading it had before payers were read: every opening is charged.
		it('should charge the rent of an opening another signer paid while the address is unknown', () => {
			expect(
				solAtaFee({ instructions: [{ ...create(), payer: STRANGER }], userAddress: undefined })
			).toBe(RENT);
		});

		// Closed into the wallet, an account another signer opened hands the user money they did
		// not have. Credited as rent, it would cancel the rent they did pay for another account.
		it('should not credit the rent of an account another signer opened', () => {
			expect(
				fee([
					{ ...create(), payer: WALLET },
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT, payer: STRANGER },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress2,
						returned: RENT,
						counterparty: WALLET
					}
				])
			).toBe(RENT);
		});

		it('should not credit the rent of a wrapped SOL account another signer opened', () => {
			expect(
				fee([
					{ ...create(), payer: WALLET },
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT, payer: STRANGER },
					{
						kind: 'unwrap',
						account: mockAtaAddress2,
						returned: RENT + 5_000_000n,
						counterparty: WALLET
					}
				])
			).toBe(RENT);
		});

		// Only a close that pays the wallet reduces what the transaction cost. Crediting a
		// hand-over would report the smaller number exactly where the larger one matters.
		it('should not credit a close that named somebody else', () => {
			expect(fee([create(), { ...close(), counterparty: STRANGER }])).toBe(RENT);
		});

		it('should not credit an unwrap that named somebody else', () => {
			expect(
				fee([
					create(),
					{
						kind: 'unwrap',
						account: mockAtaAddress,
						returned: 5_000_000_000n,
						counterparty: STRANGER
					}
				])
			).toBe(RENT);
		});

		// An account of the user's own is not the wallet: lamports paid into it sit under its rent
		// reserve rather than in a balance they can spend.
		it('should not credit a close that named another account of the user', () => {
			expect(fee([create(), { ...close(), counterparty: mockAtaAddress2 }])).toBe(RENT);
		});

		it('should credit a close that named the wallet', () => {
			expect(fee([create(), { ...close(), counterparty: WALLET }])).toBe(ZERO);
		});

		// A close names no destination when the effect was recorded without one. Turning those into
		// losses would be its own misreport.
		it('should credit a close that named nobody', () => {
			expect(fee([create(), close()])).toBe(ZERO);
		});

		it('should charge both rents when a chain of closes ends at a stranger', () => {
			expect(
				fee([
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress2,
						returned: RENT * 2n,
						counterparty: STRANGER
					}
				])
			).toBe(RENT * 2n);
		});

		it('should charge nothing when a chain of closes ends at the wallet', () => {
			expect(
				fee([
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress2,
						returned: RENT * 2n,
						counterparty: WALLET
					}
				])
			).toBe(ZERO);
		});

		// What the last close hands over already includes everything the earlier ones paid into it,
		// so crediting each link counts the same lamports once per link. Three accounts opened and
		// two of them chained home leaves exactly one rent standing.
		it('should credit the lamports of a chain once', () => {
			const third = mockAtaAddress3;

			expect(
				fee([
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					{ kind: 'createTokenAccount', account: third, rent: RENT },
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress2,
						returned: RENT * 2n,
						counterparty: WALLET
					}
				])
			).toBe(RENT);
		});

		// A close hands on everything its account holds, so the user's rent reaches the wallet
		// through an account that was never theirs as surely as through one of their own.
		it('should credit the rent that comes home through an account of somebody else', () => {
			expect(
				fee([
					create(),
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress2,
						returned: RENT * 2n,
						counterparty: WALLET,
						ownAccount: false
					}
				])
			).toBe(ZERO);
		});

		// Both closes of that chain reach the list: the first because the account is the user's,
		// the second because it pays their wallet.
		it('should credit the rent that comes home through an account of somebody else as listed', () => {
			const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

			const instructions = mapSolInstructionSummaries({
				instructions: [
					{
						program: 'system',
						programId: '11111111111111111111111111111111',
						parsed: {
							type: 'createAccount',
							info: {
								newAccount: mockAtaAddress,
								lamports: 2_039_280,
								owner: token,
								source: WALLET,
								space: 165
							}
						}
					},
					{
						program: 'spl-token',
						programId: token,
						parsed: {
							type: 'initializeAccount3',
							info: { account: mockAtaAddress, mint: mockSplAddress, owner: WALLET }
						}
					},
					{
						program: 'spl-token',
						programId: token,
						parsed: {
							type: 'closeAccount',
							info: { account: mockAtaAddress, destination: mockAtaAddress2, owner: WALLET }
						}
					},
					{
						program: 'spl-token',
						programId: token,
						parsed: {
							type: 'closeAccount',
							info: { account: mockAtaAddress2, destination: WALLET, owner: STRANGER }
						}
					}
				],
				ownedAddresses: [WALLET, mockAtaAddress],
				userAddress: WALLET,
				accountHolders: { [mockAtaAddress2]: STRANGER },
				accountLamports: { [mockAtaAddress2]: RENT },
				addressToToken: { [mockAtaAddress]: mockSplAddress },
				rentExemptMinimum: RENT
			});

			expect(fee(instructions)).toBe(ZERO);
		});

		// A swap can fund the wrapped SOL account it opens with the SOL to wrap along with the rent,
		// move that SOL out, and close the account to the wallet. Only the rent was charged, and it
		// comes back.
		describe('a wrapped SOL account funded with the SOL it wraps', () => {
			const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

			const opening = [
				{
					program: 'system',
					programId: '11111111111111111111111111111111',
					parsed: {
						type: 'createAccount',
						info: {
							newAccount: mockAtaAddress,
							lamports: 1_002_039_280,
							owner: token,
							source: WALLET,
							space: 165
						}
					}
				},
				{
					program: 'spl-token',
					programId: token,
					parsed: {
						type: 'initializeAccount3',
						info: { account: mockAtaAddress, mint: WSOL_TOKEN.address, owner: WALLET }
					}
				}
			];

			const swapAndClose = [
				{
					program: 'spl-token',
					programId: token,
					parsed: {
						type: 'transfer',
						info: {
							source: mockAtaAddress,
							destination: mockAtaAddress2,
							authority: WALLET,
							amount: '1000000000'
						}
					}
				},
				{
					program: 'spl-token',
					programId: token,
					parsed: {
						type: 'closeAccount',
						info: { account: mockAtaAddress, destination: WALLET, owner: WALLET }
					}
				}
			];

			const feeOf = ({
				instructions,
				rentExemptMinimum
			}: {
				instructions: readonly unknown[];
				rentExemptMinimum?: bigint;
			}): bigint =>
				fee(
					mapSolInstructionSummaries({
						instructions,
						ownedAddresses: [WALLET],
						userAddress: WALLET,
						rentExemptMinimum
					})
				);

			it('should charge nothing when it closes to the wallet', () => {
				expect(
					feeOf({ instructions: [...opening, ...swapAndClose], rentExemptMinimum: RENT })
				).toBe(ZERO);
			});

			it('should charge nothing when it closes to the wallet without the reserve', () => {
				expect(feeOf({ instructions: [...opening, ...swapAndClose] })).toBe(ZERO);
			});

			it('should charge the rent alone when it stays open', () => {
				expect(feeOf({ instructions: opening, rentExemptMinimum: RENT })).toBe(RENT);
			});
		});

		// A wrapped SOL account passes lamports on with every token transfer out, so what reached it
		// from the user may have left before its close.
		it('should credit no more than a close hands over', () => {
			expect(
				fee([
					create(),
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'unwrap',
						account: mockAtaAddress2,
						returned: RENT - 1_000n,
						counterparty: WALLET,
						ownAccount: false
					}
				])
			).toBe(1_000n);
		});

		// Closing a wrapped SOL account into another account hands over the wrapped SOL too, and
		// crediting that as rent cancels the rent of an account the transaction still opened.
		it('should not credit the SOL wrapped in an account closed into another', () => {
			expect(
				fee([
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress3, rent: RENT },
					{
						kind: 'unwrap',
						account: mockAtaAddress2,
						returned: RENT + 5_000_000_000n,
						counterparty: mockAtaAddress
					},
					{ ...close(RENT * 2n + 5_000_000_000n), counterparty: WALLET }
				])
			).toBe(RENT);
		});

		// An unwrap is credited with the rent that opened its own account, and the rent of an
		// account closed into it comes home with it all the same.
		it('should credit the rent of an account closed into a wrapped SOL account', () => {
			expect(
				fee([
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'unwrap',
						account: mockAtaAddress2,
						returned: RENT * 2n + 5_000_000_000n,
						counterparty: WALLET
					}
				])
			).toBe(ZERO);
		});

		// The message is the dApp's to arrange, so a crafted one can name a cycle of closes. Only
		// earlier closes are followed, so one still reads to an end.
		it('should read a cycle of closes to an end', () => {
			expect(
				fee([
					create(),
					{ ...close(), counterparty: mockAtaAddress2 },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress2,
						returned: RENT,
						counterparty: mockAtaAddress
					},
					{ ...close(), counterparty: WALLET }
				])
			).toBe(ZERO);
		});

		// The account is gone by the end of the transaction, so its rent is back in the wallet.
		// Billing the open alone charges the user for something they no longer have.
		it('should charge nothing when it closes what it opened', () => {
			expect(fee([create(), { ...close(), counterparty: WALLET }])).toBe(ZERO);
		});

		it('should charge only the difference when it opens more than it closes', () => {
			expect(fee([create(), create(), { ...close(), counterparty: WALLET }])).toBe(RENT);
		});

		// Closing more than it opens leaves the user with SOL they did not start with, and a fee
		// below zero says something a fee cannot say.
		it('should never go below zero when it closes more than it opens', () => {
			expect(
				fee([
					{ ...close(), counterparty: WALLET },
					{ ...close(), counterparty: WALLET }
				])
			).toBe(ZERO);
		});

		it('should net an unwrap by the rent alone, not by the SOL it unwrapped', () => {
			expect(
				fee([
					create(),
					{
						kind: 'unwrap',
						account: mockAtaAddress,
						returned: 5_000_000_000n,
						counterparty: WALLET
					}
				])
			).toBe(ZERO);
		});

		it('should still charge an account it opens beside a wrap it unwraps', () => {
			expect(
				fee([
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					{
						kind: 'unwrap',
						account: mockAtaAddress,
						returned: 5_000_000_000n,
						counterparty: WALLET
					}
				])
			).toBe(RENT);
		});

		// A close ends the account, so an opening of the same address after it is another account,
		// whose rent that close never held.
		it('should not credit an unwrap with the rent of an account opened after it', () => {
			expect(
				fee([
					{
						kind: 'unwrap',
						account: mockAtaAddress,
						returned: RENT + 5n,
						counterparty: WALLET
					},
					create()
				])
			).toBe(RENT);
		});

		it('should net nothing for an unwrap of an account it did not open', () => {
			expect(
				fee([
					{
						kind: 'unwrap',
						account: mockAtaAddress,
						returned: 5_000_000_000n,
						counterparty: WALLET
					}
				])
			).toBe(ZERO);
		});

		it('should read the accounts a route opened under it', () => {
			expect(
				fee([{ kind: 'route', children: [create(), { ...close(), counterparty: WALLET }] }])
			).toBe(ZERO);
		});

		// Lamports held on top of the reserve come back with the close, but as a balance returning,
		// not as a refund of what opening an account cost.
		it('should credit no more than the reserve of an account it closes', () => {
			expect(
				fee([
					create(),
					{ kind: 'createTokenAccount', account: mockAtaAddress2, rent: RENT },
					{
						kind: 'closeTokenAccount',
						account: mockAtaAddress3,
						returned: RENT * 2n,
						reserve: RENT,
						counterparty: WALLET
					}
				])
			).toBe(RENT);
		});

		// Handing the user an account that was never theirs refunds nothing this figure charged.
		it('should not credit a close of an account the user never owned', () => {
			expect(fee([create(), { ...close(), counterparty: WALLET, ownAccount: false }])).toBe(RENT);
		});

		it('should charge nothing for a transaction that touches no account', () => {
			expect(fee([])).toBe(ZERO);
		});
	});

	describe('formatSolTransactionSummary', () => {
		const format = (summary: SolTransactionSummary): string =>
			formatSolTransactionSummary({
				summary,
				i18n: en,
				symbolOf: (tokenAddress) => tokenAddress ?? 'SOL',
				amountOf: ({ delta }) => `${delta < ZERO ? -delta : delta}`
			});

		// The figure is in the amount column beside it, and saying it twice reads as two movements.
		it('should say a send and a receive as a word', () => {
			expect(format({ kind: 'send', spent: { delta: -1n } })).toBe(en.send.text.send);
			expect(format({ kind: 'receive', received: { delta: 1n } })).toBe(en.receive.text.receive);
		});

		// In a day of swaps the pair is the only thing telling one row from another. The figures
		// stay out: the amount column beside the sentence carries them.
		it('should say a swap as its pair, without the figures', () => {
			expect(
				format({
					kind: 'swap',
					spent: { delta: -5n, tokenAddress: 'USDC' },
					received: { delta: 7n, tokenAddress: 'RAY' }
				})
			).toBe('Swap USDC to RAY');
		});

		// The asset never left, so the amount column shows zero and the sentence is the only place
		// the figure that moved can appear.
		it('should say a self-transfer with its amount', () => {
			expect(format({ kind: 'self', spent: { delta: -3n, tokenAddress: 'USDC' } })).toBe(
				'Self-transfer 3 USDC'
			);
		});

		it('should fall back to a word for a transaction it cannot reduce', () => {
			expect(format({ kind: 'other' })).toBe(en.transaction.text.kind_other);
		});
	});

	describe('formatSolCkSolConversion', () => {
		const minterAddress = mockSolAddress;
		const depositAddress = mockSolAddress2;

		const payout: SolTransactionSummary = {
			kind: 'receive',
			received: { delta: 1_000_000n },
			counterparty: minterAddress
		};

		const deposit: SolTransactionSummary = {
			kind: 'send',
			spent: { delta: -20_000_000n },
			counterparty: depositAddress
		};

		const format = (summary: SolTransactionSummary) =>
			formatSolCkSolConversion({
				summary,
				networkId: SOLANA_MAINNET_NETWORK_ID,
				minterAddress,
				depositAddress,
				i18n: en
			});

		it('should name SOL from the minter a conversion from ckSOL', () => {
			expect(format(payout)).toBe('Converted from ckSOL');
		});

		it('should name SOL sent to the deposit address a conversion to ckSOL', () => {
			expect(format(deposit)).toBe('Converted to ckSOL');
		});

		it('should leave a token other than SOL to its own sentence', () => {
			expect(
				format({ ...payout, received: { delta: 1n, tokenAddress: mockSplAddress } })
			).toBeUndefined();
			expect(
				format({ ...deposit, spent: { delta: -1n, tokenAddress: mockSplAddress } })
			).toBeUndefined();
		});

		it('should leave SOL from or to any other address to its own sentence', () => {
			expect(format({ ...payout, counterparty: mockSolAddress3 })).toBeUndefined();
			expect(format({ ...deposit, counterparty: mockSolAddress3 })).toBeUndefined();
		});

		// Only a payout arrives from the minter and only a deposit leaves for the deposit address.
		it('should not read a send to the minter or a receive from the deposit address', () => {
			expect(format({ ...deposit, counterparty: minterAddress })).toBeUndefined();
			expect(format({ ...payout, counterparty: depositAddress })).toBeUndefined();
		});

		it('should leave a transaction without a counterparty to its own sentence', () => {
			expect(format({ kind: 'receive', received: { delta: 1n } })).toBeUndefined();
		});

		it('should leave a swap or a self-transfer to its own sentence', () => {
			expect(format({ ...payout, kind: 'swap', spent: { delta: -1n } })).toBeUndefined();
			expect(format({ ...deposit, kind: 'self' })).toBeUndefined();
		});

		it('should leave another cluster, or none, to its own sentence', () => {
			for (const networkId of [SOLANA_DEVNET_NETWORK_ID, undefined]) {
				for (const summary of [payout, deposit]) {
					expect(
						formatSolCkSolConversion({
							summary,
							networkId,
							minterAddress,
							depositAddress,
							i18n: en
						})
					).toBeUndefined();
				}
			}
		});

		it('should say nothing while the addresses are not loaded', () => {
			expect(
				formatSolCkSolConversion({
					summary: payout,
					networkId: SOLANA_MAINNET_NETWORK_ID,
					i18n: en
				})
			).toBeUndefined();
			expect(
				formatSolCkSolConversion({
					summary: deposit,
					networkId: SOLANA_MAINNET_NETWORK_ID,
					i18n: en
				})
			).toBeUndefined();
		});
	});

	describe('formatSolInstructionSummary', () => {
		const format = (
			instruction: SolInstructionSummary
		): { text: string; detail?: string; trailing?: string } =>
			formatSolInstructionSummary({
				instruction,
				i18n: en,
				symbolOf: (tokenAddress) => (tokenAddress === WSOL_TOKEN.address ? 'WSOL' : 'BONK'),
				decimalsOf: () => SOLANA_DEFAULT_DECIMALS,
				userAddress: mockSolAddress
			});

		const detailOf = (instruction: SolInstructionSummary): string | undefined =>
			format(instruction).detail;

		const textOf = (instruction: SolInstructionSummary): string => format(instruction).text;

		describe('approve', () => {
			const approval: SolInstructionSummary = {
				kind: 'approve',
				amount: 5_000_000n,
				decimals: 6,
				tokenAddress: mockSplAddress,
				counterparty: mockSolAddress2,
				account: mockAtaAddress
			};

			it('should state how much the spender may spend', () => {
				expect(textOf(approval)).toBe(
					replacePlaceholders(en.transaction.text.instruction_approve_amount, {
						$amount: '5',
						$symbol: 'BONK'
					})
				);
			});

			it('should state the largest token amount as any amount', () => {
				expect(textOf({ ...approval, amount: SPL_TOKEN_MAX_AMOUNT })).toBe(
					replacePlaceholders(en.transaction.text.instruction_approve_unlimited, {
						$symbol: 'BONK'
					})
				);
			});

			// Without the mint the symbol would fall back to SOL, which names the wrong token.
			it('should name the spender alone when the mint was not read', () => {
				const { tokenAddress: _, ...withoutMint } = approval;

				expect(textOf(withoutMint)).toBe(en.transaction.text.instruction_approve);
			});

			it('should name the spender alone when the amount was not read', () => {
				const { amount: _, ...withoutAmount } = approval;

				expect(textOf(withoutAmount)).toBe(en.transaction.text.instruction_approve);
			});

			describe('an unchecked approval, which states no decimals', () => {
				const { decimals: _, ...unchecked } = approval;

				const textWith = (decimalsOf: () => number | undefined): string =>
					formatSolInstructionSummary({
						instruction: unchecked,
						i18n: en,
						symbolOf: () => 'BONK',
						decimalsOf,
						userAddress: mockSolAddress
					}).text;

				// Read as a token with no decimals, 5 BONK would be stated as 5,000,000.
				it('should name the spender alone when nothing gives the decimals', () => {
					expect(textWith(() => undefined)).toBe(en.transaction.text.instruction_approve);
				});

				it('should state the amount of a token with no decimals', () => {
					expect(textWith(() => 0)).toBe(
						replacePlaceholders(en.transaction.text.instruction_approve_amount, {
							$amount: '5000000',
							$symbol: 'BONK'
						})
					);
				});

				it('should state the amount in the decimals the wallet knows', () => {
					expect(textWith(() => 6)).toBe(
						replacePlaceholders(en.transaction.text.instruction_approve_amount, {
							$amount: '5',
							$symbol: 'BONK'
						})
					);
				});

				it('should state the largest token amount as any amount without the decimals', () => {
					expect(
						formatSolInstructionSummary({
							instruction: { ...unchecked, amount: SPL_TOKEN_MAX_AMOUNT },
							i18n: en,
							symbolOf: () => 'BONK',
							decimalsOf: () => undefined,
							userAddress: mockSolAddress
						}).text
					).toBe(
						replacePlaceholders(en.transaction.text.instruction_approve_unlimited, {
							$symbol: 'BONK'
						})
					);
				});
			});
		});

		// Without decimals the figure is in the token's base units, and the line says so rather than
		// stating it as an amount of the token.
		describe('an amount nothing gives the decimals of', () => {
			// Answers as the list does: a mint the wallet does not list has no decimals unless the line
			// states them.
			const textOf = (instruction: SolInstructionSummary): string =>
				formatSolInstructionSummary({
					instruction,
					i18n: en,
					symbolOf: (tokenAddress) => (isNullish(tokenAddress) ? 'SOL' : 'BONK'),
					decimalsOf: (tokenAddress) =>
						isNullish(tokenAddress) ? SOLANA_DEFAULT_DECIMALS : undefined,
					userAddress: mockSolAddress
				}).text;

			const inTokenUnits = (template: string): string =>
				replacePlaceholders(template, {
					$amount: '1000000000',
					$symbol: en.wallet_connect.text.token_units
				});

			// The mint is known, so the line still names it after the unit.
			const inTokenUnitsOfBonk = (template: string): string =>
				replacePlaceholders(template, {
					$amount: '1000000000',
					$symbol: `${en.wallet_connect.text.token_units} · BONK`
				});

			const unread: SolInstructionSummary = {
				kind: 'send',
				amount: 1_000_000_000n,
				counterparty: mockSolAddress2,
				own: false,
				mintUnread: true
			};

			it('should state a transfer whose mint nobody read in token units', () => {
				expect(textOf(unread)).toBe(inTokenUnits(en.transaction.text.instruction_send));
				expect(textOf({ ...unread, kind: 'receive' })).toBe(
					inTokenUnits(en.transaction.text.instruction_receive)
				);
			});

			it('should state a transfer of a token without known decimals in token units of it', () => {
				const { mintUnread: _, ...unlisted } = { ...unread, tokenAddress: mockSplAddress };

				expect(textOf(unlisted)).toBe(inTokenUnitsOfBonk(en.transaction.text.instruction_send));
			});

			it.each([
				{ kind: 'burn' as const, template: en.transaction.text.instruction_burn },
				{ kind: 'mint' as const, template: en.transaction.text.instruction_mint }
			])(
				'should state a $kind of a token without known decimals in token units of it',
				({ kind, template }) => {
					expect(
						textOf({
							kind,
							amount: 1_000_000_000n,
							tokenAddress: mockSplAddress,
							account: mockAtaAddress
						})
					).toBe(inTokenUnitsOfBonk(template));
				}
			);

			it('should still scale a SOL transfer', () => {
				const { mintUnread: _, ...sol } = unread;

				expect(textOf(sol)).toBe(
					replacePlaceholders(en.transaction.text.instruction_send, {
						$amount: '1',
						$symbol: 'SOL'
					})
				);
			});
		});

		// The notice about programs OISY cannot read names a pool by itself; the leg the pool made has
		// to name it the same way, or nothing on the screen matches it.
		it('should say which pool a leg of a route goes through', () => {
			const leg: SolInstructionSummary = {
				kind: 'send',
				amount: 1_000_000_000n,
				counterparty: mockSolAddress2,
				via: mockSolAddress3,
				viaName: 'fusionamm'
			};

			expect(format(leg).trailing).toBe('via fusionamm');
			expect(format({ ...leg, kind: 'receive' }).trailing).toBe('via fusionamm');
		});

		it('should name that pool by its address when it publishes no name', () => {
			expect(
				format({
					kind: 'receive',
					amount: 1_000_000_000n,
					counterparty: mockSolAddress2,
					via: mockSolAddress3
				}).trailing
			).toBe(`via ${shortenWithMiddleEllipsis({ text: mockSolAddress3 })}`);
		});

		// An unwrap of everything an account wraps still says what leaves it, and for whom, when
		// nobody read how much that is. It leaves the account open, which the close's label does not.
		it('should state an unwrap of everything nobody read the amount of on either side', () => {
			const unwrap: SolInstructionSummary = {
				kind: 'send',
				tokenAddress: WSOL_TOKEN.address,
				decimals: WSOL_TOKEN.decimals,
				counterparty: mockSolAddress2,
				own: false,
				unwrapsAll: true
			};

			expect(textOf(unwrap)).toBe(
				replacePlaceholders(en.transaction.text.instruction_unwrap_all_to, { $symbol: 'WSOL' })
			);
			expect(
				textOf({
					...unwrap,
					kind: 'receive',
					counterparty: mockSolAddress3,
					unwrapsToWallet: true
				})
			).toBe(
				replacePlaceholders(en.transaction.text.instruction_unwrap_all_from, { $symbol: 'WSOL' })
			);
		});

		// No instruction states how much excess a token account pays the wallet, but the line still says
		// that SOL arrives, and from which account.
		it('should state excess lamports paid to the wallet by an amount nobody read', () => {
			expect(
				textOf({
					kind: 'receive',
					withdrawsExcess: true,
					counterparty: mockSolAddress3,
					own: false
				})
			).toBe(en.transaction.text.instruction_receive_excess_from);
		});

		// The opening line names the token, and the closing one did not: "Close token account" left
		// the user to work out which of their accounts a transaction was closing.
		it('should name the token a close is closing', () => {
			expect(textOf({ kind: 'closeTokenAccount', tokenAddress: mockSplAddress })).toBe(
				'Close token account for BONK'
			);
		});

		// `symbolOf` answers an unknown mint with the native symbol, which would name a token
		// account after SOL.
		it('should leave the token out of a close when nobody read the mint', () => {
			expect(textOf({ kind: 'closeTokenAccount' })).toBe(
				en.transaction.text.instruction_close_account
			);
		});

		// "Unwrap SOL" said nothing about the account being closed, and asserted an unwrapping
		// whether or not there was anything inside to unwrap.
		it('should say a wrapped SOL account holding something is unwrapped and closed', () => {
			expect(
				textOf({ kind: 'unwrap', tokenAddress: WSOL_TOKEN.address, wrapped: 10_000_000_000n })
			).toBe('Unwrap and close token account for WSOL');
		});

		it('should say a wrapped SOL account holding nothing is only closed', () => {
			expect(textOf({ kind: 'unwrap', tokenAddress: WSOL_TOKEN.address, wrapped: ZERO })).toBe(
				'Close token account for WSOL'
			);
		});

		// An amount nobody read leaves it as an unwrap, which is the reading that does not
		// understate what the close hands over.
		it('should call it an unwrap when the balance was not read', () => {
			expect(textOf({ kind: 'unwrap', tokenAddress: WSOL_TOKEN.address })).toBe(
				'Unwrap and close token account for WSOL'
			);
		});

		// Closing hands back the account's whole lamport balance. For a wrapped SOL account that is
		// the rent plus the SOL that was wrapped, so calling it rent understates it by the wrapping.
		it('should say what a close hands back when the amount is known', () => {
			expect(detailOf({ kind: 'closeTokenAccount', returned: 5_002_039_280n })).toBe(
				'5.00203928 SOL returned to your wallet'
			);
		});

		// Saying "rent" understated it: a wrapped SOL account hands over whatever was wrapped too,
		// and with no amount read there is no telling which kind of account it was.
		it('should name the SOL balance when the amount is not known', () => {
			expect(detailOf({ kind: 'closeTokenAccount' })).toBe(
				en.transaction.text.instruction_balance_returned
			);
		});

		it('should say the same of an unwrap, which is a close', () => {
			expect(detailOf({ kind: 'unwrap', returned: 2_039_280n })).toBe(
				'0.00203928 SOL returned to your wallet'
			);
		});

		// The balance goes where the close names it. Saying it came back, when it did not, states
		// the one thing about a close that matters wrongly.
		it('should not say a close came back when it named somebody else', () => {
			expect(
				detailOf({
					kind: 'closeTokenAccount',
					returned: 5_002_039_280n,
					counterparty: mockSolAddress2
				})
			).toBe('5.00203928 SOL to');
		});

		it('should say so of an unwrap that named somebody else too', () => {
			expect(
				detailOf({ kind: 'unwrap', returned: 2_039_280n, counterparty: mockSolAddress2 })
			).toBe('0.00203928 SOL to');
		});

		// An account of the user's own is not the wallet, and the cost figure does not credit one
		// either: the lamports end up under that account's rent reserve rather than in a balance.
		it('should not say a close came back when it named another account of the user', () => {
			expect(
				detailOf({
					kind: 'closeTokenAccount',
					returned: 2_039_280n,
					counterparty: mockAtaAddress2,
					own: true
				})
			).toBe('0.00203928 SOL to');
		});

		it('should name the destination when the amount is not known either', () => {
			expect(detailOf({ kind: 'closeTokenAccount', counterparty: mockSolAddress2 })).toBe(
				en.transaction.text.instruction_balance_returned_to
			);
		});

		// A close of an account that was never the user's reaches the list only because it pays
		// their wallet. What arrives is money they did not have, and "returned" would claim they
		// had paid it.
		it('should say a close of an account the user does not own was sent, not returned', () => {
			expect(
				detailOf({
					kind: 'closeTokenAccount',
					returned: 2_039_280n,
					counterparty: mockSolAddress,
					ownAccount: false
				})
			).toBe('0.00203928 SOL sent to your wallet');
		});

		it('should say the same with no amount read', () => {
			expect(
				detailOf({
					kind: 'closeTokenAccount',
					counterparty: mockSolAddress,
					ownAccount: false
				})
			).toBe(en.transaction.text.instruction_balance_sent);
		});

		it('should still say it came back when the close named the wallet', () => {
			expect(
				detailOf({
					kind: 'closeTokenAccount',
					returned: 2_039_280n,
					counterparty: mockSolAddress
				})
			).toBe('0.00203928 SOL returned to your wallet');
		});

		// The program the account is opened for is rendered after the line.
		it('should state the rent an account opened for an application costs', () => {
			expect(
				format({
					kind: 'createAccount',
					account: mockSolAddress2,
					program: mockSolAddress3,
					rent: 41_899_840n
				})
			).toStrictEqual({ text: 'Create app account for', trailing: 'rent 0.04189984 SOL' });
		});

		it('should say what closing an application’s account sends to the wallet', () => {
			expect(
				format({
					kind: 'closeAccount',
					account: mockSolAddress2,
					program: mockSolAddress3,
					returned: 41_899_840n
				})
			).toStrictEqual({
				text: 'Close app account for',
				trailing: '0.04189984 SOL sent to your wallet'
			});
		});

		describe('the heading over the lines of an instruction it cannot read', () => {
			const send: SolInstructionSummary = {
				kind: 'send',
				amount: 1_000_000n,
				tokenAddress: mockSplAddress,
				counterparty: mockSolAddress2
			};
			const receive: SolInstructionSummary = { ...send, kind: 'receive' };

			it('should call legs going both ways a swap route', () => {
				expect(textOf({ kind: 'route', program: mockSolAddress3, children: [send, receive] })).toBe(
					en.transaction.text.instruction_route
				);
			});

			// A program can run its legs in a token batch, whose lines hang under a heading of their
			// own beneath its instruction.
			it('should call legs going both ways inside a token batch a swap route', () => {
				expect(
					textOf({
						kind: 'route',
						program: mockSolAddress3,
						children: [{ kind: 'batch', program: mockSolAddress2, children: [send, receive] }]
					})
				).toBe(en.transaction.text.instruction_route);
			});

			// Something leaving and nothing arriving is what a deposit looks like too.
			it('should not call legs that all leave a swap', () => {
				expect(textOf({ kind: 'route', program: mockSolAddress3, children: [send, send] })).toBe(
					en.transaction.text.instruction_unknown_via
				);
			});

			it('should not call legs that all arrive a swap', () => {
				expect(
					textOf({ kind: 'route', program: mockSolAddress3, children: [receive, receive] })
				).toBe(en.transaction.text.instruction_unknown_via);
			});

			it('should not call an account opening a swap', () => {
				expect(
					textOf({
						kind: 'route',
						program: mockSolAddress3,
						children: [{ kind: 'createAccount', program: mockSolAddress3, rent: 41_899_840n }]
					})
				).toBe(en.transaction.text.instruction_unknown_via);
			});

			it('should say so without a program when none is known', () => {
				expect(textOf({ kind: 'route', children: [send, send] })).toBe(
					en.transaction.text.instruction_unknown
				);
			});

			// A batch is named for what it is, whatever its lines do: it is the token program
			// running several of its own instructions, not a trade routed through a venue.
			it('should call the heading over the lines of a token batch a batch', () => {
				expect(textOf({ kind: 'batch', program: mockSolAddress3, children: [send, receive] })).toBe(
					en.transaction.text.instruction_batch_via
				);
			});
		});
	});
});
