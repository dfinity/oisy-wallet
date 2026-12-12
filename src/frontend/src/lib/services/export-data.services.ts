import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import { toDisplayedErc20Amount } from '$eth/utils/erc20-scaled-ui-amount.utils';
import { loadNextIcTransactionsByOldest } from '$icp/services/ic-transactions.services';
import { isIcrcTokenSupportIcrc3 } from '$icp/services/icrc.services';
import type { LedgerCanisterIdText } from '$icp/types/canister';
import { isTokenIcrc } from '$icp/utils/icrc.utils';
import { WALLET_PAGINATION } from '$lib/constants/app.constants';
import { Currency } from '$lib/enums/currency';
import { PLAUSIBLE_EVENT_RESULT_STATUSES, PLAUSIBLE_EVENT_VALUES } from '$lib/enums/plausible';
import { trackExportData } from '$lib/services/export-data-analytics.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsShow } from '$lib/stores/toasts.store';
import type { ContactUi } from '$lib/types/contact';
import type { Token } from '$lib/types/token';
import type { TokenUi } from '$lib/types/token-ui';
import type { AllTransactionUiWithCmp } from '$lib/types/transaction-ui';
import { consoleError } from '$lib/utils/console.utils';
import { downloadCsv, toCsv } from '$lib/utils/csv.utils';
import {
	BASIC_TOKEN_CSV_COLUMNS,
	BASIC_TRANSACTION_CSV_COLUMNS,
	TOKEN_CSV_COLUMNS,
	TRANSACTION_CSV_COLUMNS,
	buildTokenRows,
	buildTransactionRows,
	sortTokenRows,
	sortTransactionRows,
	type UserAddresses
} from '$lib/utils/export-data.utils';
import { isNetworkIdICP, isNetworkIdSolana } from '$lib/utils/network.utils';
import { loadOlderSolTransactions } from '$sol/services/sol-history-pagers.services';
import { solUnreadableTransactionsStore } from '$sol/stores/sol-unreadable-transactions.store';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { mapNetworkIdToNetwork } from '$sol/utils/network.utils';
import { toDisplayedSolTransaction } from '$sol/utils/sol-scaled-ui-amount-display.utils';
import { isTokenSpl } from '$sol/utils/spl.utils';
import type { Identity } from '@dfinity/agent';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { Nullish } from '@dfinity/zod-schemas';
import { get } from 'svelte/store';

const csvFilename = ({ base, exportedAt }: { base: string; exportedAt: Date }): string => {
	const stamp = exportedAt.toISOString().replace(/[:.]/g, '-').replace(/-+$/, '');
	return `${base}-${stamp}.csv`;
};

export type TokenCsvVariant = 'basic' | 'extended';

const TOKEN_CSV_COLUMNS_BY_VARIANT = {
	basic: BASIC_TOKEN_CSV_COLUMNS,
	extended: TOKEN_CSV_COLUMNS
} as const;

const TOKEN_CSV_FILENAME_BASE_BY_VARIANT = {
	basic: 'oisy-tokens-basic',
	extended: 'oisy-tokens'
} as const;

const TOKEN_CSV_TYPE_BY_VARIANT = {
	basic: PLAUSIBLE_EVENT_VALUES.TOKENS_BASIC,
	extended: PLAUSIBLE_EVENT_VALUES.TOKENS_EXTENDED
} as const;

export const exportTokensCsv = ({
	tokens,
	currency,
	exchangeRateToUsd,
	variant = 'extended'
}: {
	tokens: TokenUi[];
	currency: Currency;
	exchangeRateToUsd: number | null;
	variant?: TokenCsvVariant;
}): boolean => {
	const $i18n = get(i18n);
	const type = TOKEN_CSV_TYPE_BY_VARIANT[variant];

	if (currency !== Currency.USD && isNullish(exchangeRateToUsd)) {
		toastsShow({
			text: $i18n.settings.error.export_exchange_rate_unavailable,
			level: 'error',
			duration: 4000
		});
		trackExportData({
			type,
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR,
			errorCode: 'fx_rate_unavailable'
		});
		return false;
	}

	const exportedAt = new Date();
	// Both variants are sorted by network → symbol → name so the two CSVs line up row by
	// row when opened side by side, and so a human skimming either of them sees tokens
	// grouped naturally by chain.
	const rows = sortTokenRows(buildTokenRows({ tokens, currency, exchangeRateToUsd }));
	const csv = toCsv({ columns: TOKEN_CSV_COLUMNS_BY_VARIANT[variant], rows });

	downloadCsv({
		filename: csvFilename({ base: TOKEN_CSV_FILENAME_BASE_BY_VARIANT[variant], exportedAt }),
		csv
	});

	toastsShow({
		text: $i18n.settings.text.export_tokens_success,
		level: 'success',
		duration: 2000
	});

	trackExportData({
		type,
		resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS
	});

	return true;
};

