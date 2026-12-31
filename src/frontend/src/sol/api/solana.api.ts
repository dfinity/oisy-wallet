import { ZERO } from '$lib/constants/app.constants';
import { consoleError } from '$lib/utils/console.utils';
import {
	getIdbSolTransactionDetail,
	setIdbSolTransactionDetail
} from '$sol/api/idb-sol-transaction-details.api';
import { ATA_SIZE } from '$sol/constants/ata.constants';
import { SOLANA_MAX_SUPPORTED_TRANSACTION_VERSION } from '$sol/constants/sol.constants';
import { solanaHttpRpc } from '$sol/providers/sol-rpc.providers';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type {
	SolanaGetAccountInfoReturn,
	SolanaParsedAccountsInfo,
	SolanaSignatureStatus,
	SolanaSimulatedInnerInstructions
} from '$sol/types/sol-rpc';
import type {
	SolRpcTransaction,
	SolRpcTransactionRaw,
	SolSignature
} from '$sol/types/sol-transaction';
import type { SplTokenAddress } from '$sol/types/spl';
import { isNullish, nonNullish, notEmptyString } from '@dfinity/utils';
import {
	getBase64Encoder,
	address as solAddress,
	blockhash as solBlockhash,
	signature as solSignature,
	type Address,
	type Base64EncodedWireTransaction,
	type Commitment,
	type DataSlice,
	type Lamports,
	type ReadonlyUint8Array,
	type Signature,
	type TransactionError
} from '@solana/kit';
import { SvelteMap } from 'svelte/reactivity';

/**
 * Fetches signatures without an error for a given wallet address.
 */
export const fetchSignatures = async ({
	network,
	wallet,
	before,
	limit
}: {
	network: SolanaNetworkType;
	wallet: Address;
	before?: Signature;
	limit: number;
}): Promise<SolSignature[]> => {
	const { getSignaturesForAddress } = solanaHttpRpc(network);

	let accumulatedSignatures: SolSignature[] = [];

	const fetchSignaturesBatch = async (before: Signature | undefined): Promise<SolSignature[]> => {
		const fetchedSignatures = await getSignaturesForAddress(wallet, {
			before,
			limit
		}).send();

		const successfulSignatures = fetchedSignatures.filter(({ err }) => isNullish(err));

		accumulatedSignatures = [...accumulatedSignatures, ...successfulSignatures];

		const hasLoadedEnoughTransactions = accumulatedSignatures.length >= limit;
		const hasNoMoreSignaturesLeft = fetchedSignatures.length < limit;

		if (hasLoadedEnoughTransactions || hasNoMoreSignaturesLeft) {
			return accumulatedSignatures.slice(0, limit);
		}

		// We do not use the last utility because fetchedSignatures is of strict type Readonly
		const [lastFetchedSignature] = fetchedSignatures.slice(-1);
		const lastSignature = lastFetchedSignature?.signature;
		return fetchSignaturesBatch(lastSignature);
	};

	return await fetchSignaturesBatch(before);
};

export const getRpcTransaction = async ({
	signature: { signature },
	network
}: {
	signature: SolSignature;
	network: SolanaNetworkType;
}): Promise<SolRpcTransactionRaw | null> => {
	const { getTransaction } = solanaHttpRpc(network);

	return await getTransaction(signature, {
		maxSupportedTransactionVersion: SOLANA_MAX_SUPPORTED_TRANSACTION_VERSION,
		encoding: 'jsonParsed'
	}).send();
};

/**
 * The status of one transaction, `null` while the node knows no transaction with that signature,
 * with the slot the node answered at (its processed slot).
 *
 * The history search is what finds a transaction that landed a while ago: without it, the node
 * answers from its recent-status cache alone, and a landed transaction reads as missing once it
 * has aged out of it.
 */
