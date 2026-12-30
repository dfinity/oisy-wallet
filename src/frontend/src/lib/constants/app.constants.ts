import { parseBoolEnvVar } from '$lib/utils/env.utils';
import { nonNullish } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';

export const APP_VERSION = VITE_APP_VERSION;

export const MODE = VITE_DFX_NETWORK;
export const LOCAL = MODE === 'local';
export const TEST_FE = MODE.startsWith('test_fe_');
export const AUDIT = MODE === 'audit';
export const E2E = MODE === 'e2e';
export const STAGING = MODE === 'staging' || TEST_FE || AUDIT || E2E;
export const BETA = MODE === 'beta';
export const PROD = MODE === 'ic';

// Set via OISY_SIGNER_TARGET env var at build time ('signer' | 'legacy_signer' | '')
export const SIGNER_TARGET: string | undefined = VITE_OISY_SIGNER_TARGET || undefined;
export const IS_SIGNER_DOMAIN = nonNullish(SIGNER_TARGET);

export const TEST = parseBoolEnvVar(import.meta.env.TEST);

export const REPLICA_HOST = LOCAL ? 'http://localhost:4943/' : 'https://icp-api.io';

export const INTERNET_IDENTITY_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_INTERNET_IDENTITY_CANISTER_ID
	: undefined;

export const INTERNET_IDENTITY_ORIGIN = LOCAL
	? `http://${INTERNET_IDENTITY_CANISTER_ID}.localhost:4943`
	: 'https://identity.internetcomputer.org';

// Each variable is read by its full name, so Vite inlines only these values into the build.
const TEST_BACKEND_CANISTER_IDS: Record<string, string | undefined> = {
	test_fe_1: import.meta.env.VITE_TEST_FE_1_BACKEND_CANISTER_ID,
	test_fe_2: import.meta.env.VITE_TEST_FE_2_BACKEND_CANISTER_ID,
	test_fe_3: import.meta.env.VITE_TEST_FE_3_BACKEND_CANISTER_ID,
	test_fe_4: import.meta.env.VITE_TEST_FE_4_BACKEND_CANISTER_ID,
	test_fe_5: import.meta.env.VITE_TEST_FE_5_BACKEND_CANISTER_ID,
	test_fe_6: import.meta.env.VITE_TEST_FE_6_BACKEND_CANISTER_ID,
	audit: import.meta.env.VITE_AUDIT_BACKEND_CANISTER_ID,
	e2e: import.meta.env.VITE_E2E_BACKEND_CANISTER_ID
};

export const BACKEND_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_BACKEND_CANISTER_ID
	: TEST_FE || AUDIT || E2E
		? (TEST_BACKEND_CANISTER_IDS[MODE] ?? import.meta.env.VITE_STAGING_BACKEND_CANISTER_ID)
		: STAGING
			? import.meta.env.VITE_STAGING_BACKEND_CANISTER_ID
			: BETA
				? import.meta.env.VITE_BETA_BACKEND_CANISTER_ID
				: import.meta.env.VITE_IC_BACKEND_CANISTER_ID;

export const BACKEND_CANISTER_PRINCIPAL = Principal.fromText(BACKEND_CANISTER_ID);

export const REWARDS_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_REWARDS_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_REWARDS_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_REWARDS_CANISTER_ID
			: import.meta.env.VITE_IC_REWARDS_CANISTER_ID;

export const SIGNER_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_SIGNER_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_SIGNER_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_SIGNER_CANISTER_ID
			: import.meta.env.VITE_IC_SIGNER_CANISTER_ID;

export const KONG_BACKEND_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_KONG_BACKEND_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_KONG_BACKEND_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_KONG_BACKEND_CANISTER_ID
			: import.meta.env.VITE_IC_KONG_BACKEND_CANISTER_ID;

export const OISY_TRADE_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_OISY_TRADE_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_OISY_TRADE_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_OISY_TRADE_CANISTER_ID
			: import.meta.env.VITE_IC_OISY_TRADE_CANISTER_ID;

export const ICP_SWAP_FACTORY_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_ICP_SWAP_FACTORY_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_ICP_SWAP_FACTORY_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_ICP_SWAP_FACTORY_CANISTER_ID
			: import.meta.env.VITE_IC_ICP_SWAP_FACTORY_CANISTER_ID;

export const XTC_LEDGER_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_XTC_LEDGER_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_XTC_LEDGER_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_XTC_LEDGER_CANISTER_ID
			: import.meta.env.VITE_IC_XTC_LEDGER_CANISTER_ID;