// Recursively walks the ICP / SOL pagination cursors until each per-token loader signals end.
// BTC and EVM transactions are populated by background workers and don't paginate from the client,
// so we rely on whatever those stores already hold.
const loadAllTransactionsHistory = async ({
	identity,
	tokens
}: {
	identity: Identity;
	tokens: Token[];
}): Promise<void> => {
	const disableLoader: Record<string, boolean> = {};

	// A page that failed is not the end of the history, and exporting after it would hand over a CSV
	// that stops short while reporting success. Collected rather than thrown, so that the loops of the
	// other tokens run as they always have.
	const pageFailures: unknown[] = [];

	const loadOne = async (token: Token): Promise<void> => {
		const {
			id: tokenId,
			network: { id: networkId }
		} = token;
		const key = String(tokenId);

		if (disableLoader[key]) {
			return;
		}

		if (isNetworkIdICP(networkId)) {
			const { success, err } = await loadNextIcTransactionsByOldest({
				minTimestamp: 0,
				owner: identity.getPrincipal(),
				identity,
				maxResults: WALLET_PAGINATION,
				token,
				signalEnd: () => {
					disableLoader[key] = true;
				}
			});

			if (success) {
				await loadOne(token);

				return;
			}

			// Like Solana: a failed page would otherwise end this token's walk quietly, and the CSV would
			// stop short of the history while the export still reported success.
			if (!disableLoader[key] && nonNullish(err)) {
				pageFailures.push(err);
			}

			return;
		}

		// The pager is shared by every token of the network, so the loops of its tokens share its pages,
		// and its end stops all of them.
		if (isNetworkIdSolana(networkId)) {
			const { success, err } = await loadOlderSolTransactions({
				identity,
				token,
				signalEnd: () => {
					disableLoader[key] = true;
				}
			});

			if (success) {
				await loadOne(token);

				return;
			}

			// Only a failed page carries an error: the end comes through `signalEnd`.
			if (!disableLoader[key] && nonNullish(err)) {
				pageFailures.push(err);
			}
		}
	};

	await Promise.allSettled(tokens.map(loadOne));

	if (pageFailures.length > 0) {
		throw pageFailures[0];
	}

	// The Solana pager resolves a page that holds a transaction it cannot load and leaves that
	// transaction out, so the CSV would stop short of it just as after a failed page. The wallet worker
	// or an earlier scroll may have met it before this walk did, so the store is read, not this walk's
	// pages.
	const unreadable = get(solUnreadableTransactionsStore);

	const tokensMissingTransactions = tokens.filter(({ id }) => (unreadable[id] ?? []).length > 0);

	if (tokensMissingTransactions.length > 0) {
		throw new Error(
			`Transactions left out of the history of ${tokensMissingTransactions.length} token(s)`
		);
	}
};

// The ICRC ledgers whose rows have no mapper link and that serve ICRC-3 blocks. A ledger that
// cannot be asked counts as not serving them: its rows keep an empty explorer cell.
const loadIcrc3LedgerCanisterIds = async ({
	identity,
	transactions
}: {
	identity: Identity;
	transactions: AllTransactionUiWithCmp[];
}): Promise<Set<LedgerCanisterIdText>> => {
	const ledgerCanisterIds = new Set(
		transactions.flatMap((entry) =>
			entry.component === 'ic' &&
			isNullish(entry.transaction.txExplorerUrl) &&
			isTokenIcrc(entry.token)
				? [entry.token.ledgerCanisterId]
				: []
		)
	);

	const results = await Promise.allSettled(
		[...ledgerCanisterIds].map(async (ledgerCanisterId) => ({
			ledgerCanisterId,
			supported: await isIcrcTokenSupportIcrc3({ identity, ledgerCanisterId })
		}))
	);

	return new Set(
		results.flatMap((result) =>
			result.status === 'fulfilled' && result.value.supported ? [result.value.ledgerCanisterId] : []
		)
	);
};

