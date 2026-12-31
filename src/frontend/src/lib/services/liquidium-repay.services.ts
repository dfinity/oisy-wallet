import { isDefinitiveBtcBroadcastRefusal } from '$btc/utils/btc-send.utils';
import { alchemyProviders } from '$eth/providers/alchemy.providers';
import { reloadEthereumBalance } from '$eth/services/eth-balance.services';
import type { EthAddress, OptionEthAddress } from '$eth/types/address';
import { isDefinitiveTransactionRefusal } from '$eth/utils/eth-error.utils';
import { liquidiumClient } from '$lib/api/liquidium.api';
import { TRACK_COUNT_LIQUIDIUM_SUBMITTED } from '$lib/constants/analytics.constants';
import { ZERO } from '$lib/constants/app.constants';
import { LIQUIDIUM_REPAY_LEASE_RENEWAL_MILLIS } from '$lib/constants/liquidium.constants';
import { ProgressStepsLiquidiumRepay } from '$lib/enums/progress-steps';
import {
	createActiveUserTransaction,
	deleteActiveUserTransaction,
	deleteUnbroadcastActiveUserTransaction,
	updateActiveUserTransaction
} from '$lib/services/active-user-transactions.services';
import { trackEvent } from '$lib/services/analytics.services';
import { loadLiquidiumSupplyFlow } from '$lib/services/liquidium.services';
import { balancesStore, type BalancesData } from '$lib/stores/balances.store';
import type { CertifiedStoreData } from '$lib/stores/certified.store';
import {
	liquidiumUnminedRepaysStore,
	type LiquidiumUnminedRepaysData
} from '$lib/stores/liquidium-unmined-repays.store';
import type { OptionBalance } from '$lib/types/balance';
import { LiquidiumSolTransferRefusedError } from '$lib/types/errors';
import type { NullishIdentity } from '$lib/types/identity';
import type { LiquidiumPortfolio, LiquidiumReserve } from '$lib/types/liquidium';
import {
	LIQUIDIUM_EXTERNAL_REF_KEYS,
	type LiquidiumExternalRefKey,
	type LiquidiumSolBlockhash
} from '$lib/types/liquidium-active-tx';
import type { Token, TokenId } from '$lib/types/token';
import { isActiveUserTransactionError } from '$lib/utils/active-user-transactions.utils';
import { consoleError } from '$lib/utils/console.utils';
import {
	liquidiumTrackingMetadata,
	toLiquidiumExternalRefs
} from '$lib/utils/liquidium-active-tx.utils';
import {
	liquidiumAssetTokenId,
	liquidiumProjectedHealthAfterRepayPercent
} from '$lib/utils/liquidium.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import { Chain, SupplyAction, type SupplyTarget } from '@liquidium/client';
import { get } from 'svelte/store';

export interface LiquidiumRepayPreview {
	projectedHealthPercent: number;
}

// Full outstanding debt (accrued interest included) plus the SDK's small buffer, in base units, for
// the "Max (full debt)" shortcut. `null` when the user has no profile yet (should not happen for a
// position that already carries debt, but guarded so callers can no-op gracefully).
export const getLiquidiumMaxRepayAmount = async ({
	identity,
	ethAddress,
	poolId
}: {
	identity: NullishIdentity;
	ethAddress: OptionEthAddress;
	poolId: string;
}): Promise<bigint | null> => {
	if (isNullish(identity) || isNullish(ethAddress)) {
		return null;
	}

	const { accounts, positions } = liquidiumClient({ identity });

	const profileId = await accounts.getProfileId(ethAddress);

	if (isNullish(profileId)) {
		return null;
	}

	const { amount } = await positions.getMaxRepayAmount(profileId, poolId);

	return amount;
};

// USD value of this position's lifetime borrow interest, derived from the reserve's own price basis
// (it shares the asset price with the debt, so this scales consistently with `borrowedUsd`).
// Informational: it is already part of `borrowedUsd`.
export const liquidiumDebtInterestUsd = (reserve: LiquidiumReserve): number =>
	reserve.borrowed > ZERO
		? (Number(reserve.debtInterest ?? ZERO) / Number(reserve.borrowed)) * reserve.borrowedUsd
		: 0;

