import { SUPPORTED_EVM_NETWORKS } from '$env/networks/networks-evm/networks.evm.env';
import { ETHEREUM_NETWORK, SUPPORTED_ETHEREUM_NETWORKS } from '$env/networks/networks.eth.env';
import { ICP_NETWORK_ID } from '$env/networks/networks.icp.env';
import * as etherscanEnv from '$env/rest/etherscan.env';
import { EtherscanProvider, etherscanProviders } from '$eth/providers/etherscan.providers';
import type {
	EtherscanHistoryCursor,
	EtherscanHistoryPage,
	EtherscanProviderErc1155TokenTransferTransaction,
	EtherscanProviderErc721TokenTransferTransaction,
	EtherscanProviderInternalTransaction,
	EtherscanProviderTokenTransferTransaction,
	EtherscanProviderTransaction
} from '$eth/types/etherscan-transaction';
import type { EthereumNetwork } from '$eth/types/network';
import * as frontendApiKeysServices from '$lib/services/frontend-api-keys.services';
import type { Transaction } from '$lib/types/transaction';
import * as consoleUtils from '$lib/utils/console.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockValidErc1155Token } from '$tests/mocks/erc1155-tokens.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockValidErc721Token } from '$tests/mocks/erc721-tokens.mock';
import { mockEthAddress, mockEthAddress2, mockEthAddress3 } from '$tests/mocks/eth.mock';
import {
	createMockEtherscanInternalTransactions,
	createMockEtherscanTransactions
} from '$tests/mocks/etherscan.mock';
import en from '$tests/mocks/i18n.mock';
import { isNullish } from '@dfinity/utils';
import { EtherscanProvider as EtherscanProviderLib, Network } from 'ethers/providers';
import { assertArgument } from 'ethers/utils';
import { mock } from 'vitest-mock-extended';

// Exposed as a getter, not a plain property, so a test can `vi.spyOn(..., 'get')` it — the
// pattern `exchange.derived.spec` uses for `EXCHANGE_DISABLED`.
vi.mock('$env/rest/etherscan.env', () => ({
	get ETHERSCAN_API_KEY() {
		return 'test-api-key';
	}
}));

// `ethers/utils` is not mocked globally (unlike `ethers/providers`), so the fallback's real
// request-building runs here; only the transport is swapped out, to capture the URL it targets.
const { mockFetchRequest, mockSend, requestedUrls, requests } = vi.hoisted(() => {
	const requestedUrls: string[] = [];
	const mockSend = vi.fn();
	// A class, not a function: the production code does `new FetchRequest(...)`, and the repo's
	// eslint autofix rewrites plain functions into arrows, which are not constructible — so a
	// function here silently stops working the next time `npm run format` runs.
	// Instances are captured so a test can pull the `processFunc` the code under test assigned
	// and run it against a canned response, exactly as `FetchRequest.send` would.
	const requests: { processFunc?: (req: unknown, response: unknown) => Promise<unknown> }[] = [];

	const mockFetchRequest = vi.fn(
		class {
			setThrottleParams = vi.fn();
			send = mockSend;
			// Declared so the instance satisfies the captured type; the code under test assigns it.
			processFunc?: (req: unknown, response: unknown) => Promise<unknown>;

			constructor(url: string) {
				requestedUrls.push(url);
				requests.push(this);
			}
		}
	);

	return { mockFetchRequest, mockSend, requestedUrls, requests };
});

vi.mock('ethers/utils', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	FetchRequest: mockFetchRequest
}));

