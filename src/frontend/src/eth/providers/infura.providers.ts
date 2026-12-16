import { SUPPORTED_EVM_NETWORKS } from '$env/networks/networks-evm/networks.evm.env';
import { SUPPORTED_ETHEREUM_NETWORKS } from '$env/networks/networks.eth.env';
import { ALCHEMY_EVM_FALLBACK_ENABLED } from '$env/rest/alchemy.env';
import {
	INFURA_READ_TIMEOUT_MILLISECONDS,
	INFURA_SUBMISSION_TIMEOUT_MILLISECONDS
} from '$eth/constants/eth.constants';
import { ethersFallbackProvider, ethersProvider } from '$eth/providers/ethers.providers';
import type { EthAddress } from '$eth/types/address';
import type { GetFeeData } from '$eth/types/infura';
import type { EthersProviderNetwork } from '$eth/types/network';
import { EthSubmissionUnconfirmedError } from '$eth/types/send';
import { isDefinitiveTransactionRefusal, isOutOfGasRefusal } from '$eth/utils/eth-error.utils';
import { isEthersError } from '$eth/utils/eth.utils';
import {
	OP_STACK_GAS_PRICE_ORACLE_ABI,
	OP_STACK_GAS_PRICE_ORACLE_ADDRESS
} from '$evm/base/constants/base.constants';
import { TRACK_ETH_ESTIMATE_GAS_ERROR } from '$lib/constants/analytics.constants';
import {
	PLAUSIBLE_EVENT_RESULT_STATUSES,
	PLAUSIBLE_EVENT_SUBCONTEXT_PROVIDERS
} from '$lib/enums/plausible';
import { trackEvent } from '$lib/services/analytics.services';
import { trackProviderFallback } from '$lib/services/provider-fallback-analytics.services';
import { i18n } from '$lib/stores/i18n.store';
import { TimeoutError } from '$lib/types/errors';
import type { NetworkId } from '$lib/types/network';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { withTimeout } from '$lib/utils/timeout.utils';
import { assertNonNullish, isNullish, nonNullish } from '@dfinity/utils';
import { Contract } from 'ethers/contract';
import { keccak256 } from 'ethers/crypto';
import type {
	FeeData,
	JsonRpcProvider,
	TransactionReceipt,
	TransactionResponse
} from 'ethers/providers';
import { get } from 'svelte/store';

// What a call that both providers failed leaves to decide it by.
interface FallbackFailure {
	infuraErr: unknown;
	fallbackProvider: JsonRpcProvider;
}

export class InfuraProvider {
	private readonly provider: JsonRpcProvider;
	// Asked only after `provider` fails a call a send depends on. `undefined` where there is no
	// second provider to ask — see `ethersFallbackProvider`.
	private readonly fallbackProvider: JsonRpcProvider | undefined;

	constructor(private readonly network: EthersProviderNetwork) {
		this.provider = ethersProvider(this.network);
		this.fallbackProvider = ethersFallbackProvider(this.network);
	}

	// What this provider has always reported to analytics: the Infura name, back when it held
	// nothing but a `Networkish`. Kept verbatim so tracked values stay comparable across the
	// switch to the whole network object.
	private get networkLabel(): string {
		return (this.network.providers.infura ?? this.network.name).toString();
	}

	balance = (address: EthAddress): Promise<bigint> => this.provider.getBalance(address);

	// Every review waits on this sample, and ethers computes it the same way whichever provider
	// answers, so Alchemy's is as good a fee as Infura's would have been.
	getFeeData = (): Promise<FeeData> =>
		this.callWithFallback({
			operation: PLAUSIBLE_EVENT_SUBCONTEXT_PROVIDERS.FEE,
			milliseconds: INFURA_READ_TIMEOUT_MILLISECONDS,
			call: (provider) => provider.getFeeData()
		});

	estimateGas = (params: GetFeeData): Promise<bigint> => this.provider.estimateGas(params);

	safeEstimateGas = async (params: GetFeeData): Promise<bigint | undefined> => {
		try {
			return await this.estimateGas(params);
		} catch (err: unknown) {
			// Ethers appends what it knows about a failure to the error's message: for
			// `eth_estimateGas`, the transaction with the wallet address and the calldata (recipient
			// and amount), and at times the node's answer, which can name the address and its balance.
			// Its `shortMessage` can still end with a revert reason written by the contract, so only
			// `code`, one of a fixed set, is tracked.
			trackEvent({
				name: TRACK_ETH_ESTIMATE_GAS_ERROR,
				metadata: {
					error: isEthersError(err) ? `${err.code}` : `${err}`,
					network: this.networkLabel
				},
				warning: `Error estimating gas for network ${this.networkLabel}: ${err}`
			});

			return undefined;
		}
	};

