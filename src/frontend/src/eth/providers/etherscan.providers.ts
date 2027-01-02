import { SUPPORTED_EVM_NETWORKS } from '$env/networks/networks-evm/networks.evm.env';
import { SUPPORTED_ETHEREUM_NETWORKS } from '$env/networks/networks.eth.env';
import { ETHERSCAN_API_KEY } from '$env/rest/etherscan.env';
import type { EthAddress } from '$eth/types/address';
import type { Erc1155Token } from '$eth/types/erc1155';
import type { Erc20Token } from '$eth/types/erc20';
import type { Erc4626Token } from '$eth/types/erc4626';
import type { Erc721Token } from '$eth/types/erc721';
import type { EtherscanProviderTokenId } from '$eth/types/etherscan-token';
import type {
	EtherscanHistoryAction,
	EtherscanHistoryCursor,
	EtherscanHistoryPage,
	EtherscanProviderErc1155TokenTransferTransaction,
	EtherscanProviderErc721TokenTransferTransaction,
	EtherscanProviderInternalTransaction,
	EtherscanProviderTokenTransferTransaction,
	EtherscanProviderTransaction
} from '$eth/types/etherscan-transaction';
import type { EthereumChainId } from '$eth/types/network';
import { frontendApiKey } from '$lib/services/frontend-api-keys.services';
import { i18n } from '$lib/stores/i18n.store';
import type { Address } from '$lib/types/address';
import type { NetworkId } from '$lib/types/network';
import type { NftId } from '$lib/types/nft';
import type { Transaction } from '$lib/types/transaction';
import { consoleWarn } from '$lib/utils/console.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { parseNftId } from '$lib/validation/nft.validation';
import { assertNonNullish, isNullish, nonNullish } from '@dfinity/utils';
import {
	EtherscanProvider as EtherscanProviderLib,
	Network,
	type BlockTag
} from 'ethers/providers';
import { FetchRequest } from 'ethers/utils';
import { get } from 'svelte/store';

interface TransactionsParams {
	address: EthAddress;
	startBlock?: BlockTag;
	endBlock?: BlockTag;
	sort?: 'asc' | 'desc';
}

// The single method of `EtherscanProviderLib` this module uses. Declaring it keeps the fallback
// below honest: anything more the wrapper starts calling has to be implemented there too.
interface EtherscanFetcher {
	// Generic rather than `unknown` to match `EtherscanProviderLib.fetch`, whose `any` lets each
	// call site below declare the shape it expects. The response is unvalidated either way — the
	// library does not check it against a schema, and neither does the fallback.
	fetch: <T>({ module, params }: { module: string; params: Record<string, unknown> }) => Promise<T>;
}

const ETHERSCAN_V2_API_URL = 'https://api.etherscan.io/v2/api';

// Mirrors the library's own `THROTTLE` (`provider-etherscan.js`): how long to stall before
// retrying a request Etherscan answered with a rate-limit payload.
const ETHERSCAN_THROTTLE_MS = 2000;

// The key the backend holds, so that it can be rotated without a release, or the one built into
// the frontend while the backend has none.
const etherscanApiKey = (): Promise<string | undefined> =>
	frontendApiKey({ name: 'etherscan_api_key', fallback: ETHERSCAN_API_KEY });

/**
 * Etherscan transport for a chain `ethers` does not list.
 *
 * `EtherscanProviderLib`'s constructor asserts the chain id against a hardcoded array in
 * `provider-etherscan.js`, and that array trails new chains — Robinhood Chain (4663) is absent.
 * The assert is the only chain-specific thing in it: Etherscan v2 serves every chain from one
 * host selected by a `chainid` query parameter, and ethers' own `getBaseUrl` is documented as
 * deprecated and unused for v2. `Network.register` does not help, because the assert reads the
 * literal array rather than the network registry.
 *
 * So the URL is built the same way ethers builds it, over the same `FetchRequest`, and with the
 * same rate-limit `processFunc` — the throttling behaviour has to be mirrored deliberately, not
 * merely inherited from `FetchRequest`, because Etherscan reports throttling as a 200.
 *
 * Only the non-`proxy` response shape is handled, because that is all this module asks for;
 * `proxy` would need the JSON-RPC envelope checks as well.
 */
