import { ZERO } from '$lib/constants/app.constants';
import { ProgressStepsSendSol } from '$lib/enums/progress-steps';
import { i18n } from '$lib/stores/i18n.store';
import type { NullishIdentity } from '$lib/types/identity';
import type { Token } from '$lib/types/token';
import { getMultipleAccountsInfo, loadTokenAccount } from '$sol/api/solana.api';
import { TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import { solanaHttpRpc, solanaWebSocketRpc } from '$sol/providers/sol-rpc.providers';
import { signTransaction } from '$sol/services/sol-sign.services';
import {
	calculateAssociatedTokenAddress,
	createAtaInstruction
} from '$sol/services/spl-accounts.services';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type { SolTransactionMessage } from '$sol/types/sol-send';
import type { SolSignedTransaction } from '$sol/types/sol-transaction';
import type { SplToken } from '$sol/types/spl';
import { safeMapNetworkIdToNetwork } from '$sol/utils/safe-network.utils';
import { isAtaAddress } from '$sol/utils/sol-address.utils';
import { createSigner } from '$sol/utils/sol-sign.utils';
import { parseTokenAccountState } from '$sol/utils/sol-simulation.utils';
import {
	fromScaledUiAmount,
	parseScaledUiAmountConfig,
	scaledUiAmountMultiplier,
	toScaledUiAmount
} from '$sol/utils/spl-scaled-ui-amount.utils';
import { isTokenSpl } from '$sol/utils/spl.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import {
	estimateComputeUnitLimitFactory,
	getSetComputeUnitPriceInstruction
} from '@solana-program/compute-budget';
import { getTransferSolInstruction } from '@solana-program/system';
import { getTransferCheckedInstruction, getTransferInstruction } from '@solana-program/token';
import {
	appendTransactionMessageInstructions,
	assertIsFullySignedTransaction,
	assertIsTransactionWithinSizeLimit,
	createTransactionMessage,
	lamports,
	pipe,
	prependTransactionMessageInstruction,
	sendTransactionWithoutConfirmingFactory,
	setTransactionMessageFeePayerSigner,
	setTransactionMessageLifetimeUsingBlockhash,
	address as solAddress,
	type Commitment,
	type Rpc,
	type RpcSubscriptions,
	type Signature,
	type SolanaRpcApi,
	type SolanaRpcSubscriptionsApi,
	type TransactionMessage,
	type TransactionMessageWithFeePayer,
	type TransactionPartialSigner,
	type TransactionSigner,
	type TransactionVersion
} from '@solana/kit';
import {
	createBlockHeightExceedencePromiseFactory,
	createRecentSignatureConfirmationPromiseFactory,
	waitForRecentTransactionConfirmation
} from '@solana/transaction-confirmation';
import { get } from 'svelte/store';

const setFeePayerToTransaction = ({
	transactionMessage,
	feePayer
}: {
	transactionMessage: TransactionMessage;
	feePayer: TransactionSigner;
}): TransactionMessage & TransactionMessageWithFeePayer =>
	pipe(transactionMessage, (tx) => setTransactionMessageFeePayerSigner(feePayer, tx));

export const setLifetimeAndFeePayerToTransaction = async ({
	transactionMessage,
	rpc,
	feePayer
}: {
	transactionMessage: TransactionMessage;
	rpc: Rpc<SolanaRpcApi>;
	feePayer: TransactionSigner;
}): Promise<SolTransactionMessage> => {
	const { getLatestBlockhash } = rpc;
	const { value: latestBlockhash } = await getLatestBlockhash({ commitment: 'confirmed' }).send();

	return pipe(
		transactionMessage,
		(tx) => setFeePayerToTransaction({ transactionMessage: tx, feePayer }),
		(tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx)
	);
};

const createDefaultTransaction = async ({
	rpc,
	feePayer,
	version = 0
}: {
	rpc: Rpc<SolanaRpcApi>;
	feePayer: TransactionSigner;
	version?: Exclude<TransactionVersion, 1>;
}): Promise<SolTransactionMessage> =>
	await pipe(
		createTransactionMessage({ version }),
		async (tx) =>
			await setLifetimeAndFeePayerToTransaction({ transactionMessage: tx, rpc, feePayer })
	);

const createSolTransactionMessage = async ({
	signer,
	destination,
	amount,
	network
}: {
	signer: TransactionSigner;
	destination: SolAddress;
	amount: bigint;
	network: SolanaNetworkType;
}): Promise<SolTransactionMessage> => {
	const rpc = solanaHttpRpc(network);

	return pipe(await createDefaultTransaction({ rpc, feePayer: signer }), (tx) =>
		appendTransactionMessageInstructions(
			[
				getTransferSolInstruction({
					source: signer,
					destination: solAddress(destination),
					amount: lamports(amount)
				})
			],
			tx
		)
	);
};