export const getSignatureStatus = async ({
	signature,
	network
}: {
	signature: string;
	network: SolanaNetworkType;
}): Promise<{ slot: bigint; status: SolanaSignatureStatus }> => {
	const { getSignatureStatuses } = solanaHttpRpc(network);

	const {
		context: { slot },
		value: [status]
	} = await getSignatureStatuses([solSignature(signature)], {
		searchTransactionHistory: true
	}).send();

	return { slot, status: status ?? null };
};

/**
 * Whether a transaction with this recent blockhash can still land, as of the highest slot at
 * `commitment` (confirmed unless given), with that slot.
 *
 * A node answers `false` alike for a blockhash that has aged out and for one it has not seen yet,
 * which is what a node running behind answers about a recent one. `minContextSlot` is a slot where
 * the blockhash is known to be valid: a node not that far yet refuses to answer, so `false` then
 * means aged out, and an aged-out blockhash never turns valid again.
 */
export const isBlockhashValid = async ({
	blockhash,
	network,
	minContextSlot,
	commitment = 'confirmed'
}: {
	blockhash: string;
	network: SolanaNetworkType;
	minContextSlot?: bigint;
	commitment?: Commitment;
}): Promise<{ slot: bigint; valid: boolean }> => {
	const { isBlockhashValid } = solanaHttpRpc(network);

	const {
		context: { slot },
		value
	} = await isBlockhashValid(solBlockhash(blockhash), {
		commitment,
		...(nonNullish(minContextSlot) && { minContextSlot })
	}).send();

	return { slot, valid: value };
};

const cachedTransactions = new SvelteMap<
	SolanaNetworkType,
	SvelteMap<SolSignature['signature'], SolRpcTransaction>
>();

export const fetchTransactionDetailForSignature = async ({
	signature,
	network
}: {
	signature: SolSignature;
	network: SolanaNetworkType;
}): Promise<SolRpcTransaction | null> => {
	const networkCache =
		cachedTransactions.get(network) ??
		(() => {
			const map = new SvelteMap<SolSignature['signature'], SolRpcTransaction>();

			cachedTransactions.set(network, map);

			return map;
		})();

	const cachedTransaction = networkCache.get(signature.signature);

	if (nonNullish(cachedTransaction)) {
		return cachedTransaction;
	}

	// The map above is per realm and dies with the tab, so without this every reload fetches the
	// worker's newest page again, and every record derived again for another token fetches its
	// details again. Two realms that ask for the same signature before either has kept it still fetch
	// it twice: this spares the repeat, not the race.
	const storedTransaction = await getIdbSolTransactionDetail({ network, signature });

	if (nonNullish(storedTransaction)) {
		networkCache.set(signature.signature, storedTransaction);

		return storedTransaction;
	}

	const { confirmationStatus } = signature;

	const rpcTransaction: SolRpcTransactionRaw | null = await getRpcTransaction({
		signature,
		network
	});

	if (isNullish(rpcTransaction)) {
		return null;
	}

	const transaction = {
		...rpcTransaction,
		version: rpcTransaction.version,
		confirmationStatus,
		id: signature.signature,
		signature: signature.signature
	};

	if (confirmationStatus === 'finalized') {
		networkCache.set(signature.signature, transaction);

		// Not awaited: the transaction is already loaded, and keeping it is worth nothing to this call.
		setIdbSolTransactionDetail({ network, transaction }).catch((err: unknown) =>
			consoleError('Caching a Solana transaction detail failed:', err)
		);
	}

	return transaction;
};

export const loadTokenAccount = async ({
	address,
	network,
	tokenAddress
}: {
	address: SolAddress;
	network: SolanaNetworkType;
	tokenAddress: SolAddress;
}): Promise<OptionSolAddress> => {
	const { getTokenAccountsByOwner } = solanaHttpRpc(network);
	const wallet = solAddress(address);
	const relevantTokenAddress = solAddress(tokenAddress);

	const response = await getTokenAccountsByOwner(
		wallet,
		{
			mint: relevantTokenAddress
		},
		{ encoding: 'jsonParsed' }
	).send();

	// In case of a missing token account, we let the caller handle it.
	if (response.value.length === 0) {
		return undefined;
	}

	const [{ pubkey: accountAddress }] = response.value;

	return accountAddress;
};

