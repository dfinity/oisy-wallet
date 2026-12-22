import type {
	ActiveUserTransaction,
	_SERVICE as BackendService,
	BtcBroadcastTransactionResponse,
	BtcGetFeePercentilesResponse,
	BtcGetSpendableUtxosResponse,
	Contact,
	ContactImageEntry,
	ContactsPage,
	CreatePersonalNoteShareRequest,
	CreateTipRequest,
	CustomToken,
	DeletePersonalNoteRequest,
	ExchangeRate,
	FrontendApiKeys,
	GetActiveUserTransactionsResponse,
	GetAllowedCyclesResponse,
	MyTip,
	PersonalNoteEntry,
	PersonalNoteShareContent,
	PublicTip,
	SetTipSecretRequest,
	SignOnramperWidgetUrlV2Request,
	SignOnramperWidgetUrlV2Response,
	TipClaim,
	TipClaimRequest,
	TipDetails,
	TokenId,
	UserProfile
} from '$declarations/backend/backend.did';
import { idlFactory as idlCertifiedFactoryBackend } from '$declarations/backend/backend.factory.certified.did';
import { idlFactory as idlFactoryBackend } from '$declarations/backend/backend.factory.did';
import { getAgent } from '$lib/actors/agents.ic';
import {
	mapAllowSigningError,
	mapBtcAddPendingTransactionError,
	mapBtcBroadcastTransactionError,
	mapBtcGetBalanceError,
	mapBtcGetFeePercentilesError,
	mapBtcGetPendingTransactionsError,
	mapBtcGetSpendableUtxosError,
	mapGetAllowedCyclesError,
	mapGetFrontendApiKeysError,
	mapPersonalNotesVetkeyError,
	mapSignOnramperWidgetUrlV2Error
} from '$lib/canisters/backend.errors';
import {
	networkSettingsForNames,
	tolerantIdlCertifiedFactoryBackend,
	tolerantIdlFactoryBackend
} from '$lib/canisters/backend.tolerant.factory';
import { ZERO } from '$lib/constants/app.constants';
import { trackUnmappedNetworkSettingsKey } from '$lib/services/error-analytics.services';
import type {
	AddPendingTransactionOutcome,
	AddUserDismissedNotificationParams,
	AddUserHiddenDappIdParams,
	AllowSigningOutcome,
	AllowSigningParams,
	BtcAddPendingTransactionParams,
	BtcBroadcastTransactionParams,
	BtcGetBalanceParams,
	BtcGetFeePercentilesParams,
	BtcGetPendingTransactionParams,
	BtcGetSpendableUtxosParams,
	CreateActiveUserTransactionParams,
	CreateUserProfileResponse,
	GetEncryptedVetkeyParams,
	GetFrontendApiKeysParams,
	GetPendingTransactionsOutcome,
	GetUserProfileResponse,
	GetUserTransactionsParams,
	GetUserTransactionsResponse,
	SaveProviderAgreements,
	SaveUserAgreements,
	SaveUserNetworksSettings,
	SaveUserTransactionsParams,
	SetUserShowTestnetsParams,
	SignOnramperWidgetUrlV2Params,
	UpdateActiveUserTransactionParams,
	UpdateUserExperimentalFeatureSettings,
	UpdateUserTransactionFilterSettings
} from '$lib/types/api';
import type { CreateCanisterOptions } from '$lib/types/canister';
import { SignupsClosedError } from '$lib/types/errors';
import type { BackendExchangeRate } from '$lib/types/exchange';
import { mapBackendUserAgreements } from '$lib/utils/agreements.utils';
import { mapBackendProviderAgreements } from '$lib/utils/provider-agreements.utils';
import { mapUserExperimentalFeatures } from '$lib/utils/user-experimental-features.utils';
import { mapUserNetworks, resolveNetworkSettingsKeys } from '$lib/utils/user-networks.utils';
import {
	Canister,
	createServices,
	fromNullable,
	isNullish,
	toNullable,
	type QueryParams
} from '@dfinity/utils';
import type { Principal } from '@icp-sdk/core/principal';

