import { ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import { SOLANA_MAINNET_NETWORK_ID } from '$env/networks/networks.sol.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import {
	TRACK_COUNT_WC_SOL_SEND_ERROR,
	TRACK_COUNT_WC_SOL_SEND_SUCCESS
} from '$lib/constants/analytics.constants';
import { UNEXPECTED_ERROR } from '$lib/constants/wallet-connect.constants';
import { ProgressStepsSendSol, ProgressStepsSign } from '$lib/enums/progress-steps';
import { trackEvent } from '$lib/services/analytics.services';
import * as toastsStore from '$lib/stores/toasts.store';
import type { WalletConnectListener } from '$lib/types/wallet-connect';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import {
	estimatePriorityFee,
	getAccountInfo,
	getMultipleAccountsInfo,
	getMultipleAccountsInfoWithContext,
	getSolCreateAccountFee,
	getSplTokenMetadata
} from '$sol/api/solana.api';
import {
	SOLANA_SIMULATION_MAX_ACCOUNTS,
	SOLANA_SIMULATION_TIMEOUT_MILLISECONDS,
	SPL_TOKEN_MAX_AMOUNT,
	STAKE_PROGRAM_ADDRESS,
	TOKEN_2022_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import {
	SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
	SESSION_REQUEST_SOL_SIGN_MESSAGE,
	SESSION_REQUEST_SOL_SIGN_TRANSACTION
} from '$sol/constants/wallet-connect.constants';
import { solanaHttpRpc } from '$sol/providers/sol-rpc.providers';
import * as solSendServices from '$sol/services/sol-send.services';
import { sendSignedTransaction } from '$sol/services/sol-send.services';
import * as solSignServices from '$sol/services/sol-sign.services';
import { signTransaction as executeSign } from '$sol/services/sol-sign.services';
import { simulateSolTransaction } from '$sol/services/sol-simulation.services';
import { loadSplScaledUiAmounts } from '$sol/services/spl-scaled-ui-amount.services';
import { decode, decodeMessage, sign, signMessage } from '$sol/services/wallet-connect.services';
import { solProgramNameStore } from '$sol/stores/sol-program-name.store';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolTransactionMessage } from '$sol/types/sol-send';
import type { SolSimulationPreview, SolSimulationTokenDelta } from '$sol/types/sol-simulation';
import type { MappedSolTransaction, SolTransferParties } from '$sol/types/sol-transaction';
import type { CompilableTransactionMessage } from '$sol/types/sol-transaction-message';
import type { SplScaledUiAmountConfig } from '$sol/types/spl';
import * as solInstructionSummaryUtils from '$sol/utils/sol-instruction-summary.utils';
import * as solSignUtils from '$sol/utils/sol-sign.utils';
import { signTransaction } from '$sol/utils/sol-sign.utils';
import { selectSolSimulationAddresses } from '$sol/utils/sol-simulation.utils';
import * as solTransactionsUtils from '$sol/utils/sol-transactions.utils';
import {
	countSolRequiredSignatures,
	decodeTransactionMessage,
	mapSolTransactionMessage,
	parseSolBase64TransactionMessage
} from '$sol/utils/sol-transactions.utils';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockParsedMintAccount } from '$tests/mocks/sol-rpc.mock';
import { mockSolSignature } from '$tests/mocks/sol-signatures.mock';
import {
	createMockSolCompiledTransactionMessageBytes,
	mockSolAdvanceNonceLayouts,
	mockSolParsedTransactionMessage,
	mockSolSignedTransaction
} from '$tests/mocks/sol-transactions.mock';
import {
	mockAtaAddress,
	mockAtaAddress2,
	mockAtaAddress3,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import type { WalletKitTypes } from '@reown/walletkit';
import {
	getCreateAccountInstruction,
	getCreateAccountWithSeedInstruction,
	getTransferSolInstruction
} from '@solana-program/system';
import {
	getApproveCheckedInstruction,
	getApproveInstruction,
	getCloseAccountInstruction,
	getCreateAssociatedTokenIdempotentInstruction,
	getInitializeAccount3Instruction,
	getTransferInstruction
} from '@solana-program/token';
import type { SignatureBytes } from '@solana/keys';
import {
	AccountRole,
	address,
	appendTransactionMessageInstructions,
	blockhash,
	createNoopSigner,
	createTransactionMessage,
	getAddressDecoder,
	getBase58Decoder,
	getBase58Encoder,
	isTransactionMessageWithBlockhashLifetime,
	lamports,
	pipe,
	setTransactionMessageFeePayer,
	setTransactionMessageLifetimeUsingBlockhash,
	setTransactionMessageLifetimeUsingDurableNonce,
	type Instruction,
	type Nonce,
	type Rpc,
	type SolanaRpcApi
} from '@solana/kit';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

vi.mock(import('@solana/kit'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		isTransactionMessageWithBlockhashLifetime:
			vi.fn() as unknown as typeof isTransactionMessageWithBlockhashLifetime
	};
});

vi.mock(import('$sol/utils/sol-transactions.utils'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		mapSolTransactionMessage: vi.fn()
	};
});

vi.mock('$sol/providers/sol-rpc.providers', () => ({
	solanaHttpRpc: vi.fn(),
	solanaWebSocketRpc: vi.fn()
}));

vi.mock('$sol/api/solana.api', () => ({
	getAccountInfo: vi.fn(),
	estimatePriorityFee: vi.fn(),
	getMultipleAccountsInfo: vi.fn(),
	getMultipleAccountsInfoWithContext: vi.fn(),
	getSolCreateAccountFee: vi.fn(),
	getSplTokenMetadata: vi.fn(),
	simulateTransactionAccounts: vi.fn()
}));

vi.mock('$lib/services/analytics.services', () => ({
	trackEvent: vi.fn()
}));

vi.mock('$sol/services/sol-simulation.services', () => ({
	simulateSolTransaction: vi.fn()
}));

