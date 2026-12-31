import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { EURC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc20/tokens.eurc.env';
import { USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc20/tokens.usdc.env';
import { BASE_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens.eth.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { CKETH_ABI } from '$eth/constants/cketh.constants';
import {
	ERC20_APPROVE_HASH,
	ERC20_DECREASE_ALLOWANCE_HASH,
	ERC20_INCREASE_ALLOWANCE_HASH,
	ERC20_TRANSFER_HASH
} from '$eth/constants/erc20.constants';
import {
	SESSION_REQUEST_ETH_SIGN,
	SESSION_REQUEST_ETH_SIGN_LEGACY,
	SESSION_REQUEST_ETH_SIGN_V4,
	SESSION_REQUEST_PERSONAL_SIGN
} from '$eth/constants/wallet-connect.constants';
import { isErc721Approval } from '$eth/services/erc721.services';
import { send as executeSend } from '$eth/services/send.services';
import { send, signMessage } from '$eth/services/wallet-connect.services';
import { EthNonceReadError, EthSubmissionUnconfirmedError } from '$eth/types/send';
import type { WalletConnectEthSignTypedDataV4 } from '$eth/types/wallet-connect';
import { signMessage as signMessageApi, signPrehash } from '$lib/api/signer.api';
import { ZERO } from '$lib/constants/app.constants';
import { UNEXPECTED_ERROR } from '$lib/constants/wallet-connect.constants';
import { authStore } from '$lib/stores/auth.store';
import { i18n } from '$lib/stores/i18n.store';
import * as toastsStore from '$lib/stores/toasts.store';
import type { WalletConnectListener } from '$lib/types/wallet-connect';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import {
	encodeCkDepositErc20,
	encodeCkDepositEth,
	mockCkDepositHelperContractAddress,
	mockCkDepositSubaccount
} from '$tests/mocks/ck-deposit.mock';
import { mockCkMinterInfo } from '$tests/mocks/ck-minter.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity, mockPrincipal } from '$tests/mocks/identity.mock';
import { mockLiquidiumLinkWalletMessageHex } from '$tests/mocks/liquidium-message.mock';
import {
	encodeUniswapEurcToUsdc,
	mockUniswapRouter,
	mockUniswapWallet
} from '$tests/mocks/uniswap.mock';
import { toNullable } from '@dfinity/utils';
import { encodePrincipalToEthAddress } from '@icp-sdk/canisters/cketh';
import { Principal } from '@icp-sdk/core/principal';
import type { WalletKitTypes } from '@reown/walletkit';
import { Interface } from 'ethers/abi';
import { getIcapAddress } from 'ethers/address';
import { SigningKey } from 'ethers/crypto';
import { Transaction } from 'ethers/transaction';
import { hexlify, toUtf8Bytes } from 'ethers/utils';
import { get } from 'svelte/store';

vi.mock('$lib/api/signer.api', () => ({
	signPrehash: vi.fn(),
	signMessage: vi.fn()
}));

vi.mock('$eth/services/send.services', () => ({
	send: vi.fn()
}));

vi.mock('$eth/services/erc721.services', () => ({
	isErc721Approval: vi.fn()
}));

const HOLDER = '0x96329840d29ab4ac4A324cA0B01F64EAE7aA7a6a';
const SPENDER = '0xcA11bde05977b3631167028862bE2a173976CA11';
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';

// The signer canister returns r ‖ s followed by the bare y-parity, 0 or 1.
const SIGNATURE_R_S = `${'11'.repeat(32)}${'22'.repeat(32)}`;
const signerSignature = (parity: 0 | 1): string => `0x${SIGNATURE_R_S}0${parity}`;
// The same signature with `v` as 27 (0x1b) or 28 (0x1c), the form a dApp verifies on-chain.
const dappSignature = (v: 27 | 28): string => `0x${SIGNATURE_R_S}${v.toString(16)}`;

const daiPermitJson = (allowed: unknown): string => {
	const typedData: WalletConnectEthSignTypedDataV4 = {
		domain: { name: 'Dai Stablecoin', version: '1', chainId: '1', verifyingContract: DAI },
		types: {
			EIP712Domain: [
				{ name: 'name', type: 'string' },
				{ name: 'version', type: 'string' },
				{ name: 'chainId', type: 'uint256' },
				{ name: 'verifyingContract', type: 'address' }
			],
			Permit: [
				{ name: 'holder', type: 'address' },
				{ name: 'spender', type: 'address' },
				{ name: 'nonce', type: 'uint256' },
				{ name: 'expiry', type: 'uint256' },
				{ name: 'allowed', type: 'bool' }
			]
		},
		primaryType: 'Permit',
		message: { holder: HOLDER, spender: SPENDER, nonce: '0', expiry: '1893456000', allowed }
	};
	return JSON.stringify(typedData);
};

describe('eth wallet-connect.services', () => {
	describe('signMessage', () => {
		const mockListener = {
			rejectRequest: vi.fn(),
			approveRequest: vi.fn()
		} as unknown as WalletConnectListener;

		const buildRequest = ({
			method,
			params
		}: {
			method: string;
			params: string[];
		}): WalletKitTypes.SessionRequest =>
			({
				id: 1,
				topic: 'mock-topic',
				// A WalletConnect envelope states its chain in CAIP-2, which is what the signing path
				// holds the EIP-712 domain to. Every fixture below is a chain 1 domain.
				params: { chainId: 'eip155:1', request: { method, params } }
			}) as unknown as WalletKitTypes.SessionRequest;

		const buildParams = (request: WalletKitTypes.SessionRequest) => ({
			request,
			listener: mockListener,
			modalNext: vi.fn(),
			progress: vi.fn(),
			acknowledged: false
		});

		beforeEach(() => {
			vi.clearAllMocks();
			authStore.setForTesting(mockIdentity);
			vi.mocked(signPrehash).mockResolvedValue(signerSignature(0));
			vi.mocked(signMessageApi).mockResolvedValue(signerSignature(1));
		});

		describe('typed data OISY cannot describe', () => {
			// A struct no summary schema matches, on the session's chain, that would sign.
			const orderRequest = () =>
				buildRequest({
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						HOLDER,
						JSON.stringify({
							domain: { name: 'Marketplace', chainId: '1', verifyingContract: DAI },
							types: {
								EIP712Domain: [
									{ name: 'name', type: 'string' },
									{ name: 'chainId', type: 'uint256' },
									{ name: 'verifyingContract', type: 'address' }
								],
								Order: [
									{ name: 'offerer', type: 'address' },
									{ name: 'price', type: 'uint256' }
								]
							},
							primaryType: 'Order',
							message: { offerer: HOLDER, price: '1' }
						})
					]
				});

			it('refuses it when the review did not confirm it', async () => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const { success } = await signMessage(buildParams(orderRequest()));

				expect(success).toBeFalsy();
				expect(signPrehash).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: get(i18n).wallet_connect.error.unexplained_request_unconfirmed }
				});
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					id: 1,
					error: UNEXPECTED_ERROR
				});
			});

			it('signs it once the review confirmed it', async () => {
				const result = await signMessage({
					...buildParams(orderRequest()),
					acknowledged: true
				});

				expect(result).toStrictEqual({ success: true });
				expect(signPrehash).toHaveBeenCalledOnce();
			});
		});

		describe('a message that is a Liquidium account instruction', () => {
			const linkWalletRequest = () =>
				buildRequest({
					method: SESSION_REQUEST_PERSONAL_SIGN,
					params: [mockLiquidiumLinkWalletMessageHex, HOLDER]
				});

			it('refuses it when the review did not confirm it', async () => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const { success } = await signMessage(buildParams(linkWalletRequest()));

				expect(success).toBeFalsy();
				expect(signMessageApi).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: get(i18n).wallet_connect.error.liquidium_message_unconfirmed }
				});
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					id: 1,
					error: UNEXPECTED_ERROR
				});
			});

			it('signs it once the review confirmed it', async () => {
				const result = await signMessage({
					...buildParams(linkWalletRequest()),
					acknowledged: true
				});

				expect(result).toStrictEqual({ success: true });
				expect(signMessageApi).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ message: mockLiquidiumLinkWalletMessageHex })
				);
			});
		});

		it('signs a valid typed-data permit via signPrehash and approves', async () => {
			const request = buildRequest({
				method: SESSION_REQUEST_ETH_SIGN_V4,
				params: [HOLDER, daiPermitJson(true)]
			});

			const result = await signMessage(buildParams(request));

			expect(result).toStrictEqual({ success: true });
			expect(signPrehash).toHaveBeenCalledOnce();
			expect(signMessageApi).not.toHaveBeenCalled();
			expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
				id: request.id,
				topic: request.topic,
				message: dappSignature(27)
			});
			expect(mockListener.rejectRequest).not.toHaveBeenCalled();
		});

		it('rejects a type-invalid typed-data permit and never signs', async () => {
			// `allowed` is the string "false": ethers would coerce it to the boolean
			// true, so the request must be rejected, not signed or downgraded.
			const request = buildRequest({
				method: SESSION_REQUEST_ETH_SIGN_V4,
				params: [HOLDER, daiPermitJson('false')]
			});

			const result = await signMessage(buildParams(request));

			expect(result.success).toBeFalsy();
			expect(signPrehash).not.toHaveBeenCalled();
			expect(signMessageApi).not.toHaveBeenCalled();
			expect(mockListener.approveRequest).not.toHaveBeenCalled();
			expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
				topic: request.topic,
				id: request.id,
				error: UNEXPECTED_ERROR
			});
		});

		// `ethers` hashes an address written without `0x`, or in the ICAP form, as the `0x` one, while
		// the review reads the text it is given.
		it.each([
			{ form: 'without the 0x prefix', verifyingContract: DAI.slice(2) },
			{ form: 'in the ICAP form', verifyingContract: getIcapAddress(DAI) }
		])(
			'rejects a typed-data permit whose token contract is written $form and never signs',
			async ({ verifyingContract }) => {
				const typedData: WalletConnectEthSignTypedDataV4 = JSON.parse(daiPermitJson(true));
				const request = buildRequest({
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						HOLDER,
						JSON.stringify({ ...typedData, domain: { ...typedData.domain, verifyingContract } })
					]
				});

				const result = await signMessage(buildParams(request));

				expect(result.success).toBeFalsy();
				expect(signPrehash).not.toHaveBeenCalled();
				expect(signMessageApi).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: request.topic,
					id: request.id,
					error: UNEXPECTED_ERROR
				});
			}
		);

		it('rejects a v4 request that fails to hash for a non-validation reason', async () => {
			// Malformed JSON makes the typed-data hash throw a non-validation error; a
			// v4 request must still be rejected, never downgraded to raw signing.
			const request = buildRequest({
				method: SESSION_REQUEST_ETH_SIGN_V4,
				params: [HOLDER, '{ not valid json ']
			});

			const result = await signMessage(buildParams(request));

			expect(result.success).toBeFalsy();
			expect(signPrehash).not.toHaveBeenCalled();
			expect(signMessageApi).not.toHaveBeenCalled();
			expect(mockListener.approveRequest).not.toHaveBeenCalled();
			expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
				topic: request.topic,
				id: request.id,
				error: UNEXPECTED_ERROR
			});
		});

		it('signs a valid typed-data permit via signPrehash for the legacy typed-data method', async () => {
			const request = buildRequest({
				method: SESSION_REQUEST_ETH_SIGN_LEGACY,
				params: [HOLDER, daiPermitJson(true)]
			});

			const result = await signMessage(buildParams(request));

			expect(result).toStrictEqual({ success: true });
			expect(signPrehash).toHaveBeenCalledOnce();
			expect(signMessageApi).not.toHaveBeenCalled();
		});

		it('signs a plain (non-typed-data) message as a raw message', async () => {
			const message = '0x48656c6c6f'; // "Hello"
			const request = buildRequest({
				method: SESSION_REQUEST_PERSONAL_SIGN,
				params: [message, HOLDER]
			});

			const result = await signMessage(buildParams(request));

			expect(result).toStrictEqual({ success: true });
			expect(signPrehash).not.toHaveBeenCalled();
			expect(signMessageApi).toHaveBeenCalledOnce();
			expect(vi.mocked(signMessageApi).mock.calls[0][0]).toMatchObject({ message });
			expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
				id: request.id,
				topic: request.topic,
				message: dappSignature(28)
			});
		});

		describe.each([SESSION_REQUEST_PERSONAL_SIGN, SESSION_REQUEST_ETH_SIGN])(
			'a %s message the review would not show as it is signed',
			(method) => {
				// The signer hex-decodes these, or fails to, while the review shows them as text.
				it.each([
					{ form: 'hex without the 0x prefix', message: '48656c6c6f' },
					{ form: 'plain text', message: 'Hello' },
					{ form: 'hex of half a byte', message: '0x48656c6c6' },
					{ form: 'hex with the prefix twice', message: '0x0x48656c6c6f' },
					{ form: 'typed-data JSON', message: daiPermitJson(true) },
					{ form: 'an array of 0x hex', message: ['0x48656c6c6f'] as unknown as string }
				])('is refused, never signed, when sent as $form', async ({ message }) => {
					const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

					const params = buildParams(
						buildRequest({
							method,
							params: method === SESSION_REQUEST_ETH_SIGN ? [HOLDER, message] : [message, HOLDER]
						})
					);

					const { success } = await signMessage(params);

					expect(success).toBeFalsy();
					expect(params.modalNext).not.toHaveBeenCalled();
					expect(signMessageApi).not.toHaveBeenCalled();
					expect(signPrehash).not.toHaveBeenCalled();
					expect(spyToastsError).toHaveBeenCalledWith({
						msg: { text: get(i18n).wallet_connect.error.invalid_sign_message }
					});
					expect(mockListener.approveRequest).not.toHaveBeenCalled();
					expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
						topic: 'mock-topic',
						id: 1,
						error: UNEXPECTED_ERROR
					});
				});

				it('is refused, never signed, when the params are not an array', async () => {
					const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

					const params = buildParams(buildRequest({ method, params: {} as unknown as string[] }));

					const { success } = await signMessage(params);

					expect(success).toBeFalsy();
					expect(signMessageApi).not.toHaveBeenCalled();
					expect(spyToastsError).toHaveBeenCalledWith({
						msg: { text: get(i18n).wallet_connect.error.invalid_sign_message }
					});
					expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
						topic: 'mock-topic',
						id: 1,
						error: UNEXPECTED_ERROR
					});
				});
			}
		);

		it.each([SESSION_REQUEST_PERSONAL_SIGN, SESSION_REQUEST_ETH_SIGN])(
			'signs a valid typed-data permit sent through %s as a raw message, never as EIP-712',
			async (method) => {
				// A dApp can dress an executable EIP-712 authorization as a plain message
				// request. It is approved as a plain message, so it must be signed as one.
				const message = hexlify(toUtf8Bytes(daiPermitJson(true)));
				// `eth_sign` takes [address, data] while `personal_sign` takes [data, address].
				const request = buildRequest({
					method,
					params: method === SESSION_REQUEST_ETH_SIGN ? [HOLDER, message] : [message, HOLDER]
				});

				const result = await signMessage(buildParams(request));

				expect(result).toStrictEqual({ success: true });
				expect(signPrehash).not.toHaveBeenCalled();
				expect(signMessageApi).toHaveBeenCalledOnce();
				expect(vi.mocked(signMessageApi).mock.calls[0][0]).toMatchObject({ message });
				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					id: request.id,
					topic: request.topic,
					message: dappSignature(28)
				});
			}
		);

		it.each([
			{ method: SESSION_REQUEST_ETH_SIGN_V4, parity: 0, v: 27 },
			{ method: SESSION_REQUEST_ETH_SIGN_V4, parity: 1, v: 28 },
			{ method: SESSION_REQUEST_PERSONAL_SIGN, parity: 0, v: 27 },
			{ method: SESSION_REQUEST_PERSONAL_SIGN, parity: 1, v: 28 }
		] as const)(
			'returns the $method signature with signer parity $parity to the dApp with v $v',
			async ({ method, parity, v }) => {
				// A contract verifying the signature on-chain (e.g. an ERC-2612 `permit`) accepts
				// `v` only as 27 or 28, so the bare parity the signer appends is re-encoded.
				vi.mocked(signPrehash).mockResolvedValue(signerSignature(parity));
				vi.mocked(signMessageApi).mockResolvedValue(signerSignature(parity));

				const request = buildRequest({
					method,
					params:
						method === SESSION_REQUEST_ETH_SIGN_V4
							? [HOLDER, daiPermitJson(true)]
							: ['0x48656c6c6f', HOLDER]
				});

				const result = await signMessage(buildParams(request));

				expect(result).toStrictEqual({ success: true });
				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					id: request.id,
					topic: request.topic,
					message: dappSignature(v)
				});
			}
		);
	});

	describe('send', () => {
		const mockListener = {
			rejectRequest: vi.fn(),
			approveRequest: vi.fn()
		} as unknown as WalletConnectListener;

		const estimatedGas = 250_000n;

		const buildParams = ({
			gas,
			data,
			amount = ZERO
		}: { gas?: string; data?: string; amount?: bigint } = {}) => ({
			request: {
				id: 1,
				topic: 'mock-topic',
				params: {
					request: {
						method: 'eth_sendTransaction',
						params: [{ from: HOLDER, to: SPENDER, gas, data }]
					}
				}
			} as unknown as WalletKitTypes.SessionRequest,
			listener: mockListener,
			address: HOLDER,
			amount,
			fee: {
				maxFeePerGas: 1_000_000_000n,
				maxPriorityFeePerGas: 100_000_000n,
				gas: estimatedGas
			},
			modalNext: vi.fn(),
			progress: vi.fn(),
			token: ETHEREUM_TOKEN,
			identity: mockIdentity,
			minterInfo: undefined,
			sourceNetwork: ETHEREUM_NETWORK,
			targetNetwork: ETHEREUM_NETWORK,
			unknownCallAcknowledged: false,
			tokens: []
		});

		beforeEach(() => {
			vi.clearAllMocks();
			vi.mocked(executeSend).mockResolvedValue({ hash: '0xHASH', nonce: 1 });
			vi.mocked(isErc721Approval).mockResolvedValue(false);
		});

		// The review describes this swap, so it asks for no confirmation, and signing reads the call
		// with the same tokens and so does not take it for one OISY cannot read.
		it('signs a Uniswap swap the review describes without the confirmation', async () => {
			const data = encodeUniswapEurcToUsdc();
			const params = buildParams();

			const { success } = await send({
				...params,
				request: {
					...params.request,
					params: {
						request: {
							method: 'eth_sendTransaction',
							params: [{ from: mockUniswapWallet, to: mockUniswapRouter, data }]
						}
					}
				} as unknown as WalletKitTypes.SessionRequest,
				address: mockUniswapWallet,
				token: BASE_ETH_TOKEN,
				sourceNetwork: BASE_NETWORK,
				targetNetwork: BASE_NETWORK,
				tokens: [EURC_TOKEN, USDC_TOKEN]
			});

			expect(success).toBeTruthy();
			expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({
				to: mockUniswapRouter,
				data
			});
		});

		describe('a call OISY cannot read', () => {
			const data = '0xdeadbeef';

			it('refuses it when the review did not confirm it', async () => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const { success } = await send(buildParams({ data }));

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledWith({
					msg: { text: get(i18n).wallet_connect.error.unexplained_request_unconfirmed }
				});
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					id: 1,
					error: UNEXPECTED_ERROR
				});
			});

			it('signs it once the review confirmed it', async () => {
				const { success } = await send({ ...buildParams({ data }), unknownCallAcknowledged: true });

				expect(success).toBeTruthy();
				expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({ data });
			});
		});

		it('signs the gas limit the dApp requested', async () => {
			const { success } = await send(buildParams({ gas: '0x1e8480' }));

			expect(success).toBeTruthy();
			expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({ gas: 2_000_000n });
		});

		it('signs the gas OISY resolved when the request carries none', async () => {
			const { success } = await send(buildParams());

			expect(success).toBeTruthy();
			expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({ gas: estimatedGas });
		});

		it('signs the gas OISY resolved when the requested limit is not a usable quantity', async () => {
			const { success } = await send(buildParams({ gas: '0x' }));

			expect(success).toBeTruthy();
			expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({ gas: estimatedGas });
		});

		describe('a broadcast the node refuses', () => {
			const transaction = Transaction.from({
				type: 2,
				chainId: 42161n,
				nonce: 10,
				maxPriorityFeePerGas: ZERO,
				maxFeePerGas: 20_000_000n,
				gasLimit: 21_000n,
				to: SPENDER,
				value: ZERO,
				data: '0xa9059cbb'
			});

			transaction.signature = new SigningKey(
				'0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
			).sign(transaction.unsignedHash);

			const signedTransaction = transaction.serialized;

			// As ethers hands it over: the node's answer under `error`, and the request, the signed
			// transaction inside, under `payload` and in the message.
			const err = Object.assign(
				new Error(`could not coalesce error (… "params": [ "${signedTransaction}" ] …)`),
				{
					code: 'UNKNOWN_ERROR',
					error: {
						code: -32000,
						message: 'intrinsic gas too low: gas 21000, minimum needed 29604'
					},
					payload: {
						id: 9,
						jsonrpc: '2.0',
						method: 'eth_sendRawTransaction',
						params: [signedTransaction]
					}
				}
			);

			beforeEach(() => {
				vi.mocked(executeSend).mockRejectedValue(err);
			});

			it('shows the node message, the hash and the unsigned transaction, never the signed one', async () => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');
				const spyToastsErrorNoTrace = vi.spyOn(toastsStore, 'toastsErrorNoTrace');

				const result = await send(buildParams({ data: '0xa9059cbb' }));

				expect(result).toStrictEqual({ success: false, err });

				expect(spyToastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: {
						text: [
							`${get(i18n).wallet_connect.error.unexpected_processing_request} / intrinsic gas too low: gas 21000, minimum needed 29604`,
							`Transaction hash: ${transaction.hash}`,
							`Unsigned transaction: ${transaction.unsignedSerialized}`
						].join('<br>'),
						renderAsHtml: true
					},
					err
				});

				expect(spyToastsError).not.toHaveBeenCalled();
			});

			it('rejects the request of the dApp', async () => {
				await send(buildParams({ data: '0xa9059cbb' }));

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					id: 1,
					error: UNEXPECTED_ERROR
				});
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
			});
		});

		describe('a token call that sends native value along with it', () => {
			// An address and an amount, as every one of these calls takes them.
			const args = `${'00'.repeat(12)}${'de'.repeat(20)}${'de'.repeat(32)}`;

			const tokenCalls = [
				ERC20_TRANSFER_HASH,
				ERC20_APPROVE_HASH,
				ERC20_INCREASE_ALLOWANCE_HASH,
				ERC20_DECREASE_ALLOWANCE_HASH
			];

			it.each(tokenCalls)('refuses selector %s and never signs', async (selector) => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const params = buildParams({
					data: `${selector}${args}`,
					amount: 5_000_000_000_000_000_000n
				});

				const { success } = await send(params);

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
				expect(params.modalNext).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: {
						text: replacePlaceholders(get(i18n).wallet_connect.error.token_call_with_value, {
							$amount: `5 ${ETHEREUM_TOKEN.symbol}`
						})
					}
				});
			});

			it.each(tokenCalls)('signs selector %s carrying no native value', async (selector) => {
				const { success } = await send(buildParams({ data: `${selector}${args}` }));

				expect(success).toBeTruthy();
				expect(executeSend).toHaveBeenCalledOnce();
			});
		});

		// The review holds an approval whose amount names an NFT of the contract, and signing asks the
		// contract the same question.
		describe('an approval whose amount names an NFT', () => {
			const encodeApprove = (value: bigint): string =>
				new Interface(['function approve(address spender, uint256 value)']).encodeFunctionData(
					'approve',
					[HOLDER, value]
				);

			const expectRefused = async (params: ReturnType<typeof buildParams>) => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const { success } = await send(params);

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
				expect(params.modalNext).toHaveBeenCalledOnce();
				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: get(i18n).wallet_connect.error.unexplained_request_unconfirmed }
				});
				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					id: 1,
					error: UNEXPECTED_ERROR
				});
			};

			it('signs an approval the contract rules out as one of an NFT', async () => {
				const { success } = await send(buildParams({ data: encodeApprove(2_000_000n) }));

				expect(success).toBeTruthy();
				expect(executeSend).toHaveBeenCalledOnce();
				expect(isErc721Approval).toHaveBeenCalledExactlyOnceWith({
					networkId: ETHEREUM_NETWORK.id,
					address: SPENDER,
					tokenId: 2_000_000n
				});
			});

			it('asks the contract on the progress step, and signs only once it answers', async () => {
				let answer: (nft: boolean) => void = () => {};
				vi.mocked(isErc721Approval).mockReturnValue(
					new Promise<boolean>((resolve) => (answer = resolve))
				);

				const params = buildParams({ data: encodeApprove(2_000_000n) });

				const sending = send(params);

				await vi.waitFor(() => expect(isErc721Approval).toHaveBeenCalledOnce());

				expect(params.modalNext).toHaveBeenCalledOnce();
				expect(executeSend).not.toHaveBeenCalled();

				answer(false);

				const { success } = await sending;

				expect(success).toBeTruthy();
				expect(executeSend).toHaveBeenCalledOnce();
			});

			it('refuses an approval whose amount names an NFT', async () => {
				vi.mocked(isErc721Approval).mockResolvedValue(true);

				await expectRefused(buildParams({ data: encodeApprove(1n) }));
			});

			it('refuses an approval whose contract could not be asked', async () => {
				vi.mocked(isErc721Approval).mockRejectedValue(new Error('timeout'));

				await expectRefused(buildParams({ data: encodeApprove(1n) }));
			});

			it('refuses an approval whose arguments do not decode, without asking', async () => {
				await expectRefused(buildParams({ data: `${ERC20_APPROVE_HASH}deadbeef` }));

				expect(isErc721Approval).not.toHaveBeenCalled();
			});

			it.each([ERC20_TRANSFER_HASH, ERC20_INCREASE_ALLOWANCE_HASH, ERC20_DECREASE_ALLOWANCE_HASH])(
				'does not ask for selector %s',
				async (selector) => {
					const { success } = await send(
						buildParams({ data: `${selector}${encodeApprove(1n).slice(10)}` })
					);

					expect(success).toBeTruthy();
					expect(isErc721Approval).not.toHaveBeenCalled();
				}
			);
		});

		describe('ckETH helper contract', () => {
			// The ckETH helper contract on Ethereum mainnet, as the minter returns it.
			const CKETH_HELPER = '0x7574eB42cA208A4f6960ECCAfDF186D627dCC175';

			const minterInfo = {
				data: { ...mockCkMinterInfo, eth_helper_contract_address: toNullable(CKETH_HELPER) },
				certified: true
			};

			const encodeDeposit = (principal: Principal): string =>
				new Interface(CKETH_ABI).encodeFunctionData('deposit', [
					encodePrincipalToEthAddress(principal)
				]);

			const buildDepositParams = ({ to, data }: { to: string; data: string }) => {
				const params = buildParams();

				return {
					...params,
					request: {
						...params.request,
						params: {
							request: {
								method: 'eth_sendTransaction',
								params: [{ from: HOLDER, to, data }]
							}
						}
					} as unknown as WalletKitTypes.SessionRequest,
					amount: 1_000_000_000_000_000n,
					minterInfo,
					targetNetwork: ICP_NETWORK
				};
			};

			it('should sign a deposit to the principal of the user as the app sent it', async () => {
				const data = encodeDeposit(mockPrincipal);

				const { success } = await send(buildDepositParams({ to: CKETH_HELPER, data }));

				expect(success).toBeTruthy();
				expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({
					to: CKETH_HELPER,
					data,
					targetNetwork: ICP_NETWORK
				});
			});

			it.each([
				CKETH_HELPER,
				CKETH_HELPER.toLowerCase(),
				`0x${CKETH_HELPER.slice(2).toUpperCase()}`
			])(
				'should refuse a deposit to another principal sent to %s, and never sign it',
				async (to) => {
					const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

					const { success } = await send(
						buildDepositParams({
							to,
							data: encodeDeposit(Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai'))
						})
					);

					expect(success).toBeFalsy();
					expect(executeSend).not.toHaveBeenCalled();
					expect(mockListener.approveRequest).not.toHaveBeenCalled();
					expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
						msg: { text: get(i18n).wallet_connect.error.cketh_deposit_refused }
					});
				}
			);

			it('should refuse calldata to the helper that is not a deposit, and never sign it', async () => {
				const { success } = await send(
					buildDepositParams({ to: CKETH_HELPER, data: `${encodeDeposit(mockPrincipal)}00` })
				);

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
			});

			describe('while the helper contract is not confirmed', () => {
				const unconfirmed = [
					{ state: 'not loaded', info: undefined },
					{ state: 'not loadable', info: null },
					{ state: 'not certified', info: { ...minterInfo, certified: false } }
				];

				const owners = [
					{ owner: 'the user', principal: mockPrincipal },
					{
						owner: 'another principal',
						principal: Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai')
					}
				];

				// Without a confirmed helper the modal does not route the request to the Internet Computer,
				// so it reaches here as a contract call on Ethereum. The check is what stops it.
				it.each(unconfirmed.flatMap((state) => owners.map((owner) => ({ ...state, ...owner }))))(
					'should hold a deposit to $owner while the minter information is $state, and never sign it',
					async ({ info, principal }) => {
						const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

						const { success } = await send({
							...buildDepositParams({ to: CKETH_HELPER, data: encodeDeposit(principal) }),
							minterInfo: info,
							targetNetwork: ETHEREUM_NETWORK
						});

						expect(success).toBeFalsy();
						expect(executeSend).not.toHaveBeenCalled();
						expect(mockListener.approveRequest).not.toHaveBeenCalled();
						expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
							msg: { text: get(i18n).wallet_connect.error.cketh_helper_unconfirmed }
						});
					}
				);
			});

			// Only Ethereum and Sepolia have a ckETH helper contract. Elsewhere the address the minter
			// states is not one, so the request is the contract call it is there and not a conversion.
			it('should not check a deposit on an EVM network without ckETH', async () => {
				const data = encodeDeposit(Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai'));

				// Read as a call OISY cannot read there, which the review asks the user to confirm.
				const { success } = await send({
					...buildDepositParams({ to: CKETH_HELPER, data }),
					token: BASE_ETH_TOKEN,
					sourceNetwork: BASE_NETWORK,
					targetNetwork: BASE_NETWORK,
					unknownCallAcknowledged: true
				});

				expect(success).toBeTruthy();
				expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({
					to: CKETH_HELPER,
					data,
					sourceNetwork: BASE_NETWORK
				});
			});
		});

		describe('the ckETH minter helper that deposits to a subaccount', () => {
			const HELPER = mockCkDepositHelperContractAddress;

			const minterInfo = {
				data: {
					...mockCkMinterInfo,
					deposit_with_subaccount_helper_contract_address: toNullable(HELPER),
					supported_ckerc20_tokens: toNullable([
						{
							erc20_contract_address: USDT_TOKEN.address,
							ledger_canister_id: Principal.fromText('cngnf-vqaaa-aaaar-qag4q-cai'),
							ckerc20_token_symbol: 'ckUSDT'
						}
					])
				},
				certified: true
			};

			const buildDepositParams = (data: string) => {
				const params = buildParams();

				return {
					...params,
					request: {
						...params.request,
						params: {
							...params.request.params,
							chainId: 'eip155:1',
							request: {
								method: 'eth_sendTransaction',
								params: [{ from: HOLDER, to: HELPER, data }]
							}
						}
					},
					minterInfo,
					targetNetwork: ICP_NETWORK,
					tokens: [USDT_TOKEN]
				};
			};

			// A deposit to an account that is not the user's is reviewed with a warning, not refused.
			it('should sign a deposit to any account as the app sent it, without a confirmation', async () => {
				const data = encodeCkDepositErc20({
					address: USDT_TOKEN.address,
					amount: 50_000_000n,
					owner: Principal.fromText('hnnn4-iyaaa-aaaar-qb4bq-cai'),
					subaccount: mockCkDepositSubaccount
				});

				const { success } = await send(buildDepositParams(data));

				expect(success).toBeTruthy();
				expect(vi.mocked(executeSend).mock.calls[0][0]).toMatchObject({
					to: HELPER,
					data,
					targetNetwork: ICP_NETWORK
				});
			});

			it('should refuse a deposit of a token the minter does not convert, and never sign it', async () => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const { success } = await send(
					buildDepositParams(
						encodeCkDepositErc20({ address: SPENDER, amount: 50_000_000n, owner: mockPrincipal })
					)
				);

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: get(i18n).wallet_connect.error.ck_deposit_refused }
				});
			});

			it('should hold a deposit while the helper contract is not confirmed, and never sign it', async () => {
				const spyToastsError = vi.spyOn(toastsStore, 'toastsError');

				const { success } = await send({
					...buildDepositParams(encodeCkDepositEth({ owner: mockPrincipal })),
					minterInfo: undefined,
					targetNetwork: ETHEREUM_NETWORK
				});

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
				expect(spyToastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: get(i18n).wallet_connect.error.cketh_helper_unconfirmed }
				});
			});
		});

		describe('when the answer does not reach the dApp after the transaction is sent', () => {
			const err = new Error('Missing or invalid. Record was recently deleted');

			beforeEach(() => {
				vi.mocked(mockListener.approveRequest).mockRejectedValueOnce(err);
				vi.spyOn(toastsStore, 'toastsError').mockImplementation(() => Symbol('toast'));
				vi.spyOn(toastsStore, 'toastsErrorNoTrace').mockImplementation(() => Symbol('toast'));
			});

			it('says the transaction was sent, with its hash, rather than that the send failed', async () => {
				await expect(send(buildParams())).resolves.toEqual({ success: false });

				expect(executeSend).toHaveBeenCalledOnce();
				expect(toastsStore.toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: {
						text: `${en.wallet_connect.error.sent_not_answered}<br>Transaction hash: 0xHASH`,
						renderAsHtml: true
					},
					err
				});
				expect(toastsStore.toastsError).not.toHaveBeenCalled();
			});

			it('sends the dApp no rejection', async () => {
				await send(buildParams());

				expect(mockListener.approveRequest).toHaveBeenCalledExactlyOnceWith({
					id: 1,
					topic: 'mock-topic',
					message: '0xHASH'
				});
				expect(mockListener.rejectRequest).not.toHaveBeenCalled();
			});
		});

		describe('when the request has expired', () => {
			it('signs and sends nothing', async () => {
				const params = buildParams();

				const { success } = await send({
					...params,
					request: {
						...params.request,
						params: {
							request: {
								...params.request.params.request,
								expiryTimestamp: Math.floor(Date.now() / 1000) - 1
							}
						}
					} as unknown as WalletKitTypes.SessionRequest
				});

				expect(success).toBeFalsy();
				expect(executeSend).not.toHaveBeenCalled();
				expect(params.modalNext).not.toHaveBeenCalled();
				expect(mockListener.approveRequest).not.toHaveBeenCalled();
			});
		});

		describe('when the send fails', () => {
			beforeEach(() => {
				vi.spyOn(toastsStore, 'toastsError').mockImplementation(() => Symbol('toast'));
				vi.spyOn(toastsStore, 'toastsErrorNoTrace').mockImplementation(() => Symbol('toast'));
			});

			it('rejects the request and says whether the transaction may have reached the network', async () => {
				const err = new EthSubmissionUnconfirmedError(new Error('Internal error'));
				vi.mocked(executeSend).mockRejectedValueOnce(err);

				await expect(send(buildParams())).resolves.toEqual({ success: false, err });

				expect(mockListener.rejectRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					id: 1,
					error: UNEXPECTED_ERROR
				});
				expect(toastsStore.toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.send.error.ethereum_transaction_unconfirmed },
					err
				});
				expect(toastsStore.toastsError).not.toHaveBeenCalled();
			});

			it('says the transaction was not sent when its nonce could not be read', async () => {
				const err = new EthNonceReadError(new Error('Internal error'));
				vi.mocked(executeSend).mockRejectedValueOnce(err);

				await send(buildParams());

				expect(toastsStore.toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.send.error.ethereum_transaction_not_sent },
					err
				});
			});

			it('explains a balance that cannot pay for the transaction as the send flow does', async () => {
				const err = Object.assign(new Error('insufficient funds'), { code: 'INSUFFICIENT_FUNDS' });
				vi.mocked(executeSend).mockRejectedValueOnce(err);

				await send(buildParams());

				expect(toastsStore.toastsErrorNoTrace).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.send.error.ethereum_insufficient_funds },
					err
				});
			});

			it('keeps the generic WalletConnect message for an error it cannot explain', async () => {
				const err = new Error('Mock error');
				vi.mocked(executeSend).mockRejectedValueOnce(err);

				await expect(send(buildParams())).resolves.toEqual({ success: false, err });

				expect(toastsStore.toastsError).toHaveBeenCalledExactlyOnceWith({
					msg: { text: en.wallet_connect.error.unexpected_processing_request },
					err
				});
				expect(toastsStore.toastsErrorNoTrace).not.toHaveBeenCalled();
			});
		});
	});
});
