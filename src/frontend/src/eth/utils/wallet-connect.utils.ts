import { EIP155_CHAINS } from '$env/eip155-chains.env';
import { ETHEREUM_TOKEN, SEPOLIA_TOKEN } from '$env/tokens/tokens.eth.env';
import { CK_DEPOSIT_ETH_HASH, CKETH_DEPOSIT_HASH } from '$eth/constants/cketh.constants';
import { ERC20_DEPOSIT_ERC20_HASH } from '$eth/constants/erc20.constants';
import {
	SESSION_REQUEST_ETH_SIGN,
	SESSION_REQUEST_ETH_SIGN_TYPED_DATA_METHODS,
	SESSION_REQUEST_PERSONAL_SIGN
} from '$eth/constants/wallet-connect.constants';
import type { OptionEthAddress } from '$eth/types/address';
import type { ErcFungibleToken } from '$eth/types/erc-fungible';
import type {
	WalletConnectEthCall,
	WalletConnectEthCkDeposit,
	WalletConnectEthSignTypedDataV4,
	WalletConnectEthTypedDataAllowance,
	WalletConnectEthTypedDataApproval
} from '$eth/types/wallet-connect';
import { isEthAddress } from '$eth/utils/account.utils';
import { isDestinationContractAddress } from '$eth/utils/send.utils';
import {
	decodeCkDeposit,
	decodeCkEthDepositPrincipal,
	getCalldataSelector,
	hasCalldata,
	isErc20TransactionApprove,
	isErc20TransactionDecreaseAllowance,
	isErc20TransactionIncreaseAllowance,
	isErc20TransactionTransfer,
	isErcTransactionSetApprovalForAll
} from '$eth/utils/transactions.utils';
import { getUniswapSwap, type GetUniswapSwapParams } from '$eth/utils/uniswap.utils';
import type { OptionCertifiedMinterInfo } from '$icp-eth/types/cketh-minter';
import {
	toCkDepositHelperContractAddress,
	toCkEthHelperContractAddress
} from '$icp-eth/utils/cketh.utils';
import { MAX_UINT_160, MAX_UINT_256, ZERO } from '$lib/constants/app.constants';
import { LIQUIDIUM_ACCOUNT_MESSAGE_PREFIXES } from '$lib/constants/liquidium.constants';
import type { NetworkId } from '$lib/types/network';
import type { Token } from '$lib/types/token';
import { consoleError } from '$lib/utils/console.utils';
import { isNetworkIdEthereum } from '$lib/utils/network.utils';
import { fromNullishNullable, isNullish, nonNullish } from '@dfinity/utils';
import type { Principal } from '@icp-sdk/core/principal';
import { TypedDataEncoder, type TypedDataDomain, type TypedDataField } from 'ethers/hash';
import { getBytes, isHexString, toUtf8Bytes, toUtf8String } from 'ethers/utils';

/**
 * The gas limit an `eth_sendTransaction` request asks OISY to sign, as a bigint.
 *
 * `eth_sendTransaction` quotes it as a hex quantity. Returns `undefined` when the request carries
 * no limit, or one that is not a usable quantity, in which case the caller falls back to the gas
 * OISY resolved itself.
 *
 * Both the review and the send path resolve the limit through here, so the maximum fee shown for
 * approval is computed from the very limit that ends up in the signed transaction.
 */
export const getSendParamsGas = (gas: string | undefined): bigint | undefined => {
	if (isNullish(gas)) {
		return;
	}

	try {
		const parsed = BigInt(gas);

		return parsed > ZERO ? parsed : undefined;
	} catch (_err: unknown) {
		// A limit that does not parse says nothing about what the dApp wanted, so it is treated as
		// absent rather than signed as-is.
	}
};

/**
 * What an `eth_sendTransaction` request is, as far as its calldata can be read.
 *
 * The order of the checks does not matter. What matters is the last arm: everything that is not
 * positively recognised is `unknown`, so a selector nobody anticipated is described as a call OISY
 * cannot read rather than as whatever the review happened to render before.
 *
 * That is the inversion. The previous shape asked "is this one of the few calls we know to be
 * dangerous?" and treated a "no" as a plain send, which made every selector that was never
 * considered a hole to be reported and patched one at a time: `setApprovalForAll` was one,
 * `increaseAllowance` the next, and Permit2, `transferFrom` and every router `execute` would each
 * have been another. This shape asks "is this one of the few calls we know how to describe?", so
 * the same unread selector is now surfaced as unread. Recognising one more call improves what the
 * user is told; it is no longer what stands between them and a misleading summary.
 */
export const classifyWalletConnectEthCall = (data: string | undefined): WalletConnectEthCall => {
	if (!hasCalldata(data)) {
		return { type: 'native' };
	}

	if (isErc20TransactionApprove(data)) {
		return { type: 'erc20Approve' };
	}

	if (isErc20TransactionTransfer(data)) {
		return { type: 'erc20Transfer' };
	}

	if (isErcTransactionSetApprovalForAll(data)) {
		return { type: 'setApprovalForAll' };
	}

	if (isErc20TransactionIncreaseAllowance(data)) {
		return { type: 'erc20AllowanceDelta', increase: true };
	}

	if (isErc20TransactionDecreaseAllowance(data)) {
		return { type: 'erc20AllowanceDelta', increase: false };
	}

	return { type: 'unknown', selector: getCalldataSelector(data) };
};

/**
 * Thrown when an `eth_sendTransaction` request addressed to the ckETH helper contract carries
 * calldata other than a deposit to the principal of the user signing it.
 */
export class WalletConnectEthCkEthDepositError extends Error {}

/**
 * Thrown for a `deposit(bytes32)` request on a network with a ckETH helper contract while the
 * helper's address is not confirmed by certified minter information.
 */
export class WalletConnectEthCkEthHelperUnconfirmedError extends WalletConnectEthCkEthDepositError {}

/**
 * The ckETH helper contract on the network a WalletConnect request is signed for.
 *
 * Only Ethereum and Sepolia have one, at the address their ckETH minter states. On any other EVM
 * network no address is the helper, whatever minter information is in the store for its token.
 */
export const toWalletConnectCkEthHelperContractAddress = ({
	networkId,
	minterInfo
}: {
	networkId: NetworkId;
	minterInfo: OptionCertifiedMinterInfo;
}): OptionEthAddress =>
	isNetworkIdEthereum(networkId) ? toCkEthHelperContractAddress(minterInfo) : undefined;

interface WalletConnectEthCkEthDepositParams {
	to: string | undefined;
	data: string | undefined;
	// The network the request is signed for, and the ckETH minter information loaded for it.
	networkId: NetworkId;
	minterInfo: OptionCertifiedMinterInfo;
	principal: Principal | undefined;
}

/**
 * The principal a request addressed to the ckETH helper contract converts ETH for.
 *
 * The helper contract mints ckETH to whichever principal its `deposit(bytes32)` call names, and the
 * review presents such a request as a conversion to the Internet Computer. OISY therefore signs one
 * only for the principal of the user approving it. Anything else addressed to the helper throws: a
 * deposit to another principal, calldata that is not a deposit OISY can decode, or a deposit with
 * no signed-in user to hold it to.
 *
 * `undefined` for a request addressed elsewhere, and for one to the helper that carries no calldata,
 * which OISY populates as a deposit to the user's own principal itself.
 *
 * Until certified minter information confirms where the helper is, any `deposit(bytes32)` on Ethereum
 * or Sepolia throws instead, whatever it is addressed to: telling the helper from another contract is
 * what the check rests on, so a request is held until that is possible.
 *
 * The helper is matched however its address is cased, since casing is not part of the address the
 * transaction goes to. Checked here rather than in the review alone, so that the gate and the signer
 * cannot disagree: both reach the request through this function.
 */