/**
 * Fetches the cost in lamports of creating a new Associated Token Account (ATA).
 *
 * The cost is equivalent to the rent-exempt cost for the size of an ATA.
 * https://solana.com/docs/core/fees#rent-exempt
 */
export const getSolCreateAccountFee = async (network: SolanaNetworkType): Promise<Lamports> => {
	const { getMinimumBalanceForRentExemption } = solanaHttpRpc(network);
	return await getMinimumBalanceForRentExemption(ATA_SIZE).send();
};

/**
 * The lamports an address holds, read at the RPC's default commitment unless `commitment` names
 * another, and never cached: a caller reads it to see what has arrived since. With
 * `minContextSlot`, a node not that far yet refuses to answer, and the read throws.
 */
export const getSolBalance = async ({
	address,
	network,
	minContextSlot,
	commitment
}: {
	address: SolAddress;
	network: SolanaNetworkType;
	minContextSlot?: bigint;
	commitment?: Commitment;
}): Promise<bigint> => {
	const { getBalance } = solanaHttpRpc(network);

	const config = {
		...(nonNullish(commitment) && { commitment }),
		...(nonNullish(minContextSlot) && { minContextSlot })
	};

	const { value } = await (
		Object.keys(config).length > 0
			? getBalance(solAddress(address), config)
			: getBalance(solAddress(address))
	).send();

	return value;
};

/**
 * Calculates the maximum among the most recent prioritisation fees in microlamports.
 *
 * It is useful to have an estimate of how much a transaction could cost to be processed without expiring.
 */
export const estimatePriorityFee = async ({
	network,
	addresses
}: {
	network: SolanaNetworkType;
	addresses?: SolAddress[];
}): Promise<bigint> => {
	const { getRecentPrioritizationFees } = solanaHttpRpc(network);
	const fees = await getRecentPrioritizationFees(
		nonNullish(addresses) ? addresses.map(solAddress) : undefined
	).send();

	return fees.reduce<bigint>(
		(max, { prioritizationFee: current }) => (BigInt(current) > max ? BigInt(current) : max),
		ZERO
	);
};

/**
 * Reads the current state of several accounts in one call, with the slot the node read them at.
 *
 * Deliberately uncached, unlike `getAccountInfo` below: this is the "before" side of the
 * simulated preview's diff, and a memoised entry from earlier in the session would fabricate
 * a delta that never existed. The slot is what lets a caller simulate against that very state.
 */
export const getMultipleAccountsInfoWithContext = async ({
	addresses,
	network
}: {
	addresses: SolAddress[];
	network: SolanaNetworkType;
}): Promise<{ slot: bigint; value: SolanaParsedAccountsInfo }> => {
	const { getMultipleAccounts } = solanaHttpRpc(network);

	const {
		context: { slot },
		value
	} = await getMultipleAccounts(addresses.map(solAddress), {
		encoding: 'jsonParsed'
	}).send();

	return { slot, value };
};

/**
 * Reads the current state of several accounts in one call: `getMultipleAccountsInfoWithContext`
 * without the slot.
 */
export const getMultipleAccountsInfo = async (params: {
	addresses: SolAddress[];
	network: SolanaNetworkType;
}): Promise<SolanaParsedAccountsInfo> => {
	const { value } = await getMultipleAccountsInfoWithContext(params);

	return value;
};

