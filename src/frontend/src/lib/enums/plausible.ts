export enum PLAUSIBLE_EVENTS {
	VIEW_OPEN = 'view_open',
	NFT_CATEGORIZE = 'nft_categorize',
	PAGE_OPEN = 'page_open',
	LIST_SETTINGS_CHANGE = 'list_settings_change',
	SWAP_OFFER = 'swap_offer',
	// The swap form's hint to make a swap without an offer as two separate swaps, when it shows and
	// when its button is used.
	SWAP_TWO_SWAPS_HINT = 'swap_two_swaps_hint',
	// A shortcut for what to receive on the swap form, or its link back to the receive token it
	// replaced, when it is used.
	SWAP_RECEIVE_SHORTCUT = 'swap_receive_shortcut',
	MEDIA_CONSENT = 'media_consent',
	OPEN_MODAL = 'open_modal',
	LOAD_CUSTOM_TOKENS = 'load_custom_tokens',
	PAY = 'pay',
	SIGN_IN_CANCELLED_HELP = 'sign_in_cancelled_help',
	RATE_LIMITED = 'rate_limited',
	STAKE = 'stake',
	UNSTAKE = 'unstake',
	LOAD_TRANSACTIONS = 'load_transactions',
	// Loading transactions, sent when something notable happens to it. The outcome is in
	// `result_status`, never in the name.
	TRANSACTION_LOAD = 'transaction_load',
	SIGNER_PAGE_VISIT = 'signer_page_visit',
	SIGNER_INTERACTION = 'signer_interaction',
	NETWORK_FILTER = 'network_filter',
	NETWORK_MANAGE = 'network_manage',
	TRANSACTION_FILTER = 'transaction_filter',
	TOKEN_MANAGE = 'token_manage',
	EXPORT_DATA = 'export_data',
	ONRAMPER_OPEN = 'onramper_open',
	LIMIT_ORDER = 'limit_order',
	DEPOSIT_WITHDRAW = 'deposit_withdraw',
	PERSONAL_NOTE = 'personal_note',
	PERSONAL_NOTE_SHARE = 'personal_note_share',
	HELP = 'help',
	TIP = 'tip',
	// The countdown to the end of the XDR basket that prices TCYCLES.
	XDR_BASKET_EXPIRY = 'xdr_basket_expiry',
	CYCLES_MINT = 'cycles_mint',
	CYCLES_TOP_UP = 'cycles_top_up',
	// Sending a transaction, sent when something notable happens to it. The outcome is in
	// `result_status`, never in the name.
	TRANSACTION_SEND = 'transaction_send',
	// The user's contacts. The step is in `event_modifier` and the outcome in `result_status`.
	CONTACT = 'contact',
	PROVIDER_FALLBACK = 'provider_fallback',
	// An invariant we believed unreachable was reached. Not for flows that can legitimately
	// fail — those keep their own event and report the outcome via `result_status`.
	ERROR = 'error',
	// A user click on a navigation control; where it was is in `source_location` /
	// `source_sublocation`, what was clicked in `event_value`.
	UI_CLICK = 'ui_click'
}

// How serious any event is, from low to high, in `event_severity`: OpenTelemetry's level names,
// with `blocker` (as in `PLAUSIBLE_EVENT_ERROR_SEVERITIES`) in place of `fatal`. Unlike
// `result_error_severity`, which rates only errors, it can be set on every event.
export enum PLAUSIBLE_EVENT_SEVERITIES {
	INFO = 'info',
	WARN = 'warn',
	ERROR = 'error',
	BLOCKER = 'blocker'
}

export enum PLAUSIBLE_EVENT_ERROR_SEVERITIES {
	// The user cannot continue at all.
	BLOCKER = 'blocker',
	// A whole feature is unusable, the rest of the app works.
	CRITICAL = 'critical',
	// The user's action visibly failed.
	MAJOR = 'major',
	// Invisible to the user; they keep working as normal.
	MINOR = 'minor'
}

// An ICP NFT collection writes its own text into some of its error variants, and a rejected call
// carries the IC request id and the canister's reject text, so a raw message cannot satisfy
// invariant 4 in docs/ai/frontend/analytics.md. ICP NFT send failures are categorised by error
// class instead.
export enum PLAUSIBLE_EVENT_NFT_SEND_ERROR_TYPES {
	// The collection returned an error variant.
	CANISTER_ERROR = 'canister_error',
	// The collection rejected the call or trapped.
	CALL_REJECTED = 'call_rejected',
	// Anything else: transport, agent, or an unexpected throw.
	UNKNOWN = 'unknown'
}

