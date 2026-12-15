import {
	SESSION_REQUEST_BTC_ADDRESSES_CHANGED,
	SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES,
	SESSION_REQUEST_BTC_SIGN_MESSAGE,
	SESSION_REQUEST_BTC_SIGN_PSBT
} from '$btc/constants/wallet-connect.constants';
import type { OptionBtcAddress } from '$btc/types/address';
import type { WalletConnectBtcAccountAddresses } from '$btc/types/wallet-connect';
import { buildBtcAccountAddresses } from '$btc/utils/wallet-connect.utils';
import { BIP122_MAINNET_CHAINS_KEYS } from '$env/bip122-chains.env';
import {
	CAIP10_DEVNET_CHAINS_KEYS,
	CAIP10_MAINNET_CHAINS_KEYS,
	LEGACY_SOLANA_DEVNET_NAMESPACE,
	LEGACY_SOLANA_MAINNET_NAMESPACE
} from '$env/caip10-chains.env';
import { EIP155_CHAINS_KEYS } from '$env/eip155-chains.env';
import { BTC_MAINNET_NETWORK_ID } from '$env/networks/networks.btc.env';
import { SOLANA_DEVNET_NETWORK, SOLANA_MAINNET_NETWORK } from '$env/networks/networks.sol.env';
import {
	SESSION_REQUEST_ETH_SEND_TRANSACTION,
	SESSION_REQUEST_ETH_SIGN,
	SESSION_REQUEST_ETH_SIGN_LEGACY,
	SESSION_REQUEST_ETH_SIGN_V4,
	SESSION_REQUEST_PERSONAL_SIGN
} from '$eth/constants/wallet-connect.constants';
import type { OptionEthAddress } from '$eth/types/address';
import { deleteIdbDatabase } from '$lib/api/idb.api';
import {
	WALLET_CONNECT_IDB_NAME,
	WALLET_CONNECT_METADATA,
	WALLET_CONNECT_SESSIONS_IN_USE_LOCK,
	WALLET_CONNECT_SESSIONS_LOCK,
	WALLET_CONNECT_SESSIONS_OWNER_KEY
} from '$lib/constants/wallet-connect.constants';
import {
	WalletConnectListener,
	type WalletConnectApproveRequestMessage
} from '$lib/types/wallet-connect';
import { del as delStorage, get as getStorage, set as setStorage } from '$lib/utils/storage.utils';
import {
	SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
	SESSION_REQUEST_SOL_SIGN_MESSAGE,
	SESSION_REQUEST_SOL_SIGN_TRANSACTION
} from '$sol/constants/wallet-connect.constants';
import type { OptionSolAddress } from '$sol/types/address';
import { isNullish, nonNullish } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import { WalletKit, type WalletKitTypes } from '@reown/walletkit';
import { Core } from '@walletconnect/core';
import {
	formatJsonRpcResult,
	type ErrorResponse,
	type JsonRpcResponse
} from '@walletconnect/jsonrpc-utils';
import type { SessionTypes } from '@walletconnect/types';
import { buildApprovedNamespaces, getSdkError } from '@walletconnect/utils';

const PROJECT_ID = import.meta.env.VITE_WALLET_CONNECT_PROJECT_ID;

let globalWalletKit: Awaited<ReturnType<typeof WalletKit.init>> | undefined;

// IndexedDB does not cancel a deletion that an open connection blocks: later opens wait behind it, and
// it runs once that connection closes, even if the sessions belong to the signed-in identity by then.
// So the sessions are deleted only while no tab uses them; otherwise this throws.
const deleteSessionsUnlessInUse = async () => {
	if (isNullish(navigator.locks)) {
		await deleteIdbDatabase(WALLET_CONNECT_IDB_NAME);
		return;
	}

	await navigator.locks.request(
		WALLET_CONNECT_SESSIONS_IN_USE_LOCK,
		{ ifAvailable: true },
		async (lock) => {
			if (isNullish(lock)) {
				throw new Error('The saved WalletConnect sessions are in use in another tab.');
			}

			await deleteIdbDatabase(WALLET_CONNECT_IDB_NAME);
		}
	);
};

// WalletKit keeps the database of the saved sessions open, so a tab marks them in use until it closes.
const markSessionsInUse = async () => {
	if (isNullish(navigator.locks)) {
		return;
	}

	await new Promise<void>((resolve, reject) => {
		navigator.locks
			.request(WALLET_CONNECT_SESSIONS_IN_USE_LOCK, { mode: 'shared' }, () => {
				resolve();

				// Never settles, so the lock is released only when the tab closes.
				return new Promise<never>(() => {});
			})
			.catch(reject);
	});
};