/**
 * Runs a message against current network state without signing or sending it, and returns the
 * post-state of the requested accounts.
 *
 * `replaceRecentBlockhash` (which implies no signature verification) is what lets an unsigned
 * WalletConnect message simulate at all. `jsonParsed` makes the RPC apply its own SPL token
 * account parser, so the caller gets mint, owner, delegate, close authority and amount as JSON
 * instead of a raw layout to decode.
 *
 * `innerInstructions` returns the cross-program invocations the run would make, parsed by the same
 * server-side parser. A routed swap performs its transfers there and nowhere else, so without them
 * a decode of the message alone sees one opaque call and no value moving at all.
 *
 * A caller that simulates the exact bytes it will send passes `replaceRecentBlockhash: false`, so
 * that an expired blockhash fails the run rather than being replaced. `minContextSlot` keeps a node
 * behind that slot from answering, and the slot the run used comes back with it.
 */
export const simulateTransactionAccounts = async ({
	base64EncodedTransactionMessage,
	addresses,
	network,
	replaceRecentBlockhash = true,
	minContextSlot
}: {
	base64EncodedTransactionMessage: string;
	addresses: SolAddress[];
	network: SolanaNetworkType;
	replaceRecentBlockhash?: boolean;
	minContextSlot?: bigint;
}): Promise<{
	err: TransactionError | null;
	accounts: SolanaParsedAccountsInfo;
	innerInstructions: SolanaSimulatedInnerInstructions;
	// What the run charged the fee payer, which a node that predates the field leaves out.
	fee: bigint | undefined;
	slot: bigint;
}> => {
	const { simulateTransaction } = solanaHttpRpc(network);

	const {
		context: { slot },
		value: { err, accounts, innerInstructions, fee }
	} = await simulateTransaction(base64EncodedTransactionMessage as Base64EncodedWireTransaction, {
		encoding: 'base64',
		innerInstructions: true,
		replaceRecentBlockhash,
		...(nonNullish(minContextSlot) && { minContextSlot }),
		accounts: {
			encoding: 'jsonParsed',
			addresses: addresses.map(solAddress)
		}
	}).send();

	return { err, accounts, innerInstructions, fee: fee ?? undefined, slot };
};

const addressToAccountInfo = new Map<
	SolanaNetworkType,
	Map<SolAddress, SolanaGetAccountInfoReturn>
>();

export const getAccountInfo = async ({
	address,
	network
}: {
	address: SolAddress;
	network: SolanaNetworkType;
}) => {
	const addressMap =
		addressToAccountInfo.get(network) ?? new Map<SolAddress, SolanaGetAccountInfoReturn>();

	addressToAccountInfo.set(network, addressMap);

	const cachedInfo = addressMap.get(address);

	if (nonNullish(cachedInfo?.value)) {
		return cachedInfo;
	}

	const { getAccountInfo } = solanaHttpRpc(network);

	const info = await getAccountInfo(solAddress(address), { encoding: 'jsonParsed' }).send();

	addressMap.set(address, info);

	return info;
};

/**
 * The raw bytes of an account, for accounts no server-side parser knows: an Anchor IDL is a
 * program's own data, so `jsonParsed` hands back the same base64 either way.
 *
 * With `dataSlice`, only that part of the data is fetched: an account can hold up to 10 MiB, which
 * a caller that reads no further than a bound has no use for.
 *
 * Returns `undefined` for an account that does not exist, which is the common answer here: most
 * programs publish no IDL.
 */
export const getAccountData = async ({
	address,
	network,
	dataSlice
}: {
	address: SolAddress;
	network: SolanaNetworkType;
	dataSlice?: DataSlice;
}): Promise<ReadonlyUint8Array<ArrayBuffer> | undefined> => {
	const { getAccountInfo } = solanaHttpRpc(network);

	const { value } = await getAccountInfo(solAddress(address), {
		encoding: 'base64',
		...(nonNullish(dataSlice) && { dataSlice })
	}).send();

	if (isNullish(value)) {
		return undefined;
	}

	const [data] = value.data;

	return getBase64Encoder().encode(data);
};

// https://solana.com/docs/tokens/extensions
interface Token2022ExtensionResult {
	extension: string;
	state: object;
}