	// The `GasPriceOracle` predeploy exists only on OP-stack chains, so this reverts anywhere else.
	// `getEthFeeDataWithProvider` gates the call on the chain id.
	getL1FeeUpperBound = (unsignedTxSize: bigint): Promise<bigint> => {
		const gasPriceOracle = new Contract(
			OP_STACK_GAS_PRICE_ORACLE_ADDRESS,
			OP_STACK_GAS_PRICE_ORACLE_ABI,
			this.provider
		);

		return gasPriceOracle.getL1FeeUpperBound(unsignedTxSize);
	};

	// The rule every call a send depends on follows: Infura first, and when it fails the call or gives
	// no answer within `milliseconds`, the same call to the fallback. Only for calls that are safe to
	// repeat, since the one Infura was given carries on. An error `isRefusal` recognises is the
	// network's answer rather than a failure to serve the call, so it stands and the fallback is not
	// asked. `recover` decides what the fallback failing as well amounts to; without it, Infura's
	// error stands.
	private callWithFallback = async <T>({
		operation,
		milliseconds,
		call,
		isRefusal,
		recover
	}: {
		operation: PLAUSIBLE_EVENT_SUBCONTEXT_PROVIDERS;
		milliseconds: number;
		call: (provider: JsonRpcProvider) => Promise<T>;
		isRefusal?: (err: unknown) => boolean;
		recover?: (params: FallbackFailure) => Promise<T>;
	}): Promise<T> => {
		const { fallbackProvider } = this;

		if (isNullish(fallbackProvider) || !ALCHEMY_EVM_FALLBACK_ENABLED) {
			return await call(this.provider);
		}

		const infuraCall = call(this.provider);

		try {
			return await withTimeout({ promise: infuraCall, milliseconds });
		} catch (infuraErr: unknown) {
			if (isRefusal?.(infuraErr) === true) {
				throw infuraErr;
			}

			const track = (resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES) =>
				trackProviderFallback({
					operation,
					trigger: infuraErr instanceof TimeoutError ? 'timeout' : 'error',
					network: this.networkLabel,
					resultStatus
				});

			const fallback = this.askFallback({
				call,
				recover,
				milliseconds,
				fallbackProvider,
				infuraErr
			});

			try {
				// Infura's call carries on past its time limit, and a success it still gives while the
				// fallback is asked serves the call as well. A failure it gives changes nothing: the
				// fallback decides, so once that has failed the call fails with Infura's timeout.
				const result = await Promise.race([fallback, infuraCall.catch(() => fallback)]);

				track(PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS);

				return result;
			} catch (err: unknown) {
				track(PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR);

				throw err;
			}
		}
	};

	private askFallback = async <T>({
		call,
		recover,
		milliseconds,
		fallbackProvider,
		infuraErr
	}: Pick<FallbackFailure, 'fallbackProvider' | 'infuraErr'> & {
		call: (provider: JsonRpcProvider) => Promise<T>;
		recover?: (params: FallbackFailure) => Promise<T>;
		milliseconds: number;
	}): Promise<T> => {
		const fallbackCall = Promise.resolve().then(() => call(fallbackProvider));

		try {
			return await withTimeout({ promise: fallbackCall, milliseconds });
		} catch {
			if (isNullish(recover)) {
				throw infuraErr;
			}

			const recovery = recover({ infuraErr, fallbackProvider });

			return await Promise.race([recovery, fallbackCall.catch(() => recovery)]);
		}
	};