export const getWalletConnectEthCkEthDeposit = ({
	to,
	data,
	networkId,
	minterInfo,
	principal
}: WalletConnectEthCkEthDepositParams): Principal | undefined => {
	if (!hasCalldata(data) || !isNetworkIdEthereum(networkId)) {
		return;
	}

	const ckEthHelperContractAddress = toWalletConnectCkEthHelperContractAddress({
		networkId,
		minterInfo
	});

	// Conversions are only signed against certified minter information, so an answer that is not
	// certified yet does not confirm the helper either.
	if (isNullish(ckEthHelperContractAddress) || minterInfo?.certified !== true) {
		if (getCalldataSelector(data) === CKETH_DEPOSIT_HASH) {
			throw new WalletConnectEthCkEthHelperUnconfirmedError(
				'The ckETH helper contract is not confirmed yet, so a deposit cannot be checked against it.'
			);
		}

		return;
	}

	if (
		!isDestinationContractAddress({ destination: to, contractAddress: ckEthHelperContractAddress })
	) {
		return;
	}

	const deposited = decodeCkEthDepositPrincipal(data);

	if (isNullish(deposited)) {
		throw new WalletConnectEthCkEthDepositError(
			'The request calls the ckETH helper contract with calldata that is not a deposit OISY can decode.'
		);
	}

	if (isNullish(principal) || deposited.toText() !== principal.toText()) {
		throw new WalletConnectEthCkEthDepositError(
			`The request deposits to principal ${deposited.toText()}, which is not the principal of the signed-in user.`
		);
	}

	return deposited;
};

/**
 * Thrown when a deposit to the ckETH minter's helper contract that deposits to a principal and a
 * subaccount is one OISY does not sign.
 */
export class WalletConnectEthCkDepositError extends Error {}

/**
 * The ckETH minter's helper contract that deposits to a principal and a subaccount, on the network a
 * WalletConnect request is signed for.
 *
 * Like the ckETH helper contract, it exists only on Ethereum and Sepolia, at the address their ckETH
 * minter states.
 */
export const toWalletConnectCkDepositHelperContractAddress = ({
	networkId,
	minterInfo
}: {
	networkId: NetworkId;
	minterInfo: OptionCertifiedMinterInfo;
}): OptionEthAddress =>
	isNetworkIdEthereum(networkId) ? toCkDepositHelperContractAddress(minterInfo) : undefined;

type WalletConnectEthCkDepositParams = WalletConnectEthCkEthDepositParams & {
	// The native value the transaction carries, which is what `depositEth` deposits.
	value: bigint;
	// The network's native token, which is what `depositEth` deposits.
	nativeToken: Token;
	// The tokens OISY lists and those the user added, enabled or not. A `depositErc20` is described
	// only for one of them on the request's network, since its amount is stated in their decimals.
	tokens: ErcFungibleToken[];
};

const CK_DEPOSIT_SELECTORS = [CK_DEPOSIT_ETH_HASH, ERC20_DEPOSIT_ERC20_HASH];

/**
 * A `depositEth` or `depositErc20` request to the ckETH minter's helper contract that deposits to a
 * principal and a subaccount.
 *
 * The minter mints the ck token of the deposit to whichever account the call names, so unlike a
 * `deposit(bytes32)` to the ckETH helper, a deposit to an account that is not the user's is not
 * refused: dApps deposit to accounts of their own on the user's behalf, and the review names the
 * account and says whether it is the user's. What OISY does refuse, by throwing, is a deposit that
 * converts nothing: calldata it cannot read as a deposit, which the minter could not credit either,
 * a `depositErc20` of a token the minter does not convert, which would be lost, and a `depositErc20`
 * carrying native value, which the contract refuses.
 *
 * `undefined` for a request that is not such a deposit to the helper, and for a `depositErc20` of a
 * token OISY knows no decimals for, so that either is classified by its calldata alone.
 *
 * Until certified minter information confirms where the helper is, either call on Ethereum or
 * Sepolia throws instead, whatever it is addressed to, as a `deposit(bytes32)` does: telling the
 * helper from another contract is what describing the deposit rests on.
 */
export const getWalletConnectEthCkDeposit = ({
	to,
	data,
	value,
	networkId,
	minterInfo,
	principal,
	nativeToken,
	tokens
}: WalletConnectEthCkDepositParams): WalletConnectEthCkDeposit | undefined => {
	const selector = getCalldataSelector(data);

	if (
		isNullish(selector) ||
		!CK_DEPOSIT_SELECTORS.includes(selector) ||
		!isNetworkIdEthereum(networkId)
	) {
		return;
	}

	const helperContractAddress = toWalletConnectCkDepositHelperContractAddress({
		networkId,
		minterInfo
	});

	// Deposits are only described against certified minter information, so an answer that is not
	// certified yet does not confirm the helper either.
	if (isNullish(helperContractAddress) || minterInfo?.certified !== true) {
		throw new WalletConnectEthCkEthHelperUnconfirmedError(
			'The ckETH deposit helper contract is not confirmed yet, so a deposit cannot be checked against it.'
		);
	}

	if (!isDestinationContractAddress({ destination: to, contractAddress: helperContractAddress })) {
		return;
	}

	const deposit = decodeCkDeposit(data);

	if (isNullish(deposit)) {
		throw new WalletConnectEthCkDepositError(
			'The request calls the ckETH deposit helper contract with calldata that is not a deposit OISY can decode.'
		);
	}

	const { erc20, owner, subaccount } = deposit;

	const account = {
		owner,
		...(nonNullish(subaccount) && { subaccount }),
		ownAccount:
			nonNullish(principal) && owner.toText() === principal.toText() && isNullish(subaccount)
	};

	if (isNullish(erc20)) {
		const ckTokenSymbol = [ETHEREUM_TOKEN, SEPOLIA_TOKEN].find(
			({ network: { id } }) => id === networkId
		)?.twinTokenSymbol;

		return nonNullish(ckTokenSymbol)
			? { token: nativeToken, amount: value, ckTokenSymbol, ...account }
			: undefined;
	}

	if (value > ZERO) {
		throw new WalletConnectEthCkDepositError(
			'The request carries native value to depositErc20, which accepts none.'
		);
	}

	const ckErc20Token = fromNullishNullable(minterInfo.data.supported_ckerc20_tokens)?.find(
		({ erc20_contract_address }) =>
			erc20_contract_address.toLowerCase() === erc20.address.toLowerCase()
	);

	if (isNullish(ckErc20Token)) {
		throw new WalletConnectEthCkDepositError(
			`The request deposits ${erc20.address}, which the minter does not convert.`
		);
	}

	const token = tokens.find(
		({ address, network: { id } }) =>
			id === networkId && address.toLowerCase() === erc20.address.toLowerCase()
	);

	return nonNullish(token)
		? {
				token,
				amount: erc20.amount,
				ckTokenSymbol: ckErc20Token.ckerc20_token_symbol,
				...account
			}
		: undefined;
};

