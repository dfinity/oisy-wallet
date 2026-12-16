import { alchemyProviders } from '$eth/providers/alchemy.providers';
import { reloadEthereumBalance } from '$eth/services/eth-balance.services';
import { reloadEthereumTransactions } from '$eth/services/eth-transactions.services';
import { nativeTokenOf } from '$eth/services/native-balance.services';
import { ethTransactionsStore } from '$eth/stores/eth-transactions.store';
import { isTokenErc20 } from '$eth/utils/erc20.utils';
import { isSupportedEthTokenId } from '$eth/utils/eth.utils';
import { decodeErc20AbiDataValue } from '$eth/utils/transactions.utils';
import { isSupportedEvmNativeTokenId } from '$evm/utils/native-token.utils';
import { i18n } from '$lib/stores/i18n.store';
import type { NullishIdentity } from '$lib/types/identity';
import type { Token } from '$lib/types/token';
import { consoleError } from '$lib/utils/console.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { assertIsNetworkEthereum } from '$lib/utils/network.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { TransactionResponse } from 'ethers/providers';
import { get } from 'svelte/store';
import { TransactionNotFoundError } from 'viem';

export const processTransactionSent = async ({
	identity,
	token,
	transaction,
	value
}: {
	identity: NullishIdentity;
	token: Token;
	transaction: TransactionResponse;
	// The amount of an ERC-20 the transaction moves, required where its calldata is not a transfer
	// to read it from: a swap contract's arguments decoded as `(address, uint256)` give an offset or
	// throw.
	value?: bigint;
}) => {
	if (isSupportedEthTokenId(token.id) || isSupportedEvmNativeTokenId(token.id)) {
		await processEthTransaction({ identity, hash: transaction.hash, token });
		return;
	}

	await processErc20Transaction({
		identity,
		hash: transaction.hash,
		// We adapt the value for display purpose because the transaction we get has an ETH value of 0x00
		value: value ?? decodeErc20AbiDataValue({ data: transaction.data }),
		token,
		type: 'pending'
	});
};

export const processEthTransaction = async (params: {
	identity: NullishIdentity;
	hash: string;
	token: Token;
}) => await processPendingTransaction(params);

export const processErc20Transaction = async ({
	type,
	...rest
}: {
	identity: NullishIdentity;
	hash: string;
	value: bigint;
	token: Token;
	type: 'pending' | 'mined';
}) => {
	if (type === 'mined') {
		await processMinedTransaction({ ...rest });
		return;
	}

	await processPendingTransaction({ ...rest });
};

const processPendingTransaction = async ({
	identity,
	hash,
	token,
	value
}: {
	identity: NullishIdentity;
	hash: string;
	token: Token;
	value?: bigint;
}) => {
	const {
		id: tokenId,
		network: { id: networkId }
	} = token;

	const { getTransaction, wait } = alchemyProviders(networkId);

	// Viem throws for a transaction it cannot find rather than returning `null`.
	const transaction = await getTransaction(hash).catch((err: unknown) => {
		if (err instanceof TransactionNotFoundError) {
			return null;
		}

		throw err;
	});

	if (isNullish(transaction)) {
		// The provider searches in the transaction pool for pending transactions. But that does not guarantee that it found it.
		// For example, for Base network, it does not work.
		// So, for now, we do not show the toast error, just a console error.
		// TODO: implement a better way to handle this, trying to check if it can be improved to show Base pending transactions too
		consoleError(
			replacePlaceholders(get(i18n).transaction.error.failed_get_transaction, {
				$hash: hash
			})
		);
		return;
	}

	const { to, ...rest } = transaction;

	ethTransactionsStore.add({
		tokenId,
		transactions: [
			{
				data: {
					...rest,
					// For ERC20 pending transactions, we noticed that the `to` field is not correct, since it shows the token address instead of the recipient address.
					// To avoid confusion on the user side, we prefer not to display the `to` field for ERC20 pending transactions.
					...(!isTokenErc20(token) && { to }),
					pendingTimestamp: Date.now(),
					...(nonNullish(value) && { value })
				},
				// We set the certified property to false because we don't have a way to certify ERC20 transactions for now.
				certified: false
			}
		]
	});

	const status = await wait(hash);

	// The history leaves out a transaction that reverted, so no reload would replace its pending row.
	if (status === 'reverted') {
		ethTransactionsStore.cleanUp({ tokenId, transactionIds: [hash] });
	}

	await processMinedTransaction({ identity, token });
};

// At some point in the past, we were fetching the transactions from the provider. But, with ERC20 transactions,
// we noticed that, even if the transaction is mined, the source or the destination address is not
// the real address, but the token address. That gave wrong data in the UI.
// So, we decided to call the service that reloads all transactions.
const processMinedTransaction = async ({
	identity,
	token
}: {
	identity: NullishIdentity;
	token: Token;
}) => {
	const { id: tokenId, standard, network } = token;

	assertIsNetworkEthereum(network);

	const { id: networkId, chainId } = network;

	await reloadEthereumTransactions({ identity, tokenId, networkId, chainId, standard });

	// Reload balance as a transaction has been mined.
	//
	// The gas is paid in the network's native coin whatever the transaction moved, so an ERC-20
	// transfer leaves that balance overstated as well, not only the balance of the token it sent.
	// Nothing else corrects it until the next balance poll, and in that window "Max" prices a native
	// send against a balance that still holds the gas already spent: the amount plus the gas it
	// reserves exceeds what the account has, and the chain rejects the transaction outright rather
	// than trimming it.
	const nativeToken = nativeTokenOf(networkId);

	const tokensToReload: Token[] = [
		token,
		...(nonNullish(nativeToken) && nativeToken.id !== tokenId ? [nativeToken] : [])
	];

	await Promise.all(tokensToReload.map((tokenToReload) => reloadEthereumBalance(tokenToReload)));
};