class EtherscanV2Provider implements EtherscanFetcher {
	constructor(private readonly chainId: EthereumChainId) {}

	fetch = async <T>({
		module,
		params
	}: {
		module: string;
		params: Record<string, unknown>;
	}): Promise<T> => {
		const apiKey = await etherscanApiKey();

		if (!apiKey) {
			throw new Error('Etherscan API key is not configured: set VITE_ETHERSCAN_API_KEY.');
		}

		const query = Object.entries(params).reduce(
			(acc, [key, value]) => (nonNullish(value) ? `${acc}&${key}=${value}` : acc),
			''
		);

		const request = new FetchRequest(
			`${ETHERSCAN_V2_API_URL}?chainid=${this.chainId}&module=${module}${query}&apikey=${apiKey}`
		);
		request.setThrottleParams({ slotInterval: 1000 });

		// Etherscan signals throttling with **HTTP 200** and a rate-limit string in `result`, so
		// `assertOk` below never sees it and the status check would turn a retryable condition
		// into a hard failure. `throwThrottleError` from inside `processFunc` is what makes
		// `FetchRequest` wait and retry instead — it handles the throttle error itself, without
		// consulting `retryFunc`, which is why the library's `retryFunc` is not mirrored here.
		// This matters in practice: one Etherscan key is shared across every chain, at 5 req/s.
		// The two positional parameters are `FetchRequest`'s callback shape, not ours to choose.
		// eslint-disable-next-line local-rules/prefer-object-params
		request.processFunc = (_req, response) => {
			const { result }: { result?: unknown } = response.hasBody() ? response.bodyJson : {};

			if (typeof result === 'string' && result.toLowerCase().includes('rate limit')) {
				response.throwThrottleError(result, ETHERSCAN_THROTTLE_MS);
			}

			return Promise.resolve(response);
		};

		const response = await request.send();

		response.assertOk();

		const { status, message, result } = response.bodyJson;

		// Etherscan reports an empty history as a failure with a distinguishing message; ethers
		// treats those two as success, and so must we, or a wallet with no activity on the chain
		// surfaces an error instead of an empty list.
		if (
			`${status}` === '0' &&
			(message === 'No records found' || message === 'No transactions found')
		) {
			return result as T;
		}

		if (`${status}` !== '1' || (typeof message === 'string' && !message.startsWith('OK'))) {
			throw new Error(`Etherscan error response: ${message ?? ''} ${result ?? ''}`.trim());
		}

		return result as T;
	};
}

/**
 * `EtherscanProviderLib` when ethers lists the chain, the stand-in above when it does not.
 *
 * The choice is made by attempting construction rather than by re-declaring ethers' array of
 * supported chain ids, which is module-private and grows with each release: a copy here would
 * drift silently. Attempting it instead means a chain moves back onto the library's own
 * implementation the moment an ethers upgrade starts listing it, with no edit here. Only ethers'
 * argument assert is caught — anything else is a real fault and is rethrown.
 */
const etherscanFetcher = ({
	network,
	chainId
}: {
	network: Network;
	chainId: EthereumChainId;
}): EtherscanFetcher => {
	try {
		let provider = new EtherscanProviderLib(network, ETHERSCAN_API_KEY);

		// Adapted rather than returned directly, so both branches share one object-shaped
		// signature; the library's own call stays positional. The library takes the key only at
		// construction, so a key that differs from the provider's (the backend's, or a rotated
		// one) gets a provider of its own.
		return {
			fetch: async ({ module, params }) => {
				const apiKey = await etherscanApiKey();

				// The library stores a missing key as `null`.
				if (provider.apiKey !== (apiKey ?? null)) {
					provider = new EtherscanProviderLib(network, apiKey);
				}

				return await provider.fetch(module, params);
			}
		};
	} catch (err: unknown) {
		const { code } = (err ?? {}) as { code?: string };

		// The chain-id assert is the only `INVALID_ARGUMENT` this constructor can reach: `super()`
		// is called without a network, so `AbstractProvider` never runs `Network.from`, and the
		// `Network.from` here returns a clone before any of its own asserts for the `Network`
		// instance the registry below always passes. So the code alone discriminates, and
		// narrowing further — on the message — would only add a way to fail: the registry is built
		// at module scope, so rethrowing after an ethers reword would take the module down at
		// import. Diverting when we need not costs nothing by comparison; the fallback derives its
		// URL from our own env chain id either way.
		if (code !== 'INVALID_ARGUMENT') {
			throw err;
		}

		// Expected for a chain ethers does not list, hence a warning and not an error — but it is
		// also the only signal if that assumption ever stops holding, so it must not be silent.
		consoleWarn(
			`ethers rejected chain ${chainId} for its own Etherscan provider; using the Etherscan v2 transport.`,
			err
		);

		return new EtherscanV2Provider(chainId);
	}
};