/**
 * Resolves the network settings keys of a tolerantly decoded profile back to names, and reports
 * the ones no known name hashes to — a network the backend has and these bindings do not.
 *
 * Only the unresolved entries are dropped. The generated decoder would have dropped the whole
 * `settings` record instead, silently resetting every preference the user ever saved.
 */
const mapTolerantUserProfile = <T extends { Ok: UserProfile } | object>(response: T): T => {
	if (!('Ok' in response)) {
		return response;
	}

	// Defensive: this runs on freshly decoded wire data, where the opt may be absent entirely.
	const [settings] = response.Ok.settings ?? [];

	if (isNullish(settings)) {
		return response;
	}

	const { networks, unresolved } = resolveNetworkSettingsKeys({
		networks: settings.networks.networks,
		names: networkSettingsForNames()
	});

	unresolved.forEach((key) => trackUnmappedNetworkSettingsKey({ key }));

	return {
		...response,
		Ok: {
			...response.Ok,
			settings: [{ ...settings, networks: { ...settings.networks, networks } }]
		}
	};
};

export class BackendCanister extends Canister<BackendService> {
	static async create({
		identity,
		...options
	}: CreateCanisterOptions<BackendService>): Promise<BackendCanister> {
		const agent = await getAgent({ identity });

		const { service, certifiedService, canisterId } = createServices<BackendService>({
			options: {
				...options,
				agent
			},
			idlFactory: idlFactoryBackend,
			certifiedIdlFactory: idlCertifiedFactoryBackend
		});

		// Tolerant companions for methods that return a user profile. `IDL.Unknown` cannot be serialized,
		// so only `get_user_profile` and argument-free `create_user_profile` may use them.
		const { service: tolerantService, certifiedService: tolerantCertifiedService } =
			createServices<BackendService>({
				options: {
					...options,
					agent
				},
				idlFactory: tolerantIdlFactoryBackend,
				certifiedIdlFactory: tolerantIdlCertifiedFactoryBackend
			});

		return new BackendCanister({
			canisterId,
			service,
			certifiedService,
			tolerantService,
			tolerantCertifiedService
		});
	}

	readonly #tolerantService: BackendService;
	readonly #tolerantCertifiedService: BackendService;

	private constructor({
		canisterId,
		service,
		certifiedService,
		tolerantService,
		tolerantCertifiedService
	}: {
		canisterId: Principal;
		service: BackendService;
		certifiedService: BackendService;
		tolerantService: BackendService;
		tolerantCertifiedService: BackendService;
	}) {
		super(canisterId, service, certifiedService);

		this.#tolerantService = tolerantService;
		this.#tolerantCertifiedService = tolerantCertifiedService;
	}

	listCustomTokens = (): Promise<CustomToken[]> => {
		const { list_custom_tokens } = this.caller({ certified: true });

		return list_custom_tokens();
	};

	setManyCustomTokens = ({ tokens }: { tokens: CustomToken[] }): Promise<void> => {
		const { set_many_custom_tokens } = this.caller({ certified: true });

		return set_many_custom_tokens(tokens);
	};

	setCustomToken = ({ token }: { token: CustomToken }): Promise<void> => {
		const { set_custom_token } = this.caller({ certified: true });

		return set_custom_token(token);
	};

	removeCustomToken = ({ token }: { token: CustomToken }): Promise<void> => {
		const { remove_custom_token } = this.caller({ certified: true });

		return remove_custom_token(token);
	};

	createUserProfile = async (): Promise<CreateUserProfileResponse> => {
		// Tolerant like `getUserProfile`: this call is idempotent, so an existing user gets their
		// stored profile back and it lands in the store the same way a read would.
		const { create_user_profile } = this.#tolerantCertifiedService;

		const response = await create_user_profile();

		if ('Err' in response && 'SignupsClosed' in response.Err) {
			throw new SignupsClosedError();
		}

		return mapTolerantUserProfile(response);
	};

	getUserProfile = async ({ certified }: QueryParams): Promise<GetUserProfileResponse> => {
		const { get_user_profile } = certified ? this.#tolerantCertifiedService : this.#tolerantService;

		// Typed as `GetUserProfileResponse`, but the network settings keys are candid hashes until
		// `mapTolerantUserProfile` resolves them back to names.
		const response = await get_user_profile();

		return mapTolerantUserProfile(response);
	};