// https://solana.com/docs/tokens/extensions/metadata
const extractTokenMetadataExtension = (
	extensions?: Token2022ExtensionResult[]
): { symbol?: string; name?: string } => {
	if (isNullish(extensions)) {
		return {};
	}

	const tokenMetadataExtension = extensions.find(({ extension }) => extension === 'tokenMetadata');

	if (isNullish(tokenMetadataExtension)) {
		return {};
	}

	// TODO: Among the metadata there is the URI that could provide a logo too, basically replacing the method `getSplMetadata`
	const {
		state: { symbol, name }
	} = tokenMetadataExtension as { state: { symbol?: string; name?: string } };

	return { symbol, name };
};

export const getTokenInfo = async ({
	address,
	network
}: {
	address: SplTokenAddress;
	network: SolanaNetworkType;
}): Promise<{
	owner: SplTokenAddress | undefined;
	decimals: number;
	mintAuthority?: SplTokenAddress;
	freezeAuthority?: SplTokenAddress;
	symbol?: string;
	name?: string;
}> => {
	const { value } = await getAccountInfo({ address, network });

	const { owner, data } = value ?? {};

	if (isNullish(data) || !('parsed' in data)) {
		return { owner, decimals: 0 };
	}

	const { parsed } = data;

	if (isNullish(parsed?.info)) {
		return { owner, decimals: 0 };
	}

	const { decimals, mintAuthority, freezeAuthority, extensions } = parsed.info as {
		decimals?: number;
		mintAuthority?: SplTokenAddress;
		freezeAuthority?: SplTokenAddress;
		extensions?: { extension: string; state: object }[];
	};

	const { symbol, name } = extractTokenMetadataExtension(extensions);

	return { owner, decimals: decimals ?? 0, mintAuthority, freezeAuthority, symbol, name };
};

export const getAccountOwner = async ({
	address,
	network
}: {
	address: SolAddress;
	network: SolanaNetworkType;
}): Promise<SolAddress | undefined> => {
	const { value } = await getAccountInfo({ address, network });

	if (isNullish(value?.data) || !('parsed' in value.data)) {
		return undefined;
	}

	if (isNullish(value.data.parsed?.info)) {
		return undefined;
	}

	// We need to cast the type since it is not implied
	const { owner } = value.data.parsed.info as { owner: SolAddress };

	return owner;
};

export const checkIfAccountExists = async ({
	address,
	network
}: {
	address: SolAddress;
	network: SolanaNetworkType;
}): Promise<boolean> => {
	const { value } = await getAccountInfo({ address, network });

	return nonNullish(value);
};

/**
 * The name and symbol each Token-2022 mint carries in its own account.
 *
 * Token-2022 can hold its metadata in the mint itself, through the `tokenMetadata` extension, so
 * one account read names a token the wallet does not list. A legacy SPL mint keeps nothing of the
 * sort and simply does not appear in the result.
 */
export const getSplTokenMetadata = async ({
	addresses,
	network
}: {
	addresses: SplTokenAddress[];
	network: SolanaNetworkType;
}): Promise<Record<SplTokenAddress, { name: string; symbol: string }>> => {
	if (addresses.length === 0) {
		return {};
	}

	const accounts = await getMultipleAccountsInfo({ addresses, network });

	return addresses.reduce<Record<SplTokenAddress, { name: string; symbol: string }>>(
		(acc, address, index) => {
			const data = accounts[index]?.data;

			if (isNullish(data) || !('parsed' in data)) {
				return acc;
			}

			const { extensions } = (data.parsed?.info ?? {}) as {
				extensions?: Token2022ExtensionResult[];
			};

			const { name, symbol } = extractTokenMetadataExtension(extensions);

			if (notEmptyString(name) && notEmptyString(symbol)) {
				acc[address] = { name, symbol };
			}

			return acc;
		},
		{}
	);
};