// Etherscan also lists transactions that failed, with the value they would have moved, although
// none of it did. Only the ones that succeeded belong in the history, which is also what the
// backend copy of it is saved from. A row is dropped only on an explicit failure flag, so a field
// that comes back empty, as the receipt status does for blocks before receipts had one, keeps it.
const isSuccessfulTransaction = ({
	isError,
	txreceipt_status
}: EtherscanProviderTransaction): boolean => isError !== '1' && txreceipt_status !== '0';

// Etherscan documents `isError` on an internal transaction as whether the transaction it ran in
// failed, so a transfer that went through inside a transaction that reverted later is dropped too.
const isSuccessfulInternalTransaction = ({
	isError
}: EtherscanProviderInternalTransaction): boolean => isError !== '1';

const ETHERSCAN_HISTORY_ACTIONS: EtherscanHistoryAction[] = ['txlist', 'txlistinternal'];

// One answer of one of the two lists of the native history.
interface EtherscanHistoryAnswer {
	// The rows of the answer that succeeded.
	transactions: Transaction[];
	// The blocks of the answer's oldest and newest rows, the failed ones included. Absent when the
	// answer held no row.
	span?: { oldest: number; newest: number };
}

const blockSpan = (rows: { blockNumber: string }[]): EtherscanHistoryAnswer['span'] =>
	rows.reduce<EtherscanHistoryAnswer['span']>((span, { blockNumber }) => {
		const block = parseInt(blockNumber);

		return isNullish(span)
			? { oldest: block, newest: block }
			: { oldest: Math.min(span.oldest, block), newest: Math.max(span.newest, block) };
	}, undefined);

/**
 * The highest block the next request for a list asks for, from the span of its last answer.
 *
 * Etherscan cuts an answer off at a fixed number of rows, which can split the oldest block it
 * reached, so that block is asked for again. Not when it is the whole answer: asking again would
 * return the same rows, so the list moves on below it, and the rows of that block past the answer
 * stay unread. Etherscan has no way to page within a block: it filters by whole blocks, and refuses
 * a `page` × `offset` above 10,000. Below `endBlock` either way, so that every answer moves the list
 * on. `undefined` once the list holds nothing more from `startBlock` up: its answer held no row, or
 * only rows of that block.
 */
const nextEndBlock = ({
	span,
	startBlock,
	endBlock
}: {
	span: EtherscanHistoryAnswer['span'];
	startBlock: number;
	endBlock: number | undefined;
}): number | undefined => {
	if (isNullish(span)) {
		return undefined;
	}

	const { oldest, newest } = span;

	const again = oldest === newest ? oldest - 1 : oldest;

	const next = nonNullish(endBlock) ? Math.min(again, endBlock - 1) : again;

	return next >= startBlock ? next : undefined;
};

// The newest of the blocks the lists still being read are asked for next. Above it, both lists have
// been read whole.
const cutBlock = (endBlocks: EtherscanHistoryCursor['endBlocks']): number | undefined => {
	const blocks = Object.values(endBlocks).filter(nonNullish);

	return blocks.length > 0 ? Math.max(...blocks) : undefined;
};

export class EtherscanProvider {
	private readonly provider: EtherscanFetcher;

	constructor(
		private readonly network: Network,
		private readonly chainId: EthereumChainId
	) {
		this.provider = etherscanFetcher({ network: this.network, chainId: this.chainId });
	}

