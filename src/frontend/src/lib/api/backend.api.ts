import type {
	ActiveUserTransaction,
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
	FrontendApiKeys,
	GetActiveUserTransactionsResponse,
	GetAllowedCyclesResponse,
	MyTip,
	PersonalNoteEntry,
	PersonalNoteShareContent,
	PublicTip,
	SetTipSecretRequest,
	SignOnramperWidgetUrlV2Response,
	TipClaim,
	TipClaimRequest,
	TipDetails,
	TokenId
} from '$declarations/backend/backend.did';
import { CanisterApi } from '$lib/api/canister.api';
import { BackendCanister } from '$lib/canisters/backend.canister';
import { BACKEND_CANISTER_ID } from '$lib/constants/app.constants';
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
	CreateContactParams,
	CreateUserProfileResponse,
	DeleteContactParams,
	GetContactImagesParams,
	GetContactParams,
	GetContactsPageParams,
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
	UpdateContactParams,
	UpdateUserExperimentalFeatureSettings,
	UpdateUserTransactionFilterSettings
} from '$lib/types/api';
import type { CanisterApiFunctionParams } from '$lib/types/canister';
import type { BackendExchangeRate } from '$lib/types/exchange';
import { splitByBackendArgBytes } from '$lib/utils/backend-arg-size.utils';
import { assertNonNullish, type QueryParams } from '@dfinity/utils';

const backendApi = new CanisterApi<BackendCanister>();

export const listCustomTokens = async ({
	identity
}: CanisterApiFunctionParams): Promise<CustomToken[]> => {
	const { listCustomTokens } = await backendCanister({ identity });

	return listCustomTokens();
};

export const setManyCustomTokens = async ({
	identity,
	tokens
}: CanisterApiFunctionParams<{
	tokens: CustomToken[];
}>): Promise<void> => {
	const { setManyCustomTokens } = await backendCanister({ identity });

	// A call has to stay within the backend's limit on the size of its argument, so a long list is
	// saved in several calls, one after the other.
	const batches = splitByBackendArgBytes({
		items: tokens,
		method: 'set_many_custom_tokens',
		toArgs: (batchTokens) => [batchTokens]
	});

	for (const batch of batches) {
		await setManyCustomTokens({ tokens: batch });
	}
};

export const setCustomToken = async ({
	token,
	identity
}: CanisterApiFunctionParams<{
	token: CustomToken;
}>): Promise<void> => {
	const { setCustomToken } = await backendCanister({ identity });

	return setCustomToken({ token });
};

export const removeCustomToken = async ({
	identity,
	...restParams
}: CanisterApiFunctionParams<{ token: CustomToken }>): Promise<void> => {
	const { removeCustomToken } = await backendCanister({ identity });

	return removeCustomToken(restParams);
};

export const createUserProfile = async ({
	identity
}: CanisterApiFunctionParams): Promise<CreateUserProfileResponse> => {
	const { createUserProfile } = await backendCanister({ identity });

	return createUserProfile();
};

export const getUserProfile = async ({
	identity,
	certified
}: CanisterApiFunctionParams<QueryParams>): Promise<GetUserProfileResponse> => {
	const { getUserProfile } = await backendCanister({ identity });

	return getUserProfile({ certified });
};

export const newUserSignupsAllowed = async ({
	identity,
	certified
}: CanisterApiFunctionParams<QueryParams>): Promise<boolean> => {
	const { newUserSignupsAllowed } = await backendCanister({ identity });

	return newUserSignupsAllowed({ certified });
};

export const exchangeRateEnabled = async ({
	identity,
	certified
}: CanisterApiFunctionParams<QueryParams>): Promise<boolean> => {
	const { exchangeRateEnabled } = await backendCanister({ identity });

	return exchangeRateEnabled({ certified });
};

export const getFrontendApiKeys = async ({
	identity,
	...params
}: CanisterApiFunctionParams<GetFrontendApiKeysParams>): Promise<FrontendApiKeys> => {
	const { getFrontendApiKeys } = await backendCanister({ identity });

	return getFrontendApiKeys(params);
};

export const addPendingBtcTransaction = async ({
	identity,
	...params
}: CanisterApiFunctionParams<BtcAddPendingTransactionParams>): Promise<AddPendingTransactionOutcome> => {
	const { btcAddPendingTransaction } = await backendCanister({ identity });

	return btcAddPendingTransaction(params);
};

export const broadcastBtcTransaction = async ({
	identity,
	...params
}: CanisterApiFunctionParams<BtcBroadcastTransactionParams>): Promise<BtcBroadcastTransactionResponse> => {
	const { btcBroadcastTransaction } = await backendCanister({ identity });

	return btcBroadcastTransaction(params);
};