// The sessions WalletKit saves in the browser belong to the identity that approved them. When
// another identity (or none) is signed in, they are dropped before WalletKit loads them, so a dApp
// connected by one identity never reaches another one. If they cannot be dropped, this throws and
// WalletKit is not started. Sessions saved before the owner was recorded have none and are dropped.
const dropSessionsOfOtherIdentity = async (principal: Principal | undefined) => {
	const owner = principal?.toText();

	if (
		nonNullish(owner) &&
		getStorage<string>({ key: WALLET_CONNECT_SESSIONS_OWNER_KEY }) === owner
	) {
		return;
	}

	await deleteSessionsUnlessInUse();

	if (nonNullish(owner)) {
		// `setStorage` swallows write errors, so the previous owner is removed first: a failed write
		// leaves no owner, and the sessions are dropped again on the next start.
		delStorage({ key: WALLET_CONNECT_SESSIONS_OWNER_KEY });
		setStorage({ key: WALLET_CONNECT_SESSIONS_OWNER_KEY, value: owner });
	}
};

const startWalletKit = async (principal: Principal | undefined) => {
	await dropSessionsOfOtherIdentity(principal);
	await markSessionsInUse();

	return await WalletKit.init({
		core: new Core({
			projectId: PROJECT_ID
		}),
		metadata: WALLET_CONNECT_METADATA
	});
};

// During the initialisation of the WalletConnect object,
// there are sometimes issues with retained values from the requestors.
// For example, if we initialise it once to try and reconnect and then re-initialise it when really connecting,
// some DEXes will see it fail (for example, https://magiceden.io/).
const getWalletKit = async ({ principal }: { principal: Principal | undefined }) => {
	if (isNullish(globalWalletKit)) {
		// Tabs share WalletKit's database, so the owner check and the start of WalletKit run under one
		// origin-wide lock: a second tab starts only once the first holds the database open, so a tab of
		// another identity cannot delete it and does not start. Browsers without Web Locks start unguarded.
		globalWalletKit = isNullish(navigator.locks)
			? await startWalletKit(principal)
			: await navigator.locks.request(WALLET_CONNECT_SESSIONS_LOCK, async () => {
					if (isNullish(globalWalletKit)) {
						globalWalletKit = await startWalletKit(principal);
					}

					return globalWalletKit;
				});
	}

	return globalWalletKit;
};

// Signing out asks the dApps of the saved sessions to disconnect. Where WalletKit runs in the page, its
// listener does it. Where it does not, as on the lock page, WalletKit is started for the owner of the
// saved sessions only to end them.
export const disconnectSavedSessions = async () => {
	if (nonNullish(globalWalletKit)) {
		return;
	}

	const owner = getStorage<string>({ key: WALLET_CONNECT_SESSIONS_OWNER_KEY });

	if (isNullish(owner)) {
		return;
	}

	const walletKit = await getWalletKit({ principal: Principal.fromText(owner) });

	await Promise.allSettled(
		Object.values(walletKit.getActiveSessions()).map(({ topic }) =>
			walletKit.disconnectSession({ topic, reason: getSdkError('USER_DISCONNECTED') })
		)
	);
};

export class WalletConnectClient extends WalletConnectListener {
	#walletKit: Awaited<ReturnType<typeof WalletKit.init>>;
	readonly #ethAddress: OptionEthAddress;
	readonly #solAddressMainnet: OptionSolAddress;
	readonly #solAddressDevnet: OptionSolAddress;
	readonly #btcAddressMainnet: OptionBtcAddress;
	// Caller principal from the current auth identity, used to derive the BTC public key advertised
	// in the `bip122` session properties on approval. Nullish when there is no identity (e.g. not
	// signed in) — independent of whether a BTC address has been loaded.
	readonly #btcPrincipal: Principal | undefined;

	#onSessionProposalCallback: ((proposal: WalletKitTypes.SessionProposal) => void) | null = null;
	#onSessionDeleteCallback: (() => void) | null = null;
	#onSessionRequestCallback: ((request: WalletKitTypes.SessionRequest) => Promise<void>) | null =
		null;