	// There is no `getHistory` in ethers v6
	// Issue report: https://github.com/ethers-io/ethers.js/issues/4303
	// Workaround: https://ethereum.stackexchange.com/questions/147756/read-transaction-history-with-ethers-v6-1-0/150836#150836
	// Docs: https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-normal-transactions-by-address
	private async getHistory({
		address,
		startBlock,
		endBlock,
		sort
	}: TransactionsParams): Promise<EtherscanHistoryAnswer> {
		const params = {
			action: 'txlist',
			address,
			startblock: startBlock ?? 0,
			...(nonNullish(endBlock) ? { endblock: endBlock } : {}),
			sort: sort ?? 'asc'
		};

		const result: EtherscanProviderTransaction[] = await this.provider.fetch({
			module: 'account',
			params
		});

		const succeeded = result.filter(isSuccessfulTransaction);

		const transactions = succeeded.map(
			({
				blockNumber,
				timeStamp,
				hash,
				nonce,
				from,
				to,
				value,
				gas,
				gasPrice,
				gasUsed,
				input: data
			}: EtherscanProviderTransaction): Transaction => ({
				hash,
				blockNumber: parseInt(blockNumber),
				timestamp: parseInt(timeStamp),
				from,
				to,
				nonce: parseInt(nonce),
				gasLimit: BigInt(gas),
				gasPrice: BigInt(gasPrice),
				gasUsed: BigInt(gasUsed),
				value: BigInt(value),
				chainId: this.chainId,
				data
			})
		);

		return { transactions, span: blockSpan(result) };
	}

	// Docs: https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-internal-transactions-by-address
	private async getInternalHistory({
		address,
		startBlock,
		endBlock,
		sort
	}: TransactionsParams): Promise<EtherscanHistoryAnswer> {
		const params = {
			action: 'txlistinternal',
			address,
			startblock: startBlock ?? 0,
			...(nonNullish(endBlock) ? { endblock: endBlock } : {}),
			sort: sort ?? 'asc'
		};

		const result: EtherscanProviderInternalTransaction[] = await this.provider.fetch({
			module: 'account',
			params
		});

		const succeeded = result.filter(isSuccessfulInternalTransaction);

		const transactions = succeeded.map(
			({
				blockNumber,
				timeStamp,
				hash,
				from,
				to,
				value,
				gas,
				input: data
			}: EtherscanProviderInternalTransaction): Transaction => ({
				hash,
				blockNumber: parseInt(blockNumber),
				timestamp: parseInt(timeStamp),
				from,
				to,
				nonce: 0,
				gasLimit: BigInt(gas),
				value: BigInt(value),
				chainId: this.chainId,
				data
			})
		);

		return { transactions, span: blockSpan(result) };
	}

	transactions = async (params: TransactionsParams): Promise<Transaction[]> => {
		const answers = await Promise.all([this.getHistory(params), this.getInternalHistory(params)]);

		return answers.flatMap(({ transactions }) => transactions);
	};