// An agent error's message carries the call context and whatever the agent puts in its HTTP
// details, so a raw message cannot satisfy invariant 4 in docs/ai/frontend/analytics.md. Contacts
// failures are categorised by error class instead.
export enum PLAUSIBLE_EVENT_CONTACT_ERROR_TYPES {
	// The backend rejected the call or trapped.
	CALL_REJECTED = 'call_rejected',
	// Anything else: transport, agent, or an unexpected throw.
	UNKNOWN = 'unknown'
}

export enum PLAUSIBLE_EVENT_ONRAMPER_ERROR_TYPES {
	SECRET_NOT_CONFIGURED = 'secret_not_configured',
	RATE_LIMITED = 'rate_limited',
	SIGNING_FAILED = 'signing_failed'
}

// ICPSwap writes free text into its `InternalError` variant and `mapIcpSwapFactoryError`
// interpolates it verbatim, so a raw message cannot satisfy invariant 4 in
// docs/ai/frontend/analytics.md. Help failures are categorised by error class instead; which call
// failed is already in `event_modifier`.
export enum PLAUSIBLE_EVENT_HELP_ERROR_TYPES {
	// The factory has no pool for the pair, or the lookup itself failed - the factory answers an
	// unknown pair with a text-free `CommonError`, so the two cannot be told apart.
	POOL_NOT_FOUND = 'pool_not_found',
	// The factory or the pool returned an error variant.
	CANISTER_ERROR = 'canister_error',
	// Anything else: transport, agent, or an unexpected throw.
	UNKNOWN = 'unknown'
}

// The category is what a dashboard filters on. The node's own text sits next to it in
// `result_error_text` only in the one wording known to carry a gas figure alone.
export enum PLAUSIBLE_EVENT_TRANSACTION_SEND_ERROR_TYPES {
	// The node simulated the transaction and it ran out of the gas it was signed with.
	OUT_OF_GAS = 'out_of_gas'
}

// Why a provider's offer is missing from the swap form: the request failed, or the offer that
// arrived was left out.
export enum PLAUSIBLE_EVENT_SWAP_OFFER_ERROR_TYPES {
	// A 1Click quote for an XRP deposit came with a deposit memo.
	DEPOSIT_MEMO = 'deposit_memo',
	// The provider has no route for the pair and amount.
	NO_ROUTE = 'no_route',
	// The provider found nothing the source address can spend: LI.FI from a BTC address without UTXOs.
	INSUFFICIENT_FUNDS = 'insufficient_funds',
	// The provider refused the request for exceeding its rate limit.
	RATE_LIMITED = 'rate_limited',
	// The quote failed OISY's own checks — a target, spender or echoed request that differs from
	// what was asked — so it was never shown.
	QUOTE_REJECTED = 'quote_rejected',
	// The quote request was aborted after the provider's timeout.
	TIMEOUT = 'timeout',
	// Any other failure of the quote request.
	REQUEST_FAILED = 'request_failed'
}

// Why a swap failed after the user confirmed it, for a provider whose error text cannot be sent:
// LI.FI's carries the user's addresses or the signed transaction.
export enum PLAUSIBLE_EVENT_SWAP_ERROR_TYPES {
	// The network fee at signing exceeded the one reviewed, so nothing was signed.
	FEE_CHANGED = 'fee_changed',
	// The re-quote no longer reaches the minimum the user reviewed, or has no route.
	SLIPPAGE_EXCEEDED = 'slippage_exceeded',
	// The re-quote failed OISY's own checks, or its route is one OISY cannot execute.
	QUOTE_REJECTED = PLAUSIBLE_EVENT_SWAP_OFFER_ERROR_TYPES.QUOTE_REJECTED,
	// The balance does not cover the swap and its network fee.
	INSUFFICIENT_FUNDS = PLAUSIBLE_EVENT_SWAP_OFFER_ERROR_TYPES.INSUFFICIENT_FUNDS,
	// Any other failure.
	UNKNOWN = 'unknown'
}