export const SOL_RPC_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_SOL_RPC_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_SOL_RPC_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_SOL_RPC_CANISTER_ID
			: import.meta.env.VITE_IC_SOL_RPC_CANISTER_ID;

export const LLM_CANISTER_ID = LOCAL
	? import.meta.env.VITE_LOCAL_LLM_CANISTER_ID
	: STAGING
		? import.meta.env.VITE_STAGING_LLM_CANISTER_ID
		: BETA
			? import.meta.env.VITE_BETA_LLM_CANISTER_ID
			: import.meta.env.VITE_IC_LLM_CANISTER_ID;

// How long the delegation identity should remain valid?
// e.g. BigInt(60 * 60 * 1_000 * 1_000 * 1_000) = 1 hour in nanoseconds
// The backend's `get_frontend_api_keys` refuses a delegation that runs more than 65 minutes after
// II signed it, so raising this means raising that limit too.
export const AUTH_MAX_TIME_TO_LIVE = BigInt(60 * 60 * 1_000 * 1_000 * 1_000);

const DOMAIN_URL_HOSTNAME =
	typeof window !== 'undefined'
		? window.location.hostname
		: typeof self !== 'undefined'
			? self.location.hostname
			: '';
const IS_ICP_DOMAIN_URL = DOMAIN_URL_HOSTNAME.endsWith('.icp0.io');

export const AUTH_ALTERNATIVE_ORIGINS = import.meta.env.VITE_AUTH_ALTERNATIVE_ORIGINS;
// Signer domains always need a derivation origin so users get the same identity as on the main wallet.
export const AUTH_DERIVATION_ORIGIN =
	IS_SIGNER_DOMAIN || BETA || (PROD && IS_ICP_DOMAIN_URL)
		? STAGING
			? 'https://tewsx-xaaaa-aaaad-aadia-cai.icp0.io'
			: 'https://oisy.com'
		: STAGING
			? 'https://tewsx-xaaaa-aaaad-aadia-cai.icp0.io'
			: undefined;

export const AUTH_POPUP_WIDTH = 576;
// we need to temporarily increase the height so II 2.0 in "guided mode" fits the popup
// TODO: revert to 625 after II provides a fix on their end
export const AUTH_POPUP_HEIGHT = 826;

// Sized for a full third-party site (block explorers, docs) rather than a sign-in dialog
export const EXTERNAL_LINK_POPUP_WIDTH = 1024;
export const EXTERNAL_LINK_POPUP_HEIGHT = 768;

// Workers
export const AUTH_TIMER_INTERVAL = 1_000;
// From FI team:
// On mainnet, the index runs its indexing function every second. The time to see a new transaction in the index is <=1 second plus the time required by the indexing function
// (however)
// ICP Index has not been upgraded yet, so right now for ICP it is variable between 0 and 2 seconds. Leo has changed the ckBTC and ckETH to run every second, and we want to change the ICP one too eventually. We just didn't get to work on it yet
export const INDEX_RELOAD_DELAY = 2_000;

// Date and time
export const SECONDS_IN_MINUTE = 60;
export const MINUTES_IN_HOUR = 60;
export const HOURS_IN_DAY = 24;

export const SECONDS_IN_HOUR = SECONDS_IN_MINUTE * MINUTES_IN_HOUR;
export const SECONDS_IN_DAY = SECONDS_IN_HOUR * HOURS_IN_DAY;

export const MILLISECONDS_IN_SECOND = 1_000;
export const MILLISECONDS_IN_DAY = SECONDS_IN_DAY * MILLISECONDS_IN_SECOND;

export const NANO_SECONDS_IN_MILLISECOND = 1_000_000n;
export const NANO_SECONDS_IN_SECOND = NANO_SECONDS_IN_MILLISECOND * 1_000n;
export const NANO_SECONDS_IN_MINUTE = NANO_SECONDS_IN_SECOND * 60n;
export const NANO_SECONDS_IN_HALF_MINUTE = NANO_SECONDS_IN_SECOND * 30n;

// For some use case we want to display some amount to a maximal number of decimals which is not related to the number of decimals of the selected token.
// Just a value that looks good visually.
export const EIGHT_DECIMALS = 8;

// eslint-disable-next-line no-restricted-syntax -- This is the definition
export const ZERO = 0n;
export const MAX_UINT_256 = (1n << 256n) - 1n;
// Permit2 declares its allowance as a `uint160`, so an unlimited one saturates there rather than
// at the 256-bit maximum.
export const MAX_UINT_160 = (1n << 160n) - 1n;
// An EVM account nonce and a Solana slot are both `u64`.
export const MAX_UINT_64 = (1n << 64n) - 1n;