export const getPendingBtcTransactions = async ({
	identity,
	...params
}: CanisterApiFunctionParams<BtcGetPendingTransactionParams>): Promise<GetPendingTransactionsOutcome> => {
	const { btcGetPendingTransactions } = await backendCanister({ identity });

	return btcGetPendingTransactions(params);
};

export const getBtcBalance = async ({
	identity,
	...params
}: CanisterApiFunctionParams<BtcGetBalanceParams>): Promise<bigint> => {
	const { btcGetBalance } = await backendCanister({ identity });

	return btcGetBalance(params);
};

export const getSpendableBtcUtxos = async ({
	identity,
	...params
}: CanisterApiFunctionParams<BtcGetSpendableUtxosParams>): Promise<BtcGetSpendableUtxosResponse> => {
	const { btcGetSpendableUtxos } = await backendCanister({ identity });

	return btcGetSpendableUtxos(params);
};

export const getCurrentBtcFeePercentiles = async ({
	identity,
	...params
}: CanisterApiFunctionParams<BtcGetFeePercentilesParams>): Promise<BtcGetFeePercentilesResponse> => {
	const { btcGetCurrentFeePercentiles } = await backendCanister({ identity });

	return btcGetCurrentFeePercentiles(params);
};

export const getAllowedCycles = async ({
	identity
}: CanisterApiFunctionParams): Promise<GetAllowedCyclesResponse> => {
	const { getAllowedCycles } = await backendCanister({ identity });

	return getAllowedCycles();
};

export const allowSigning = async ({
	identity,
	...params
}: CanisterApiFunctionParams<AllowSigningParams>): Promise<AllowSigningOutcome> => {
	const { allowSigning } = await backendCanister({ identity });

	return allowSigning(params);
};

export const signOnramperWidgetUrlV2 = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SignOnramperWidgetUrlV2Params>): Promise<SignOnramperWidgetUrlV2Response> => {
	const { signOnramperWidgetUrlV2 } = await backendCanister({ identity });

	return signOnramperWidgetUrlV2(params);
};

export const addUserHiddenDappId = async ({
	identity,
	...params
}: CanisterApiFunctionParams<AddUserHiddenDappIdParams>): Promise<void> => {
	const { addUserHiddenDappId } = await backendCanister({ identity });

	return addUserHiddenDappId(params);
};

export const addUserDismissedNotification = async ({
	identity,
	...params
}: CanisterApiFunctionParams<AddUserDismissedNotificationParams>): Promise<void> => {
	const { addUserDismissedNotification } = await backendCanister({ identity });

	return addUserDismissedNotification(params);
};

export const setUserShowTestnets = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SetUserShowTestnetsParams>): Promise<void> => {
	const { setUserShowTestnets } = await backendCanister({ identity });

	return setUserShowTestnets(params);
};

export const updateUserNetworkSettings = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SaveUserNetworksSettings>): Promise<void> => {
	const { updateUserNetworkSettings } = await backendCanister({ identity });

	return updateUserNetworkSettings(params);
};

export const updateUserAgreements = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SaveUserAgreements>): Promise<void> => {
	const { updateUserAgreements } = await backendCanister({ identity });

	return updateUserAgreements(params);
};

export const updateProviderAgreements = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SaveProviderAgreements>): Promise<void> => {
	const { updateProviderAgreements } = await backendCanister({ identity });

	return updateProviderAgreements(params);
};

export const getContact = async ({
	contactId,
	identity
}: CanisterApiFunctionParams<GetContactParams>): Promise<Contact> => {
	const { getContact } = await backendCanister({ identity });
	return getContact(contactId);
};

export const getContactsPage = async ({
	after,
	identity
}: CanisterApiFunctionParams<GetContactsPageParams>): Promise<ContactsPage> => {
	const { getContactsPage } = await backendCanister({ identity });
	return getContactsPage(after);
};

export const getContactImages = async ({
	contactIds,
	identity
}: CanisterApiFunctionParams<GetContactImagesParams>): Promise<ContactImageEntry[]> => {
	const { getContactImages } = await backendCanister({ identity });
	return getContactImages(contactIds);
};

export const createContact = async ({
	name,
	identity
}: CanisterApiFunctionParams<CreateContactParams>): Promise<Contact> => {
	const { createContact } = await backendCanister({ identity });
	return createContact(name);
};