// Why a tip step failed. `TipError` is OISY's own candid type, so its variant names are a closed
// set we control and safe to send under invariant 4 in docs/ai/frontend/analytics.md; only the
// name goes out, never the `msg` some variants carry. The ledger's refusals of the approve are
// prefixed because `InsufficientFunds` exists on both sides and means different things there.
export enum PLAUSIBLE_EVENT_TIP_ERROR_TYPES {
	INVALID_EXPIRY = 'invalid_expiry',
	CLAIM_IN_PROGRESS = 'claim_in_progress',
	SECRET_CIPHERTEXT_TOO_LARGE = 'secret_ciphertext_too_large',
	// The sender's allowance no longer covers the tip.
	UNCOVERED = 'uncovered',
	// Unknown id, expired, cancelled, already claimed or a wrong code: the canister answers all of
	// them alike on purpose, so nobody can probe which.
	NOT_FOUND = 'not_found',
	NOT_YOUR_TIP = 'not_your_tip',
	INVALID_CLAIM_CODE_HASH = 'invalid_claim_code_hash',
	INVALID_TIP_ID = 'invalid_tip_id',
	RATE_LIMITED = 'rate_limited',
	DUPLICATE_TIP_ID = 'duplicate_tip_id',
	NOT_CANCELLABLE = 'not_cancellable',
	TRANSFER_FAILED = 'transfer_failed',
	INTERNAL_ERROR = 'internal_error',
	MESSAGE_TOO_LONG = 'message_too_long',
	TOO_MANY_TIPS = 'too_many_tips',
	// The claim was valid but the sender's balance was short.
	INSUFFICIENT_FUNDS = 'insufficient_funds',
	AMOUNT_TOO_SMALL = 'amount_too_small',
	// The sender's Internet Identity session was missing or did not pass the check.
	INVALID_DELEGATION_CHAIN = 'invalid_delegation_chain',
	LEDGER_GENERIC_ERROR = 'ledger_generic_error',
	LEDGER_TEMPORARILY_UNAVAILABLE = 'ledger_temporarily_unavailable',
	LEDGER_DUPLICATE = 'ledger_duplicate',
	LEDGER_BAD_FEE = 'ledger_bad_fee',
	LEDGER_ALLOWANCE_CHANGED = 'ledger_allowance_changed',
	LEDGER_CREATED_IN_FUTURE = 'ledger_created_in_future',
	LEDGER_TOO_OLD = 'ledger_too_old',
	LEDGER_EXPIRED = 'ledger_expired',
	// The sender's balance does not cover the amount plus the fee.
	LEDGER_INSUFFICIENT_FUNDS = 'ledger_insufficient_funds',
	// Not a canister error: a reopen found no recoverable copy of the claim code, because the tip
	// predates the store, was cancelled, or its copy could not be saved when it was created.
	LINK_UNAVAILABLE = 'link_unavailable',
	// Anything else: transport, agent, the vetKey decryption, or an unexpected throw.
	UNKNOWN = 'unknown'
}

