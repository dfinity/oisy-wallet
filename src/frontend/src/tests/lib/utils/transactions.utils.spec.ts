import type { BtcCertifiedTransactionsData } from '$btc/stores/btc-transactions.store';
import type { BtcTransactionUi } from '$btc/types/btc';
import type { BtcTransactionType } from '$btc/types/btc-transaction';
import * as ethEnv from '$env/networks/networks.eth.env';
import { ETHEREUM_NETWORK_ID, SEPOLIA_NETWORK_ID } from '$env/networks/networks.eth.env';
import { PEPE_TOKEN, PEPE_TOKEN_ID } from '$env/tokens/tokens-erc20/tokens.pepe.env';
import { USDC_TOKEN, USDC_TOKEN_ID } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import {
	BASE_ETH_TOKEN,
	BASE_ETH_TOKEN_ID
} from '$env/tokens/tokens-evm/tokens-base/tokens.eth.env';
import {
	BNB_MAINNET_TOKEN,
	BNB_MAINNET_TOKEN_ID
} from '$env/tokens/tokens-evm/tokens-bsc/tokens.bnb.env';
import { IC_CKBTC_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.btc.env';
import { IC_CKETH_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.eth.env';
import { BONK_TOKEN, BONK_TOKEN_ID } from '$env/tokens/tokens-spl/tokens.bonk.env';
import {
	BTC_MAINNET_TOKEN,
	BTC_MAINNET_TOKEN_ID,
	BTC_REGTEST_TOKEN,
	BTC_TESTNET_TOKEN,
	BTC_TESTNET_TOKEN_ID
} from '$env/tokens/tokens.btc.env';
import {
	ETHEREUM_TOKEN,
	ETHEREUM_TOKEN_ID,
	SEPOLIA_TOKEN,
	SEPOLIA_TOKEN_ID
} from '$env/tokens/tokens.eth.env';
import { ICP_TOKEN, ICP_TOKEN_ID } from '$env/tokens/tokens.icp.env';
import { SNS_BUILTIN_TOKENS } from '$env/tokens/tokens.sns.env';
import { SOLANA_TOKEN, SOLANA_TOKEN_ID } from '$env/tokens/tokens.sol.env';
import { XRP_TOKEN, XRP_TOKEN_ID } from '$env/tokens/tokens.xrp.env';
import { ERC20_ABI } from '$eth/constants/erc20.constants';
import type {
	EthCertifiedTransaction,
	EthCertifiedTransactionsData
} from '$eth/stores/eth-transactions.store';
import type { EthTransactionType } from '$eth/types/eth-transaction';
import { isTokenEthereumNative } from '$eth/utils/native-token.utils';
import type {
	IcCertifiedTransaction,
	IcCertifiedTransactionsData
} from '$icp/stores/ic-transactions.store';
import type { IcrcLedgerIndexStoreData } from '$icp/stores/icrc-ledger-index.store';
import type { IcToken } from '$icp/types/ic-token';
import type { IcTransactionType, IcTransactionUi } from '$icp/types/ic-transaction';
import { mapCkBTCTransaction } from '$icp/utils/ckbtc-transactions.utils';
import { mapCkEthereumTransaction } from '$icp/utils/cketh-transactions.utils';
import { mapCyclesLedgerTransaction } from '$icp/utils/cycles-ledger-transactions.utils';
import { mapIcpTransaction } from '$icp/utils/icp-transactions.utils';
import { mapIcrcTransaction } from '$icp/utils/icrc-transactions.utils';
import { ZERO } from '$lib/constants/app.constants';
import type { Token } from '$lib/types/token';
import type { AllTransactionUiWithCmp, AnyTransactionUi } from '$lib/types/transaction-ui';
import {
	areTransactionsStoresLoaded,
	areTransactionsStoresLoading,
	filterReceivedMicroTransactions,
	findOldestTransaction,
	getEthKnownDestinations,
	getIcKnownDestinations,
	getKnownDestinations,
	getReceivedMicroTransactions,
	isTransactionsStoreEmpty,
	isTransactionsStoreInitialized,
	isTransactionsStoreNotInitialized,
	mapAllTransactionsUi,
	sortTransactions
} from '$lib/utils/transactions.utils';
import { parseTokenId } from '$lib/validation/token.validation';
import type { SolCertifiedTransactionsData } from '$sol/stores/sol-transactions.store';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import { createMockBtcTransactionsUi } from '$tests/mocks/blockchain-transactions.mock';
import { mockCkMinterInfo } from '$tests/mocks/ck-minter.mock';
import { mockValidErc1155Token } from '$tests/mocks/erc1155-tokens.mock';
import { mockValidErc721Token } from '$tests/mocks/erc721-tokens.mock';
import {
	createMockEthCertifiedTransactions,
	mockEthTransaction
} from '$tests/mocks/eth-transactions.mock';
import { mockEthAddress, mockEthAddress2, mockEthAddress3 } from '$tests/mocks/eth.mock';
import { getMockExchanges, mockExchanges } from '$tests/mocks/exchanges.mock';
import { mockValidDip20Token, mockValidIcrcToken } from '$tests/mocks/ic-tokens.mock';
import {
	createMockIcrcBurnTransaction,
	createMockIcTransactionsUi
} from '$tests/mocks/ic-transactions.mock';
import {
	mockAccountIdentifierText,
	mockIdentity,
	mockPrincipalText,
	mockPrincipalText2
} from '$tests/mocks/identity.mock';
import { createMockSolTransactionsUi } from '$tests/mocks/sol-transactions.mock';
import { createCertifiedIcTransactionUiMock } from '$tests/utils/transactions-stores.test-utils';
import type { XrpTransactionUi } from '$xrp/types/xrp-transaction';
import { Cbor } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';
import { Interface } from 'ethers/abi';

describe('transactions.utils', () => {
	describe('mapAllTransactionsUi', () => {
		const btcTokens = [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN];
		const ethTokens = [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN];
		const evmTokens = [BASE_ETH_TOKEN, BNB_MAINNET_TOKEN];
		const icTokens = [ICP_TOKEN];
		const solTokens = [SOLANA_TOKEN];
		const tokens = [...btcTokens, ...ethTokens, ...evmTokens, ...icTokens, ...solTokens];

		const certified = false;

		const mockBtcMainnetTransactions: BtcTransactionUi[] = createMockBtcTransactionsUi(5);

		const mockBtcTestnetTransactions: BtcTransactionUi[] = createMockBtcTransactionsUi(3);

		const mockBtcTransactions: BtcCertifiedTransactionsData = {
			[BTC_MAINNET_TOKEN_ID]: mockBtcMainnetTransactions.map((data) => ({ data, certified })),
			[BTC_TESTNET_TOKEN_ID]: mockBtcTestnetTransactions.map((data) => ({ data, certified }))
		};

		const mockEthMainnetTransactions: EthCertifiedTransaction[] =
			createMockEthCertifiedTransactions(9);

		const mockSepoliaTransactions: EthCertifiedTransaction[] =
			createMockEthCertifiedTransactions(7);

		const mockErc20Transactions: EthCertifiedTransaction[] = createMockEthCertifiedTransactions(4);

		const mockBaseMainnetTransactions: EthCertifiedTransaction[] =
			createMockEthCertifiedTransactions(3);

		const mockBnbMainnetTransactions: EthCertifiedTransaction[] =
			createMockEthCertifiedTransactions(2);

		const mockEthTransactions: EthCertifiedTransactionsData = {
			[ETHEREUM_TOKEN_ID]: mockEthMainnetTransactions,
			[SEPOLIA_TOKEN_ID]: mockSepoliaTransactions,
			[PEPE_TOKEN_ID]: mockErc20Transactions,
			[BASE_ETH_TOKEN_ID]: mockBaseMainnetTransactions,
			[BNB_MAINNET_TOKEN_ID]: mockBnbMainnetTransactions
		};

		const mockIcTransactionsUi: IcTransactionUi[] = createMockIcTransactionsUi(7);
		const mockIcTransactions: IcCertifiedTransactionsData = {
			[ICP_TOKEN_ID]: mockIcTransactionsUi.map((data) => ({ data, certified }))
		};

		const mockSolTransactionsUi: SolTransactionUi[] = createMockSolTransactionsUi(4);
		const mockSolTransactions: SolCertifiedTransactionsData = {
			[SOLANA_TOKEN_ID]: mockSolTransactionsUi.map((data) => ({ data, certified }))
		};

		const expectedBtcMainnetTransactions: AllTransactionUiWithCmp[] = [
			...mockBtcMainnetTransactions.map((transaction) => ({
				transaction,
				token: BTC_MAINNET_TOKEN,
				component: 'bitcoin' as const
			}))
		];

		const type = 'receive' as EthTransactionType;

		const expectedEthMainnetTransactions: AllTransactionUiWithCmp[] = [
			...mockEthMainnetTransactions.map(({ data: transaction }) => ({
				transaction: {
					...transaction,
					id: transaction.hash ?? '',
					type
				},
				token: ETHEREUM_TOKEN,
				component: 'ethereum' as const
			}))
		];

		const expectedSepoliaTransactions: AllTransactionUiWithCmp[] = [
			...mockSepoliaTransactions.map(({ data: transaction }) => ({
				transaction: {
					...transaction,
					id: transaction.hash ?? '',
					type
				},
				token: SEPOLIA_TOKEN,
				component: 'ethereum' as const
			}))
		];

		const expectedBaseMainnetTransactions: AllTransactionUiWithCmp[] = [
			...mockBaseMainnetTransactions.map(({ data: transaction }) => ({
				transaction: {
					...transaction,
					id: transaction.hash ?? '',
					type
				},
				token: BASE_ETH_TOKEN,
				component: 'ethereum' as const
			}))
		];

		const expectedBnbMainnetTransactions: AllTransactionUiWithCmp[] = [
			...mockBnbMainnetTransactions.map(({ data: transaction }) => ({
				transaction: {
					...transaction,
					id: transaction.hash ?? '',
					type
				},
				token: BNB_MAINNET_TOKEN,
				component: 'ethereum' as const
			}))
		];

		const expectedErc20Transactions: AllTransactionUiWithCmp[] = [
			...mockErc20Transactions.map(({ data: transaction }) => ({
				transaction: {
					...transaction,
					id: transaction.hash ?? '',
					type
				},
				token: PEPE_TOKEN,
				component: 'ethereum' as const
			}))
		];

		const expectedEthTransactions: AllTransactionUiWithCmp[] = [
			...expectedEthMainnetTransactions,
			...expectedSepoliaTransactions,
			...expectedErc20Transactions,
			...expectedBaseMainnetTransactions,
			...expectedBnbMainnetTransactions
		];

		const expectedIcTransactions: AllTransactionUiWithCmp[] = [
			...mockIcTransactionsUi.map((transaction) => ({
				transaction,
				token: ICP_TOKEN,
				component: 'ic' as const
			}))
		];

		const expectedSolTransactions: AllTransactionUiWithCmp[] = [
			...mockSolTransactionsUi.map((transaction) => ({
				transaction,
				token: SOLANA_TOKEN,
				component: 'solana' as const
			}))
		];

		const expectedTransactions: AllTransactionUiWithCmp[] = [
			...expectedBtcMainnetTransactions,
			...expectedEthTransactions,
			...expectedIcTransactions,
			...expectedSolTransactions
		];

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(ethEnv, 'SUPPORTED_ETHEREUM_NETWORK_IDS', 'get').mockImplementation(() => [
				ETHEREUM_NETWORK_ID,
				SEPOLIA_NETWORK_ID
			]);
		});

		describe('BTC transactions', () => {
			const tokens = [...btcTokens];

			const rest = {
				$ethTransactions: {},
				$ckEthMinterInfo: {},
				$ethAddress: undefined,
				$icTransactions: {},
				$solTransactions: {},
				$btcStatuses: undefined,
				$ckBtcPendingUtxosStore: undefined,
				$icPendingTransactionsStore: undefined,
				$ckBtcMinterInfoStore: undefined,
				$icTransactionsStore: undefined
			};

			it('should map BTC mainnet transactions correctly', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					...rest
				});

				expect(result).toHaveLength(mockBtcMainnetTransactions.length);
				expect(result).toEqual(expectedBtcMainnetTransactions);
			});

			it('should return an empty array if the BTC transactions store is not initialized', () => {
				const result = mapAllTransactionsUi({ tokens, $btcTransactions: undefined, ...rest });

				expect(result).toEqual([]);
			});

			it('should return an empty array if there are no transactions for BTC mainnet', () => {
				const mockBtcTransactions: BtcCertifiedTransactionsData = {
					[BTC_TESTNET_TOKEN_ID]: mockBtcTestnetTransactions.map((data) => ({ data, certified }))
				};

				const result = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					...rest
				});

				expect(result).toEqual([]);
			});
		});

		describe('ETH transactions', () => {
			const tokens = [...ethTokens, ...evmTokens];

			const rest = {
				$btcTransactions: undefined,
				$ckEthMinterInfo: {},
				$ethAddress: undefined,
				$icTransactions: {},
				$solTransactions: {},
				$btcStatuses: undefined,
				$ckBtcPendingUtxosStore: undefined,
				$icPendingTransactionsStore: undefined,
				$ckBtcMinterInfoStore: undefined,
				$icTransactionsStore: undefined
			};

			it('should map ETH transactions correctly', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$ethTransactions: mockEthTransactions,
					...rest
				});

				expect(result).toHaveLength(
					mockEthMainnetTransactions.length +
						mockSepoliaTransactions.length +
						mockErc20Transactions.length +
						mockBaseMainnetTransactions.length +
						mockBnbMainnetTransactions.length
				);
				expect(result).toEqual(expectedEthTransactions);
			});

			it('should return an empty array if the ETH transactions store is not initialized', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$ethTransactions: {},
					...rest
				});

				expect(result).toEqual([]);
			});

			it('should return an empty array if there are no transactions any of the tokens', () => {
				const tokens = [ETHEREUM_TOKEN, SEPOLIA_TOKEN];

				const mockEthTransactions: EthCertifiedTransactionsData = {
					[PEPE_TOKEN_ID]: mockErc20Transactions
				};

				const result = mapAllTransactionsUi({
					tokens,
					$ethTransactions: mockEthTransactions,
					...rest
				});

				expect(result).toEqual([]);
			});

			it('should map correctly if there are no transactions for some of the tokens', () => {
				const mockEthTransactions: EthCertifiedTransactionsData = {
					[PEPE_TOKEN_ID]: mockErc20Transactions
				};

				const result = mapAllTransactionsUi({
					tokens,
					$ethTransactions: mockEthTransactions,
					...rest
				});

				expect(result).toEqual(expectedErc20Transactions);
			});
		});

		describe('IC transactions', () => {
			const tokens = [...icTokens];

			const rest = {
				$btcTransactions: undefined,
				$ckEthMinterInfo: {},
				$ethTransactions: {},
				$ethAddress: undefined,
				$solTransactions: {},
				$btcStatuses: undefined,
				$ckBtcPendingUtxosStore: undefined,
				$icPendingTransactionsStore: undefined,
				$ckBtcMinterInfoStore: undefined
			};

			it('should map IC transactions correctly', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$icTransactionsStore: mockIcTransactions,
					...rest
				});

				expect(result).toHaveLength(mockIcTransactionsUi.length);
				expect(result).toEqual(expectedIcTransactions);
			});

			it('should return an empty array if the IC transactions store is not initialized', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$icTransactionsStore: undefined,
					...rest
				});

				expect(result).toEqual([]);
			});
		});

		describe('SOL transactions', () => {
			const tokens = [...solTokens];

			const rest = {
				$btcTransactions: undefined,
				$ckEthMinterInfo: {},
				$ethTransactions: {},
				$ethAddress: undefined,
				$icTransactions: {},
				$btcStatuses: undefined,
				$ckBtcPendingUtxosStore: undefined,
				$icPendingTransactionsStore: undefined,
				$ckBtcMinterInfoStore: undefined,
				$icTransactionsStore: undefined
			};

			it('should map SOL transactions correctly', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$solTransactions: mockSolTransactions,
					...rest
				});

				expect(result).toHaveLength(mockSolTransactionsUi.length);
				expect(result).toEqual(expectedSolTransactions);
			});

			it('should return an empty array if the SOL transactions store is not initialized', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$solTransactions: {},
					...rest
				});

				expect(result).toEqual([]);
			});
		});

		describe('mixed transactions', () => {
			it('should map all transactions correctly', () => {
				const result = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					$ethTransactions: mockEthTransactions,
					$ckEthMinterInfo: {},
					$ethAddress: undefined,
					$solTransactions: mockSolTransactions,
					$btcStatuses: undefined,
					$ckBtcPendingUtxosStore: undefined,
					$icPendingTransactionsStore: undefined,
					$ckBtcMinterInfoStore: undefined,
					$icTransactionsStore: mockIcTransactions
				});

				expect(result).toHaveLength(
					mockBtcMainnetTransactions.length +
						mockEthMainnetTransactions.length +
						mockSepoliaTransactions.length +
						mockErc20Transactions.length +
						mockIcTransactionsUi.length +
						mockSolTransactionsUi.length +
						mockBnbMainnetTransactions.length +
						mockBaseMainnetTransactions.length
				);

				expect(result).toEqual(expectedTransactions);
			});
		});

		describe('ETH transaction deduplication', () => {
			const duplicateHash = '0xduplicate123';

			const rest = {
				$btcTransactions: undefined,
				$ckEthMinterInfo: {},
				$ethAddress: undefined,
				$icTransactions: {},
				$solTransactions: {},
				$btcStatuses: undefined,
				$ckBtcPendingUtxosStore: undefined,
				$icPendingTransactionsStore: undefined,
				$ckBtcMinterInfoStore: undefined,
				$icTransactionsStore: undefined
			};

			it('should keep the ERC-20 transaction when native and ERC-20 share the same hash on the same network', () => {
				// A real ERC-20 transfer's native companion moved no value (it is only the gas/fee entry).
				const nativeTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash, value: ZERO },
					certified: false
				};
				const erc20Tx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash },
					certified: false
				};

				const result = mapAllTransactionsUi({
					tokens: [ETHEREUM_TOKEN, PEPE_TOKEN],
					$ethTransactions: {
						[ETHEREUM_TOKEN_ID]: [nativeTx],
						[PEPE_TOKEN_ID]: [erc20Tx]
					},
					...rest
				});

				expect(result).toHaveLength(1);
				expect(result[0].token).toBe(PEPE_TOKEN);
			});

			it('should keep the native leg when it moved value (e.g. a native→ERC-20 swap) sharing the hash', () => {
				// The native input of a swap shares its hash with the received-token transfer, but it is
				// a real transfer (non-zero value), so both legs must remain in the activity list.
				const nativeSwapLeg: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash },
					certified: false
				};
				const erc20ReceiveLeg: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash },
					certified: false
				};

				const result = mapAllTransactionsUi({
					tokens: [ETHEREUM_TOKEN, USDC_TOKEN],
					$ethTransactions: {
						[ETHEREUM_TOKEN_ID]: [nativeSwapLeg],
						[USDC_TOKEN_ID]: [erc20ReceiveLeg]
					},
					...rest
				});

				expect(result).toHaveLength(2);
				expect(result.map(({ token }) => token)).toEqual([ETHEREUM_TOKEN, USDC_TOKEN]);
			});

			it('should keep both transactions when they have different hashes', () => {
				const nativeTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: '0xhash1' },
					certified: false
				};
				const erc20Tx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: '0xhash2' },
					certified: false
				};

				const result = mapAllTransactionsUi({
					tokens: [ETHEREUM_TOKEN, PEPE_TOKEN],
					$ethTransactions: {
						[ETHEREUM_TOKEN_ID]: [nativeTx],
						[PEPE_TOKEN_ID]: [erc20Tx]
					},
					...rest
				});

				expect(result).toHaveLength(2);
			});

			it('should keep both transactions when they share the same hash but are on different networks', () => {
				const ethTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash },
					certified: false
				};
				const baseTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash },
					certified: false
				};

				const result = mapAllTransactionsUi({
					tokens: [ETHEREUM_TOKEN, BASE_ETH_TOKEN],
					$ethTransactions: {
						[ETHEREUM_TOKEN_ID]: [ethTx],
						[BASE_ETH_TOKEN_ID]: [baseTx]
					},
					...rest
				});

				expect(result).toHaveLength(2);
			});

			// A swap is deliberately two rows, one per side, each carrying its own token's icon and
			// balance change; what gets dropped is a token the transaction merely brushed.
			it('should keep one Solana row per token the transaction moved', () => {
				const solTx1: SolTransactionUi = {
					...createMockSolTransactionsUi(1)[0],
					id: 'same-id'
				};
				const solTx2: SolTransactionUi = {
					...createMockSolTransactionsUi(1)[0],
					id: 'same-id'
				};

				const result = mapAllTransactionsUi({
					tokens: [SOLANA_TOKEN, BONK_TOKEN],
					$solTransactions: {
						[SOLANA_TOKEN_ID]: [{ data: solTx1, certified: false }],
						[BONK_TOKEN_ID]: [{ data: solTx2, certified: false }]
					},
					$btcTransactions: undefined,
					$ckEthMinterInfo: {},
					$ethTransactions: {},
					$ethAddress: undefined,
					$btcStatuses: undefined,
					$ckBtcPendingUtxosStore: undefined,
					$icPendingTransactionsStore: undefined,
					$ckBtcMinterInfoStore: undefined,
					$icTransactionsStore: undefined
				});

				expect(result).toHaveLength(1);
			});

			// A transaction OISY could not reduce still moved what it moved. Keeping a single row,
			// arbitrarily the first, put an amount belonging to one token under a word that named
			// none of them.
			it('should keep a row per token an unreduced Solana transaction moved', () => {
				const netChanges = [
					{ delta: -60n, tokenAddress: BONK_TOKEN.address, decimals: 5 },
					{ delta: 5_000n }
				];

				const [base] = createMockSolTransactionsUi(1);

				const solTx: SolTransactionUi = {
					...base,
					id: 'same-id',
					summary: { kind: 'other' },
					netChanges
				};

				const result = mapAllTransactionsUi({
					tokens: [SOLANA_TOKEN, BONK_TOKEN],
					$solTransactions: {
						[SOLANA_TOKEN_ID]: [{ data: solTx, certified: false }],
						[BONK_TOKEN_ID]: [{ data: { ...solTx }, certified: false }]
					},
					$btcTransactions: undefined,
					$ckEthMinterInfo: {},
					$ethTransactions: {},
					$ethAddress: undefined,
					$btcStatuses: undefined,
					$ckBtcPendingUtxosStore: undefined,
					$icPendingTransactionsStore: undefined,
					$ckBtcMinterInfoStore: undefined,
					$icTransactionsStore: undefined
				});

				expect(result).toHaveLength(2);
			});

			// Records cached before the redesign carry a per-instruction id, so grouping on the id
			// would leave their duplicates in place; the signature is what makes them one transaction.
			it('should deduplicate rows that share a signature but not an id', () => {
				const [base] = createMockSolTransactionsUi(1);

				const result = mapAllTransactionsUi({
					tokens: [SOLANA_TOKEN, BONK_TOKEN],
					$solTransactions: {
						[SOLANA_TOKEN_ID]: [{ data: { ...base, id: 'legacy-0-program' }, certified: false }],
						[BONK_TOKEN_ID]: [{ data: { ...base, id: 'legacy-1-program' }, certified: false }]
					},
					$btcTransactions: undefined,
					$ckEthMinterInfo: {},
					$ethTransactions: {},
					$ethAddress: undefined,
					$btcStatuses: undefined,
					$ckBtcPendingUtxosStore: undefined,
					$icPendingTransactionsStore: undefined,
					$ckBtcMinterInfoStore: undefined,
					$icTransactionsStore: undefined
				});

				expect(result).toHaveLength(1);
			});

			// A swap moved both tokens, so both rows stay: each carries its own icon and balance
			// change, and a user scanning for one of them finds it on the row that names it.
			it('should keep both sides of a Solana swap as their own rows', () => {
				const swap: SolTransactionUi = {
					...createMockSolTransactionsUi(1)[0],
					id: 'swap-id',
					summary: {
						kind: 'swap',
						spent: { delta: -100_000n, tokenAddress: BONK_TOKEN.address, decimals: 5 },
						received: { delta: 1_000_000n }
					}
				};

				const result = mapAllTransactionsUi({
					tokens: [SOLANA_TOKEN, BONK_TOKEN],
					$solTransactions: {
						[SOLANA_TOKEN_ID]: [{ data: swap, certified: false }],
						[BONK_TOKEN_ID]: [{ data: swap, certified: false }]
					},
					$btcTransactions: undefined,
					$ckEthMinterInfo: {},
					$ethTransactions: {},
					$ethAddress: undefined,
					$btcStatuses: undefined,
					$ckBtcPendingUtxosStore: undefined,
					$icPendingTransactionsStore: undefined,
					$ckBtcMinterInfoStore: undefined,
					$icTransactionsStore: undefined
				});

				expect(result).toHaveLength(2);
			});

			it('should keep all non-native transactions and only remove the native one when multiple ERC-20 transfers share the same hash', () => {
				const sharedHash = duplicateHash;
				const nativeTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: sharedHash, value: ZERO },
					certified: false
				};
				const pepeTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: sharedHash },
					certified: false
				};
				const usdcTx: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: sharedHash },
					certified: false
				};

				const result = mapAllTransactionsUi({
					tokens: [ETHEREUM_TOKEN, PEPE_TOKEN, USDC_TOKEN],
					$ethTransactions: {
						[ETHEREUM_TOKEN_ID]: [nativeTx],
						[PEPE_TOKEN_ID]: [pepeTx],
						[USDC_TOKEN_ID]: [usdcTx]
					},
					...rest
				});

				expect(result).toHaveLength(2);
				expect(result.every(({ token }) => !isTokenEthereumNative(token))).toBeTruthy();
				expect(result.map(({ token }) => token)).toEqual([PEPE_TOKEN, USDC_TOKEN]);
			});

			it('should keep the native transaction if no non-native duplicate exists', () => {
				const nativeTx1: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: duplicateHash },
					certified: false
				};
				const nativeTx2: EthCertifiedTransaction = {
					data: { ...mockEthTransaction, hash: '0xunique' },
					certified: false
				};

				const result = mapAllTransactionsUi({
					tokens: [ETHEREUM_TOKEN],
					$ethTransactions: {
						[ETHEREUM_TOKEN_ID]: [nativeTx1, nativeTx2]
					},
					...rest
				});

				expect(result).toHaveLength(2);
			});
		});
	});

	describe('MicroTransactions', () => {
		const btcTokens = [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN];
		const ethTokens = [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN];
		const icTokens = [ICP_TOKEN];
		const solTokens = [SOLANA_TOKEN];
		const tokens = [...btcTokens, ...ethTokens, ...icTokens, ...solTokens];

		const mockBtcMainnetTransactions: BtcTransactionUi[] = createMockBtcTransactionsUi(3);
		const mockBtcTransactions: BtcCertifiedTransactionsData = {
			[BTC_MAINNET_TOKEN_ID]: mockBtcMainnetTransactions.map((data) => ({ data, certified: false }))
		};

		const mockEthMainnetTransactions: EthCertifiedTransaction[] =
			createMockEthCertifiedTransactions(5);
		const mockEthTransactions: EthCertifiedTransactionsData = {
			[ETHEREUM_TOKEN_ID]: mockEthMainnetTransactions
		};

		const mockIcTransactionsUi: IcTransactionUi[] = createMockIcTransactionsUi(7);
		const mockIcTransactions: IcCertifiedTransactionsData = {
			[ICP_TOKEN_ID]: mockIcTransactionsUi.map((data) => ({
				data: { ...data, type: 'receive' },
				certified: false
			}))
		};

		const rest = {
			$ckEthMinterInfo: {},
			$ethAddress: undefined,
			$solTransactions: {},
			$btcStatuses: undefined,
			$ckBtcPendingUtxosStore: undefined,
			$icPendingTransactionsStore: undefined,
			$ckBtcMinterInfoStore: undefined
		};

		afterEach(() => {
			getMockExchanges({ token: ICP_TOKEN, usd: 1 });
			getMockExchanges({ token: BTC_MAINNET_TOKEN, usd: 1 });
			getMockExchanges({ token: ETHEREUM_TOKEN, usd: 1 });
		});

		describe('filterReceivedMicroTransactions', () => {
			it('should filter all received micro transactions', () => {
				const transactions = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					$ethTransactions: mockEthTransactions,
					$icTransactionsStore: mockIcTransactions,
					...rest
				});

				let filteredTransactions = filterReceivedMicroTransactions({
					transactions,
					exchanges:
						getMockExchanges({ token: ICP_TOKEN, usd: 20000000000000000000000 }) ?? mockExchanges
				});

				expect(filteredTransactions).toHaveLength(7);

				filteredTransactions = filterReceivedMicroTransactions({
					transactions,
					exchanges:
						getMockExchanges({ token: BTC_MAINNET_TOKEN, usd: 20000000000000000000000 }) ??
						mockExchanges
				});

				expect(filteredTransactions).toHaveLength(10);
			});

			it('should filter only received micro transactions', () => {
				const mockIcSendTransactions: IcCertifiedTransactionsData = {
					[ICP_TOKEN_ID]: mockIcTransactionsUi.map((data) => ({ data, certified: false }))
				};

				const transactions = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					$ethTransactions: mockEthTransactions,
					$icTransactionsStore: mockIcSendTransactions,
					...rest
				});

				const filteredTransactions = filterReceivedMicroTransactions({
					transactions,
					exchanges:
						getMockExchanges({ token: BTC_MAINNET_TOKEN, usd: 20000000000000000000000 }) ??
						mockExchanges
				});

				expect(filteredTransactions).toHaveLength(10);
			});
		});

		describe('getReceivedMicroTransactions', () => {
			it('should get all received micro transactions', () => {
				const transactions = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					$ethTransactions: mockEthTransactions,
					$icTransactionsStore: undefined,
					...rest
				});

				let microTransactions = getReceivedMicroTransactions({
					transactions,
					exchanges:
						getMockExchanges({ token: ICP_TOKEN, usd: 20000000000000000000000 }) ?? mockExchanges
				});

				expect(microTransactions).toHaveLength(8);

				microTransactions = getReceivedMicroTransactions({
					transactions,
					exchanges:
						getMockExchanges({ token: BTC_MAINNET_TOKEN, usd: 20000000000000000000000 }) ??
						mockExchanges
				});

				expect(microTransactions).toHaveLength(5);
			});

			it('should get only received micro transactions', () => {
				const transactions = mapAllTransactionsUi({
					tokens,
					$btcTransactions: mockBtcTransactions,
					$ethTransactions: mockEthTransactions,
					$icTransactionsStore: undefined,
					...rest
				});

				const microTransactions = getReceivedMicroTransactions({
					transactions,
					exchanges:
						getMockExchanges({ token: BTC_MAINNET_TOKEN, usd: 20000000000000000000000 }) ??
						mockExchanges
				});

				expect(microTransactions).toHaveLength(5);
			});
		});
	});

	describe('sortTransactions', () => {
		const transaction1 = { timestamp: 1 } as AnyTransactionUi;
		const transaction2 = { timestamp: 2 } as AnyTransactionUi;
		const transaction3 = { timestamp: 3 } as AnyTransactionUi;
		const transactionWithNullTimestamp = { timestamp: undefined } as AnyTransactionUi;

		it('should sort transactions in descending order by timestamp', () => {
			const result = [transaction2, transaction1, transaction3].sort((a, b) =>
				sortTransactions({ transactionA: a, transactionB: b })
			);

			expect(result).toEqual([transaction3, transaction2, transaction1]);
		});

		it('should sort transactions with nullish timestamps last', () => {
			const result = [transaction1, transactionWithNullTimestamp, transaction2].sort((a, b) =>
				sortTransactions({ transactionA: a, transactionB: b })
			);

			expect(result).toEqual([transaction2, transaction1, transactionWithNullTimestamp]);
		});

		it('should place the received leg above the sent leg when timestamps tie', () => {
			const sent = { timestamp: 5, type: 'send' } as AnyTransactionUi;
			const received = { timestamp: 5, type: 'receive' } as AnyTransactionUi;

			// Deterministic regardless of input order: the received leg always ends up above the sent one.
			expect(
				[sent, received].sort((a, b) => sortTransactions({ transactionA: a, transactionB: b }))
			).toEqual([received, sent]);
			expect(
				[received, sent].sort((a, b) => sortTransactions({ transactionA: a, transactionB: b }))
			).toEqual([received, sent]);
		});

		it('should return 0 when both timestamps are nullish', () => {
			const a = { timestamp: undefined } as AnyTransactionUi;
			const b = { timestamp: undefined } as AnyTransactionUi;

			expect(sortTransactions({ transactionA: a, transactionB: b })).toBe(0);
			expect(sortTransactions({ transactionA: b, transactionB: a })).toBe(0);
		});
	});

	describe('isTransactionsStoreInitialized', () => {
		const mockParams = {
			transactionsStoreData: {
				[BTC_MAINNET_TOKEN_ID]: createMockBtcTransactionsUi(5).map((data) => ({
					data,
					certified: true
				})),
				[BTC_TESTNET_TOKEN_ID]: createMockBtcTransactionsUi(7).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
		};

		it('should return false when transactions store is nullish', () => {
			expect(
				isTransactionsStoreInitialized({ ...mockParams, transactionsStoreData: undefined })
			).toBeFalsy();
		});

		it('should return false when transactions store index does not match enabled tokens', () => {
			expect(
				isTransactionsStoreInitialized({
					...mockParams,
					tokens: [...mockParams.tokens, BTC_REGTEST_TOKEN]
				})
			).toBeFalsy();
		});

		it('should return true when transactions store index matches enabled tokens', () => {
			expect(isTransactionsStoreInitialized(mockParams)).toBeTruthy();
		});
	});

	describe('isTransactionsStoreNotInitialized', () => {
		const mockParams = {
			transactionsStoreData: {
				[BTC_MAINNET_TOKEN_ID]: createMockBtcTransactionsUi(5).map((data) => ({
					data,
					certified: true
				})),
				[BTC_TESTNET_TOKEN_ID]: createMockBtcTransactionsUi(7).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
		};

		it('should return true when transactions store is nullish', () => {
			expect(
				isTransactionsStoreNotInitialized({ ...mockParams, transactionsStoreData: undefined })
			).toBeTruthy();
		});

		it('should return true when transactions store index does not match enabled tokens', () => {
			expect(
				isTransactionsStoreNotInitialized({
					...mockParams,
					tokens: [...mockParams.tokens, BTC_REGTEST_TOKEN]
				})
			).toBeTruthy();
		});

		it('should return false when transactions store index matches enabled tokens', () => {
			expect(isTransactionsStoreNotInitialized(mockParams)).toBeFalsy();
		});
	});

	describe('isTransactionsStoreEmpty', () => {
		it('should return true when transactions store have no data', () => {
			expect(
				isTransactionsStoreEmpty({
					transactionsStoreData: {},
					tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
				})
			).toBeTruthy();
		});

		it('should return true when transactions store have no transactions for all the tokens', () => {
			expect(
				isTransactionsStoreEmpty({
					transactionsStoreData: {
						[BTC_MAINNET_TOKEN_ID]: [],
						[BTC_TESTNET_TOKEN_ID]: []
					},
					tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
				})
			).toBeTruthy();
		});

		it('should return true when transactions store is a mix of missing data and empty transactions', () => {
			expect(
				isTransactionsStoreEmpty({
					transactionsStoreData: {
						[BTC_MAINNET_TOKEN_ID]: [],
						[BTC_TESTNET_TOKEN_ID]: []
					},
					tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN, BTC_REGTEST_TOKEN]
				})
			).toBeTruthy();
		});

		it('should return false when there is at least one token with transactions', () => {
			expect(
				isTransactionsStoreEmpty({
					transactionsStoreData: {
						[BTC_MAINNET_TOKEN_ID]: createMockBtcTransactionsUi(5).map((data) => ({
							data,
							certified: true
						})),
						[BTC_TESTNET_TOKEN_ID]: []
					},
					tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
				})
			).toBeFalsy();
		});

		it('should return false when all tokens have transactions', () => {
			expect(
				isTransactionsStoreEmpty({
					transactionsStoreData: {
						[BTC_MAINNET_TOKEN_ID]: createMockBtcTransactionsUi(5).map((data) => ({
							data,
							certified: true
						})),
						[BTC_TESTNET_TOKEN_ID]: createMockBtcTransactionsUi(7).map((data) => ({
							data,
							certified: true
						}))
					},
					tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
				})
			).toBeFalsy();
		});
	});

	describe('areTransactionsStoresLoading', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		const mockBtcTransactionStoreData: {
			transactionsStoreData: BtcCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[BTC_MAINNET_TOKEN_ID]: createMockBtcTransactionsUi(5).map((data) => ({
					data,
					certified: true
				})),
				[BTC_TESTNET_TOKEN_ID]: createMockBtcTransactionsUi(7).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
		};
		const mockEthTransactionStoreData: {
			transactionsStoreData: EthCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[ETHEREUM_TOKEN_ID]: createMockEthCertifiedTransactions(9),
				[SEPOLIA_TOKEN_ID]: createMockEthCertifiedTransactions(7),
				[PEPE_TOKEN_ID]: createMockEthCertifiedTransactions(4)
			},
			tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
		};
		const mockIcTransactionStoreData: {
			transactionsStoreData: IcCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[ICP_TOKEN_ID]: createMockIcTransactionsUi(7).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [ICP_TOKEN]
		};
		const mockSolTransactionStoreData: {
			transactionsStoreData: SolCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[SOLANA_TOKEN_ID]: createMockSolTransactionsUi(4).map((data) => ({
					data,
					certified: true
				})),
				[BONK_TOKEN_ID]: createMockSolTransactionsUi(2).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [SOLANA_TOKEN, BONK_TOKEN]
		};

		it('should return true if all transactionsStoreData is nullish', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: undefined,
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: undefined,
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [] }
			]);

			expect(result).toBeTruthy();
		});

		it('should return true if some transactionsStoreData is nullish and the rest is empty', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: { [SOLANA_TOKEN_ID]: [], [BONK_TOKEN_ID]: [] },
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeTruthy();
		});

		it('should return true if all transactions stores are not initialized', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: {}, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeTruthy();
		});

		it('should return true if some transactions stores are not initialized and the rest is empty', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: [],
						[PEPE_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: {}, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeTruthy();
		});

		it('should return true if some transactions stores are nullish and the rest is empty', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: undefined,
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeTruthy();
		});

		it('should return true if some transactions stores are not initialized and the rest is empty or nullish', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeTruthy();
		});

		it('should return false if some transactions stores are partially initialized', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: createMockEthCertifiedTransactions(9),
						[SEPOLIA_TOKEN_ID]: createMockEthCertifiedTransactions(7)
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {
						[SOLANA_TOKEN_ID]: null
					},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: {}, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return true if some transactions stores are partially initialized but all of them are empty', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {
						[SOLANA_TOKEN_ID]: [],
						[BONK_TOKEN_ID]: []
					},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{
					transactionsStoreData: {
						[ICP_TOKEN_ID]: []
					},
					tokens: [ICP_TOKEN]
				}
			]);

			expect(result).toBeTruthy();
		});

		it('should return false if all transactions stores are empty but initialized and non-nullish', () => {
			const result = areTransactionsStoresLoading([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN]
				},
				{
					transactionsStoreData: {
						[ICP_TOKEN_ID]: []
					},
					tokens: [ICP_TOKEN]
				},
				{
					transactionsStoreData: {
						[SOLANA_TOKEN_ID]: [],
						[BONK_TOKEN_ID]: []
					},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				}
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if at least one transactions store is initialized and non-empty', () => {
			const result = areTransactionsStoresLoading([
				mockBtcTransactionStoreData,
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if all transactions stores are initialized and non-empty', () => {
			expect(
				areTransactionsStoresLoading([
					mockBtcTransactionStoreData,
					mockEthTransactionStoreData,
					mockIcTransactionStoreData,
					mockSolTransactionStoreData
				])
			).toBeFalsy();
		});

		it('should return false if there is at least one transactions store that is nullish', () => {
			expect(
				areTransactionsStoresLoading([
					mockBtcTransactionStoreData,
					mockEthTransactionStoreData,
					mockIcTransactionStoreData,
					mockSolTransactionStoreData,
					{
						transactionsStoreData: undefined,
						tokens: []
					}
				])
			).toBeFalsy();
		});

		it('should return false if there is at least one transactions store that is not initialized', () => {
			expect(
				areTransactionsStoresLoading([
					mockBtcTransactionStoreData,
					mockEthTransactionStoreData,
					mockIcTransactionStoreData,
					mockSolTransactionStoreData,
					{
						transactionsStoreData: {},
						tokens: []
					}
				])
			).toBeFalsy();
		});

		it('should return false if one of the tokens list is empty', () => {
			expect(
				areTransactionsStoresLoading([
					{
						transactionsStoreData: {
							[ETHEREUM_TOKEN_ID]: [],
							[SEPOLIA_TOKEN_ID]: []
						},
						tokens: []
					},
					{
						transactionsStoreData: {
							[ICP_TOKEN_ID]: []
						},
						tokens: [ICP_TOKEN]
					},
					{
						transactionsStoreData: {
							[SOLANA_TOKEN_ID]: [],
							[BONK_TOKEN_ID]: []
						},
						tokens: [SOLANA_TOKEN, BONK_TOKEN]
					}
				])
			).toBeFalsy();
		});

		it('should return false for an empty input array', () => {
			expect(areTransactionsStoresLoading([])).toBeFalsy();
		});
	});

	describe('areTransactionsStoresLoaded', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		const mockBtcTransactionStoreData: {
			transactionsStoreData: BtcCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[BTC_MAINNET_TOKEN_ID]: createMockBtcTransactionsUi(5).map((data) => ({
					data,
					certified: true
				})),
				[BTC_TESTNET_TOKEN_ID]: createMockBtcTransactionsUi(7).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN]
		};
		const mockEthTransactionStoreData: {
			transactionsStoreData: EthCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[ETHEREUM_TOKEN_ID]: createMockEthCertifiedTransactions(9),
				[SEPOLIA_TOKEN_ID]: createMockEthCertifiedTransactions(7),
				[PEPE_TOKEN_ID]: createMockEthCertifiedTransactions(4)
			},
			tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
		};
		const mockIcTransactionStoreData: {
			transactionsStoreData: IcCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[ICP_TOKEN_ID]: createMockIcTransactionsUi(7).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [ICP_TOKEN]
		};
		const mockSolTransactionStoreData: {
			transactionsStoreData: SolCertifiedTransactionsData;
			tokens: Token[];
		} = {
			transactionsStoreData: {
				[SOLANA_TOKEN_ID]: createMockSolTransactionsUi(4).map((data) => ({
					data,
					certified: true
				})),
				[BONK_TOKEN_ID]: createMockSolTransactionsUi(2).map((data) => ({
					data,
					certified: true
				}))
			},
			tokens: [SOLANA_TOKEN, BONK_TOKEN]
		};

		it('should return false if all transactionsStoreData is nullish', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: undefined,
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: undefined,
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if some transactionsStoreData is nullish and the rest is empty', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: { [SOLANA_TOKEN_ID]: [], [BONK_TOKEN_ID]: [] },
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if all transactions stores are not initialized', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: {}, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if some transactions stores are not initialized and the rest is empty', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: [],
						[PEPE_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: {}, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if some transactions stores are nullish and the rest is empty', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: undefined,
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if some transactions stores are not initialized and the rest is empty or nullish', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if some transactions stores are partially initialized', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: createMockEthCertifiedTransactions(9),
						[SEPOLIA_TOKEN_ID]: createMockEthCertifiedTransactions(7)
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {
						[SOLANA_TOKEN_ID]: null
					},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: {}, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return false if some transactions stores are partially initialized but all of them are empty', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {
						[SOLANA_TOKEN_ID]: [],
						[BONK_TOKEN_ID]: []
					},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{
					transactionsStoreData: {
						[ICP_TOKEN_ID]: []
					},
					tokens: [ICP_TOKEN]
				}
			]);

			expect(result).toBeFalsy();
		});

		it('should return true if all transactions stores are empty but initialized and non-nullish', () => {
			const result = areTransactionsStoresLoaded([
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN]
				},
				{
					transactionsStoreData: {
						[ICP_TOKEN_ID]: []
					},
					tokens: [ICP_TOKEN]
				},
				{
					transactionsStoreData: {
						[SOLANA_TOKEN_ID]: [],
						[BONK_TOKEN_ID]: []
					},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				}
			]);

			expect(result).toBeTruthy();
		});

		it('should return false if at least one transactions store is initialized and non-empty', () => {
			const result = areTransactionsStoresLoaded([
				mockBtcTransactionStoreData,
				{
					transactionsStoreData: {
						[ETHEREUM_TOKEN_ID]: [],
						[SEPOLIA_TOKEN_ID]: []
					},
					tokens: [ETHEREUM_TOKEN, SEPOLIA_TOKEN, PEPE_TOKEN]
				},
				{
					transactionsStoreData: {},
					tokens: [SOLANA_TOKEN, BONK_TOKEN]
				},
				{ transactionsStoreData: undefined, tokens: [ICP_TOKEN] }
			]);

			expect(result).toBeFalsy();
		});

		it('should return true if all transactions stores are initialized and non-empty', () => {
			expect(
				areTransactionsStoresLoaded([
					mockBtcTransactionStoreData,
					mockEthTransactionStoreData,
					mockIcTransactionStoreData,
					mockSolTransactionStoreData
				])
			).toBeTruthy();
		});

		it('should return true if there is at least one transactions store that is nullish', () => {
			expect(
				areTransactionsStoresLoaded([
					mockBtcTransactionStoreData,
					mockEthTransactionStoreData,
					mockIcTransactionStoreData,
					mockSolTransactionStoreData,
					{
						transactionsStoreData: undefined,
						tokens: []
					}
				])
			).toBeTruthy();
		});

		it('should return true if there is at least one transactions store that is not initialized', () => {
			expect(
				areTransactionsStoresLoaded([
					mockBtcTransactionStoreData,
					mockEthTransactionStoreData,
					mockIcTransactionStoreData,
					mockSolTransactionStoreData,
					{
						transactionsStoreData: {},
						tokens: []
					}
				])
			).toBeTruthy();
		});

		it('should return true if one of the tokens list is empty', () => {
			expect(
				areTransactionsStoresLoaded([
					{
						transactionsStoreData: {
							[ETHEREUM_TOKEN_ID]: [],
							[SEPOLIA_TOKEN_ID]: []
						},
						tokens: []
					},
					{
						transactionsStoreData: {
							[ICP_TOKEN_ID]: []
						},
						tokens: [ICP_TOKEN]
					},
					{
						transactionsStoreData: {
							[SOLANA_TOKEN_ID]: [],
							[BONK_TOKEN_ID]: []
						},
						tokens: [SOLANA_TOKEN, BONK_TOKEN]
					}
				])
			).toBeTruthy();
		});

		it('should return false for an empty input array', () => {
			expect(areTransactionsStoresLoaded([])).toBeFalsy();
		});
	});

	describe('getKnownDestinations', () => {
		it('should correctly return a single known destinations', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map((transaction) => ({
				...transaction,
				token: ICP_TOKEN
			}));
			const expectedIcKnownDestinations = {
				[icTransactionsUi[0].to as string]: {
					amounts: icTransactionsUi.map(({ value, token }) => ({ value, token })),
					timestamp: Number(icTransactionsUi[0].timestamp),
					address: icTransactionsUi[0].to
				}
			};

			expect(getKnownDestinations(icTransactionsUi)).toEqual(expectedIcKnownDestinations);
		});

		it('should correctly return multiple known destinations', () => {
			const icTransactionsUi1 = {
				...createMockIcTransactionsUi(1)[0],
				token: ICP_TOKEN
			};
			const icTransactionsUi2 = {
				...createMockIcTransactionsUi(1)[0],
				token: ICP_TOKEN,
				to: icTransactionsUi1.from
			};

			expect(getKnownDestinations([icTransactionsUi1, icTransactionsUi2])).toEqual({
				[icTransactionsUi1.to as string]: {
					amounts: [{ value: icTransactionsUi1.value, token: icTransactionsUi1.token }],
					timestamp: Number(icTransactionsUi1.timestamp),
					address: icTransactionsUi1.to
				},
				[icTransactionsUi2.to as string]: {
					amounts: [{ value: icTransactionsUi2.value, token: icTransactionsUi2.token }],
					timestamp: Number(icTransactionsUi2.timestamp),
					address: icTransactionsUi2.to
				}
			});
		});

		it('should correctly return multiple known destinations if a tx has "to" as an array', () => {
			const [mockTransaction] = createMockBtcTransactionsUi(1);
			const btcTransactionsUi = {
				...mockTransaction,
				type: 'send' as BtcTransactionType,
				to: [...(mockTransaction.to as string[]), mockTransaction.from] as string[],
				token: BTC_MAINNET_TOKEN
			};

			expect(getKnownDestinations([btcTransactionsUi])).toEqual({
				[btcTransactionsUi.to[0] as string]: {
					amounts: [{ value: btcTransactionsUi.value, token: btcTransactionsUi.token }],
					timestamp: Number(btcTransactionsUi.timestamp),
					address: btcTransactionsUi.to[0]
				},
				[btcTransactionsUi.to[1] as string]: {
					amounts: [{ value: btcTransactionsUi.value, token: btcTransactionsUi.token }],
					timestamp: Number(btcTransactionsUi.timestamp),
					address: btcTransactionsUi.to[1]
				}
			});
		});

		it('should correctly take the latest timestamp', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map(
				({ timestamp, ...rest }, index) => ({
					...rest,
					timestamp: (timestamp ?? ZERO) + BigInt(index),
					token: ICP_TOKEN
				})
			);
			const expectedIcKnownDestinations = {
				[icTransactionsUi[0].to as string]: {
					amounts: icTransactionsUi.map(({ value, token }) => ({ value, token })),
					timestamp: Number(icTransactionsUi[icTransactionsUi.length - 1].timestamp),
					address: icTransactionsUi[0].to
				}
			};

			expect(getKnownDestinations(icTransactionsUi)).toEqual(expectedIcKnownDestinations);
		});

		it('should correctly return an empty object if all txs do not have values', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map(({ value: _, ...rest }) => ({
				...rest,
				token: ICP_TOKEN,
				value: undefined
			}));

			expect(getKnownDestinations(icTransactionsUi)).toEqual({});
		});

		it('should correctly return an empty object if all txs have zero values', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map(({ value: _, ...rest }) => ({
				...rest,
				token: ICP_TOKEN,
				value: ZERO
			}));

			expect(getKnownDestinations(icTransactionsUi)).toEqual({});
		});

		it('should correctly return an empty object if all txs are receive', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map(({ type: _, ...rest }) => ({
				...rest,
				token: ICP_TOKEN,
				type: 'receive' as IcTransactionType
			}));

			expect(getKnownDestinations(icTransactionsUi)).toEqual({});
		});

		it('should ignore transfers that were pulled by a spender', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map((transaction) => ({
				...transaction,
				token: ICP_TOKEN,
				transferSpender: mockPrincipalText
			}));

			expect(getKnownDestinations(icTransactionsUi)).toEqual({});
		});

		it('should keep the destinations the user picked when a spender pulled other transfers', () => {
			const [userInitiated, spenderInitiated] = createMockIcTransactionsUi(2);

			const transactions = [
				{ ...userInitiated, token: ICP_TOKEN },
				{
					...spenderInitiated,
					token: ICP_TOKEN,
					to: mockPrincipalText2,
					transferSpender: mockPrincipalText
				}
			];

			expect(getKnownDestinations(transactions)).toEqual({
				[userInitiated.to as string]: {
					amounts: [{ value: userInitiated.value, token: ICP_TOKEN }],
					timestamp: Number(userInitiated.timestamp),
					address: userInitiated.to
				}
			});
		});

		it('should correctly return an empty object if all txs are approvals', () => {
			const icTransactionsUi = createMockIcTransactionsUi(7).map(({ type: _, ...rest }) => ({
				...rest,
				token: ICP_TOKEN,
				type: 'approve' as IcTransactionType,
				approveSpender: mockPrincipalText
			}));

			expect(getKnownDestinations(icTransactionsUi)).toEqual({});
		});

		// A burn has no recipient the user picked, so it is never a known destination, on
		// any ledger. Each burn below comes from the mapper OISY uses for it, so a mapper that
		// starts to type a burn otherwise is caught here.
		describe('burns', () => {
			const icrcBurn = mapIcrcTransaction({
				transaction: createMockIcrcBurnTransaction(),
				identity: mockIdentity
			});

			const topUp = mapCyclesLedgerTransaction({
				transaction: createMockIcrcBurnTransaction({
					memo: Uint8Array.from([
						0x81,
						0x4a,
						...Principal.fromText('ywcsb-maaaa-aaaai-q6k7a-cai').toUint8Array()
					])
				}),
				identity: mockIdentity
			});

			const ckBtcBurn = mapCkBTCTransaction({
				transaction: createMockIcrcBurnTransaction({
					memo: new Uint8Array(Cbor.encode([0, ['bc1qtest123', null, null]]))
				}),
				identity: mockIdentity,
				ledgerCanisterId: IC_CKBTC_LEDGER_CANISTER_ID,
				env: 'mainnet'
			});

			const ckEthBurn = mapCkEthereumTransaction({
				transaction: createMockIcrcBurnTransaction({
					memo: new Uint8Array(Cbor.encode([0, [new Uint8Array(20).fill(0xab)]]))
				}),
				identity: mockIdentity,
				ledgerCanisterId: IC_CKETH_LEDGER_CANISTER_ID,
				env: 'mainnet'
			});

			const icpBurn = mapIcpTransaction({
				transaction: {
					id: 1n,
					transaction: {
						memo: ZERO,
						icrc1_memo: [],
						operation: {
							Burn: { from: mockAccountIdentifierText, amount: { e8s: 100n }, spender: [] }
						},
						timestamp: [],
						created_at_time: []
					}
				},
				identity: mockIdentity
			});

			it('should give a top-up and the ckBTC and ckETH burns a destination', () => {
				expect(topUp.to).toBeDefined();
				expect(ckBtcBurn.to).toBeDefined();
				expect(ckEthBurn.to).toBeDefined();
			});

			it.each([
				{ name: 'an ICRC burn', burn: icrcBurn, token: mockValidIcrcToken },
				{ name: 'a top-up', burn: topUp, token: mockValidIcrcToken },
				{ name: 'a ckBTC burn', burn: ckBtcBurn, token: mockValidIcrcToken },
				{ name: 'a ckETH burn', burn: ckEthBurn, token: mockValidIcrcToken },
				{ name: 'an ICP burn', burn: icpBurn, token: ICP_TOKEN }
			])('should never list $name', ({ burn, token }) => {
				expect(burn.type).toBe('burn');
				expect(getKnownDestinations([{ ...burn, token }])).toEqual({});
			});
		});
	});

	describe('getEthKnownDestinations', () => {
		const tokens: Token[] = [
			ETHEREUM_TOKEN,
			USDC_TOKEN,
			PEPE_TOKEN,
			mockValidErc721Token,
			mockValidErc1155Token
		];

		const lookAlike = '0x1f07024baadbb532b58368f8881b4a10796ddc99';

		const transferData = (recipient: string): string =>
			new Interface(ERC20_ABI).encodeFunctionData('transfer', [recipient, 1_000_000n]);

		const ethSend = { ...mockEthTransaction, hash: '0x1', to: mockEthAddress2, timestamp: 100 };

		// The coin history row of a USDC send: the wallet calls `transfer` on the token contract.
		const walletUsdcTransfer = {
			...mockEthTransaction,
			hash: '0x2',
			to: USDC_TOKEN.address,
			value: ZERO,
			data: transferData(mockEthAddress3),
			timestamp: 200
		};

		// The USDC history row of the same send, as the token contract logs it.
		const usdcSend = {
			...mockEthTransaction,
			hash: '0x2',
			to: mockEthAddress3,
			value: 1_000_000n,
			timestamp: 200
		};

		const getDestinations = (transactions: EthCertifiedTransactionsData) =>
			getEthKnownDestinations({
				transactions,
				ckMinterInfo: { data: mockCkMinterInfo, certified: true },
				ethAddress: mockEthAddress,
				tokens,
				networkId: ETHEREUM_NETWORK_ID
			});

		it('should count a send of the network coin and a token send the wallet signed', () => {
			expect(
				getDestinations({
					[ETHEREUM_TOKEN_ID]: [
						{ data: ethSend, certified: false },
						{ data: walletUsdcTransfer, certified: false }
					],
					[USDC_TOKEN_ID]: [{ data: usdcSend, certified: false }]
				})
			).toEqual({
				[mockEthAddress2]: {
					amounts: [{ value: ethSend.value, token: ETHEREUM_TOKEN }],
					timestamp: ethSend.timestamp,
					address: mockEthAddress2
				},
				[mockEthAddress3]: {
					amounts: [{ value: usdcSend.value, token: USDC_TOKEN }],
					timestamp: usdcSend.timestamp,
					address: mockEthAddress3
				}
			});
		});

		it.each([
			{
				name: 'the wallet sent no transaction with its hash',
				walletTransaction: { ...walletUsdcTransfer, hash: '0x3' }
			},
			{
				name: 'its transaction was sent by someone else',
				walletTransaction: { ...walletUsdcTransfer, from: mockEthAddress2 }
			},
			{
				name: 'the wallet sent its transaction to another contract',
				walletTransaction: { ...walletUsdcTransfer, to: PEPE_TOKEN.address }
			},
			{
				name: 'its transaction transfers to another address',
				walletTransaction: { ...walletUsdcTransfer, data: transferData(lookAlike) }
			},
			{
				name: 'its transaction is not a transfer call',
				walletTransaction: { ...walletUsdcTransfer, data: '0xabcdef' }
			}
		])('should not count a token transfer from the user when $name', ({ walletTransaction }) => {
			expect(
				getDestinations({
					[ETHEREUM_TOKEN_ID]: [{ data: walletTransaction, certified: false }],
					[USDC_TOKEN_ID]: [{ data: usdcSend, certified: false }]
				})
			).toEqual({});
		});

		it('should not count an extra transfer the token logs inside a send the wallet signed', () => {
			const extraTransfer = { ...usdcSend, to: lookAlike, value: 1n };

			expect(
				getDestinations({
					[ETHEREUM_TOKEN_ID]: [{ data: walletUsdcTransfer, certified: false }],
					[USDC_TOKEN_ID]: [
						{ data: usdcSend, certified: false },
						{ data: extraTransfer, certified: false }
					]
				})
			).toEqual({
				[mockEthAddress3]: {
					amounts: [{ value: usdcSend.value, token: USDC_TOKEN }],
					timestamp: usdcSend.timestamp,
					address: mockEthAddress3
				}
			});
		});

		it('should count a token send that logs less than the call names', () => {
			const feeTakingSend = { ...usdcSend, value: 999_000n };

			expect(
				getDestinations({
					[ETHEREUM_TOKEN_ID]: [{ data: walletUsdcTransfer, certified: false }],
					[USDC_TOKEN_ID]: [{ data: feeTakingSend, certified: false }]
				})
			).toEqual({
				[mockEthAddress3]: {
					amounts: [{ value: feeTakingSend.value, token: USDC_TOKEN }],
					timestamp: feeTakingSend.timestamp,
					address: mockEthAddress3
				}
			});
		});

		it.each([
			{ name: 'an ERC-721 collection', token: mockValidErc721Token },
			{ name: 'an ERC-1155 collection', token: mockValidErc1155Token }
		])('should not count a transfer from the user listed by $name', ({ token }) => {
			expect(
				getDestinations({
					[ETHEREUM_TOKEN_ID]: [
						{ data: { ...walletUsdcTransfer, to: token.address }, certified: false }
					],
					[token.id]: [{ data: usdcSend, certified: false }]
				})
			).toEqual({});
		});

		it('should leave a destination known from a fungible send unchanged by a later collection transfer to it', () => {
			const collectionTransfer = { ...ethSend, hash: '0x3', value: 2500n, timestamp: 300 };

			expect(
				getDestinations({
					[ETHEREUM_TOKEN_ID]: [{ data: ethSend, certified: false }],
					[mockValidErc1155Token.id]: [{ data: collectionTransfer, certified: false }]
				})
			).toEqual({
				[mockEthAddress2]: {
					amounts: [{ value: ethSend.value, token: ETHEREUM_TOKEN }],
					timestamp: ethSend.timestamp,
					address: mockEthAddress2
				}
			});
		});
	});

	describe('getIcKnownDestinations', () => {
		const [{ ledgerCanisterId: snsLedgerCanisterId, indexCanisterId: snsIndexCanisterId }] =
			SNS_BUILTIN_TOKENS;

		const snsToken: IcToken = {
			...mockValidIcrcToken,
			id: parseTokenId('SnsTokenId'),
			ledgerCanisterId: snsLedgerCanisterId,
			indexCanisterId: snsIndexCanisterId
		};

		const otherToken: IcToken = {
			...mockValidIcrcToken,
			id: parseTokenId('OtherTokenId'),
			ledgerCanisterId: 'qhbym-qaaaa-aaaaa-aaafq-cai',
			indexCanisterId: 'qsgjb-riaaa-aaaaa-aaaga-cai'
		};

		const secondOtherToken: IcToken = {
			...mockValidIcrcToken,
			id: parseTokenId('SecondOtherTokenId'),
			ledgerCanisterId: 'rrkah-fqaaa-aaaaa-aaaaq-cai',
			indexCanisterId: 'renrk-eyaaa-aaaaa-aaada-cai'
		};

		const dip20Token: IcToken = {
			...mockValidDip20Token,
			ledgerCanisterId: 'rdmx6-jaaaa-aaaaa-aaadq-cai'
		};

		const tokens: Token[] = [ICP_TOKEN, snsToken, otherToken, secondOtherToken, dip20Token];

		const sendTo = (to: string): IcCertifiedTransaction => ({
			certified: true,
			data: { ...createCertifiedIcTransactionUiMock(to).data, to }
		});

		const transactions: IcCertifiedTransactionsData = {
			[ICP_TOKEN_ID]: [sendTo('icp-destination')],
			[snsToken.id]: [sendTo('sns-destination')],
			[otherToken.id]: [sendTo('other-destination')],
			[secondOtherToken.id]: [sendTo('second-other-destination')],
			[dip20Token.id]: [sendTo('dip20-destination')]
		};

		const ledgerIndexes: IcrcLedgerIndexStoreData = {
			[otherToken.ledgerCanisterId]: otherToken.indexCanisterId ?? null,
			[secondOtherToken.ledgerCanisterId]: secondOtherToken.indexCanisterId ?? null
		};

		const getDestinations = ({
			token,
			tokens: availableTokens = tokens,
			ledgerIndexes: availableLedgerIndexes = ledgerIndexes
		}: {
			token: Token;
			tokens?: Token[];
			ledgerIndexes?: IcrcLedgerIndexStoreData;
		}): string[] =>
			Object.keys(
				getIcKnownDestinations({
					transactions,
					tokens: availableTokens,
					token,
					identity: null,
					ledgerIndexes: availableLedgerIndexes
				})
			).sort();

		it('should count only the ICP history for an ICP send', () => {
			expect(getDestinations({ token: ICP_TOKEN })).toEqual(['icp-destination']);
		});

		it('should count the history of a listed SNS token for a send of that token', () => {
			expect(getDestinations({ token: snsToken })).toEqual(['sns-destination']);
		});

		it('should count the history of a listed SNS token for a send of another token', () => {
			expect(getDestinations({ token: otherToken })).toEqual([
				'other-destination',
				'sns-destination'
			]);
		});

		it('should leave out the history of an unlisted token for a send of another token', () => {
			expect(getDestinations({ token: secondOtherToken })).toEqual([
				'second-other-destination',
				'sns-destination'
			]);
		});

		it('should leave out the own history of a token whose ledger names another index', () => {
			expect(
				getDestinations({
					token: otherToken,
					ledgerIndexes: {
						...ledgerIndexes,
						[otherToken.ledgerCanisterId]: secondOtherToken.indexCanisterId ?? null
					}
				})
			).toEqual(['sns-destination']);
		});

		it('should leave out the own history of a token whose ledger names no index', () => {
			expect(
				getDestinations({
					token: otherToken,
					ledgerIndexes: { ...ledgerIndexes, [otherToken.ledgerCanisterId]: null }
				})
			).toEqual(['sns-destination']);
		});

		it('should leave out the own history of a token whose ledger was not asked', () => {
			expect(getDestinations({ token: otherToken, ledgerIndexes: {} })).toEqual([
				'sns-destination'
			]);
		});

		it('should count the own history of a DIP20 token for a send of that token', () => {
			expect(getDestinations({ token: dip20Token })).toEqual([
				'dip20-destination',
				'sns-destination'
			]);
		});

		it('should leave out the history of a DIP20 token for a send of another token', () => {
			expect(getDestinations({ token: otherToken })).not.toContain('dip20-destination');
		});

		it('should leave out transactions that are not certified', () => {
			const notCertified = (to: string): IcCertifiedTransaction => ({
				...sendTo(to),
				certified: false
			});

			const destinations = (token: Token): string[] =>
				Object.keys(
					getIcKnownDestinations({
						transactions: {
							[ICP_TOKEN_ID]: [sendTo('icp-destination'), notCertified('icp-not-certified')],
							[snsToken.id]: [notCertified('sns-not-certified')],
							[otherToken.id]: [notCertified('other-not-certified')]
						},
						tokens,
						token,
						identity: null,
						ledgerIndexes
					})
				);

			expect(destinations(ICP_TOKEN)).toEqual(['icp-destination']);
			expect(destinations(otherToken)).toEqual([]);
		});

		describe('with a listed ledger read from another index', () => {
			const snsTokenWithOtherIndex: IcToken = {
				...snsToken,
				indexCanisterId: otherToken.indexCanisterId
			};

			const tokensWithOtherIndex: Token[] = [
				ICP_TOKEN,
				snsTokenWithOtherIndex,
				otherToken,
				secondOtherToken,
				dip20Token
			];

			it('should leave out its history for a send of another token', () => {
				expect(
					getDestinations({
						token: otherToken,
						tokens: tokensWithOtherIndex,
						ledgerIndexes: {
							...ledgerIndexes,
							[snsLedgerCanisterId]: otherToken.indexCanisterId ?? null
						}
					})
				).toEqual(['other-destination']);
			});

			it('should count its own history when its ledger names that index', () => {
				expect(
					getDestinations({
						token: snsTokenWithOtherIndex,
						tokens: tokensWithOtherIndex,
						ledgerIndexes: {
							...ledgerIndexes,
							[snsLedgerCanisterId]: otherToken.indexCanisterId ?? null
						}
					})
				).toEqual(['sns-destination']);
			});

			it('should leave out its own history when its ledger does not name that index', () => {
				expect(
					getDestinations({
						token: snsTokenWithOtherIndex,
						tokens: tokensWithOtherIndex
					})
				).toEqual([]);
			});
		});
	});

	describe('findOldestTransaction', () => {
		const icTransactions: IcTransactionUi[] = createMockIcTransactionsUi(17).map(
			(transaction, index) => ({
				...transaction,
				timestamp: 100n + BigInt(index)
			})
		);
		const solTransactions: SolTransactionUi[] = createMockSolTransactionsUi(19).map(
			(transaction, index) => ({
				...transaction,
				timestamp: 200n + BigInt(index)
			})
		);

		const mockTransactions: (IcTransactionUi | SolTransactionUi)[] = [
			...[...solTransactions].reverse(),
			...[...icTransactions].reverse()
		];

		const [expectedOldestTransaction] = icTransactions;

		it('should return undefined if no transactions are provided', () => {
			expect(findOldestTransaction([])).toBeUndefined();
		});

		it('should return the last transaction in the newest-first list', () => {
			expect(findOldestTransaction(mockTransactions)).toStrictEqual(expectedOldestTransaction);
		});

		it('should return the oldest transaction of a list that is not in order', () => {
			// A store holds a worker's page, the local cache and the pages loaded on demand, and
			// nothing sorts the result, so the newest can sit at the end.
			const [newest, ...older] = [...icTransactions].reverse();

			expect(findOldestTransaction([...older, newest])).toStrictEqual(expectedOldestTransaction);
		});

		it('should return the last transaction in the list if oldest timestamps are tied', () => {
			const tiedOldestTransactions: IcTransactionUi[] = icTransactions.map((transaction) => ({
				...transaction,
				id: `${transaction.id}-new`,
				timestamp: expectedOldestTransaction.timestamp
			}));
			const expectedCursor = tiedOldestTransactions[tiedOldestTransactions.length - 1];

			expect(findOldestTransaction([...mockTransactions, ...tiedOldestTransactions])).toStrictEqual(
				expectedCursor
			);
		});

		it('should handle mixed timestamp between number, bigint and undefined', () => {
			const transactionsWithNumber: IcTransactionUi[] = createMockIcTransactionsUi(17).map(
				(transaction, index) => ({
					...transaction,
					timestamp: 1n + BigInt(index)
				})
			);
			const transactionsWitUndefined: SolTransactionUi[] = createMockSolTransactionsUi(17).map(
				(transaction) => ({
					...transaction,
					timestamp: undefined
				})
			);

			const expectedTransaction = transactionsWitUndefined[transactionsWitUndefined.length - 1];

			expect(
				findOldestTransaction([
					...mockTransactions,
					...transactionsWithNumber,
					...transactionsWitUndefined
				])
			).toStrictEqual(expectedTransaction);
		});
	});
});