// Repaying reduces debt, so the projected health moves toward 100% (aggregate, portfolio-based).
// The per-position debt breakdown is rendered by `LiquidiumRepayDebtRows`, not here.
export const computeLiquidiumRepayPreview = ({
	portfolio,
	repayUsd
}: {
	portfolio: LiquidiumPortfolio;
	repayUsd: number;
}): LiquidiumRepayPreview => ({
	projectedHealthPercent: liquidiumProjectedHealthAfterRepayPercent({
		totalCollateralUsd: portfolio.totalSuppliedUsd,
		totalDebtUsd: portfolio.totalBorrowedUsd,
		repayUsd,
		weightedLiquidationThresholdBps: portfolio.weightedLiquidationThresholdBps
	})
});

// Pending repays already cover the whole debt: nothing is left to repay until they settle. The net
// cap rarely lands on exactly zero (interest accrued since the pending repay was quoted leaves dust
// that its own buffer already covers), so the debt itself is checked too (`borrowed` already
// includes the accrued interest). Shared by the form, the Review step and the broadcast guard so
// every gate agrees on "nothing left to repay".
export const liquidiumPendingCoversDebt = ({
	pendingRepay,
	maxRepay,
	reserve
}: {
	pendingRepay: bigint;
	maxRepay: bigint | undefined;
	reserve: LiquidiumReserve;
}): boolean => pendingRepay > ZERO && (maxRepay === ZERO || pendingRepay >= reserve.borrowed);

// Why `amount` can no longer be repaid under the cap, or `undefined` when it can. Review can
// outlive the cap it was entered under (a repay that settles clears and refetches it; a new pending
// one lowers it), so the wizards re-check at the point of broadcast rather than trust the form.
export const liquidiumRepayCapError = ({
	amount,
	maxRepay,
	pendingRepay,
	reserve,
	i18n
}: {
	amount: bigint;
	maxRepay: bigint | undefined;
	pendingRepay: bigint;
	reserve: LiquidiumReserve;
	i18n: I18n;
}): Error | undefined =>
	isNullish(maxRepay)
		? new Error(i18n.liquidium.text.repay_debt_unavailable)
		: liquidiumPendingCoversDebt({ pendingRepay, maxRepay, reserve })
			? new Error(i18n.liquidium.text.repay_pending_covers_debt)
			: amount > maxRepay
				? new Error(i18n.liquidium.text.repay_exceeds_debt)
				: undefined;

// The balance the repay form spends from is read at the latest block, so an Ethereum transfer just
// broadcast is still in it until it is mined and the balance reloaded. A second repay in that
// window can spend it again, and the chain reverts that one. Its gas is still in the balance of
// `feeToken`, the network's native token, the same way. The transfer's `amount` and the most its
// gas can cost (`gasFee`) are held back for that long; a wait that fails (dropped, replaced, timed
// out) releases them to the balance poll. `unmined` are the balances from before the transfer was
// sent, to tell a reload that has it from one that does not: by the time the send returns, the
// transfer can already be mined and the balances reloaded.
export const holdLiquidiumRepayUntilMined = async ({
	hash,
	token,
	amount,
	feeToken,
	gasFee,
	unmined
}: {
	hash: string;
	token: Token;
	amount: bigint;
	feeToken: Token;
	gasFee: bigint;
	unmined: CertifiedStoreData<BalancesData>;
}): Promise<void> => {
	liquidiumUnminedRepaysStore.add({
		hash,
		holds: [
			{ tokenId: token.id, amount },
			{ tokenId: feeToken.id, amount: gasFee }
		]
	});

	try {
		const status = await alchemyProviders(token.network.id).wait(hash);

		// A reverted transfer moves no value, only its gas, and a replaced one moves neither, while the
		// transaction that took its nonce pays gas from the same native balance. The sent token's
		// balance stays as it was, so only the gas is still held, until the native balance has changed.
		const transferred = status === 'success';

		if (!transferred) {
			liquidiumUnminedRepaysStore.add({ hash, holds: [{ tokenId: feeToken.id, amount: gasFee }] });
		}

		const tokens = !transferred || feeToken.id === token.id ? [feeToken] : [token, feeToken];

		const reloads = await Promise.all(
			tokens.map(async (reloadToken) => ({
				tokenId: reloadToken.id,
				...(await reloadEthereumBalance(reloadToken))
			}))
		);

		await balancesChanged({
			tokenIds: reloads.filter(({ success }) => success).map(({ tokenId }) => tokenId),
			unmined
		});
	} finally {
		liquidiumUnminedRepaysStore.remove(hash);
	}
};