export enum PLAUSIBLE_EVENT_CONTEXTS {
	BACKEND = 'backend',
	NFT = 'nft',
	ASSETS_TAB = 'assets_tab',
	TOKENS = 'tokens',
	DFX = 'dfx',
	OPEN_CRYPTOPAY = 'open_cryptopay',
	EARN = 'earn',
	BORROW = 'borrow',
	ASSETS = 'assets',
	ACTIVITY = 'activity',
	EXPLORE = 'explore',
	SETTINGS = 'settings',
	REWARDS = 'rewards',
	TOOLS = 'tools',
	TRANSACTIONS = 'transactions',
	SIGNER = 'signer',
	NETWORKS = 'networks',
	LEARN_MORE = 'learn_more',
	TRADING = 'trading',
	PERSONAL_NOTES = 'personal_notes',
	HELP = 'help',
	TIPS = 'tips',
	COMPUTE = 'compute',
	SEND = 'send',
	CONVERT = 'convert',
	AI_ASSISTANT = 'ai_assistant',
	WALLET_CONNECT = 'wallet_connect',
	CONTACTS = 'contacts',
	PROVIDERS = 'providers'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_TOKENS {
	ICRC = 'icrc'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_EARN {
	HARVEST_AUTOPILOT = 'harvest-autopilot'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_NFT {
	ERC721 = 'erc721',
	ERC1155 = 'erc1155'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_BACKEND {
	PER_USER = 'per_user',
	GLOBAL = 'global'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_NETWORKS {
	SETTINGS_KEY_UNMAPPED = 'settings_key_unmapped'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_TRANSACTIONS {
	UNCERTIFIED_REMOVED = 'uncertified_removed'
}

// What a `transaction_load` event is about: one transaction, or a whole load of them.
export enum PLAUSIBLE_EVENT_SUBCONTEXT_TRANSACTION_LOAD {
	SINGLE = 'single'
}

// Why a `transaction_load` failed, in `result_error_type`.
export enum PLAUSIBLE_EVENT_TRANSACTION_LOAD_ERROR_TYPES {
	// The RPC refused to return the transaction.
	LOAD_REFUSED = 'load_refused',
	// The RPC returned it, but OISY failed to read it.
	PARSE_FAILED = 'parse_failed'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_SIGNER {
	PERMISSIONS = 'permissions',
	ACCOUNTS = 'accounts',
	CONSENT_MESSAGE = 'consent_message',
	CALL_CANISTER = 'call_canister'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_NOTES {
	SHARE = 'share'
}

export enum PLAUSIBLE_EVENT_SUBCONTEXT_HELP {
	SUPPORT = 'support',
	NETWORK_EXPLORERS = 'network_explorers',
	PROVIDER_EXPLORERS = 'provider_explorers',
	ICPSWAP_WITHDRAWAL = 'icpswap_withdrawal'
}

// The call an EVM send asked a second provider for, after the first failed it.
export enum PLAUSIBLE_EVENT_SUBCONTEXT_PROVIDERS {
	SUBMISSION = 'submission',
	NONCE = 'nonce',
	FEE = 'fee'
}

export enum PLAUSIBLE_EVENT_VALUES {
	NFT = 'nft',
	NFT_COLLECTION_PAGE = 'nft-collection-page',
	NFT_PAGE = 'nft-page',
	EARN_PAGE = 'earn-page',
	BORROW_PAGE = 'borrow-page',
	OISY_TRADE_PAGE = 'oisy-trade-page',
	ASSETS_PAGE = 'assets-page',
	NFTS_PAGE = 'nfts-page',
	ACTIVITY_PAGE = 'activity-page',
	EXPLORE_PAGE = 'explore-page',
	HELP_PAGE = 'help-page',
	SETTINGS_PAGE = 'settings-page',
	REWARDS_PAGE = 'rewards-page',
	TOOLS_PAGE = 'tools-page',
	HARVEST_AUTOPILOTS_PAGE = 'harvest-autopilots-page',
	HARVEST_AUTOPILOT_DETAIL_PAGE = 'harvest-autopilot-detail-page',
	TOKENS_BASIC = 'tokens_basic',
	TOKENS_EXTENDED = 'tokens_extended',
	TRANSACTIONS_BASIC = 'transactions_basic',
	TRANSACTIONS_EXTENDED = 'transactions_extended',
	FIRST_NOTE = 'first_note'
}

export enum PLAUSIBLE_EVENT_SOURCES {
	BACKEND = 'backend',
	ASSETS_PAGE = 'assets_page',
	NFT_COLLECTION = 'nft-collection-page',
	NFT_MEDIA_REVIEW = 'media-review',
	NFT_PAGE = 'nft-page',
	NFTS_PAGE = 'nfts',
	NAVIGATION = 'navigation',
	HARVEST_AUTOPILOT = 'harvest-autopilot'
}

export enum PLAUSIBLE_EVENT_SOURCE_LOCATIONS {
	ACTIVITY_PAGE = 'activity_page',
	MANAGE_TOKENS = 'manage_tokens',
	TOKEN_DETAILS = 'token_details',
	SETTINGS_PAGE = 'settings_page',
	LOCK = 'lock',
	NFT = 'nft',
	REFERRAL = 'referral',
	SCANNER = 'scanner',
	WELCOME = 'welcome',
	EARN = 'earn',
	SIGNER = 'signer',
	REWARDS = 'rewards',
	TRANSACTIONS = 'transactions',
	LIQUIDIUM = 'liquidium',
	OISY_TRADE = 'oisy_trade',
	NOTES = 'notes',
	NOTE_SHARE_DIALOG = 'share_dialog',
	NOTE_SHARE_RECIPIENT_PAGE = 'recipient_page',
	HELP_PAGE = 'help_page',
	TOOLS_PAGE = 'tools_page',
	TIP_SENDER = 'tip_sender',
	TIP_CLAIMER = 'tip_claimer',
	NAVIGATION = 'navigation',
	// Sublocations of NAVIGATION.
	MAIN_MENU = 'main_menu',
	ASSETS_TABS = 'assets_tabs'
}

export enum PLAUSIBLE_EVENT_EVENTS_KEYS {
	BALANCES_FOUND = 'balances_found',
	GROUP = 'group',
	VISIBILITY = 'visibility',
	SORT = 'sort',
	SORT_ASC = 'sort_asc',
	SORT_DESC = 'sort_desc',
	PRICE = 'price',
	NETWORK = 'network',
	TRANSACTION_TYPE = 'transaction_type',
	TOKEN = 'token',
	CONTACT = 'contact',
	TYPE = 'type',
	LINK = 'link',
	// The gas limit a transaction was signed with.
	GAS_SENT = 'gas_sent',
	// The gas the network estimates the same transaction needs, asked again after it failed.
	GAS_NEEDED = 'gas_needed',
	// How long a tip stays claimable, as the label the sender picked.
	EXPIRY = 'expiry'
}

export enum PLAUSIBLE_EVENT_FILTER_MODIFIERS {
	SET = 'set',
	UNSET = 'unset',
	CLEAR = 'clear',
	OPEN = 'open',
	CLOSE = 'close'
}

export enum PLAUSIBLE_EVENT_RESULT_STATUSES {
	SUCCESS = 'success',
	ERROR = 'error',
	CANCEL = 'cancel',
	EXECUTING = 'executing'
}

export enum PLAUSIBLE_EVENT_TYPES_SIGNER {
	REQUESTED = 'requested',
	PRESENTED = 'presented'
}

export enum PLAUSIBLE_EVENT_TRIGGERS {
	AUTO = 'auto',
	CLICK = 'click'
}