describe('etherscan.providers', () => {
	const ETHERSCAN_API_KEY = 'test-api-key';

	const networks: EthereumNetwork[] = [...SUPPORTED_ETHEREUM_NETWORKS, ...SUPPORTED_EVM_NETWORKS];

	it('should create the correct map of providers', () => {
		expect(EtherscanProviderLib).toHaveBeenCalledTimes(networks.length);

		networks.forEach(({ name, chainId }, index) => {
			expect(EtherscanProviderLib).toHaveBeenNthCalledWith(
				index + 1,
				new Network(name, chainId),
				ETHERSCAN_API_KEY
			);
		});
	});

	// The library's *real* constructor never runs under Vitest — `vitest.setup.ts` mocks
	// `ethers/providers` for the whole suite, because the real module imports `ws`, which does not
	// load here. So the one thing these tests cannot prove is that ethers genuinely rejects a given
	// chain id; only `npm run build` does that, by evaluating the eagerly-built registry during SSR
	// prerender. Everything the fallback itself does is exercised below, by making the mocked
	// constructor throw the way the real one would.
	describe('Etherscan v2 fallback for a chain ethers does not list', () => {
		// Only has to differ from the chains ethers lists; 4663 is the case that motivated this.
		const unlistedChainId = 4663n;
		const unlistedNetwork = new Network('Unlisted Chain', unlistedChainId);

		// Classes for the same reason as the `FetchRequest` stub above: these are reached via
		// `new`, and an arrow would fail as "not a constructor" before ever throwing what we want.
		//
		// The error comes from the real `assertArgument`, called exactly as `provider-etherscan.js`
		// calls it, so its *shape* is ethers' own rather than ours to get wrong. What that cannot
		// prove is the *trigger* — that ethers genuinely rejects this chain id; see the note above.
		const rejectUnlistedChain = () => {
			vi.mocked(EtherscanProviderLib).mockImplementationOnce(
				class {
					constructor() {
						assertArgument(false, 'unsupported network', 'network', unlistedNetwork);
					}
				} as unknown as typeof EtherscanProviderLib
			);
		};

		const respondWith = (body: Record<string, unknown>) => {
			mockSend.mockResolvedValue({ assertOk: vi.fn(), bodyJson: body });
		};

		// The sibling suite assigns `prototype.fetch` once at collection time and relies on it, so
		// anything set here has to be put back.
		let originalPrototypeFetch: unknown;

		beforeEach(() => {
			vi.clearAllMocks();
			requestedUrls.length = 0;
			requests.length = 0;
			originalPrototypeFetch = vi.mocked(EtherscanProviderLib).prototype.fetch;
		});

		afterEach(() => {
			vi.mocked(EtherscanProviderLib).prototype.fetch =
				originalPrototypeFetch as typeof EtherscanProviderLib.prototype.fetch;
			// Releases the `ETHERSCAN_API_KEY` getter spy, so a missing key cannot leak into the
			// tests that follow. `clearAllMocks` in `beforeEach` would not undo a `spyOn`.
			vi.restoreAllMocks();
		});

		it('should target the shared v2 endpoint with the chain id as a parameter', async () => {
			rejectUnlistedChain();
			respondWith({ status: '1', message: 'OK', result: [] });

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			await provider.transactions({ address: mockEthAddress });

			expect(requestedUrls[0]).toContain('https://api.etherscan.io/v2/api?chainid=4663');
			expect(requestedUrls[0]).toContain('module=account');
			expect(requestedUrls[0]).toContain('action=txlist');
			expect(requestedUrls[0]).toContain(`address=${mockEthAddress}`);
			expect(requestedUrls[0]).toContain(`apikey=${ETHERSCAN_API_KEY}`);
		});

		it('should send the key the backend holds instead of the built-in one', async () => {
			vi.spyOn(frontendApiKeysServices, 'frontendApiKey').mockResolvedValue('BACKENDKEY');
			rejectUnlistedChain();
			respondWith({ status: '1', message: 'OK', result: [] });

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			await provider.transactions({ address: mockEthAddress });

			expect(requestedUrls[0]).toContain('apikey=BACKENDKEY');
			expect(requestedUrls[0]).not.toContain(ETHERSCAN_API_KEY);
		});

		it('should omit nullish parameters from the query', async () => {
			rejectUnlistedChain();
			respondWith({ status: '1', message: 'OK', result: [] });

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			// `endBlock` is not supplied, so `endblock` must be absent rather than `undefined`.
			await provider.transactions({ address: mockEthAddress });

			expect(requestedUrls[0]).not.toContain('endblock');
			expect(requestedUrls[0]).not.toContain('undefined');
		});

		// Etherscan reports an empty history as `status: 0` with a distinguishing message. Ethers
		// treats those as success, and so must the fallback — otherwise a wallet with no activity
		// on the chain sees an error instead of an empty list.
		it.each(['No transactions found', 'No records found'])(
			'should treat "%s" as an empty result rather than an error',
			async (message) => {
				rejectUnlistedChain();
				respondWith({ status: '0', message, result: [] });

				const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

				await expect(provider.transactions({ address: mockEthAddress })).resolves.toEqual([]);
			}
		);

		// Etherscan answers a throttled request with **HTTP 200** and a rate-limit string in
		// `result`, so nothing below `send()` would notice: the status check would turn a
		// retryable condition into a hard failure, and history would break on this chain whenever
		// the shared key is busy — while every other chain quietly retries. The library solves
		// this in `processFunc`, and the fallback has to mirror it rather than inherit it.
		it('should turn a rate-limit payload into a retry rather than an error', async () => {
			rejectUnlistedChain();
			respondWith({ status: '1', message: 'OK', result: [] });

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			await provider.transactions({ address: mockEthAddress });

			expect(requests[0].processFunc).toBeDefined();

			const throwThrottleError = vi.fn();
			const throttled = {
				hasBody: () => true,
				bodyJson: { status: '0', message: 'NOTOK', result: 'Max rate limit reached' },
				throwThrottleError
			};

			await requests[0].processFunc?.(undefined, throttled);

			// 2000ms mirrors the library's own `THROTTLE`; `FetchRequest` handles the resulting
			// error itself and stalls for that long before retrying.
			expect(throwThrottleError).toHaveBeenCalledExactlyOnceWith('Max rate limit reached', 2000);
		});

		it('should leave a normal response untouched in the response processor', async () => {
			rejectUnlistedChain();
			respondWith({ status: '1', message: 'OK', result: [] });

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			await provider.transactions({ address: mockEthAddress });

			const throwThrottleError = vi.fn();
			const ok = {
				hasBody: () => true,
				bodyJson: { status: '1', message: 'OK', result: [] },
				throwThrottleError
			};

			await expect(requests[0].processFunc?.(undefined, ok)).resolves.toBe(ok);

			expect(throwThrottleError).not.toHaveBeenCalled();
		});

		it('should throw on a genuine error response', async () => {
			rejectUnlistedChain();
			respondWith({ status: '0', message: 'NOTOK', result: 'Invalid API Key' });

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			await expect(provider.transactions({ address: mockEthAddress })).rejects.toThrow(
				'Etherscan error response: NOTOK Invalid API Key'
			);
		});

		// The library is the default path, and only an `INVALID_ARGUMENT` may divert to the
		// fallback. Anything else is a real fault and must not be silently swallowed.
		it('should rethrow a construction error that is not an argument assert', () => {
			vi.mocked(EtherscanProviderLib).mockImplementationOnce(
				class {
					constructor() {
						throw new Error('boom');
					}
				} as unknown as typeof EtherscanProviderLib
			);

			expect(() => new EtherscanProvider(unlistedNetwork, unlistedChainId)).toThrow('boom');
		});

		// Diverting is expected here, so it cannot be an error — but it is also the only place the
		// assumption behind the `INVALID_ARGUMENT` check would show up as wrong, so it must be said
		// out loud rather than swallowed.
		it('should warn when it diverts to the fallback', () => {
			const warnSpy = vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			rejectUnlistedChain();

			new EtherscanProvider(unlistedNetwork, unlistedChainId);

			expect(warnSpy).toHaveBeenCalledExactlyOnceWith(
				expect.stringContaining(`${unlistedChainId}`),
				expect.objectContaining({ code: 'INVALID_ARGUMENT' })
			);
		});

		it('should fail with a named cause when the API key is not configured', async () => {
			vi.spyOn(etherscanEnv, 'ETHERSCAN_API_KEY', 'get').mockReturnValue(undefined);

			rejectUnlistedChain();

			const provider = new EtherscanProvider(unlistedNetwork, unlistedChainId);

			await expect(provider.transactions({ address: mockEthAddress })).rejects.toThrow(
				'Etherscan API key is not configured: set VITE_ETHERSCAN_API_KEY.'
			);

			// Nothing is sent: a missing key must not reach Etherscan as `apikey=undefined`, which
			// would come back as "Invalid API Key" and blame the wrong thing.
			expect(requestedUrls).toHaveLength(0);
		});

		it('should not use the fallback for a chain ethers does list', async () => {
			const mockLibFetch = vi.fn().mockResolvedValue([]);
			vi.mocked(EtherscanProviderLib).prototype.fetch = mockLibFetch;

			const provider = new EtherscanProvider(
				new Network(ETHEREUM_NETWORK.name, ETHEREUM_NETWORK.chainId),
				ETHEREUM_NETWORK.chainId
			);

			await provider.transactions({ address: mockEthAddress });

			expect(mockLibFetch).toHaveBeenCalled();
			expect(requestedUrls).toHaveLength(0);
		});
	});

	describe('EtherscanProvider', () => {
		const network: Network = new Network(ETHEREUM_NETWORK.name, ETHEREUM_NETWORK.chainId);
		const { chainId } = ETHEREUM_NETWORK;
		const address = mockEthAddress;

		const mockFetch = vi.fn();
		const mockProvider = vi.mocked(EtherscanProviderLib);
		mockProvider.prototype.fetch = mockFetch;

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should initialise the provider with the correct network and API key', () => {
			const provider = new EtherscanProvider(network, chainId);

			expect(provider).toBeDefined();
			expect(EtherscanProviderLib).toHaveBeenCalledWith(network, ETHERSCAN_API_KEY);
		});

		describe('API key', () => {
			// The suite-wide mock's instances carry no key. These keep the one they were built
			// with, as ethers' own provider does, so that reusing a provider can be seen.
			const keepKeys = (count: number) => {
				for (let i = 0; i < count; i++) {
					// Vitest builds a class mock with `new`, so this must be a regular function.
					// eslint-disable-next-line prefer-arrow/prefer-arrow-functions,prefer-arrow-callback
					vi.mocked(EtherscanProviderLib).mockImplementationOnce(function (...args) {
						return mock<EtherscanProviderLib>({ apiKey: args[1] ?? null, fetch: mockFetch });
					});
				}
			};

			beforeEach(() => {
				mockFetch.mockResolvedValue([]);
			});

			afterEach(() => {
				vi.restoreAllMocks();
			});

			it('should ask for the key with the built-in one as the fallback', async () => {
				const spy = vi.spyOn(frontendApiKeysServices, 'frontendApiKey');

				await new EtherscanProvider(network, chainId).transactions({ address });

				expect(spy).toHaveBeenCalledWith({
					name: 'etherscan_api_key',
					fallback: ETHERSCAN_API_KEY
				});
			});

			it('should send the key the backend holds', async () => {
				vi.spyOn(frontendApiKeysServices, 'frontendApiKey').mockResolvedValue('BACKENDKEY');

				await new EtherscanProvider(network, chainId).transactions({ address });

				expect(EtherscanProviderLib).toHaveBeenLastCalledWith(network, 'BACKENDKEY');
			});

			it('should keep one provider per key, and build a new one once the key is rotated', async () => {
				// The provider built with the built-in key, one for the backend key, one for the
				// rotated key: exactly three if every request with the same key reuses its provider.
				keepKeys(3);
				const keySpy = vi
					.spyOn(frontendApiKeysServices, 'frontendApiKey')
					.mockResolvedValue('BACKENDKEY');

				const provider = new EtherscanProvider(network, chainId);

				await provider.transactions({ address });
				await provider.transactions({ address });

				expect(EtherscanProviderLib).toHaveBeenCalledTimes(2);
				expect(EtherscanProviderLib).toHaveBeenLastCalledWith(network, 'BACKENDKEY');

				keySpy.mockResolvedValue('ROTATEDKEY');

				await provider.transactions({ address });

				expect(EtherscanProviderLib).toHaveBeenCalledTimes(3);
				expect(EtherscanProviderLib).toHaveBeenLastCalledWith(network, 'ROTATEDKEY');
			});
		});

		describe('transactions method', () => {
			const normalTransactions: EtherscanProviderTransaction[] = createMockEtherscanTransactions(3);

			const internalTransactions: EtherscanProviderInternalTransaction[] =
				createMockEtherscanInternalTransactions(5);

			const expectedNormalTransactions: Transaction[] = normalTransactions.map(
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
					chainId,
					data
				})
			);

			const expectedInternalTransactions: Transaction[] = internalTransactions.map(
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
					chainId,
					data
				})
			);

			const expectedTransactions: Transaction[] = [
				...expectedNormalTransactions,
				...expectedInternalTransactions
			];

			beforeEach(() => {
				// eslint-disable-next-line local-rules/prefer-object-params
				mockFetch.mockImplementation((_, { action }) =>
					action === 'txlist'
						? normalTransactions
						: action === 'txlistinternal'
							? internalTransactions
							: []
				);
			});

			it('should call fetch for all history types', async () => {
				const provider = new EtherscanProvider(network, chainId);

				const result = await provider.transactions({ address });

				expect(provider).toBeDefined();

				expect(mockFetch).toHaveBeenCalledTimes(2);

				expect(result).toStrictEqual(expectedTransactions);
			});

			it('should call fetch with correct parameters for getHistory', async () => {
				const provider = new EtherscanProvider(network, chainId);

				await provider.transactions({ address });

				expect(provider).toBeDefined();

				expect(mockFetch).toHaveBeenCalledTimes(2);
				expect(mockFetch).toHaveBeenNthCalledWith(1, 'account', {
					action: 'txlist',
					address,
					startblock: 0,
					sort: 'asc'
				});
			});

			it('should call fetch with correct parameters for getInternalHistory', async () => {
				const provider = new EtherscanProvider(network, chainId);

				await provider.transactions({ address });

				expect(provider).toBeDefined();

				expect(mockFetch).toHaveBeenCalledTimes(2);
				expect(mockFetch).toHaveBeenNthCalledWith(2, 'account', {
					action: 'txlistinternal',
					address,
					startblock: 0,
					sort: 'asc'
				});
			});

			it('should handle errors gracefully', async () => {
				const provider = new EtherscanProvider(network, chainId);
				mockFetch.mockRejectedValue(new Error('Network error'));

				await expect(provider.transactions({ address })).rejects.toThrow('Network error');
			});

			describe('a transaction that failed', () => {
				const [failedNormalTransaction] = createMockEtherscanTransactions(1);
				const [failedInternalTransaction] = createMockEtherscanInternalTransactions(1);

				const mockHistory = ({
					normal,
					internal
				}: {
					normal: EtherscanProviderTransaction[];
					internal: EtherscanProviderInternalTransaction[];
				}) =>
					// eslint-disable-next-line local-rules/prefer-object-params
					mockFetch.mockImplementation((_, { action }) =>
						action === 'txlist' ? normal : action === 'txlistinternal' ? internal : []
					);

				it.each([
					{ isError: '1', txreceipt_status: '0' },
					{ isError: '1', txreceipt_status: '' },
					{ isError: '0', txreceipt_status: '0' }
				])(
					'should leave out a normal transaction with isError $isError and receipt status $txreceipt_status',
					async (status) => {
						mockHistory({
							normal: [...normalTransactions, { ...failedNormalTransaction, ...status }],
							internal: internalTransactions
						});

						const provider = new EtherscanProvider(network, chainId);

						await expect(provider.transactions({ address })).resolves.toStrictEqual(
							expectedTransactions
						);
					}
				);

				it.each(['Reverted', ''])(
					'should leave out an internal transaction of a failed transaction with error code "%s"',
					async (errCode) => {
						mockHistory({
							normal: normalTransactions,
							internal: [
								...internalTransactions,
								{ ...failedInternalTransaction, isError: '1', errCode }
							]
						});

						const provider = new EtherscanProvider(network, chainId);

						await expect(provider.transactions({ address })).resolves.toStrictEqual(
							expectedTransactions
						);
					}
				);

				it('should keep a transaction from a block before receipts had a status', async () => {
					const [olderTransaction] = createMockEtherscanTransactions(1);

					mockHistory({
						normal: [{ ...olderTransaction, isError: '0', txreceipt_status: '' }],
						internal: []
					});

					const provider = new EtherscanProvider(network, chainId);

					const result = await provider.transactions({ address });

					expect(result).toHaveLength(1);
					expect(result[0].hash).toBe(olderTransaction.hash);
				});
			});

			describe('erc20Transactions', () => {
				const mockApiResponse: EtherscanProviderTokenTransferTransaction[] = [
					{
						nonce: '1',
						gas: '21000',
						gasPrice: '20000000000',
						hash: '0x123abc',
						blockNumber: '123456',
						blockHash: '0x456def',
						timeStamp: '1697049600',
						confirmations: '10',
						from: '0xabc...',
						to: '0xdef...',
						value: '1000000000000000000',
						contractAddress: mockValidErc20Token.address,
						tokenName: mockValidErc20Token.name,
						tokenSymbol: mockValidErc20Token.symbol,
						tokenDecimal: mockValidErc20Token.decimals.toString(),
						transactionIndex: '0',
						gasUsed: '21000',
						cumulativeGasUsed: '21000',
						input: '0x'
					}
				];

				const expectedTransactions: Transaction[] = [
					{
						hash: '0x123abc',
						blockNumber: 123456,
						timestamp: 1697049600,
						from: '0xabc...',
						to: '0xdef...',
						nonce: 1,
						gasLimit: 21000n,
						gasPrice: 20000000000n,
						gasUsed: 21000n,
						value: 1000000000000000000n,
						chainId,
						data: '0x'
					}
				];

				beforeEach(() => {
					mockFetch.mockResolvedValue(mockApiResponse);
				});

				it('should fetch and map transactions correctly', async () => {
					const provider = new EtherscanProvider(network, chainId);

					const result = await provider.erc20Transactions({
						address: mockEthAddress,
						contract: mockValidErc20Token
					});

					expect(provider).toBeDefined();

					expect(mockFetch).toHaveBeenCalledOnce();

					expect(result).toStrictEqual(expectedTransactions);
				});

				it('should throw an error if the API call fails', async () => {
					const provider = new EtherscanProvider(network, chainId);
					mockFetch.mockRejectedValue(new Error('Network error'));

					await expect(
						provider.erc20Transactions({ address: mockEthAddress, contract: mockValidErc20Token })
					).rejects.toThrow('Network error');
				});
			});

			describe('erc721Transactions', () => {
				const mockApiResponse: EtherscanProviderErc721TokenTransferTransaction[] = [
					{
						nonce: '1',
						gas: '21000',
						gasPrice: '20000000000',
						hash: '0x123abc',
						blockNumber: '123456',
						blockHash: '0x456def',
						timeStamp: '1697049600',
						confirmations: '10',
						from: '0xabc...',
						to: '0xdef...',
						tokenID: '132',
						contractAddress: mockValidErc721Token.address,
						tokenName: mockValidErc721Token.name,
						tokenSymbol: mockValidErc721Token.symbol,
						tokenDecimal: mockValidErc721Token.decimals.toString(),
						transactionIndex: '0',
						gasUsed: '21000',
						cumulativeGasUsed: '21000',
						input: '0x'
					}
				];

				const expectedTransactions: Transaction[] = [
					{
						hash: '0x123abc',
						blockNumber: 123456,
						timestamp: 1697049600,
						from: '0xabc...',
						to: '0xdef...',
						nonce: 1,
						gasLimit: 21000n,
						gasPrice: 20000000000n,
						gasUsed: 21000n,
						value: BigInt(1),
						tokenId: 132,
						chainId,
						data: '0x'
					}
				];

				beforeEach(() => {
					mockFetch.mockResolvedValue(mockApiResponse);
				});

				it('should fetch and map transactions correctly', async () => {
					const provider = new EtherscanProvider(network, chainId);

					const result = await provider.erc721Transactions({
						address: mockEthAddress,
						contract: mockValidErc721Token
					});

					expect(provider).toBeDefined();

					expect(mockFetch).toHaveBeenCalledOnce();

					expect(result).toStrictEqual(expectedTransactions);
				});

				it('should throw an error if the API call fails', async () => {
					const provider = new EtherscanProvider(network, chainId);
					mockFetch.mockRejectedValue(new Error('Network error'));

					await expect(
						provider.erc721Transactions({ address: mockEthAddress, contract: mockValidErc721Token })
					).rejects.toThrow('Network error');
				});
			});

			describe('erc1155Transactions', () => {
				const mockApiResponse: EtherscanProviderErc1155TokenTransferTransaction[] = [
					{
						nonce: '1',
						gas: '21000',
						gasPrice: '20000000000',
						hash: '0x123abc',
						blockNumber: '123456',
						blockHash: '0x456def',
						timeStamp: '1697049600',
						confirmations: '10',
						from: '0xabc...',
						to: '0xdef...',
						tokenID: '132',
						tokenValue: '3',
						contractAddress: mockValidErc1155Token.address,
						tokenName: mockValidErc1155Token.name,
						tokenSymbol: mockValidErc1155Token.symbol,
						transactionIndex: '0',
						gasUsed: '21000',
						cumulativeGasUsed: '21000',
						input: '0x'
					}
				];

				const expectedTransactions: Transaction[] = [
					{
						hash: '0x123abc',
						blockNumber: 123456,
						timestamp: 1697049600,
						from: '0xabc...',
						to: '0xdef...',
						nonce: 1,
						gasLimit: 21000n,
						gasPrice: 20000000000n,
						gasUsed: 21000n,
						value: BigInt(3),
						tokenId: 132,
						chainId,
						data: '0x'
					}
				];

				beforeEach(() => {
					mockFetch.mockResolvedValue(mockApiResponse);
				});

				it('should fetch and map transactions correctly', async () => {
					const provider = new EtherscanProvider(network, chainId);

					const result = await provider.erc1155Transactions({
						address: mockEthAddress,
						contract: mockValidErc1155Token
					});

					expect(provider).toBeDefined();

					expect(mockFetch).toHaveBeenCalledOnce();

					expect(result).toStrictEqual(expectedTransactions);
				});

				it('should throw an error if the API call fails', async () => {
					const provider = new EtherscanProvider(network, chainId);
					mockFetch.mockRejectedValue(new Error('Network error'));

					await expect(
						provider.erc1155Transactions({
							address: mockEthAddress,
							contract: mockValidErc1155Token
						})
					).rejects.toThrow('Network error');
				});
			});
		});

		describe('transactionsPage', () => {
			const normalRow = ({
				block,
				failed = false
			}: {
				block: number;
				failed?: boolean;
			}): EtherscanProviderTransaction => ({
				...createMockEtherscanTransactions(1)[0],
				blockNumber: `${block}`,
				hash: `0xnormal-${block}`,
				...(failed && { isError: '1', txreceipt_status: '0' })
			});

			const internalRow = ({
				block,
				index = 0,
				failed = false
			}: {
				block: number;
				index?: number;
				failed?: boolean;
			}): EtherscanProviderInternalTransaction => ({
				...createMockEtherscanInternalTransactions(1)[0],
				blockNumber: `${block}`,
				hash: `0xinternal-${block}-${index}`,
				traceId: `${index}`,
				...(failed && { isError: '1' })
			});

			// Etherscan as far as the two lists go: each answered newest first, from `endblock` down to
			// `startblock`, and cut off after `cap` rows. Etherscan itself cuts at 10,000; a few rows show
			// the same here.
			const serveLists = ({
				normal,
				internal,
				cap
			}: {
				normal: EtherscanProviderTransaction[];
				internal: EtherscanProviderInternalTransaction[];
				cap: number;
			}) =>
				// eslint-disable-next-line local-rules/prefer-object-params
				mockFetch.mockImplementation((_, { action, startblock, endblock }) => {
					const rows: { blockNumber: string }[] =
						action === 'txlist' ? normal : action === 'txlistinternal' ? internal : [];

					return rows
						.filter(
							({ blockNumber }) =>
								Number(blockNumber) >= startblock &&
								(isNullish(endblock) || Number(blockNumber) <= endblock)
						)
						.slice(0, cap);
				});

			const hashes = (pages: EtherscanHistoryPage[]): Transaction['hash'][] =>
				pages.flatMap(({ transactions }) => transactions.map(({ hash }) => hash));

			// Pages until the cursor runs out, as a list does that is scrolled to its end.
			const pageToTheEnd = async ({
				provider,
				startBlock,
				cursor,
				pages = []
			}: {
				provider: EtherscanProvider;
				startBlock?: number;
				cursor?: EtherscanHistoryCursor;
				pages?: EtherscanHistoryPage[];
			}): Promise<EtherscanHistoryPage[]> => {
				const page = await provider.transactionsPage({ address, startBlock, cursor });

				const read = [...pages, page];

				return isNullish(page.cursor) || read.length >= 20
					? read
					: await pageToTheEnd({ provider, startBlock, cursor: page.cursor, pages: read });
			};

			it('should read both lists newest first from their newest rows without a cursor', async () => {
				serveLists({ normal: [], internal: [], cap: 3 });

				const provider = new EtherscanProvider(network, chainId);

				await provider.transactionsPage({ address });

				expect(mockFetch).toHaveBeenCalledTimes(2);
				expect(mockFetch).toHaveBeenCalledWith('account', {
					action: 'txlist',
					address,
					startblock: 0,
					sort: 'desc'
				});
				expect(mockFetch).toHaveBeenCalledWith('account', {
					action: 'txlistinternal',
					address,
					startblock: 0,
					sort: 'desc'
				});
			});

			it('should read both lists from the given block down without a cursor', async () => {
				serveLists({ normal: [], internal: [], cap: 3 });

				const provider = new EtherscanProvider(network, chainId);

				await provider.transactionsPage({ address, endBlock: 99 });

				expect(mockFetch).toHaveBeenCalledWith('account', {
					action: 'txlist',
					address,
					startblock: 0,
					endblock: 99,
					sort: 'desc'
				});
				expect(mockFetch).toHaveBeenCalledWith('account', {
					action: 'txlistinternal',
					address,
					startblock: 0,
					endblock: 99,
					sort: 'desc'
				});
			});

			// The internal list is cut off three blocks down, while the normal one reaches ninety blocks
			// further back. Measured for WETH over blocks 20,000,000 to 20,020,000 on 2026-12-03, the
			// normal list reached back 10,587 blocks and the internal list only 318.
			describe('when one list reaches further back than the other', () => {
				const normal = [100, 50, 10].map((block) => normalRow({ block }));
				const internal = [99, 98, 97, 96, 95].map((block) => internalRow({ block }));

				beforeEach(() => {
					serveLists({ normal, internal, cap: 3 });
				});

				it('should hold the rows below the cut back until the other list reaches them', async () => {
					const provider = new EtherscanProvider(network, chainId);

					const page = await provider.transactionsPage({ address });

					expect(hashes([page])).toEqual(['0xnormal-100', '0xinternal-99-0', '0xinternal-98-0']);
					expect(page.cursor).toEqual({
						endBlocks: { txlist: 10, txlistinternal: 97 },
						pending: [expect.objectContaining({ hash: '0xnormal-50' })]
					});
				});

				it('should carry the shorter list on from where its own answer stopped', async () => {
					const provider = new EtherscanProvider(network, chainId);

					const { cursor } = await provider.transactionsPage({ address });

					mockFetch.mockClear();

					const page = await provider.transactionsPage({ address, cursor });

					expect(mockFetch).toHaveBeenCalledExactlyOnceWith('account', {
						action: 'txlistinternal',
						address,
						startblock: 0,
						endblock: 97,
						sort: 'desc'
					});

					expect(hashes([page])).toEqual(['0xinternal-97-0', '0xinternal-96-0']);
				});

				it('should yield every row of both lists once, newest first, when paged to the end', async () => {
					const pages = await pageToTheEnd({ provider: new EtherscanProvider(network, chainId) });

					expect(hashes(pages)).toEqual([
						'0xnormal-100',
						'0xinternal-99-0',
						'0xinternal-98-0',
						'0xinternal-97-0',
						'0xinternal-96-0',
						'0xinternal-95-0',
						'0xnormal-50',
						'0xnormal-10'
					]);

					expect(pages.at(-1)?.cursor).toBeUndefined();
				});
			});

			it('should ask again for the oldest block of an answer the cut went through', async () => {
				serveLists({
					normal: [],
					internal: [
						internalRow({ block: 99 }),
						...[0, 1, 2].map((index) => internalRow({ block: 97, index }))
					],
					cap: 3
				});

				const pages = await pageToTheEnd({ provider: new EtherscanProvider(network, chainId) });

				expect(hashes(pages)).toEqual([
					'0xinternal-99-0',
					'0xinternal-97-0',
					'0xinternal-97-1',
					'0xinternal-97-2'
				]);
			});

			// Etherscan filters by whole blocks and refuses a `page` × `offset` above its cap, so the rows
			// of a block past a whole answer stay unread: here the fourth row of block 97.
			it('should move on to the older blocks below a block that is the whole answer', async () => {
				serveLists({
					normal: [],
					internal: [
						...[0, 1, 2, 3].map((index) => internalRow({ block: 97, index })),
						internalRow({ block: 50 })
					],
					cap: 3
				});

				const provider = new EtherscanProvider(network, chainId);

				const first = await provider.transactionsPage({ address });

				expect(first.cursor?.endBlocks).toEqual({ txlistinternal: 96 });

				const pages = await pageToTheEnd({ provider, cursor: first.cursor });

				expect(hashes([first, ...pages])).toEqual([
					'0xinternal-97-0',
					'0xinternal-97-1',
					'0xinternal-97-2',
					'0xinternal-50-0'
				]);
			});

			it('should go on past an answer that held only transactions that failed', async () => {
				serveLists({
					normal: [normalRow({ block: 101, failed: true })],
					internal: [
						...[100, 99, 98].map((block) => internalRow({ block, failed: true })),
						internalRow({ block: 50 })
					],
					cap: 3
				});

				const provider = new EtherscanProvider(network, chainId);

				const first = await provider.transactionsPage({ address });

				expect(first.transactions).toEqual([]);
				expect(first.cursor?.endBlocks).toEqual({ txlist: 100, txlistinternal: 98 });

				const pages = await pageToTheEnd({ provider, cursor: first.cursor });

				expect(hashes(pages)).toEqual(['0xinternal-50-0']);
			});

			it('should not ask a list that came back with no rows again', async () => {
				serveLists({
					normal: [],
					internal: [99, 98].map((block) => internalRow({ block })),
					cap: 3
				});

				await pageToTheEnd({ provider: new EtherscanProvider(network, chainId) });

				expect(mockFetch.mock.calls.filter(([, { action }]) => action === 'txlist')).toHaveLength(
					1
				);
			});

			it('should return the newest block either list answered with, failed rows included', async () => {
				serveLists({
					normal: [normalRow({ block: 90 })],
					internal: [internalRow({ block: 95, failed: true })],
					cap: 3
				});

				const provider = new EtherscanProvider(network, chainId);

				const { newestBlock } = await provider.transactionsPage({ address });

				expect(newestBlock).toBe(95);
			});

			describe('with a start block', () => {
				// An answer of the internal list is cut off within that block, so the block is asked for again.
				it('should yield every row of both lists down to that block and none below it', async () => {
					serveLists({
						normal: [100, 99, 98, 97, 50, 49].map((block) => normalRow({ block })),
						internal: [
							...[96, 95, 94, 93].map((block) => internalRow({ block })),
							...[0, 1, 2].map((index) => internalRow({ block: 50, index })),
							internalRow({ block: 49 })
						],
						cap: 3
					});

					const pages = await pageToTheEnd({
						provider: new EtherscanProvider(network, chainId),
						startBlock: 50
					});

					expect(hashes(pages)).toEqual([
						'0xnormal-100',
						'0xnormal-99',
						'0xnormal-98',
						'0xnormal-97',
						'0xinternal-96-0',
						'0xinternal-95-0',
						'0xinternal-94-0',
						'0xinternal-93-0',
						'0xnormal-50',
						'0xinternal-50-0',
						'0xinternal-50-1',
						'0xinternal-50-2'
					]);

					mockFetch.mock.calls.forEach(([, params]) =>
						expect(params).toEqual(expect.objectContaining({ startblock: 50 }))
					);
				});

				it('should not ask a list again whose answer held only rows of that block', async () => {
					serveLists({
						normal: [normalRow({ block: 50 })],
						internal: [0, 1].map((index) => internalRow({ block: 50, index })),
						cap: 3
					});

					const provider = new EtherscanProvider(network, chainId);

					const page = await provider.transactionsPage({ address, startBlock: 50 });

					expect(hashes([page])).toEqual(['0xnormal-50', '0xinternal-50-0', '0xinternal-50-1']);
					expect(page.cursor).toBeUndefined();
					expect(mockFetch).toHaveBeenCalledTimes(2);
				});
			});

			it('should end once both lists came back with no rows', async () => {
				serveLists({ normal: [], internal: [], cap: 3 });

				const provider = new EtherscanProvider(network, chainId);

				await expect(provider.transactionsPage({ address })).resolves.toEqual({
					transactions: []
				});
			});
		});

		describe('erc721TokenInventory', () => {
			const mockApiResponse = [
				{
					TokenAddress: mockEthAddress,
					TokenId: '1'
				},
				{
					TokenAddress: mockEthAddress2,
					TokenId: '2'
				},
				{
					TokenAddress: mockEthAddress3,
					TokenId: '3'
				}
			];

			const expectedTokenIds = ['1', '2', '3'];

			beforeEach(() => {
				vi.clearAllMocks();

				mockFetch.mockResolvedValue(mockApiResponse);
			});

			it('should fetch and map token ids correctly', async () => {
				const provider = new EtherscanProvider(network, chainId);

				const tokenIds = await provider.erc721TokenInventory({
					address: mockEthAddress,
					contractAddress: mockValidErc721Token.address
				});

				expect(mockFetch).toHaveBeenCalledOnce();

				expect(tokenIds).toStrictEqual(expectedTokenIds);
			});

			it('should throw an error if the API call fails', async () => {
				const provider = new EtherscanProvider(network, chainId);
				mockFetch.mockRejectedValue(new Error('Network error'));

				await expect(
					provider.erc721TokenInventory({
						address: mockEthAddress,
						contractAddress: mockValidErc721Token.address
					})
				).rejects.toThrow('Network error');
			});
		});
	});

	describe('etherscanProviders', () => {
		networks.forEach(({ id, name }) => {
			it(`should return the correct provider for ${name} network`, () => {
				const provider = etherscanProviders(id);

				expect(provider).toBeInstanceOf(EtherscanProvider);

				expect(provider).toHaveProperty('network');
				expect(provider).toHaveProperty('chainId');
			});
		});

		it('should throw an error for an unsupported network ID', () => {
			expect(() => etherscanProviders(ICP_NETWORK_ID)).toThrow(
				replacePlaceholders(en.init.error.no_etherscan_provider, {
					$network: ICP_NETWORK_ID.toString()
				})
			);
		});
	});
});
