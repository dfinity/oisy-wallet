import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import EthWalletConnectMessage from '$eth/components/wallet-connect/EthWalletConnectMessage.svelte';
import {
	SESSION_REQUEST_ETH_SIGN_V4,
	SESSION_REQUEST_PERSONAL_SIGN
} from '$eth/constants/wallet-connect.constants';
import { loadErc20ScaledUiAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc20DefaultTokensStore } from '$eth/stores/erc20-default-tokens.store';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import * as walletConnectUtils from '$eth/utils/wallet-connect.utils';
import {
	getSignParamsMessageTypedDataV4,
	getSignParamsMessageUtf8
} from '$eth/utils/wallet-connect.utils';
import {
	MAX_UINT_160,
	MAX_UINT_256,
	WALLET_TIMER_INTERVAL_MILLIS
} from '$lib/constants/app.constants';
import { Languages } from '$lib/enums/languages';
import {
	formatSecondsToDate,
	formatToken,
	shortenWithMiddleEllipsis
} from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import en from '$tests/mocks/i18n.mock';
import type { WalletKitTypes } from '@reown/walletkit';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { hexlify, toUtf8Bytes } from 'ethers/utils';

vi.mock('$eth/services/erc20-scaled-ui-amount.services', async (importOriginal) => ({
	...(await importOriginal()),
	loadErc20ScaledUiAmount: vi.fn()
}));