	// Who submits a signed transaction changes nothing about it: its bytes fix its hash and its nonce,
	// so the network mines at most one copy however many providers it is handed to. That is what
	// makes it safe to hand the same bytes to the fallback when Infura does not accept them, or does
	// not answer in time.
	sendTransaction = async (signedTransaction: string): Promise<TransactionResponse> => {
		try {
			return await this.callWithFallback({
				operation: PLAUSIBLE_EVENT_SUBCONTEXT_PROVIDERS.SUBMISSION,
				milliseconds: INFURA_SUBMISSION_TIMEOUT_MILLISECONDS,
				call: (provider) => provider.broadcastTransaction(signedTransaction),
				// Handed to Alchemy, a transaction Infura refused outright could be relayed after all, the
				// base fee or the balance having changed since, while the refusal is what the send reports.
				isRefusal: isDefinitiveTransactionRefusal,
				recover: async ({ infuraErr, fallbackProvider }) => {
					// Neither error proves the transaction went nowhere. Infura can pass a transaction on
					// and still fail the request, and a node answers a transaction it already holds with an
					// error of its own. Only the network knows, so it is asked before the send is reported
					// as failed.
					const submitted = await this.findSubmittedTransaction({
						signedTransaction,
						fallbackProvider
					});

					if (nonNullish(submitted)) {
						return submitted;
					}

					// Infura's error is the one reported, whatever Alchemy answered. Infura may have passed
					// the transaction on before failing the request, and a refusal of Alchemy's attempt
					// afterwards answers only that attempt.
					throw infuraErr;
				}
			});
		} catch (err: unknown) {
			// An outright refusal is the network's answer: the transaction was not taken. Running out
			// of gas is explained on its own, fee included. Anything else leaves open whether the
			// transaction reached the network, which the send must say rather than claim either way,
			// since a retry is signed with the next nonce and both could execute.
			throw isDefinitiveTransactionRefusal(err) || isOutOfGasRefusal(err)
				? err
				: new EthSubmissionUnconfirmedError(err);
		}
	};

	// A transaction's hash is the hash of its signed bytes, so it is known before any node answers.
	private findSubmittedTransaction = async ({
		signedTransaction,
		fallbackProvider
	}: {
		signedTransaction: string;
		fallbackProvider: JsonRpcProvider;
	}): Promise<TransactionResponse | null> => {
		try {
			return await withTimeout({
				promise: fallbackProvider.getTransaction(keccak256(signedTransaction)),
				milliseconds: INFURA_READ_TIMEOUT_MILLISECONDS
			});
		} catch (_: unknown) {
			return null;
		}
	};

	// `null` while the transaction is unknown to the node or still unmined; the
	// receipt's `status` is what distinguishes a successful tx from a reverted one.
	getTransactionReceipt = (hash: string): Promise<TransactionReceipt | null> =>
		this.provider.getTransactionReceipt(hash);

	// Absence requires both possible submission providers to report the transaction unknown.
	// Lookup failures propagate so callers cannot count them as evidence of absence.
	getTransaction = async (hash: string): Promise<TransactionResponse | null> => {
		const transaction = await this.provider.getTransaction(hash);

		if (nonNullish(transaction) || isNullish(this.fallbackProvider)) {
			return transaction;
		}

		return await this.fallbackProvider.getTransaction(hash);
	};

	// The pending count is the nonce a send signs with, so it falls back when Infura fails it. The
	// latest count is a confirmed-history read — the one that tells whether a Velora swap was replaced
	// — which no send waits on, and it stays with Infura alone.
	getTransactionCount = ({
		address,
		tag
	}: {
		address: EthAddress;
		tag: 'pending' | 'latest';
	}): Promise<number> =>
		tag === 'pending'
			? this.callWithFallback({
					operation: PLAUSIBLE_EVENT_SUBCONTEXT_PROVIDERS.NONCE,
					milliseconds: INFURA_READ_TIMEOUT_MILLISECONDS,
					call: (provider) => provider.getTransactionCount(address, tag)
				})
			: this.provider.getTransactionCount(address, tag);

	getTransactionCountLatest = (address: EthAddress): Promise<number> =>
		this.getTransactionCount({ address, tag: 'latest' });

	getTransactionCountPending = (address: EthAddress): Promise<number> =>
		this.getTransactionCount({ address, tag: 'pending' });

	getBlockNumber = (): Promise<number> => this.provider.getBlockNumber();
}

const providers: Record<NetworkId, InfuraProvider> = [
	...SUPPORTED_ETHEREUM_NETWORKS,
	...SUPPORTED_EVM_NETWORKS
].reduce<Record<NetworkId, InfuraProvider>>(
	(acc, network) => ({ ...acc, [network.id]: new InfuraProvider(network) }),
	{}
);

export const infuraProviders = (networkId: NetworkId): InfuraProvider => {
	const provider = providers[networkId];

	assertNonNullish(
		provider,
		replacePlaceholders(get(i18n).init.error.no_infura_provider, {
			$network: networkId.toString()
		})
	);

	return provider;
};