// NFTs
export const COLLECTION_TIMER_INTERVAL_MILLIS = (SECONDS_IN_MINUTE / 3) * 1_000; // 20 seconds in milliseconds
export const NFT_TIMER_INTERVAL_MILLIS = (SECONDS_IN_MINUTE / 3) * 1_000; // 20 seconds in milliseconds

// OISY allowance
export const ALLOWANCE_REQUEST_COOLDOWN_MILLIS = SECONDS_IN_MINUTE * 1_000;

// Wallets
export const WALLET_TIMER_INTERVAL_MILLIS = (SECONDS_IN_MINUTE / 2) * 1_000; // 30 seconds in milliseconds
export const WALLET_PAGINATION = 10n;

// Most pages the Activity list fetches for one token in a single levelling run. A safety net for a
// chain loader that keeps reporting progress without its oldest transaction moving, not a throttle:
// a token it stops is picked up again by the next page the user scrolls to.
export const ACTIVITY_LEVELLING_MAX_PAGES = 50;
// How many consecutive jobs must fail to fetch the transactions of an IC token before we tell the user about it.
// At the interval above, that is about 90 seconds of silence - long enough to skip transient hiccups.
export const IC_TRANSACTIONS_UNAVAILABLE_THRESHOLD = 3;
// How long any single IndexedDB operation may take before it is treated as unanswered.
//
// IndexedDB can fail by saying nothing at all: an `open` that fires neither `success`, `error` nor
// `blocked` leaves every operation behind it waiting for the life of the page, and neither a
// `try`/`catch` nor `Promise.allSettled` can see that. A cache must never hold up the load it
// exists to speed up, so anything that reads one gives it this long and then carries on without it.
// Well above a healthy round trip, well below the point where the wallet looks broken.
export const IDB_DEADLINE_MILLIS = 5_000;

// Solana wallets
// Until we find a way to reduce the number of calls (that we pay proportionally) done to the Solana RPC, we delay them more than the other wallets.
// TODO: Use the normal one when we have a better way to handle the Solana wallets, for example when we have the internal Solana RPC canister, or when we don't load again the transactions that are already loaded.
export const SOL_WALLET_TIMER_INTERVAL_MILLIS = SECONDS_IN_MINUTE * 1_000; // 1 minute in milliseconds
// XRP wallets
export const XRP_WALLET_TIMER_INTERVAL_MILLIS = SECONDS_IN_MINUTE * 1_000; // 1 minute in milliseconds

// Code generation
export const CODE_REGENERATE_INTERVAL_IN_SECONDS = 45;

// Active user transactions polling
export const ACTIVE_USER_TRANSACTIONS_POLL_INTERVAL_MILLIS = 5 * 1_000; // 5 seconds

// The backend's `MAX_ACTIVE_USER_TRANSACTION_ERROR_LEN`, in UTF-8 bytes — `validate_error` compares
// `str::len()`. An update carrying a longer `error` is rejected whole, status included.
export const ACTIVE_USER_TRANSACTION_ERROR_MAX_BYTES = 512;
// The backend's `MAX_ACTIVE_USER_TRANSACTION_EXTERNAL_REF_VALUE_LEN`, in UTF-8 bytes, compared the
// same way. An update carrying a longer ref value is rejected whole, too.
export const ACTIVE_USER_TRANSACTION_REF_VALUE_MAX_BYTES = 256;
// A row whose transaction was never broadcast is deleted with a few attempts, a second apart, as a
// LI.FI row is (`LIFI_ROW_DELETE_ATTEMPTS`).
export const UNBROADCAST_ACTIVE_USER_TRANSACTION_DELETE_ATTEMPTS = 3;
export const UNBROADCAST_ACTIVE_USER_TRANSACTION_DELETE_RETRY_DELAY_MILLIS = 1_000;
// A row whose transaction the network still does not know this long after the row's last write
// (`updated_at_ns`) never reached it (`isTransactionNeverLanded`). A broadcast reaches the mempools
// in seconds.
export const NEVER_LANDED_GRACE_MILLIS = 60 * SECONDS_IN_MINUTE * 1_000; // 1 hour
// Each such row asks the network at most this often, and is failed after this many "not found"
// answers in a row.
export const NEVER_LANDED_CHECK_INTERVAL_MILLIS = 5 * SECONDS_IN_MINUTE * 1_000; // 5 minutes
export const NEVER_LANDED_NOT_FOUND_ANSWERS_REQUIRED = 2;
// The deadline of a BTC row's status lookup (`btcTransactionStatus`), body included. The pollers of
// every provider run one after another, so a stalled lookup would hold them all.
export const BTC_TRANSACTION_STATUS_TIMEOUT_MILLIS = 10_000;
// Minimum delay between two `forward_evm_to_icp` re-notifications for the same
// pending OneSec EVM→ICP row (notifying is an update call, polling is 5s).
export const ONESEC_FORWARDING_NOTIFY_INTERVAL_MILLIS = SECONDS_IN_MINUTE * 1_000; // 1 minute
// Minimum delay between two `update_balance` calls for the same pending
// BTC → ckBTC row. Same reasoning as above — minting is an update call, polling is
// 5s — and it is the outer bound on top of the query gate that skips the call
// entirely while the deposit is still gathering confirmations.
export const CHAIN_FUSION_UPDATE_BALANCE_INTERVAL_MILLIS = SECONDS_IN_MINUTE * 1_000; // 1 minute
// Minimum delay between two `watch_deposit_address` calls for the same pending SOL → ckSOL
// row: an update call, while the minter scans the address minutes apart at best.
export const CHAIN_FUSION_WATCH_DEPOSIT_ADDRESS_INTERVAL_MILLIS = SECONDS_IN_MINUTE * 1_000; // 1 minute