	newUserSignupsAllowed = ({ certified }: QueryParams): Promise<boolean> => {
		const { new_user_signups_allowed } = this.caller({ certified });

		return new_user_signups_allowed();
	};

	exchangeRateEnabled = ({ certified }: QueryParams): Promise<boolean> => {
		const { exchange_rate_enabled } = this.caller({ certified });

		return exchange_rate_enabled();
	};

	getFrontendApiKeys = async ({
		iiDelegationChain
	}: GetFrontendApiKeysParams): Promise<FrontendApiKeys> => {
		const { get_frontend_api_keys } = this.caller({ certified: true });

		const response = await get_frontend_api_keys({ ii_delegation_chain: iiDelegationChain });

		if ('Ok' in response) {
			return response.Ok;
		}

		throw mapGetFrontendApiKeysError(response.Err);
	};

	btcAddPendingTransaction = async ({
		txId,
		iiDelegationChain,
		...rest
	}: BtcAddPendingTransactionParams): Promise<AddPendingTransactionOutcome> => {
		const { btc_add_pending_transaction } = this.caller({ certified: true });

		const response = await btc_add_pending_transaction({
			txid: txId,
			ii_delegation_chain: iiDelegationChain,
			...rest
		});

		if ('Ok' in response) {
			return { response: true };
		}

		// In case of rate limit reached, we ignore the error and let the user continue (for now).
		// TODO: improve placeholder with significant data, for now we do not use them
		if ('RateLimited' in response.Err) {
			return {
				response: true,
				rateLimitInfo: {
					endpoint: 'btc_add_pending_transaction',
					limiter: 'BTC_ADD_PENDING_TX_RATE_LIMITER'
				}
			};
		}

		throw mapBtcAddPendingTransactionError(response.Err);
	};

	btcBroadcastTransaction = async ({
		iiDelegationChain,
		...rest
	}: BtcBroadcastTransactionParams): Promise<BtcBroadcastTransactionResponse> => {
		const { btc_broadcast_transaction } = this.caller({ certified: true });

		const response = await btc_broadcast_transaction({
			ii_delegation_chain: iiDelegationChain,
			...rest
		});

		if ('Ok' in response) {
			return response.Ok;
		}

		throw mapBtcBroadcastTransactionError(response.Err);
	};

	btcGetPendingTransactions = async ({
		network,
		iiDelegationChain
	}: BtcGetPendingTransactionParams): Promise<GetPendingTransactionsOutcome> => {
		const { btc_get_pending_transactions } = this.caller({ certified: true });

		const response = await btc_get_pending_transactions({
			network,
			ii_delegation_chain: iiDelegationChain
		});

		if ('Ok' in response) {
			const {
				Ok: { transactions }
			} = response;
			return { response: transactions };
		}

		// In case of rate limit reached, we return no transactions with `rateLimitInfo` set. The send
		// flows take that as no answer (`loadBtcPendingSentTransactions`); the balance polling goes on.
		// TODO: improve placeholder with significant data, for now we do not use them
		if ('RateLimited' in response.Err) {
			return {
				response: [],
				rateLimitInfo: {
					endpoint: 'btc_get_pending_transactions',
					limiter: 'BTC_GET_PENDING_TX_RATE_LIMITER'
				}
			};
		}

		throw mapBtcGetPendingTransactionsError(response.Err);
	};

	btcGetSpendableUtxos = async ({
		network,
		iiDelegationChain
	}: BtcGetSpendableUtxosParams): Promise<BtcGetSpendableUtxosResponse> => {
		const { btc_get_spendable_utxos } = this.caller({ certified: true });

		const response = await btc_get_spendable_utxos({
			network,
			ii_delegation_chain: iiDelegationChain
		});

		if ('Ok' in response) {
			return response.Ok;
		}

		// Unlike `btcGetPendingTransactions`, a rate limit throws too: an empty list would read as a
		// wallet with nothing to spend.
		throw mapBtcGetSpendableUtxosError(response.Err);
	};

