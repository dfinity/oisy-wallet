/**
 * The two secrets a tip is built from, and the hashes derived from them.
 *
 * A tip has an **id**, which is public (it is the `<id>` in the link path and
 * the canister's map key), and a **claim code**, which is not: it lives in the
 * link fragment, which browsers never put on the wire — so it stays out of
 * request paths, referrer headers and web-server logs, and only its SHA-256 is
 * stored by the canister.
 *
 * The code itself is not sent at redemption either. The wallet turns it into an
 * Ed25519 key pair and gives the canister the public key when the tip is made;
 * a claim then carries the key's signature over the tip id and the claimer's
 * own principal, which is of use to that claimer only. A tip made before claim
 * keys is still claimed with its code, checked against the stored hash.
 * Anyone holding the full link can claim; anyone holding just the id cannot.
 *
 * Both hashes here must agree byte-for-byte with the canister
 * (`src/backend/src/tips/model.rs`): the claim-code hash is what a claim is
 * checked against, and the spender subaccount is the account the canister will
 * try to spend from. A mismatch in either would not fail loudly — it would look
 * like a tip nobody can claim.
 */

import { randomBase64Url } from '$lib/utils/base64url.utils';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import type { Principal } from '@icp-sdk/core/principal';

/** 128 bits, matching the note-share token and the canister's `MAX_TIP_ID_BYTES` headroom. */
const TIP_ID_LENGTH_BYTES = 16;

/**
 * 128 bits of claim code. This is the only thing standing between a leaked
 * `<id>` and someone else's money, so it is sized like a key, not like a PIN.
 */
const CLAIM_CODE_LENGTH_BYTES = 16;

const textEncoder = new TextEncoder();

const sha256 = async (value: string): Promise<Uint8Array<ArrayBuffer>> =>
	new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(textEncoder.encode(value))));

export const generateTipId = (): string => randomBase64Url(TIP_ID_LENGTH_BYTES);

export const generateClaimCode = (): string => randomBase64Url(CLAIM_CODE_LENGTH_BYTES);

/**
 * SHA-256 of the claim code's UTF-8 bytes — the only form of the code the
 * canister ever sees, and what `claim_tip` compares a submitted code against.
 */
export const claimCodeHash = (claimCode: string): Promise<Uint8Array<ArrayBuffer>> =>
	sha256(claimCode);

/**
 * Sets the claim key's seed apart from {@link claimCodeHash}. The canister stores
 * that hash, so the seed must never be the same bytes.
 */
const CLAIM_KEY_SEED_PREFIX = 'oisy-tip-claim-key:';

/** Prefix of every message a claim key signs; the canister builds the same bytes. */
const CLAIM_SIGNATURE_DOMAIN = textEncoder.encode('oisy-tip-claim');

/**
 * The key pair a claim is signed with, derived from the claim code: the seed is
 * SHA-256 of the code behind {@link CLAIM_KEY_SEED_PREFIX}. Whoever holds the
 * link derives the same key, and nobody else can.
 */
export const claimKey = async (claimCode: string): Promise<Ed25519KeyIdentity> =>
	Ed25519KeyIdentity.generate(await sha256(`${CLAIM_KEY_SEED_PREFIX}${claimCode}`));

/** The raw 32-byte public key of {@link claimKey}, which the canister stores with the tip. */
export const claimPublicKey = async (claimCode: string): Promise<Uint8Array> =>
	(await claimKey(claimCode)).getPublicKey().toRaw();

/**
 * What a claim signs: the domain, the tip id behind its length in one byte, then
 * the claimer's principal. Must agree byte-for-byte with `claim_message` in
 * `src/backend/src/tips/model.rs`, or no signature would ever check.
 */
export const claimMessage = ({
	tipId,
	claimer
}: {
	tipId: string;
	claimer: Principal;
}): Uint8Array => {
	const tipIdBytes = textEncoder.encode(tipId);
	const claimerBytes = claimer.toUint8Array();

	return new Uint8Array([
		...CLAIM_SIGNATURE_DOMAIN,
		tipIdBytes.length,
		...tipIdBytes,
		...claimerBytes
	]);
};

/** The claim key's signature over {@link claimMessage}, valid for `claimer` only. */
export const signClaim = async ({
	key,
	tipId,
	claimer
}: {
	key: Ed25519KeyIdentity;
	tipId: string;
	claimer: Principal;
}): Promise<Uint8Array> => new Uint8Array(await key.sign(claimMessage({ tipId, claimer })));

/**
 * The tip's spender subaccount: SHA-256 of the tip id.
 *
 * This is what scopes the allowance to one tip. The sender approves the backend
 * canister *at this subaccount*, so the resulting allowance can pay out this tip
 * and no other — which is what lets the canister spend on a sender's behalf
 * without ever holding their tokens.
 */
export const tipSpenderSubaccount = (tipId: string): Promise<Uint8Array<ArrayBuffer>> =>
	sha256(tipId);