/**
 * The raw amount a transfer of `amount` moves.
 *
 * A Token-2022 mint with a scaled UI amount is shown and typed in its scaled terms, so the amount is
 * converted with the multiplier read from the mint now, never with one held from earlier. The whole
 * balance shown, when above zero, is sent as the whole raw balance: converted back, it could leave a
 * unit behind. A positive amount below what one raw unit is worth is refused: it would move none of
 * the token, for the fee and maybe the rent of the recipient's token account.
 */
const toTransferAmount = async ({
	token: { address: tokenAddress, owner: tokenOwnerAddress },
	amount,
	sourceTokenAccountAddress,
	network
}: {
	token: SplToken;
	amount: bigint;
	sourceTokenAccountAddress: SolAddress;
	network: SolanaNetworkType;
}): Promise<bigint> => {
	if (tokenOwnerAddress !== TOKEN_2022_PROGRAM_ADDRESS) {
		return amount;
	}

	const [mint, sourceAccount] = await getMultipleAccountsInfo({
		addresses: [tokenAddress, sourceTokenAccountAddress],
		network
	});

	if (isNullish(mint)) {
		throw new Error(`The mint ${tokenAddress} could not be read.`);
	}

	const config = parseScaledUiAmountConfig(mint);

	if (isNullish(config)) {
		return amount;
	}

	const multiplier = scaledUiAmountMultiplier({ config });
	const { decimals } = config;

	const sourceTokenAccount = isNullish(sourceAccount)
		? undefined
		: parseTokenAccountState(sourceAccount);

	if (
		amount > ZERO &&
		nonNullish(sourceTokenAccount) &&
		sourceTokenAccount.tokenAddress === tokenAddress &&
		amount === toScaledUiAmount({ amount: sourceTokenAccount.amount, multiplier, decimals })
	) {
		return sourceTokenAccount.amount;
	}

	const transferAmount = fromScaledUiAmount({ amount, multiplier, decimals });

	// A check on what the user typed rather than a failure, so the user reads it, in their language.
	if (transferAmount === ZERO && amount > ZERO) {
		throw new Error(get(i18n).send.assertion.amount_invalid);
	}

	return transferAmount;
};

const createSplTokenTransactionMessage = async ({
	signer,
	destination,
	amount,
	network,
	token
}: {
	signer: TransactionSigner;
	destination: SolAddress;
	amount: bigint;
	network: SolanaNetworkType;
	token: SplToken;
}): Promise<SolTransactionMessage> => {
	const {
		address: tokenAddress,
		owner: tokenOwnerAddress,
		mintAuthority: tokenMintAuthority,
		decimals: tokenDecimals
	} = token;

	const rpc = solanaHttpRpc(network);

	const source = signer.address;

	// To be sure which token account is used, we calculate the associated token account address
	const sourceTokenAccountAddress: SolAddress = await calculateAssociatedTokenAddress({
		owner: source,
		tokenAddress,
		tokenOwnerAddress
	});

	const destinationIsAtaAddress = await isAtaAddress({ address: destination, network });

	const destinationTokenAccountAddress: OptionSolAddress = destinationIsAtaAddress
		? destination
		: await loadTokenAccount({
				address: destination,
				network,
				tokenAddress
			});

	const calculatedDestinationTokenAccountAddress: SolAddress = destinationIsAtaAddress
		? destination
		: await calculateAssociatedTokenAddress({
				owner: destination,
				tokenAddress,
				tokenOwnerAddress
			});

	const mustCreateDestinationTokenAccount = isNullish(destinationTokenAccountAddress);

	// To be sure there was no mistake nor injection, we verify that the destination token account is the same as the calculated one.
	if (
		!mustCreateDestinationTokenAccount &&
		destinationTokenAccountAddress !== calculatedDestinationTokenAccountAddress
	) {
		throw new Error(
			`Destination ATA address is different from the calculated one. Destination: ${destinationTokenAccountAddress}, Calculated: ${calculatedDestinationTokenAccountAddress}`
		);
	}

	const transferAmount = await toTransferAmount({
		token,
		amount,
		sourceTokenAccountAddress,
		network
	});

	const ataInstruction = await createAtaInstruction({
		signer,
		destination,
		tokenAddress,
		tokenOwnerAddress
	});

	const transferParams = {
		source: solAddress(sourceTokenAccountAddress),
		destination: solAddress(
			destinationIsAtaAddress
				? destination
				: mustCreateDestinationTokenAccount
					? calculatedDestinationTokenAccountAddress
					: destinationTokenAccountAddress
		),
		authority: signer,
		amount: transferAmount
	};

	const config = { programAddress: solAddress(tokenOwnerAddress) };

	// Theoretically, `transferChecked` is available for Token program address too, not only Token 2022 program address.
	// It is indeed safer, and we should use it whenever possible.
	// However, some wallets do not support it yet and the transaction will be rejected.
	// So we use it only when we are sure the token is a Token 2022 one,
	// or if it has a mint authority (which is not the case of locked tokens).
	const useCheckedTransfer =
		tokenOwnerAddress === TOKEN_2022_PROGRAM_ADDRESS || nonNullish(tokenMintAuthority);

	const transferInstruction = useCheckedTransfer
		? getTransferCheckedInstruction(
				{
					...transferParams,
					mint: solAddress(tokenAddress),
					decimals: tokenDecimals
				},
				config
			)
		: getTransferInstruction(transferParams, config);

	return pipe(await createDefaultTransaction({ rpc, feePayer: signer }), (tx) =>
		appendTransactionMessageInstructions(
			[...(mustCreateDestinationTokenAccount ? [ataInstruction] : []), transferInstruction],
			tx
		)
	);
};

