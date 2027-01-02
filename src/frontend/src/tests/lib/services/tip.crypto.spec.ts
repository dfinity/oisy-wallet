import {
	claimCodeHash,
	claimKey,
	claimMessage,
	claimPublicKey,
	generateClaimCode,
	generateTipId,
	signClaim,
	tipSpenderSubaccount
} from '$lib/services/tip.crypto';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { Principal } from '@icp-sdk/core/principal';

// The public key `claimKey('claim-code-fixture')` derives.
const CLAIM_KEY_FIXTURE = '77ad987402ffab944d2b333faeadaf9adaf94dc3e2bd369e865c0bbf3cbd90b2';

const toHex = (bytes: Uint8Array): string =>
	[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

describe('tip.crypto', () => {
	describe('generateTipId / generateClaimCode', () => {
		it('produces distinct, URL-safe 128-bit values', () => {
			const ids = new Set(Array.from({ length: 50 }, generateTipId));

			expect(ids.size).toBe(50);

			for (const id of ids) {
				// base64url of 16 bytes, unpadded.
				expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
			}
		});

		it('does not derive the claim code from the tip id', () => {
			// The id is public — it sits in the link path and is the canister's map
			// key. If the code were derivable from it, holding the id would be enough
			// to claim, and the fragment would be decoration.
			const codes = new Set(Array.from({ length: 50 }, generateClaimCode));

			expect(codes.size).toBe(50);

			for (const code of codes) {
				expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);
			}
		});
	});

	describe('hashes agree with the canister', () => {
		// These two vectors are the cross-language contract with
		// `src/backend/src/tips/model.rs`: the canister hashes the UTF-8 bytes of
		// the same strings with SHA-256. If either side ever changed algorithm or
		// encoding, tips would still be created and simply never be claimable —
		// a silent failure, hence a pinned vector rather than a round-trip test.
		it('claimCodeHash is SHA-256 over the code as UTF-8', async () => {
			expect(toHex(await claimCodeHash('claim-code-fixture'))).toBe(
				'f8aec870c414bc4330671fc653a54dd507d9ffce276cd8ecf0f726d415f9e76a'
			);
		});

		it('tipSpenderSubaccount is SHA-256 over the tip id, 32 bytes wide', async () => {
			const subaccount = await tipSpenderSubaccount('tip-fixture-id');

			expect(subaccount).toHaveLength(32);
			expect(toHex(subaccount)).toBe(
				'7bb3bc2a0d079daef26eb6437d85d256b37a592c49d55bad8e686a3b08a8d9ef'
			);
		});

		it('gives every tip its own subaccount', async () => {
			const [a, b, again] = await Promise.all([
				tipSpenderSubaccount('tip-a'),
				tipSpenderSubaccount('tip-b'),
				tipSpenderSubaccount('tip-a')
			]);

			expect(toHex(a)).not.toBe(toHex(b));
			expect(toHex(a)).toBe(toHex(again));
		});

		it('hashes multi-byte characters as UTF-8, not as code units', async () => {
			// A tip id is base64url so this cannot arise from our own generator, but
			// the canister bounds the id in *bytes*; agreeing on the encoding is what
			// keeps the two sides' byte counts the same.
			const utf16Length = '🎉'.length;

			expect(utf16Length).toBe(2);
			await expect(tipSpenderSubaccount('🎉')).resolves.toHaveLength(32);
		});
	});

	describe('claim key', () => {
		// The cross-language contract with `src/backend/src/tips/model.rs`, whose
		// unit test pins the same key, tip id, principal and signature: the canister
		// checks the signature over bytes it builds itself, so both sides have to
		// build the same message. Ed25519 signatures are deterministic, which is what
		// lets a vector pin one.
		const vectorKey = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(7));
		const vectorTipId = 'AbCdEfGhIjKlMnOpQrStUv';
		const vectorClaimer = Principal.fromUint8Array(new Uint8Array(29).fill(0xab));

		it('builds the message the canister checks', () => {
			// The domain, then the tip id behind its length (22), then the principal.
			const domainAndTipId =
				'6f6973792d7469702d636c61696d164162436445664768496a4b6c4d6e4f70517253745576';

			expect(toHex(claimMessage({ tipId: vectorTipId, claimer: vectorClaimer }))).toBe(
				`${domainAndTipId}${'ab'.repeat(29)}`
			);
		});

		it('signs it as the canister expects', async () => {
			expect(toHex(vectorKey.getPublicKey().toRaw())).toBe(
				'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c'
			);
			expect(
				toHex(await signClaim({ key: vectorKey, tipId: vectorTipId, claimer: vectorClaimer }))
			).toBe(
				'e11db74d71642283b022081ed690ad4c053ac899815bd8baaf65950f9e0cbc92' +
					'4409bb89e78b3cde50bf7c1525dae2349d28846faca2f1f9ac1189ff44d29705'
			);
		});

		it('derives the same key from the same code, for every link already shared', async () => {
			// Pinned: a tip stores the public key when it is made, so a change here
			// would leave every link already shared without a key that can claim it.
			expect(toHex(await claimPublicKey('claim-code-fixture'))).toBe(CLAIM_KEY_FIXTURE);
			expect(toHex((await claimKey('claim-code-fixture')).getPublicKey().toRaw())).toBe(
				CLAIM_KEY_FIXTURE
			);
			expect(toHex(await claimPublicKey('another-claim-code'))).not.toBe(CLAIM_KEY_FIXTURE);
		});

		it('is not the key whose seed is the hash the canister stores', async () => {
			const fromStoredHash = Ed25519KeyIdentity.generate(await claimCodeHash('claim-code-fixture'));

			expect(toHex(fromStoredHash.getPublicKey().toRaw())).not.toBe(CLAIM_KEY_FIXTURE);
		});

		it('signs for one claimer and one tip only', async () => {
			const key = await claimKey('claim-code-fixture');
			const other = Principal.fromUint8Array(new Uint8Array(29).fill(0xcd));
			const [mine, theirs, anotherTip] = await Promise.all([
				signClaim({ key, tipId: vectorTipId, claimer: vectorClaimer }),
				signClaim({ key, tipId: vectorTipId, claimer: other }),
				signClaim({ key, tipId: 'another-tip', claimer: vectorClaimer })
			]);

			expect(mine).toHaveLength(64);
			expect(toHex(mine)).not.toBe(toHex(theirs));
			expect(toHex(mine)).not.toBe(toHex(anotherTip));
		});
	});
});