/**
 * What an `eth_sendTransaction` request is, read from where it goes as well as from its calldata.
 *
 * A `deposit(bytes32)` means something only at the ckETH helper contract, a `depositEth` or
 * `depositErc20` only at the minter's helper that deposits to a subaccount, and the commands of an
 * `execute` only at a Uniswap Universal Router, so the destination is what decides whether any of
 * them is read. Everything else is classified by its calldata alone, see
 * {@link classifyWalletConnectEthCall}.
 */
export const classifyWalletConnectEthSendTransaction = ({
	to,
	data,
	networkId,
	minterInfo,
	principal,
	...swap
}: WalletConnectEthCkEthDepositParams &
	Omit<GetUniswapSwapParams, 'to' | 'data' | 'networkId'>): WalletConnectEthCall => {
	try {
		const deposited = getWalletConnectEthCkEthDeposit({
			to,
			data,
			networkId,
			minterInfo,
			principal
		});

		if (nonNullish(deposited)) {
			return { type: 'ckEthDeposit', principal: deposited };
		}
	} catch (err: unknown) {
		return err instanceof WalletConnectEthCkEthHelperUnconfirmedError
			? { type: 'ckEthHelperUnconfirmed' }
			: { type: 'ckEthDepositRefused' };
	}

	try {
		const deposit = getWalletConnectEthCkDeposit({
			to,
			data,
			networkId,
			minterInfo,
			principal,
			value: swap.value,
			nativeToken: swap.nativeToken,
			tokens: swap.tokens
		});

		if (nonNullish(deposit)) {
			return { type: 'ckDeposit', deposit };
		}
	} catch (err: unknown) {
		return err instanceof WalletConnectEthCkEthHelperUnconfirmedError
			? { type: 'ckEthHelperUnconfirmed' }
			: { type: 'ckDepositRefused' };
	}

	const uniswapSwap = getUniswapSwap({ to, data, networkId, ...swap });

	if (nonNullish(uniswapSwap)) {
		return { type: 'uniswapSwap', swap: uniswapSwap };
	}

	return classifyWalletConnectEthCall(data);
};

/**
 * Whether a call hands someone else the right to move the user's assets.
 *
 * Such a request authorizes rather than moves, so the review titles it an approval however much
 * native value it carries alongside. An `unknown` call may well be one too, which is precisely why
 * it is not titled a send either.
 */
export const isWalletConnectEthApproval = ({ type }: WalletConnectEthCall): boolean =>
	type === 'erc20Approve' || type === 'setApprovalForAll' || type === 'erc20AllowanceDelta';

/**
 * Whether an ERC-20 call also sends native value to the token contract.
 *
 * The review of such a call states what its calldata moves or authorizes: the token amount and
 * the recipient or spender. The native value is a second amount leaving the wallet, and that
 * summary has no line for it. Standard token contracts accept no native value on these calls, so
 * a request carrying one is not an ordinary token operation, and it is refused rather than shown
 * in part.
 */
export const isWalletConnectEthTokenCallWithValue = ({
	call: { type },
	value
}: {
	call: WalletConnectEthCall;
	value: bigint;
}): boolean =>
	value > ZERO &&
	(type === 'erc20Transfer' || type === 'erc20Approve' || type === 'erc20AllowanceDelta');

// The dApp chooses the JSON type of the params too: a container that is not an array holds no
// message, which every caller already treats as a missing one.
export const getSignParamsMessageHex = (params: string[]): string =>
	(Array.isArray(params) ? params : []).filter((p) => !isEthAddress(p))[0];

export const getSignParamsMessageUtf8 = (params: string[]): string => {
	const message = getSignParamsMessageHex(params);
	return convertHexToUtf8(message);
};

export const getSignParamsMessageTypedDataV4 = (
	params: string[]
): WalletConnectEthSignTypedDataV4 => {
	const message = getSignParamsMessageHex(params);
	return JSON.parse(message);
};

/**
 * Thrown when an `eth_signTypedData_v4` request declares a member whose value
 * does not match the type declared for it.
 *
 * `ethers` does not type-check EIP-712 values before hashing and coerces
 * mismatched values instead of rejecting them — its `bool` encoder, for
 * instance, treats any truthy value (including a non-empty string) as `true`.
 * We reject such payloads so OISY only signs typed data whose declared members
 * hash to what they say.
 *
 * A key the schema does not declare is a different matter and is not an error:
 * see {@link getSignedEthTypedData}.
 */
export class WalletConnectEthTypedDataError extends Error {}

const ARRAY_TYPE_REGEX = /^(.+)\[(\d*)\]$/;
const INTEGER_TYPE_REGEX = /^u?int(\d*)$/;
const FIXED_BYTES_TYPE_REGEX = /^bytes(\d+)$/;
const DYNAMIC_BYTES_REGEX = /^0x([0-9a-fA-F]{2})*$/;
const DECIMAL_INTEGER_REGEX = /^-?\d+$/;
const HEX_INTEGER_REGEX = /^0x[0-9a-fA-F]+$/;
const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;

/**
 * Whether a typed-data value is an address in the one form OISY signs: `0x` followed by 40 hex
 * digits, with a valid checksum when its letters are mixed case.
 *
 * `ethers` also reads an address without the prefix, or in the ICAP form, and hashes it exactly as
 * the `0x` form. The review reads the text it is given instead, so in those forms it would match
 * no listed token and show a string no explorer resolves, while the signature still covers the
 * address. Held to the one form both read alike, the address the review shows is the one signed.
 */
const isTypedDataAddress = (value: unknown): value is string =>
	typeof value === 'string' && ADDRESS_REGEX.test(value) && isEthAddress(value);

const describeRuntimeType = (value: unknown): string => {
	if (value === null) {
		return 'null';
	}
	if (Array.isArray(value)) {
		return 'array';
	}
	return typeof value;
};

const invalidTypedDataValue = ({
	path,
	type,
	value
}: {
	path: string;
	type: string;
	value: unknown;
}): never => {
	throw new WalletConnectEthTypedDataError(
		`EIP-712 value at "${path}" does not match its declared type "${type}" (received ${describeRuntimeType(value)}).`
	);
};

const assertValidInteger = ({
	value,
	type,
	path
}: {
	value: unknown;
	type: string;
	path: string;
}): void => {
	// `uint`/`int` are aliases for the 256-bit variants: the digits group is
	// empty for them, so fall back to 256 rather than parsing '' as 0.
	const digits = type.match(INTEGER_TYPE_REGEX)?.[1] ?? '';
	const bits = digits === '' ? 256 : Number(digits);

	// Solidity integer types are 8..256 bits in steps of 8. Guard against invalid
	// sizes (e.g. `uint0`) to avoid runtime errors and to match ethers' behavior.
	if (!Number.isInteger(bits) || bits < 8 || bits > 256 || bits % 8 !== 0) {
		return invalidTypedDataValue({ path, type, value });
	}

	const signed = !type.startsWith('u');

	let parsed: bigint;
	if (typeof value === 'bigint') {
		parsed = value;
	} else if (typeof value === 'number' && Number.isSafeInteger(value)) {
		parsed = BigInt(value);
	} else if (
		typeof value === 'string' &&
		(DECIMAL_INTEGER_REGEX.test(value) || HEX_INTEGER_REGEX.test(value))
	) {
		parsed = BigInt(value);
	} else {
		return invalidTypedDataValue({ path, type, value });
	}

	const min = signed ? -(2n ** BigInt(bits - 1)) : ZERO;
	const max = signed ? 2n ** BigInt(bits - 1) - 1n : 2n ** BigInt(bits) - 1n;

	if (parsed < min || parsed > max) {
		invalidTypedDataValue({ path, type, value });
	}
};

