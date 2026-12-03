import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import type { AlchemyProvider } from '$eth/providers/alchemy.providers';
import * as alchemyProvidersLib from '$eth/providers/alchemy.providers';
import * as ethBalanceServices from '$eth/services/eth-balance.services';
import {
	processErc20Transaction,
	processEthTransaction
} from '$eth/services/eth-transaction.services';
import * as ethTransactionsServices from '$eth/services/eth-transactions.services';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress, mockEthAddress2 } from '$tests/mocks/eth.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { get } from 'svelte/store';
import { TransactionNotFoundError } from 'viem';
import { mock } from 'vitest-mock-extended';

describe('eth-transaction.services', () => {
	describe('processErc20Transaction', () => {
		const hash = '0x5f97b634e4173d1b167c23386b677976a8d807b91eefe9e407b0025cff4fe441';

		const processMined = (token: Parameters<typeof processErc20Transaction>[0]['token']) =>
			processErc20Transaction({
				identity: mockIdentity,
				hash,
				value: 1n,
				token,
				type: 'mined'
			});

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(ethTransactionsServices, 'reloadEthereumTransactions').mockResolvedValue({
				success: true
			});
			vi.spyOn(ethBalanceServices, 'reloadEthereumBalance').mockResolvedValue({ success: true });
		});

		it('reloads the native balance too, since the mined transfer paid its gas out of it', async () => {
			await processMined(mockValidErc20Token);

			expect(ethBalanceServices.reloadEthereumBalance).toHaveBeenCalledTimes(2);

			expect(ethBalanceServices.reloadEthereumBalance).toHaveBeenCalledWith(mockValidErc20Token);

			expect(ethBalanceServices.reloadEthereumBalance).toHaveBeenCalledWith(ETHEREUM_TOKEN);
		});

		it('reloads the balance once when the token that was sent is the native one', async () => {
			await processMined(ETHEREUM_TOKEN);

			expect(ethBalanceServices.reloadEthereumBalance).toHaveBeenCalledExactlyOnceWith(
				ETHEREUM_TOKEN
			);
		});

		it('reloads the transactions of the token that was sent', async () => {
			await processMined(mockValidErc20Token);

			expect(ethTransactionsServices.reloadEthereumTransactions).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				tokenId: mockValidErc20Token.id,
				networkId: ETHEREUM_NETWORK.id,
				chainId: ETHEREUM_NETWORK.chainId,
				standard: mockValidErc20Token.standard
			});
		});

		describe('a pending transaction', () => {
			const getTransaction = vi.fn();
			const wait = vi.fn();

			const processPending = () =>
				processErc20Transaction({
					identity: mockIdentity,
					hash,
					value: 1n,
					token: mockValidErc20Token,
					type: 'pending'
				});

			beforeEach(() => {
				vi.spyOn(alchemyProvidersLib, 'alchemyProviders').mockReturnValue({
					getTransaction,
					wait
				} as unknown as AlchemyProvider);
			});

			// Viem throws where the provider's own contract says `null`: Base often does not see a
			// transaction just broadcast.
			it('should skip one the provider cannot find yet, rather than reject', async () => {
				getTransaction.mockRejectedValue(new TransactionNotFoundError({ hash }));

				await expect(processPending()).resolves.toBeUndefined();

				expect(wait).not.toHaveBeenCalled();
			});

			it('should reject any other failure to read it', async () => {
				const err = new Error('rpc down');

				getTransaction.mockRejectedValue(err);

				await expect(processPending()).rejects.toThrow(err);
			});
		});
	});

	describe('processEthTransaction', () => {
		const hash = '0x5f97b634e4173d1b167c23386b677976a8d807b91eefe9e407b0025cff4fe441';

		const getTransaction = vi.fn();
		const wait = vi.fn();

		const rows = () => get(ethTransactionsStore)?.[ETHEREUM_TOKEN.id];

		beforeEach(() => {
			vi.clearAllMocks();

			ethTransactionsStore.reset(ETHEREUM_TOKEN.id);

			vi.spyOn(alchemyProvidersLib, 'alchemyProviders').mockReturnValue(
				mock<AlchemyProvider>({ getTransaction, wait })
			);
			vi.spyOn(ethTransactionsServices, 'reloadEthereumTransactions').mockResolvedValue({
				success: true
			});
			vi.spyOn(ethBalanceServices, 'reloadEthereumBalance').mockResolvedValue({ success: true });

			getTransaction.mockResolvedValue({ hash, from: mockEthAddress, to: mockEthAddress2 });
		});

		it('should drop the pending row of a transaction that reverted', async () => {
			wait.mockResolvedValue('reverted');

			await processEthTransaction({ identity: mockIdentity, hash, token: ETHEREUM_TOKEN });

			expect(rows()).toEqual([]);
			expect(ethBalanceServices.reloadEthereumBalance).toHaveBeenCalledExactlyOnceWith(
				ETHEREUM_TOKEN
			);
		});

		it('should leave the pending row of a transaction that succeeded to the reload', async () => {
			wait.mockResolvedValue('success');

			await processEthTransaction({ identity: mockIdentity, hash, token: ETHEREUM_TOKEN });

			expect(rows()).toEqual([
				expect.objectContaining({ data: expect.objectContaining({ hash }) })
			]);
		});
	});
});
