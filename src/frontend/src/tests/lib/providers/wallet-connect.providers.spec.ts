import {
	SESSION_REQUEST_BTC_ADDRESSES_CHANGED,
	SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES,
	SESSION_REQUEST_BTC_SIGN_MESSAGE,
	SESSION_REQUEST_BTC_SIGN_PSBT
} from '$btc/constants/wallet-connect.constants';
import { BIP122_MAINNET_CHAINS_KEYS } from '$env/bip122-chains.env';
import { SOLANA_MAINNET_NETWORK } from '$env/networks/networks.sol.env';
import * as signerEnv from '$env/signer.env';
import * as signerConstants from '$lib/constants/signer.constants';
import {
	UNEXPECTED_ERROR,
	WALLET_CONNECT_IDB_NAME,
	WALLET_CONNECT_METADATA,
	WALLET_CONNECT_SESSIONS_OWNER_KEY
} from '$lib/constants/wallet-connect.constants';
import { WalletConnectClient } from '$lib/providers/wallet-connect.providers';
import type { SignerMasterPubKeys } from '$lib/types/signer';
import { mockBtcAddress } from '$tests/mocks/btc.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import {
	mockPrincipal,
	mockPrincipal2,
	mockPrincipalText,
	mockPrincipalText2
} from '$tests/mocks/identity.mock';
import { mockSolAddress, mockSolAddress2 } from '$tests/mocks/sol.mock';
import { WalletKit, type WalletKitTypes } from '@reown/walletkit';
import { Core } from '@walletconnect/core';
import type { SessionTypes } from '@walletconnect/types';
import type * as WalletConnectUtils from '@walletconnect/utils';
import { buildApprovedNamespaces, getSdkError } from '@walletconnect/utils';

vi.mock('@walletconnect/utils', async (importOriginal) => {
	const actual = await importOriginal<typeof WalletConnectUtils>();

	return {
		...actual,
		buildApprovedNamespaces: vi.fn()
	};
});