	/**
	 * Pages through the native history newest first, as one list of the two Etherscan keeps of it:
	 * `txlist` and `txlistinternal`, each read on from where its own last answer stopped.
	 *
	 * Etherscan cuts every answer off at a fixed number of rows, so the two lists reach back to
	 * different blocks. A page therefore ends at the cut: the newest of the blocks the lists still
	 * being read are asked for next. Above it, every row of both lists has been read. At or below it,
	 * one of them may still hold rows, so the rows read there wait in the cursor until a page reaches
	 * them. Only a list at the cut is asked: one that reached further back already holds everything
	 * the next page can return from it. Paging to the end yields both lists whole, with no holes.
	 *
	 * Without a cursor, both lists are read from `endBlock` down, or from their newest row when that
	 * is absent too. Only a missing cursor in the result means the end: a page can be empty while a
	 * list is still being read, for instance past rows that all failed.
	 *
	 * With a `startBlock`, the lists end at that block. The cursor does not hold it, so every page is
	 * asked with the same one.
	 */
	transactionsPage = async ({
		address,
		startBlock = 0,
		endBlock,
		cursor
	}: {
		address: EthAddress;
		startBlock?: number;
		endBlock?: number;
		cursor?: EtherscanHistoryCursor;
	}): Promise<EtherscanHistoryPage> => {
		const previousCut = nonNullish(cursor) ? cutBlock(cursor.endBlocks) : undefined;

		const requests = isNullish(cursor)
			? ETHERSCAN_HISTORY_ACTIONS.map((action) => ({ action, endBlock }))
			: ETHERSCAN_HISTORY_ACTIONS.filter(
					(action) => nonNullish(previousCut) && cursor.endBlocks[action] === previousCut
				).map((action) => ({ action, endBlock: previousCut }));

		const answers = await Promise.all(
			requests.map(async ({ action, endBlock: listEndBlock }) => {
				const params: TransactionsParams = {
					address,
					startBlock,
					endBlock: listEndBlock,
					sort: 'desc'
				};

				const { transactions, span } =
					action === 'txlist'
						? await this.getHistory(params)
						: await this.getInternalHistory(params);

				return {
					action,
					transactions,
					span,
					next: nextEndBlock({ span, startBlock, endBlock: listEndBlock })
				};
			})
		);

		const newestBlocks = answers.map(({ span }) => span?.newest).filter(nonNullish);

		const newest = newestBlocks.length > 0 && { newestBlock: Math.max(...newestBlocks) };

		const endBlocks = ETHERSCAN_HISTORY_ACTIONS.reduce<EtherscanHistoryCursor['endBlocks']>(
			(acc, action) => {
				const answer = answers.find(({ action: answered }) => answered === action);

				const next = nonNullish(answer) ? answer.next : cursor?.endBlocks[action];

				return nonNullish(next) ? { ...acc, [action]: next } : acc;
			},
			{}
		);

		// A list asks again for the block its answer may have split, so the rows it read there come
		// back with its next answer instead of being kept twice.
		const read = answers.flatMap(({ transactions, next }) =>
			isNullish(next)
				? transactions
				: transactions.filter(({ blockNumber }) => nonNullish(blockNumber) && blockNumber > next)
		);

		// Newest first. Nothing tells the order of the two lists' rows within one block.
		const rows = [...(cursor?.pending ?? []), ...read].sort(
			({ blockNumber: blockA }, { blockNumber: blockB }) => (blockB ?? 0) - (blockA ?? 0)
		);

		const cut = cutBlock(endBlocks);

		// Both lists have been read to their end.
		if (isNullish(cut)) {
			return { transactions: rows, ...newest };
		}

		const isAboveCut = ({ blockNumber }: Transaction): boolean =>
			nonNullish(blockNumber) && blockNumber > cut;

		return {
			transactions: rows.filter(isAboveCut),
			cursor: { endBlocks, pending: rows.filter((row) => !isAboveCut(row)) },
			...newest
		};
	};

	// Docs: https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-erc20-token-transfer-events-by-address
	erc20Transactions = async ({
		address,
		contract: { address: contractAddress },
		startBlock,
		endBlock,
		sort
	}: Omit<TransactionsParams, 'address'> & {
		address: EthAddress;
		contract: Erc20Token | Erc4626Token;
	}): Promise<Transaction[]> => {
		const params = {
			action: 'tokentx',
			contractAddress,
			address,
			startblock: startBlock ?? 0,
			...(nonNullish(endBlock) ? { endblock: endBlock } : {}),
			sort: sort ?? 'desc'
		};

		const result: EtherscanProviderTokenTransferTransaction[] | string = await this.provider.fetch({
			module: 'account',
			params
		});

		if (typeof result === 'string') {
			throw new Error(result);
		}

		return result.map(
			({
				nonce,
				gas,
				gasPrice,
				gasUsed,
				hash,
				blockNumber,
				timeStamp,
				from,
				to,
				value,
				input: data
			}: EtherscanProviderTokenTransferTransaction): Transaction => ({
				hash,
				blockNumber: parseInt(blockNumber),
				timestamp: parseInt(timeStamp),
				from,
				to,
				nonce: parseInt(nonce),
				gasLimit: BigInt(gas),
				gasPrice: BigInt(gasPrice),
				gasUsed: BigInt(gasUsed),
				value: BigInt(value),
				chainId: this.chainId,
				data
			})
		);
	};

