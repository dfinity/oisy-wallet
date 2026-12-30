# OnRamper: widget URL signing and lists of supported tokens

OnRamper rejects unsigned widget URLs. OISY signs them with OnRamper's Signature V2: an Ed25519
key pair whose private key is held **only in the backend canister**, so it never ships in the
frontend bundle, and whose public key OnRamper holds. See [Signature V2](#signature-v2) and the
[spec](../spec-driven-development/specs/2026-11-16-impr-onramper-signature-v2.md).

## Two distinct credentials — don't confuse them

| Credential                            | What it is                                         | Where it lives              | How it's set                                                   |
| ------------------------------------- | -------------------------------------------------- | --------------------------- | -------------------------------------------------------------- |
| `VITE_ONRAMPER_API_KEY_DEV` / `_PROD` | Public widget `apiKey` (the `?apiKey=` in the URL) | Frontend bundle             | Build-time env / GitHub secrets, like every other `VITE_*` key |
| Signature V2 private key              | Ed25519 key used to sign URLs                      | Backend canister state only | Controller call to `set_onramper_signing_key` (this runbook)   |

## Availability (feature flag)

The buy widget is gated by `ONRAMPER_ENABLED` (`src/frontend/src/env/rest/onramper.env.ts`), which
is enabled on **every environment** — `LOCAL || STAGING || BETA || PROD` (`STAGING` covers the
`test_fe_*` / `audit` / `e2e` environments). Dropping `PROD` (or `BETA`) turns the widget off there
on the next deploy. The widget also needs the signing key — see below.

## Runtime behavior

- `sign_onramper_widget_url_v2` (update, authenticated, rate-limited): the frontend calls it each
  time Buy opens, once OnRamper's token lists are in or after at most 3 seconds, and the backend
  signs the whole URL with V2.
- Without a key it returns `NotConfigured`, and the widget (`OnramperWidget.svelte`) shows the "buy
  unavailable" notice instead of loading.

**Until the key is set on an environment, the buy widget stays unavailable there**, even with
`ONRAMPER_ENABLED = true`.

## Lists of supported tokens

When Buy/Sell opens, the frontend fetches OnRamper's lists of the tokens it buys and sells, to find
the ids of ERC-20 and SPL tokens, imported ones included. A hand-kept `buy.onramperId` is only the
fallback. The behaviour (matching, fallback, privacy) is in
[`PRODUCT.md`](../PRODUCT.md#buy-onramper).

- Request: `GET https://api.onramper.com/supported?type=buy&skipCountryCheck=true`, and
  `type=sell` (`src/frontend/src/lib/rest/onramper.rest.ts`).
- Credential: the public widget API key (`VITE_ONRAMPER_API_KEY_*`) in the `Authorization` header.
  OnRamper ignores it as a URL parameter, and answers a request without a valid key with empty
  lists rather than an error.
- No filter by network or address: the whole list comes back. On 2026-11-12 the Buy list held 1,769
  tokens (444 KB, 91 KB gzipped) and the Sell list 423 (110 KB, 22 KB gzipped).
- Fields used: `id`, `network` and `address`: the contract on EVM networks, the mint on Solana, none
  for ICP and Bitcoin.
- Each list is fetched once per page load and kept in memory
  (`src/frontend/src/lib/services/onramper.services.ts`). The CSP needs no entry for it:
  `connect-src` already allows every https origin.

## Signature V2

### What the backend signs

`sign_onramper_widget_url_v2` signs `apiKey`, the caller's network wallets and the other widget
parameters, all but display-only ones such as `themeName`: OnRamper silently drops a core
parameter that is not signed. It signs only the parameters on its list (`SIGNED_PARAMS` in
`src/backend/src/onramper/model.rs`), with values in the form OISY sends them, and refuses the
request otherwise (`InvalidParam`). Each network wallet's address must be the one the backend
derives for the caller.

Each call gets a new nonce (from `raw_rand`) and timestamp, so a signed URL works once: OnRamper
uses up the nonce when the URL first loads. The signature is valid for OnRamper's default window
of 15 minutes; the backend sets no `sigV2Expiry`.

A new parameter on the widget needs its name and form added to `SIGNED_PARAMS`, in the backend
release before the frontend one; otherwise V2 signing refuses the request.

### One key pair per OnRamper environment

OnRamper has two environments, Production and Testing, each with its own API key and key pair.
Every OISY environment uses OnRamper's Production API key, so the Production private key goes into
every backend: `ic`, `beta`, staging, audit and `test_be_1`. OISY doesn't use the Testing
environment; its pair is registered with OnRamper in case it does one day, and no backend holds it.
Keep one stored copy of each private key, to set up a new environment or a reinstalled backend.

### Create a pair and send the public key to OnRamper

```bash
openssl genpkey -algorithm ED25519 -out onramper-production-private.pem
openssl pkey -in onramper-production-private.pem -pubout -out onramper-production-public.pem
```

The same for the Testing pair, with `testing` in the file names. Send each public key to OnRamper
support, saying which API key it is for. They confirm when V2 is enabled for it.

### Set the key

Use the helper script, with a controller identity. It reads the key from a file or a prompt, never
from the command line, and prints the public key the backend then holds: compare it with
`onramper-production-public.pem`.

```bash
./scripts/provision-onramper-signing-key.sh --network staging --key-file onramper-production-private.pem

# Or be prompted (non-echoed): paste the PEM, then press Ctrl-D.
./scripts/provision-onramper-signing-key.sh --network staging --identity <controller-identity>
```

From then on that backend signs with V2. To check which key an environment holds, controllers and
allowed callers can read its public key:

```bash
dfx canister call --network staging --query backend get_onramper_signing_public_key
```

No endpoint returns the private key; it is stored outside the API keys, so `get_api_keys` does not
return it either. It survives canister upgrades; only a fresh install needs it set again.

On `ic`, the controller is governance: the key goes in through an Orbit request calling
`set_onramper_signing_key` with the PEM as `opt text`. The request shows only a checksum of the
argument, not the key. On `beta`, a personal controller identity sets it with the script, as on
staging.

### Rotate or clear

To rotate, create a new Production pair, send the new public key to OnRamper and, once they
confirm, set the new private key on every backend. Clearing the key makes Buy unavailable on that
environment:

```bash
./scripts/provision-onramper-signing-key.sh --network staging --clear
```

### Turn V1 off

Once production signs with V2 and a purchase has gone through, tell OnRamper, who then turn V1 off
for our account. OISY itself no longer has any V1 code.