describe('wallet-connect.providers', () => {
	describe('WalletConnectClient', () => {
		const mockProposal: WalletKitTypes.SessionProposal = {
			id: 123_456,
			params: {},
			verifyContext: {
				verified: {
					verifyUrl: 'https://verify.walletconnect.org',
					validation: 'VALID',
					origin: 'https://app.uniswap.org',
					isScam: false
				}
			}
		} as WalletKitTypes.SessionProposal;

		const mockParams = {
			ethAddress: mockEthAddress,
			solAddressMainnet: mockSolAddress,
			solAddressDevnet: mockSolAddress2,
			btcAddressMainnet: mockBtcAddress,
			btcAddressTestnet: undefined,
			btcAddressRegtest: undefined,
			btcPrincipal: mockPrincipal
		};

		const initParams = {
			core: new Core({
				projectId: import.meta.env.VITE_WALLET_CONNECT_PROJECT_ID
			}),
			metadata: WALLET_CONNECT_METADATA
		};

		const mockGetActiveSessions = vi.fn();
		const mockDisconnectSession = vi.fn();
		const mockRejectSession = vi.fn();
		const mockApproveSession = vi.fn();
		const mockEmitSessionEvent = vi.fn();
		const mockRespondSessionRequest = vi.fn();
		const mockPair = vi.fn();
		const mockOn = vi.fn();
		const mockOff = vi.fn();
		const mockRemoveListener = vi.fn();

		const walletKitSpy: Awaited<ReturnType<typeof WalletKit.init>> = {
			getActiveSessions: mockGetActiveSessions,
			disconnectSession: mockDisconnectSession,
			rejectSession: mockRejectSession,
			approveSession: mockApproveSession,
			emitSessionEvent: mockEmitSessionEvent,
			respondSessionRequest: mockRespondSessionRequest,
			core: {
				pairing: { pair: mockPair }
			},
			on: mockOn,
			off: mockOff,
			removeListener: mockRemoveListener
		} as unknown as Awaited<ReturnType<typeof WalletKit.init>>;

		beforeEach(() => {
			vi.clearAllMocks();

			vi.spyOn(WalletKit, 'init').mockResolvedValue(walletKitSpy);

			mockGetActiveSessions.mockReturnValue({});
		});

		it('should create a new WalletKit instance only if none exists', async () => {
			await WalletConnectClient.init(mockParams);

			expect(WalletKit.init).toHaveBeenCalledExactlyOnceWith(initParams);

			await WalletConnectClient.init(mockParams);

			// Called only once from the first tests
			expect(WalletKit.init).toHaveBeenCalledExactlyOnceWith(initParams);
		});

		it('should disconnect previous sessions by default', async () => {
			mockGetActiveSessions.mockReturnValue({
				session1: { topic: 'topic1' },
				session2: { topic: 'topic2' }
			});

			await WalletConnectClient.init(mockParams);

			expect(mockDisconnectSession).toHaveBeenCalledTimes(2);
			expect(mockDisconnectSession).toHaveBeenNthCalledWith(1, {
				topic: 'topic1',
				reason: getSdkError('USER_DISCONNECTED')
			});
			expect(mockDisconnectSession).toHaveBeenNthCalledWith(2, {
				topic: 'topic2',
				reason: getSdkError('USER_DISCONNECTED')
			});
		});

		it('should disconnect previous sessions if cleanSlate is true', async () => {
			mockGetActiveSessions.mockReturnValue({
				session1: { topic: 'topic1' },
				session2: { topic: 'topic2' }
			});

			await WalletConnectClient.init({ ...mockParams, cleanSlate: true });

			expect(mockDisconnectSession).toHaveBeenCalledTimes(2);
			expect(mockDisconnectSession).toHaveBeenNthCalledWith(1, {
				topic: 'topic1',
				reason: getSdkError('USER_DISCONNECTED')
			});
			expect(mockDisconnectSession).toHaveBeenNthCalledWith(2, {
				topic: 'topic2',
				reason: getSdkError('USER_DISCONNECTED')
			});
		});

		it('should not disconnect previous sessions if cleanSlate is false', async () => {
			mockGetActiveSessions.mockReturnValue({
				session1: { topic: 'topic1' },
				session2: { topic: 'topic2' }
			});

			await WalletConnectClient.init({ ...mockParams, cleanSlate: false });

			expect(mockDisconnectSession).not.toHaveBeenCalled();
		});

		describe('pair', () => {
			it('should pair with a specific provided URI', async () => {
				const mockUri = 'wc:1234@1?bridge=https%3A%2F%2Fbridge.walletconnect.org&key=abcd';

				const listener = await WalletConnectClient.init(mockParams);

				await listener.pair(mockUri);

				expect(mockPair).toHaveBeenCalledExactlyOnceWith({ uri: mockUri });
			});
		});

		describe('approveSession', () => {
			const buildApprovedNamespacesMock = vi.mocked(buildApprovedNamespaces);

			// approveSession derives the BTC public key for the bip122 session properties, which reads
			// the signer master public key — mock it so the namespace-building assertions can run.
			const mockMasterPubKey: NonNullable<SignerMasterPubKeys['key_1']> = {
				ecdsa: {
					secp256k1: {
						pubkey: '02f9ac345f6be6db51e1c5612cddb59e72c3d0d493c994d12035cf13257e3b1fa7'
					}
				},
				schnorr: {
					ed25519: { pubkey: '6c0824beb37621bcca6eecc237ed1bc4e64c9c59dcb85344aa7f9cc8278ee31f' }
				}
			};

			const mockGrantedBip122: SessionTypes.Namespaces = {
				bip122: {
					chains: BIP122_MAINNET_CHAINS_KEYS,
					methods: [SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES],
					events: [],
					accounts: BIP122_MAINNET_CHAINS_KEYS.map((chain) => `${chain}:${mockBtcAddress}`)
				}
			};

			beforeEach(() => {
				buildApprovedNamespacesMock.mockReturnValue({});

				vi.spyOn(signerConstants, 'SIGNER_MASTER_PUB_KEY', 'get').mockReturnValue(mockMasterPubKey);
				vi.spyOn(signerEnv, 'SIGNER_CANISTER_DERIVATION_PATH', 'get').mockReturnValue([
					0, 0, 0, 0, 0, 96, 0, 209, 1, 1
				]);
			});

			const approveAndGetSupportedNamespaces = async (
				params: Parameters<typeof WalletConnectClient.init>[0]
			) => {
				const listener = await WalletConnectClient.init(params);

				await listener.approveSession(mockProposal);

				expect(buildApprovedNamespacesMock).toHaveBeenCalledOnce();

				const [[{ supportedNamespaces }]] = buildApprovedNamespacesMock.mock.calls;

				return supportedNamespaces;
			};

			it('should advertise a bip122 namespace when a BTC address is present', async () => {
				const supportedNamespaces = await approveAndGetSupportedNamespaces(mockParams);

				expect(supportedNamespaces.bip122).toEqual({
					chains: BIP122_MAINNET_CHAINS_KEYS,
					methods: [
						SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES,
						SESSION_REQUEST_BTC_SIGN_MESSAGE,
						SESSION_REQUEST_BTC_SIGN_PSBT
					],
					events: ['bip122_addressesChanged'],
					accounts: BIP122_MAINNET_CHAINS_KEYS.map((chain) => `${chain}:${mockBtcAddress}`)
				});
			});

			// Temporary security workaround: OISY derives a single ECDSA key for all BTC networks, so a
			// signature obtained on a testnet/regtest request could be reused to spend mainnet UTXOs.
			// Until BTC keys are network-segregated, only mainnet is advertised over WalletConnect.
			it('should advertise only mainnet chains and accounts even when testnet/regtest addresses are present', async () => {
				const supportedNamespaces = await approveAndGetSupportedNamespaces({
					...mockParams,
					btcAddressTestnet: mockBtcAddress,
					btcAddressRegtest: mockBtcAddress
				});

				expect(supportedNamespaces.bip122.chains).toEqual([...BIP122_MAINNET_CHAINS_KEYS]);

				expect(supportedNamespaces.bip122.accounts).toEqual(
					BIP122_MAINNET_CHAINS_KEYS.map((chain) => `${chain}:${mockBtcAddress}`)
				);
			});

			it('should not advertise a bip122 namespace when only testnet/regtest addresses are present', async () => {
				const supportedNamespaces = await approveAndGetSupportedNamespaces({
					...mockParams,
					btcAddressMainnet: undefined,
					btcAddressTestnet: mockBtcAddress,
					btcAddressRegtest: mockBtcAddress
				});

				expect(supportedNamespaces.bip122).toBeUndefined();
			});

			it('should not advertise a bip122 namespace when no BTC address is present', async () => {
				const supportedNamespaces = await approveAndGetSupportedNamespaces({
					...mockParams,
					btcAddressMainnet: undefined,
					btcAddressTestnet: undefined,
					btcAddressRegtest: undefined
				});

				expect(supportedNamespaces.bip122).toBeUndefined();
			});

			it('should approve the session with the built namespaces', async () => {
				const listener = await WalletConnectClient.init(mockParams);

				await listener.approveSession(mockProposal);

				expect(mockApproveSession).toHaveBeenCalledOnce();

				const [[{ id, namespaces, sessionProperties }]] = mockApproveSession.mock.calls;

				expect(id).toBe(mockProposal.id);
				expect(namespaces).toEqual({});

				// A BTC mainnet address is loaded, but no bip122 namespace is granted, so the Bitcoin
				// account is not exposed.
				expect(sessionProperties).toBeUndefined();
			});

			it('should expose bip122_getAccountAddresses when the bip122 namespace is granted', async () => {
				buildApprovedNamespacesMock.mockReturnValue(mockGrantedBip122);

				const listener = await WalletConnectClient.init(mockParams);

				await listener.approveSession(mockProposal);

				const [[{ sessionProperties }]] = mockApproveSession.mock.calls;

				expect(JSON.parse(sessionProperties.bip122_getAccountAddresses)).toEqual([
					expect.objectContaining({ address: mockBtcAddress, intention: 'payment' })
				]);
			});

			// The review lists the granted networks only, so a session granted other networks must not
			// carry the Bitcoin account.
			it.each<{ granted: string; namespaces: SessionTypes.Namespaces }>([
				{
					granted: 'Ethereum only',
					namespaces: {
						eip155: {
							chains: ['eip155:1'],
							methods: [],
							events: [],
							accounts: [`eip155:1:${mockEthAddress}`]
						}
					}
				},
				{
					granted: 'Solana only',
					namespaces: {
						solana: {
							chains: [`solana:${SOLANA_MAINNET_NETWORK.chainId}`],
							methods: [],
							events: [],
							accounts: [`solana:${SOLANA_MAINNET_NETWORK.chainId}:${mockSolAddress}`]
						}
					}
				}
			])(
				'should not expose bip122_getAccountAddresses when the session is granted $granted',
				async ({ namespaces }) => {
					buildApprovedNamespacesMock.mockReturnValue(namespaces);

					const listener = await WalletConnectClient.init(mockParams);

					await listener.approveSession(mockProposal);

					const [[{ sessionProperties }]] = mockApproveSession.mock.calls;

					expect(sessionProperties).toBeUndefined();
				}
			);

			// The review states these before the user approves, so they must be what approving sends.
			it('should approve the session with the namespaces it states before approving', async () => {
				const granted: SessionTypes.Namespaces = {
					eip155: {
						chains: ['eip155:1'],
						methods: ['eth_signTypedData_v4'],
						events: ['chainChanged'],
						accounts: ['eip155:1:0x0000000000000000000000000000000000000001']
					}
				};

				buildApprovedNamespacesMock.mockReturnValue(granted);

				const listener = await WalletConnectClient.init(mockParams);

				expect(listener.approvedNamespaces(mockProposal)).toEqual(granted);

				await listener.approveSession(mockProposal);

				const [[{ namespaces }]] = mockApproveSession.mock.calls;

				expect(namespaces).toEqual(granted);

				expect(buildApprovedNamespacesMock).toHaveBeenCalledTimes(2);
				expect(buildApprovedNamespacesMock.mock.calls[0]).toEqual(
					buildApprovedNamespacesMock.mock.calls[1]
				);
			});

			it('should not expose bip122_getAccountAddresses when only testnet/regtest addresses are present', async () => {
				// Granted anyway, so only the missing mainnet address keeps the property out.
				buildApprovedNamespacesMock.mockReturnValue(mockGrantedBip122);

				const listener = await WalletConnectClient.init({
					...mockParams,
					btcAddressMainnet: undefined,
					btcAddressTestnet: mockBtcAddress,
					btcAddressRegtest: mockBtcAddress
				});

				await listener.approveSession(mockProposal);

				expect(mockApproveSession).toHaveBeenCalledOnce();

				const [[{ sessionProperties }]] = mockApproveSession.mock.calls;

				// Mainnet-only: with no mainnet address the account addresses are empty, so the session
				// property is omitted entirely.
				expect(sessionProperties?.bip122_getAccountAddresses).toBeUndefined();
			});
		});

		describe('emit bip122_addressesChanged on approval', () => {
			const sessionWith = (events: string[]) => ({
				topic: 'mock-topic',
				namespaces: {
					bip122: {
						chains: BIP122_MAINNET_CHAINS_KEYS,
						events
					}
				}
			});

			it('should emit to sessions whose approved namespace subscribed to the event', async () => {
				mockGetActiveSessions.mockReturnValue({
					session1: sessionWith([SESSION_REQUEST_BTC_ADDRESSES_CHANGED])
				});

				const listener = await WalletConnectClient.init(mockParams);

				await listener.approveSession(mockProposal);

				expect(mockEmitSessionEvent).toHaveBeenCalledTimes(BIP122_MAINNET_CHAINS_KEYS.length);
				expect(mockEmitSessionEvent).toHaveBeenCalledWith({
					topic: 'mock-topic',
					chainId: BIP122_MAINNET_CHAINS_KEYS[0],
					event: {
						name: SESSION_REQUEST_BTC_ADDRESSES_CHANGED,
						data: [expect.objectContaining({ address: mockBtcAddress, intention: 'payment' })]
					}
				});
			});

			it('should not emit to sessions whose approved namespace did not subscribe to the event', async () => {
				// `buildApprovedNamespaces` intersects offered events with the dApp's requested events, so a
				// dApp that never lists the event ends up with an empty event set; emitting anyway is the
				// `isValidEmit` rejection that surfaced as a spurious connection error.
				mockGetActiveSessions.mockReturnValue({
					session1: sessionWith([])
				});

				const listener = await WalletConnectClient.init(mockParams);

				await listener.approveSession(mockProposal);

				expect(mockEmitSessionEvent).not.toHaveBeenCalled();
			});
		});

		describe('rejectSession', () => {
			it('should call rejectSession with the correct params', async () => {
				const listener = await WalletConnectClient.init(mockParams);

				await listener.rejectSession(mockProposal);

				expect(mockRejectSession).toHaveBeenCalledExactlyOnceWith({
					id: mockProposal.id,
					reason: getSdkError('USER_REJECTED_METHODS')
				});
			});
		});

		describe('rejectRequest', () => {
			it('should respond to the session request with the correct params', async () => {
				const listener = await WalletConnectClient.init(mockParams);

				await listener.rejectRequest({
					id: mockProposal.id,
					topic: 'mock-topic',
					error: UNEXPECTED_ERROR
				});

				expect(mockRespondSessionRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					response: {
						id: mockProposal.id,
						jsonrpc: '2.0',
						error: UNEXPECTED_ERROR
					}
				});
			});
		});

		describe('approveRequest', () => {
			it('should respond to the session request with the correct params', async () => {
				const listener = await WalletConnectClient.init(mockParams);

				await listener.approveRequest({
					id: mockProposal.id,
					topic: 'mock-topic',
					message: 'request-approved'
				});

				expect(mockRespondSessionRequest).toHaveBeenCalledExactlyOnceWith({
					topic: 'mock-topic',
					response: {
						id: mockProposal.id,
						jsonrpc: '2.0',
						result: 'request-approved'
					}
				});
			});
		});

		describe('attachHandlers', () => {
			it('should set a listener for the session events', async () => {
				const onSessionProposal = vi.fn();
				const onSessionDelete = vi.fn();
				const onSessionRequest = vi.fn();

				const listener = await WalletConnectClient.init(mockParams);

				listener.attachHandlers({
					onSessionProposal,
					onSessionDelete,
					onSessionRequest
				});

				expect(mockOn).toHaveBeenCalledTimes(3);
				expect(mockOn).toHaveBeenNthCalledWith(1, 'session_proposal', onSessionProposal);
				expect(mockOn).toHaveBeenNthCalledWith(2, 'session_delete', onSessionDelete);
				expect(mockOn).toHaveBeenNthCalledWith(3, 'session_request', onSessionRequest);
			});

			it('should detach previously attached handlers before attaching new ones', async () => {
				const firstOnSessionProposal = vi.fn();
				const firstOnSessionDelete = vi.fn();
				const firstOnSessionRequest = vi.fn();

				const secondOnSessionProposal = vi.fn();
				const secondOnSessionDelete = vi.fn();
				const secondOnSessionRequest = vi.fn();

				const listener = await WalletConnectClient.init(mockParams);

				listener.attachHandlers({
					onSessionProposal: firstOnSessionProposal,
					onSessionDelete: firstOnSessionDelete,
					onSessionRequest: firstOnSessionRequest
				});

				listener.attachHandlers({
					onSessionProposal: secondOnSessionProposal,
					onSessionDelete: secondOnSessionDelete,
					onSessionRequest: secondOnSessionRequest
				});

				expect(mockOff).toHaveBeenCalledTimes(3);
				expect(mockOff).toHaveBeenNthCalledWith(1, 'session_proposal', firstOnSessionProposal);
				expect(mockOff).toHaveBeenNthCalledWith(2, 'session_delete', firstOnSessionDelete);
				expect(mockOff).toHaveBeenNthCalledWith(3, 'session_request', firstOnSessionRequest);

				expect(mockOn).toHaveBeenCalledTimes(6);
				expect(mockOn).toHaveBeenNthCalledWith(1, 'session_proposal', firstOnSessionProposal);
				expect(mockOn).toHaveBeenNthCalledWith(2, 'session_delete', firstOnSessionDelete);
				expect(mockOn).toHaveBeenNthCalledWith(3, 'session_request', firstOnSessionRequest);
				expect(mockOn).toHaveBeenNthCalledWith(4, 'session_proposal', secondOnSessionProposal);
				expect(mockOn).toHaveBeenNthCalledWith(5, 'session_delete', secondOnSessionDelete);
				expect(mockOn).toHaveBeenNthCalledWith(6, 'session_request', secondOnSessionRequest);
			});
		});

		describe('detachHandlers', () => {
			it('should do nothing if no handlers were attached', async () => {
				const listener = await WalletConnectClient.init(mockParams);

				listener.detachHandlers();

				expect(mockOff).not.toHaveBeenCalled();
				expect(mockRemoveListener).not.toHaveBeenCalled();
			});

			it('should un-set a listener for the session events', async () => {
				const onSessionProposal = vi.fn();
				const onSessionDelete = vi.fn();
				const onSessionRequest = vi.fn();

				const listener = await WalletConnectClient.init(mockParams);

				listener.attachHandlers({
					onSessionProposal,
					onSessionDelete,
					onSessionRequest
				});

				listener.detachHandlers();

				expect(mockOff).toHaveBeenCalledTimes(3);
				expect(mockOff).toHaveBeenNthCalledWith(1, 'session_proposal', onSessionProposal);
				expect(mockOff).toHaveBeenNthCalledWith(2, 'session_delete', onSessionDelete);
				expect(mockOff).toHaveBeenNthCalledWith(3, 'session_request', onSessionRequest);
			});

			it('should remove a listener for the session events', async () => {
				const onSessionProposal = vi.fn();
				const onSessionDelete = vi.fn();
				const onSessionRequest = vi.fn();

				const listener = await WalletConnectClient.init(mockParams);

				listener.attachHandlers({
					onSessionProposal,
					onSessionDelete,
					onSessionRequest
				});

				listener.detachHandlers();

				expect(mockRemoveListener).toHaveBeenCalledTimes(3);
				expect(mockRemoveListener).toHaveBeenNthCalledWith(
					1,
					'session_proposal',
					onSessionProposal
				);
				expect(mockRemoveListener).toHaveBeenNthCalledWith(2, 'session_delete', onSessionDelete);
				expect(mockRemoveListener).toHaveBeenNthCalledWith(3, 'session_request', onSessionRequest);
			});

			it('should be safe to call multiple times', async () => {
				const onSessionProposal = vi.fn();
				const onSessionDelete = vi.fn();
				const onSessionRequest = vi.fn();

				const listener = await WalletConnectClient.init(mockParams);

				listener.attachHandlers({
					onSessionProposal,
					onSessionDelete,
					onSessionRequest
				});

				listener.detachHandlers();
				listener.detachHandlers();
				listener.detachHandlers();

				expect(mockOff).toHaveBeenCalledTimes(3);
				expect(mockRemoveListener).toHaveBeenCalledTimes(3);
			});
		});

		describe('getActiveSessions', () => {
			it('should return the active sessions from the WalletKit instance', async () => {
				mockGetActiveSessions.mockReturnValue({
					session1: { topic: 'topic1' },
					session2: { topic: 'topic2' }
				});

				const listener = await WalletConnectClient.init(mockParams);

				const sessions = await listener.getActiveSessions();

				expect(sessions).toStrictEqual({
					session1: { topic: 'topic1' },
					session2: { topic: 'topic2' }
				});
			});
		});

		describe('disconnectSession', () => {
			it('should disconnect only the provided topic', async () => {
				mockGetActiveSessions.mockReturnValue({
					session1: { topic: 'topic1' },
					session2: { topic: 'topic2' }
				});

				const listener = await WalletConnectClient.init(mockParams);

				// Clear the disconnect calls triggered by the default cleanSlate teardown on init.
				mockDisconnectSession.mockClear();

				await listener.disconnectSession('topic1');

				expect(mockDisconnectSession).toHaveBeenCalledExactlyOnceWith({
					topic: 'topic1',
					reason: getSdkError('USER_DISCONNECTED')
				});
			});
		});

		describe('sessions saved in the browser', () => {
			const storeName = 'keyvaluestorage';

			const saveSessions = (): Promise<void> =>
				new Promise((resolve, reject) => {
					const request = indexedDB.open(WALLET_CONNECT_IDB_NAME);

					request.onupgradeneeded = () => request.result.createObjectStore(storeName);
					request.onerror = () => reject(request.error);
					request.onsuccess = () => {
						const db = request.result;
						const tx = db.transaction(storeName, 'readwrite');

						tx.objectStore(storeName).put('[{"topic":"topic1"}]', 'wc@2:client:0.3//session');
						tx.onerror = () => reject(tx.error);
						tx.oncomplete = () => {
							db.close();
							resolve();
						};
					};
				});

			const hasSavedSessions = (): Promise<boolean> =>
				new Promise((resolve, reject) => {
					const request = indexedDB.open(WALLET_CONNECT_IDB_NAME);

					request.onerror = () => reject(request.error);
					request.onsuccess = () => {
						const db = request.result;
						const saved = db.objectStoreNames.contains(storeName);

						db.close();
						resolve(saved);
					};
				});

			const deleteSavedSessions = (): Promise<void> =>
				new Promise((resolve) => {
					const request = indexedDB.deleteDatabase(WALLET_CONNECT_IDB_NAME);

					request.onsuccess = () => resolve();
					request.onerror = () => resolve();
				});

			// The WalletKit instance is created once per page load, so each test loads the provider anew.
			const loadProvider = async () => {
				vi.resetModules();

				const { WalletKit } = await import('@reown/walletkit');
				const walletKitInit = vi.spyOn(WalletKit, 'init').mockResolvedValue(walletKitSpy);

				const { WalletConnectClient, disconnectSavedSessions } =
					await import('$lib/providers/wallet-connect.providers');

				return { WalletConnectClient, disconnectSavedSessions, walletKitInit };
			};

			const savedOwner = (): string | null =>
				localStorage.getItem(WALLET_CONNECT_SESSIONS_OWNER_KEY);

			// The browser has one lock manager per origin, shared by all its tabs. Locks in shared mode
			// admit each other, and a request with `ifAvailable` gets `null` instead of waiting.
			const useOriginLocks = () => {
				const held: Lock[] = [];
				const waiting: { lock: Lock; grant: () => void }[] = [];

				const isFree = ({ name, mode }: Lock): boolean =>
					held.every((lock) => lock.name !== name || (mode === 'shared' && lock.mode === 'shared'));

				const grantWaiting = () => {
					const stillWaiting = new Set<string>();

					[...waiting].forEach((request) => {
						if (stillWaiting.has(request.lock.name) || !isFree(request.lock)) {
							stillWaiting.add(request.lock.name);
							return;
						}

						waiting.splice(waiting.indexOf(request), 1);
						held.push(request.lock);
						request.grant();
					});
				};

				Object.defineProperty(navigator, 'locks', {
					configurable: true,
					value: {
						// eslint-disable-next-line local-rules/prefer-object-params -- `navigator.locks.request` signature
						request: async (name: string, ...args: unknown[]) => {
							const callback = args.at(-1) as (lock: Lock | null) => unknown;
							const options: LockOptions = args.length > 1 ? (args[0] as LockOptions) : {};
							const lock: Lock = { name, mode: options.mode ?? 'exclusive' };

							if (waiting.some((request) => request.lock.name === name) || !isFree(lock)) {
								if (options.ifAvailable === true) {
									return await callback(null);
								}

								await new Promise<void>((grant) => waiting.push({ lock, grant }));
							} else {
								held.push(lock);
							}

							try {
								return await callback(lock);
							} finally {
								held.splice(held.indexOf(lock), 1);
								grantWaiting();
							}
						}
					}
				});
			};

			// A started WalletKit keeps its database open, as in a running tab.
			const connections: IDBDatabase[] = [];

			const openDatabase = (): Promise<IDBDatabase> =>
				new Promise((resolve, reject) => {
					const request = indexedDB.open(WALLET_CONNECT_IDB_NAME);

					request.onerror = () => reject(request.error);
					request.onsuccess = () => resolve(request.result);
				});

			const loadTab = async () => {
				const tab = await loadProvider();

				tab.walletKitInit.mockImplementation(async () => {
					connections.push(await openDatabase());

					return walletKitSpy;
				});

				return tab;
			};

			beforeEach(async () => {
				localStorage.clear();

				await deleteSavedSessions();
				await saveSessions();
			});

			afterEach(async () => {
				connections.splice(0).forEach((db) => db.close());

				Reflect.deleteProperty(navigator, 'locks');

				localStorage.clear();

				await deleteSavedSessions();
			});

			it('should record the owner under a key the WalletConnect storage leaves in local storage', () => {
				const key = WALLET_CONNECT_SESSIONS_OWNER_KEY.toLowerCase();

				['wc@', 'wc_', 'walletconnect', 'wallet_connect'].forEach((pattern) =>
					expect(key).not.toContain(pattern)
				);
			});

			it('should keep the sessions saved by the identity that signs in', async () => {
				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, JSON.stringify(mockPrincipalText));

				const { WalletConnectClient, walletKitInit } = await loadProvider();

				await WalletConnectClient.init({ ...mockParams, cleanSlate: false });

				await expect(hasSavedSessions()).resolves.toBeTruthy();

				expect(walletKitInit).toHaveBeenCalledOnce();
				expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText));
			});

			it('should drop the sessions saved by another identity before WalletKit loads them', async () => {
				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, JSON.stringify(mockPrincipalText2));

				const { WalletConnectClient, walletKitInit } = await loadProvider();

				walletKitInit.mockImplementationOnce(async () => {
					await expect(hasSavedSessions()).resolves.toBeFalsy();

					return walletKitSpy;
				});

				await WalletConnectClient.init({ ...mockParams, cleanSlate: false });

				expect(walletKitInit).toHaveBeenCalledOnce();
				expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText));
			});

			it('should drop the sessions saved before an owner was recorded', async () => {
				const { WalletConnectClient, walletKitInit } = await loadProvider();

				await WalletConnectClient.init({ ...mockParams, cleanSlate: false });

				await expect(hasSavedSessions()).resolves.toBeFalsy();

				expect(walletKitInit).toHaveBeenCalledOnce();
				expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText));
			});

			it('should drop the saved sessions and record no owner when no identity is signed in', async () => {
				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, JSON.stringify(mockPrincipalText2));

				const { WalletConnectClient } = await loadProvider();

				await WalletConnectClient.init({
					...mockParams,
					btcPrincipal: undefined,
					cleanSlate: false
				});

				await expect(hasSavedSessions()).resolves.toBeFalsy();

				expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText2));
			});

			it('should not start WalletKit when the sessions of another identity cannot be dropped', async () => {
				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, JSON.stringify(mockPrincipalText2));

				// A connection that stays open (e.g. from another tab) blocks deleting the database.
				const openConnection = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open(WALLET_CONNECT_IDB_NAME);

					request.onerror = () => reject(request.error);
					request.onsuccess = () => resolve(request.result);
				});

				const { WalletConnectClient, walletKitInit } = await loadProvider();

				try {
					await expect(
						WalletConnectClient.init({ ...mockParams, cleanSlate: false })
					).rejects.toThrow();

					expect(walletKitInit).not.toHaveBeenCalled();
					expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText2));
				} finally {
					openConnection.close();
				}
			});

			it('should leave no owner when the new owner cannot be recorded', async () => {
				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, JSON.stringify(mockPrincipalText2));

				const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
					throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
				});

				const { WalletConnectClient, walletKitInit } = await loadProvider();

				try {
					await WalletConnectClient.init({ ...mockParams, cleanSlate: false });
				} finally {
					setItem.mockRestore();
				}

				await expect(hasSavedSessions()).resolves.toBeFalsy();

				expect(walletKitInit).toHaveBeenCalledOnce();
				expect(savedOwner()).toBeNull();
			});

			it('should start WalletKit for one identity only when two tabs start at the same time', async () => {
				useOriginLocks();

				const tabA = await loadTab();
				const tabB = await loadTab();

				const results = await Promise.allSettled([
					tabA.WalletConnectClient.init({ ...mockParams, cleanSlate: false }),
					tabB.WalletConnectClient.init({
						...mockParams,
						btcPrincipal: mockPrincipal2,
						cleanSlate: false
					})
				]);

				expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
			});

			it('should start WalletKit once when a tab starts twice at the same time', async () => {
				useOriginLocks();

				// With no owner recorded, a second start would try to drop the database the first one holds open.
				const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
					throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
				});

				const { WalletConnectClient, walletKitInit } = await loadTab();

				try {
					const results = await Promise.allSettled([
						WalletConnectClient.init({ ...mockParams, cleanSlate: false }),
						WalletConnectClient.init({ ...mockParams, cleanSlate: false })
					]);

					expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
					expect(walletKitInit).toHaveBeenCalledOnce();
				} finally {
					setItem.mockRestore();
				}
			});

			it('should keep the sessions for a new tab of their owner after a tab of another identity tried to start', async () => {
				useOriginLocks();

				localStorage.setItem(WALLET_CONNECT_SESSIONS_OWNER_KEY, JSON.stringify(mockPrincipalText));

				const tabA = await loadTab();

				await tabA.WalletConnectClient.init({ ...mockParams, cleanSlate: false });

				const tabB = await loadTab();

				await expect(
					tabB.WalletConnectClient.init({
						...mockParams,
						btcPrincipal: mockPrincipal2,
						cleanSlate: false
					})
				).rejects.toThrow();

				const secondTabA = await loadTab();

				await secondTabA.WalletConnectClient.init({ ...mockParams, cleanSlate: false });

				// A deletion left queued would run once the tabs of the owner close.
				connections.splice(0).forEach((db) => db.close());

				await expect(hasSavedSessions()).resolves.toBeTruthy();

				expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText));
			});

			describe('disconnectSavedSessions', () => {
				beforeEach(() => {
					mockGetActiveSessions.mockReturnValue({
						topic1: { topic: 'topic1' },
						topic2: { topic: 'topic2' }
					});
				});

				it('should start WalletKit for their owner and end every saved session where WalletKit does not run', async () => {
					localStorage.setItem(
						WALLET_CONNECT_SESSIONS_OWNER_KEY,
						JSON.stringify(mockPrincipalText)
					);

					const { disconnectSavedSessions, walletKitInit } = await loadProvider();

					await disconnectSavedSessions();

					expect(walletKitInit).toHaveBeenCalledOnce();

					await expect(hasSavedSessions()).resolves.toBeTruthy();

					expect(mockDisconnectSession).toHaveBeenCalledTimes(2);

					['topic1', 'topic2'].forEach((topic) =>
						expect(mockDisconnectSession).toHaveBeenCalledWith({
							topic,
							reason: getSdkError('USER_DISCONNECTED')
						})
					);

					expect(savedOwner()).toBe(JSON.stringify(mockPrincipalText));
				});

				it('should end the other saved sessions when one cannot be ended', async () => {
					localStorage.setItem(
						WALLET_CONNECT_SESSIONS_OWNER_KEY,
						JSON.stringify(mockPrincipalText)
					);

					mockDisconnectSession.mockRejectedValueOnce(new Error('Offline'));

					const { disconnectSavedSessions } = await loadProvider();

					await expect(disconnectSavedSessions()).resolves.toBeUndefined();

					expect(mockDisconnectSession).toHaveBeenCalledTimes(2);
				});

				it('should not start WalletKit when no owner of the saved sessions is recorded', async () => {
					const { disconnectSavedSessions, walletKitInit } = await loadProvider();

					await disconnectSavedSessions();

					expect(walletKitInit).not.toHaveBeenCalled();
					expect(mockDisconnectSession).not.toHaveBeenCalled();
				});

				it('should leave the saved sessions to the listener where WalletKit runs', async () => {
					localStorage.setItem(
						WALLET_CONNECT_SESSIONS_OWNER_KEY,
						JSON.stringify(mockPrincipalText)
					);

					const { WalletConnectClient, disconnectSavedSessions, walletKitInit } =
						await loadProvider();

					await WalletConnectClient.init({ ...mockParams, cleanSlate: false });

					await disconnectSavedSessions();

					expect(walletKitInit).toHaveBeenCalledOnce();
					expect(mockDisconnectSession).not.toHaveBeenCalled();
				});
			});
		});

		describe.todo('disconnect', () => {});
	});
});