const assertValidBytes = ({
	value,
	type,
	path
}: {
	value: unknown;
	type: string;
	path: string;
}): void => {
	if (typeof value !== 'string') {
		return invalidTypedDataValue({ path, type, value });
	}

	const fixedSize = type.match(FIXED_BYTES_TYPE_REGEX)?.[1];
	if (nonNullish(fixedSize)) {
		const size = Number(fixedSize);
		if (size < 1 || size > 32 || !new RegExp(`^0x[0-9a-fA-F]{${size * 2}}$`).test(value)) {
			invalidTypedDataValue({ path, type, value });
		}
		return;
	}

	if (!DYNAMIC_BYTES_REGEX.test(value)) {
		invalidTypedDataValue({ path, type, value });
	}
};

const assertValidTypedDataValue = ({
	types,
	type,
	value,
	path
}: {
	types: Record<string, Array<TypedDataField>>;
	type: string;
	value: unknown;
	path: string;
}): void => {
	const arrayMatch = type.match(ARRAY_TYPE_REGEX);
	if (nonNullish(arrayMatch)) {
		const [, baseType, fixedLength] = arrayMatch;
		if (!Array.isArray(value)) {
			return invalidTypedDataValue({ path, type, value });
		}
		if (fixedLength !== '' && value.length !== Number(fixedLength)) {
			return invalidTypedDataValue({ path, type, value });
		}
		value.forEach((item, index) =>
			assertValidTypedDataValue({ types, type: baseType, value: item, path: `${path}[${index}]` })
		);
		return;
	}

	// Custom struct reference.
	if (type in types) {
		return assertValidTypedDataStruct({ types, type, value, path });
	}

	if (type === 'bool') {
		// Reject any non-boolean: `ethers` would otherwise coerce a truthy value
		// (e.g. a non-empty string) to `true`.
		if (typeof value !== 'boolean') {
			invalidTypedDataValue({ path, type, value });
		}
		return;
	}

	if (type === 'address') {
		if (!isTypedDataAddress(value)) {
			invalidTypedDataValue({ path, type, value });
		}
		return;
	}

	if (type === 'string') {
		if (typeof value !== 'string') {
			invalidTypedDataValue({ path, type, value });
		}
		return;
	}

	if (type === 'bytes' || FIXED_BYTES_TYPE_REGEX.test(type)) {
		return assertValidBytes({ value, type, path });
	}

	if (INTEGER_TYPE_REGEX.test(type)) {
		return assertValidInteger({ value, type, path });
	}

	// Unknown type: neither a declared struct nor a recognized atomic type.
	// `ethers` would reject it while hashing, so we reject it here too.
	invalidTypedDataValue({ path, type, value });
};

const assertValidTypedDataStruct = ({
	types,
	type,
	value,
	path
}: {
	types: Record<string, Array<TypedDataField>>;
	type: string;
	value: unknown;
	path: string;
}): void => {
	const fields = types[type];
	if (isNullish(fields) || typeof value !== 'object' || value === null || Array.isArray(value)) {
		return invalidTypedDataValue({ path, type, value });
	}

	const record = value as Record<string, unknown>;

	// Only the declared members are validated. A key the struct does not declare is not part of the
	// digest, so it says nothing about whether the request conforms to its schema; it is dropped
	// from what the user is shown instead. See {@link getSignedEthTypedData}.
	fields.forEach(({ name, type: fieldType }) =>
		assertValidTypedDataValue({
			types,
			type: fieldType,
			value: record[name],
			path: `${path}.${name}`
		})
	);
};

/**
 * Recursively validates that every value in an EIP-712 message matches the type
 * declared for it in the schema — at the top level, inside nested structs, and
 * inside arrays. Throws {@link WalletConnectEthTypedDataError} on the first
 * mismatch. See {@link WalletConnectEthTypedDataError} for why this is required.
 */
export const assertValidEthTypedData = ({
	types,
	primaryType,
	message
}: {
	types: Record<string, Array<TypedDataField>>;
	primaryType: string;
	message: Record<string, unknown>;
}): void =>
	assertValidTypedDataStruct({ types, type: primaryType, value: message, path: primaryType });

/**
 * Asserts that a typed-data domain states its verifying contract, when it states one, in the form
 * the message's addresses are held to (see {@link isTypedDataAddress}).
 *
 * The domain is not validated against the schema: `ethers` hashes whichever members it carries.
 * Its verifying contract is still an address the digest covers and the review shows, and for an
 * ERC-2612 permit it is the token the allowance is over.
 */
const assertValidEthTypedDataDomain = ({ verifyingContract }: TypedDataDomain): void => {
	if (isNullish(verifyingContract) || isTypedDataAddress(verifyingContract)) {
		return;
	}

	throw new WalletConnectEthTypedDataError(
		`The EIP-712 domain's verifyingContract (received ${describeRuntimeType(verifyingContract)}) is not written as 0x followed by 40 hex digits.`
	);
};

interface SignedTypedDataStruct {
	value: Record<string, unknown>;
	dropped: boolean;
}

const toSignedTypedDataValue = ({
	types,
	type,
	value
}: {
	types: Record<string, Array<TypedDataField>>;
	type: string;
	value: unknown;
}): { value: unknown; dropped: boolean } => {
	const arrayMatch = type.match(ARRAY_TYPE_REGEX);
	if (nonNullish(arrayMatch) && Array.isArray(value)) {
		const [, baseType] = arrayMatch;

		const items = value.map((item) =>
			toSignedTypedDataValue({ types, type: baseType, value: item })
		);

		return {
			value: items.map(({ value: item }) => item),
			dropped: items.some(({ dropped }) => dropped)
		};
	}

	if (type in types && nonNullish(value) && typeof value === 'object' && !Array.isArray(value)) {
		return toSignedTypedDataStruct({ types, type, value: value as Record<string, unknown> });
	}

	return { value, dropped: false };
};

const toSignedTypedDataStruct = ({
	types,
	type,
	value
}: {
	types: Record<string, Array<TypedDataField>>;
	type: string;
	value: Record<string, unknown>;
}): SignedTypedDataStruct => {
	const fields = types[type] ?? [];

	const declared = new Set(fields.map(({ name }) => name));

	return fields.reduce<SignedTypedDataStruct>(
		(acc, { name, type: fieldType }) => {
			if (!(name in value)) {
				return acc;
			}

			const { value: signed, dropped } = toSignedTypedDataValue({
				types,
				type: fieldType,
				value: value[name]
			});

			return { value: { ...acc.value, [name]: signed }, dropped: acc.dropped || dropped };
		},
		{ value: {}, dropped: Object.keys(value).some((key) => !declared.has(key)) }
	);
};