	btcGetBalance = async ({
		network,
		minConfirmations,
		iiDelegationChain
	}: BtcGetBalanceParams): Promise<bigint> => {
		const { btc_get_balance } = this.caller({ certified: true });

		const response = await btc_get_balance({
			network,
			min_confirmations: toNullable(minConfirmations),
			ii_delegation_chain: iiDelegationChain
		});

		if ('Ok' in response) {
			return response.Ok.balance;
		}

		// A rate limit throws too: a balance that could not be read is not a balance of zero.
		throw mapBtcGetBalanceError(response.Err);
	};

	btcGetCurrentFeePercentiles = async ({
		network
	}: BtcGetFeePercentilesParams): Promise<BtcGetFeePercentilesResponse> => {
		const { btc_get_current_fee_percentiles } = this.caller({ certified: true });

		const response = await btc_get_current_fee_percentiles({
			network
		});

		if ('Ok' in response) {
			const { Ok } = response;
			return Ok;
		}

		throw mapBtcGetFeePercentilesError(response.Err);
	};

	getAllowedCycles = async (): Promise<GetAllowedCyclesResponse> => {
		const { get_allowed_cycles } = this.caller({ certified: true });

		const response = await get_allowed_cycles();

		if ('Ok' in response) {
			const { Ok } = response;
			return Ok;
		}

		throw mapGetAllowedCyclesError(response.Err);
	};

	signOnramperWidgetUrlV2 = async ({
		params,
		networkWallets
	}: SignOnramperWidgetUrlV2Params): Promise<SignOnramperWidgetUrlV2Response> => {
		const { sign_onramper_widget_url_v2 } = this.caller({ certified: true });

		const request: SignOnramperWidgetUrlV2Request = {
			params: Object.entries(params).map(([key, value]) => ({ key, value })),
			network_wallets: networkWallets.map(({ networkId, wallet }) => ({
				key: networkId,
				value: wallet
			}))
		};

		const response = await sign_onramper_widget_url_v2(request);

		if ('Ok' in response) {
			return response.Ok;
		}

		throw mapSignOnramperWidgetUrlV2Error(response.Err);
	};

	allowSigning = async ({
		iiDelegationChain
	}: AllowSigningParams): Promise<AllowSigningOutcome> => {
		const { allow_signing } = this.caller({ certified: true });

		const response = await allow_signing(
			toNullable({
				ii_delegation_chain: iiDelegationChain
			})
		);

		if ('Ok' in response) {
			return { response: response.Ok };
		}

		if ('RateLimited' in response.Err || 'RateLimitedByGuard' in response.Err) {
			return {
				response: {
					status: { Skipped: null },
					allowed_cycles: ZERO
				},
				rateLimitInfo: {
					endpoint: 'allow_signing',
					limiter:
						'RateLimitedByGuard' in response.Err
							? 'ALLOW_SIGNING_GUARD_LIMITER'
							: 'ALLOW_SIGNING_RATE_LIMITER'
				}
			};
		}

		throw mapAllowSigningError(response.Err);
	};

	addUserHiddenDappId = async ({
		dappId,
		currentUserVersion
	}: AddUserHiddenDappIdParams): Promise<void> => {
		const { add_user_hidden_dapp_id } = this.caller({ certified: true });

		await add_user_hidden_dapp_id({
			dapp_id: dappId,
			current_user_version: toNullable(currentUserVersion)
		});
	};

	addUserDismissedNotification = async ({
		notifications,
		currentUserVersion
	}: AddUserDismissedNotificationParams): Promise<void> => {
		const { add_user_dismissed_notification } = this.caller({ certified: true });

		await add_user_dismissed_notification({
			notifications,
			current_user_version: toNullable(currentUserVersion)
		});
	};

	setUserShowTestnets = async ({
		showTestnets,
		currentUserVersion
	}: SetUserShowTestnetsParams): Promise<void> => {
		const { set_user_show_testnets } = this.caller({ certified: true });

		await set_user_show_testnets({
			show_testnets: showTestnets,
			current_user_version: toNullable(currentUserVersion)
		});
	};

	updateUserNetworkSettings = async ({
		networks,
		currentUserVersion
	}: SaveUserNetworksSettings): Promise<void> => {
		const { update_user_network_settings } = this.caller({ certified: true });

		await update_user_network_settings({
			networks: mapUserNetworks(networks),
			current_user_version: toNullable(currentUserVersion)
		});
	};