// Page size for a pending ckBTC deposit's walk over the account's ledger history looking
// for its own mint. The walk itself is bounded by the row's creation time, not by a page
// count — see `hasCkBtcMintForDeposit`.
export const CHAIN_FUSION_CKBTC_MINT_LOOKUP_PAGE_SIZE = 100n;

// User Snapshot
export const USER_SNAPSHOT_TIMER_INTERVAL_MILLIS = SECONDS_IN_MINUTE * 5 * 1_000; // 5 minutes in milliseconds

// Fallback
export const FALLBACK_TIMEOUT = 10_000;

// Git
export const GIT_COMMIT_HASH = VITE_GIT_COMMIT_HASH;
export const GIT_BRANCH_NAME = VITE_GIT_BRANCH_NAME;

// Threshold
export const FAILURE_THRESHOLD = 3;

// Micro transaction
export const MICRO_TRANSACTION_USD_THRESHOLD = 0.01;

// Known destinations
export const MAX_DISPLAYED_KNOWN_DESTINATION_AMOUNTS = 3;

// Send destination
export const MIN_DESTINATION_LENGTH_FOR_ERROR_STATE = 10;

// Contact validation
export const CONTACT_MAX_LABEL_LENGTH = 50;

// Contact validation
export const CONTACT_MAX_NAME_LENGTH = 100;

// Personal notes
// Cleartext cap, enforced client-side (the backend only ever sees ciphertext).
// Counted in Unicode code points, not UTF-16 units, so emoji / CJK / astral
// characters are measured as the user sees them.
export const MAX_PERSONAL_NOTE_LENGTH = 2_000;
// Per-user cap; mirrors the backend's `MAX_PERSONAL_NOTES_PER_USER`. Drives the
// client-side "at capacity" gate; the backend `TooManyNotes` rejection remains
// the source of truth.
export const MAX_PERSONAL_NOTES_PER_USER = 1_000;
// Per-user active-share cap; mirrors the backend's `MAX_PERSONAL_NOTE_SHARES_PER_USER`.
// Drives the client-side "at capacity" gate in the Share dialog; the backend
// `TooManyShares` rejection remains the source of truth.
export const MAX_PERSONAL_NOTE_SHARES_PER_USER = 100;

// Network bonus multiplier
export const NETWORK_BONUS_MULTIPLIER_DEFAULT = 1;

// NFT max filesize limit (10MB)
export const NFT_MAX_FILESIZE_LIMIT = 1024 * 1024 * 10;

// Longest side, in pixels, of the PNG an SVG NFT is drawn into for cards and logos: sharp on a card at 3x pixel density
export const NFT_THUMBNAIL_MAX_SIZE = 512;

// Bounds both the media type check and the SVG load: a host that never answers must neither leave its card empty nor
// hold up the other SVGs, which are drawn one at a time
export const NFT_THUMBNAIL_TIMEOUT_MILLIS = 20_000;

// ZERO ETH address
export const ZERO_ETH_ADDRESS = '0x0000000000000000000000000000000000000000';

// The longest delay a timer holds: a longer one fires at once.
export const MAX_TIMER_DELAY_MILLIS = 2 ** 31 - 1;