	// Docs: https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-erc721-token-transfer-events-by-address
	erc721Transactions = async ({
		address,
		contract: { address: contractAddress }
	}: {
		address: EthAddress;
		contract: Erc721Token;
	}): Promise<Transaction[]> => {
		const params = {
			action: 'tokennfttx',
			contractAddress,
			address,
			startblock: 0,
			sort: 'desc'
		};

		const result: EtherscanProviderErc721TokenTransferTransaction[] | string =
			await this.provider.fetch({ module: 'account', params });

		if (typeof result === 'string') {
			throw new Error(result);
		}

		return result.map(
			({
				nonce,
				gas,
				gasPrice,
				gasUsed,
				hash,
				blockNumber,
				timeStamp,
				from,
				to,
				tokenID,
				input: data
			}: EtherscanProviderErc721TokenTransferTransaction): Transaction => ({
				hash,
				blockNumber: parseInt(blockNumber),
				timestamp: parseInt(timeStamp),
				from,
				to,
				value: BigInt(1),
				tokenId: parseInt(tokenID),
				nonce: parseInt(nonce),
				gasLimit: BigInt(gas),
				gasPrice: BigInt(gasPrice),
				gasUsed: BigInt(gasUsed),
				chainId: this.chainId,
				data
			})
		);
	};

	// Docs: https://docs.etherscan.io/etherscan-v2/api-endpoints/accounts#get-a-list-of-erc1155-token-transfer-events-by-address
	erc1155Transactions = async ({
		address,
		contract: { address: contractAddress }
	}: {
		address: EthAddress;
		contract: Erc1155Token;
	}): Promise<Transaction[]> => {
		const params = {
			action: 'token1155tx',
			contractAddress,
			address,
			startblock: 0,
			sort: 'desc'
		};

		const result: EtherscanProviderErc1155TokenTransferTransaction[] | string =
			await this.provider.fetch({ module: 'account', params });

		if (typeof result === 'string') {
			throw new Error(result);
		}

		return result.map(
			({
				nonce,
				gas,
				gasPrice,
				gasUsed,
				hash,
				blockNumber,
				timeStamp,
				from,
				to,
				tokenID,
				tokenValue,
				input: data
			}: EtherscanProviderErc1155TokenTransferTransaction): Transaction => ({
				hash,
				blockNumber: parseInt(blockNumber),
				timestamp: parseInt(timeStamp),
				from,
				to,
				value: BigInt(tokenValue),
				tokenId: parseInt(tokenID),
				nonce: parseInt(nonce),
				gasLimit: BigInt(gas),
				gasPrice: BigInt(gasPrice),
				gasUsed: BigInt(gasUsed),
				chainId: this.chainId,
				data
			})
		);
	};

	// https://docs.etherscan.io/api-endpoints/tokens#get-address-erc721-token-inventory-by-contract-address
	erc721TokenInventory = async ({
		address,
		contractAddress
	}: {
		address: EthAddress;
		contractAddress: Address;
	}): Promise<NftId[]> => {
		const params = {
			action: 'addresstokennftinventory',
			address,
			contractaddress: contractAddress,
			startblock: 0,
			sort: 'desc'
		};

		const result: EtherscanProviderTokenId[] | string = await this.provider.fetch({
			module: 'account',
			params
		});

		if (typeof result === 'string') {
			throw new Error(result);
		}

		return result.map(({ TokenId }: EtherscanProviderTokenId) => parseNftId(TokenId));
	};
}

const providers: Record<NetworkId, EtherscanProvider> = [
	...SUPPORTED_ETHEREUM_NETWORKS,
	...SUPPORTED_EVM_NETWORKS
].reduce<Record<NetworkId, EtherscanProvider>>((acc, { id, name, chainId }) => {
	const network = new Network(name, chainId);

	return { ...acc, [id]: new EtherscanProvider(network, chainId) };
}, {});

export const etherscanProviders = (networkId: NetworkId): EtherscanProvider => {
	const provider = providers[networkId];

	assertNonNullish(
		provider,
		replacePlaceholders(get(i18n).init.error.no_etherscan_provider, {
			$network: networkId.toString()
		})
	);

	return provider;
};