// A reload does not prove the store has the mined balance: `reloadEthereumBalance` stores it through
// `batchSet`, which only lands on the next animation frame (not at all while the tab is hidden),
// and it reads Infura, which can still be a block behind the receipt from Alchemy. The transfer
// always changes the balances it holds, by its value or its gas, so this resolves once every one of
// `tokenIds` has a balance in the store other than in `unmined`. A reload that still has the old
// balance leaves the hold to the balance poll.
const balancesChanged = async ({
	tokenIds,
	unmined
}: {
	tokenIds: TokenId[];
	unmined: CertifiedStoreData<BalancesData>;
}): Promise<void> => {
	const changed = (balances: CertifiedStoreData<BalancesData>): boolean =>
		tokenIds.every((tokenId) => balances?.[tokenId]?.data !== unmined?.[tokenId]?.data);

	if (changed(get(balancesStore))) {
		return;
	}

	await new Promise<void>((resolve) => {
		const unsubscribe = balancesStore.subscribe((balances) => {
			if (changed(balances)) {
				unsubscribe();
				resolve();
			}
		});
	});
};

// What a repay can still spend of `balance` while unmined repays hold some of `tokenId` (value or
// gas) back: all of it for the balance check (`spendable`), and what is left after the fees the
// form reserves from it for "Max" (`maxSpendable`). With nothing held `maxSpendable` is
// `undefined`, since the form's own reservation from the balance is then the same.
export const liquidiumRepaySpendable = ({
	balance,
	tokenId,
	unminedRepays,
	reserved
}: {
	balance: OptionBalance;
	tokenId: TokenId;
	unminedRepays: LiquidiumUnminedRepaysData;
	reserved?: bigint;
}): { spendable: OptionBalance; maxSpendable?: bigint } => {
	const held = Object.values(unminedRepays)
		.flat()
		.reduce(
			(sum, { tokenId: heldTokenId, amount }) => (heldTokenId === tokenId ? sum + amount : sum),
			ZERO
		);

	if (isNullish(balance) || held === ZERO) {
		return { spendable: balance };
	}

	const spendable = balance > held ? balance - held : ZERO;

	if (isNullish(reserved)) {
		return { spendable };
	}

	return { spendable, maxSpendable: spendable > reserved ? spendable - reserved : ZERO };
};

// Broadcasts `amount` base units (gross = repay + provider fee) to the native target and returns
// the txid the AUT poller correlates on. Implemented by the wizard (per-chain fee/UTXO machinery).
//
// A transport that knows its txid before broadcasting (BTC through the backend, native SOL,
// Ethereum) calls `beforeBroadcast` with it, and broadcasts nothing if that rejects. Its failures
// then say whether anything can have gone out.
export type LiquidiumRepayBroadcast = (params: {
	target: SupplyTarget;
	amount: bigint;
	beforeBroadcast: (params: {
		txid: string;
		solBlockhash?: LiquidiumSolBlockhash;
		ethNonce?: number;
	}) => Promise<void>;
}) => Promise<string>;

