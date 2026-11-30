# Menese shielded ICP (`menese-shielded-icp`)

Private ICP lets an OISY user hold ICP in a **private balance** and send it privately. The balance
lives on the Menese shielded ledger, an ICP pool on the Internet Computer where amounts, balances and
who paid whom are not written to any ledger: each action is a zero-knowledge proof made on the
user's device. Everything cryptographic (keys, notes, proofs, canister calls) is in the npm package
[`menese-shielded-icp`](https://www.npmjs.com/package/menese-shielded-icp)
([source](https://github.com/Menese-Protocol/shielded-icp-js)); OISY adds the screens, a thin
service and the sign-out clean-up. The user-facing behaviour is specified in
[PRODUCT.md → Private ICP](../PRODUCT.md#private-icp).

This document describes the complete integration, which lands in four pull requests: the
package, service and sign-out clean-up; the Private button with Make private and Move out; Send
privately; Claim and Take back.

## What it does

| Action         | What moves                                                           | Signed by                 |
| -------------- | -------------------------------------------------------------------- | ------------------------- |
| Make private   | ICP from the user's ICP account into the private balance             | the user (ICRC-2 approve) |
| Send privately | private ICP to another principal, directly or as a claimable payment | a fresh one-time identity |
| Claim          | a claimable payment sent to the user, into their private balance     | a fresh one-time identity |
| Take back      | the user's own unclaimed claimable payment, back to them             | a fresh one-time identity |
| Move out       | private ICP back to the user's own ICP account                       | the user                  |

Only Make private and Move out appear on the ICP ledger, as ordinary transfers, so only they are
signed by the user. A private transfer is authorised by its proof, not its sender: each one is
submitted from a new identity used once, so the user's principal never appears on it.

## Canisters and trust

| Canister           | Id                            | Role                                                   | Controlled by                                         |
| ------------------ | ----------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| Shielded ledger    | `3pwrb-oiaaa-aaaao-bbqba-cai` | Holds the pool; verifies proofs; certifies its keys    | Menese Privacy SNS root `cwoow-saaaa-aaaaq-aafiq-cai` |
| Shielded directory | `3gv25-yaaaa-aaaao-bbqaq-cai` | Derives each account's vetKey; lists private addresses | the same SNS root                                     |
| ICP ledger         | `ryjl3-tyaaa-aaaaa-aaaba-cai` | Make private and Move out transfers                    | NNS                                                   |

- **Governance.** The shielded ledger and the directory have one controller, the SNS root of the
  Menese Privacy DAO, so any change to either is an SNS proposal voted by token holders. The SNS
  launch distributed 72% of the DAO's tokens to the community. Anyone can read the controllers:
  `dfx canister info 3pwrb-oiaaa-aaaao-bbqba-cai --network ic`.
- **Account keys** derive from a vetKey bound to the user's principal. The client checks the vetKey
  against a key it derives itself from the IC's master public key and the directory's id, so a
  directory that reports another key is refused. No secret is written to storage.
- **Proving keys** (8.9 MB, public) are served by OISY itself, see [Proving keys](#proving-keys).

## How it is wired into OISY

| Piece        | File                                                                              | Notes                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flag         | `src/frontend/src/env/private-icp.env.ts`                                         | `PRIVATE_ICP_ENABLED = LOCAL \|\| STAGING`. Rollout adds `BETA`, then `PROD`; removing them is the kill switch. `PRIVATE_ICP_KEYS_BASE = '/zk-keys'`. |
| Entry point  | `src/frontend/src/lib/components/hero/Actions.svelte` → `PrivateIcpButton.svelte` | ICP token page only, transactions page only.                                                                                                          |
| Modal        | `src/frontend/src/icp/components/private-icp/`                                    | Overview → Form → Review → Progress (`WizardStepsPrivateIcp`). Claim and Take back open Review straight from their row.                               |
| Service      | `src/frontend/src/icp/services/private-icp.services.ts`                           | One engine per principal, opened on demand and reused; maps the engine's steps to `ProgressStepsPrivateIcp`.                                          |
| Store        | `src/frontend/src/icp/stores/private-icp.store.ts`                                | Last snapshot per principal.                                                                                                                          |
| Sign-out     | `src/frontend/src/lib/services/auth.services.ts`                                  | `clearIdbPrivateIcp` closes open engines and deletes the package's two IndexedDB databases.                                                           |
| Analytics    | `src/frontend/src/lib/services/private-icp-analytics.services.ts`                 | `private_icp` event for open, make private and move out only.                                                                                         |
| Proving keys | `src/frontend/static/zk-keys/`                                                    | Served at `/zk-keys`; see below.                                                                                                                      |

**Loading.** The package, its two Web Workers (prover, claim scanner) and its two wasm modules are
dynamic imports, emitted by Vite (`?worker`, `?url`). A session that never opens Private ICP
downloads none of them and makes no call to the shielded ledger or the directory. Opening derives
the vetKey (one update call to the directory) and reads the ledger's public log. The engine stays in
memory for the page's lifetime; nothing syncs in the background.

**Analytics.** A private send, a claim or a take-back never emits an event, on success or failure:
the event's time alone could tie a session to one entry on the shielded ledger's public log. Make
private and Move out are tracked because the ICP ledger records them anyway. No event carries an
amount, a principal or a payment reference.

**CSP.** No change: `script-src` already allows `'wasm-unsafe-eval'`, workers load from `'self'`,
and `connect-src` allows `https:`.

## Proving keys

`src/frontend/static/zk-keys/` holds the ceremony keyset from the ledger repository
([`ceremony-launch-p14/final/`](https://github.com/Menese-Protocol/Shielded-Ledger-Hivemind/tree/main/ceremony-launch-p14/final)),
prepared with the tool that ships in the package:

```sh
npx shielded-icp-split-keys <ledger repo>/ceremony-launch-p14/final <out dir>
```

The tool checks every file against the ceremony manifest and splits each proving key into 1 MiB
parts with a `<name>.parts.json` index. OISY keeps the manifest, the two verifying keys, the indexes
and the parts (15 files, 8.6 MB); the whole `.bin` files the tool also writes are not needed, as the
client fetches the parts whenever an index exists.

What the client checks before it uses the keys, once per device (the result is cached in IndexedDB):

1. every file against the hashes in `SETUP-MANIFEST.json`;
2. the two verifying keys against the anchor the ledger certifies on chain (and that the anchor is
   frozen);
3. that each proving key belongs to those verifying keys (the verifying key embedded in the proving
   key must equal the on-chain one).

Check 1 is against a manifest served from the same origin, so it guards against corruption, not
substitution. Checks 2 and 3 bind the verifying keys, and the verifying key embedded in each proving
key, to chain state. The rest of a proving key is covered at proof time: the prover verifies every
proof it makes against that embedded verifying key before returning it (`prove_transfer` and
`prove_deposit` in the prover wasm), so no proof leaves the device unless it verifies against the
key the ledger certifies. A proving key altered anywhere can therefore only make actions fail.

When the ledger moves to a new keyset (a new anchor epoch), `static/zk-keys/` is regenerated from
the new ceremony record with the same command; clients refuse the old files until it is.

## Tests

**In this repository** (the package is mocked; these test OISY's code):

```bash
npx vitest run src/frontend/src/tests/icp/components/private-icp \
  src/frontend/src/tests/icp/services/private-icp.services.spec.ts \
  src/frontend/src/tests/icp/utils/private-icp.utils.spec.ts \
  src/frontend/src/tests/lib/services/private-icp-analytics.services.spec.ts
```

| Spec                                                                                 | Covers                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private-icp.services.spec.ts`                                                       | One engine per principal; a failed open is not cached; step mapping; errors pass through; the claim/take-back quote; sign-out clean-up.                                                         |
| `PrivateIcpModal.spec.ts`                                                            | Every flow end to end with the services mocked: quoted fees, refusals returning to Review, invalid recipients, and **no analytics event for a send, claim or take-back on success or failure**. |
| `PrivateIcpOverview.spec.ts`, `PrivateIcpReview.spec.ts`, `PrivateIcpButton.spec.ts` | Balances, lists, disabled states, fee and amount display.                                                                                                                                       |
| `private-icp.utils.spec.ts`                                                          | Recipient validation (canonical text only, never the anonymous principal), formatting, progress steps.                                                                                          |
| `private-icp-analytics.services.spec.ts`                                             | Event shape: the step and result only, never an amount, principal or reference.                                                                                                                 |

`vitest.setup.ts` mocks `menese-shielded-icp/local-data`, as `idb-keyval` is mocked, so sign-out's
clean-up never reaches fake-indexeddb.

**In the package repository** (the cryptography and the canister protocol):

```bash
npm ci
npm run check && npm run lint
npm test                 # unit tests, including values computed by the ledger's own code
npm run test:planted     # each guarded rule broken on purpose; the named test must fail
npm run build            # bindings and wasm checked against their recorded hashes
npm run test:acceptance  # the built package against the real ledger and directory on PocketIC
```

The acceptance run covers make private, private send, claimable send and claim, take back,
receipts and move out, with exact balances and the pool's books after every step. The two wasm
modules rebuild byte for byte from source (`tools/build-wasm.sh`; hashes in `WASM-HASHES.txt`).

## Limits

- ICP only; the same ledger family's ckBTC pool is not wired in.
- The private balance is shown only in the modal and is not counted in portfolio totals.
- No background sync; the first open on each page load derives the vetKey again (a few seconds).
- No receipts UI, although the package can make and check payment receipts.