/**
 * The typed data an `eth_signTypedData_v4` request actually signs: every member its schema
 * declares and nothing else, together with whether the request carried anything more.
 *
 * EIP-712 hashes the declared members only, so a key the schema does not declare is absent from
 * the digest. `ethers`, like every reference `eth_signTypedData_v4` implementation, ignores such a
 * key rather than rejecting it, and dApps rely on that: Hyperliquid, for one, carries routing
 * fields (`type`, `signatureChainId`) alongside the signed members of every action it asks to be
 * signed, so rejecting the payload locks the user out of the app over data no signature covers.
 *
 * Dropping those keys from the preview is what keeps the request honest instead: the user reads
 * the digest and only the digest, while the request still signs exactly as any other wallet signs
 * it.
 */
export const getSignedEthTypedData = (
	typedData: WalletConnectEthSignTypedDataV4
): { typedData: WalletConnectEthSignTypedDataV4; hasUnsignedKeys: boolean } => {
	const { types, message } = typedData;
	const { EIP712Domain: _EIP712Domain, ...rest } = types;

	try {
		const { value, dropped } = toSignedTypedDataStruct({
			types: rest,
			type: TypedDataEncoder.getPrimaryType(rest),
			value: message
		});

		return { typedData: { ...typedData, message: value }, hasUnsignedKeys: dropped };
	} catch (_err: unknown) {
		// Typed data whose primary type cannot be resolved is rejected for signing anyway, so it is
		// previewed as it came rather than as a projection of a schema that does not hold.
		return { typedData, hasUnsignedKeys: false };
	}
};

interface EthTypedDataApprovalParams {
	message: Record<string, unknown>;
	domain: TypedDataDomain;
}

interface EthTypedDataApprovalSchema {
	primaryType: string;
	types: Record<string, Array<TypedDataField>>;
	// A Permit2 witness transfer: its primary type declares one member past those listed here,
	// typed by structs of the dApp's own that the schema cannot list in advance.
	witness?: boolean;
	toApproval: (params: EthTypedDataApprovalParams) => WalletConnectEthTypedDataApproval;
}

const toDeclaredAddress = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined;

const toDeclaredUint = (value: unknown): bigint | undefined =>
	typeof value === 'string' || typeof value === 'number' ? BigInt(value) : undefined;

/**
 * The chain a typed-data domain states, as a number.
 *
 * EIP-712 declares `chainId` as a `uint256`, so a domain may state it as a number, as a decimal
 * string, or as a hex one, and every form hashes to the same digest. Comparing them as text
 * matched only the form OISY happens to write, dropping the token for the rest, and the amount
 * hangs off the token.
 *
 * Returns `undefined` for anything that is not a chain. The value comes from the dApp, and
 * `BigInt` throws on what it cannot read rather than reporting it, so a token is then left
 * unresolved instead of resolved wrongly.
 */
export const toTypedDataDomainChainId = (value: unknown): bigint | undefined => {
	if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
		return;
	}

	try {
		return BigInt(value);
	} catch (_err: unknown) {
		// Not a chain id at all.
	}
};

// The last second a JavaScript `Date` can hold, 8.64e15 milliseconds after the epoch.
const MAX_DATE_SECONDS = 8_640_000_000_000n;

/**
 * A deadline as the review states it: a number of seconds a date can be built from, or never.
 *
 * Permit2 says "never expires" with a saturated `uint48`, and its transfers and ERC-3009 with a
 * saturated `uint256`, and neither is a moment in time: past the last second a `Date` holds, the
 * date renders as "Invalid Date", or as a year with seventy digits once it is past what a `Number`
 * holds exactly. Such a deadline is never reached, so it is stated as such rather than rendered,
 * since a nonsense date reads as a real one.
 */
const toExpiration = (
	value: unknown
): Pick<WalletConnectEthTypedDataAllowance, 'expiration' | 'neverExpires'> => {
	const seconds = toDeclaredUint(value);

	if (isNullish(seconds) || seconds < ZERO) {
		return {};
	}

	return seconds > MAX_DATE_SECONDS ? { neverExpires: true } : { expiration: Number(seconds) };
};

const toDeclaredStruct = (value: unknown): Record<string, unknown> =>
	nonNullish(value) && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const PERMIT2_DETAILS: Array<TypedDataField> = [
	{ name: 'token', type: 'address' },
	{ name: 'amount', type: 'uint160' },
	{ name: 'expiration', type: 'uint48' },
	{ name: 'nonce', type: 'uint48' }
];

// Permit2 names the token it is granting an allowance over, and the contract verifying the
// signature is Permit2 itself rather than that token, so the domain must not be read here.
//
// Permit2 stores an expiration of 0 as the time of the block that submits the permit, so the
// allowance lasts for every block with that timestamp, and the permit can be submitted at any
// time until `sigDeadline`. That deadline is then when the spender can last take the tokens.
const toPermit2Allowance = ({
	details,
	sigDeadline
}: {
	details: unknown;
	sigDeadline: unknown;
}): WalletConnectEthTypedDataAllowance => {
	const { token, amount, expiration } = toDeclaredStruct(details);

	const declaredAmount = toDeclaredUint(amount);

	return {
		token: toDeclaredAddress(token),
		amount: declaredAmount,
		unlimited: declaredAmount === MAX_UINT_160,
		...toExpiration(toDeclaredUint(expiration) === ZERO ? sigDeadline : expiration)
	};
};

const PERMIT2_TOKEN_PERMISSIONS: Array<TypedDataField> = [
	{ name: 'token', type: 'address' },
	{ name: 'amount', type: 'uint256' }
];

const PERMIT2_TRANSFER_FROM: Array<TypedDataField> = [
	{ name: 'permitted', type: 'TokenPermissions' },
	{ name: 'spender', type: 'address' },
	{ name: 'nonce', type: 'uint256' },
	{ name: 'deadline', type: 'uint256' }
];

const PERMIT2_BATCH_TRANSFER_FROM: Array<TypedDataField> = [
	{ name: 'permitted', type: 'TokenPermissions[]' },
	{ name: 'spender', type: 'address' },
	{ name: 'nonce', type: 'uint256' },
	{ name: 'deadline', type: 'uint256' }
];

// A Permit2 signature transfer lets its spender, and no one else, move up to `amount` of `token`
// once before the deadline. It names no recipient: the spender chooses where the tokens go when it
// takes them, which is why the spender is the party the summary states.
const toPermit2TransferAllowance = ({
	permitted,
	deadline
}: {
	permitted: unknown;
	deadline: unknown;
}): WalletConnectEthTypedDataAllowance => {
	const { token, amount } = toDeclaredStruct(permitted);

	const declaredAmount = toDeclaredUint(amount);

	return {
		token: toDeclaredAddress(token),
		amount: declaredAmount,
		unlimited: declaredAmount === MAX_UINT_256,
		...toExpiration(deadline)
	};
};

const toPermit2TransferApproval = ({
	message: { permitted, spender, deadline }
}: Pick<EthTypedDataApprovalParams, 'message'>): WalletConnectEthTypedDataApproval => ({
	spender: toDeclaredAddress(spender),
	allowances: [toPermit2TransferAllowance({ permitted, deadline })]
});