describe('wallet-connect.services', () => {
	const mockParsedTransaction = {
		mock: 'mockParsedTransaction',
		feePayer: { address: mockSolAddress },
		instructions: []
	};
	const mockMappedTransaction: MappedSolTransaction = {
		amount: 123n,
		destination: mockAtaAddress
	};
	const mockTransactionMessage = { mock: 'mockTransactionMessage' };
	// What mainnet charged a token account to exist on 2026-10-06.
	const mockRentExemptMinimum = lamports(1_488_440n);

	// Without a simulation the lists come from the message's own instructions and say so. The mock
	// message states none, so both are empty and the partial marker is the whole answer.
	const emptyPartialParties: SolTransferParties = {
		sources: [],
		destinations: [],
		partial: true
	};

	const mockSignature = mockSolSignature();
	const mockSignatureBytes: SignatureBytes = getBase58Encoder().encode(
		mockSignature
	) as SignatureBytes;

	const mockRpc = {
		sendTransaction: vi.fn(() => ({
			send: vi.fn(() => Promise.resolve({}))
		})),
		simulateTransaction: vi.fn(() => ({
			send: vi.fn(() => Promise.resolve({ value: {} }))
		}))
	} as unknown as Rpc<SolanaRpcApi>;

	let spyToastsShow: MockInstance;
	let spyToastsError: MockInstance;

	beforeEach(() => {
		vi.clearAllMocks();

		// The mints read are kept for the session, so each test reads its own again.
		splScaledUiAmountStore.reset();

		vi.mocked(solanaHttpRpc).mockReturnValue(mockRpc);

		vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
			mockParsedTransaction as unknown as CompilableTransactionMessage
		);
		vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(
			() => mockMappedTransaction
		);
		vi.spyOn(solTransactionsUtils, 'decodeTransactionMessage').mockImplementation(
			() => mockSolSignedTransaction
		);
		vi.spyOn(solTransactionsUtils, 'countSolRequiredSignatures').mockReturnValue(1);

		vi.mocked(getAccountInfo).mockResolvedValue({
			value: null
		} as unknown as Awaited<ReturnType<typeof getAccountInfo>>);

		vi.mocked(getMultipleAccountsInfo).mockResolvedValue([null]);

		vi.mocked(getSolCreateAccountFee).mockResolvedValue(mockRentExemptMinimum);

		vi.mocked(isTransactionMessageWithBlockhashLifetime).mockReturnValue(true);

		vi.spyOn(solSendServices, 'setLifetimeAndFeePayerToTransaction').mockResolvedValue(
			mockTransactionMessage as unknown as SolTransactionMessage
		);

		vi.spyOn(solSignServices, 'signTransaction').mockResolvedValue({
			signedTransaction: mockSolSignedTransaction,
			signature: mockSignature
		});

		vi.spyOn(solSendServices, 'sendSignedTransaction').mockImplementation(vi.fn());

		vi.spyOn(solSignUtils, 'signTransaction').mockResolvedValue({
			[mockSolAddress]: mockSignatureBytes
		});

		spyToastsShow = vi.spyOn(toastsStore, 'toastsShow');
		spyToastsError = vi.spyOn(toastsStore, 'toastsError');
	});

	describe('decode', () => {
		it('should throw an error if the networkId is invalid', async () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = ICP_NETWORK_ID;

			await expect(
				decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress })
			).rejects.toThrow(`No Solana network for network ${networkId.description}`);
		});

		it('should parse and map a transaction successfully for a valid network', async () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			const result = await decode({
				base64EncodedTransactionMessage,
				networkId,
				address: mockSolAddress
			});

			expect(parseSolBase64TransactionMessage).toHaveBeenCalledWith({
				transactionMessage: base64EncodedTransactionMessage,
				rpc: expect.anything()
			});
			expect(mapSolTransactionMessage).toHaveBeenCalledWith({
				transactionMessage: mockParsedTransaction,
				userAddress: mockSolAddress,
				rentExemptMinimum: mockRentExemptMinimum
			});
			expect(result).toEqual({
				...mockMappedTransaction,
				requiredSignatures: 1,
				rentExemptMinimum: mockRentExemptMinimum,
				parties: emptyPartialParties
			});
		});

		// The base fee is charged per signature, and a dApp that co-signs its own request makes two.
		it('should state how many signatures the message requires', async () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';

			vi.spyOn(solTransactionsUtils, 'countSolRequiredSignatures').mockReturnValue(2);

			const result = await decode({
				base64EncodedTransactionMessage,
				networkId: SOLANA_MAINNET_NETWORK_ID,
				address: mockSolAddress
			});

			expect(countSolRequiredSignatures).toHaveBeenCalledExactlyOnceWith(
				base64EncodedTransactionMessage
			);
			expect(result).toEqual(expect.objectContaining({ requiredSignatures: 2 }));
		});

		it('should recover the SPL mint from the token account when the mapper did not surface it', async () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
				amount: 123n,
				source: mockAtaAddress,
				destination: mockSolAddress2
			});

			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				{ data: { parsed: { info: { mint: mockSplAddress } } } }
			] as unknown as Awaited<ReturnType<typeof getMultipleAccountsInfo>>);

			const result = await decode({
				base64EncodedTransactionMessage,
				networkId,
				address: mockSolAddress
			});

			expect(getMultipleAccountsInfo).toHaveBeenCalledWith(
				expect.objectContaining({ addresses: [mockAtaAddress] })
			);
			expect(result).toEqual({
				amount: 123n,
				source: mockAtaAddress,
				destination: mockSolAddress2,
				tokenAddress: mockSplAddress,
				requiredSignatures: 1,
				rentExemptMinimum: mockRentExemptMinimum,
				parties: emptyPartialParties
			});
		});

		it('should not recover a tokenAddress for a native SOL transfer to a token account', async () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			// Native SOL transfer: the source is the sender wallet (a non-parsed system
			// account), while the destination happens to be a token account (which would
			// carry a `mint`). Only the source must be consulted.
			vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
				amount: 5n,
				source: mockSolAddress,
				destination: mockAtaAddress
			});

			vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
				{ data: ['', 'base64'] }
			] as unknown as Awaited<ReturnType<typeof getMultipleAccountsInfo>>);

			const result = await decode({
				base64EncodedTransactionMessage,
				networkId,
				address: mockSolAddress
			});

			expect(getMultipleAccountsInfo).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ addresses: [mockSolAddress] })
			);
			expect(result).toEqual({
				amount: 5n,
				source: mockSolAddress,
				destination: mockAtaAddress,
				requiredSignatures: 1,
				rentExemptMinimum: mockRentExemptMinimum,
				parties: emptyPartialParties
			});
		});

		it('should fall back to native SOL when the token account lookup throws', async () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
				amount: 7n,
				source: mockAtaAddress,
				destination: mockSolAddress2
			});

			vi.mocked(getMultipleAccountsInfo).mockRejectedValue(new Error('RPC down'));

			const result = await decode({
				base64EncodedTransactionMessage,
				networkId,
				address: mockSolAddress
			});

			expect(result).toEqual({
				amount: 7n,
				source: mockAtaAddress,
				destination: mockSolAddress2,
				requiredSignatures: 1,
				rentExemptMinimum: mockRentExemptMinimum,
				parties: emptyPartialParties
			});
		});

		// A send goes out with the wallet as its fee payer, which a message naming another payer was
		// not reviewed with. The review refuses to send such a message, so the decode says which
		// messages those are.
		// A message with a durable nonce stays valid until the nonce moves on, which the review asks the
		// user about.
		describe('the lifetime', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			it('should say when the message has a durable nonce', async () => {
				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
					setTransactionMessageLifetimeUsingDurableNonce(
						{
							nonce: 'GfnhkAa2fCpm2tqJpEfkaZHBkqbzvVA3RjaqEkkNnUQb' as Nonce,
							nonceAccountAddress: address(mockSolAddress2),
							nonceAuthorityAddress: address(mockSolAddress3)
						},
						mockSolParsedTransactionMessage
					)
				);

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result.durableNonce).toBeTruthy();
			});

			// The network keeps such a message valid in these layouts of its first instruction too,
			// though the library decompiles them with a blockhash lifetime.
			it.each(mockSolAdvanceNonceLayouts.slice(1))(
				'should say so when the nonce instruction comes $layout',
				async ({ instruction }) => {
					vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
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
									[
										instruction,
										getTransferSolInstruction({
											source: createNoopSigner(address(mockSolAddress)),
											destination: address(mockSolAddress2),
											amount: 1n
										})
									],
									tx
								)
						)
					);

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result.durableNonce).toBeTruthy();
				}
			);

			it('should say nothing when the message has a recent blockhash', async () => {
				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).not.toHaveProperty('durableNonce');
			});
		});

		describe('the fee payer', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			const paidBy = (payer: string) =>
				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue({
					...mockSolParsedTransactionMessage,
					feePayer: { address: address(payer) }
				});

			it('should say when the message names another account to pay its fee', async () => {
				paidBy(mockSolAddress2);

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result.feePaidByOthers).toBeTruthy();
			});

			it('should say nothing when the wallet pays the fee', async () => {
				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).not.toHaveProperty('feePaidByOthers');
			});

			// Without the wallet's address there is nothing to compare the payer with, and signing
			// refuses the request on that ground already.
			it('should say nothing without the wallet address', async () => {
				paidBy(mockSolAddress2);

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: undefined
				});

				expect(result).not.toHaveProperty('feePaidByOthers');
			});
		});

		// Every account creation in the message is held to what the chain charges a token account to
		// exist: funded above it, a creation is a payment rather than rent, and is refused.
		describe('the rent reserve', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			afterEach(() => {
				vi.useRealTimers();
			});

			it('should hold the message to the reserve the chain charges and hand it on', async () => {
				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(getSolCreateAccountFee).toHaveBeenCalledExactlyOnceWith('mainnet');
				expect(mapSolTransactionMessage).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ rentExemptMinimum: mockRentExemptMinimum })
				);
				expect(simulateSolTransaction).toHaveBeenCalledOnce();

				const [[{ rentExemptMinimumRequest }]] = vi.mocked(simulateSolTransaction).mock.calls;

				await expect(rentExemptMinimumRequest).resolves.toBe(mockRentExemptMinimum);

				expect(result).toEqual(
					expect.objectContaining({ rentExemptMinimum: mockRentExemptMinimum })
				);
			});

			// Without it a creation for a program has no line to be held to, which the mapper refuses,
			// so the review holds the button rather than offering what signing would refuse.
			it('should decode without a reserve when the chain does not answer', async () => {
				vi.mocked(getSolCreateAccountFee).mockRejectedValueOnce(new Error('RPC down'));

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(mapSolTransactionMessage).toHaveBeenCalledExactlyOnceWith({
					transactionMessage: mockParsedTransaction,
					userAddress: mockSolAddress,
					rentExemptMinimum: undefined
				});
				expect(simulateSolTransaction).toHaveBeenCalledOnce();

				const [[{ rentExemptMinimumRequest }]] = vi.mocked(simulateSolTransaction).mock.calls;

				await expect(rentExemptMinimumRequest).resolves.toBeUndefined();

				expect(result).not.toHaveProperty('rentExemptMinimum');
			});

			// An RPC that never answers is given up on after the simulation's timeout, so it cannot leave
			// the review unapprovable.
			it('should decode without a reserve when the chain does not answer in time', async () => {
				vi.useFakeTimers();

				vi.mocked(getSolCreateAccountFee).mockReturnValueOnce(new Promise(() => undefined));

				const pending = decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS);

				const result = await pending;

				expect(mapSolTransactionMessage).toHaveBeenCalledExactlyOnceWith({
					transactionMessage: mockParsedTransaction,
					userAddress: mockSolAddress,
					rentExemptMinimum: undefined
				});
				expect(result).not.toHaveProperty('rentExemptMinimum');
			});

			// The run waits for the reserve inside its own timeout, so a stalled reserve and a stalled
			// run cost one timeout rather than two in a row.
			it('should start the simulation before the reserve arrives', async () => {
				vi.useFakeTimers();

				vi.mocked(getSolCreateAccountFee).mockReturnValueOnce(new Promise(() => undefined));

				const pending = decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				await vi.advanceTimersByTimeAsync(0);

				expect(simulateSolTransaction).toHaveBeenCalledOnce();
				expect(mapSolTransactionMessage).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(SOLANA_SIMULATION_TIMEOUT_MILLISECONDS);

				await pending;

				expect(mapSolTransactionMessage).toHaveBeenCalledOnce();
			});
		});

		describe('simulated preview', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			const mockPreview: SolSimulationPreview = {
				solDelta: -5_000n,
				tokenDeltas: [],
				controlChanges: []
			};

			const mockParties: SolTransferParties = {
				sources: [{ address: mockSolAddress, own: true }],
				destinations: [{ address: mockSolAddress2, own: false }],
				partial: false
			};

			// What the network answers for a mint without a scaled UI amount.
			const plainMint = mockParsedMintAccount();

			it('should attach the preview to the decoded review', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: mockPreview,
					parties: mockParties,
					unreadPrograms: []
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(simulateSolTransaction).toHaveBeenCalledExactlyOnceWith({
					base64EncodedTransactionMessage,
					transactionMessage: mockParsedTransaction,
					address: mockSolAddress,
					network: 'mainnet',
					rentExemptMinimumRequest: expect.any(Promise),
					consistentSnapshot: true
				});
				expect(result).toEqual(expect.objectContaining({ preview: mockPreview }));
			});

			it('should pass on that the run opens an account above its rent', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: [],
					opensAccountBeyondRent: true
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ opensAccountBeyondRent: true }));
			});

			it('should pass on that the run keeps a token batch whole', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: [],
					keepsBatchWhole: true
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ keepsBatchWhole: true }));
			});

			it('should pass on that the run makes a token call the wallet signs for a multisig', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: [],
					signsForMultisig: true
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ signsForMultisig: true }));
			});

			it('should pass on that the run pays into a token account someone else can close', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: [],
					paysAccountOthersCanClose: true
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ paysAccountOthersCanClose: true }));
			});

			it('should pass on that the run pays the wallet out of an account somebody else holds', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: [],
					paysWalletFromOthers: true
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ paysWalletFromOthers: true }));
			});

			it('should decode without a preview when the simulation yields none', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: []
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual({
					...mockMappedTransaction,
					requiredSignatures: 1,
					rentExemptMinimum: mockRentExemptMinimum,
					parties: mockParties,
					unreadPrograms: []
				});
				expect(result).not.toHaveProperty('preview');
			});

			// An allowance moves no balance, so no token delta names its mint.
			it('should read the metadata of the token an allowance names', async () => {
				splTokenMetadataStore.reset();
				vi.mocked(getSplTokenMetadata).mockResolvedValue({});
				vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValueOnce({
					slot: 1n,
					value: [plainMint]
				});
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: {
						tokenDeltas: [],
						controlChanges: [
							{
								account: mockAtaAddress,
								field: 'allowance',
								to: mockSolAddress2,
								allowance: { tokenAddress: mockSplAddress, decimals: 6, amount: 1n }
							}
						]
					},
					parties: mockParties,
					unreadPrograms: []
				});

				await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(getSplTokenMetadata).toHaveBeenCalledExactlyOnceWith({
					addresses: [mockSplAddress],
					network: 'mainnet'
				});
			});

			it('should read how the mints it shows scale their amounts, those of the operations too', async () => {
				const instructionMint = mockAtaAddress2;

				vi.mocked(getSplTokenMetadata).mockResolvedValue({});
				vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValueOnce({
					slot: 1n,
					value: [plainMint, plainMint]
				});
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: {
						tokenDeltas: [
							{ account: mockAtaAddress, tokenAddress: mockSplAddress, decimals: 6, delta: -1n }
						],
						controlChanges: []
					},
					instructions: [
						{
							kind: 'route',
							program: mockSolAddress2,
							children: [{ kind: 'send', amount: 1n, tokenAddress: instructionMint, decimals: 6 }]
						}
					],
					parties: mockParties,
					unreadPrograms: []
				});

				await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(getMultipleAccountsInfoWithContext).toHaveBeenCalledWith({
					addresses: [mockSplAddress, instructionMint],
					network: 'mainnet'
				});
			});

			// The network has no account of a mint the request creates until it runs, so the review takes
			// the run's read of it instead.
			describe('a request that creates a mint', () => {
				const createdMint = mockAtaAddress3;

				const runCreatingMint = ({
					config,
					tokenDeltas = []
				}: {
					config: SplScaledUiAmountConfig | null;
					tokenDeltas?: SolSimulationTokenDelta[];
				}) =>
					vi.mocked(simulateSolTransaction).mockResolvedValue({
						preview: {
							tokenDeltas: [
								{ account: mockAtaAddress, tokenAddress: createdMint, decimals: 6, delta: 1n },
								...tokenDeltas
							],
							controlChanges: []
						},
						instructions: [],
						createdMints: { [createdMint]: config },
						parties: mockParties,
						unreadPrograms: []
					});

				beforeEach(() => {
					vi.mocked(getSplTokenMetadata).mockResolvedValue({});
				});

				it('should review a request that creates a mint without the extension, reading no mint', async () => {
					runCreatingMint({ config: null });

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result.createdMints).toStrictEqual({ [createdMint]: null });
					expect(getMultipleAccountsInfoWithContext).not.toHaveBeenCalled();
				});

				// The request may never run, and the store keeps only what the network answered.
				it("should hand the run's read of a created mint to the review alone", async () => {
					const config = {
						multiplier: 2,
						newMultiplier: 2,
						newMultiplierEffectiveTimestamp: 0,
						decimals: 6
					};

					runCreatingMint({ config });

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result.createdMints).toStrictEqual({ [createdMint]: config });
					expect(get(splScaledUiAmountStore).mainnet?.[createdMint]).toBeUndefined();
				});

				// Rejected, the request never creates the mint, and the same address may be created later
				// with the extension.
				it('should leave a fresh read of a mint it saw created to the network', async () => {
					runCreatingMint({ config: null });

					await decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress });

					const tenfold = mockParsedMintAccount({
						scaledUiAmountConfig: {
							multiplier: '10',
							newMultiplier: '10',
							newMultiplierEffectiveTimestamp: 0
						}
					});

					vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValueOnce({
						slot: 400n,
						value: [tenfold]
					});

					await loadSplScaledUiAmounts({
						tokenAddresses: [createdMint],
						network: 'mainnet',
						maxAgeMillis: 0
					});

					expect(getMultipleAccountsInfoWithContext).toHaveBeenCalledExactlyOnceWith({
						addresses: [createdMint],
						network: 'mainnet'
					});
					expect(get(splScaledUiAmountStore).mainnet?.[createdMint]).toStrictEqual({
						multiplier: 10,
						newMultiplier: 10,
						newMultiplierEffectiveTimestamp: 0,
						decimals: 6
					});
				});

				it('should still not review when a mint that existed before cannot be read', async () => {
					vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValueOnce({
						slot: 1n,
						value: [null]
					});

					runCreatingMint({
						config: null,
						tokenDeltas: [
							{ account: mockAtaAddress2, tokenAddress: mockSplAddress, decimals: 6, delta: -1n }
						]
					});

					await expect(
						decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress })
					).rejects.toThrow(`The scaled UI amount of ${mockSplAddress} could not be read.`);

					expect(getMultipleAccountsInfoWithContext).toHaveBeenCalledExactlyOnceWith({
						addresses: [mockSplAddress],
						network: 'mainnet'
					});
				});
			});

			// No one multiplier states the amounts of a mint whose multiplier the request changes.
			describe('a request that changes a multiplier', () => {
				const rescaledMint = mockAtaAddress3;

				const runRescalingMint = ({
					tokenDeltas = [],
					instructions = []
				}: {
					tokenDeltas?: SolSimulationTokenDelta[];
					instructions?: SolInstructionSummary[];
				}) =>
					vi.mocked(simulateSolTransaction).mockResolvedValue({
						preview: { tokenDeltas, controlChanges: [] },
						instructions,
						rescaledMints: [rescaledMint],
						parties: mockParties,
						unreadPrograms: []
					});

				beforeEach(() => {
					vi.mocked(getSplTokenMetadata).mockResolvedValue({});
				});

				it('should not review a request that changes the multiplier of a mint whose balance it moves', async () => {
					runRescalingMint({
						tokenDeltas: [
							{ account: mockAtaAddress, tokenAddress: rescaledMint, decimals: 6, delta: 1n }
						]
					});

					await expect(
						decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress })
					).rejects.toThrow(
						'The request changes the scaled UI amount of a mint whose amounts it states.'
					);
				});

				it('should not review a request that changes the multiplier of a mint an operation states an amount of', async () => {
					runRescalingMint({
						instructions: [
							{
								kind: 'route',
								program: mockSolAddress2,
								children: [{ kind: 'send', amount: 1n, tokenAddress: rescaledMint, decimals: 6 }]
							}
						]
					});

					await expect(
						decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress })
					).rejects.toThrow(
						'The request changes the scaled UI amount of a mint whose amounts it states.'
					);
				});

				it('should review a request that changes the multiplier of a mint it states no amount of', async () => {
					vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValueOnce({
						slot: 1n,
						value: [plainMint, plainMint]
					});

					runRescalingMint({
						tokenDeltas: [
							{ account: mockAtaAddress, tokenAddress: mockSplAddress, decimals: 6, delta: -1n }
						],
						instructions: [
							{ kind: 'createTokenAccount', account: mockAtaAddress2, tokenAddress: rescaledMint }
						]
					});

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result.instructions).toStrictEqual([
						{ kind: 'createTokenAccount', account: mockAtaAddress2, tokenAddress: rescaledMint }
					]);
				});
			});

			it('should not review when it cannot read how the mints scale their amounts', async () => {
				vi.mocked(getSplTokenMetadata).mockResolvedValue({});
				vi.mocked(getMultipleAccountsInfoWithContext).mockRejectedValueOnce(
					new Error('RPC unavailable')
				);
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					preview: {
						tokenDeltas: [
							{ account: mockAtaAddress, tokenAddress: mockAtaAddress3, decimals: 6, delta: -1n }
						],
						controlChanges: []
					},
					parties: mockParties,
					unreadPrograms: []
				});

				await expect(
					decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress })
				).rejects.toThrow(`The scaled UI amount of ${mockAtaAddress3} could not be read.`);
			});
		});

		// The Operations tab lists what the message contains. A run reveals the calls made inside
		// other programs; without one the message's own instructions are still worth listing, and
		// the review has to say which of the two it got.
		describe('the instruction list', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			const mockParties: SolTransferParties = {
				sources: [{ address: mockSolAddress, own: true }],
				destinations: [{ address: mockSolAddress2, own: false }],
				partial: false
			};

			const simulated: SolInstructionSummary[] = [
				{ kind: 'send', amount: 1_000_000n, counterparty: mockSolAddress2 }
			];

			it('should call the list simulated when the run produced one', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					instructions: simulated,
					parties: mockParties,
					unreadPrograms: []
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(
					expect.objectContaining({ instructions: simulated, simulatedInstructions: true })
				);
			});

			// A run reports its parties whether or not it produced any instruction summaries, so
			// this is the state where only the list falls back.
			it('should read the message when the run produced no list', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: []
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).not.toHaveProperty('simulatedInstructions');
				expect(result).toEqual({
					...mockMappedTransaction,
					requiredSignatures: 1,
					rentExemptMinimum: mockRentExemptMinimum,
					parties: mockParties,
					unreadPrograms: []
				});
			});

			// Read from the message, the list states the rent of what the message opens and of what it
			// closes against the same reserve a run's list is given.
			it('should hand the reserve to the list read from the message', async () => {
				const spyMapSolInstructionSummaries = vi.spyOn(
					solInstructionSummaryUtils,
					'mapSolInstructionSummaries'
				);

				vi.mocked(simulateSolTransaction).mockResolvedValue({
					parties: mockParties,
					unreadPrograms: []
				});

				await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(spyMapSolInstructionSummaries).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ rentExemptMinimum: mockRentExemptMinimum })
				);
			});

			// An unchecked transfer names no mint, and without a run the list has only the message to
			// read. The mint the review reads off the source account is the one the transfer moves.
			describe('an unchecked transfer read from the message', () => {
				const transfer = getTransferInstruction({
					source: address(mockAtaAddress),
					destination: address(mockSolAddress3),
					authority: createNoopSigner(address(mockSolAddress)),
					amount: 1_000_000_000n
				});

				const creation = getCreateAssociatedTokenIdempotentInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					ata: address(mockAtaAddress),
					owner: address(mockSolAddress),
					mint: address(mockSplAddress)
				});

				const sent: SolInstructionSummary = {
					kind: 'send',
					amount: 1_000_000_000n,
					tokenAddress: mockSplAddress,
					counterparty: mockSolAddress3,
					own: false
				};

				// What the network answers for a mint without a scaled UI amount.
				const plainMint = mockParsedMintAccount();

				beforeEach(() => {
					vi.mocked(getMultipleAccountsInfo).mockResolvedValue([
						{ data: { parsed: { info: { mint: mockSplAddress } } } }
					] as unknown as Awaited<ReturnType<typeof getMultipleAccountsInfo>>);

					// The list names the transfer's mint, whose scaled UI amount the review reads as well.
					vi.mocked(getMultipleAccountsInfoWithContext).mockImplementation(({ addresses }) =>
						Promise.resolve({ slot: 1n, value: addresses.map(() => plainMint) })
					);
				});

				afterEach(() => {
					vi.mocked(getMultipleAccountsInfoWithContext).mockReset();
				});

				const decodeWithoutRun = async (
					instructions: Parameters<typeof appendTransactionMessageInstructions>[0]
				): Promise<SolInstructionSummary[] | undefined> => {
					const { mapSolTransactionMessage: mapper } = await vi.importActual<{
						mapSolTransactionMessage: typeof mapSolTransactionMessage;
					}>('$sol/utils/sol-transactions.utils');

					vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(mapper);

					vi.mocked(simulateSolTransaction).mockResolvedValue(undefined);

					vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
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
							(tx) => appendTransactionMessageInstructions(instructions, tx)
						)
					);

					const { instructions: lines } = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					return lines;
				};

				it('should name the token of an unchecked transfer', async () => {
					await expect(decodeWithoutRun([transfer])).resolves.toStrictEqual([sent]);
				});

				// The source as the review read it is the account before the message, which holds that
				// mint until the message closes it, whatever it opens there afterwards.
				it('should name the token of a transfer made before the message reopens its source', async () => {
					const lines = await decodeWithoutRun([
						transfer,
						getCloseAccountInstruction({
							account: address(mockAtaAddress),
							destination: address(mockSolAddress),
							owner: createNoopSigner(address(mockSolAddress))
						}),
						getInitializeAccount3Instruction({
							account: address(mockAtaAddress),
							mint: address(mockSolAddress2),
							owner: address(mockSolAddress)
						})
					]);

					expect(lines?.[0]).toStrictEqual(sent);
					expect(lines?.[1]).toEqual(
						expect.objectContaining({ kind: 'closeTokenAccount', tokenAddress: mockSplAddress })
					);
				});

				// An idempotent creation of an account that is already there does nothing on chain.
				it('should leave out an idempotent creation of the source', async () => {
					await expect(decodeWithoutRun([creation, transfer])).resolves.toStrictEqual([sent]);
				});

				// `getAccountInfo` keeps an account it found for the rest of the session, so a source read
				// through it would still be in place after a close, and its creation would do nothing.
				it('should list the creation of a source closed since a previous read', async () => {
					vi.mocked(getAccountInfo).mockResolvedValue({
						value: { data: { parsed: { info: { mint: mockSplAddress } } } }
					} as unknown as Awaited<ReturnType<typeof getAccountInfo>>);

					vi.mocked(getMultipleAccountsInfo).mockResolvedValue([null]);

					await expect(decodeWithoutRun([creation, transfer])).resolves.toEqual([
						expect.objectContaining({ kind: 'createTokenAccount', account: mockAtaAddress }),
						sent
					]);
				});
			});

			// An empty list is the run's answer that there is nothing to list. Rebuilt from the
			// message, which cannot see that an account is already there, it listed a creation the
			// run found did nothing.
			it('should pass on an empty list from the run rather than read the message', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue({
					instructions: [],
					parties: mockParties,
					unreadPrograms: []
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(
					expect.objectContaining({ instructions: [], simulatedInstructions: true })
				);
			});

			// Read from the message, a token transfer states an amount of a mint no run named.
			describe('a token line read from the message', () => {
				const tokenLine: SolInstructionSummary[] = [
					{
						kind: 'send',
						amount: 5n,
						tokenAddress: mockAtaAddress3,
						decimals: 6,
						counterparty: mockSolAddress2
					}
				];

				// What the network answers for a mint without a scaled UI amount.
				const plainMint = mockParsedMintAccount();

				let spyMapSolInstructionSummaries: MockInstance<
					typeof solInstructionSummaryUtils.mapSolInstructionSummaries
				>;

				beforeEach(() => {
					spyMapSolInstructionSummaries = vi
						.spyOn(solInstructionSummaryUtils, 'mapSolInstructionSummaries')
						.mockReturnValue(tokenLine);

					vi.mocked(simulateSolTransaction).mockResolvedValue({
						parties: mockParties,
						unreadPrograms: []
					});
				});

				afterEach(() => {
					spyMapSolInstructionSummaries.mockRestore();
				});

				it('should read the scaled UI amount of its mint', async () => {
					vi.mocked(getMultipleAccountsInfoWithContext).mockResolvedValueOnce({
						slot: 1n,
						value: [plainMint]
					});

					await decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress });

					expect(getMultipleAccountsInfoWithContext).toHaveBeenCalledWith({
						addresses: [mockAtaAddress3],
						network: 'mainnet'
					});
				});

				it('should not review when it cannot read it', async () => {
					vi.mocked(getMultipleAccountsInfoWithContext).mockRejectedValueOnce(
						new Error('RPC unavailable')
					);

					await expect(
						decode({ base64EncodedTransactionMessage, networkId, address: mockSolAddress })
					).rejects.toThrow(`The scaled UI amount of ${mockAtaAddress3} could not be read.`);
				});
			});
		});

		describe('transfer parties', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			it('should take the lists the simulation derived, whole', async () => {
				const parties: SolTransferParties = {
					sources: [{ address: mockAtaAddress, owner: mockSolAddress, own: true }],
					destinations: [{ address: mockSolAddress2, own: false }],
					partial: false
				};

				vi.mocked(simulateSolTransaction).mockResolvedValue({ parties, unreadPrograms: [] });

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ parties }));
			});

			it('should mark the lists partial when there is no simulation to build them from', async () => {
				vi.mocked(simulateSolTransaction).mockResolvedValue(undefined);

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(expect.objectContaining({ parties: emptyPartialParties }));
			});

			describe('unread programs', () => {
				const parties: SolTransferParties = { sources: [], destinations: [], partial: false };

				// Named from the store so nothing is read from the chain: the stake program publishes
				// no interface, the other one does.
				beforeEach(() => {
					solProgramNameStore.set({
						network: 'mainnet',
						names: { [STAKE_PROGRAM_ADDRESS]: '', [mockSolAddress3]: 'lending_app' }
					});
				});

				afterEach(() => {
					solProgramNameStore.reset();
				});

				it('should pass on the programs the run calls that it does not know, with their names', async () => {
					vi.mocked(simulateSolTransaction).mockResolvedValue({
						parties,
						unreadPrograms: [STAKE_PROGRAM_ADDRESS, mockSolAddress3]
					});

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result.unreadPrograms).toEqual([
						{ address: STAKE_PROGRAM_ADDRESS },
						{ address: mockSolAddress3, name: 'lending_app' }
					]);
				});

				it('should pass on none when the run calls only programs it knows', async () => {
					vi.mocked(simulateSolTransaction).mockResolvedValue({
						parties,
						unreadPrograms: []
					});

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result.unreadPrograms).toEqual([]);
				});

				it('should leave them out without a run to name them from', async () => {
					vi.mocked(simulateSolTransaction).mockResolvedValue(undefined);

					const result = await decode({
						base64EncodedTransactionMessage,
						networkId,
						address: mockSolAddress
					});

					expect(result).not.toHaveProperty('unreadPrograms');
				});
			});
		});

		describe('prioritization fee estimate', () => {
			const base64EncodedTransactionMessage = 'mockBase64Transaction';
			const networkId = SOLANA_MAINNET_NETWORK_ID;

			beforeEach(() => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					amount: 123n,
					source: mockSolAddress,
					destination: mockSolAddress2,
					prioritizationFee: 1_000_000_001n,
					computeUnitLimit: 1_400_000n
				});
			});

			it('should price the network estimate over the compute unit limit of this transaction', async () => {
				// the RPC quotes micro-lamports per compute unit, so 800_000 over 1_400_000 units is
				// 1_120_000 lamports, not 800_000
				vi.mocked(estimatePriorityFee).mockResolvedValue(800_000n);

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(estimatePriorityFee).toHaveBeenCalledExactlyOnceWith({ network: 'mainnet' });
				expect(result).toEqual(expect.objectContaining({ prioritizationFeeEstimate: 1_120_000n }));
			});

			it('should omit the estimate when the RPC fails, without failing the decode', async () => {
				vi.mocked(estimatePriorityFee).mockRejectedValue(new Error('RPC down'));

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(result).toEqual(
					expect.objectContaining({ amount: 123n, prioritizationFee: 1_000_000_001n })
				);
				expect(result).not.toHaveProperty('prioritizationFeeEstimate');
			});

			it('should not query the network when the transaction requests no prioritization', async () => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					amount: 123n,
					source: mockSolAddress,
					destination: mockSolAddress2
				});

				const result = await decode({
					base64EncodedTransactionMessage,
					networkId,
					address: mockSolAddress
				});

				expect(estimatePriorityFee).not.toHaveBeenCalled();
				expect(result).not.toHaveProperty('prioritizationFeeEstimate');
			});
		});
	});

	describe('sign', () => {
		const mockListener = {
			pair: vi.fn(),
			approveSession: vi.fn(),
			approvedNamespaces: vi.fn(),
			rejectSession: vi.fn(),
			attachHandlers: vi.fn(),
			detachHandlers: vi.fn(),
			rejectRequest: vi.fn(),
			getActiveSessions: vi.fn(),
			approveRequest: vi.fn(),
			disconnectSession: vi.fn(),
			disconnect: vi.fn()
		} as WalletConnectListener;
		const mockTransaction = { mock: 'mock-transaction' };
		const mockRequest = {
			params: {
				request: {
					method: SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
					params: { transaction: mockTransaction }
				}
			}
		} as WalletKitTypes.SessionRequest;
		const mockParams = {
			address: mockSolAddress,
			modalNext: vi.fn(),
			token: SOLANA_TOKEN,
			progress: vi.fn(),
			identity: mockIdentity,
			request: mockRequest,
			listener: mockListener,
			simulated: true,
			simulationRan: true,
			closesPayOthers: false,
			unreadProgramsAcknowledged: true,
			durableNonceAcknowledged: true,
			rentExemptMinimum: mockRentExemptMinimum,
			opensAccountBeyondRent: false,
			keepsBatchWhole: false,
			signsForMultisig: false,
			paysAccountOthersCanClose: false,
			paysWalletFromOthers: false,
			reassignsWallet: false
		};

		describe(`with method ${SESSION_REQUEST_SOL_SIGN_TRANSACTION}`, () => {
			const mockRequest = {
				params: {
					request: {
						method: SESSION_REQUEST_SOL_SIGN_TRANSACTION,
						params: { transaction: mockTransaction }
					}
				}
			} as WalletKitTypes.SessionRequest;
			const mockParams = {
				address: mockSolAddress,
				modalNext: vi.fn(),
				token: SOLANA_TOKEN,
				progress: vi.fn(),
				identity: mockIdentity,
				request: mockRequest,
				listener: mockListener,
				simulated: true,
				simulationRan: true,
				closesPayOthers: false,
				unreadProgramsAcknowledged: true,
				durableNonceAcknowledged: true,
				rentExemptMinimum: mockRentExemptMinimum,
				opensAccountBeyondRent: false,
				keepsBatchWhole: false,
				signsForMultisig: false,
				paysAccountOthersCanClose: false,
				paysWalletFromOthers: false,
				reassignsWallet: false
			};

			const expected = {
				identity: mockIdentity,
				address: mockSolAddress,
				network: 'mainnet',
				transaction: mockSolSignedTransaction
			};

			it('should show an error if the address is nullish', async () => {
				const result = await sign({ ...mockParams, address: null });

				expect(result).toEqual({ success: false });

				expect(executeSign).not.toHaveBeenCalled();

				expect(sendSignedTransaction).not.toHaveBeenCalled();

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.wallet_not_initialized }
				});
			});

			it('should return success with amount and destination when signing is successful', async () => {
				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: true });

				expect(parseSolBase64TransactionMessage).toHaveBeenCalledExactlyOnceWith({
					transactionMessage: mockTransaction,
					rpc: expect.any(Object)
				});

				expect(mapSolTransactionMessage).toHaveBeenCalledExactlyOnceWith({
					transactionMessage: mockParsedTransaction,
					userAddress: mockSolAddress,
					rentExemptMinimum: mockRentExemptMinimum
				});

				// Signing holds the message to the reserve the review was computed with rather than
				// asking the chain again.
				expect(getSolCreateAccountFee).not.toHaveBeenCalled();

				expect(decodeTransactionMessage).toHaveBeenCalledExactlyOnceWith(mockTransaction);

				expect(signTransaction).toHaveBeenCalledExactlyOnceWith(expected);

				expect(executeSign).not.toHaveBeenCalled();

				expect(sendSignedTransaction).not.toHaveBeenCalled();

				expect(mockParams.modalNext).toHaveBeenCalledOnce();

				expect(mockParams.progress).toHaveBeenCalledTimes(3);
				expect(mockParams.progress).toHaveBeenNthCalledWith(1, ProgressStepsSendSol.SIGN);
				expect(mockParams.progress).toHaveBeenNthCalledWith(
					2,
					ProgressStepsSign.APPROVE_WALLET_CONNECT
				);
				expect(mockParams.progress).toHaveBeenNthCalledWith(3, ProgressStepsSendSol.DONE);

				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					message: { signature: mockSignature }
				});

				expect(spyToastsShow).toHaveBeenCalledExactlyOnceWith({
					text: replacePlaceholders(en.wallet_connect.info.transaction_executed, {
						$method: mockParams.request.params.request.method
					}),
					level: 'info',
					duration: 2000
				});
				expect(spyToastsError).not.toHaveBeenCalled();

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_SUCCESS,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should handle errors when signing', async () => {
				const mockError = new Error('mock-sign-error');

				vi.spyOn(solSignUtils, 'signTransaction').mockRejectedValueOnce(mockError);

				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: false, err: mockError });

				expect(signTransaction).toHaveBeenCalledExactlyOnceWith(expected);

				expect(mockParams.modalNext).toHaveBeenCalledOnce();

				expect(mockParams.progress).toHaveBeenCalledExactlyOnceWith(ProgressStepsSendSol.SIGN);

				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});

				expect(spyToastsShow).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.unexpected_processing_request },
					err: mockError
				});

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_ERROR,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			// The real mapper, on a creation that opens the wallet itself for the Stake program, paid by
			// the dApp with exactly the rent of its size, after a run that did not complete. Nothing else
			// in the message is refused, so only the address it opens can refuse it.
			it('should refuse a creation that opens the wallet itself, without a simulation', async () => {
				const { mapSolTransactionMessage: mapper } = await vi.importActual<{
					mapSolTransactionMessage: typeof mapSolTransactionMessage;
				}>('$sol/utils/sol-transactions.utils');

				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(mapper);

				const transactionMessage = pipe(
					createTransactionMessage({ version: 0 }),
					(tx) => setTransactionMessageFeePayer(address(mockSolAddress2), tx),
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
								getCreateAccountInstruction({
									payer: createNoopSigner(address(mockSolAddress2)),
									newAccount: createNoopSigner(address(mockSolAddress)),
									lamports: 1_666_240n,
									space: 200n,
									programAddress: address(STAKE_PROGRAM_ADDRESS)
								})
							],
							tx
						)
				);

				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
					transactionMessage
				);

				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(signTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});

			it('should keep a failed answer a failed request, since nothing was sent', async () => {
				const err = new Error('Missing or invalid. Record was recently deleted');

				vi.mocked(mockListener.approveRequest).mockRejectedValueOnce(err);

				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: false, err });

				expect(sendSignedTransaction).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.unexpected_processing_request },
					err
				});
			});
		});

		describe(`with method ${SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION}`, () => {
			const mockRequest = {
				params: {
					request: {
						method: SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
						params: { transaction: mockTransaction }
					}
				}
			} as WalletKitTypes.SessionRequest;
			const mockParams = {
				address: mockSolAddress,
				modalNext: vi.fn(),
				token: SOLANA_TOKEN,
				progress: vi.fn(),
				identity: mockIdentity,
				request: mockRequest,
				listener: mockListener,
				simulated: true,
				simulationRan: true,
				closesPayOthers: false,
				unreadProgramsAcknowledged: true,
				durableNonceAcknowledged: true,
				rentExemptMinimum: mockRentExemptMinimum,
				opensAccountBeyondRent: false,
				keepsBatchWhole: false,
				signsForMultisig: false,
				paysAccountOthersCanClose: false,
				paysWalletFromOthers: false,
				reassignsWallet: false
			};

			it('should show an error if the address is nullish', async () => {
				const result = await sign({ ...mockParams, address: null });

				expect(result).toEqual({ success: false });

				expect(executeSign).not.toHaveBeenCalled();

				expect(sendSignedTransaction).not.toHaveBeenCalled();

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.wallet_not_initialized }
				});
			});

			it('should return success with amount and destination when signing is successful', async () => {
				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: true });

				expect(parseSolBase64TransactionMessage).toHaveBeenCalledTimes(2);
				expect(parseSolBase64TransactionMessage).toHaveBeenNthCalledWith(1, {
					transactionMessage: mockTransaction,
					rpc: expect.any(Object)
				});
				expect(parseSolBase64TransactionMessage).toHaveBeenNthCalledWith(2, {
					transactionMessage: mockTransaction,
					rpc: expect.any(Object)
				});

				expect(mapSolTransactionMessage).toHaveBeenCalledExactlyOnceWith({
					transactionMessage: mockParsedTransaction,
					userAddress: mockSolAddress,
					rentExemptMinimum: mockRentExemptMinimum
				});

				expect(decodeTransactionMessage).toHaveBeenCalledExactlyOnceWith(mockTransaction);

				expect(executeSign).toHaveBeenCalledExactlyOnceWith(mockTransactionMessage);

				expect(sendSignedTransaction).toHaveBeenCalledExactlyOnceWith({
					signedTransaction: mockSolSignedTransaction,
					rpc: expect.any(Object)
				});

				expect(mockParams.modalNext).toHaveBeenCalledOnce();

				expect(mockParams.progress).toHaveBeenCalledTimes(4);
				expect(mockParams.progress).toHaveBeenNthCalledWith(1, ProgressStepsSendSol.SIGN);
				expect(mockParams.progress).toHaveBeenNthCalledWith(2, ProgressStepsSendSol.SEND);
				expect(mockParams.progress).toHaveBeenNthCalledWith(
					3,
					ProgressStepsSign.APPROVE_WALLET_CONNECT
				);
				expect(mockParams.progress).toHaveBeenNthCalledWith(4, ProgressStepsSendSol.DONE);

				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					message: { signature: mockSignature }
				});

				expect(spyToastsShow).toHaveBeenCalledExactlyOnceWith({
					text: replacePlaceholders(en.wallet_connect.info.transaction_executed, {
						$method: mockParams.request.params.request.method
					}),
					level: 'info',
					duration: 2000
				});
				expect(spyToastsError).not.toHaveBeenCalled();

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_SUCCESS,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should handle errors when signing', async () => {
				const mockError = new Error('mock-sign-error');

				vi.spyOn(solSignServices, 'signTransaction').mockRejectedValueOnce(mockError);

				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: false, err: mockError });

				expect(executeSign).toHaveBeenCalledExactlyOnceWith(mockTransactionMessage);

				expect(sendSignedTransaction).not.toHaveBeenCalled();

				expect(mockParams.modalNext).toHaveBeenCalledOnce();

				expect(mockParams.progress).toHaveBeenCalledExactlyOnceWith(ProgressStepsSendSol.SIGN);

				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});

				expect(spyToastsShow).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.unexpected_processing_request },
					err: mockError
				});

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_ERROR,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should log simulation errors but continue execution', async () => {
				const mockError = new Error('mock-simulation-error');
				const mockSimulationResult = { value: { err: mockError } };

				vi.spyOn(mockRpc, 'simulateTransaction').mockReturnValueOnce({
					send: vi.fn(() => Promise.resolve(mockSimulationResult))
				} as unknown as ReturnType<typeof mockRpc.simulateTransaction>);

				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: true });

				expect(executeSign).toHaveBeenCalledExactlyOnceWith(mockTransactionMessage);

				expect(sendSignedTransaction).toHaveBeenCalledExactlyOnceWith({
					signedTransaction: mockSolSignedTransaction,
					rpc: expect.any(Object)
				});

				expect(mockParams.modalNext).toHaveBeenCalledOnce();

				expect(mockParams.progress).toHaveBeenCalledTimes(4);
				expect(mockParams.progress).toHaveBeenNthCalledWith(1, ProgressStepsSendSol.SIGN);
				expect(mockParams.progress).toHaveBeenNthCalledWith(2, ProgressStepsSendSol.SEND);
				expect(mockParams.progress).toHaveBeenNthCalledWith(
					3,
					ProgressStepsSign.APPROVE_WALLET_CONNECT
				);
				expect(mockParams.progress).toHaveBeenNthCalledWith(4, ProgressStepsSendSol.DONE);

				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					message: { signature: mockSignature }
				});

				expect(spyToastsShow).toHaveBeenCalledExactlyOnceWith({
					text: replacePlaceholders(en.wallet_connect.info.transaction_executed, {
						$method: mockParams.request.params.request.method
					}),
					level: 'info',
					duration: 2000
				});
				expect(spyToastsError).not.toHaveBeenCalled();

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_SUCCESS,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});

				expect(console.warn).toHaveBeenCalledExactlyOnceWith(
					'WalletConnect Solana transaction simulation error',
					mockSimulationResult
				);
			});

			it('should wait for sending to be confirmed', async () => {
				const spy = vi.spyOn(solSendServices, 'sendSignedTransaction');

				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: true });

				expect(executeSign).toHaveBeenCalledExactlyOnceWith(mockTransactionMessage);

				expect(sendSignedTransaction).toHaveBeenCalledExactlyOnceWith({
					signedTransaction: mockSolSignedTransaction,
					rpc: expect.any(Object)
				});

				expect(mockParams.progress).toHaveBeenCalledTimes(4);
				expect(mockParams.progress).toHaveBeenNthCalledWith(1, ProgressStepsSendSol.SIGN);
				expect(mockParams.progress).toHaveBeenNthCalledWith(2, ProgressStepsSendSol.SEND);
				expect(mockParams.progress).toHaveBeenNthCalledWith(
					3,
					ProgressStepsSign.APPROVE_WALLET_CONNECT
				);
				expect(mockParams.progress).toHaveBeenNthCalledWith(4, ProgressStepsSendSol.DONE);

				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					message: { signature: mockSignature }
				});

				expect(mockListener.approveRequest).toHaveBeenCalledAfter(spy);

				expect(spyToastsShow).toHaveBeenCalledExactlyOnceWith({
					text: replacePlaceholders(en.wallet_connect.info.transaction_executed, {
						$method: mockParams.request.params.request.method
					}),
					level: 'info',
					duration: 2000
				});

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_SUCCESS,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});
			});

			it('should raise errors when sending', async () => {
				const mockError = new Error('mock-send-error');

				vi.spyOn(solSendServices, 'sendSignedTransaction').mockImplementationOnce(() => {
					throw mockError;
				});

				const result = await sign(mockParams);

				expect(result).toStrictEqual({ success: false, err: mockError });

				expect(executeSign).toHaveBeenCalledExactlyOnceWith(mockTransactionMessage);

				expect(sendSignedTransaction).toHaveBeenCalledExactlyOnceWith({
					signedTransaction: mockSolSignedTransaction,
					rpc: expect.any(Object)
				});

				expect(mockParams.progress).toHaveBeenCalledTimes(2);
				expect(mockParams.progress).toHaveBeenNthCalledWith(1, ProgressStepsSendSol.SIGN);
				expect(mockParams.progress).toHaveBeenNthCalledWith(2, ProgressStepsSendSol.SEND);

				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(console.warn).not.toHaveBeenCalled();
			});

			it('should say the transaction was sent, with its signature, when the answer does not reach the dApp', async () => {
				const err = new Error('Missing or invalid. Record was recently deleted');

				vi.mocked(mockListener.approveRequest).mockRejectedValueOnce(err);
				const spyToastsErrorNoTrace = vi
					.spyOn(toastsStore, 'toastsErrorNoTrace')
					.mockImplementation(() => Symbol('toast'));

				const result = await sign(mockParams);

				expect(result).toEqual({ success: false });

				expect(sendSignedTransaction).toHaveBeenCalledOnce();

				expect(spyToastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: {
						text: `${en.wallet_connect.error.sent_not_answered}<br>${replacePlaceholders(
							en.send.error.solana_transaction_signature,
							{ $signature: mockSignature }
						)}`,
						renderAsHtml: true
					},
					err
				});
				expect(spyToastsError).not.toHaveBeenCalled();
				expect(spyToastsShow).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).not.toHaveBeenCalled();

				expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
					name: TRACK_COUNT_WC_SOL_SEND_SUCCESS,
					metadata: {
						token: SOLANA_TOKEN.symbol
					}
				});
			});

			it('should sign and send nothing for a request whose expiry has passed', async () => {
				const result = await sign({
					...mockParams,
					request: {
						...mockRequest,
						params: {
							request: {
								...mockRequest.params.request,
								expiryTimestamp: Math.floor(Date.now() / 1000) - 1
							}
						}
					} as WalletKitTypes.SessionRequest
				});

				expect(result).toStrictEqual({ success: false });

				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.request_expired }
				});
			});
		});

		describe('with other WalletConnect methods', () => {
			const mockParamsOther = {
				...mockParams,
				request: {
					...mockRequest,
					params: {
						...mockRequest.params,
						request: {
							...mockRequest.params.request,
							method: 'mock-method'
						}
					}
				}
			};

			it('should not sign the transactions', async () => {
				const result = await sign(mockParamsOther);

				expect(result).toEqual({ success: false });

				expect(executeSign).not.toHaveBeenCalled();

				expect(sendSignedTransaction).not.toHaveBeenCalled();

				expect(mockParams.progress).toHaveBeenCalledExactlyOnceWith(ProgressStepsSendSol.SIGN);

				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).not.toHaveBeenCalled();

				expect(spyToastsShow).not.toHaveBeenCalled();
				expect(spyToastsError).not.toHaveBeenCalled();

				expect(trackEvent).not.toHaveBeenCalled();

				expect(console.warn).not.toHaveBeenCalled();
			});
		});

		describe('with an unreviewed transaction', () => {
			beforeEach(() => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					unreviewed: true
				});
			});

			it('should refuse to sign when no simulation described it', async () => {
				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.unreviewed_without_simulation }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});

			// The review said a run took place, so the refusal says the run left that part undescribed
			// rather than that there was none.
			it('should say the simulation did not describe it when a run came back', async () => {
				const result = await sign({ ...mockParams, simulated: false, simulationRan: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.unreviewed_not_described_by_simulation }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});

			it('should sign when a simulation described it', async () => {
				// The warning exists because the simulated run reports the effect no decoder read. With
				// one in hand the review is incomplete, not silent, and the user decides.
				const result = await sign({ ...mockParams, simulated: true });

				expect(result).toEqual(expect.objectContaining({ success: true }));

				expect(spyToastsError).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).toHaveBeenCalledOnce();
			});
		});

		// A send goes out with the wallet as its fee payer, which a message naming another payer was not
		// reviewed with. Signing it without sending keeps the payer it names.
		describe('with a message that names another account to pay its fee', () => {
			beforeEach(() => {
				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue({
					...mockSolParsedTransactionMessage,
					feePayer: { address: address(mockSolAddress2) }
				});
			});

			it('should refuse to send it', async () => {
				const result = await sign(mockParams);

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.fee_paid_by_others }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(solSendServices.setLifetimeAndFeePayerToTransaction).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});

			// The review names this refusal before any other, so the toast has to as well or it
			// contradicts the screen it follows.
			it('should say which refusal it is when the message is refused on other grounds too', async () => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					ambiguous: true
				});

				const result = await sign({ ...mockParams, closesPayOthers: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.fee_paid_by_others }
				});
			});

			it('should sign it when it is only to be signed', async () => {
				const result = await sign({
					...mockParams,
					request: {
						...mockRequest,
						params: {
							...mockRequest.params,
							request: {
								...mockRequest.params.request,
								method: SESSION_REQUEST_SOL_SIGN_TRANSACTION
							}
						}
					}
				});

				expect(result).toEqual(expect.objectContaining({ success: true }));

				expect(spyToastsError).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).toHaveBeenCalledOnce();
			});
		});

		describe('with an approval', () => {
			beforeEach(() => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					isApproval: true
				});
			});

			it('should refuse to sign when no simulation came back', async () => {
				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.approval_without_simulation }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});

			// The review names this refusal before the one for an instruction nobody read, so the
			// toast says the same thing the screen did.
			it('should say it is the approval when an unread instruction comes with it', async () => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					isApproval: true,
					unreviewed: true
				});

				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.approval_without_simulation }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});

			it('should sign when a simulation came back', async () => {
				const result = await sign({ ...mockParams, simulated: true, simulationRan: true });

				expect(result).toEqual(expect.objectContaining({ success: true }));

				expect(spyToastsError).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).toHaveBeenCalledOnce();
			});

			// A checked approval states its amount on its line among the operations, a tab away from the
			// spender the summary names, so it waits for a run as an unchecked one does.
			it('should refuse a checked approval when no simulation came back', async () => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					isApproval: true,
					tokenAddress: mockSplAddress
				});

				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.approval_without_simulation }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});

			// The real mapper, on a checked approval that names more writable accounts than a run
			// reads, so that none is made: it still reads as an approval, and nothing else refuses it.
			it('should refuse a checked approval naming more accounts than a run reads', async () => {
				const { mapSolTransactionMessage: mapper } = await vi.importActual<{
					mapSolTransactionMessage: typeof mapSolTransactionMessage;
				}>('$sol/utils/sol-transactions.utils');

				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(mapper);

				const approveChecked = getApproveCheckedInstruction({
					source: address(mockAtaAddress),
					mint: address(mockSplAddress),
					delegate: address(mockSolAddress2),
					owner: createNoopSigner(address(mockSolAddress)),
					amount: SPL_TOKEN_MAX_AMOUNT,
					decimals: 6
				});

				const unused = Array.from({ length: SOLANA_SIMULATION_MAX_ACCOUNTS }, (_, index) => ({
					address: getAddressDecoder().decode(new Uint8Array(32).fill(index + 1)),
					role: AccountRole.WRITABLE
				}));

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
						appendTransactionMessageInstructions(
							[{ ...approveChecked, accounts: [...approveChecked.accounts, ...unused] }],
							tx
						)
				);

				expect(selectSolSimulationAddresses(transactionMessage).length).toBeGreaterThan(
					SOLANA_SIMULATION_MAX_ACCOUNTS
				);

				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
					transactionMessage
				);

				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.approval_without_simulation }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});
		});

		describe('with a close that pays somebody else', () => {
			it('should refuse to sign', async () => {
				const result = await sign({ ...mockParams, closesPayOthers: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.close_pays_others }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});

			// The mapper raises ambiguous for a close the message states, so both are true of the
			// commonest case and the general sentence would be given for the specific thing that is
			// wrong with it. The review's notices are ordered the same way.
			it('should say which refusal it is when the message states the close itself', async () => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					ambiguous: true
				});

				const result = await sign({ ...mockParams, closesPayOthers: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.close_pays_others }
				});

				expect(spyToastsError).not.toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});
			});

			// The close every routed swap ends in names the user's own wallet, and refusing those
			// would refuse the swap.
			it('should sign when every close pays the user', async () => {
				const result = await sign({ ...mockParams, closesPayOthers: false });

				expect(result).toEqual(expect.objectContaining({ success: true }));

				expect(spyToastsError).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).toHaveBeenCalledOnce();
			});
		});

		// A signature for such a message can be held and sent at any time, so signing it needs the
		// review's confirmation. Whether the message has one is read from the message signed, not
		// taken from the review.
		describe('with a message whose lifetime is a durable nonce', () => {
			const signOnlyRequest = {
				params: {
					request: {
						method: SESSION_REQUEST_SOL_SIGN_TRANSACTION,
						params: { transaction: mockTransaction }
					}
				}
			} as WalletKitTypes.SessionRequest;

			const mockFirstInstruction = (instruction: Instruction) =>
				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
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
						(tx) => appendTransactionMessageInstructions([instruction], tx)
					)
				);

			it.each(mockSolAdvanceNonceLayouts)(
				'should refuse to sign one whose nonce instruction comes $layout when the review did not confirm it',
				async ({ instruction }) => {
					mockFirstInstruction(instruction);

					const result = await sign({
						...mockParams,
						request: signOnlyRequest,
						durableNonceAcknowledged: false
					});

					expect(result).toEqual({ success: false });

					expect(spyToastsError).toHaveBeenCalledWith({
						msg: { text: en.wallet_connect.error.durable_nonce_unconfirmed }
					});

					expect(mockParams.modalNext).not.toHaveBeenCalled();
					expect(signTransaction).not.toHaveBeenCalled();
					expect(executeSign).not.toHaveBeenCalled();
					expect(mockListener.approveRequest).not.toHaveBeenCalled();

					expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
						topic: signOnlyRequest.topic,
						id: signOnlyRequest.id,
						error: UNEXPECTED_ERROR
					});
				}
			);

			it.each(mockSolAdvanceNonceLayouts)(
				'should sign one whose nonce instruction comes $layout once the review confirmed it',
				async ({ instruction }) => {
					mockFirstInstruction(instruction);

					const result = await sign({
						...mockParams,
						request: signOnlyRequest,
						durableNonceAcknowledged: true
					});

					expect(result).toEqual(expect.objectContaining({ success: true }));

					expect(spyToastsError).not.toHaveBeenCalled();
					expect(mockListener.approveRequest).toHaveBeenCalledOnce();
				}
			);

			// OISY sends such a request itself, so no signature is left with the application. The
			// layout is one the library decompiles with a blockhash lifetime: one it reads as a durable
			// nonce is not sent at all.
			it('should ask nothing of a request to sign and send it', async () => {
				const [, { instruction }] = mockSolAdvanceNonceLayouts;

				mockFirstInstruction(instruction);

				const result = await sign({ ...mockParams, durableNonceAcknowledged: false });

				expect(spyToastsError).not.toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.durable_nonce_unconfirmed }
				});

				expect(result).toEqual(expect.objectContaining({ success: true }));
			});
		});

		it('should sign a message with a recent blockhash without the confirmation', async () => {
			const result = await sign({
				...mockParams,
				request: {
					params: {
						request: {
							method: SESSION_REQUEST_SOL_SIGN_TRANSACTION,
							params: { transaction: mockTransaction }
						}
					}
				} as WalletKitTypes.SessionRequest,
				durableNonceAcknowledged: false
			});

			expect(result).toEqual(expect.objectContaining({ success: true }));

			expect(spyToastsError).not.toHaveBeenCalled();
			expect(mockListener.approveRequest).toHaveBeenCalledOnce();
		});

		describe('with a program the run calls that OISY does not know', () => {
			it('should refuse to sign when the review did not confirm it', async () => {
				const result = await sign({ ...mockParams, unreadProgramsAcknowledged: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.unread_programs_unconfirmed }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});

			it('should sign once the review confirmed it', async () => {
				const result = await sign({ ...mockParams, unreadProgramsAcknowledged: true });

				expect(result).toEqual(expect.objectContaining({ success: true }));

				expect(spyToastsError).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).toHaveBeenCalledOnce();
			});
		});

		describe('with a transaction OISY read in full', () => {
			it('should sign even when no simulation was obtained', async () => {
				// The simulation stays best effort for a message the wallet understands: a provider that
				// times out must not refuse a transaction the review already describes.
				const result = await sign({ ...mockParams, simulated: false });

				expect(result).toEqual(expect.objectContaining({ success: true }));

				expect(spyToastsError).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).toHaveBeenCalledOnce();
			});
		});

		// Only the run shows an account a program opens inside its own instruction, so the decode's
		// verdict on it is handed in rather than read from the message.
		describe('with an account opened above its rent inside an instruction', () => {
			it('should refuse to sign and reject the request', async () => {
				const result = await sign({ ...mockParams, opensAccountBeyondRent: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});

		// The run keeps a token batch whole when it returns calls made inside one of several steps,
		// such as two transfers between the same accounts running their mint's hook. The message's
		// mapping reads such a batch in full, so the decode's verdict on it is handed in.
		describe('with a token batch the run keeps whole', () => {
			it('should refuse to sign and reject the request', async () => {
				const result = await sign({ ...mockParams, keepsBatchWhole: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});

		// A token account a multisig holds answers to the keys it lists, and a program can make a token
		// call with the wallet among them inside its own instruction, which only the run shows.
		describe('with a token call signed for a multisig inside an instruction', () => {
			it('should refuse to sign and reject the request', async () => {
				const result = await sign({ ...mockParams, signsForMultisig: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});

		// An account somebody else can close can be closed and opened again for another owner before
		// the message runs, so the run that read it as the user's says nothing about who gets paid.
		describe('with a payment into a token account someone else can close', () => {
			it('should refuse to sign and reject the request', async () => {
				const result = await sign({ ...mockParams, paysAccountOthersCanClose: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});

		// Everything above the rent can leave an account its holder controls before the message runs,
		// so what the run read it paying the wallet says nothing about what the wallet gets.
		describe('with a payment into the wallet out of an account somebody else holds', () => {
			it('should refuse to sign and reject the request', async () => {
				const result = await sign({ ...mockParams, paysWalletFromOthers: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});

		// The real mapper, on an approval of the largest amount for a token account a multisig holds,
		// with the wallet the key signing for it. The run came back, and the account is not one the user
		// holds, so nothing but the message's own reading refuses it.
		describe('with an approval the wallet signs for a multisig', () => {
			it('should refuse to sign although a simulation came back', async () => {
				const { mapSolTransactionMessage: mapper } = await vi.importActual<{
					mapSolTransactionMessage: typeof mapSolTransactionMessage;
				}>('$sol/utils/sol-transactions.utils');

				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(mapper);

				const approve = getApproveInstruction({
					source: address(mockAtaAddress),
					delegate: address(mockSolAddress2),
					owner: address(mockSolAddress3),
					amount: SPL_TOKEN_MAX_AMOUNT,
					multiSigners: [createNoopSigner(address(mockSolAddress))]
				});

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
					(tx) => appendTransactionMessageInstructions([approve], tx)
				);

				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
					transactionMessage
				);

				const result = await sign({ ...mockParams, simulated: true, simulationRan: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});
		});

		// The real mapper, on an account opened for the Token-2022 program at a size of the request's
		// choosing and never initialised, with more writable accounts than a run reads so that none is
		// made. Nothing in the message is unreadable, so only the creation's own reading refuses it.
		describe('with an account opened for a token program and left uninitialised', () => {
			it('should refuse to sign without a simulation', async () => {
				const { mapSolTransactionMessage: mapper } = await vi.importActual<{
					mapSolTransactionMessage: typeof mapSolTransactionMessage;
				}>('$sol/utils/sol-transactions.utils');

				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(mapper);

				// 10 MiB at its exact rent.
				const creation = getCreateAccountWithSeedInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: address(mockSolAddress2),
					base: address(mockSolAddress),
					seed: 'vault',
					amount: 53_268_311_040n,
					space: 10_485_760n,
					programAddress: address(TOKEN_2022_PROGRAM_ADDRESS)
				});

				const unused = Array.from({ length: SOLANA_SIMULATION_MAX_ACCOUNTS }, (_, index) => ({
					address: getAddressDecoder().decode(new Uint8Array(32).fill(index + 1)),
					role: AccountRole.WRITABLE
				}));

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
						appendTransactionMessageInstructions(
							[{ ...creation, accounts: [...creation.accounts, ...unused] }],
							tx
						)
				);

				expect(selectSolSimulationAddresses(transactionMessage).length).toBeGreaterThan(
					SOLANA_SIMULATION_MAX_ACCOUNTS
				);

				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
					transactionMessage
				);

				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});
		});

		// The real mapper, on a stake account opened at exactly its rent and never initialised, with more
		// writable accounts than a run reads so that none is made. Nothing in the message is unreadable,
		// so only the creation's own reading refuses it.
		describe('with an account opened for the Stake program and left uninitialised', () => {
			it('should refuse to sign without a simulation', async () => {
				const { mapSolTransactionMessage: mapper } = await vi.importActual<{
					mapSolTransactionMessage: typeof mapSolTransactionMessage;
				}>('$sol/utils/sol-transactions.utils');

				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockImplementation(mapper);

				// 200 bytes at the reserve scaled to that size.
				const creation = getCreateAccountInstruction({
					payer: createNoopSigner(address(mockSolAddress)),
					newAccount: createNoopSigner(address(mockSolAddress2)),
					lamports: 1_666_240n,
					space: 200n,
					programAddress: address(STAKE_PROGRAM_ADDRESS)
				});

				const unused = Array.from({ length: SOLANA_SIMULATION_MAX_ACCOUNTS }, (_, index) => ({
					address: getAddressDecoder().decode(new Uint8Array(32).fill(index + 1)),
					role: AccountRole.WRITABLE
				}));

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
						appendTransactionMessageInstructions(
							[{ ...creation, accounts: [...creation.accounts, ...unused] }],
							tx
						)
				);

				expect(selectSolSimulationAddresses(transactionMessage).length).toBeGreaterThan(
					SOLANA_SIMULATION_MAX_ACCOUNTS
				);

				vi.spyOn(solTransactionsUtils, 'parseSolBase64TransactionMessage').mockResolvedValue(
					transactionMessage
				);

				const result = await sign({ ...mockParams, simulated: false, simulationRan: false });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(executeSign).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledOnce();
			});
		});

		// A program can hand the wallet to another program inside its own call, which only the run
		// shows, so the review's verdict on it is handed in rather than read from the message.
		describe('with the wallet handed to another program inside an instruction', () => {
			it('should refuse to sign and reject the request', async () => {
				const result = await sign({ ...mockParams, reassignsWallet: true });

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});

		describe('with an ambiguous transaction', () => {
			beforeEach(() => {
				vi.spyOn(solTransactionsUtils, 'mapSolTransactionMessage').mockReturnValue({
					...mockMappedTransaction,
					ambiguous: true
				});
			});

			it('should refuse to sign and reject the request', async () => {
				const result = await sign(mockParams);

				expect(result).toEqual({ success: false });

				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: en.wallet_connect.error.ambiguous_transaction }
				});

				expect(mockParams.modalNext).not.toHaveBeenCalled();
				expect(executeSign).not.toHaveBeenCalled();
				expect(sendSignedTransaction).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: mockRequest.topic,
					id: mockRequest.id,
					error: UNEXPECTED_ERROR
				});
			});
		});
	});

	describe('decodeMessage', () => {
		it('should decode a base58-encoded UTF-8 message to readable text', () => {
			const text = 'Sign in with Solana';
			const base58Message = getBase58Decoder().decode(new TextEncoder().encode(text));

			const request = {
				params: { request: { params: { message: base58Message } } }
			} as unknown as WalletKitTypes.SessionRequest;

			expect(decodeMessage(request)).toBe(text);
		});

		it('should return an empty string when the message is missing', () => {
			const request = {
				params: { request: { params: {} } }
			} as unknown as WalletKitTypes.SessionRequest;

			expect(decodeMessage(request)).toBe('');
		});

		it('should fall back to the raw value when the message is not valid base58', () => {
			const message = 'not valid base58 !!!';

			const request = {
				params: { request: { params: { message } } }
			} as unknown as WalletKitTypes.SessionRequest;

			expect(decodeMessage(request)).toBe(message);
		});
	});

	describe('signMessage', () => {
		const mockListener = {
			pair: vi.fn(),
			approveSession: vi.fn(),
			rejectSession: vi.fn(),
			attachHandlers: vi.fn(),
			detachHandlers: vi.fn(),
			rejectRequest: vi.fn(),
			getActiveSessions: vi.fn(),
			approveRequest: vi.fn(),
			disconnectSession: vi.fn(),
			disconnect: vi.fn()
		} as unknown as WalletConnectListener;

		const messageText = 'Sign in with Solana';
		const base58Message = getBase58Decoder().decode(new TextEncoder().encode(messageText));

		const mockRequest = {
			id: 1,
			topic: 'mock-topic',
			params: {
				request: {
					method: SESSION_REQUEST_SOL_SIGN_MESSAGE,
					params: { message: base58Message, pubkey: mockSolAddress }
				}
			}
		} as unknown as WalletKitTypes.SessionRequest;

		const mockParams = {
			address: mockSolAddress,
			networkId: SOLANA_MAINNET_NETWORK_ID,
			modalNext: vi.fn(),
			progress: vi.fn(),
			identity: mockIdentity,
			request: mockRequest,
			listener: mockListener,
			simulated: true,
			simulationRan: true,
			closesPayOthers: false
		};

		const mockMessageSignatureBytes = Uint8Array.from([10, 20, 30]);

		beforeEach(() => {
			vi.spyOn(solSignUtils, 'signMessage').mockResolvedValue(mockMessageSignatureBytes);
		});

		it('should show an error and reject when the address is nullish', async () => {
			const result = await signMessage({ ...mockParams, address: null });

			expect(result).toEqual({ success: false });

			expect(solSignUtils.signMessage).not.toHaveBeenCalled();
			expect(mockListener.approveRequest).not.toHaveBeenCalled();
			expect(mockListener.rejectRequest).toHaveBeenCalledOnce();

			expect(spyToastsError).toHaveBeenCalledWith({
				msg: { text: en.wallet_connect.error.wallet_not_initialized }
			});
		});

		it('should show an error and reject when the message is missing', async () => {
			const request = {
				id: 1,
				topic: 'mock-topic',
				params: {
					request: { method: SESSION_REQUEST_SOL_SIGN_MESSAGE, params: {} }
				}
			} as unknown as WalletKitTypes.SessionRequest;

			const result = await signMessage({ ...mockParams, request });

			expect(result).toEqual({ success: false });

			expect(solSignUtils.signMessage).not.toHaveBeenCalled();

			expect(spyToastsError).toHaveBeenCalledWith({
				msg: { text: en.wallet_connect.error.unknown_parameter }
			});
		});

		it('should sign the decoded message and approve with a base58 signature', async () => {
			const result = await signMessage(mockParams);

			expect(result).toStrictEqual({ success: true });

			expect(solSignUtils.signMessage).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				network: 'mainnet',
				message: Uint8Array.from(getBase58Encoder().encode(base58Message))
			});

			expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
				id: mockRequest.id,
				topic: mockRequest.topic,
				message: { signature: getBase58Decoder().decode(mockMessageSignatureBytes) }
			});

			expect(mockParams.modalNext).toHaveBeenCalledOnce();

			expect(mockParams.progress).toHaveBeenCalledTimes(3);
			expect(mockParams.progress).toHaveBeenNthCalledWith(1, ProgressStepsSign.SIGN);
			expect(mockParams.progress).toHaveBeenNthCalledWith(
				2,
				ProgressStepsSign.APPROVE_WALLET_CONNECT
			);
			expect(mockParams.progress).toHaveBeenNthCalledWith(3, ProgressStepsSign.DONE);

			expect(spyToastsShow).toHaveBeenCalledExactlyOnceWith({
				text: en.wallet_connect.info.sign_executed,
				level: 'info',
				duration: 2000
			});
			expect(spyToastsError).not.toHaveBeenCalled();
		});

		// A `signMessage` signature is taken over the raw bytes with the same key, derivation path and
		// no domain separator that the transaction flow signs a compiled transaction message with, so
		// a transaction smuggled through this method would come back as a usable transaction
		// signature obtained from a review that shows no amount, destination or fee.
		describe('with a serialized transaction message as the payload', () => {
			it.each(['legacy', 0] as const)(
				'should refuse to sign a version %s transaction message and reject the request',
				async (version) => {
					const request = {
						id: 1,
						topic: 'mock-topic',
						params: {
							request: {
								method: SESSION_REQUEST_SOL_SIGN_MESSAGE,
								params: {
									message: getBase58Decoder().decode(
										createMockSolCompiledTransactionMessageBytes(version)
									),
									pubkey: mockSolAddress
								}
							}
						}
					} as unknown as WalletKitTypes.SessionRequest;

					const result = await signMessage({ ...mockParams, request });

					expect(result).toEqual({ success: false });

					expect(solSignUtils.signMessage).not.toHaveBeenCalled();
					expect(mockListener.approveRequest).not.toHaveBeenCalled();
					expect(mockParams.modalNext).not.toHaveBeenCalled();

					expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
						topic: request.topic,
						id: request.id,
						error: UNEXPECTED_ERROR
					});

					expect(spyToastsError).toHaveBeenCalledWith({
						msg: { text: en.wallet_connect.error.sol_transaction_as_message }
					});
				}
			);
		});

		it('should reject over WalletConnect and surface the error when signing fails', async () => {
			const mockError = new Error('mock-sign-error');

			vi.spyOn(solSignUtils, 'signMessage').mockRejectedValueOnce(mockError);

			const result = await signMessage(mockParams);

			expect(result).toStrictEqual({ success: false, err: mockError });

			expect(mockListener.approveRequest).not.toHaveBeenCalled();
			expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
				topic: mockRequest.topic,
				id: mockRequest.id,
				error: UNEXPECTED_ERROR
			});
		});
	});
});