	updateUserAgreements = async ({
		agreements,
		currentUserVersion
	}: SaveUserAgreements): Promise<void> => {
		const { update_user_agreements } = this.caller({ certified: true });

		const response = await update_user_agreements({
			agreements: mapBackendUserAgreements(agreements),
			current_user_version: toNullable(currentUserVersion)
		});

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	updateProviderAgreements = async ({
		providerAgreements,
		currentUserVersion
	}: SaveProviderAgreements): Promise<void> => {
		const { update_provider_agreements } = this.caller({ certified: true });

		const response = await update_provider_agreements({
			provider_agreements: mapBackendProviderAgreements(providerAgreements),
			current_user_version: toNullable(currentUserVersion)
		});

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	// Contact addresses can become send destinations, so contacts are always read certified.
	getContact = async (id: bigint): Promise<Contact> => {
		const { get_contact } = this.caller({ certified: true });
		const response = await get_contact(id);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	getContactsPage = async (after?: bigint): Promise<ContactsPage> => {
		const { get_contacts_page } = this.caller({ certified: true });
		const response = await get_contacts_page(toNullable(after));

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	getContactImages = async (contactIds: bigint[]): Promise<ContactImageEntry[]> => {
		const { get_contact_images } = this.caller({ certified: true });
		const response = await get_contact_images({ contact_ids: BigUint64Array.from(contactIds) });

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	createContact = async (name: string): Promise<Contact> => {
		const { create_contact } = this.caller({ certified: true });
		const response = await create_contact({ name, image: [] });

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	deleteContact = async (id: bigint): Promise<bigint> => {
		const { delete_contact } = this.caller({ certified: true });
		const response = await delete_contact(id);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	updateContact = async (contact: Contact): Promise<Contact> => {
		const { update_contact } = this.caller({ certified: true });
		const response = await update_contact(contact);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	updateUserExperimentalFeatureSettings = async ({
		experimentalFeatures,
		currentUserVersion
	}: UpdateUserExperimentalFeatureSettings): Promise<void> => {
		const { update_user_experimental_feature_settings } = this.caller({ certified: true });

		await update_user_experimental_feature_settings({
			experimental_features: mapUserExperimentalFeatures(experimentalFeatures),
			current_user_version: toNullable(currentUserVersion)
		});
	};

	updateUserTransactionFilterSettings = async ({
		hideMicroTransactions,
		currentUserVersion
	}: UpdateUserTransactionFilterSettings): Promise<void> => {
		const { update_user_transaction_filter_settings } = this.caller({ certified: true });

		await update_user_transaction_filter_settings({
			filter: { hide_micro_transactions: hideMicroTransactions },
			current_user_version: toNullable(currentUserVersion)
		});
	};

	private mapExchangeRate = (rate: ExchangeRate | undefined): BackendExchangeRate | undefined => {
		if (isNullish(rate)) {
			return;
		}

		return {
			usd: {
				price: fromNullable(rate.usd.price),
				price24hChangePct: fromNullable(rate.usd.price_24h_change_pct),
				marketCap: fromNullable(rate.usd.market_cap),
				timestampNs: rate.usd.timestamp_ns
			}
		};
	};

	getExchangeRate = async ({
		token_id,
		certified
	}: { token_id: TokenId } & QueryParams): Promise<BackendExchangeRate | undefined> => {
		const { get_exchange_rate } = this.caller({ certified });

		const response = await get_exchange_rate(token_id);

		return this.mapExchangeRate(fromNullable(response));
	};

	getExchangeRates = async (): Promise<Array<[TokenId, BackendExchangeRate | undefined]>> => {
		// `get_exchange_rates` is an update on the backend (mutates token_activity, may issue
		// HTTP outcalls), so it always goes through the certified service.
		const { get_exchange_rates } = this.caller({ certified: true });

		const results = await get_exchange_rates();

		return results.map(([id, rate]) => [id, this.mapExchangeRate(fromNullable(rate))]);
	};

	getUserTransactions = async ({
		tokenId,
		start,
		maxResults
	}: GetUserTransactionsParams): Promise<GetUserTransactionsResponse> => {
		// The stored history decides which addresses count as used before on the send review, so it is
		// always read certified.
		const { get_user_transactions } = this.caller({ certified: true });

		const response = await get_user_transactions({
			token_id: tokenId,
			start: toNullable(start),
			max_results: maxResults
		});

		if ('Ok' in response) {
			const { transactions, newest_block_index, oldest_block_index, total_stored, next_start } =
				response.Ok;

			return {
				transactions,
				newestBlockIndex: fromNullable(newest_block_index),
				oldestBlockIndex: fromNullable(oldest_block_index),
				totalStored: total_stored,
				nextStart: fromNullable(next_start)
			};
		}

		throw response.Err;
	};

	saveUserTransactions = async ({
		tokenId,
		transactions
	}: SaveUserTransactionsParams): Promise<void> => {
		const { save_user_transactions } = this.caller({ certified: true });

		const response = await save_user_transactions({
			token_id: tokenId,
			transactions
		});

		if ('Ok' in response) {
			return;
		}

		throw response.Err;
	};

	createActiveUserTransaction = async ({
		id,
		data,
		progressStep,
		externalRefs
	}: CreateActiveUserTransactionParams): Promise<ActiveUserTransaction> => {
		const { create_active_user_transaction } = this.caller({ certified: true });

		const response = await create_active_user_transaction({
			id,
			data,
			progress_step: toNullable(progressStep),
			external_refs: externalRefs
		});

		if ('Ok' in response) {
			return response.Ok;
		}

		throw response.Err;
	};

	updateActiveUserTransaction = async ({
		id,
		status,
		progressStep,
		externalRefs,
		error
	}: UpdateActiveUserTransactionParams): Promise<ActiveUserTransaction> => {
		const { update_active_user_transaction } = this.caller({ certified: true });

		const response = await update_active_user_transaction({
			id,
			status: toNullable(status),
			progress_step: toNullable(progressStep),
			external_refs: toNullable(externalRefs),
			error: toNullable(error)
		});

		if ('Ok' in response) {
			return response.Ok;
		}

		throw response.Err;
	};

	deleteActiveUserTransaction = async (id: string): Promise<void> => {
		const { delete_active_user_transaction } = this.caller({ certified: true });

		const response = await delete_active_user_transaction(id);

		if ('Ok' in response) {
			return;
		}

		throw response.Err;
	};

	getActiveUserTransactions = async ({
		certified = false
	}: QueryParams = {}): Promise<GetActiveUserTransactionsResponse> => {
		const { get_active_user_transactions } = this.caller({ certified });

		const response = await get_active_user_transactions();

		if ('Ok' in response) {
			return response.Ok;
		}

		throw response.Err;
	};

	markActiveUserTransactionsSeen = async (upToNs: bigint): Promise<bigint> => {
		const { mark_active_user_transactions_seen } = this.caller({ certified: true });

		const response = await mark_active_user_transactions_seen(upToNs);

		if ('Ok' in response) {
			return response.Ok;
		}

		throw response.Err;
	};

	setPersonalNote = async (request: PersonalNoteEntry): Promise<void> => {
		const { set_personal_note } = this.caller({ certified: true });
		const response = await set_personal_note(request);

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	deletePersonalNote = async (request: DeletePersonalNoteRequest): Promise<void> => {
		const { delete_personal_note } = this.caller({ certified: true });
		const response = await delete_personal_note(request);

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	getPersonalNotes = async (): Promise<PersonalNoteEntry[]> => {
		const { get_personal_notes } = this.caller({ certified: false });
		const response = await get_personal_notes();

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	getPersonalNotesCount = async (): Promise<bigint> => {
		const { get_personal_notes_count } = this.caller({ certified: false });
		const response = await get_personal_notes_count();

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	getPersonalNotesEncryptedVetkey = async ({
		transportPublicKey,
		iiDelegationChain
	}: GetEncryptedVetkeyParams): Promise<Uint8Array | number[]> => {
		const { get_personal_notes_encrypted_vetkey } = this.caller({ certified: true });
		const response = await get_personal_notes_encrypted_vetkey(
			transportPublicKey,
			iiDelegationChain
		);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw mapPersonalNotesVetkeyError(response.Err);
	};

	getPersonalNotesVetkeyPublicKey = async (): Promise<Uint8Array | number[]> => {
		const { get_personal_notes_vetkey_public_key } = this.caller({ certified: true });
		const response = await get_personal_notes_vetkey_public_key();

		if ('Ok' in response) {
			return response.Ok;
		}
		throw mapPersonalNotesVetkeyError(response.Err);
	};

	// Tips. The canister holds no tokens for these: `createTip` only records a
	// reservation the caller has already made on the ledger, and `claimTip` spends
	// it. See `src/backend/src/tips`.

	createTip = async (request: CreateTipRequest): Promise<void> => {
		const { create_tip } = this.caller({ certified: true });
		const response = await create_tip(request);

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	// Anonymous-callable, like `getPersonalNoteShare`: the recipient of a tip link
	// has no OISY identity yet, which is the entire point of the feature.
	//
	// Certified when the answer decides what a claim sends: whether a tip takes a
	// signature or its code.
	getTip = async ({ tipId, certified }: { tipId: string } & QueryParams): Promise<PublicTip> => {
		const { get_tip } = this.caller({ certified });
		const response = await get_tip(tipId);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	// Needs the claim code, so the sender's message is visible only to someone
	// holding the full link — never in the anonymous preview.
	getTipDetails = async (request: TipClaimRequest): Promise<TipDetails> => {
		const { get_tip_details } = this.caller({ certified: false });
		const response = await get_tip_details(request);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	claimTip = async (request: TipClaimRequest): Promise<TipClaim> => {
		const { claim_tip } = this.caller({ certified: true });
		const response = await claim_tip(request);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	cancelTip = async (tipId: string): Promise<void> => {
		const { cancel_tip } = this.caller({ certified: true });
		const response = await cancel_tip(tipId);

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	getMyTips = async (): Promise<MyTip[]> => {
		const { get_my_tips } = this.caller({ certified: false });
		const response = await get_my_tips();

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	setTipSecret = async (request: SetTipSecretRequest): Promise<void> => {
		const { set_tip_secret } = this.caller({ certified: true });
		const response = await set_tip_secret(request);

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	// Certified: this is the sender's own ciphertext and the whole point of
	// storing it is that they can trust what comes back.
	getTipSecret = async (tipId: string): Promise<Uint8Array | number[] | undefined> => {
		const { get_tip_secret } = this.caller({ certified: true });
		const response = await get_tip_secret(tipId);

		if ('Ok' in response) {
			return fromNullable(response.Ok);
		}
		throw response.Err;
	};

	getTipEncryptedVetkey = async ({
		transportPublicKey,
		iiDelegationChain
	}: GetEncryptedVetkeyParams): Promise<Uint8Array | number[]> => {
		const { get_tip_encrypted_vetkey } = this.caller({ certified: true });
		const response = await get_tip_encrypted_vetkey(transportPublicKey, iiDelegationChain);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	getTipVetkeyPublicKey = async (): Promise<Uint8Array | number[]> => {
		const { get_tip_vetkey_public_key } = this.caller({ certified: true });
		const response = await get_tip_vetkey_public_key();

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	createPersonalNoteShare = async (request: CreatePersonalNoteShareRequest): Promise<void> => {
		const { create_personal_note_share } = this.caller({ certified: true });
		const response = await create_personal_note_share(request);

		if ('Ok' in response) {
			return;
		}
		throw response.Err;
	};

	// Anonymous-callable read endpoint (the share recipient has no identity), so
	// it runs as a non-certified query like the other note reads.
	getPersonalNoteShare = async (token: string): Promise<PersonalNoteShareContent> => {
		const { get_personal_note_share } = this.caller({ certified: false });
		const response = await get_personal_note_share(token);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	consumePersonalNoteShare = async (token: string): Promise<PersonalNoteShareContent> => {
		const { consume_personal_note_share } = this.caller({ certified: true });
		const response = await consume_personal_note_share(token);

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};

	getPersonalNoteSharesCount = async (): Promise<bigint> => {
		const { get_personal_note_shares_count } = this.caller({ certified: false });
		const response = await get_personal_note_shares_count();

		if ('Ok' in response) {
			return response.Ok;
		}
		throw response.Err;
	};
}
