import { mockEthAddress3 } from '$tests/mocks/eth.mock';
import { AbiCoder, Interface } from 'ethers/abi';
import { makeError, type BadDataError, type CallExceptionError } from 'ethers/utils';

// Errors of a failed `eth_call`, built the way ethers 6 builds them, so that a spec meets the shapes
// the app meets at runtime rather than an error that only carries the right code.

const OWNER_OF = 'function ownerOf(uint256 tokenId) view returns (address)';

const transaction = {
	to: mockEthAddress3,
	data: '0x6352211e0000000000000000000000000000000000000000000000000000000000000001'
};

const payload = { id: 1, jsonrpc: '2.0', method: 'eth_call', params: [transaction, 'latest'] };

// The node's JSON-RPC error, as `JsonRpcApiProvider.getRpcError` wraps it: every error on `eth_call`
// becomes `CALL_EXCEPTION`, and revert data is carried only when the node names it a revert.
const nodeAnswer = ({ code, message }: { code: number; message: string }): CallExceptionError => {
	const err = AbiCoder.getBuiltinCallException('call', transaction, null);

	err.info = { error: { code, message }, payload };

	return err;
};

// A revert with data, as `Contract` rethrows it once decoded against its interface.
export const mockEthCallRevertWithData = (): CallExceptionError =>
	new Interface([OWNER_OF]).makeError('0xc5723b51', transaction);

// A revert without data, such as a call to a function the contract does not have.
export const mockEthCallRevertWithoutData = (): CallExceptionError =>
	nodeAnswer({ code: -32000, message: 'execution reverted' });

// A node that failed the call itself.
export const mockEthCallNodeFailure = (message = 'header not found'): CallExceptionError =>
	nodeAnswer({ code: -32000, message });

// A response missing from the node's answer.
export const mockEthCallMissingResponse = (): BadDataError =>
	makeError('missing response for request', 'BAD_DATA', { value: [], info: { payload } });

// A result that arrived but does not decode, such as the empty one of a contract with a fallback.
export const mockEthCallUndecodableResult = (fragment = OWNER_OF): unknown => {
	const contractInterface = new Interface([fragment]);

	try {
		contractInterface.decodeFunctionResult(contractInterface.fragments[0].format(), '0x');
	} catch (err: unknown) {
		return err;
	}

	throw new Error('An empty result decoded');
};
