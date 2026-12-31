import {
	SUPPORTED_ETHEREUM_TOKEN_IDS,
	type SUPPORTED_ETHEREUM_TOKENS
} from '$env/tokens/tokens.eth.env';
import { isTokenEthereumNative } from '$eth/utils/native-token.utils';
import { DEFAULT_ETHEREUM_NETWORK } from '$lib/constants/networks.constants';
import type { Network } from '$lib/types/network';
import type { OptionToken, TokenId } from '$lib/types/token';
import { nonNullish } from '@dfinity/utils';
import { isError, type EthersError } from 'ethers/utils';

export const isDefaultEthereumToken = (token: OptionToken): boolean =>
	nonNullish(token) && token.category === 'default' && isTokenEthereumNative(token);

export const isNotDefaultEthereumToken = (token: OptionToken): boolean =>
	!isDefaultEthereumToken(token);

export const isSupportedEthTokenId = (tokenId: TokenId): boolean =>
	SUPPORTED_ETHEREUM_TOKEN_IDS.includes(tokenId);

export const isSupportedEthToken = (
	token: OptionToken
): token is (typeof SUPPORTED_ETHEREUM_TOKENS)[0] =>
	nonNullish(token) && isSupportedEthTokenId(token.id);

export const isNotSupportedEthTokenId = (tokenId: TokenId): boolean =>
	!isSupportedEthTokenId(tokenId);

export const getExplorerUrl = ({
	token,
	network
}: {
	token?: OptionToken;
	network?: Network;
}): string =>
	nonNullish(network)
		? network.explorerUrl
		: nonNullish(token?.network)
			? token.network.explorerUrl
			: DEFAULT_ETHEREUM_NETWORK.explorerUrl;

// An error ethers raised: `code` is one of a fixed set, while the message carries whatever ethers
// knows about the failure, such as the request it sent and the node's answer.
export const isEthersError = (err: unknown): err is EthersError =>
	err instanceof Error && 'shortMessage' in err && typeof err.shortMessage === 'string';

// How many `cause` links to follow: a send wraps an ethers error once, and a caller may wrap that.
const MAX_CAUSE_DEPTH = 5;

/**
 * The ethers error behind `err`: `err` itself, or the one a send wrapped as the cause to say what
 * became of its transaction (`EthNonceReadError`, `EthSubmissionUnconfirmedError`).
 */
export const findEthersError = (err: unknown): EthersError | undefined => {
	let current: unknown = err;

	for (let depth = 0; depth <= MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
		if (isEthersError(current)) {
			return current;
		}

		current = current.cause;
	}
};

// The word ethers itself looks for in a node's answer to tell a revert from any other error. Nodes
// differ in how they phrase it, "execution reverted" or "Reverted", but none drops the word.
const NODE_REVERT_PATTERN = /revert/i;

/**
 * Whether a failed `eth_call` is the contract's own answer, as opposed to one that did not arrive.
 *
 * Ethers raises every JSON-RPC error on `eth_call` as `CALL_EXCEPTION`, a node that timed out or no
 * longer holds the state included, and a response missing from the node's answer as `BAD_DATA`. The
 * contract answered only when the node names the error a revert, which ethers then carries as
 * revert data or keeps in the node's own error under `info.error`, or when a result arrived that does
 * not decode, which ethers raises as `BAD_DATA` with the called method in `info`.
 */
export const isEthCallRefusedByContract = (err: unknown): boolean => {
	if (isError(err, 'CALL_EXCEPTION')) {
		if (nonNullish(err.data)) {
			return true;
		}

		const nodeError: unknown = err.info?.error;

		return (
			typeof nodeError === 'object' &&
			nodeError !== null &&
			'message' in nodeError &&
			typeof nodeError.message === 'string' &&
			NODE_REVERT_PATTERN.test(nodeError.message)
		);
	}

	if (isError(err, 'BAD_DATA')) {
		return typeof err.info?.method === 'string';
	}

	return false;
};