export type TransactionCsvVariant = 'basic' | 'extended';

const TRANSACTION_CSV_COLUMNS_BY_VARIANT = {
	basic: BASIC_TRANSACTION_CSV_COLUMNS,
	extended: TRANSACTION_CSV_COLUMNS
} as const;

const TRANSACTION_CSV_FILENAME_BASE_BY_VARIANT = {
	basic: 'oisy-transactions-basic',
	extended: 'oisy-transactions'
} as const;

const TRANSACTION_CSV_TYPE_BY_VARIANT = {
	basic: PLAUSIBLE_EVENT_VALUES.TRANSACTIONS_BASIC,
	extended: PLAUSIBLE_EVENT_VALUES.TRANSACTIONS_EXTENDED
} as const;

// A Solana or EVM record keeps the raw amounts the chain states. The file states each amount as the
// app shows it: scaled, for a token with a scaled UI amount.
const toExportedTransaction = (entry: AllTransactionUiWithCmp): AllTransactionUiWithCmp => {
	if (entry.component === 'ethereum') {
		return {
			...entry,
			transaction: {
				...entry.transaction,
				value: toDisplayedErc20Amount({
					amount: entry.transaction.value,
					token: entry.token,
					scaledUiAmounts: get(erc20ScaledUiAmountStore)
				})
			}
		};
	}

	if (entry.component !== 'solana') {
		return entry;
	}

	const network = mapNetworkIdToNetwork(entry.token.network.id);

	return {
		...entry,
		transaction: toDisplayedSolTransaction({
			transaction: entry.transaction,
			tokenAddress: isTokenSpl(entry.token) ? entry.token.address : undefined,
			scaledUiAmounts: nonNullish(network) ? get(splScaledUiAmountStore)[network] : undefined
		})
	};
};

export const exportTransactionsCsv = async ({
	identity,
	tokens,
	buildTransactions,
	userAddresses,
	nativeSymbolByNetworkId,
	contacts,
	variant = 'extended'
}: {
	identity: Nullish<Identity>;
	tokens: Token[];
	buildTransactions: () => AllTransactionUiWithCmp[];
	userAddresses: UserAddresses;
	nativeSymbolByNetworkId: Parameters<typeof buildTransactionRows>[0]['nativeSymbolByNetworkId'];
	contacts: ContactUi[];
	variant?: TransactionCsvVariant;
}): Promise<boolean> => {
	const $i18n = get(i18n);
	const type = TRANSACTION_CSV_TYPE_BY_VARIANT[variant];

	if (isNullish(identity)) {
		trackExportData({
			type,
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR,
			errorCode: 'no_identity'
		});
		return false;
	}

	try {
		await loadAllTransactionsHistory({ identity, tokens });

		const transactions = buildTransactions().map(toExportedTransaction);
		// Only the Extended variant has an explorer column.
		const icrc3LedgerCanisterIds =
			variant === 'extended'
				? await loadIcrc3LedgerCanisterIds({ identity, transactions })
				: new Set<LedgerCanisterIdText>();
		const exportedAt = new Date();
		// Both transactions variants share the same sort (newest first, tie-breaks on token
		// and direction) so opening Basic and Extended side by side shows the rows lined
		// up position-for-position.
		const rows = sortTransactionRows(
			buildTransactionRows({
				transactions,
				userAddresses,
				nativeSymbolByNetworkId,
				contacts,
				icrc3LedgerCanisterIds,
				exportedAt
			})
		);
		const csv = toCsv({ columns: TRANSACTION_CSV_COLUMNS_BY_VARIANT[variant], rows });

		downloadCsv({
			filename: csvFilename({
				base: TRANSACTION_CSV_FILENAME_BASE_BY_VARIANT[variant],
				exportedAt
			}),
			csv
		});

		toastsShow({
			text: $i18n.settings.text.export_transactions_success,
			level: 'success',
			duration: 2000
		});

		trackExportData({
			type,
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS
		});

		return true;
	} catch (error: unknown) {
		consoleError(error);
		toastsShow({
			text: $i18n.settings.error.export_failed,
			level: 'error',
			duration: 4000
		});
		trackExportData({
			type,
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.ERROR,
			errorCode: 'build_failed',
			error: error instanceof Error ? error.message : String(error)
		});
		return false;
	}
};