export const sendSignedTransaction = async ({
	rpc,
	signedTransaction,
	commitment = 'confirmed'
}: {
	rpc: Rpc<SolanaRpcApi>;
	signedTransaction: SolSignedTransaction;
	commitment?: Commitment;
}) => {
	assertIsFullySignedTransaction(signedTransaction);
	assertIsTransactionWithinSizeLimit(signedTransaction);

	const sendTransaction = sendTransactionWithoutConfirmingFactory({ rpc });

	await sendTransaction(signedTransaction, { commitment });
};

const confirmSignedTransaction = async ({
	rpc,
	rpcSubscriptions,
	signedTransaction,
	commitment = 'confirmed'
}: {
	rpc: Rpc<SolanaRpcApi>;
	rpcSubscriptions: RpcSubscriptions<SolanaRpcSubscriptionsApi>;
	signedTransaction: SolSignedTransaction;
	commitment?: Commitment;
}) => {
	assertIsFullySignedTransaction(signedTransaction);

	const getBlockHeightExceedencePromise = createBlockHeightExceedencePromiseFactory({
		rpc,
		rpcSubscriptions
	});

	const getRecentSignatureConfirmationPromise = createRecentSignatureConfirmationPromiseFactory({
		rpc,
		rpcSubscriptions
	});

	await waitForRecentTransactionConfirmation({
		transaction: signedTransaction,
		commitment,
		getBlockHeightExceedencePromise,
		getRecentSignatureConfirmationPromise
	});
};

const withComputeUnitPrice = async ({
	transactionMessage,
	rpc,
	prioritizationFee
}: {
	transactionMessage: SolTransactionMessage;
	rpc: Rpc<SolanaRpcApi>;
	prioritizationFee: bigint;
}): Promise<SolTransactionMessage> => {
	if (prioritizationFee <= ZERO) {
		return transactionMessage;
	}

	const computeUnitsEstimate = await estimateComputeUnitLimitFactory({ rpc })(transactionMessage);

	const computeUnitPrice = BigInt(Math.ceil(Number(prioritizationFee) / computeUnitsEstimate));

	return prependTransactionMessageInstruction(
		getSetComputeUnitPriceInstruction({ microLamports: computeUnitPrice }),
		transactionMessage
	);
};

/**
 * Send SOL or SPL tokens from one address to another.
 *
 * This function will sign the transaction with the provided identity and send it to the network.
 * It is based on the Solana web3.js library.
 * https://solana.com/developers/cookbook/transactions/send-sol
 */
export const sendSol = async ({
	identity,
	progress,
	token,
	amount,
	prioritizationFee,
	destination,
	source,
	beforeBroadcast
}: {
	identity: NullishIdentity;
	token: Token;
	amount: bigint;
	prioritizationFee: bigint;
	destination: SolAddress;
	source: SolAddress;
	progress?: (step: ProgressStepsSendSol) => void;
	// Runs once the transaction is signed and before it is broadcast, so a caller can record what
	// identifies it on the network first. A rejection broadcasts nothing.
	beforeBroadcast?: (params: { signature: Signature; blockhash: string }) => Promise<void>;
}): Promise<Signature> => {
	progress?.(ProgressStepsSendSol.INITIALIZATION);

	const {
		network: { id: networkId }
	} = token;

	const solNetwork = safeMapNetworkIdToNetwork(networkId);

	const rpc = solanaHttpRpc(solNetwork);
	const rpcSubscriptions = solanaWebSocketRpc(solNetwork);

	const signer: TransactionPartialSigner = createSigner({
		identity,
		address: source,
		network: solNetwork
	});

	const transactionMessage = isTokenSpl(token)
		? await createSplTokenTransactionMessage({
				signer,
				destination,
				amount,
				network: solNetwork,
				token
			})
		: await createSolTransactionMessage({
				signer,
				destination,
				amount,
				network: solNetwork
			});

	const transactionMessageToSign = await withComputeUnitPrice({
		transactionMessage,
		rpc,
		prioritizationFee
	});

	progress?.(ProgressStepsSendSol.SIGN);

	const { signedTransaction, signature } = await signTransaction(transactionMessageToSign);

	await beforeBroadcast?.({ signature, blockhash: signedTransaction.lifetimeConstraint.blockhash });

	progress?.(ProgressStepsSendSol.SEND);

	await sendSignedTransaction({
		rpc,
		signedTransaction
	});

	progress?.(ProgressStepsSendSol.CONFIRM);

	await confirmSignedTransaction({
		rpc,
		rpcSubscriptions,
		signedTransaction
	});

	progress?.(ProgressStepsSendSol.DONE);

	return signature;
};
