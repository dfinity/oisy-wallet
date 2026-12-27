# Reusability — Catalog & Rules

> **Before you create, search.** This page is the answer to "is there
> already something for that?". Keep it up to date as part of the
> [meta-update rule](../governance.md#meta-update-rule): every PR that adds
> a reusable building block adds a row here.

> Building a mockup or wireframe rather than shipping code? The same
> catalog applies: see [`../visual-artifacts.md`](../visual-artifacts.md).

## The reuse rule

1. **Search first.** Use `Grep` / `Glob` (or your tool's equivalent) for
   the nearest concept before inventing one.
2. **Reuse if it fits.** Even at 80% — extend it if needed, with props.
3. **Extract if it doesn't.** If two places now do similar things, extract
   to one of the catalog locations below and update both call sites in
   the same PR (still atomic — one logical change: "consolidate X").
4. **Add a row here.** Don't make the next agent re-discover it.

## Where reusable things live

| Layer                                | Path                                                                 | What goes there                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Generic UI primitives**            | `$lib/components/ui/`                                                | App-local primitives, incl. the vendored ones (Modal, Toast, BottomSheet, LoaderSpinner, Popover, Input, …).                       |
| **App-wide presentational**          | `$lib/components/common/`                                            | Tiny shared blocks: `List`, `ListItem`, `ListItemButton`, `Divider`, `MaxBalanceButton`, `ModalHero`, `ModalListItem`, `QrButton`. |
| **Feature components (cross-chain)** | `$lib/components/<feature>/`                                         | Cross-chain feature surfaces (auth, send, receive, swap, contact, hero, ai-assistant, settings, …). See list below.                |
| **Chain-specific components**        | `$btc / $eth / $evm / $icp / $sol / $icp-eth /components/<feature>/` | UI specific to a chain.                                                                                                            |
| **Cross-cutting utils**              | `$lib/utils/<concern>.utils.ts`                                      | Pure helpers usable across chains.                                                                                                 |
| **Chain-specific utils**             | `<chain>/utils/<concern>.utils.ts`                                   | Pure helpers specific to one chain.                                                                                                |
| **Cross-cutting constants**          | `$lib/constants/<concern>.constants.ts`                              | App-wide constants & enums.                                                                                                        |
| **Cross-cutting services**           | `$lib/services/`                                                     | Side-effectful operations shared across chains.                                                                                    |
| **Stores / derived (cross)**         | `$lib/stores/`, `$lib/derived/`                                      | Cross-chain reactive state.                                                                                                        |
| **Stores / derived (per-chain)**     | `<chain>/stores/`, `<chain>/derived/`                                | Chain-local reactive state.                                                                                                        |
| **REST clients**                     | `$lib/rest/`                                                         | CoinGecko, Blockstream, kongswap, icpswap, near-intents, harvest, …                                                                |
| **Providers**                        | `$lib/providers/`                                                    | Long-lived providers (auth, swap, wallet-connect).                                                                                 |
| **Workers**                          | `$lib/workers/`                                                      | Web workers (auth, exchange) — schedule via `$lib/schedulers/`.                                                                    |
| **Mocks / fixtures**                 | `$tests/mocks/`, `$tests/fixtures/`                                  | First check before writing a new mock.                                                                                             |

## Catalog (current — keep this honest)

> Edit this section in any PR that adds, renames, or removes an entry
> matching one of these buckets. Don't list every component — list things
> agents are most likely to re-create by accident.

### Layout, chrome, navigation

| Component / module                      | Where                                          | Use it for                     |
| --------------------------------------- | ---------------------------------------------- | ------------------------------ |
| `Banner`, `Footer`, `Menu`, `Back`      | `$lib/components/core/`                        | App-shell chrome.              |
| `LanguageDropdown`                      | `$lib/components/core/LanguageDropdown.svelte` | Locale selector.               |
| `MenuAddresses`, `MenuLanguageSelector` | `$lib/components/core/`                        | Top-bar menus.                 |
| `LockOrSignOut`                         | `$lib/components/core/LockOrSignOut.svelte`    | Lock / sign-out user controls. |
| `IntervalLoader`                        | `$lib/components/core/IntervalLoader.svelte`   | Periodic refresh loader.       |

`Button` keeps its child snippet mounted while loading, hiding it behind the existing spinner.
Stateful children such as `IconSwap` retain their state when loading ends. If a state icon
changes during loading, retain its displayed state until loading ends so the transition
does not finish while the children are invisible (see `NftHideButton`).

### Common building blocks

`TokenInput` and `TokenInputContent` accept an optional `trailingAction` snippet inside the field,
after the token selector. Use an existing labelled button primitive for a separate field action,
as Swap does for clearing the receive token.

| Component                               | Where                             | Use it for                                                                                                                                                |
| --------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `List`, `ListItem`, `ListItemButton`    | `$lib/components/common/`         | Vertical lists of items.                                                                                                                                  |
| `ListItemCheckbox`                      | `$lib/components/common/`         | Multi-select row; renders its own `<li>`. Sized by the menu-row properties: 36 px in a dropdown (44 px on touch), 48 px in a sheet.                       |
| `MenuControlRow`                        | `$lib/components/core/`           | A labelled control in the user menu (theme, language): the label on the row inset, the control's box on the panel inset.                                  |
| `Dropdown` and its triggers             | `$lib/components/ui/`             | `Dropdown` for a picker (modal on phones), `FilterChip` for a filter with a clear button, `MultiSelectDropdown` for multi-select.                         |
| `Divider`                               | `$lib/components/common/`         | Section separator. Don't roll your own border.                                                                                                            |
| `MessageBox`                            | `$lib/components/ui/`             | Notice box. Keep its text size (no `sm:text-sm`); stacked boxes space themselves with `mb-4`, so put `mt-4` above the first.                              |
| `MaxBalanceButton`                      | `$lib/components/common/`         | "Max" button on amount inputs.                                                                                                                            |
| `ModalHero`, `ModalListItem`            | `$lib/components/common/`         | Modal headers and modal list items.                                                                                                                       |
| `Modal` / `WizardModal` `headerRight`   | `$lib/components/ui/`             | A compact action left of the close button (Notes' Save, the swap's slippage pill). The title stays centred; keep the action narrow enough for 320 px.     |
| `BottomSheet`/`ResponsivePopover` title | `$lib/components/ui/`             | Title on the sheet's header row beside close, and above the popover content; `sheetContentClass` replaces the sheet's 30 vh minimum.                      |
| `QrButton`                              | `$lib/components/common/`         | "Scan QR" entry-point button.                                                                                                                             |
| `Copy`                                  | `$lib/components/ui/`             | Copy-to-clipboard icon button. Confirms on the button (check for 2 s plus a screen-reader status), no toast. `ReceiveCopy` wraps it.                      |
| `IconSwap`                              | `$lib/components/ui/`             | Animated swap between two icons on a state change (copy → check, eye → eye-off). Both stay mounted and cross-fade, so the swap can reverse mid-way.       |
| `Spinner`                               | `$lib/components/ui/`             | OISY visor Trace. Inherits text colour; CSS-length `size`, opt-in `inline` footprint. Trace keeps moving under reduced motion.                            |
| `LoaderSpinner`                         | `$lib/components/ui/`             | Wrapper around `Spinner` preserving `tiny` / `small` / `medium` and `inline`. No separate SVG or motion.                                                  |
| `ProgressSteps`                         | `$lib/components/ui/`             | Step list inside `InProgress`. Its active step uses a 15 px arc, not the visor, which is unreadable at that size: the one exception to `Spinner`.         |
| `press` / `press-icon`                  | `lib/styles/global.scss`          | Press for any text or card button (0.98) / icon-size control (0.96) that is not a `Button` / `ButtonIcon`. Same rule as theirs.                           |
| `row-feedback`                          | `lib/styles/global.scss`          | Full-width row: 10 % hover, 20 % at once while pressed, no shrink, ignoring presses on controls inside it.                                                |
| `pressed:` / `child-pressed:`           | `lib/styles/global.scss`          | Variants behind `row-feedback`: pressed on the element itself / on a wrapper whose direct child is the button (`LogoButton`).                             |
| `parent-pressed:`                       | `lib/styles/global.scss`          | Paints the direct child of a pressed `display: contents` button, so keyboard presses show too (`Transaction`).                                            |
| `hit-area`                              | `lib/styles/global.scss`          | 40 × 40 px tap target around a small control without changing its look; cap with `[--hit-area:...]` where neighbours are closer.                          |
| `hit-area-touch`                        | `lib/styles/global.scss`          | With `hit-area`: 44 px under `pointer: coarse`, for the icon triggers of menus and dropdowns. Add `relative` as for `hit-area`.                           |
| `decorative-motion`                     | `lib/styles/global.scss`          | On a decorative illustration's root: stops its animations under reduced motion. Not for progress indicators.                                              |
| `text-brand-hover`                      | `theme-variables.ts`              | Link hover and pressed colour (blue-800 light, blue-300 dark), built into `Button link`, `ButtonIcon`, `ExternalLink` and breadcrumbs.                    |
| `press-icon-in-group`                   | `lib/styles/global.scss`          | The icon-size press while the `group` ancestor is held, for a child that must shrink instead of its button.                                               |
| `HelpToggle`                            | `ui/HelpToggle.svelte`            | Info icon that shows and hides an explanation: tap area, press, `aria-expanded`, "Info" label.                                                            |
| `GoToButton`                            | `$lib/components/common/`         | "Go to X" success CTA (label + testId + onclick); base for `GoToTradeButton`/`GoToEarnButton`/`GoToBorrowButton`.                                         |
| `FirstTimeDestinationWarning`           | `$lib/components/send/`           | Warning that no send to an address is on record; gates its consumer's action when given an `onConfirm` callback.                                          |
| `WalletConnectAcknowledgement`          | `$lib/components/wallet-connect/` | Orange notice with an "I understand" checkbox for a request OISY can't describe; the review holds Approve until it is ticked.                             |
| `WalletConnectScamWarning`              | `$lib/components/wallet-connect/` | The security-risk notice on a WalletConnect sign or send review whose request Verify flags as a scam (`acceptedContext`); that review offers Reject only. |
| `NftThumbnail`                          | `$lib/components/nfts/`           | NFT image in a card, list or logo, inside `NftDisplayGuard`. Shows an SVG as a small PNG copy: embedded full-size bitmaps can crash iOS Safari.           |
| `Loader*` and `loaders/`                | `$lib/components/loaders/`        | Loaders, suspense boundaries, skeletons.                                                                                                                  |
| `icons/`                                | `$lib/components/icons/`          | Project's icon set.                                                                                                                                       |
| `Collapsible`, `CollapsibleBottomSheet` | `$lib/components/ui/`             | Shared disclosure. `CollapsibleBottomSheet` expands in place from `md` and opens a bottom sheet below it; `trigger` replaces its info button.             |
| `SwapProvider`                          | `$lib/components/swap/`           | Review's static provider label; its disclosure shows the offer's `SwapProviderDetails`.                                                                   |
| `SwapProviderCell`                      | `$lib/components/swap/`           | The swap forms' Smart Swap cell: status, gain vs. lowest quote, opens the provider step.                                                                  |
| `SwapProviderDetails`                   | `$lib/components/swap/`           | One offer's website and provider details, for `SwapProvider`'s disclosure and the provider step's card (`showWebsite={false}` there).                     |
| `SwapReceiveShortcuts`                  | `$lib/components/swap/`           | The empty receive card's shortcuts (`getListedReceiveShortcuts`), led by `SWAP_RECEIVE_SHORTCUTS_CONTEXT_KEY` from `SwapModalWizardSteps`.                |
| `BestRateBadge`                         | `$lib/components/ui/`             | Filled best-rate indicator: a star, with the "Best Rate" label from `md`.                                                                                 |
| `SwapProviderAnimation`                 | `$lib/components/swap/`           | Right-aligned loop of the asked providers, then the `swapProviderPool`; reveals the real winner once; reduced motion built in.                            |
| `SwapFeeRow`                            | `$lib/components/swap/`           | A swap form's fee row: slides in, shows a "Total fee" skeleton during a foreground comparison, cross-fades to the form's fees.                            |

`Logo` defaults to lazy loading and its existing readiness opacity/fade, with transitions
suppressed on iOS. Set `animateReadiness={false}` when a parent owns the whole reveal;
`loading="eager"` forwards an eager policy to shared `Img`. `SwapProviderAnimation` uses
both for its sharp/soft logo copies without making quote publication wait for images.

The pre-hydration loader in `src/frontend/src/app.html` mirrors `Spinner` because it must
render before the Svelte bundle loads. `tests/app.spec.ts` checks their geometry and dash
pattern stay aligned. Keep its 30-second animation cap and the existing auth-initialization
removal boundary; pause its nested animation through `--spinner-play-state` before the
next-frame removal in the root layout. The layout fallback uses the same 48px footprint
and stays hidden while the pre-hydration loader exists, avoiding two overlapping traces.

### Cross-chain feature folders

These folders own substantial domain UI and tend to grow. **Look here before
adding a new top-level feature**:

`about`, `address`, `address-book`, `agreements`, `ai-assistant`, `auth`,
`balances`, `buy`, `carousel`, `contact`, `convert`, `core`, `currency`,
`dapps`, `earning`, `exchange`, `fee`, `get-token`, `guard`, `hero`,
`info`, `license-agreement`, `manage`, `navigation`, `networks`, `nfts`,
`onramper`, `open-crypto-pay`, `pay`, `privacy-policy`, `qr`, `receive`,
`referral`, `rewards`, `scanner`, `send`, `settings`, `share`, `signer`,
`sprinkles`, `stake`, `swap`, `terms-of-use`, `tokens`, `transactions`,
`vaults`, `vip`, `wallet-connect`, `welcome`.

Add new feature folders only if your concern doesn't fit any of the above.

### Stores / derived worth knowing

| Module                                                          | Where                              | Purpose                                |
| --------------------------------------------------------------- | ---------------------------------- | -------------------------------------- |
| `i18n.store`                                                    | `$lib/stores/i18n.store`           | Reactive translations.                 |
| `auth.store`, `auth.derived`                                    | `$lib/stores/`, `$lib/derived/`    | Auth identity + derived guards.        |
| `toasts.store`                                                  | `$lib/stores/toasts.store`         | All user-visible toasts.               |
| `busy.store`, `busy.derived`                                    | `$lib/stores/`, `$lib/derived/`    | Global busy indicator.                 |
| `modal.store`, `modal.derived`                                  | `$lib/stores/`, `$lib/derived/`    | Modal stack.                           |
| `currency.store`, `currency-exchange.store`, `currency.derived` | `$lib/stores/`, `$lib/derived/`    | Currency + FX state.                   |
| `balances.store`, `balances.derived`                            | `$lib/stores/`, `$lib/derived/`    | Balances per token.                    |
| `tokens.constants`, `*-tokens.derived`                          | `$lib/constants/`, `$lib/derived/` | Default + enabled tokens per chain.    |
| `network.derived`, `networks.derived`                           | `$lib/derived/`                    | Active network + chain predicates.     |
| `swap-amounts.store`, `swap-quote-activity.store`               | `$lib/stores/`                     | Accepted offers; pricing participants. |
| `spl-scaled-ui-amount.store`                                    | `$sol/stores/`                     | Each Solana mint's latest multiplier.  |
| `erc20-scaled-ui-amount.store`                                  | `$eth/stores/`                     | Each ERC-20's latest multiplier.       |

`swap.store` keeps `tokenListReturnFocus` across step remounts: Back restores the originating shortcut,
picks focus the selected control, and a missing shortcut falls back to the receive area.
It also keeps `receiveTokenPickerStep` and token-list filters so the receive selector reopens the
chosen shortcut view after a pick or Back, including in Get Token. Shortcuts replace that view;
a new pay token resets the remembered network step, and resetting the swap clears the memory.
The network view only reopens for a destination in the pay token's group on another network.
Its `tokenListReturnFocus` marks shortcut entries; reopening a selected token does not count as
shortcut use.

### Constants worth knowing

| File                                              | Where             | Notes                                                       |
| ------------------------------------------------- | ----------------- | ----------------------------------------------------------- |
| `app.constants.ts`                                | `$lib/constants/` | App-wide identifiers, env helpers.                          |
| `tokens.constants.ts`, `swap.constants.ts`        | `$lib/constants/` | Default tokens; swap params.                                |
| `routes.constants.ts`                             | `$lib/constants/` | Route paths — never hard-code routes.                       |
| `test-ids.constants.ts`                           | `$lib/constants/` | All `data-tid` test IDs go here.                            |
| `transition.constants.ts`, `screens.constants.ts` | `$lib/constants/` | Motion timings (`MOTION_*`, `SLIDE_*`) / breakpoint tokens. |

### Common utils

| Util                                                                      | Where                             | Purpose                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format.utils`, `bigint.utils`, `array.utils`, `json.utils`               | `$lib/utils/`                     | Generic formatting helpers.                                                                                                                                                                                                                                                                                                                                                 |
| `i18n.utils` (incl. `replacePlaceholders`)                                | `$lib/utils/`                     | i18n string interpolation.                                                                                                                                                                                                                                                                                                                                                  |
| `string.utils` (`truncateUtf8Bytes`)                                      | `$lib/utils/`                     | Cuts text to a UTF-8 byte limit without splitting a character — for limits the backend measures in bytes, such as an active-transaction row's `error` and ref values (`ACTIVE_USER_TRANSACTION_*_MAX_BYTES`), which a character count overruns on non-ASCII text.                                                                                                           |
| `backend-arg-size.utils` (`splitByBackendArgBytes`)                       | `$lib/utils/`                     | Splits a list sent to a backend method into consecutive calls whose Candid argument stays within `MAX_BACKEND_INGRESS_ARG_BYTES`, the backend's limit on the size of an argument. Use it for every backend call whose list grows with user data, as `save_user_transactions` and `set_many_custom_tokens` do.                                                               |
| `console.utils` (`consoleError`, `consoleWarn`)                           | `$lib/utils/`                     | The only allowed console wrapper.                                                                                                                                                                                                                                                                                                                                           |
| `error.utils`, `assert-amount.utils`, `validation` helpers                | `$lib/utils/`, `$lib/validation/` | Error & input validation.                                                                                                                                                                                                                                                                                                                                                   |
| `network.utils`, `networks.utils`                                         | `$lib/utils/`                     | Network ID predicates, `findEvmNetworkByChainId`.                                                                                                                                                                                                                                                                                                                           |
| `evm-source-tx.utils`, `evm-source-tx.services`                           | `$lib/utils/`, `$lib/services/`   | What the source chain says about an EVM transaction an active-transaction row tracks: receipt and confirmed nonce, with `replaced` only after two consecutive observations (`readEvmSourceTxOutcome`). Use it from any EVM swap poller rather than reading receipts by hand, with the one `confirmedNonceByChainId` the loader creates per tick.                            |
| `custom-tokens-refresh.services`                                          | `$lib/services/`                  | Orders the refreshes of the custom token list (`LoaderTokens`, the refresh after a save), which can overlap. Start one with `startCustomTokensRefresh`, accept its list with `acceptCustomTokensRefresh` before it reaches the stores, and write a store only while `isCustomTokensRefreshSuperseded` is false. Any new refresh path goes through it.                       |
| `active-user-transactions.services` (`isTransactionNeverLanded`)          | `$lib/services/`                  | Whether a row's transaction never reached the network: the chain's lookup (`isKnown`) did not know it twice in a row, five minutes apart, after an hour without a write to the row. Use it for any row written before a broadcast whose outcome can be unclear; `isBtcTransactionNeverLanded` is Bitcoin's.                                                                 |
| `wallet-connect.utils` (`acceptedContext`, `visibleMessageText`)          | `$lib/utils/`                     | Whether a WalletConnect proposal or request may be approved, from Verify's `isScam` verdict. Chain-agnostic: every review reads it from here. `visibleMessageText`: a message a dApp asks to sign as its review shows it, line breaks kept and control characters left out (show it with `whitespace-pre-wrap`, `dir="ltr"` and `[unicode-bidi:isolate-override]`).         |
| `wallet-connect.utils` (`getWalletConnectChainName`)                      | `$lib/utils/`                     | The network name for a WalletConnect CAIP-2 chain (`eip155`, `solana`, `bip122`), or the chain itself when OISY has no network for it.                                                                                                                                                                                                                                      |
| `token-id.utils`                                                          | `$lib/utils/`                     | Backend `TokenId` ↔ app token (`toBackendTokenId`, `tokenIdKey`), and `findTokenByBackendTokenId` for the token a row's stored `TokenId` refers to.                                                                                                                                                                                                                         |
| `token.utils` (`buildIcTokenLabels`)                                      | `$lib/utils/`                     | One unambiguous display label per IC ledger: the display symbol, plus the shortened ledger id wherever another ledger shares that symbol or spells out a suffixed label as its symbol. Build it once over every token the user can pick from and pass it down — labels computed per filtered list can present an impostor as unique. Never hand-roll symbol disambiguation. |
| `swap-tokens-filter.utils`                                                | `$lib/utils/`                     | The swap provider identifier space. `nativeSwapTokenIdentifier` is the one way to key a contract-less token (native ETH / SOL / BTC) — the category sets have no network dimension, so a bare symbol collides across chains. Never hand-roll it.                                                                                                                            |
| `swap-slippage-storage.utils`                                             | `$lib/utils/`                     | The max slippage the user last chose, in the tab's `sessionStorage` (`loadSwapSlippage`, `saveSwapSlippage`, `forgetSwapSlippage`). Guarded storage access only: `saveSwapSlippage` writes any value, so save through `keepSwapSlippage`. Kept out of `swap.utils` so `auth.services` can clear it after a successful sign-in without loading the swap code.                |
| `swap.utils` (`getInitialSwapSlippage`, `keepSwapSlippage`)               | `$lib/utils/`                     | The slippage the Swap and Get Token modals open and reset with: the saved one, else `SWAP_DEFAULT_SLIPPAGE_VALUE`. `keepSwapSlippage` is the one save path: it keeps only a value valid on every source network. `SwapSlippage` calls it when the editor closes, never on mount, so a half-typed value is never saved.                                                      |
| `swap.utils` (`getReceiveSwapTokens`, `sortSwapListTokens`)               | `$lib/utils/`                     | What the receive list offers for a pay token on all networks and all asset types (the providers' reach, on the networks `getReceiveNetworkIds` allows, the pay token left out), and the order a swap token list shows tokens in. Anything that previews the receive list reads these, never a filter of its own.                                                            |
| `nav.utils`, `before-navigate.utils`, `before-unload.utils`               | `$lib/utils/`                     | Navigation hooks.                                                                                                                                                                                                                                                                                                                                                           |
| `transitions.utils` (`fade`, `fly`, `slide`, `scale`, `blur`, `backdrop`) | `$lib/utils/`                     | Svelte's transitions and their parameter types, with OISY's timings and reduced motion built in. Lint refuses `svelte/transition` elsewhere.                                                                                                                                                                                                                                |
| `clipboard.utils`, `device.utils`, `events.utils`                         | `$lib/utils/`                     | Browser plumbing.                                                                                                                                                                                                                                                                                                                                                           |
| `css.utils` (`toCssUrl`)                                                  | `$lib/utils/`                     | A URL as a CSS `url()` value, quoted and escaped. Use it for every URL that goes into an inline style or a `style:` directive; a URL we do not author must never be interpolated into one unquoted.                                                                                                                                                                         |
| `html.utils` (`escapeHtml`)                                               | `$lib/utils/`                     | A value as plain text inside HTML. Use it for every value we do not author (a token symbol, an NFT collection name) before substituting it into a translated text that `Html` renders.                                                                                                                                                                                      |
| `timeout.utils` (`waitForMilliseconds`, `withDeadline`, `withTimeout`)    | `$lib/utils/`                     | A fixed delay, or a time limit on a promise: `withDeadline` resolves with a fallback, `withTimeout` rejects with `TimeoutError`. Neither cancels anything, so give them only work that is safe to repeat or to abandon.                                                                                                                                                     |
| `derived-memo.utils`, `certified-store.utils`                             | `$lib/utils/`                     | Store helpers.                                                                                                                                                                                                                                                                                                                                                              |

A swap provider without a token list answers `getSupportedDestinations` with a wildcard
instead of a set: `{}` in its own registry's category (Velora), or `{ <category>: 'any' }`
in another one (LI.FI's EVM → Solana). `computeReceiveSupportedTokens` in
`swap-tokens-filter.utils` counts either as a provider for that category without a list.

### Chain-specific utils worth knowing

| Util                                                                                                                                                                                          | Where                           | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sol-transfer-parties.utils`                                                                                                                                                                  | `$sol/utils/`                   | Transfer legs and the Sources / Destinations rules. One derivation for the WalletConnect review and the activity list; adapters onto both instruction mappers live here, do not re-derive parties per surface.                                                                                                                                                                                                                                                                                                                                                                                          |
| `sol-simulation.services` (`simulateSolTransaction`)                                                                                                                                          | `$sol/services/`                | What a Solana message would do to the user's accounts, from a simulation: deltas, control changes, the accounts it creates and closes. Best effort by default, as the WalletConnect review needs. A flow that signs exactly the bytes it simulates passes `replaceRecentBlockhash: false` (an expired blockhash fails the run) and `consistentSnapshot: true` (pre-state and run read at one slot, so nothing else reaching the accounts is folded in). It also returns the run's nested calls (`innerInstructions`) as the RPC gave them, raw where it cannot parse them (Anchor events among them).   |
| `lifi-sol-transaction.utils` (`jupiterRouteLegs`)                                                                                                                                             | `$lib/utils/`                   | The legs a Jupiter route ran, as Jupiter records them itself (its `SwapsEvent`, one `JupiterRouteLeg` per leg: input and output mint and amount, venue), read from `simulateSolTransaction`'s `innerInstructions`; `undefined` unless the run holds exactly one record that reads whole. Only Jupiter's program can write that record, as its event authority must sign it. Which legs run and which mint each sells hold when the transaction lands for the routes `decodeJupiterRoute` reads, whose steps each fix their swap; the amounts can change.                                                |
| `sol-source-tx.utils`, `sol-source-tx.services`                                                                                                                                               | `$sol/utils/`, `$sol/services/` | What the network says about a Solana transaction an active-transaction row tracks: its signature status (a verdict only once `confirmed`), then, without one, whether its blockhash can still land, read at or past a slot where it was valid (`minContextSlot`, since a node running behind calls a blockhash it has not seen invalid) and confirmed by a status read at or past it, with `expired` only after two consecutive observations (`readSolSourceTxOutcome`). The Solana counterpart of `evm-source-tx`: use it from any Solana swap poller rather than reading statuses by hand.            |
| `sol-transactions.services` (`loadSolTransactionMints`, `waitForSolTransactionMints`)                                                                                                         | `$sol/services/`                | Names and scales the mints Solana records mention, sharing a read under way between calls. A call waits only for mints the stores do not hold, so the due re-read of a held multiplier can end after it returns; `waitForSolTransactionMints` waits for the reads under way without starting any, as the wallet worker does before it posts what its stores hold.                                                                                                                                                                                                                                       |
| `sol-rent.utils`                                                                                                                                                                              | `$sol/utils/`                   | `rentExemptMinimumFor`: an account's rent-exempt reserve for any size, scaled from the chain's reserve for a token account (`getSolCreateAccountFee`). Solana lowers rent in steps, so never hard-code a lamport price.                                                                                                                                                                                                                                                                                                                                                                                 |
| `eth-error.utils` (`isDefinitiveTransactionRefusal`)                                                                                                                                          | `$eth/utils/`                   | Whether a broadcast failed because the node refused the transaction outright (insufficient funds, an invalid transaction), as opposed to an answer that can hide a transaction taken all the same (`already known`, `nonce too low`) or a transport failure. Decide from it before deleting anything recorded for a transaction.                                                                                                                                                                                                                                                                        |
| `eth-error.utils` (`isBroadcastRetriable`)                                                                                                                                                    | `$eth/utils/`                   | Whether broadcasting the same signed transaction again could still send it: neither refused outright nor answered as already in (`already known`, `nonce too low`). Identical bytes cannot be sent twice, so use it to retry a broadcast rather than signing anew.                                                                                                                                                                                                                                                                                                                                      |
| `eth-error.utils` (`isSendOutcomeUnknown`)                                                                                                                                                    | `$eth/utils/`                   | Whether a failed send may have reached the network all the same: every provider failed its submission (`EthSubmissionUnconfirmedError`) or a swap's broadcast outcome is unknown (`SwapBroadcastOutcomeUnknownError`), wrapped or not. A flow ends such a send rather than go back to its review: a second attempt would be signed with the next nonce, and both could execute.                                                                                                                                                                                                                         |
| `sol-error.utils` (`isSolSendRefusal`, `isSolNodeUnhealthy`, `isSolTransactionAlreadyProcessed`)                                                                                              | `$sol/utils/`                   | Whether the node refused to send a Solana transaction before forwarding anything (a failed preflight simulation, a node too far behind the cluster, a transaction it cannot read), whether it was too far behind (send the same bytes again: another node may take them), or whether it found the transaction already processed, which is its landing. `isSolSendRefusal` does not count a `SwapBroadcastOutcomeUnknownError`, a refusal that came after an attempt that may have been relayed: use it to decide whether a send's tracking row can go, as `isDefinitiveTransactionRefusal` does on EVM. |
| `spl-scaled-ui-amount.utils` (`parseScaledUiAmountConfig`, `scaledUiAmountMultiplier`, `toScaledUiAmount`, `fromScaledUiAmount`)                                                              | `$sol/utils/`                   | The scaled UI amount of a Token-2022 mint: its configuration from a parsed mint, throwing on an answer it cannot read rather than reading it as none; the multiplier in effect at a time; a raw amount as the token program's `AmountToUiAmount` states it, and back to the raw amount that states it, or the most below it, never more.                                                                                                                                                                                                                                                                |
| `spl-scaled-ui-amount.services` (`loadSplScaledUiAmounts`, `toSplRawAmount`, `toSplScaledAmount`, `toStoredSplScaledAmount`, `isSplScaledUiAmountToken`)                                      | `$sol/services/`                | Reads the multipliers of mints into `splScaledUiAmountStore`, again once a read is a minute old, and rejects for a mint it cannot read. Converts an amount of any token between OISY's scaled terms and the raw units the chain and swap providers count in, unchanged for tokens that do not scale; pass `maxAgeMillis: 0` for a read right before signing. `toStoredSplScaledAmount` takes the multiplier the store holds, without a read, for an amount shown again.                                                                                                                                 |
| `sol-scaled-ui-amount-display.utils` (`toDisplayedSplAmount`, `toDisplayedSolTransaction`, `toDisplayedSolInstructions`, `toDisplayedSolSimulationPreview`)                                   | `$sol/utils/`                   | Scaled copies of a Solana amount, record, instruction list or simulation preview, for rendering: records and simulations keep the raw amounts the chain states, since they are cached and checks read them, so never feed a copy to a check. An approval of the largest amount stays unlimited.                                                                                                                                                                                                                                                                                                         |
| `erc20-scaled-ui-amount.utils` (`toErc20ScaledUiAmount`, `fromErc20ScaledUiAmount`, `toDisplayedErc20Amount`)                                                                                 | `$eth/utils/`                   | The scaled UI amount of an ERC-20 (ERC-8056): a raw amount in the scaled terms, rounded down, and back to the raw amount that states it, or the most below it, never more. `toDisplayedErc20Amount` is a copy for display, with the multiplier the store holds.                                                                                                                                                                                                                                                                                                                                         |
| `erc20-scaled-ui-amount.services` (`loadErc20ScaledUiAmount`, `toErc20RawAmount`, `toErc20ScaledAmount`, `toStoredErc20ScaledAmount`, `toErc20TransferAmount`)                                | `$eth/services/`                | Asks a token once, through ERC-165, whether it scales, and reads its multiplier into `erc20ScaledUiAmountStore`, again once a read is older than the balance refresh; rejects for a token it cannot read. Converts an amount between OISY's scaled terms and raw units, unchanged for tokens that do not scale; pass `maxAgeMillis: 0` for a read right before signing. `toErc20TransferAmount` sends the whole raw balance for the whole balance shown.                                                                                                                                                |
| `scaled-ui-amount.services` (`isScaledUiAmountToken`, `toRawTokenAmount`, `toScaledTokenAmount`, `toStoredScaledTokenAmount`)                                                                 | `$lib/services/`                | The same conversions for a token of any chain, handed to its chain's service: for a provider that takes tokens of several chains, as a swap does.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `fee.services` (`getL1DataFee`)                                                                                                                                                               | `$eth/services/`                | The OP-stack L1 data fee upper bound, `undefined` off OP-stack chains. Pass `unsignedTxSize` for a transaction that carries calldata: the default bounds a transfer.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `swap.services` (`swap`, `beforeBroadcast`)                                                                                                                                                   | `$eth/services/`                | Signs and broadcasts a swap transaction, sending the same bytes again while the outcome is unknown; `beforeBroadcast` runs between the two with the signed hash and nonce, for a flow that must record the transaction before it can move funds.                                                                                                                                                                                                                                                                                                                                                        |
| `swap.services` (`waitForSwapAllowance`)                                                                                                                                                      | `$lib/services/`                | The allowance poll after an approval, before a swap is sent: use it rather than another retry shape.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `btc-psbt.utils` (`btcAddressToOutputScript`, `btcOutputVSize`)                                                                                                                               | `$btc/utils/`                   | The output script that pays a BTC address on a given network, P2TR included, without an ECC library, refusing an address for another network; and that output's vsize, which every fee estimate prices the recipient with (the largest output while the recipient is unknown). Use them rather than bitcoinjs-lib's `address.toOutputScript`, which throws on P2TR without `initEccLib`. They are not in `btc-address.utils` because a web worker imports that module, and bitcoinjs-lib would go into the worker's bundle.                                                                             |
| `btc-psbt.utils` (`buildBtcSendPsbt`, `buildBtcScriptOutputsPsbt`, `btcScriptOutputVSize`, `finalizeSignedBtcPsbt`), `btc-sign.services` (`createBtcPrehashSigner`, `signAndFinalizeBtcPsbt`) | `$btc/utils/`, `$btc/services/` | A BTC send's PSBT in the chain fusion signer's layout, signed with the caller's key through `btc_sign_prehash`, its signatures checked before it is finalized. `buildBtcScriptOutputsPsbt` builds around outputs given as scripts (an `OP_RETURN`, a provider's deposit), kept byte for byte, with the change at a given index; `btcScriptOutputVSize` sizes such an output for the fee. `createBtcPrehashSigner` is the one signer for the caller's BTC key; WalletConnect's `signPsbt` uses it too.                                                                                                   |

### REST + workers

| Module                                                                                       | Where            | Purpose                                                       |
| -------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------- |
| `coingecko.rest`                                                                             | `$lib/rest/`     | Spot / token prices.                                          |
| `blockchain.rest`, `blockstream.rest`                                                        | `$lib/rest/`     | BTC explorer endpoints.                                       |
| `kongswap.rest`, `icpswap.rest`, `near-intents.rest`, `harvest.rest`, `open-crypto-pay.rest` | `$lib/rest/`     | Swap providers + harvest.                                     |
| `lifi.rest`                                                                                  | `$lib/rest/`     | LI.FI quotes (SDK-based).                                     |
| `relay.rest`                                                                                 | `$lib/rest/`     | Relay request status.                                         |
| `frontend-api-keys.services` (`frontendApiKey`)                                              | `$lib/services/` | A provider's backend API key, else built-in; also in workers. |
| `exchange.worker`, `auth.worker`                                                             | `$lib/workers/`  | Background polling.                                           |

### Per-provider swap quote cache

Every swap provider is re-quoted every `SWAP_AMOUNTS_PERIODIC_FETCH_INTERVAL_MS`. A provider
whose rate limit cannot take that cadence throttles inside its own quote service; the fan-out
stays unchanged. The precedent is `fetchLifiSwapQuote` (`$lib/services/lifi-swap.services.ts`):

- One module-level entry `{ key, result, settledAt? }`. `key` is the serialised request, and
  `result` is the promise rather than its value, so a request still in flight is shared, however
  long it takes.
- The interval runs from `settledAt`, not from the request: the same key gets the cached answer,
  a failure or "no route" included, until the interval has passed since it settled. Any other
  key fetches immediately and replaces the entry.
- Give the request a timeout (`AbortSignal.timeout`, as `xrpl.rest` does): a request that never
  settles would otherwise pin the entry, and hold back every other provider's offer, since the
  swap form shows its offers once all providers have answered.
- Serialise the key from your own request object, and hand an SDK that writes into its argument
  a copy.
- Export a reset (`resetLifiQuoteCache`) as the test seam, as `clearNearIntentsTokensCache` does.
- Only display quotes go through the cache. A quote that is executed is requested again from the
  REST layer directly.

## When to extract a new shared block

Extract when **all** are true:

- The same shape (markup or function signature) exists in ≥ 2 places.
- The variation is small enough to express as props.
- The new abstraction has a name a non-author would recognise.

Don't extract speculatively for a single caller. The added indirection
costs more than the duplication.

## When to introduce a new top-level concept

Almost never. The taxonomy is closed. If you genuinely think a new bucket
is needed (e.g. a new feature folder under `$lib/components/`), surface it
in the PR description and ask the human owner before doing it.

## Landing artwork

`LandingWalletPreview` renders the signed-out wallet illustration as an inline SVG with intrinsic dimensions, app theme tokens, existing icons and sample balances. The landing page imports it only when the signed-out view renders and reserves its aspect ratio while the chunk loads. Keep its presentation independent of authenticated wallet state. The device outlines and screen clips use the same continuous corner curves, with the outer radius derived from the screen radius, bezel padding and border width. The device screens are visible as soon as the artwork mounts. When motion is enabled, the whole artwork rises together and the desktop balance card and top-right controls rise into place within it. The phone lifts into place and the token rows enter one by one. The portfolio counts up in whole dollars as the rows enter, using the final localized amount’s right edge to keep the digits aligned. It shows the exact balance as the rows settle. The network menu opens once the balance and rows have settled. The sign-in block keeps its one-time 300ms entrance (12px upward movement, 4px blur, opacity). Keyboard focus reveals controls immediately and preserves the animation timeline. Under reduced motion, the sign-in block uses `MOTION_REDUCED_FADE_DURATION` (100ms), and the artwork stays still.

The sections below the artwork (`LandingSections`) load as their own lazy chunk, like the artwork. Each block enters once, the first time it scrolls into view, through the `landingReveal` attachment in `$lib/utils/landing-reveal.utils.ts`: the same 300ms, 12px and 4px blur as the sign-in block, with copy first and its visual `LANDING_REVEAL_STAGGER` (100ms) later. The hero's CSS entrance reads the same `LANDING_REVEAL_DURATION` and `LANDING_REVEAL_STAGGER` (`$lib/constants/landing.constants.ts`) as CSS variables, with its step order in `LANDING_HERO_STEP`; section ids live in `LANDING_SECTION_IDS`. Section headings (eyebrow, `h2`, description) render through `LandingHeading`. Blocks already scrolled past on reload or back navigation appear without animation. Under reduced motion they only fade, for `MOTION_REDUCED_FADE_DURATION`. The section visuals are small sample interfaces built from theme tokens and existing icons inside `LandingPreviewFrame`, which keeps the outer radius equal to the inner radius plus its padding. By default the frame exposes one labelled image to assistive technology and makes its sample controls inert. The currency preview opts in to an interactive frame with native currency controls and announces the formatted sample balance. The preview pairs currencies with supported languages and falls back to the page language for currencies without a match. It reads the preview labels through `loadLanguage`. Selecting a currency updates only the preview. The closing sign-in block passes `testIdSuffix` so its buttons do not share the hero's test ids.

The signed-out header links to the top of each featured section with native fragments. When the lazy sections mount, they resolve a landing fragment so an early click or a direct link reaches and focuses the section.

The production Vite build puts `LandingSections` and its exclusive static dependencies in the `landing-sections` chunk. Components in that chunk use `css="injected"` for scoped styles to keep those styles out of SvelteKit's startup stylesheets.

Hold and Swap use the same illustrative USD rate for sample prices, balances, and fees. They pass it to `TokenExchangeBalance` and `TokenInputAmountExchange` through the optional `fiatExchangeRate` prop. Regular wallet displays use the saved currency and the exchange worker's rate.

`LandingBorrowPreview` stacks two equal-height `LandingPreviewFrame` examples in the Borrow and Earn section when `EARNING_ENABLED` is on. The stack rotates every five seconds while at least half is visible and the tab is active. Hover pauses rotation, and keyboard focus or a manual choice stops it until the visitor selects Play. Reduced motion disables automatic rotation and makes manual changes instant. Assistive technology receives the front example's image label, and the sample actions remain inert. When Earn is off, the page shows one Borrow preview and uses Borrow copy for both the section and its navigation links.

## Overlay keyboard behavior

`overlayFocus` in `$lib/utils/overlay.utils.ts` is the shared Svelte action for
blocking popovers, modal dialogs and dismissible bottom sheets. It enters focus,
contains Tab and programmatic focus, handles Escape only on the topmost overlay,
and preserves child autofocus. It restores a connected opener through the overlay return chain, including when a popover closes while its child modal opens. Confirmation popups and the global busy overlay participate in the same stack. Busy uses `priority: 'high'` to keep keyboard focus above later-mounted dialogs, matching its visual layer. Overlays at the same priority keep their mounting order; dismissing Busy activates the most recent remaining dialog and preserves the original opener for final focus restoration.
Regions drawn above overlays that must stay reachable carry `data-overlay-reachable`
(the toasts): focus may enter them, and Tab crosses from the overlay's last control into
them and back. Escape is ignored while an input method is composing.
Screen readers ignore live regions outside an open modal dialog, so the action also moves
the toasts' announcer (`data-toast-announcer`, from `Toasts`) into the topmost overlay, and
back to `data-toast-announcer-home` once none is open. Toast callers need no live region of
their own.
The panel that carries the action has `tabindex="-1"` and `outline-none`, so a
click on its empty space keeps focus in the overlay without a ring around the panel.
Use dialog semantics for mixed controls; do not assign `role="menu"` without
implementing menu-item navigation.

`Toggle` accepts `showLabel` for a full-row labelled switch. Use this instead of
putting a switch inside a clickable row. Selection buttons expose `aria-pressed`
through `Button.pressed` or the selectable list primitives.

When a row needs a control of its own (the top-rate tag on token rows), pass it as
`LogoButton`'s `endAction` (through `TokenCard`): it sits on the right, just before
the end values and centred with them, and the row's button then lies under the
content and is named by the rest of it, so the two buttons never nest.

Token rows and navigation entries use an inset keyboard focus outline so rounded and scrolling list containers cannot clip it. Token-group headers pass their expanded state through `TokenCard` and `LogoButton` to the native button.

## Consistent app menu surfaces

Popover panels share `--overlay-box-shadow` with modals: a translucent edge and layered depth in light mode, a subtle white edge in dark mode. Do not add solid panel borders; retain real dividers and keyboard focus outlines. Bottom sheets retain their separate `--bottom-sheet-box-shadow`. Popovers restore a system-color border in forced-colors mode, where shadows are suppressed.

Use the opt-in `menu-surface` class for app menus built from existing list, logo and navigation buttons. Shared styles in `global/menus.scss` define 48px minimum rows (24px line-height plus 12px vertical padding, without button borders or inter-row gaps), 16px labels, 12px vertical / 8px horizontal padding, 8px row corners and inset keyboard focus. Use `menu-heading`, `menu-row-label`, and `menu-divider` within that surface. Network logos remain brand assets; action icons use the existing Lucide set. `NetworkLogo` shows a network's monochrome `icon` by default and its brand-coloured `iconColored` inside a screen that sets `COLORED_NETWORK_LOGOS_CONTEXT_KEY` (the swap and send modals do), so the choice is made once per screen rather than passed down every component. Theme changes temporarily suppress transitions through `data-theme-changing`, then restore them after painting the new theme.

Row density comes from `--menu-row-min-height`, `--menu-row-padding-block` and `--menu-row-padding-inline` (`global/variables.scss`, 48 / 12 / 8 px), so a denser host changes the numbers without restating the row selectors.

### Dropdown triggers

Every dropdown trigger except the native `Select` uses `.dropdown-button` (`DropdownButton`, `FilterChip`, `MultiSelectDropdown`). The shared rule in `global/button.scss` owns its whole look: 40 px (44 px under `pointer: coarse`), 16 px medium text, the border colour, the open state (`opened`, announced with `aria-expanded`), the pressed fill and the chevron, `IconExpandMore` in `.dropdown-chevron`, which turns over while open. Set only the `border` class in markup: a `border-*` colour utility would out-rank the open-state border, because `button.scss` is in the base layer.

The `compact` modifier is the filter-chip size: 32 px, 14 px text, fully round, with `hit-area hit-area-touch` keeping the tap area at 40 px (44 px on touch). `with-icon` pulls the start in for a leading logo, and `has-value` tints a trigger whose value is not the default. `FilterChip` (`$lib/components/ui/`) is a whole filter: that trigger, a clear button and the `Popover` with the options you pass as children, like `Dropdown`. A new filter gives it a label, a panel label and its rows; `NetworkFilterDropdown` and `TokenCategoryFilterDropdown` are the two in the token pickers, side by side in `ModalTokensList`, network first. A network the picker locks is a plain label, not a disabled trigger. `ModalTokensList` applies both filters itself, and a remembered value the list does not offer reads as "all" without being cleared.

A trigger that sits beside 40 px icon buttons, such as the header network selector, takes `buttonHitArea` on `Dropdown` (`hitArea` on `DropdownButton`): under `pointer: coarse` it stays 40 px, level with them, and only its tap area grows to 44 px (`relative hit-area hit-area-touch`).

### Dropdown panels

Pickers, filters and short option menus open a `Popover` (or `ResponsivePopover`) with `dropdown`, which `Dropdown` and `MultiSelectDropdown` set themselves: an 8 px inset, 36 px rows with a 12 px inset in line with the search text, a 40 px `InputSearch` (through the `--input-padding-*` and `--input-block-gap` hooks in `InputBase`), an inset focus ring and no row dividers. Under `pointer: coarse` rows and search grow to 44 px. Rows keep their own hover, pressed and focus fill (`row-feedback`: the hover fades in over 150 ms, the pressed fill shows at once), and menu rows keep their text colour on hover. Build the content from `menu-surface` rows, `ListItemButton` or `ListItemCheckbox`; do not override row sizes per component. Give each `Popover` an `ariaLabel` (it falls back to the anchor's label, then to the user menu's) and anchor it to the button that opens it, so closing the panel puts focus back there. Icon triggers of these menus keep their look and add `relative hit-area hit-area-touch` for a 44 px tap area on touch screens. The user menu is a dropdown too: its labelled controls use `MenuControlRow`, and its buttons and dividers sit on the 8 px panel inset. A picker opened from a row renders inline but keeps its own rows: a modal (the phone form) gets full-size rows back. On phones, `ResponsivePopover` and `Dropdown` with `asModalOnMobile` switch to a sheet or modal at their `Responsive` breakpoints; a bare `Popover` stays a popover, with 44 px rows on touch.