const toPermit2BatchTransferApproval = ({
	message: { permitted, spender, deadline }
}: Pick<EthTypedDataApprovalParams, 'message'>): WalletConnectEthTypedDataApproval => ({
	spender: toDeclaredAddress(spender),
	allowances: (Array.isArray(permitted) ? permitted : []).map((entry) =>
		toPermit2TransferAllowance({ permitted: entry, deadline })
	)
});

const ERC3009_AUTHORIZATION: Array<TypedDataField> = [
	{ name: 'from', type: 'address' },
	{ name: 'to', type: 'address' },
	{ name: 'value', type: 'uint256' },
	{ name: 'validAfter', type: 'uint256' },
	{ name: 'validBefore', type: 'uint256' },
	{ name: 'nonce', type: 'bytes32' }
];

// ERC-3009, like ERC-2612, names no token: the token contract verifies the authorization itself,
// and the domain states that contract. The authorization moves exactly `value` to `to` or nothing,
// so unlike an allowance it is never unlimited. `validAfter` only delays it, which adds nothing to
// what the user gives.
const toErc3009Approval = ({
	message: { to, value, validBefore },
	domain: { verifyingContract }
}: EthTypedDataApprovalParams): WalletConnectEthTypedDataApproval => ({
	recipient: toDeclaredAddress(to),
	allowances: [
		{
			token: toDeclaredAddress(verifyingContract),
			amount: toDeclaredUint(value),
			...toExpiration(validBefore)
		}
	]
});

/**
 * The EIP-712 schemas OISY understands well enough to summarize above the raw
 * message, each paired with the declared members that feed the summary.
 *
 * A schema is matched field by field rather than by the mere presence of a
 * `spender` or `details` key: a struct that is not one of these carries no
 * guarantee that such a key means what an allowance summary would suggest.
 */
const ETH_TYPED_DATA_APPROVAL_SCHEMAS: EthTypedDataApprovalSchema[] = [
	// Uniswap Permit2 `PermitSingle`.
	{
		primaryType: 'PermitSingle',
		types: {
			PermitSingle: [
				{ name: 'details', type: 'PermitDetails' },
				{ name: 'spender', type: 'address' },
				{ name: 'sigDeadline', type: 'uint256' }
			],
			PermitDetails: PERMIT2_DETAILS
		},
		toApproval: ({ message: { spender, details, sigDeadline } }) => ({
			spender: toDeclaredAddress(spender),
			allowances: [toPermit2Allowance({ details, sigDeadline })]
		})
	},
	// Uniswap Permit2 `PermitBatch`: one signature setting an allowance over every token it lists,
	// each with its own amount and expiration, all for the same spender.
	{
		primaryType: 'PermitBatch',
		types: {
			PermitBatch: [
				{ name: 'details', type: 'PermitDetails[]' },
				{ name: 'spender', type: 'address' },
				{ name: 'sigDeadline', type: 'uint256' }
			],
			PermitDetails: PERMIT2_DETAILS
		},
		toApproval: ({ message: { spender, details, sigDeadline } }) => ({
			spender: toDeclaredAddress(spender),
			allowances: (Array.isArray(details) ? details : []).map((entry) =>
				toPermit2Allowance({ details: entry, sigDeadline })
			)
		})
	},
	// Uniswap Permit2 `PermitTransferFrom`: one transfer, of up to the amount it names.
	{
		primaryType: 'PermitTransferFrom',
		types: {
			PermitTransferFrom: PERMIT2_TRANSFER_FROM,
			TokenPermissions: PERMIT2_TOKEN_PERMISSIONS
		},
		toApproval: toPermit2TransferApproval
	},
	// Uniswap Permit2 `PermitBatchTransferFrom`: the same over every token it lists, under one
	// deadline, for the same spender.
	{
		primaryType: 'PermitBatchTransferFrom',
		types: {
			PermitBatchTransferFrom: PERMIT2_BATCH_TRANSFER_FROM,
			TokenPermissions: PERMIT2_TOKEN_PERMISSIONS
		},
		toApproval: toPermit2BatchTransferApproval
	},
	// The witness variants of both, the single one being what UniswapX orders are signed as: the
	// same transfer, bound to a struct of the dApp's own that the spender checks when it takes the
	// tokens.
	{
		primaryType: 'PermitWitnessTransferFrom',
		types: {
			PermitWitnessTransferFrom: PERMIT2_TRANSFER_FROM,
			TokenPermissions: PERMIT2_TOKEN_PERMISSIONS
		},
		witness: true,
		toApproval: toPermit2TransferApproval
	},
	{
		primaryType: 'PermitBatchWitnessTransferFrom',
		types: {
			PermitBatchWitnessTransferFrom: PERMIT2_BATCH_TRANSFER_FROM,
			TokenPermissions: PERMIT2_TOKEN_PERMISSIONS
		},
		witness: true,
		toApproval: toPermit2BatchTransferApproval
	},
	// Standard ERC-2612 `Permit`.
	{
		primaryType: 'Permit',
		types: {
			Permit: [
				{ name: 'owner', type: 'address' },
				{ name: 'spender', type: 'address' },
				{ name: 'value', type: 'uint256' },
				{ name: 'nonce', type: 'uint256' },
				{ name: 'deadline', type: 'uint256' }
			]
		},
		// ERC-2612 names no token, because the permit is verified by the token contract itself. The
		// domain is what the digest is separated by, so `verifyingContract` is covered by the
		// signature exactly as the members of the message are.
		//
		// The deadline only limits when the permit can be submitted: the allowance it sets has no
		// end, and that is what the review states.
		toApproval: ({ message: { spender, value }, domain: { verifyingContract } }) => {
			const declaredValue = toDeclaredUint(value);

			return {
				spender: toDeclaredAddress(spender),
				allowances: [
					{
						token: toDeclaredAddress(verifyingContract),
						amount: declaredValue,
						unlimited: declaredValue === MAX_UINT_256,
						neverExpires: true
					}
				]
			};
		}
	},
	// DAI's non-standard `Permit`, whose approval is a bool rather than an amount.
	{
		primaryType: 'Permit',
		types: {
			Permit: [
				{ name: 'holder', type: 'address' },
				{ name: 'spender', type: 'address' },
				{ name: 'nonce', type: 'uint256' },
				{ name: 'expiry', type: 'uint256' },
				{ name: 'allowed', type: 'bool' }
			]
		},
		// DAI carries no amount: `allowed` sets the allowance to the largest a `uint256` holds, and
		// clearing it revokes. The bool is the allowance, so it is read as one rather than left as
		// a word in the folded message.
		//
		// `expiry` only limits when the permit can be submitted, and 0 lets it be submitted at any
		// time. Either way the allowance it sets has no end.
		toApproval: ({ message: { spender, allowed }, domain: { verifyingContract } }) => ({
			spender: toDeclaredAddress(spender),
			allowances: [
				{
					token: toDeclaredAddress(verifyingContract),
					amount: allowed === true ? undefined : ZERO,
					unlimited: allowed === true,
					neverExpires: true
				}
			]
		})
	},
	// ERC-3009 `TransferWithAuthorization`, as USDC implements it: a transfer that anyone holding
	// the signature can submit to the token.
	{
		primaryType: 'TransferWithAuthorization',
		types: { TransferWithAuthorization: ERC3009_AUTHORIZATION },
		toApproval: toErc3009Approval
	},
	// ERC-3009 `ReceiveWithAuthorization`: the same transfer, which only its recipient can submit.
	{
		primaryType: 'ReceiveWithAuthorization',
		types: { ReceiveWithAuthorization: ERC3009_AUTHORIZATION },
		toApproval: toErc3009Approval
	}
];