	private constructor({
		walletKit,
		ethAddress,
		solAddressMainnet,
		solAddressDevnet,
		btcAddressMainnet,
		btcPrincipal
	}: {
		walletKit: Awaited<ReturnType<typeof WalletKit.init>>;
		ethAddress: OptionEthAddress;
		solAddressMainnet: OptionSolAddress;
		solAddressDevnet: OptionSolAddress;
		btcAddressMainnet: OptionBtcAddress;
		// Accepted for a uniform `init` payload but intentionally not stored: only the BTC mainnet
		// address is advertised over WalletConnect (see the TODO(security) above approveSession).
		btcAddressTestnet: OptionBtcAddress;
		btcAddressRegtest: OptionBtcAddress;
		btcPrincipal: Principal | undefined;
	}) {
		super();

		this.#walletKit = walletKit;
		this.#ethAddress = ethAddress;
		this.#solAddressMainnet = solAddressMainnet;
		this.#solAddressDevnet = solAddressDevnet;
		this.#btcAddressMainnet = btcAddressMainnet;
		this.#btcPrincipal = btcPrincipal;
	}

	static init = async ({
		cleanSlate = true,
		...rest
	}: {
		ethAddress: OptionEthAddress;
		solAddressMainnet: OptionSolAddress;
		solAddressDevnet: OptionSolAddress;
		btcAddressMainnet: OptionBtcAddress;
		btcAddressTestnet: OptionBtcAddress;
		btcAddressRegtest: OptionBtcAddress;
		btcPrincipal: Principal | undefined;
		cleanSlate?: boolean;
	}): Promise<WalletConnectClient> => {
		const clearLocalStorage = () => {
			const keys = Object.keys(localStorage).filter((key) => key.startsWith('wc@'));
			keys.forEach((key) => localStorage.removeItem(key));
		};

		// During testing, we frequently encountered session approval failures with Uniswap due to the following reason:
		// Unexpected error while communicating with WalletConnect. / No matching key. pairing: 12345c...
		// The issue appears to be linked to incorrect cached information used by the WalletConnect library.
		// To address this, we clear the local storage of any WalletConnect keys to ensure the proper instantiation of a new Web3Wallet object.
		clearLocalStorage();

		const walletKit = await getWalletKit({ principal: rest.btcPrincipal });

		const client = new WalletConnectClient({
			walletKit,
			...rest
		});

		if (cleanSlate) {
			// Some previous sessions might have not been properly closed, so we disconnect those to have a clean state.
			await client.#disconnectActiveSessions();
		}

		return client;
	};