export const updateContact = async ({
	contact,
	identity
}: CanisterApiFunctionParams<UpdateContactParams>): Promise<Contact> => {
	const { updateContact } = await backendCanister({ identity });
	return updateContact(contact);
};

export const deleteContact = async ({
	contactId,
	identity
}: CanisterApiFunctionParams<DeleteContactParams>): Promise<bigint> => {
	const { deleteContact } = await backendCanister({ identity });
	return deleteContact(contactId);
};

export const updateUserExperimentalFeatureSettings = async ({
	identity,
	...params
}: CanisterApiFunctionParams<UpdateUserExperimentalFeatureSettings>): Promise<void> => {
	const { updateUserExperimentalFeatureSettings } = await backendCanister({ identity });

	return updateUserExperimentalFeatureSettings(params);
};

export const updateUserTransactionFilterSettings = async ({
	identity,
	...params
}: CanisterApiFunctionParams<UpdateUserTransactionFilterSettings>): Promise<void> => {
	const { updateUserTransactionFilterSettings } = await backendCanister({ identity });

	return updateUserTransactionFilterSettings(params);
};

export const getExchangeRate = async ({
	identity,
	...params
}: CanisterApiFunctionParams<{
	token_id: TokenId;
	certified: boolean;
}>): Promise<BackendExchangeRate | undefined> => {
	const { getExchangeRate } = await backendCanister({ identity });

	return getExchangeRate(params);
};

export const getExchangeRates = async ({
	identity
}: CanisterApiFunctionParams): Promise<Array<[TokenId, BackendExchangeRate | undefined]>> => {
	const { getExchangeRates } = await backendCanister({ identity });

	return getExchangeRates();
};

export const getUserTransactions = async ({
	identity,
	...params
}: CanisterApiFunctionParams<GetUserTransactionsParams>): Promise<GetUserTransactionsResponse> => {
	const { getUserTransactions } = await backendCanister({ identity });

	return getUserTransactions(params);
};

export const saveUserTransactions = async ({
	identity,
	...params
}: CanisterApiFunctionParams<SaveUserTransactionsParams>): Promise<void> => {
	const { saveUserTransactions } = await backendCanister({ identity });

	return saveUserTransactions(params);
};

export const createActiveUserTransaction = async ({
	identity,
	...params
}: CanisterApiFunctionParams<CreateActiveUserTransactionParams>): Promise<ActiveUserTransaction> => {
	const { createActiveUserTransaction } = await backendCanister({ identity });

	return createActiveUserTransaction(params);
};

export const updateActiveUserTransaction = async ({
	identity,
	...params
}: CanisterApiFunctionParams<UpdateActiveUserTransactionParams>): Promise<ActiveUserTransaction> => {
	const { updateActiveUserTransaction } = await backendCanister({ identity });

	return updateActiveUserTransaction(params);
};

export const deleteActiveUserTransaction = async ({
	identity,
	id
}: CanisterApiFunctionParams<{ id: string }>): Promise<void> => {
	const { deleteActiveUserTransaction } = await backendCanister({ identity });

	return deleteActiveUserTransaction(id);
};

export const getActiveUserTransactions = async ({
	identity,
	certified
}: CanisterApiFunctionParams<QueryParams>): Promise<GetActiveUserTransactionsResponse> => {
	const { getActiveUserTransactions } = await backendCanister({ identity });

	return getActiveUserTransactions({ certified });
};

export const markActiveUserTransactionsSeen = async ({
	identity,
	upToNs
}: CanisterApiFunctionParams<{ upToNs: bigint }>): Promise<bigint> => {
	const { markActiveUserTransactionsSeen } = await backendCanister({ identity });

	return markActiveUserTransactionsSeen(upToNs);
};

export const setPersonalNote = async ({
	identity,
	...request
}: CanisterApiFunctionParams<PersonalNoteEntry>): Promise<void> => {
	const { setPersonalNote } = await backendCanister({ identity });
	return setPersonalNote(request);
};

export const deletePersonalNote = async ({
	identity,
	...request
}: CanisterApiFunctionParams<DeletePersonalNoteRequest>): Promise<void> => {
	const { deletePersonalNote } = await backendCanister({ identity });
	return deletePersonalNote(request);
};

export const getPersonalNotes = async ({
	identity
}: CanisterApiFunctionParams): Promise<PersonalNoteEntry[]> => {
	const { getPersonalNotes } = await backendCanister({ identity });
	return getPersonalNotes();
};

export const getPersonalNotesCount = async ({
	identity
}: CanisterApiFunctionParams): Promise<bigint> => {
	const { getPersonalNotesCount } = await backendCanister({ identity });
	return getPersonalNotesCount();
};

