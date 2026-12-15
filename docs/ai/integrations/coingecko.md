# CoinGecko API

OISY's frontend asks [CoinGecko](https://www.coingecko.com/)'s Pro API for USD prices:
native coins with `simple/price` and ERC-20 and SPL tokens with `simple/token_price`,
through `src/frontend/src/lib/rest/coingecko.rest.ts`. Most calls come from the
exchange web worker (`src/frontend/src/lib/workers/exchange.worker.ts`, through
`src/frontend/src/lib/services/exchange.services.ts`); a few come from the main
thread, such as the price of a token being added or swapped.

The backend's own price refresh, when it is on, calls CoinGecko with a different key,
`ApiKeys.coingecko_api_key`, which only controllers can read or set. That key never
reaches the frontend; this page is about the frontend's key only.

## API key

The frontend sends its key in the `x-cg-pro-api-key` header. It comes from the backend
at runtime, the same way as [Etherscan's](./etherscan.md#api-key):
`frontendApiKey` (`src/frontend/src/lib/services/frontend-api-keys.services.ts`) reads
`get_frontend_api_keys` with the caller's II delegation chain and keeps the keys for
`FRONTEND_API_KEYS_TTL_MS` (5 minutes). It reads the identity from IndexedDB through
`AuthClientProvider`, so the exchange worker, which has no auth store, reads the key
itself and keeps its own copy. While the backend has no key, or cannot be asked, the key
built into the frontend (`VITE_COINGECKO_API_KEY`) is used.

The key is not a secret: every browser that runs OISY sends it. To rotate it:

1. A controller lists the rotators once: `set_frontend_api_key_rotators`. Controllers
   can rotate too.
2. A rotator stores the new key: `set_frontend_api_keys` with
   `coingecko_api_key = opt "<new key>"`. A key the call leaves out, such as the
   Etherscan one, keeps its value.
3. Keep both keys valid for at least 5 minutes before deleting the old key in the
   CoinGecko dashboard, for the same reason as Etherscan's: a session switches on its
   next successful read.
4. Never put the new key into the build secrets (`VITE_COINGECKO_API_KEY_*`): Vite
   writes the build key into the JavaScript, where anyone reads it without signing in.
   Never use the backend's own CoinGecko key here either.