// Repays `amount` (base units) of `asset`'s debt: resolve profile → record an AUT → broadcast the
// transfer → add its txid to the AUT, so the modal can close before settlement. Repaying is an
// inflow on the supply path (`SupplyAction.repayment`), so this mirrors `executeLiquidiumSupply`
// except for when the AUT is recorded — we drive the transfer rail and broadcast to the flat
// `SupplyTarget` address, and the protocol deducts its inflow fee from the inflow, so we transfer
// `amount + inflowFee` to credit the net `amount` against the debt.
export const executeLiquidiumRepay = async ({
	identity,
	ethAddress,
	poolId,
	chain,
	asset,
	amount,
	inflowFee,
	displayAmount,
	progressStep,
	broadcast,
	progress,
	otherWalletsAccepted
}: {
	identity: Identity;
	ethAddress: EthAddress;
	poolId: string;
	chain: Chain;
	asset: string;
	amount: bigint;
	inflowFee: bigint;
	displayAmount: string;
	progressStep?: string;
	broadcast: LiquidiumRepayBroadcast;
	progress?: (step: ProgressStepsLiquidiumRepay) => void;
	// The user confirmed on a review that warned that the profile has other wallets.
	otherWalletsAccepted?: boolean;
}): Promise<void> => {
	progress?.(ProgressStepsLiquidiumRepay.INITIALIZATION);

	const { profileId, flow } = await loadLiquidiumSupplyFlow({
		identity,
		ethAddress,
		poolId,
		chain,
		asset,
		action: SupplyAction.repayment,
		otherWalletsAccepted
	});

	progress?.(ProgressStepsLiquidiumRepay.TRANSFER);

	const id = crypto.randomUUID();

	const refs: Partial<Record<LiquidiumExternalRefKey, string>> = {
		[LIQUIDIUM_EXTERNAL_REF_KEYS.PROFILE_ID]: profileId,
		[LIQUIDIUM_EXTERNAL_REF_KEYS.CHAIN]: chain,
		[LIQUIDIUM_EXTERNAL_REF_KEYS.AMOUNT]: displayAmount,
		[LIQUIDIUM_EXTERNAL_REF_KEYS.ASSET_SYMBOL]: asset
	};

	// For a row whose repay sent nothing: until it is gone it counts as a pending repay and lowers
	// the repay max. Best-effort, because a row a failed delete leaves behind never gets a txid, and
	// the poller drops it once nobody has written it for the grace period.
	const deleteRow = async () => {
		try {
			await deleteActiveUserTransaction({ identity, id });
		} catch (err: unknown) {
			consoleError(err);
		}
	};

	const createRow = (rowRefs: Partial<Record<LiquidiumExternalRefKey, string>>) =>
		createActiveUserTransaction({
			identity,
			id,
			data: {
				Liquidium: {
					token: liquidiumAssetTokenId(asset),
					action: { Repay: null },
					pool_id: poolId,
					amount
				}
			},
			...(nonNullish(progressStep) ? { progressStep } : {}),
			externalRefs: toLiquidiumExternalRefs(rowRefs)
		});

	// Before the broadcast: the row is what nets this repay out of the repay max until it settles,
	// so a repay that cannot be recorded is not sent. Sent anyway, nothing would count it, and a
	// second full repay could reach Liquidium with no debt left to apply it to.
	try {
		await createRow(refs);
	} catch (err: unknown) {
		// The backend may have committed the row all the same, if only its answer was lost.
		await deleteRow();

		throw err;
	}

	// The poller drops a row without a txid that nobody has written for its grace period, and a
	// broadcast can outlast that (a BTC send awaits a canister call with no deadline). A write with
	// no fields still moves the row's `updated_at_ns`, which is what the poller watches, here and in
	// any other tab.
	const renewLease = async () => {
		try {
			await updateActiveUserTransaction({ identity, id });
		} catch (err: unknown) {
			consoleError(err);
		}
	};

	const lease = setInterval(renewLease, LIQUIDIUM_REPAY_LEASE_RENEWAL_MILLIS);

	// The txid `beforeBroadcast` wrote, which only a transport that knows its txid before broadcasting
	// calls: the row then carries the txid, so the poller keeps it, and from there the transfer can go
	// out.
	let recordedTxid: string | undefined;
	// Set before the write: one that committed but whose answer was lost leaves the txid on the row
	// all the same.
	let txidWriteAttempted = false;
	// What the poller needs to tell a transfer that will never land: a native SOL transfer's
	// blockhash and its valid slot, an Ethereum transfer's nonce. Every later write replaces the refs
	// wholesale, so they go along with each.
	let transferRefs: Partial<Record<LiquidiumExternalRefKey, string>> = {};

	const recordTxid = async ({
		txid: signedTxid,
		solBlockhash,
		ethNonce
	}: {
		txid: string;
		solBlockhash?: LiquidiumSolBlockhash;
		ethNonce?: number;
	}) => {
		txidWriteAttempted = true;

		transferRefs = {
			...(nonNullish(solBlockhash)
				? {
						[LIQUIDIUM_EXTERNAL_REF_KEYS.SOL_BLOCKHASH]: solBlockhash.blockhash,
						[LIQUIDIUM_EXTERNAL_REF_KEYS.SOL_BLOCKHASH_SLOT]: `${solBlockhash.slot}`
					}
				: {}),
			...(nonNullish(ethNonce) ? { [LIQUIDIUM_EXTERNAL_REF_KEYS.ETH_NONCE]: `${ethNonce}` } : {})
		};

		await updateActiveUserTransaction({
			identity,
			id,
			externalRefs: toLiquidiumExternalRefs({
				...refs,
				...transferRefs,
				[LIQUIDIUM_EXTERNAL_REF_KEYS.TXID]: signedTxid
			})
		});

		recordedTxid = signedTxid;
	};

	// Writes the txid of a transfer that may have gone out, with the other refs, as `external_refs` is
	// replaced wholesale. Written again when the transport already wrote it before the broadcast: a
	// poller in another tab may have read the row without it and deleted it just after, its delete
	// not being conditional on what it read. A row it deleted answers `NotFound` here and is
	// recreated. Best-effort, as the transfer may have gone out whatever this write answers.
	const recordSent = async (sentTxid: string) => {
		const sentRefs = { ...refs, ...transferRefs, [LIQUIDIUM_EXTERNAL_REF_KEYS.TXID]: sentTxid };

		try {
			await updateActiveUserTransaction({
				identity,
				id,
				externalRefs: toLiquidiumExternalRefs(sentRefs)
			});
		} catch (err: unknown) {
			consoleError(err);

			// Gone: a poller took the row for abandoned, every renewal having been lost for the grace
			// period. The repay was sent, or may have been, so it is recorded again under the same id, to
			// keep counting until it settles.
			if (isActiveUserTransactionError(err) && 'NotFound' in err) {
				try {
					await createRow(sentRefs);
				} catch (createErr: unknown) {
					consoleError(createErr);
				}
			}
		}
	};

	let txid: string;

	try {
		// Gross transfer = net repayment + provider inflow fee (deducted on arrival).
		txid = await broadcast({
			target: flow.target,
			amount: amount + inflowFee,
			beforeBroadcast: recordTxid
		});
	} catch (err: unknown) {
		clearInterval(lease);

		// Before the broadcast, or through a transport that cannot tell, the failure is taken as not
		// sent, as the wizard reports it. Once the broadcast began, only a refusal outright proves
		// nothing went out: otherwise the row stays, and the repay keeps counting against the max
		// until it settles, so a second full repay cannot follow it.
		const sentNothing =
			isNullish(recordedTxid) ||
			isDefinitiveBtcBroadcastRefusal(err) ||
			err instanceof LiquidiumSolTransferRefusedError ||
			(chain === Chain.ETH && isDefinitiveTransactionRefusal(err));

		if (sentNothing && txidWriteAttempted) {
			// The row may carry the txid, written or committed with its answer lost, and the poller's
			// cleanup of rows without one could not remove it, so the delete is retried.
			await deleteUnbroadcastActiveUserTransaction({ identity, id });
		} else if (sentNothing) {
			await deleteRow();
		} else if (nonNullish(recordedTxid)) {
			// The row stays, so it is restored should a poller in another tab have deleted it.
			await recordSent(recordedTxid);
		}

		throw err;
	}

	clearInterval(lease);

	// Submitted on-chain; success/error events fire from the AUT poller once it settles.
	trackEvent({
		name: TRACK_COUNT_LIQUIDIUM_SUBMITTED,
		metadata: liquidiumTrackingMetadata({
			action: 'repay',
			token: asset,
			tokenAmount: displayAmount
		})
	});

	progress?.(ProgressStepsLiquidiumRepay.REGISTER);

	// Point of no return: the txid write and the SDK submit (a txid indexing hint) are both
	// best-effort and independent (each its own try/catch). Neither fails the repay: the protocol
	// detects the inflow on-chain regardless and positions self-heal from `client.positions`
	// (mirrors the Supply flow).
	//
	// The txid first: it is what the poller correlates the row on, and a row still without one once
	// the grace period is over is dropped.
	await recordSent(txid);

	try {
		await flow.submit({ txid });
	} catch (err: unknown) {
		consoleError(err);
	}

	progress?.(ProgressStepsLiquidiumRepay.DONE);
};
