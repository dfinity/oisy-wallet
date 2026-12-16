import type { EthSignTransactionRequest } from '$declarations/signer/signer.did';
import { ETH_BASE_FEE } from '$eth/constants/eth.constants';
import { infuraCkErc20Providers } from '$eth/providers/infura-ckerc20.providers';
import { infuraCkETHProviders } from '$eth/providers/infura-cketh.providers';
import { infuraErc20IcpProviders } from '$eth/providers/infura-erc20-icp.providers';
import { infuraErc20Providers } from '$eth/providers/infura-erc20.providers';
import { infuraProviders } from '$eth/providers/infura.providers';
import { approve } from '$eth/services/approve.services';
import { toErc20TransferAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import { processTransactionSent } from '$eth/services/eth-transaction.services';
import { prepare } from '$eth/services/prepare.services';
import type {
	CkEthPopulateTransaction,
	Erc20PopulateTransaction
} from '$eth/types/contracts-providers';
import type { Erc20ContractAddress, Erc20Token } from '$eth/types/erc20';
import type { EthereumNetwork, NetworkChainId } from '$eth/types/network';
import type { SendParams } from '$eth/types/send';
import { isSupportedEthTokenId } from '$eth/utils/eth.utils';
import { isDestinationContractAddress } from '$eth/utils/send.utils';
import { isErc20Icp } from '$eth/utils/token.utils';
import { isSupportedEvmNativeTokenId } from '$evm/utils/native-token.utils';
import {
	toCkErc20HelperContractAddress,
	toCkEthHelperContractAddress
} from '$icp-eth/utils/cketh.utils';
import { signTransaction } from '$lib/api/signer.api';
import { ZERO } from '$lib/constants/app.constants';
import { ProgressStepsSend } from '$lib/enums/progress-steps';
import { i18n } from '$lib/stores/i18n.store';
import type { NetworkId } from '$lib/types/network';
import type { TransferParams } from '$lib/types/send';
import type { RequiredTransactionFeeData } from '$lib/types/transaction';
import { isNetworkICP } from '$lib/utils/network.utils';
import { assertNonNullish, isNullish, nonNullish, toNullable } from '@dfinity/utils';
import { encodePrincipalToEthAddress } from '@icp-sdk/canisters/cketh';
import { keccak256 } from 'ethers/crypto';
import type { TransactionResponse } from 'ethers/providers';
import { get } from 'svelte/store';

export const ethPrepareTransaction = ({
	to,
	amount,
	maxPriorityFeePerGas: max_priority_fee_per_gas,
	maxFeePerGas: max_fee_per_gas,
	nonce,
	gas,
	data,
	chainId: chain_id
}: TransferParams &
	NetworkChainId & { nonce: number; gas: bigint | undefined }): EthSignTransactionRequest => ({
	to,
	value: amount,
	chain_id,
	nonce: BigInt(nonce),
	gas: gas ?? ETH_BASE_FEE,
	max_fee_per_gas,
	max_priority_fee_per_gas,
	data: toNullable(data)
});

export const erc20PrepareTransaction = async ({
	to,
	amount,
	token,
	populate,
	...rest
}: TransferParams &
	NetworkChainId & {
		nonce: number;
		gas: bigint;
		populate: Erc20PopulateTransaction;
	} & Pick<SendParams, 'token'>): Promise<EthSignTransactionRequest> => {
	const { data } = await populate({
		contract: token as Erc20Token,
		to,
		amount
	});

	if (isNullish(data)) {
		const {
			send: {
				error: { erc20_data_undefined }
			}
		} = get(i18n);

		throw new Error(erc20_data_undefined);
	}

	const { address: contractAddress } = token as Erc20Token;

	return prepare({
		// First, so that a `data` the caller passes along cannot replace the calldata populated here.
		...rest,
		data,
		to: contractAddress,
		amount: ZERO
	});
};

const ethHelperContractPrepareTransaction = async ({
	contract,
	to,
	amount,
	populate,
	...rest
}: TransferParams &
	NetworkChainId & {
		nonce: number;
		gas: bigint;
		populate: CkEthPopulateTransaction;
		contract: Erc20ContractAddress;
	}): Promise<EthSignTransactionRequest> => {
	const { data } = await populate({
		contract,
		to
	});

	if (isNullish(data)) {
		const {
			send: {
				error: { data_undefined }
			}
		} = get(i18n);

		throw new Error(data_undefined);
	}

	const { address: contractAddress } = contract;

	return prepare({
		// First, so that a `data` the caller passes along cannot replace the calldata populated here.
		...rest,
		data,
		to: contractAddress,
		amount
	});
};

/**
 * {@link https://github.com/dfinity/ic/blob/master/rs/ethereum/cketh/docs/ckerc20.adoc#deposit-erc20-to-ckerc20}
 */
const ckErc20HelperContractPrepareTransaction = async ({
	contract,
	to,
	amount,
	networkId,
	token,
	...rest
}: TransferParams &
	NetworkChainId & {
		nonce: number;
		gas: bigint;
		contract: Erc20ContractAddress;
		networkId: NetworkId;
	} & Pick<SendParams, 'token'>): Promise<EthSignTransactionRequest> => {
	const { address: erc20ContractAddress } = token as Erc20Token;

	const { populateTransaction } = infuraCkErc20Providers(networkId);

	const { data } = await populateTransaction({
		contract,
		erc20Contract: { address: erc20ContractAddress },
		to,
		amount
	});

	const { address: contractAddress } = contract;

	return prepare({
		// First, so that a `data` the caller passes along cannot replace the calldata populated here.
		...rest,
		data,
		to: contractAddress,
		amount: ZERO
	});
};

// Runs once a transaction is signed and before it is broadcast, with what identifies it on chain.
// Should it reject, nothing is broadcast.
type BeforeBroadcast = (params: { hash: string; nonce: number }) => Promise<void>;

export const send = async ({
	lastProgressStep = ProgressStepsSend.DONE,
	progress,
	token,
	identity,
	customNonce,
	beforeBroadcast,
	...rest
}: Omit<TransferParams, 'maxPriorityFeePerGas' | 'maxFeePerGas'> & {
	customNonce?: number;
	// For the send only, never for an approval it needs first.
	beforeBroadcast?: BeforeBroadcast;
} & SendParams &
	RequiredTransactionFeeData): Promise<{ hash: string; nonce: number }> => {
	progress?.(ProgressStepsSend.INITIALIZATION);

	const { transactionNeededApproval, nonce } = await approve({
		progress,
		progressSteps: ProgressStepsSend,
		token,
		identity,
		customNonce,
		...rest
	});

	// If we approved a transaction - as, for example, in Erc20 -> ckErc20 flow - then we increment the nonce for the next transaction. Otherwise, we can use the nonce we got.
	const nonceTransaction = transactionNeededApproval ? nonce + 1 : nonce;

	const transactionSent = await sendTransaction({
		progress,
		nonce: nonceTransaction,
		token,
		identity,
		beforeBroadcast,
		...rest
	});

	// Explicitly do not await to proceed in the background and allow the UI to continue
	processTransactionSent({ identity, token, transaction: transactionSent });

	progress?.(lastProgressStep);

	// The nonce is returned so callers can persist it: it is what later tells a
	// transaction that is merely unmined from one that was replaced or dropped.
	return { hash: transactionSent.hash, nonce: nonceTransaction };
};

const sendTransaction = async ({
	progress,
	token,
	from,
	to,
	maxFeePerGas,
	maxPriorityFeePerGas,
	gas,
	sourceNetwork,
	targetNetwork,
	identity,
	minterInfo,
	nonce,
	beforeBroadcast,
	...rest
}: Omit<TransferParams, 'maxPriorityFeePerGas' | 'maxFeePerGas'> &
	Omit<SendParams, 'lastProgressStep'> &
	RequiredTransactionFeeData & {
		nonce: number;
		beforeBroadcast?: BeforeBroadcast;
	}): Promise<TransactionResponse> => {
	const { id: networkId, chainId } = sourceNetwork;

	const { sendTransaction } = infuraProviders(networkId);

	const principalEthAddress = (): string => {
		const {
			send: {
				error: { no_identity_calculate_fee }
			}
		} = get(i18n);

		assertNonNullish(identity, no_identity_calculate_fee);
		return encodePrincipalToEthAddress(identity.getPrincipal());
	};

	const ckEthHelperContractAddress = toCkEthHelperContractAddress(minterInfo);
	const ckErc20HelperContractAddress = toCkErc20HelperContractAddress(minterInfo);

	const transferStandard: 'ethereum' | 'erc20' =
		isSupportedEthTokenId(token.id) || isSupportedEvmNativeTokenId(token.id) ? 'ethereum' : 'erc20';

	const networkICP = isNetworkICP(targetNetwork);

	const convertEthToCkEth =
		transferStandard === 'ethereum' &&
		nonNullish(ckEthHelperContractAddress) &&
		isDestinationContractAddress({
			destination: to,
			contractAddress: ckEthHelperContractAddress
		}) &&
		networkICP;

	const convertErc20ToCkErc20 =
		transferStandard === 'erc20' &&
		nonNullish(ckErc20HelperContractAddress) &&
		isDestinationContractAddress({
			destination: to,
			contractAddress: ckErc20HelperContractAddress
		}) &&
		networkICP;

	const signParams: Pick<TransferParams, 'from'> &
		Pick<EthereumNetwork, 'chainId'> & {
			gas: bigint;
			nonce: number;
		} & Pick<TransferParams, 'maxFeePerGas' | 'maxPriorityFeePerGas'> = {
		from,
		nonce,
		gas,
		maxFeePerGas,
		maxPriorityFeePerGas,
		chainId
	};

	const transaction = await (transferStandard === 'ethereum'
		? // Case Ethereum or Sepolia
			convertEthToCkEth
			? ethHelperContractPrepareTransaction({
					...signParams,
					...rest,
					contract: { address: ckEthHelperContractAddress },
					to: principalEthAddress(),
					populate: infuraCkETHProviders(networkId).populateTransaction
				})
			: ethPrepareTransaction({
					...rest,
					...signParams,
					to
				})
		: // Case Erc20
			convertErc20ToCkErc20
			? ckErc20HelperContractPrepareTransaction({
					...rest,
					...signParams,
					contract: { address: ckErc20HelperContractAddress },
					to: principalEthAddress(),
					networkId,
					token
				})
			: erc20PrepareTransaction({
					...rest,
					...signParams,
					// A send takes an amount as typed, in the scaled terms of a token with a scaled UI amount;
					// the transfer counts raw units. A caller with a raw amount prepares the transfer itself.
					amount: await toErc20TransferAmount({ token, amount: rest.amount, from }),
					to,
					token,
					populate:
						isErc20Icp(token) && networkICP
							? infuraErc20IcpProviders(networkId).populateTransaction
							: infuraErc20Providers(networkId).populateTransaction
				}));

	progress?.(ProgressStepsSend.SIGN_TRANSFER);

	const rawTransaction = await signTransaction({
		identity,
		transaction,
		nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity
	});

	// The hash of a typed transaction is the hash of its signed bytes.
	await beforeBroadcast?.({ hash: keccak256(rawTransaction), nonce });

	progress?.(ProgressStepsSend.TRANSFER);

	return await sendTransaction(rawTransaction);
};
