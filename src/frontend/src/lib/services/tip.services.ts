import type { MyTip, PublicTip, TipClaim, TipDetails } from '$declarations/backend/backend.did';
import { approve } from '$icp/api/icrc-ledger.api';
import {
	cancelTip as cancelTipApi,
	claimTip as claimTipApi,
	createTip as createTipApi,
	getMyTips,
	getTip,
	getTipDetails,
	getTipSecret,
	setTipSecret
} from '$lib/api/backend.api';
import { BACKEND_CANISTER_ID, ZERO } from '$lib/constants/app.constants';
import { ProgressStepsTip } from '$lib/enums/progress-steps';
import {
	claimCodeHash,
	claimKey,
	generateClaimCode,
	generateTipId,
	signClaim,
	tipSpenderSubaccount
} from '$lib/services/tip.crypto';
import {
	decryptClaimCode,
	deriveTipKeyMaterial,
	encryptClaimCodeWithKey
} from '$lib/services/tip.vetkeys';
import type { CanisterIdText } from '$lib/types/canister';
import type { TipClaimProof } from '$lib/types/tip';
import { consoleError, consoleWarn } from '$lib/utils/console.utils';
import { extractIIDelegationChain } from '$lib/utils/delegation.utils';
import { fromNullable, isNullish, nonNullish, toNullable } from '@dfinity/utils';
import type { DerivedKeyMaterial } from '@dfinity/vetkeys';
import { AnonymousIdentity, type Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';

/** The recipient route a tip link points at. */
const TIP_LINK_PATH = '/tip';

/** The fragment key carrying the claim code, e.g. `#c=Ab3…`. */
const CLAIM_CODE_FRAGMENT_KEY = 'c';

/** The fragment key carrying the tip id, e.g. `#i=tip-7…`. */
const TIP_ID_FRAGMENT_KEY = 'i';

/**
 * The two values that identify a tip, generated before anything is sent
 * anywhere.
 *
 * Held by the caller rather than generated inside {@link reserveTip} so that a
 * retry can reuse them — which is what makes creating a tip idempotent. See
 * {@link reserveTip}.
 */
export interface TipDraft {
	tipId: string;
	claimCode: string;
}

export const newTipDraft = (): TipDraft => ({
	tipId: generateTipId(),
	claimCode: generateClaimCode()
});

/**
 * The canonical claim path, fragment included.
 *
 * Split out of {@link buildTipLink} so the legacy `/tip/<id>` route can forward
 * to it without restating the fragment's shape. There is one claim surface, and
 * only this function knows how to address it.
 *
 * The code is optional because a forwarded link may not carry one: a fragment
 * that was truncated on the way still deserves to reach the page that can say so
 * properly, rather than being dropped here.
 */
export const buildTipClaimPath = ({
	tipId,
	claimCode
}: {
	tipId: string;
	claimCode?: string;
}): string => {
	const fragment = new URLSearchParams({ [TIP_ID_FRAGMENT_KEY]: tipId });

	if (nonNullish(claimCode)) {
		fragment.set(CLAIM_CODE_FRAGMENT_KEY, claimCode);
	}

	// `URLSearchParams` percent-encodes what it must and leaves the rest alone,
	// which matters here: the ids and codes are URL-safe base64, and escaping
	// their `-` and `_` would change the value the page reads back.
	return `${TIP_LINK_PATH}#${fragment}`;
};

/**
 * The shareable link. The claim code goes in the **fragment**, which browsers
 * never send to a server — so the code reaches the recipient without ever
 * touching the canister or any log along the way.
 */
export const buildTipLink = ({ tipId, claimCode }: TipDraft): string =>
	`${window.location.origin}${buildTipClaimPath({ tipId, claimCode })}`;

/**
 * Reads a value back out of a link fragment, tolerating a leading `#` and other
 * fragment parameters. Returns `undefined` for a missing or empty value — which
 * is the "link was truncated on the way here" case, not an error worth throwing
 * over.
 */
const parseFragmentKey = ({
	fragment,
	key
}: {
	fragment: string;
	key: string;
}): string | undefined => {
	const params = new URLSearchParams(fragment.startsWith('#') ? fragment.slice(1) : fragment);
	const value = params.get(key);
	return value === null || value === '' ? undefined : value;
};

/**
 * Reads the tip id back out of a link fragment.
 *
 * The id lives in the fragment rather than the path so that the shared URL is
 * plain `/tip` — a path that can be prerendered, which is the only way the link
 * gets its own preview card. A crawler fetching `/tip` for a preview cannot see
 * either value, and neither can the boundary node: the fragment is the one part
 * of a URL a browser never puts on the wire.
 */
export const parseTipIdFromFragment = (fragment: string): string | undefined =>
	parseFragmentKey({ fragment, key: TIP_ID_FRAGMENT_KEY });

/**
 * Reads the claim code back out of a link fragment.
 */
export const parseClaimCodeFromFragment = (fragment: string): string | undefined =>
	parseFragmentKey({ fragment, key: CLAIM_CODE_FRAGMENT_KEY });

/**
 * The ledger's own reason for refusing an approve, dug out of the client
 * library's error.
 *
 * `IcrcTransferError` carries the candid variant on `errorType` and then reports
 * a fixed message that names none of it. This reads the variant's key back out —
 * `InsufficientFunds`, `BadFee`, `AllowanceChanged`, `Duplicate`, `TooOld`,
 * `CreatedInFuture`, `Expired`, `TemporarilyUnavailable`, `GenericError` — along
 * with whatever the variant carries, since the payload is the useful half
 * (`InsufficientFunds` reports the balance, `BadFee` the expected fee).
 */
const approveRefusal = (err: unknown): string => {
	const errorType = (err as { errorType?: unknown })?.errorType;

	if (isNullish(errorType) || typeof errorType !== 'object') {
		return err instanceof Error ? err.message : `${err}`;
	}

	const [variant] = Object.entries(errorType as Record<string, unknown>);

	if (isNullish(variant)) {
		return 'unrecognised ledger error';
	}

	const [name, payload] = variant;

	return `${name} ${JSON.stringify(payload, (_, value) => (typeof value === 'bigint' ? `${value}` : value))}`;
};

/**
 * The rate limit a tip call ran into, if that is why it failed.
 *
 * Every tips endpoint answers `TipError::RateLimited(RateLimitError)` carrying
 * the ceiling it enforces and the window it enforces it over, and nothing on
 * this side was reading it — so being turned away looked exactly like the call
 * failing, and every screen said "try again", which is the one thing that
 * cannot work while a limit is still in force.
 *
 * The vetKey derivation is the limit most likely to be met in ordinary use: it
 * is metered at roughly 26 billion cycles a call, so its per-caller ceiling is
 * deliberately low and a sender recovering several links in a row can reach it
 * without doing anything wrong.
 */
export const tipRateLimit = (
	err: unknown
): { maxCalls: number; windowSeconds: bigint } | undefined => {
	const limit = (err as { RateLimited?: { max_calls?: number; window_ns?: bigint } })?.RateLimited;

	if (isNullish(limit) || isNullish(limit.max_calls) || isNullish(limit.window_ns)) {
		return undefined;
	}

	return {
		maxCalls: limit.max_calls,
		// Nanoseconds are the canister's unit, not a unit anyone can be told to
		// wait in.
		windowSeconds: limit.window_ns / 1_000_000_000n
	};
};

/**
 * Whether a tip call was refused because the id is already taken.
 *
 * `DuplicateTipId` is a unit variant, so the key has to be probed rather than
 * its value — `null` is what a match looks like, and a truthiness check would
 * read it as absent.
 */
const isDuplicateTipId = (err: unknown): boolean =>
	nonNullish(err) && typeof err === 'object' && 'DuplicateTipId' in err;

/**
 * The `create_tip` refusals a retry should keep its allowance for.
 *
 * A denylist rather than a list of refusals that clean up, and the inversion is
 * the point. Every error `create_tip` returns is decided before `store_tip`:
 * the id, claim-code, message and expiry validators, the duplicate check, the
 * fee and allowance lookups, the coverage and cap checks — all of them return
 * early, so a decoded `TipError` means nothing was written. Enumerating the
 * cleanup cases instead meant a variant added later silently kept its
 * allowance, which is exactly how `MessageTooLong` was missed.
 *
 * So these two are excluded on purpose, not for safety:
 *
 * - `RateLimited` is transient. The sender retries with the same draft and the
 *   allowance is still the right one; revoking would cost a fee and force a
 *   second approve for nothing.
 * - `InternalError` says the canister broke rather than that it wrote nothing,
 *   which is the one answer not to reason from.
 *
 * A transport failure never reaches here: `createTip` throws the decoded
 * variant for a canister rejection and an `Error` otherwise, and a lost reply
 * is precisely when the tip may exist — revoking then would strip the allowance
 * from a live, claimable tip.
 */
const CREATE_REFUSALS_KEEPING_THE_ALLOWANCE = ['RateLimited', 'InternalError'] as const;

const leavesNoTip = (err: unknown): boolean =>
	nonNullish(err) &&
	typeof err === 'object' &&
	!CREATE_REFUSALS_KEEPING_THE_ALLOWANCE.some((variant) => variant in err) &&
	// A bare `Error` has no variant key at all; only a decoded `TipError` proves
	// the canister answered.
	Object.keys(err).length > 0 &&
	!(err instanceof Error);

/**
 * Gives back an allowance that is now backing nothing.
 *
 * Best-effort on purpose: the caller is already reporting a failed reservation,
 * and the original reason is more useful to the sender than "and the cleanup
 * also failed". A revoke that does not land leaves the allowance to lapse at its
 * own deadline, which is what used to happen to every one of these.
 */
const revokeTipAllowance = async ({
	identity,
	ledgerCanisterId,
	tipId
}: {
	identity: Identity;
	ledgerCanisterId: CanisterIdText;
	tipId: string;
}): Promise<void> => {
	try {
		await approve({
			identity,
			ledgerCanisterId,
			amount: ZERO,
			spender: {
				owner: Principal.fromText(BACKEND_CANISTER_ID),
				subaccount: await tipSpenderSubaccount(tipId)
			},
			// An allowance of zero has nothing to expire; the ledger still wants the
			// field, so this mirrors what `cancelTip` passes.
			expiresAt: BigInt(Date.now()) * 1_000_000n + 60_000_000_000n
		});
	} catch (err: unknown) {
		consoleWarn('Could not give back the allowance for a tip that was never created', err);
	}
};

/** How long to wait before the one retry of the claim-code write. */
const SECRET_RETRY_DELAY_MS = 1_500;

/**
 * Stores the recoverable copy of a claim code, and says whether it worked.
 *
 * Deliberately after the tip exists, and it never throws: the reservation has
 * already succeeded, so a failure here must not look like a failed tip. But it
 * is no longer silent either. It returns `false` so the caller can tell the
 * sender to copy the link now, which is the only moment the link still exists —
 * a failure here used to cost that tip its recoverable link permanently, with
 * nothing on screen and only a console line to say so.
 *
 * Retried once, because the causes seen in the wild are transient: a boundary
 * node returning 503, or a rate limit that a moment's wait clears. Only once,
 * and only the write: a derivation that fails may have spent a metered vetKD
 * call, and hammering a metered endpoint is how a blip becomes an outage.
 *
 * Takes the key material as a promise rather than deriving its own, because
 * {@link reserveTip} starts that derivation before the approve — see there. The
 * promise is awaited here and nowhere else, so a rejection is still observed
 * exactly once and still costs one derivation.
 */
const storeClaimCode = async ({
	identity,
	draft,
	keyMaterial
}: {
	identity: Identity;
	draft: TipDraft;
	keyMaterial: Promise<DerivedKeyMaterial>;
}): Promise<boolean> => {
	// Encrypted once, outside the retry. The comment above always said the retry
	// was "only the write", but the derivation sat inside `attempt` and went
	// round again with it — so a vetKD failure re-spent a metered call 1.5
	// seconds later, which is the opposite of what was intended.
	let ciphertext: Uint8Array;

	try {
		ciphertext = await encryptClaimCodeWithKey({
			keyMaterial: await keyMaterial,
			claimCode: draft.claimCode,
			tipId: draft.tipId
		});
	} catch (err: unknown) {
		consoleWarn('Could not encrypt the recoverable claim code for this tip', err);

		return false;
	}

	const attempt = async (): Promise<void> => {
		await setTipSecret({
			identity,
			tip_id: draft.tipId,
			encrypted_claim_code: ciphertext
		});
	};

	try {
		await attempt();

		return true;
	} catch (err: unknown) {
		consoleWarn('Could not store the recoverable claim code for this tip, retrying', err);
	}

	await new Promise((resolve) => setTimeout(resolve, SECRET_RETRY_DELAY_MS));

	try {
		await attempt();

		return true;
	} catch (err: unknown) {
		// The sender keeps their tip and their money either way. What they lose is
		// the ability to find this link again, which is why the caller is told.
		consoleWarn('Gave up storing the recoverable claim code for this tip', err);

		return false;
	}
};

/**
 * Reserves a tip: approves the backend canister for it on the ledger, then
 * records it.
 *
 * **No tokens move here, and the canister takes no custody.** The approve
 * authorises the canister to spend `amount + fee` from the sender's own account,
 * under a subaccount derived from this tip's id — so the authorisation is usable
 * for this tip and nothing else. If nobody claims, it simply lapses.
 *
 * **Why `amount + fee`, and who pays it.** The ledger charges the transfer fee
 * to the *allowance* and credits the claimer the amount in full, so a
 * reservation of exactly `amount` cannot be claimed. The sender therefore pays
 * two fees — this approve, and the payout when someone claims — and the claimer
 * pays none. Both numbers belong in the sender's confirmation UI.
 *
 * **Retrying is safe.** Pass the same `draft` again: the tip id is unchanged, so
 * the approve targets the same subaccount and *replaces* the same allowance
 * rather than adding to it. A create that answers `DuplicateTipId` is reconciled
 * rather than thrown — the tip is read back with this draft's claim code, and a
 * match means the first attempt landed and the flow continues to the link. This
 * is why the draft is the caller's to hold: generating a fresh one on retry
 * would strand the first allowance until it expired.
 *
 * **A create the canister refuses outright gives the allowance back.** Those
 * refusals are decided before anything is written, so the approve the sender
 * just paid for is backing a tip that will never exist, with no route to it from
 * the UI — cancelling goes through a tip record. Only the refusals that prove
 * nothing was stored qualify; a lost response does not, because there the tip
 * may well be real. See {@link CREATE_REFUSALS_LEAVING_NO_TIP}.
 *
 * That read-back is a non-certified query, so it is weaker evidence than the
 * write it stands in for. Acceptable here because of what it decides: whether to
 * store a local recovery secret. A wrong answer costs a secret for a tip that is
 * not there, which nothing reads. It is not enough to decide that money moved —
 * `claimTip` does that on the certified path.
 *
 * Returns `secretStored: false` when the recoverable copy of the claim code
 * could not be saved. The tip is real and claimable either way; what the sender
 * loses is the ability to find this link again, so the screen has to say so
 * while the link is still in front of them.
 *
 * **The deadline is the caller's too.** It used to be derived here from a
 * duration, which meant the only way to learn it was to wait for this whole
 * function to finish — and the share screen needs it to draw anything at all. The
 * caller now decides it, so it can show the screen while this is still running.
 */
export const reserveTip = async ({
	identity,
	draft,
	ledgerCanisterId,
	amount,
	fee,
	expiresAtNs,
	message,
	progress
}: {
	identity: Identity;
	draft: TipDraft;
	ledgerCanisterId: CanisterIdText;
	amount: bigint;
	fee: bigint;
	expiresAtNs: bigint;
	message?: string;
	/**
	 * Called as each of the three stages below starts, so the share screen can
	 * say which one the sender is waiting on. Optional and never awaited: a
	 * reservation must not depend on anyone listening.
	 */
	progress?: (step: ProgressStepsTip) => void;
}): Promise<{ link: string; secretStored: boolean }> => {
	// Started before the approve, and awaited only at the very end, in
	// `storeClaimCode`. The derivation takes nothing but the identity — the tip id
	// and the claim code are bound later, in the AES-GCM encryption — so there is
	// nothing to wait for, and it is the slowest single step in this path: an
	// update call whose reply waits on a threshold derivation. Running it under
	// the approve and the create instead of after them is what it costs the
	// sender, and only the first tip of a session pays it at all, because
	// `deriveTipKeyMaterial` caches per principal. That was the asymmetry: a
	// sender's first tip waited for a derivation and every later one did not.
	//
	// No extra canister call either way — a create that succeeds always derives.
	const keyMaterial = deriveTipKeyMaterial({ identity });

	// Attached now, not awaited. An approve that throws returns from this function
	// before anything awaits the derivation, and an unobserved rejection is
	// reported as unhandled by the runtime. Handling it here does not swallow it:
	// `storeClaimCode` awaits the same promise and reports its own failure.
	keyMaterial.catch(() => undefined);

	progress?.(ProgressStepsTip.RESERVE);

	const subaccount = await tipSpenderSubaccount(draft.tipId);

	try {
		await approve({
			identity,
			ledgerCanisterId,
			amount: amount + fee,
			spender: {
				owner: Principal.fromText(BACKEND_CANISTER_ID),
				subaccount
			},
			expiresAt: expiresAtNs
		});
	} catch (err: unknown) {
		// The ledger says exactly why an approve was refused — `InsufficientFunds`
		// with the balance, `BadFee` with the expected fee, `Duplicate`, `TooOld`,
		// `CreatedInFuture`, `Expired` — but the client library discards all of it
		// behind one fixed sentence, "Failed to entitle the spender to transfer the
		// amount", and that sentence is the only thing that reached the console.
		//
		// Reserving is the sender's first step and the one that touches their money,
		// so a refusal that cannot be told apart from any other refusal is the worst
		// place in the feature to be blind. Logged, then rethrown untouched so the
		// existing handling is unchanged.
		consoleError('Ledger refused the tip approval', {
			reason: approveRefusal(err),
			ledgerCanisterId,
			// The reservation is amount + fee; a balance that covers neither is the
			// most common answer, and needs both numbers to be recognised as such.
			amount: `${amount}`,
			fee: `${fee}`
		});

		throw err;
	}

	progress?.(ProgressStepsTip.CREATE);

	const key = await claimKey(draft.claimCode);

	try {
		await createTipApi({
			identity,
			tip_id: draft.tipId,
			ledger_canister_id: Principal.fromText(ledgerCanisterId),
			amount,
			expires_at_ns: expiresAtNs,
			message: toNullable(message),
			claim_code_hash: await claimCodeHash(draft.claimCode),
			ii_delegation_chain: extractIIDelegationChain(identity),
			claim_public_key: toNullable(key.getPublicKey().toRaw())
		});
	} catch (err: unknown) {
		if (!isDuplicateTipId(err)) {
			// The approve landed and the tip did not, so the sender is left paying
			// for an authorisation that is backing nothing. Nothing can ever spend
			// it — a payout needs a tip record — but it sits on the ledger until its
			// deadline, and there is no route to it from the UI, because cancelling
			// goes through a tip that does not exist.
			if (leavesNoTip(err)) {
				await revokeTipAllowance({ identity, ledgerCanisterId, tipId: draft.tipId });
			}

			throw err;
		}

		// On a retry this is the expected answer, not a failure: the first attempt
		// landed and only its response was lost. Rethrowing it used to cost the
		// sender the link — `storeClaimCode` runs after this, so an ambiguous
		// create left a funded, claimable tip with no recovery secret and no way to
		// find it again, while telling the sender the reservation had failed.
		//
		// Reading the tip back with this draft's claim key is what separates that
		// from a genuine id collision: only the tip created from this draft answers
		// to this key, so success here proves the stored tip is ours and the flow
		// can continue. A collision answers `NotFound` and rethrows. Signed like a
		// claim, so the code itself is not sent here either.
		const stored = await getTipDetails({
			identity,
			tip_id: draft.tipId,
			claim_code: '',
			claim_signature: [
				await signClaim({ key, tipId: draft.tipId, claimer: identity.getPrincipal() })
			]
		});

		// Ours is not enough — it also has to be for the same thing. The draft is
		// kept across retries on purpose, but the form stays editable, so a sender
		// who edits the amount and retries reaches here with the allowance replaced
		// at the new figure while the stored tip still holds the old one. Continuing
		// would hand back a link whose share screen and eventual payout disagree.
		//
		// Rethrown rather than reconciled to the stored terms: the sender asked for
		// the edited tip, and quietly giving them the original under a success
		// message is the worse of the two lies. The original is still reserved and
		// still theirs — it appears in History, where it can be cancelled — and
		// closing the modal starts a fresh draft.
		if (
			stored.amount !== amount ||
			stored.expires_at_ns !== expiresAtNs ||
			stored.ledger_canister_id.toText() !== ledgerCanisterId
		) {
			throw err;
		}
	}

	progress?.(ProgressStepsTip.SAVE);

	const secretStored = await storeClaimCode({ identity, draft, keyMaterial });

	progress?.(ProgressStepsTip.DONE);

	return { link: buildTipLink(draft), secretStored };
};

/**
 * Rebuilds the share link for one of the sender's own tips.
 *
 * `undefined` when no ciphertext is stored — a tip created before the recovery
 * store existed, or one whose secret was dropped when it was cancelled. The
 * caller shows "no longer available" rather than an error, because neither case
 * is a fault.
 */
export const recoverTipLink = async ({
	identity,
	tipId
}: {
	identity: Identity;
	tipId: string;
}): Promise<string | undefined> => {
	const encrypted = await getTipSecret({ identity, tipId });

	if (isNullish(encrypted)) {
		return undefined;
	}

	const claimCode = await decryptClaimCode({
		encrypted: encrypted instanceof Uint8Array ? encrypted : Uint8Array.from(encrypted),
		tipId,
		identity
	});

	return buildTipLink({ tipId, claimCode });
};

/**
 * The anonymous preview a recipient sees before signing in: amount, token and
 * deadline, and deliberately nothing about the sender or the message.
 */
export const loadTipPreview = ({ tipId }: { tipId: string }): Promise<PublicTip> =>
	getTip({ identity: new AnonymousIdentity(), tipId });

/**
 * What the review and the claim send to show they hold the link.
 *
 * A tip that takes a signature gets the claim key's signature for the caller's
 * own principal, and never the code. Only a tip made before claim keys, or a
 * backend that does not know them, still gets the code. Which of the two is read
 * in a certified call: an answer from a single node must not be what decides
 * that the code goes out.
 */
const loadTipClaimProof = async ({
	identity,
	tipId,
	claimCode
}: {
	identity: Identity;
	tipId: string;
	claimCode: string;
}): Promise<TipClaimProof> => {
	const { claim_by_signature } = await getTip({ identity, tipId, certified: true });

	if (fromNullable(claim_by_signature) !== true) {
		return { claim_code: claimCode, claim_signature: [] };
	}

	const signature = await signClaim({
		key: await claimKey(claimCode),
		tipId,
		claimer: identity.getPrincipal()
	});

	return { claim_code: '', claim_signature: [signature] };
};

/**
 * The claim review, which requires the link: returned with the proof it was
 * read with, which the claim then sends as well.
 */
export const loadTipDetails = async ({
	identity,
	tipId,
	claimCode
}: {
	identity: Identity;
	tipId: string;
	claimCode: string;
}): Promise<{ details: TipDetails; proof: TipClaimProof }> => {
	const proof = await loadTipClaimProof({ identity, tipId, claimCode });
	const details = await getTipDetails({ identity, tip_id: tipId, ...proof });

	return { details, proof };
};

/**
 * Claims a tip into the caller's wallet. The caller needs an identity but not a
 * user profile — a first-time visitor claiming is the point of the feature.
 */
export const claimTip = ({
	identity,
	tipId,
	proof
}: {
	identity: Identity;
	tipId: string;
	proof: TipClaimProof;
}): Promise<TipClaim> => claimTipApi({ identity, tip_id: tipId, ...proof });

/**
 * Cancels an unclaimed tip of the caller's, and revokes its allowance.
 *
 * Both halves matter and they are ordered deliberately: the canister first stops
 * the tip being claimable, and only then is the allowance revoked. Revoking
 * first would leave a window where the tip still looks live but cannot pay out —
 * an `Uncovered` failure the sender caused and the recipient cannot explain.
 *
 * Only the first half can fail in a way worth calling a failed cancellation, so
 * only the first half throws. Once the canister has recorded the cancellation
 * the tip is not claimable by anyone, and `cancel_tip` refuses a second attempt
 * with `NotCancellable` — so rethrowing a failed revoke reported "nothing has
 * moved, so try again" for an operation that had already happened and that
 * retrying could never complete. The revoke is reported instead, and the caller
 * says so.
 *
 * What a failed revoke leaves behind is a standing approval and nothing else.
 * Only the backend can draw on it, only through this tip's own subaccount, and
 * `claim_tip` refuses a cancelled tip — so no one can spend it, and it lapses at
 * the tip's deadline, which is the expiry {@link reserveTip} approved it with.
 * Nor does it hold any of the sender's balance: an approval is a permission, not
 * a transfer, and what a tip has promised away is read from the tip's own state
 * rather than from the ledger — so a cancellation frees it the moment the
 * canister records it. Which is why this is reported rather than retried: there
 * is nothing for a retry to give back.
 */
export const cancelTip = async ({
	identity,
	tipId,
	ledgerCanisterId
}: {
	identity: Identity;
	tipId: string;
	ledgerCanisterId: CanisterIdText;
}): Promise<{ allowanceRevoked: boolean }> => {
	await cancelTipApi({ identity, tipId });

	try {
		await approve({
			identity,
			ledgerCanisterId,
			amount: ZERO,
			spender: {
				owner: Principal.fromText(BACKEND_CANISTER_ID),
				subaccount: await tipSpenderSubaccount(tipId)
			},
			// An allowance of zero has nothing to expire; the ledger still requires the
			// field, so this is the same deadline the reservation already carried.
			expiresAt: BigInt(Date.now()) * 1_000_000n + 60_000_000_000n
		});

		return { allowanceRevoked: true };
	} catch (err: unknown) {
		consoleWarn('Could not revoke the allowance of a cancelled tip', err);

		return { allowanceRevoked: false };
	}
};

/** The caller's own tips, newest first, for History. */
export const loadMyTips = ({ identity }: { identity: Identity }): Promise<MyTip[]> =>
	getMyTips({ identity });