const sameTypedDataFields = ({
	fields,
	expected
}: {
	fields: Array<TypedDataField>;
	expected: Array<TypedDataField>;
}): boolean =>
	fields.length === expected.length &&
	fields.every(
		({ name, type }, index) => expected[index].name === name && expected[index].type === type
	);

/**
 * Whether a payload declares a schema's structs, member for member, and nothing else.
 *
 * A witness schema is the one exception: Permit2 lets the dApp append a member of its own to the
 * primary type, typed by structs of its own, so that last member and those structs are taken as
 * declared. Once structs the schema does not list are accepted, the struct the digest is rooted at
 * need no longer be the schema's primary type: one wrapping it would be hashed instead, and would
 * be no Permit2 signature at all. The root is therefore held to the schema's.
 */
const matchesApprovalSchema = ({
	types,
	schema: { primaryType, types: expectedTypes, witness = false }
}: {
	types: Record<string, Array<TypedDataField>>;
	schema: EthTypedDataApprovalSchema;
}): boolean => {
	const expectedNames = Object.keys(expectedTypes);

	if (!witness && Object.keys(types).length !== expectedNames.length) {
		return false;
	}

	const declared = expectedNames.every((name) => {
		const fields = types[name];

		return (
			Array.isArray(fields) &&
			sameTypedDataFields({
				fields: witness && name === primaryType ? fields.slice(0, -1) : fields,
				expected: expectedTypes[name]
			})
		);
	});

	return declared && getEthTypedDataPrimaryType({ types }) === primaryType;
};

/**
 * Derives the approval facts summarized above the raw message of a typed-data
 * request.
 *
 * Returns `undefined` unless the payload matches a recognized approval schema
 * exactly and every value conforms to it. That is what keeps the summary honest:
 * each fact it carries is a declared member of the struct being hashed, so it
 * cannot be steered by a key that the signature does not cover.
 *
 * A Permit2 witness transfer is matched up to its witness. The transfer is summarized, and the
 * witness is flagged rather than described.
 */
export const getEthTypedDataApproval = ({
	domain,
	types,
	message
}: WalletConnectEthSignTypedDataV4): WalletConnectEthTypedDataApproval | undefined => {
	const { EIP712Domain: _EIP712Domain, ...rest } = types;

	try {
		// Matched inside the `try` as well: the types are the dApp's own, and a struct declared as
		// anything but a list of members can throw while it is compared. Such a payload is left
		// unsummarized, as one with a non-conforming value is, rather than breaking the review.
		const schema = ETH_TYPED_DATA_APPROVAL_SCHEMAS.find((schema) =>
			matchesApprovalSchema({ types: rest, schema })
		);

		if (isNullish(schema)) {
			return;
		}

		assertValidEthTypedData({ types: rest, primaryType: schema.primaryType, message });
		assertValidEthTypedDataDomain(domain);

		const approval = schema.toApproval({ message, domain });

		return schema.witness === true ? { ...approval, hasWitness: true } : approval;
	} catch (_err: unknown) {
		// A payload that does not conform to its own schema is not summarized: it
		// is rejected for signing anyway, and any value read from it would be
		// describing something the user cannot sign.
	}
};

/**
 * Asserts that the typed data being hashed belongs to the chain the session was granted for.
 *
 * The domain separator carries the chain, and OISY's Ethereum key carries none: one key signs for
 * every EVM network. So without this the chain a dApp connected under constrains nothing. A session
 * scoped to a testnet could ask for a domain on mainnet, and the digest it got back would be
 * accepted there by a real token — an unlimited permit obtained through a session that was never
 * granted mainnet at all.
 *
 * The envelope chain is required too. Treating an absent or unrecognised one as "nothing to check"
 * would leave the check bypassable by simply omitting it.
 *
 * A domain that states no chain is rejected on the same grounds rather than waved through: such a
 * signature is bound to no network, which makes it valid on all of them.
 */
const assertTypedDataChain = ({
	domain,
	sessionChainId
}: {
	domain: TypedDataDomain;
	sessionChainId: string | undefined;
}): void => {
	const granted = nonNullish(sessionChainId)
		? toTypedDataDomainChainId(EIP155_CHAINS[sessionChainId]?.chainId)
		: undefined;

	if (isNullish(granted)) {
		throw new WalletConnectEthTypedDataError(
			`The session states no chain OISY recognizes ("${sessionChainId ?? 'none'}"), so there is nothing the signed domain can be held to.`
		);
	}

	const signed = toTypedDataDomainChainId(domain.chainId);

	if (isNullish(signed)) {
		throw new WalletConnectEthTypedDataError(
			'The EIP-712 domain states no chain, which would make the signature valid on every one of them.'
		);
	}

	if (signed !== granted) {
		throw new WalletConnectEthTypedDataError(
			`The EIP-712 domain is on chain ${signed}, which this session was not granted: it connected for chain ${granted}.`
		);
	}
};

export const getSignParamsMessageTypedDataV4Hash = ({
	params,
	sessionChainId
}: {
	params: string[];
	sessionChainId: string | undefined;
}): string => {
	const { domain, types, message } = getSignParamsMessageTypedDataV4(params);
	const { EIP712Domain: _, ...rest } = types;

	// Reject type-invalid payloads before hashing so we only sign typed data
	// that conforms to its declared schema.
	assertValidEthTypedData({
		types: rest,
		primaryType: TypedDataEncoder.getPrimaryType(rest),
		message
	});
	assertValidEthTypedDataDomain(domain);

	// Checked here rather than in the review, so that the gate and the signer cannot disagree:
	// both reach the digest through this function, and neither can produce one without a chain.
	assertTypedDataChain({ domain, sessionChainId });

	return TypedDataEncoder.hash(domain, { ...rest }, message);
};

/**
 * Whether a request carries EIP-712 typed data, i.e. whether its payload is
 * interpreted as typed data rather than as a raw message. This is decided by the
 * method alone, never by the shape of the payload: a `personal_sign` payload
 * that happens to parse as typed data is still only ever a raw message.
 */
export const isEthSignTypedDataMethod = (method: string): boolean =>
	SESSION_REQUEST_ETH_SIGN_TYPED_DATA_METHODS.includes(method);

/**
 * The struct an EIP-712 payload hashes, as the hash derives it from the type graph.
 *
 * The payload's own `primaryType` is never hashed: `TypedDataEncoder.hash` roots the digest at the
 * one struct no other struct references, whatever the payload declares. That field is the
 * request's label for itself, and naming the request after it would let a struct granting an
 * allowance read as whatever the dApp chose to call it.
 *
 * `undefined` for a type graph with no single root, which is not signed at all.
 */
export const getEthTypedDataPrimaryType = ({
	types
}: Pick<WalletConnectEthSignTypedDataV4, 'types'>): string | undefined => {
	try {
		const { EIP712Domain: _EIP712Domain, ...rest } = types;

		return TypedDataEncoder.getPrimaryType(rest);
	} catch (_err: unknown) {
		// No types, or no single root: such typed data is warned about and blocked as invalid, not
		// named.
	}
};