export const getPersonalNotesEncryptedVetkey = async ({
	identity,
	...params
}: CanisterApiFunctionParams<GetEncryptedVetkeyParams>): Promise<Uint8Array | number[]> => {
	const { getPersonalNotesEncryptedVetkey } = await backendCanister({ identity });
	return getPersonalNotesEncryptedVetkey(params);
};

export const getPersonalNotesVetkeyPublicKey = async ({
	identity
}: CanisterApiFunctionParams): Promise<Uint8Array | number[]> => {
	const { getPersonalNotesVetkeyPublicKey } = await backendCanister({ identity });
	return getPersonalNotesVetkeyPublicKey();
};

export const setTipSecret = async ({
	identity,
	...request
}: CanisterApiFunctionParams<SetTipSecretRequest>): Promise<void> => {
	const { setTipSecret } = await backendCanister({ identity });
	return setTipSecret(request);
};

export const getTipSecret = async ({
	identity,
	tipId
}: CanisterApiFunctionParams<{ tipId: string }>): Promise<Uint8Array | number[] | undefined> => {
	const { getTipSecret } = await backendCanister({ identity });
	return getTipSecret(tipId);
};

export const getTipEncryptedVetkey = async ({
	identity,
	...params
}: CanisterApiFunctionParams<GetEncryptedVetkeyParams>): Promise<Uint8Array | number[]> => {
	const { getTipEncryptedVetkey } = await backendCanister({ identity });
	return getTipEncryptedVetkey(params);
};

export const getTipVetkeyPublicKey = async ({
	identity
}: CanisterApiFunctionParams): Promise<Uint8Array | number[]> => {
	const { getTipVetkeyPublicKey } = await backendCanister({ identity });
	return getTipVetkeyPublicKey();
};

export const createTip = async ({
	identity,
	...request
}: CanisterApiFunctionParams<CreateTipRequest>): Promise<void> => {
	const { createTip } = await backendCanister({ identity });
	return createTip(request);
};

export const getTip = async ({
	identity,
	tipId,
	certified = false
}: CanisterApiFunctionParams<{ tipId: string } & QueryParams>): Promise<PublicTip> => {
	const { getTip } = await backendCanister({ identity });
	return getTip({ tipId, certified });
};

export const getTipDetails = async ({
	identity,
	...request
}: CanisterApiFunctionParams<TipClaimRequest>): Promise<TipDetails> => {
	const { getTipDetails } = await backendCanister({ identity });
	return getTipDetails(request);
};

export const claimTip = async ({
	identity,
	...request
}: CanisterApiFunctionParams<TipClaimRequest>): Promise<TipClaim> => {
	const { claimTip } = await backendCanister({ identity });
	return claimTip(request);
};

export const cancelTip = async ({
	identity,
	tipId
}: CanisterApiFunctionParams<{ tipId: string }>): Promise<void> => {
	const { cancelTip } = await backendCanister({ identity });
	return cancelTip(tipId);
};

export const getMyTips = async ({ identity }: CanisterApiFunctionParams): Promise<MyTip[]> => {
	const { getMyTips } = await backendCanister({ identity });
	return getMyTips();
};

export const createPersonalNoteShare = async ({
	identity,
	...request
}: CanisterApiFunctionParams<CreatePersonalNoteShareRequest>): Promise<void> => {
	const { createPersonalNoteShare } = await backendCanister({ identity });
	return createPersonalNoteShare(request);
};

export const getPersonalNoteShare = async ({
	identity,
	token
}: CanisterApiFunctionParams<{ token: string }>): Promise<PersonalNoteShareContent> => {
	const { getPersonalNoteShare } = await backendCanister({ identity });
	return getPersonalNoteShare(token);
};

export const consumePersonalNoteShare = async ({
	identity,
	token
}: CanisterApiFunctionParams<{ token: string }>): Promise<PersonalNoteShareContent> => {
	const { consumePersonalNoteShare } = await backendCanister({ identity });
	return consumePersonalNoteShare(token);
};

export const getPersonalNoteSharesCount = async ({
	identity
}: CanisterApiFunctionParams): Promise<bigint> => {
	const { getPersonalNoteSharesCount } = await backendCanister({ identity });
	return getPersonalNoteSharesCount();
};

const backendCanister = async ({
	identity,
	nullishIdentityErrorMessage,
	canisterId = BACKEND_CANISTER_ID
}: CanisterApiFunctionParams): Promise<BackendCanister> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	return await backendApi.getCanister({
		identity,
		canisterId,
		create: BackendCanister.create
	});
};