	#disconnectActiveSessions = async () => {
		const disconnectExistingSessions = async ([_key, session]: [string, { topic: string }]) => {
			const { topic } = session;

			await this.#walletKit.disconnectSession({
				topic,
				reason: getSdkError('USER_DISCONNECTED')
			});
		};

		const promises = Object.entries(this.#walletKit.getActiveSessions()).map(
			disconnectExistingSessions
		);
		await Promise.all(promises);
	};

	#sessionProposal = (callback: (proposal: WalletKitTypes.SessionProposal) => void) => {
		this.#walletKit.on('session_proposal', callback);
	};

	#sessionDelete = (callback: () => void) => {
		this.#walletKit.on('session_delete', callback);
	};

	#sessionRequest = (callback: (request: WalletKitTypes.SessionRequest) => Promise<void>) => {
		this.#walletKit.on('session_request', callback);
	};

	#offSessionProposal = (callback: (proposal: WalletKitTypes.SessionProposal) => void) => {
		this.#walletKit.off('session_proposal', callback);
		this.#walletKit.removeListener('session_proposal', callback);
	};

	#offSessionDelete = (callback: () => void) => {
		this.#walletKit.off('session_delete', callback);
		this.#walletKit.removeListener('session_delete', callback);
	};

	#offSessionRequest = (callback: (request: WalletKitTypes.SessionRequest) => Promise<void>) => {
		this.#walletKit.off('session_request', callback);
		this.#walletKit.removeListener('session_request', callback);
	};

	attachHandlers = ({
		onSessionProposal,
		onSessionDelete,
		onSessionRequest
	}: {
		onSessionProposal: (proposal: WalletKitTypes.SessionProposal) => void;
		onSessionDelete: () => void;
		onSessionRequest: (request: WalletKitTypes.SessionRequest) => Promise<void>;
	}): void => {
		this.detachHandlers();

		this.#sessionProposal(onSessionProposal);
		this.#sessionDelete(onSessionDelete);
		this.#sessionRequest(onSessionRequest);

		this.#onSessionProposalCallback = onSessionProposal;
		this.#onSessionDeleteCallback = onSessionDelete;
		this.#onSessionRequestCallback = onSessionRequest;
	};

	detachHandlers = (): void => {
		if (nonNullish(this.#onSessionProposalCallback)) {
			this.#offSessionProposal(this.#onSessionProposalCallback);
			this.#onSessionProposalCallback = null;
		}

		if (nonNullish(this.#onSessionDeleteCallback)) {
			this.#offSessionDelete(this.#onSessionDeleteCallback);
			this.#onSessionDeleteCallback = null;
		}

		if (nonNullish(this.#onSessionRequestCallback)) {
			this.#offSessionRequest(this.#onSessionRequestCallback);
			this.#onSessionRequestCallback = null;
		}
	};

	pair = (uri: string) => this.#walletKit.core.pairing.pair({ uri });

	// Build the loaded BTC mainnet account address (with public key + derivation path). Returns an
	// empty list when no BTC mainnet address or no principal is available.
	#btcAccountAddresses = (): WalletConnectBtcAccountAddresses => {
		if (isNullish(this.#btcPrincipal)) {
			return [];
		}

		// Mainnet-only: advertising testnet/regtest addresses here (via the bip122_getAccountAddresses
		// session property and the bip122_addressesChanged event) would contradict the mainnet-only
		// WalletConnect bip122 namespace. See the TODO(security) above approveSession.
		return buildBtcAccountAddresses({
			address: this.#btcAddressMainnet,
			principal: this.#btcPrincipal,
			networkId: BTC_MAINNET_NETWORK_ID
		});
	};

	approvedNamespaces = ({ params }: WalletKitTypes.SessionProposal): SessionTypes.Namespaces =>
		buildApprovedNamespaces({
			proposal: params,
			supportedNamespaces: {
				...(nonNullish(this.#ethAddress)
					? {
							eip155: {
								chains: EIP155_CHAINS_KEYS,
								methods: [
									SESSION_REQUEST_ETH_SEND_TRANSACTION,
									SESSION_REQUEST_ETH_SIGN,
									SESSION_REQUEST_PERSONAL_SIGN,
									SESSION_REQUEST_ETH_SIGN_V4,
									SESSION_REQUEST_ETH_SIGN_LEGACY
								],
								events: ['accountsChanged', 'chainChanged'],
								accounts: EIP155_CHAINS_KEYS.map((chain) => `${chain}:${this.#ethAddress}`)
							}
						}
					: {}),
				...(nonNullish(this.#solAddressMainnet) || nonNullish(this.#solAddressDevnet)
					? {
							solana: {
								chains: [
									...(nonNullish(this.#solAddressMainnet) ? CAIP10_MAINNET_CHAINS_KEYS : []),
									...(nonNullish(this.#solAddressDevnet) ? CAIP10_DEVNET_CHAINS_KEYS : [])
								],
								methods: [
									SESSION_REQUEST_SOL_SIGN_TRANSACTION,
									SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
									SESSION_REQUEST_SOL_SIGN_MESSAGE
								],
								events: ['accountsChanged', 'chainChanged'],
								accounts: [
									...(nonNullish(this.#solAddressMainnet)
										? [
												`solana:${SOLANA_MAINNET_NETWORK.chainId}:${this.#solAddressMainnet}`,
												`${LEGACY_SOLANA_MAINNET_NAMESPACE}:${this.#solAddressMainnet}`
											]
										: []),
									...(nonNullish(this.#solAddressDevnet)
										? [
												`solana:${SOLANA_DEVNET_NETWORK.chainId}:${this.#solAddressDevnet}`,
												`${LEGACY_SOLANA_DEVNET_NAMESPACE}:${this.#solAddressDevnet}`
											]
										: [])
								]
							}
						}
					: {}),
				// TODO(security): temporary workaround — only advertise BTC mainnet over WalletConnect.
				// OISY derives a single ECDSA key for all BTC networks, so a signature obtained on a
				// testnet/regtest request is valid to spend the same key's mainnet UTXOs (identical P2WPKH
				// script + network-agnostic BIP-143 sighash). Re-enable non-mainnet chains only once BTC
				// keys are network-segregated. NOTE: this is hygiene, NOT the load-bearing guard — incoming
				// session_request chainIds are not validated against the approved namespace, so non-mainnet
				// rejection must ALSO be enforced at the signing path (signPsbt service). That guard is a
				// companion change and is required for this workaround to be effective.
				...(nonNullish(this.#btcAddressMainnet)
					? {
							bip122: {
								chains: [
									...(nonNullish(this.#btcAddressMainnet) ? BIP122_MAINNET_CHAINS_KEYS : [])
								],
								methods: [
									SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES,
									SESSION_REQUEST_BTC_SIGN_MESSAGE,
									SESSION_REQUEST_BTC_SIGN_PSBT
								],
								events: [SESSION_REQUEST_BTC_ADDRESSES_CHANGED],
								accounts: [
									...(nonNullish(this.#btcAddressMainnet)
										? BIP122_MAINNET_CHAINS_KEYS.map(
												(chain) => `${chain}:${this.#btcAddressMainnet}`
											)
										: [])
								]
							}
						}
					: {})
			}
		});

	approveSession = async (proposal: WalletKitTypes.SessionProposal) => {
		const namespaces = this.approvedNamespaces(proposal);

		const btcAccountAddresses = this.#btcAccountAddresses();

		await this.#walletKit.approveSession({
			id: proposal.id,
			namespaces,
			// Per the Reown bitcoin spec, expose the account addresses as a session property so dApps
			// can consume them without a `getAccountAddresses` round-trip. Only a session granted the
			// `bip122` namespace gets them: the connection review lists the granted networks only, so a
			// dApp approved for other networks must not receive the Bitcoin account.
			...(nonNullish(namespaces.bip122) && btcAccountAddresses.length > 0
				? {
						sessionProperties: {
							bip122_getAccountAddresses: JSON.stringify(btcAccountAddresses)
						}
					}
				: {})
		});

		await this.#emitInitialBtcAddresses(btcAccountAddresses);
	};

	// Emit the `bip122_addressesChanged` event so dApps listening for it receive the address set.
	// This iterates ALL currently active sessions, so it re-emits the set on every session approval,
	// not only on the first connection. That is intentional and harmless: OISY advertises a static
	// first-external address, so re-emitting the same set to already-connected sessions is idempotent.
	#emitInitialBtcAddresses = async (btcAccountAddresses: WalletConnectBtcAccountAddresses) => {
		if (btcAccountAddresses.length === 0) {
			return;
		}

		const sessions = Object.values(this.#walletKit.getActiveSessions());

		await Promise.all(
			sessions.flatMap((session) => {
				// Only emit to sessions whose approved bip122 namespace actually subscribed to the event.
				// `buildApprovedNamespaces` intersects the events we offer with the ones the dApp requested,
				// so a dApp that never lists `bip122_addressesChanged` ends up with an empty event set and
				// the SDK's `isValidEmit` rejects the emit — which would otherwise surface as a spurious
				// "Unexpected error" toast on an otherwise successful connection.
				if (
					!(session.namespaces.bip122?.events ?? []).includes(SESSION_REQUEST_BTC_ADDRESSES_CHANGED)
				) {
					return [];
				}

				return (session.namespaces.bip122?.chains ?? []).map((chainId) =>
					this.#walletKit.emitSessionEvent({
						topic: session.topic,
						chainId,
						event: {
							name: SESSION_REQUEST_BTC_ADDRESSES_CHANGED,
							data: btcAccountAddresses
						}
					})
				);
			})
		);
	};

	rejectSession = async (proposal: WalletKitTypes.SessionProposal) => {
		const { id } = proposal;

		await this.#walletKit.rejectSession({
			id,
			reason: getSdkError('USER_REJECTED_METHODS')
		});
	};

	#respond = async ({ topic, response }: { topic: string; response: JsonRpcResponse }) =>
		await this.#walletKit.respondSessionRequest({ topic, response });

	rejectRequest = async ({
		id,
		topic,
		error
	}: {
		id: number;
		topic: string;
		error: ErrorResponse;
	}) =>
		await this.#respond({
			topic,
			response: {
				id,
				jsonrpc: '2.0',
				error
			}
		});

	approveRequest = async ({
		id,
		topic,
		message
	}: {
		id: number;
		topic: string;
		message: WalletConnectApproveRequestMessage;
	}) =>
		await this.#respond({
			topic,
			response: formatJsonRpcResult(id, message)
		});

	getActiveSessions = (): Record<string, SessionTypes.Struct> =>
		this.#walletKit.getActiveSessions();

	// Disconnect a single session by topic. Unlike `disconnect`, this leaves other active sessions
	// and all pairings untouched, so the remaining connected dApps keep working.
	disconnectSession = async (topic: string): Promise<void> => {
		await this.#walletKit.disconnectSession({
			topic,
			reason: getSdkError('USER_DISCONNECTED')
		});
	};

	disconnect = async () => {
		const disconnectPairings = async () => {
			const pairings = this.#walletKit.engine.signClient.core.pairing.pairings.values;

			for (const pairing of pairings) {
				const { topic } = pairing;

				await this.#walletKit.disconnectSession({
					topic,
					reason: getSdkError('USER_DISCONNECTED')
				});
			}
		};

		await this.#disconnectActiveSessions();

		// Clean-up in case other pairings are still open.
		await disconnectPairings();
	};
}