describe('EthWalletConnectMessage', () => {
	// The raw message lives on its own tab. Reaching it is a click, not a scroll.
	const openRawTab = async (getByRole: (role: string, options: { name: string }) => HTMLElement) =>
		await fireEvent.click(getByRole('button', { name: en.wallet_connect.text.tab_raw_data }));

	const request: WalletKitTypes.SessionRequest = {
		params: {
			request: {
				method: SESSION_REQUEST_ETH_SIGN_V4,
				params: [
					'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
					'{' +
						'"types":' +
						'{' +
						'"PermitSingle":[{"name":"details","type":"PermitDetails"},{"name":"spender","type":"address"},{"name":"sigDeadline","type":"uint256"}],' +
						'"PermitDetails":[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}],' +
						'"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]' +
						'},' +
						'"domain":{"name":"Permit2","chainId":"1","verifyingContract":"0x000000000022d473030f116ddee9f6b43ac78ba3"},' +
						'"primaryType":"PermitSingle",' +
						'"message":' +
						'{' +
						'"details":' +
						'{' +
						'"token":"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",' +
						'"amount":"123456789123456789123456789123456789123456789",' +
						'"expiration":"1761743754","nonce":"0"' +
						'},' +
						'"spender":"0x66a9893cc07d91d95644aedd05d03f95e1dba8af",' +
						'"sigDeadline":"1759153554"' +
						'}' +
						'}'
				]
			},
			chainId: ETHEREUM_NETWORK.chainId.toString()
		},
		verifyContext: {
			verified: {
				verifyUrl: 'https://verify.walletconnect.org',
				validation: 'VALID',
				origin: 'https://app.uniswap.org',
				isScam: false
			}
		}
	} as WalletKitTypes.SessionRequest;

	beforeEach(() => {
		// `clearAllMocks` forgets the calls but keeps the implementations, so the spy that makes the
		// parser throw survived into every test declared after it and left them parsing nothing.
		vi.restoreAllMocks();

		vi.spyOn(walletConnectUtils, 'getSignParamsMessageTypedDataV4');

		erc20DefaultTokensStore.reset();
		erc20CustomTokensStore.resetAll();

		erc20DefaultTokensStore.add(USDC_TOKEN);
		erc20CustomTokensStore.setAll([{ data: { ...USDC_TOKEN, enabled: true }, certified: false }]);

		// Every token reads as one without a scaled UI amount, unless a case says otherwise.
		erc20ScaledUiAmountStore.reset();
		vi.mocked(loadErc20ScaledUiAmount).mockReset();
		vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
			erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: null });

			return Promise.resolve(undefined);
		});
	});

	it('should render the JSON parsed message', async () => {
		const { getByText, getByRole, getByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getSignParamsMessageTypedDataV4).toHaveBeenCalledExactlyOnceWith(
			request.params.request.params
		);

		await openRawTab(getByRole);

		expect(getByText(en.wallet_connect.text.message)).toBeInTheDocument();

		expect(getByTestId('json')).toBeInTheDocument();
	});

	it('should fold the type schema and leave the rest of the payload open', async () => {
		const { getByRole, getByText, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		await openRawTab(getByRole);

		// The schema declares the shape of the message without stating any of it, and it is longer
		// than everything that does, so it starts folded.
		expect(queryByText('"uint160"')).not.toBeInTheDocument();

		// What the signature covers is what the tab opens on: the domain, the type and the message.
		expect(getByText('"Permit2"')).toBeInTheDocument();
		expect(getByText('"PermitSingle"')).toBeInTheDocument();
		expect(getByText('sigDeadline:')).toBeInTheDocument();
		expect(getByText('"0x66a9893cc07d91d95644aedd05d03f95e1dba8af"')).toBeInTheDocument();

		// Folded, not dropped. The schema is one click away from reading as it did before.
		await fireEvent.click(getByText('{ ... }'));

		expect(getByText('"uint160"')).toBeInTheDocument();
	});

	it('should move the folded type schema below the entries that stay open', async () => {
		const { getByRole, getByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		await openRawTab(getByRole);

		// The payload declares `types` first, and a folded node still holds the line it sits on, so
		// the schema would keep the domain, the type and the message a scroll away. It is moved last
		// instead, wherever the application happens to have put it.
		const entries = Array.from(
			(getByTestId('json').parentElement as HTMLElement).querySelectorAll(':scope > ul > li')
		).map((li) => li.textContent?.trim().split(':')[0]);

		expect(entries).toEqual(['domain', 'primaryType', 'message', 'types']);
	});

	it.each(['Enter', ' '])(
		'should open the folded type schema on %s, not by pointer alone',
		async (key) => {
			// Folding it makes opening it a required interaction, so it has to be one a keyboard can
			// perform: the node is a span carrying role="button", which activates on a pointer only.
			const { getByRole, getByText, queryByText } = render(EthWalletConnectMessage, {
				props: {
					request
				}
			});

			await openRawTab(getByRole);

			expect(queryByText('"uint160"')).not.toBeInTheDocument();

			await fireEvent.keyDown(getByRole('button', { name: 'Toggle', expanded: false }), { key });

			expect(getByText('"uint160"')).toBeInTheDocument();
		}
	);

	it('should render the application', () => {
		const { getByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getByText(en.wallet_connect.text.application)).toBeInTheDocument();

		expect(getByText('https://app.uniswap.org')).toBeInTheDocument();
	});

	it('shows the application on one line', () => {
		const { getByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		const application = getByTestId('wallet-connect-application');

		expect(application).toHaveTextContent('https://app.uniswap.org');
		expect(application).toHaveClass('truncate');
	});

	it('should render the method', () => {
		const { getByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getByText(en.wallet_connect.text.method)).toBeInTheDocument();

		expect(getByText(SESSION_REQUEST_ETH_SIGN_V4)).toBeInTheDocument();
	});

	it('should state the domain name over the contract that verifies the signature', () => {
		const { getByText, getByTestId, getByLabelText } = render(EthWalletConnectMessage, {
			props: { request }
		});

		expect(getByText(en.wallet_connect.text.interacting_with)).toBeInTheDocument();

		expect(getByTestId('wallet-connect-domain-name')).toHaveTextContent('Permit2');
		expect(getByTestId('wallet-connect-domain-name')).toHaveClass('truncate');

		expect(getByTestId('wallet-connect-verifying-contract')).toHaveTextContent(
			shortenWithMiddleEllipsis({ text: '0x000000000022d473030f116ddee9f6b43ac78ba3' })
		);

		expect(getByLabelText(en.wallet_connect.alt.open_address_block_explorer)).toHaveAttribute(
			'href',
			`${ETHEREUM_NETWORK.explorerUrl}/address/0x000000000022d473030f116ddee9f6b43ac78ba3`
		);
	});

	it('should state domain members the schema leaves undeclared, because they are still signed', () => {
		// `TypedDataEncoder.hash` discards `types.EIP712Domain` and separates the signature with
		// whichever members the domain object carries, so an undeclared `verifyingContract` is part
		// of the digest. Hiding it for want of a declaration would understate what gets signed.
		const newRequest = {
			...request,
			params: {
				...request.params,
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						JSON.stringify({
							types: {
								EIP712Domain: [{ name: 'chainId', type: 'uint256' }],
								Permit: [
									{ name: 'owner', type: 'address' },
									{ name: 'spender', type: 'address' },
									{ name: 'value', type: 'uint256' },
									{ name: 'nonce', type: 'uint256' },
									{ name: 'deadline', type: 'uint256' }
								]
							},
							domain: {
								name: 'USD Coin',
								chainId: '1',
								verifyingContract: '0x2222222222222222222222222222222222222222'
							},
							primaryType: 'Permit',
							message: {
								owner: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
								spender: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af',
								value: '1000000',
								nonce: '0',
								deadline: '1893456000'
							}
						})
					]
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByText, getByTestId } = render(EthWalletConnectMessage, {
			props: { request: newRequest }
		});

		expect(getByText(en.wallet_connect.text.interacting_with)).toBeInTheDocument();
		expect(getByTestId('wallet-connect-domain-name')).toHaveTextContent('USD Coin');

		expect(getByTestId('wallet-connect-verifying-contract')).toHaveTextContent(
			shortenWithMiddleEllipsis({ text: '0x2222222222222222222222222222222222222222' })
		);
	});

	it('should not link a verifying contract whose chain it cannot resolve', () => {
		// An unresolved chain defaults to Ethereum, and a contract that lives elsewhere looked up
		// there reads as an address that does not exist. The address itself still stands.
		const newRequest = {
			...request,
			params: {
				...request.params,
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						JSON.stringify({
							types: {
								EIP712Domain: [
									{ name: 'name', type: 'string' },
									{ name: 'verifyingContract', type: 'address' }
								],
								Permit: [
									{ name: 'owner', type: 'address' },
									{ name: 'spender', type: 'address' },
									{ name: 'value', type: 'uint256' },
									{ name: 'nonce', type: 'uint256' },
									{ name: 'deadline', type: 'uint256' }
								]
							},
							domain: {
								name: 'Permit2',
								verifyingContract: '0x000000000022d473030f116ddee9f6b43ac78ba3'
							},
							primaryType: 'Permit',
							message: {
								owner: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
								spender: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af',
								value: '1000000',
								nonce: '0',
								deadline: '1893456000'
							}
						})
					]
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByTestId, queryByLabelText } = render(EthWalletConnectMessage, {
			props: { request: newRequest }
		});

		expect(getByTestId('wallet-connect-verifying-contract')).toHaveTextContent(
			shortenWithMiddleEllipsis({ text: '0x000000000022d473030f116ddee9f6b43ac78ba3' })
		);

		expect(
			queryByLabelText(en.wallet_connect.alt.open_address_block_explorer)
		).not.toBeInTheDocument();
	});

	it('should name the struct being signed, not just how the request arrived', () => {
		// The RPC method says a typed-data signature; only the primary type says it is an allowance.
		const { getByText } = render(EthWalletConnectMessage, { props: { request } });

		expect(getByText(en.wallet_connect.text.type)).toBeInTheDocument();

		expect(getByText('PermitSingle')).toBeInTheDocument();
	});

	// The declared `primaryType` is never hashed, so the request cannot rename what it asks for.
	it('should name the struct the signature hashes, not the one the request declares', () => {
		const [address, payload] = request.params.request.params;

		const { getByText, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request: {
					...request,
					params: {
						...request.params,
						request: {
							...request.params.request,
							params: [
								address,
								payload.replace('"primaryType":"PermitSingle"', '"primaryType":"Login"')
							]
						}
					}
				} as WalletKitTypes.SessionRequest
			}
		});

		expect(getByText('PermitSingle')).toBeInTheDocument();
		expect(queryByText('Login')).not.toBeInTheDocument();
	});

	it('should say nothing about a type for a request that is not typed data', () => {
		const { queryByText } = render(EthWalletConnectMessage, {
			props: {
				request: {
					...request,
					params: {
						...request.params,
						request: {
							method: 'personal_sign',
							params: ['0x48656c6c6f', '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95']
						}
					}
				} as WalletKitTypes.SessionRequest
			}
		});

		expect(queryByText(en.wallet_connect.text.type)).not.toBeInTheDocument();
	});

	it('should render the token if it is enabled', () => {
		const { getByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getByText(en.wallet_connect.text.token)).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.network)).toBeInTheDocument();

		expect(getByText(USDC_TOKEN.symbol)).toBeInTheDocument();
		expect(getByText(USDC_TOKEN.network.name)).toBeInTheDocument();

		expect(getByText(en.wallet_connect.text.amount)).toBeInTheDocument();

		expect(
			getByText(
				`${formatToken({
					value: BigInt('123456789123456789123456789123456789123456789'),
					unitName: USDC_TOKEN.decimals,
					displayDecimals: USDC_TOKEN.decimals
				})} ${USDC_TOKEN.symbol}`
			)
		).toBeInTheDocument();
	});

	it('should render the spender', () => {
		const { getByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getByText(en.wallet_connect.text.spender)).toBeInTheDocument();

		expect(getByText('0x66a9893cc07d91d95644aedd05d03f95e1dba8af')).toBeInTheDocument();
	});

	it('should render the expiration', () => {
		const { getByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		const expected = formatSecondsToDate({
			seconds: Number('1761743754'),
			language: Languages.ENGLISH
		});

		expect(getByText(en.wallet_connect.text.expiration)).toBeInTheDocument();

		expect(getByText(expected)).toBeInTheDocument();
	});

	it('should summarize the keys the signed schema declares and none of the others', async () => {
		// ERC-3009 transfer authorization: `spender` and `details` are absent from
		// the declared type, so they are absent from the digest. Summarizing them
		// would describe an approval of 1 USDC while 5,000 USDC is being signed away.
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						JSON.stringify({
							types: {
								EIP712Domain: [
									{ name: 'name', type: 'string' },
									{ name: 'version', type: 'string' },
									{ name: 'chainId', type: 'uint256' },
									{ name: 'verifyingContract', type: 'address' }
								],
								TransferWithAuthorization: [
									{ name: 'from', type: 'address' },
									{ name: 'to', type: 'address' },
									{ name: 'value', type: 'uint256' },
									{ name: 'validAfter', type: 'uint256' },
									{ name: 'validBefore', type: 'uint256' },
									{ name: 'nonce', type: 'bytes32' }
								]
							},
							domain: {
								name: 'USD Coin',
								version: '2',
								chainId: '1',
								verifyingContract: USDC_TOKEN.address
							},
							primaryType: 'TransferWithAuthorization',
							message: {
								from: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
								to: '0x1111111111111111111111111111111111111111',
								value: '5000000000',
								validAfter: '0',
								validBefore: '1893456000',
								nonce: `0x${'ab'.repeat(32)}`,
								spender: '0x2222222222222222222222222222222222222222',
								details: {
									token: USDC_TOKEN.address,
									amount: '1000000',
									expiration: '1800000000'
								}
							}
						})
					]
				},
				chainId: ETHEREUM_NETWORK.chainId.toString()
			}
		} as WalletKitTypes.SessionRequest;

		const { getByText, getByRole, getByTestId, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
			`${formatToken({
				value: 5000000000n,
				unitName: USDC_TOKEN.decimals,
				displayDecimals: USDC_TOKEN.decimals
			})} ${USDC_TOKEN.symbol}`
		);
		expect(getByTestId('wallet-connect-typed-data-recipient')).toHaveTextContent(
			'0x1111111111111111111111111111111111111111'
		);
		expect(
			getByText(formatSecondsToDate({ seconds: 1893456000, language: Languages.ENGLISH }))
		).toBeInTheDocument();

		expect(queryByText(en.wallet_connect.text.spender)).not.toBeInTheDocument();
		expect(queryByText('0x2222222222222222222222222222222222222222')).not.toBeInTheDocument();
		expect(
			queryByText(formatSecondsToDate({ seconds: 1800000000, language: Languages.ENGLISH }))
		).not.toBeInTheDocument();

		// The chain is a domain member, not a message key, so it is unaffected by what the schema
		// declines to declare.
		expect(getByTestId('wallet-connect-domain-network')).toHaveTextContent(ETHEREUM_NETWORK.name);

		// The full payload stays available in the raw message viewer, one tab over.
		await openRawTab(getByRole);

		expect(getByText(en.wallet_connect.text.message)).toBeInTheDocument();
		expect(getByTestId('json')).toBeInTheDocument();
	});

	// A token OISY does not list is still the contract the allowance is over, and the allowance is
	// still the point of the request. Neither may be dropped just because the symbol is unknown.
	it('should render the contract and the raw allowance when the token is not enabled', () => {
		erc20DefaultTokensStore.reset();
		erc20CustomTokensStore.resetAll();

		const { getByText, getByTestId, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getByText(en.wallet_connect.text.token)).toBeInTheDocument();
		expect(getByText('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')).toBeInTheDocument();

		// Nothing is claimed that is not known: no symbol and no scaled figure. The chain is read off
		// the domain rather than off the token, so it survives the token going unlisted.
		expect(queryByText(USDC_TOKEN.symbol)).not.toBeInTheDocument();
		expect(getByTestId('wallet-connect-domain-network')).toHaveTextContent(ETHEREUM_NETWORK.name);

		expect(
			queryByText(
				`${formatToken({
					value: BigInt('123456789123456789123456789123456789123456789'),
					unitName: USDC_TOKEN.decimals,
					displayDecimals: USDC_TOKEN.decimals
				})} ${USDC_TOKEN.symbol}`
			)
		).not.toBeInTheDocument();

		expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
			`123456789123456789123456789123456789123456789 ${en.wallet_connect.text.token_units}`
		);
	});

	it('should handle an empty token in the message', () => {
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						'{' +
							'"types":' +
							'{' +
							'"PermitSingle":[{"name":"details","type":"PermitDetails"},{"name":"spender","type":"address"},{"name":"sigDeadline","type":"uint256"}],' +
							'"PermitDetails":[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}],' +
							'"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]' +
							'},' +
							'"domain":{"name":"Permit2","chainId":"1","verifyingContract":"0x000000000022d473030f116ddee9f6b43ac78ba3"},' +
							'"primaryType":"PermitSingle",' +
							'"message":' +
							'{' +
							'"details":' +
							'{' +
							'"token":"not-a-valid-address",' + // Changed here
							'"amount":"1461501637330902918203684832716283019655932542975",' +
							'"expiration":"1761743754","nonce":"0"' +
							'},' +
							'"spender":"0x66a9893cc07d91d95644aedd05d03f95e1dba8af",' +
							'"sigDeadline":"1759153554"' +
							'}' +
							'}'
					]
				},
				chainId: ETHEREUM_NETWORK.chainId.toString()
			}
		} as WalletKitTypes.SessionRequest;

		const { getByTestId, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(queryByText(`${en.wallet_connect.text.token}:`)).not.toBeInTheDocument();

		expect(queryByText(USDC_TOKEN.symbol)).not.toBeInTheDocument();

		// Ethereum is stated because the domain binds to it, not because a token resolved to it.
		expect(getByTestId('wallet-connect-domain-network')).toHaveTextContent(ETHEREUM_NETWORK.name);
	});

	it('should handle errors when getting sign parameters', async () => {
		vi.spyOn(walletConnectUtils, 'getSignParamsMessageTypedDataV4').mockImplementation(() => {
			throw new Error('Test error');
		});

		const { getByText, getByRole, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(getSignParamsMessageTypedDataV4).toHaveBeenCalledExactlyOnceWith(
			request.params.request.params
		);

		await openRawTab(getByRole);

		expect(getByText(en.wallet_connect.text.message)).toBeInTheDocument();

		expect(queryByText('{ ... }')).not.toBeInTheDocument();

		expect(getByText(getSignParamsMessageUtf8(request.params.request.params))).toBeInTheDocument();
	});

	it('should handle missing details in the message', () => {
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						'{' +
							'"types":' +
							'{' +
							'"PermitSingle":[{"name":"details","type":"PermitDetails"},{"name":"spender","type":"address"},{"name":"sigDeadline","type":"uint256"}],' +
							'"PermitDetails":[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}],' +
							'"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]' +
							'},' +
							'"domain":{"name":"Permit2","chainId":"1","verifyingContract":"0x000000000022d473030f116ddee9f6b43ac78ba3"},' +
							'"primaryType":"PermitSingle",' +
							'"message":' +
							'{' +
							'"details":' +
							'{' +
							'"amount":"1461501637330902918203684832716283019655932542975",' +
							'"expiration":"1761743754","nonce":"0"' +
							'},' +
							'"spender":"0x66a9893cc07d91d95644aedd05d03f95e1dba8af",' +
							'"sigDeadline":"1759153554"' +
							'}' +
							'}'
					]
				},
				chainId: ETHEREUM_NETWORK.chainId.toString()
			}
		} as WalletKitTypes.SessionRequest;

		const { getByTestId, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(queryByText(`${en.wallet_connect.text.token}:`)).not.toBeInTheDocument();

		expect(queryByText(USDC_TOKEN.symbol)).not.toBeInTheDocument();

		// Ethereum is stated because the domain binds to it, not because a token resolved to it.
		expect(getByTestId('wallet-connect-domain-network')).toHaveTextContent(ETHEREUM_NETWORK.name);
	});

	it('should handle empty details in the message', () => {
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						'{' +
							'"types":' +
							'{' +
							'"PermitSingle":[{"name":"details","type":"PermitDetails"},{"name":"spender","type":"address"},{"name":"sigDeadline","type":"uint256"}],' +
							'"PermitDetails":[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}],' +
							'"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]' +
							'},' +
							'"domain":{"name":"Permit2","chainId":"1","verifyingContract":"0x000000000022d473030f116ddee9f6b43ac78ba3"},' +
							'"primaryType":"PermitSingle",' +
							'"message":' +
							'{' +
							'"spender":"0x66a9893cc07d91d95644aedd05d03f95e1dba8af",' +
							'"sigDeadline":"1759153554"' +
							'}' +
							'}'
					]
				},
				chainId: ETHEREUM_NETWORK.chainId.toString()
			}
		} as WalletKitTypes.SessionRequest;

		const { getByTestId, queryByText } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(queryByText(`${en.wallet_connect.text.token}:`)).not.toBeInTheDocument();

		expect(queryByText(USDC_TOKEN.symbol)).not.toBeInTheDocument();

		// Ethereum is stated because the domain binds to it, not because a token resolved to it.
		expect(getByTestId('wallet-connect-domain-network')).toHaveTextContent(ETHEREUM_NETWORK.name);
	});

	it('should not render the invalid typed-data warning by default', () => {
		const { queryByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(queryByTestId('wallet-connect-invalid-typed-data-warning')).not.toBeInTheDocument();
	});

	it('should render the invalid typed-data warning when invalidTypedData is true', () => {
		const { getByTestId, getByText } = render(EthWalletConnectMessage, {
			props: {
				request,
				invalidTypedData: true
			}
		});

		expect(getByTestId('wallet-connect-invalid-typed-data-warning')).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.invalid_typed_data)).toBeInTheDocument();
	});

	it('should not state unsigned keys for a payload whose every key is declared', () => {
		const { queryByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(queryByTestId('wallet-connect-unsigned-typed-data-info')).not.toBeInTheDocument();
	});

	it('should state that a key the schema does not declare is not signed', () => {
		// Hyperliquid carries routing fields alongside the signed members of every action. They are
		// absent from the digest, so the preview drops them and says so rather than showing them as
		// if the signature covered them.
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				...request.params,
				request: {
					method: SESSION_REQUEST_ETH_SIGN_V4,
					params: [
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
						JSON.stringify({
							domain: {
								name: 'HyperliquidSignTransaction',
								version: '1',
								chainId: 42161,
								verifyingContract: '0x0000000000000000000000000000000000000000'
							},
							types: {
								EIP712Domain: [
									{ name: 'name', type: 'string' },
									{ name: 'version', type: 'string' },
									{ name: 'chainId', type: 'uint256' },
									{ name: 'verifyingContract', type: 'address' }
								],
								'Hyperliquid:AcceptTerms': [
									{ name: 'hyperliquidChain', type: 'string' },
									{ name: 'time', type: 'uint64' }
								]
							},
							primaryType: 'Hyperliquid:AcceptTerms',
							message: {
								type: 'acceptTerms',
								time: 1787170393018,
								signatureChainId: '0xa4b1',
								hyperliquidChain: 'Mainnet'
							}
						})
					]
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByTestId, getByText } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(getByTestId('wallet-connect-unsigned-typed-data-info')).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.unsigned_typed_data_keys)).toBeInTheDocument();
	});

	it('should not state unsigned keys when the typed data is invalid', () => {
		// The warning already tells the user nothing here can be signed, so a second notice about
		// which part of it would not be would only muddy that.
		const { queryByTestId } = render(EthWalletConnectMessage, {
			props: {
				request,
				invalidTypedData: true
			}
		});

		expect(queryByTestId('wallet-connect-unsigned-typed-data-info')).not.toBeInTheDocument();
	});

	it('should not render the message format warning by default', () => {
		const { queryByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(queryByTestId('wallet-connect-invalid-sign-message-warning')).not.toBeInTheDocument();
	});

	it('should render the message format warning when invalidSignMessage is true', () => {
		const { getByTestId, getByText } = render(EthWalletConnectMessage, {
			props: {
				request,
				invalidSignMessage: true
			}
		});

		expect(getByTestId('wallet-connect-invalid-sign-message-warning')).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.invalid_sign_message)).toBeInTheDocument();
	});

	it('should state a raw message on the summary, where Approve is', () => {
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				...request.params,
				request: {
					method: SESSION_REQUEST_PERSONAL_SIGN,
					params: [
						hexlify(toUtf8Bytes('Sign in to Example\nNonce: 42')),
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95'
					]
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByText, getByTestId } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(getByText(en.wallet_connect.text.method)).toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.message)).toBeInTheDocument();
		expect(getByTestId('wallet-connect-message').textContent).toBe('Sign in to Example\nNonce: 42');
	});

	it('should state no message on the summary of typed data, which the rows describe', () => {
		const { queryByText, queryByTestId } = render(EthWalletConnectMessage, {
			props: {
				request
			}
		});

		expect(queryByText(en.wallet_connect.text.message)).not.toBeInTheDocument();
		expect(queryByTestId('wallet-connect-message')).not.toBeInTheDocument();
	});

	it('should state an empty message for a raw-message request that carries nothing but addresses', () => {
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				...request.params,
				request: {
					method: SESSION_REQUEST_PERSONAL_SIGN,
					params: [
						'0x96329840d29ab4ac4A324cA0B01F64EAE7aA7a6a',
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95'
					]
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByTestId } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest,
				invalidSignMessage: true
			}
		});

		expect(getByTestId('wallet-connect-message').textContent).toBe('');
	});

	it('should render a typed-data payload sent through personal_sign as a raw message', async () => {
		// Such a request is signed as a plain message, so previewing it as a permit
		// would describe an authorization that is not the one being signed.
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				...request.params,
				request: {
					...request.params.request,
					method: SESSION_REQUEST_PERSONAL_SIGN
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByText, getByRole, queryByText, queryByTestId } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		expect(queryByText(`${en.wallet_connect.text.token}:`)).not.toBeInTheDocument();
		expect(queryByText(USDC_TOKEN.symbol)).not.toBeInTheDocument();

		await openRawTab(getByRole);

		// Signed as a plain message, so it is shown as one rather than through the JSON viewer.
		expect(queryByTestId('json')).not.toBeInTheDocument();

		expect(
			getByText(getSignParamsMessageUtf8(newRequest.params.request.params))
		).toBeInTheDocument();
	});

	it('should show a raw message in the order it is signed, with its line breaks', async () => {
		const newRequest: WalletKitTypes.SessionRequest = {
			...request,
			params: {
				...request.params,
				request: {
					method: SESSION_REQUEST_PERSONAL_SIGN,
					params: [
						hexlify(toUtf8Bytes('Sign in to Example\nPay \u202E0001\u202C USDC')),
						'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95'
					]
				}
			}
		} as WalletKitTypes.SessionRequest;

		const { getByText, getByRole } = render(EthWalletConnectMessage, {
			props: {
				request: newRequest
			}
		});

		await openRawTab(getByRole);

		const message = getByText('Sign in to Example Pay 0001 USDC');

		expect(message.textContent).toBe('Sign in to Example\nPay 0001 USDC');
		expect(message).toHaveClass('whitespace-pre-wrap');
		expect(message).toHaveAttribute('dir', 'ltr');
		expect(message).toHaveClass('[unicode-bidi:isolate-override]');
	});

	// The reported hole: an unlimited ERC-2612 permit rendered as a bare spender over a folded
	// message, with Approve live. The allowance must be named, and named as unlimited.
	describe('ERC-2612 permit', () => {
		const erc2612Request = ({
			value,
			chainId = '1'
		}: {
			value: string;
			chainId?: string | number;
		}): WalletKitTypes.SessionRequest =>
			({
				...request,
				params: {
					...request.params,
					request: {
						method: SESSION_REQUEST_ETH_SIGN_V4,
						params: [
							'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
							JSON.stringify({
								types: {
									EIP712Domain: [
										{ name: 'name', type: 'string' },
										{ name: 'version', type: 'string' },
										{ name: 'chainId', type: 'uint256' },
										{ name: 'verifyingContract', type: 'address' }
									],
									Permit: [
										{ name: 'owner', type: 'address' },
										{ name: 'spender', type: 'address' },
										{ name: 'value', type: 'uint256' },
										{ name: 'nonce', type: 'uint256' },
										{ name: 'deadline', type: 'uint256' }
									]
								},
								domain: {
									name: 'USD Coin',
									version: '2',
									chainId,
									verifyingContract: USDC_TOKEN.address
								},
								primaryType: 'Permit',
								message: {
									owner: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
									spender: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af',
									value,
									nonce: '0',
									deadline: '1893456000'
								}
							})
						]
					}
				}
			}) as WalletKitTypes.SessionRequest;

		it('should name an unlimited allowance rather than print it', () => {
			const { getByTestId, getByText, queryByText } = render(EthWalletConnectMessage, {
				props: { request: erc2612Request({ value: MAX_UINT_256.toString() }) }
			});

			expect(getByText(en.wallet_connect.text.token)).toBeInTheDocument();
			expect(getByText(USDC_TOKEN.symbol)).toBeInTheDocument();

			expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
				replacePlaceholders(en.core.text.unlimited, { $items: USDC_TOKEN.symbol }).trim()
			);

			// The figure it stands for must never be shown as an ordinary amount.
			expect(queryByText(MAX_UINT_256.toString())).not.toBeInTheDocument();

			expect(getByText(en.wallet_connect.text.expiration)).toBeInTheDocument();
		});

		it('should show a finite allowance scaled by the token decimals', () => {
			const { getByTestId } = render(EthWalletConnectMessage, {
				props: { request: erc2612Request({ value: '1000000' }) }
			});

			expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
				`${formatToken({
					value: 1000000n,
					unitName: USDC_TOKEN.decimals,
					displayDecimals: USDC_TOKEN.decimals
				})} ${USDC_TOKEN.symbol}`
			);
		});

		// The deadline only limits when the permit can be submitted: the allowance it sets has no end.
		it('should state that the allowance never expires rather than its deadline', () => {
			const { getByTestId, queryByText } = render(EthWalletConnectMessage, {
				props: { request: erc2612Request({ value: '1000000' }) }
			});

			expect(getByTestId('wallet-connect-typed-data-expiration')).toHaveTextContent(
				en.wallet_connect.text.expiration_never
			);
			expect(
				queryByText(formatSecondsToDate({ seconds: 1893456000, language: Languages.ENGLISH }))
			).not.toBeInTheDocument();
		});

		// A domain may state its chain in any uint256 form, and all of them hash the same.
		it.each([1, '1', '0x1', '01'])(
			'should resolve the token when the domain states its chain as %s',
			(chainId) => {
				const { getByText } = render(EthWalletConnectMessage, {
					props: { request: erc2612Request({ value: '1000000', chainId }) }
				});

				expect(getByText(USDC_TOKEN.symbol)).toBeInTheDocument();
			}
		);

		// A chain OISY cannot read leaves the token unresolved rather than resolved wrongly, and
		// the allowance is still stated.
		it('should still state the allowance when the domain chain is unreadable', () => {
			const { getByTestId, queryByText } = render(EthWalletConnectMessage, {
				props: { request: erc2612Request({ value: '1000000', chainId: 'mainnet' }) }
			});

			expect(queryByText(USDC_TOKEN.symbol)).not.toBeInTheDocument();
			expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
				`1000000 ${en.wallet_connect.text.token_units}`
			);
		});

		describe('a listed token with a scaled UI amount', () => {
			const fourfold = 4_000_000_000_000_000_000n;

			const stated = (value: bigint) =>
				`${formatToken({
					value,
					unitName: USDC_TOKEN.decimals,
					displayDecimals: USDC_TOKEN.decimals
				})} ${USDC_TOKEN.symbol}`;

			const renderPermit = (value = '1000000') => {
				const scaledUiAmountsUnverified = { value: false };

				const rendered = render(EthWalletConnectMessage, {
					props: {
						request: erc2612Request({ value }),
						get scaledUiAmountsUnverified() {
							return scaledUiAmountsUnverified.value;
						},
						set scaledUiAmountsUnverified(unverified: boolean) {
							scaledUiAmountsUnverified.value = unverified;
						}
					}
				});

				return { ...rendered, scaledUiAmountsUnverified };
			};

			it('should state the allowance in its scaled terms, as its balance is', () => {
				erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

				const { getByTestId, scaledUiAmountsUnverified } = renderPermit();

				expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
					stated(4_000_000n)
				);
				expect(scaledUiAmountsUnverified.value).toBeFalsy();
				expect(loadErc20ScaledUiAmount).not.toHaveBeenCalled();
			});

			it('should state a Permit2 allowance in its scaled terms too', () => {
				erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

				const { getByTestId } = render(EthWalletConnectMessage, { props: { request } });

				expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
					stated(BigInt('123456789123456789123456789123456789123456789') * 4n)
				);
			});

			it('should keep an allowance of the largest amount unlimited, without reading the token', () => {
				const { getByTestId, scaledUiAmountsUnverified } = renderPermit(MAX_UINT_256.toString());

				expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
					replacePlaceholders(en.core.text.unlimited, { $items: USDC_TOKEN.symbol }).trim()
				);
				expect(scaledUiAmountsUnverified.value).toBeFalsy();
				expect(loadErc20ScaledUiAmount).not.toHaveBeenCalled();
			});

			it('should read a token not read yet, and state no amount until it is', () => {
				vi.mocked(loadErc20ScaledUiAmount).mockReturnValue(new Promise(() => {}));

				const { getByTestId, queryByTestId, scaledUiAmountsUnverified } = renderPermit();

				expect(loadErc20ScaledUiAmount).toHaveBeenCalledExactlyOnceWith({
					token: expect.objectContaining({ address: USDC_TOKEN.address })
				});
				expect(getByTestId('wallet-connect-scaled-ui-amount-loading')).toBeInTheDocument();
				expect(queryByTestId('wallet-connect-typed-data-amount')).not.toBeInTheDocument();
				expect(scaledUiAmountsUnverified.value).toBeTruthy();
			});

			it('should state the allowance once the read finds the multiplier', async () => {
				vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
					erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: fourfold });

					return Promise.resolve(fourfold);
				});

				const { findByTestId, scaledUiAmountsUnverified } = renderPermit();

				await expect(findByTestId('wallet-connect-typed-data-amount')).resolves.toHaveTextContent(
					stated(4_000_000n)
				);
				expect(scaledUiAmountsUnverified.value).toBeFalsy();
			});

			it('should warn and state no amount when the token cannot be read', async () => {
				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

				const { findByTestId, queryByTestId, scaledUiAmountsUnverified } = renderPermit();

				await expect(
					findByTestId('wallet-connect-unverifiable-erc20-warning')
				).resolves.toBeInTheDocument();
				expect(queryByTestId('wallet-connect-typed-data-amount')).not.toBeInTheDocument();
				expect(scaledUiAmountsUnverified.value).toBeTruthy();
			});

			it('should state the allowance once a later read succeeds', async () => {
				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

				const { findByTestId, queryByTestId, getByTestId, scaledUiAmountsUnverified } =
					renderPermit();

				await expect(
					findByTestId('wallet-connect-unverifiable-erc20-warning')
				).resolves.toBeInTheDocument();

				// A balance load reads the token in the meantime.
				erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

				await waitFor(() =>
					expect(queryByTestId('wallet-connect-unverifiable-erc20-warning')).not.toBeInTheDocument()
				);

				expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(
					stated(4_000_000n)
				);
				expect(scaledUiAmountsUnverified.value).toBeFalsy();
			});

			describe('a multiplier read longer ago than the balance refresh interval', () => {
				const readLongAgo = () =>
					erc20ScaledUiAmountStore.set({
						tokenId: USDC_TOKEN.id,
						multiplier: fourfold,
						readAt: Date.now() - WALLET_TIMER_INTERVAL_MILLIS
					});

				it('should read the token again, and state no amount until it is', () => {
					readLongAgo();
					vi.mocked(loadErc20ScaledUiAmount).mockReturnValue(new Promise(() => {}));

					const { getByTestId, queryByTestId, scaledUiAmountsUnverified } = renderPermit();

					expect(loadErc20ScaledUiAmount).toHaveBeenCalledOnce();
					expect(getByTestId('wallet-connect-scaled-ui-amount-loading')).toBeInTheDocument();
					expect(queryByTestId('wallet-connect-typed-data-amount')).not.toBeInTheDocument();
					expect(scaledUiAmountsUnverified.value).toBeTruthy();
				});

				it('should state the allowance with the multiplier read again', async () => {
					readLongAgo();
					vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
						erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: 2n * fourfold });

						return Promise.resolve(2n * fourfold);
					});

					const { findByTestId } = renderPermit();

					await expect(findByTestId('wallet-connect-typed-data-amount')).resolves.toHaveTextContent(
						stated(8_000_000n)
					);
				});

				it('should warn and state no amount when the read answers only after the interval', async () => {
					vi.mocked(loadErc20ScaledUiAmount).mockImplementation(async ({ token }) => {
						await Promise.resolve();

						erc20ScaledUiAmountStore.set({
							tokenId: token.id,
							multiplier: fourfold,
							readAt: Date.now() - WALLET_TIMER_INTERVAL_MILLIS
						});

						return fourfold;
					});

					const { findByTestId, queryByTestId, scaledUiAmountsUnverified } = renderPermit();

					await expect(
						findByTestId('wallet-connect-unverifiable-erc20-warning')
					).resolves.toBeInTheDocument();
					expect(queryByTestId('wallet-connect-scaled-ui-amount-loading')).not.toBeInTheDocument();
					expect(queryByTestId('wallet-connect-typed-data-amount')).not.toBeInTheDocument();
					expect(scaledUiAmountsUnverified.value).toBeTruthy();
					expect(loadErc20ScaledUiAmount).toHaveBeenCalledOnce();
				});

				it('should warn and state no amount when the token cannot be read again', async () => {
					readLongAgo();
					vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

					const { findByTestId, queryByTestId, scaledUiAmountsUnverified } = renderPermit();

					await expect(
						findByTestId('wallet-connect-unverifiable-erc20-warning')
					).resolves.toBeInTheDocument();
					expect(queryByTestId('wallet-connect-typed-data-amount')).not.toBeInTheDocument();
					expect(scaledUiAmountsUnverified.value).toBeTruthy();
				});
			});
		});
	});

	describe('Permit2 batch', () => {
		const UNLISTED_TOKEN = '0x6b175474e89094c44da98b954eedeac495271d0f';
		const SPENDER = '0x66a9893cc07d91d95644aedd05d03f95e1dba8af';

		// One signature setting an allowance over a listed token and an unlisted one, for one spender.
		const permitBatchRequest = (secondExpiration = '1893456000'): WalletKitTypes.SessionRequest =>
			({
				...request,
				params: {
					...request.params,
					request: {
						method: SESSION_REQUEST_ETH_SIGN_V4,
						params: [
							'0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
							JSON.stringify({
								types: {
									EIP712Domain: [
										{ name: 'name', type: 'string' },
										{ name: 'chainId', type: 'uint256' },
										{ name: 'verifyingContract', type: 'address' }
									],
									PermitBatch: [
										{ name: 'details', type: 'PermitDetails[]' },
										{ name: 'spender', type: 'address' },
										{ name: 'sigDeadline', type: 'uint256' }
									],
									PermitDetails: [
										{ name: 'token', type: 'address' },
										{ name: 'amount', type: 'uint160' },
										{ name: 'expiration', type: 'uint48' },
										{ name: 'nonce', type: 'uint48' }
									]
								},
								domain: {
									name: 'Permit2',
									chainId: '1',
									verifyingContract: '0x000000000022d473030f116ddee9f6b43ac78ba3'
								},
								primaryType: 'PermitBatch',
								message: {
									details: [
										{
											token: USDC_TOKEN.address,
											amount: MAX_UINT_160.toString(),
											expiration: '1761743754',
											nonce: '0'
										},
										{
											token: UNLISTED_TOKEN,
											amount: '5000',
											expiration: secondExpiration,
											nonce: '0'
										}
									],
									spender: SPENDER,
									sigDeadline: '1759153554'
								}
							})
						]
					}
				}
			}) as WalletKitTypes.SessionRequest;

		it('should state every allowance in the order the signature lists them', () => {
			const { getAllByText, getAllByTestId, getByText } = render(EthWalletConnectMessage, {
				props: { request: permitBatchRequest() }
			});

			expect(getAllByText(en.wallet_connect.text.token)).toHaveLength(2);
			expect(getByText(USDC_TOKEN.symbol)).toBeInTheDocument();
			// Not listed by OISY, so the contract the allowance is over is stated instead.
			expect(getByText(UNLISTED_TOKEN)).toBeInTheDocument();

			expect(
				getAllByTestId('wallet-connect-typed-data-amount').map((el) => el.textContent)
			).toEqual([
				replacePlaceholders(en.core.text.unlimited, { $items: USDC_TOKEN.symbol }).trim(),
				`5000 ${en.wallet_connect.text.token_units}`
			]);

			expect(getAllByText(en.wallet_connect.text.expiration)).toHaveLength(2);
			expect(
				getByText(formatSecondsToDate({ seconds: 1761743754, language: Languages.ENGLISH }))
			).toBeInTheDocument();
			expect(
				getByText(formatSecondsToDate({ seconds: 1893456000, language: Languages.ENGLISH }))
			).toBeInTheDocument();
		});

		// A saturated `uint48` is past the last second a date can hold, so it is never reached: that
		// row says so rather than rendering an invalid date.
		it('should state that an expiration no date can hold never comes', () => {
			const { getAllByTestId, queryByText } = render(EthWalletConnectMessage, {
				props: { request: permitBatchRequest(((1n << 48n) - 1n).toString()) }
			});

			expect(
				getAllByTestId('wallet-connect-typed-data-expiration').map((el) => el.textContent)
			).toEqual([
				formatSecondsToDate({ seconds: 1761743754, language: Languages.ENGLISH }),
				en.wallet_connect.text.expiration_never
			]);
			expect(queryByText('Invalid Date')).not.toBeInTheDocument();
		});

		// Permit2 stores an expiration of 0 as the time of the block that submits the permit, so the
		// spender can take the tokens until the signature's deadline.
		it('should state the signature deadline for an expiration of 0', () => {
			const { getAllByTestId } = render(EthWalletConnectMessage, {
				props: { request: permitBatchRequest('0') }
			});

			expect(
				getAllByTestId('wallet-connect-typed-data-expiration').map((el) => el.textContent)
			).toEqual([
				formatSecondsToDate({ seconds: 1761743754, language: Languages.ENGLISH }),
				formatSecondsToDate({ seconds: 1759153554, language: Languages.ENGLISH })
			]);
		});

		// Every allowance in the batch is for the same spender, so it is stated once.
		it('should state the spender once', () => {
			const { getAllByText, getByText } = render(EthWalletConnectMessage, {
				props: { request: permitBatchRequest() }
			});

			expect(getAllByText(en.wallet_connect.text.spender)).toHaveLength(1);
			expect(getByText(SPENDER)).toBeInTheDocument();
		});
	});

	describe('transfer signatures', () => {
		const SPENDER = '0x66a9893cc07d91d95644aedd05d03f95e1dba8af';
		const RECIPIENT = '0x1111111111111111111111111111111111111111';

		const PERMIT2_DOMAIN = {
			name: 'Permit2',
			chainId: '1',
			verifyingContract: '0x000000000022d473030f116ddee9f6b43ac78ba3'
		};

		const PERMIT2_TYPES = {
			EIP712Domain: [
				{ name: 'name', type: 'string' },
				{ name: 'chainId', type: 'uint256' },
				{ name: 'verifyingContract', type: 'address' }
			],
			TokenPermissions: [
				{ name: 'token', type: 'address' },
				{ name: 'amount', type: 'uint256' }
			]
		};

		const PERMIT2_TRANSFER_FROM = [
			{ name: 'permitted', type: 'TokenPermissions' },
			{ name: 'spender', type: 'address' },
			{ name: 'nonce', type: 'uint256' },
			{ name: 'deadline', type: 'uint256' }
		];

		const PERMIT2_TRANSFER_MESSAGE = {
			permitted: { token: USDC_TOKEN.address, amount: '250000000' },
			spender: SPENDER,
			nonce: '7',
			deadline: '1893456000'
		};

		const toRequest = (typedData: Record<string, unknown>): WalletKitTypes.SessionRequest =>
			({
				...request,
				params: {
					...request.params,
					request: {
						method: SESSION_REQUEST_ETH_SIGN_V4,
						params: ['0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95', JSON.stringify(typedData)]
					}
				}
			}) as WalletKitTypes.SessionRequest;

		const amountText = `${formatToken({
			value: 250000000n,
			unitName: USDC_TOKEN.decimals,
			displayDecimals: USDC_TOKEN.decimals
		})} ${USDC_TOKEN.symbol}`;

		it('should state where an ERC-3009 authorization sends the tokens, as the send review labels it', () => {
			const { getByText, getByTestId, queryByText } = render(EthWalletConnectMessage, {
				props: {
					request: toRequest({
						types: {
							EIP712Domain: [
								{ name: 'name', type: 'string' },
								{ name: 'version', type: 'string' },
								{ name: 'chainId', type: 'uint256' },
								{ name: 'verifyingContract', type: 'address' }
							],
							ReceiveWithAuthorization: [
								{ name: 'from', type: 'address' },
								{ name: 'to', type: 'address' },
								{ name: 'value', type: 'uint256' },
								{ name: 'validAfter', type: 'uint256' },
								{ name: 'validBefore', type: 'uint256' },
								{ name: 'nonce', type: 'bytes32' }
							]
						},
						domain: {
							name: 'USD Coin',
							version: '2',
							chainId: '1',
							verifyingContract: USDC_TOKEN.address
						},
						primaryType: 'ReceiveWithAuthorization',
						message: {
							from: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95',
							to: RECIPIENT,
							value: '250000000',
							validAfter: '0',
							validBefore: '1893456000',
							nonce: `0x${'ab'.repeat(32)}`
						}
					})
				}
			});

			expect(getByText(USDC_TOKEN.symbol)).toBeInTheDocument();
			expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(amountText);

			expect(getByText(en.send.text.destination)).toBeInTheDocument();
			expect(getByTestId('wallet-connect-typed-data-recipient')).toHaveTextContent(RECIPIENT);

			expect(queryByText(en.wallet_connect.text.spender)).not.toBeInTheDocument();
		});

		// The signature names no recipient: the spender picks one when it takes the tokens.
		it('should state the spender of a Permit2 signature transfer and no destination', () => {
			const { getByText, getByTestId, queryByText } = render(EthWalletConnectMessage, {
				props: {
					request: toRequest({
						types: { ...PERMIT2_TYPES, PermitTransferFrom: PERMIT2_TRANSFER_FROM },
						domain: PERMIT2_DOMAIN,
						primaryType: 'PermitTransferFrom',
						message: PERMIT2_TRANSFER_MESSAGE
					})
				}
			});

			expect(getByText(USDC_TOKEN.symbol)).toBeInTheDocument();
			expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(amountText);
			expect(
				getByText(formatSecondsToDate({ seconds: 1893456000, language: Languages.ENGLISH }))
			).toBeInTheDocument();

			expect(getByText(en.wallet_connect.text.spender)).toBeInTheDocument();
			expect(getByText(SPENDER)).toBeInTheDocument();

			expect(queryByText(en.send.text.destination)).not.toBeInTheDocument();
		});

		describe('Permit2 witness transfer', () => {
			const witnessRequest = toRequest({
				types: {
					...PERMIT2_TYPES,
					PermitWitnessTransferFrom: [...PERMIT2_TRANSFER_FROM, { name: 'witness', type: 'Order' }],
					Order: [
						{ name: 'swapper', type: 'address' },
						{ name: 'outputAmount', type: 'uint256' }
					]
				},
				domain: PERMIT2_DOMAIN,
				primaryType: 'PermitWitnessTransferFrom',
				message: {
					...PERMIT2_TRANSFER_MESSAGE,
					witness: { swapper: '0xf2e508d5b8f44f08bd81c7d19e9f1f5277e31f95', outputAmount: '1' }
				}
			});

			// The review resolves the witness as something it cannot describe, as it does any struct.
			it('should say the summary covers the transfer and not the rest of the request', () => {
				const { getByText, queryByText } = render(EthWalletConnectMessage, {
					props: { request: witnessRequest, unreviewableTypedData: true }
				});

				expect(
					getByText(en.wallet_connect.text.unreviewable_typed_data_witness)
				).toBeInTheDocument();
				expect(queryByText(en.wallet_connect.text.unreviewable_typed_data)).not.toBeInTheDocument();
			});

			it('should state the transfer and list the structs the signature hashes', () => {
				const { getByText, getByTestId } = render(EthWalletConnectMessage, {
					props: { request: witnessRequest, unreviewableTypedData: true }
				});

				expect(getByTestId('wallet-connect-typed-data-amount')).toHaveTextContent(amountText);
				expect(getByText(SPENDER)).toBeInTheDocument();

				expect(getByText(en.wallet_connect.text.methods)).toBeInTheDocument();
				expect(getByText('Order')).toBeInTheDocument();
				expect(getByText('TokenPermissions')).toBeInTheDocument();
			});

			// A witness struct declared as anything but a list of members cannot be signed, and the
			// review resolves it as invalid. It must still render to say so.
			it.each([
				{ struct: 'PermitWitnessTransferFrom', shape: 'an object', declared: {} },
				{ struct: 'PermitBatchWitnessTransferFrom', shape: 'an object', declared: {} },
				{
					struct: 'PermitWitnessTransferFrom',
					shape: 'a list of nulls',
					declared: [null, null, null, null, null]
				}
			])(
				'should warn about a $struct declared as $shape instead of failing to render',
				({ struct, declared }) => {
					const { getByTestId, queryByText } = render(EthWalletConnectMessage, {
						props: {
							request: toRequest({
								types: { ...PERMIT2_TYPES, [struct]: declared },
								domain: PERMIT2_DOMAIN,
								primaryType: struct,
								message: PERMIT2_TRANSFER_MESSAGE
							}),
							invalidTypedData: true
						}
					});

					expect(getByTestId('wallet-connect-invalid-typed-data-warning')).toBeInTheDocument();
					expect(queryByText(en.wallet_connect.text.spender)).not.toBeInTheDocument();
				}
			);
		});
	});
});