/**
 * The structs an EIP-712 payload hashes, the one it is rooted at and the ones it declares beneath.
 *
 * `eth_signTypedData_v4` shows `eth_signTypedData_v4` as its method, which names the RPC call and
 * not the thing being signed. What a signature authorizes is the struct: an `ERC-2612 Permit` and a
 * `TransferWithAuthorization` arrive through the same method and do entirely different things.
 *
 * The root is the primary type as the hash derives it from the type graph, never the `primaryType`
 * the payload declares. The two need not agree, and only the derived one is hashed, so listing the
 * declared field would name a struct the signature does not cover.
 */
export const getEthTypedDataMethods = ({
	types
}: WalletConnectEthSignTypedDataV4): { name: string; depth: number }[] => {
	const root = getEthTypedDataPrimaryType({ types });

	// Typed data whose root cannot be resolved would not be signed at all, and is warned about and
	// blocked as invalid rather than named here. `getPrimaryType` is what rejects a payload declaring
	// a struct nothing reaches, so this covers that case too.
	if (isNullish(root)) {
		return [];
	}

	const { EIP712Domain: _EIP712Domain, ...rest } = types;

	const methods: { name: string; depth: number }[] = [];
	const walked = new Set<string>();

	// Walked from the root rather than read off the keys of `types`, so each struct is listed
	// beneath the one that declares it. Reading the keys put every struct at one level, which
	// said a struct nested two deep was a member of the root, and would have named a declaration
	// the root never reaches as though the signature covered it.
	const walk = ({ name, depth }: { name: string; depth: number }) => {
		if (walked.has(name)) {
			return;
		}

		walked.add(name);

		methods.push({ name, depth });

		(rest[name] ?? []).forEach(({ type }) => {
			// A member declared as an array is the same struct, however many dimensions deep.
			const member = type.replace(/(\[\d*\])*$/, '');

			if (member in rest) {
				walk({ name: member, depth: depth + 1 });
			}
		});
	};

	walk({ name: root, depth: 0 });

	return methods;
};

/**
 * Whether a request would be signed without OISY being able to state what it authorizes.
 *
 * A signature is not a lesser thing than a transaction. A marketplace order sells an NFT, and the
 * witness of a Permit2 transfer ties the tokens it releases to terms only the spender reads; each is
 * something OISY does not recognise, and each used to be previewed as an application, a method
 * name and a collapsed blob of JSON, with approval enabled and nothing said about what signing it
 * would allow.
 *
 * This is the `eth_sendTransaction` fallback in the other review: the summary is built from an
 * allowlist, and everything the allowlist does not cover falls through to a preview that states
 * nothing rather than to one that states it cannot say. Recognising one more schema improves what
 * the user is told; it is not what stands between them and an unexplained signature.
 *
 * A Permit2 witness transfer is one of these although the summary states its transfer: the
 * witness is signed too, and nothing describes it.
 *
 * `false` for a raw-message method. Those carry no schema and OISY makes no claim about them: the
 * message shown is the message signed, so there is no summary that could be silently absent.
 * `false`, too, for typed data that fails to sign at all, which {@link hasInvalidTypedData} already
 * warns about and blocks.
 */
export const hasUnreviewableTypedData = ({
	method,
	params,
	sessionChainId
}: {
	method: string;
	params: string[];
	sessionChainId: string | undefined;
}): boolean => {
	if (!isEthSignTypedDataMethod(method)) {
		return false;
	}

	if (hasInvalidTypedData({ method, params, sessionChainId })) {
		return false;
	}

	try {
		const approval = getEthTypedDataApproval(getSignParamsMessageTypedDataV4(params));

		return isNullish(approval) || approval.hasWitness === true;
	} catch (_err: unknown) {
		// Typed data that cannot even be read is the invalid case above, not this one.
		return false;
	}
};

/**
 * Whether a typed-data request would fail to sign — i.e. its typed data cannot
 * be parsed, validated, and hashed. Used by the confirmation UI to warn and
 * disable approval, so the preview mirrors what the signer would do (which
 * rejects any such typed-data request).
 *
 * Returns `false` for raw-message methods (e.g. `personal_sign`), which are
 * signed differently and stay approvable.
 */
export const hasInvalidTypedData = ({
	method,
	params,
	sessionChainId
}: {
	method: string;
	params: string[];
	sessionChainId: string | undefined;
}): boolean => {
	if (!isEthSignTypedDataMethod(method)) {
		return false;
	}

	try {
		getSignParamsMessageTypedDataV4Hash({ params, sessionChainId });
		return false;
	} catch (_err: unknown) {
		return true;
	}
};

// `0x` followed by an even number of hex digits, the one form the review and the signer decode alike.
const SIGN_MESSAGE_HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

/**
 * Whether a raw-message request (`personal_sign`, `eth_sign`) carries its message in a form OISY
 * does not sign: anything but `0x` followed by an even number of hex digits.
 *
 * The signer hex-decodes whatever string it is handed, with or without the prefix, while the
 * review decodes a `0x` payload only and shows any other string as it is. Held to the one form
 * both read the same way, the text the review shows is the text that is signed.
 *
 * Returns `false` for typed-data methods, which carry no raw message.
 */
export const hasInvalidSignMessage = ({
	method,
	params
}: {
	method: string;
	params: string[];
}): boolean => {
	if (isEthSignTypedDataMethod(method)) {
		return false;
	}

	const message: string | undefined = getSignParamsMessageHex(params);

	return typeof message !== 'string' || !SIGN_MESSAGE_HEX.test(message);
};

/**
 * Whether a `personal_sign` or `eth_sign` request would sign one of Liquidium's account instructions.
 *
 * OISY keeps the user's Liquidium account under this same Ethereum key, and signs those instructions
 * itself without showing them. A signature over one, given to an app, acts on that account, which
 * holds what the user lends through Earn, whatever the app says it asks for.
 *
 * Read from the bytes the signer signs, not from the text the review shows: the signer drops every
 * leading `0x` and decodes the rest as hex, and signs nothing when that fails.
 */
export const isLiquidiumAccountMessage = ({
	method,
	params
}: {
	method: string;
	params: string[];
}): boolean => {
	if (method !== SESSION_REQUEST_PERSONAL_SIGN && method !== SESSION_REQUEST_ETH_SIGN) {
		return false;
	}

	const message = getSignParamsMessageHex(params);

	if (isNullish(message)) {
		return false;
	}

	let bytes: Uint8Array;

	try {
		bytes = getBytes(`0x${message.replace(/^(0x)+/, '')}`);
	} catch (_: unknown) {
		return false;
	}

	return LIQUIDIUM_ACCOUNT_MESSAGE_PREFIXES.some((prefix) => {
		const prefixBytes = toUtf8Bytes(prefix);

		return (
			prefixBytes.length <= bytes.length &&
			prefixBytes.every((byte, index) => byte === bytes[index])
		);
	});
};

export const convertHexToUtf8 = (value: string): string => {
	if (isHexString(value)) {
		try {
			return toUtf8String(value);
		} catch (err: unknown) {
			// We ignore the issue and display the encoded value for now.
			consoleError(err);
		}
	}

	return value;
};