describe('mapAllTransactionsUi - XRP', () => {
	const rest = {
		$btcTransactions: undefined,
		$ethTransactions: {},
		$ckEthMinterInfo: {},
		$ethAddress: undefined,
		$solTransactions: {},
		$btcStatuses: undefined,
		$ckBtcPendingUtxosStore: undefined,
		$icPendingTransactionsStore: undefined,
		$ckBtcMinterInfoStore: undefined,
		$icTransactionsStore: undefined
	};

	const mockXrpTransaction: XrpTransactionUi = {
		id: 'HASH1',
		type: 'receive',
		status: 'confirmed',
		value: 5_000_000n,
		from: 'rSender',
		to: 'rReceiver',
		timestamp: 1n
	};

	it('maps XRP transactions tagged with the xrp component', () => {
		const result = mapAllTransactionsUi({
			tokens: [XRP_TOKEN],
			$xrpTransactions: { [XRP_TOKEN_ID]: [{ data: mockXrpTransaction, certified: false }] },
			...rest
		});

		expect(result).toEqual([
			{ transaction: mockXrpTransaction, token: XRP_TOKEN, component: 'xrp' }
		]);
	});

	it('returns an empty array when the XRP transactions store is not initialized', () => {
		expect(
			mapAllTransactionsUi({ tokens: [XRP_TOKEN], $xrpTransactions: undefined, ...rest })
		).toEqual([]);
	});
});
