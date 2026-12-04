# OISY Wallet — Product Description

This document is the living description of OISY's product behaviors. It is read by Claude Code at the start of every session to provide context for implementation work.

---

## What is OISY

OISY is a browser-based, network-custodial, multi-chain wallet powered by the Internet Computer's chain fusion technology. It lets users receive, hold, and send native ICP, ICRC-1, ETH, ERC-20, BTC, SOL, and XRP without browser extensions or mobile apps. Keys are never held by a single entity — they are generated and managed using threshold cryptography across ICP replica nodes.

Users authenticate via Internet Identity (WebAuthn), making OISY cross-device by default. The entire application — frontend and backend — is served from the chain.

---

## Navigation

The primary navigation is a desktop **sidebar** and a mobile **bottom bar** that share one set of destinations arranged by a grouped information architecture: **Portfolio**, **Finance**, and **More**. The grouping is intentionally different per form factor — the mobile bar has limited slots, so Notes earns a top-level slot there while NFTs lives in the More group; on desktop NFTs sits in Portfolio and Notes lives in More.

- **Portfolio** — Assets, NFTs, Activity.
- **Finance** — Trade, Earn, Borrow.
- **More** — Notes, Explore, Rewards, Tools, Help, Settings.

On **desktop** every section is laid out at once under a non-interactive heading (**Portfolio** / **Finance** / **More**); nothing is hidden behind a tap and there is no "menu-open" state. There is exactly **one** "current page" signal and it is blue; it always lands on the actual page the user is on, never on two things at once.

- **NFTs is a first-class destination.** It has its own page (`/nfts/`) reached from a dedicated nav item, and is **no longer** a tab inside Assets. As a standalone page it shows **no Tokens / Earning / Trading tab bar** — only its own header (search, refresh, sort, settings) — while the other Assets pages keep their tabs. On that page the hero shows a **total NFT count** (e.g. "12 NFTs") with **per-network count pills** (e.g. "ICP · 8") instead of a fiat balance — an NFT portfolio has no single fiat figure — and the total matches the rendered list. Privacy mode does not hide these counts.
- **Finance destinations.** **Earn** (`/earn/`) is a standalone destination, distinct from the Earning tab inside Assets. **Trade** and **Borrow** carry a **`NEW`** tag and — since each has a single provider today — route **directly to that provider's page**, skipping the intermediate category page: Trade to the **OISY TRADE** provider page (`/providers/oisy-trade/`), Borrow to the Liquidium provider page (`/providers/liquidium/`). The Assets **Trading** tab (`/trading/`) remains a distinct surface. Trade and Earn each appear only while their feature flag is on.
- **Notes** is reachable directly from the navigation (in addition to the user menu). For now it opens the Notes modal rather than a page, so it never takes the blue "current page" treatment (a Notes page is a planned follow-up).
- **Rewards** is no longer a top-level item; it lives in the More group, while its content also lives inside the Earn page.
- **Tools** (`/tools/`) sits in the More group after Rewards, under a wrench icon: last in the desktop sidebar's More section, and before Help and Settings in the mobile More sheet. It is not flagged, since the page always holds Export data; its Canister top-up card follows its own flag ([Tools](#tools)).
- **Help** (`/help/`) — behind `HELP_ENABLED` (`src/frontend/src/env/help.env.ts`, on for local, staging, beta and production builds), which gates the navigation entry only; the route itself is unguarded — sits in the More group directly before Settings, under a life-buoy icon. The user menu keeps its own link straight out to the external help centre; the two do not compete, because the navigation entry is Help and the menu entry is Support.

On **mobile** the bottom bar has five slots: **Assets · Activity · Finance · Notes · More**. **Finance** is a raised center **cradle** (layers icon) and **More** is the right-hand entry; each opens a **bottom sheet** of its children (Finance: Trade / Earn / Borrow; More: NFTs / Explore / Rewards / Tools / Help / Settings) under the group name. The bar **stays visible while a sheet is open** so the opened entry can show its state: a **grey** "pressed" fill when the sheet is open over another page (the current page keeps its blue), and a **blue** treatment when the entry owns the current page — with the active child marked inside the sheet. Tapping the open entry again, the backdrop, or any destination closes the sheet, and so does an item that opens a modal. (These open-state signals are mobile-only; desktop shows every group at once with no "menu-open" state.)

The desktop sidebar's logo header and social-links footer remain a follow-up.

Once signed in, the **header** (logo, network switcher, scan, profile) stays at the top while
the page scrolls on any window from 768 px wide, as the sidebar beside it does; on phones it
scrolls away and the bottom bar stays. Signed out (the landing page and public pages), it
scrolls away at every width. Where the content column leaves no room beside it, the header gets out of the
way: below 1280 px the network switcher shows only the network's logo, and below 1088 px, where
even the icons sit over the content, a frosted band in the page colour appears behind them once
the page is scrolled, so rows pass under it instead of showing through. There, the pinned section
headers (the Assets bar, the date labels in Activity) pin just below the band rather than under
it. Opening the user menu from the header dims and blurs the page behind it, as the More menu
and dialogs do.

---

## Interaction feedback

Everything that can be pressed shows that it is being pressed, while it is held, and lets go
smoothly when released.

- **Buttons** with text shrink slightly, to 98 %; icon buttons shrink to 96 %. Wide buttons
  get the smaller press because the same scale takes far more off a wide element.
- **Colours** of the shared buttons and full-width rows change in 150 ms. Buttons that take a
  light-blue fill on hover (the theme switch, contact actions, the profile menu) and the rows
  are one step darker pressed than on hover. Dropdown triggers ("All networks", the language
  picker) darken one step the moment they are pressed, then keep their light-blue fill while
  their list is open.
- **Rows** that span the full width do **not** shrink. They darken one step instead: a 20 %
  OISY-blue fill over their 10 % hover, shown the moment the row is pressed and fading back on
  release, so even a quick click shows it.
- **A row does not light up when a control inside it is pressed** (a copy icon, a toggle); the
  control shows its own press.
- **Hover** colours appear only on devices that can hover, so a tap on a phone does not leave
  a button coloured until the next tap.
- With **reduced motion** turned on in the system, nothing shrinks; colours still change.
  **Disabled** buttons show nothing.
- iOS Safari applies pressed styles only when the page listens for touches, so the app
  registers a passive touch listener for that reason alone.
- **Copying** an address, hash or ID confirms on the button: the copy icon turns into a check
  for 2 seconds and screen readers hear the "… copied" text. Copy buttons show no toast; a
  row that copies when tapped as a whole keeps its toast, since nothing on it changes. When
  the browser blocks the clipboard, an error says so (inline on the note share screen, where
  a toast would sit behind the sheet).

Where it applies:

- **Token lists.** Token rows on Assets, the rows inside a token group and every other list of
  logo rows with a click (earning positions, swap providers, networks, recent destinations,
  the token and NFT settings menus) take the pressed fill. An expanded token group's header
  opens and closes the whole card, so hovering it outlines the whole card, sub-tokens
  included; a fill would not do, since on the white card the row hover is the page colour.
- **Activity and other lists.** Transaction rows, tip history, notes, contact addresses, OISY
  Trade orders and positions, and the mobile activity filter rows take the same pressed fill.
  In a contact address row, Edit and Delete act on their own: pressing them does not also
  copy the address, which the row does when tapped as a whole, and the row's action icons no
  longer overlap each other on phones. Holding Space on a focused transaction or tip row
  shows the same fill as a press.
- **Navigation.** In the desktop sidebar and the menus, a pressed entry darkens one step past
  its hover and selected colour. On the mobile bar, a pressed entry's icon and label shrink
  slightly (Finance shrinks its circle) with **no** colour change, so grey still means only
  that a sheet is open and blue only the current page. The cards in the mobile group sheets
  press like buttons.
- **Cards.** NFT and collection cards press like text buttons and keep their hover lift;
  disabled cards and the non-interactive NFT card do not press. The Explore dApp cards and
  the reward cards press too, with no hover of their own. Colours meant for dark mode follow
  OISY's theme setting, not the device's, so a user who picked a theme different from their
  system sees the matching NFT badges.
- **Links and icon links.** Text links (Go to collection, Learn more, breadcrumbs, the terms
  and privacy links) and link-style icons (copy, open in explorer, back) turn a step darker
  blue on hover and while pressed; in dark mode a step lighter, so they stay readable on the
  dark card. Text links do not shrink; icon ones press like icon buttons.
  Links inside explanatory text do the same: About OISY, the Harvest stake terms, the
  home-screen warning and the note about hidden small transactions.
- **Amount forms.** The swap flip button presses like an icon button, and its arrow turns a
  half-turn each time the tokens swap, back the other way on the next swap (with reduced
  motion it flips at once, without the turning animation). **Max** presses, darkens on hover while the amount is valid, and can be hit
  across 40 px without reaching the amount field above it.
- **Small controls.** Close, clear and help buttons (toasts, banners, info boxes, modals,
  popovers, the search field, the settings, rewards and earning help toggles, the copy and edit
  icons next to addresses and IDs, the dismiss button on active transactions) press like icon
  buttons and can be hit across at least 40 × 40 px while looking the same size. Where a
  neighbour sits closer (a copy icon right next to a link, a modal's close next to its header
  actions), the tap area only grows up and down, so two tap areas never overlap. The help toggles say whether
  their explanation is open.

### Overlay interaction

Blocking popovers and dialogs move keyboard focus into their controls, keep it
inside while open, close the topmost overlay with Escape, and restore the opener.
Toasts stay reachable while a dialog is open: Tab moves on from the dialog's last
control to their Close buttons and back, so a notification can be dismissed without
closing the dialog. Escape that only cancels typing in an input method closes nothing.
Token list settings expose labelled switches and their current checked state.
Sorting, network selection and appearance buttons expose their selected state.

### Motion

- **Overlays** clear quickly: toasts enter over 200 ms and leave over 150 ms with a short
  movement; modal panels take 125 ms each way. Popovers grow from 96 % in 150 ms and
  leave in 100 ms. The page dims and blurs smoothly in 75 ms and clears in 150 ms;
  bottom sheets open in 250 ms and close in 200 ms. Reduced motion removes movement
  and caps fades at 100 ms; height changes happen at once. Modal and popover panels
  and backdrops finish their individual exits before the overlay disappears.

- **Bottom sheets** cast the shared overlay shadow in both themes; their desktop inline
  form stays flat.

- **State icons** cross-fade over 300 ms: progress to success or failure, privacy, theme,
  and hiding or showing an NFT. Like copy confirmation, each can reverse during a swap
  and appears immediately in its initial state. With reduced motion, icons fade in
  100 ms without shrinking or blurring. Failed progress steps transition directly to the
  failure icon without briefly showing success. The NFT hide/show icon waits until loading ends
  before swapping, so the change remains visible even after a slow response.

- **Pills** press like text buttons. **Tabs** emphasize their label while held without
  shrinking. **Toggles** move their knob and change colours over 150 ms, with hover
  only on devices that support it. Under reduced motion the knob moves at once while
  the colours still change smoothly.

- With **reduced motion** turned on in the system, pulsing loading placeholders hold still,
  and so do the decorative animations: the dApp Explorer's UFO in the navigation, the AI
  assistant button, the Scan QR icon, and the astronaut on the idle signer screen. Progress
  spinners keep turning, since they are often the only sign that something is happening.

### Motion

- Things that fade, fly or scale in take **200 ms**, slowing as they settle, and leave in
  **150 ms**, speeding up as they go; most used to take 400 ms both ways. Sections that
  open and close, such as an error line appearing under a field, keep their 250 ms.
- With **reduced motion** turned on in the system:
  - nothing slides, flies or scales in: it fades in over 100 ms instead, and sections open
    and close at once;
  - pulsing loading placeholders hold still, and so do the decorative animations: the dApp
    Explorer's UFO in the navigation, the AI assistant button, the Scan QR icon, and the
    astronaut on the idle signer screen;
  - progress spinners keep turning, since they are often the only sign that something is
    happening.

#### Landing artwork loading

The landing illustration reserves its aspect ratio before downloading and loads eagerly without a dynamic-import waterfall. As a deliberate exception to the faster in-app motion timings, this one-time landing entrance runs over 300ms with a 12px upward movement and a subtle blur, with sections staggered by 100ms. The entrance begins with the page, without waiting for artwork; sign-in stays interactive and keyboard focus reveals controls immediately. Feature cards use translation only so their frosted backdrop stays intact. Reduced-motion users get the shared 100ms opacity-only fade with no stagger; feature cards stay still. Progress spinners keep turning. Focus reveals controls without restarting their entrance when focus leaves.

The landing keeps the existing CircularXX font, preloads its regular and bold faces, balances headline wrapping, and uses comfortable line spacing for feature descriptions and sign-in terms. Signed-out header labels stay intact at narrow widths.

---

### App menu consistency

Token and NFT sorting and settings, network selection and the account menu share row sizing, typography, separators and keyboard focus treatment. Theme changes apply colors immediately without triggering every color transition.

## Analytics

OISY uses [Plausible](https://plausible.io/) for privacy-friendly, cookieless analytics. Plausible is initialized once at app boot via the `@plausible-analytics/tracker` npm package. All events are fired through the central `trackEvent()` function in `src/frontend/src/lib/services/analytics.services.ts`, which wraps the tracker in a try/catch so analytics never disrupts the user flow.

The event schema and conventions are documented in [`docs/ai/frontend/analytics.md`](frontend/analytics.md) — the canonical reference — alongside the `PLAUSIBLE_*` enums in `src/frontend/src/lib/enums/plausible.ts`. Common attributes include `event_context`, `event_key`, `event_value`, `source_location`, `source_sublocation`, and the derived `source_path`.

### "Learn More" Link Tracking

Every "Learn more" link in the UI fires the `open_documentation` Plausible event on click, using the following attribute values:

| Attribute            | Value                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `event_context`      | `learn_more` (`PLAUSIBLE_EVENT_CONTEXTS.LEARN_MORE`)                                              |
| `event_key`          | `link` (`PLAUSIBLE_EVENT_EVENTS_KEYS.LINK`)                                                       |
| `event_value`        | destination URL                                                                                   |
| `source_location`    | snake_case identifier for the component/page (`PLAUSIBLE_EVENT_SOURCE_LOCATIONS`)                 |
| `source_sublocation` | set only when a page has multiple "Learn more" links                                              |
| `source_path`        | derived dashboard-scannable column: `<source_location> / <source_sublocation?> / <English label>` |

The event payload is built via the `buildLearnMoreEvent()` factory helper in `src/frontend/src/lib/services/analytics.services.ts` and passed as the `trackEvent` prop to the `ExternalLink` component. The helper takes a `labelKey` (an i18n dot-path), uses it to resolve the English label from the bundled `en.json` for `source_path` (with OISY placeholders like `$oisy_short` expanded), and never re-emits the key itself in the payload.

**Tracked links:**

| Component                            | `source_location` | `source_sublocation`      |
| ------------------------------------ | ----------------- | ------------------------- |
| LockPage                             | `lock`            | —                         |
| NftImageConsentModal                 | `nft`             | —                         |
| ReferralCodeModal                    | `referral`        | —                         |
| ScannerInfo (scan)                   | `scanner`         | `scan`                    |
| ScannerInfo (pay)                    | `scanner`         | `pay`                     |
| Settings                             | `settings_page`   | `hide_micro_transactions` |
| ToolsExportData                      | `tools_page`      | `export_data`             |
| SettingsExperimentalFeatures         | `settings_page`   | `experimental_features`   |
| WelcomeModal                         | `welcome`         | —                         |
| EarningHeader                        | `earn`            | —                         |
| SignerSignIn                         | `signer`          | —                         |
| RewardsRequirements                  | `rewards`         | `requirements`            |
| TransactionsFilterContactsEmptyState | `transactions`    | —                         |
| LiquidiumInfoBox                     | `liquidium`       | —                         |

**Excluded:** `HarvestAutopilotOverview` / `LiquidiumProviderHero` (scroll anchor, not an external link), `DappsCarouselSlide` / `DappCard` (buttons with no href), `RewardModal` / `RewardStateModal` / `Rewards.svelte` (tracked separately with custom reward event names).

**Deferred to a follow-up:**

- `Erc20Icp` — uses a custom `IconInfo` and a scoped white-text style block that `ExternalLink` cannot represent without a custom-icon slot.
- "Learn more" / "Read more" links embedded as raw `<a>` tags inside i18n strings rendered via `<Html text={...}>` / `{@html}` — they cannot be wired through `ExternalLink.trackEvent` without an i18n refactor (split the string at a placeholder and render the link separately) or a delegated click handler. Known cases: `activity.info.hidden_micro_transactions`, `core.warning.standalone_mode`, `tokens.warning.trust_token`.

### Personal notes tracking

The [Personal notes](#personal-notes) feature emits two structured Plausible events, both under `event_context: personal_notes` and content-free — no event ever carries the note text, a note id, the share token, the share key, or PII. Both follow the domain-service pattern (the action in `event_modifier`, the outcome in `result_status`) described in [`analytics.md`](frontend/analytics.md).

**`personal_note`** — the note lifecycle. Every event also carries `source_location: notes`.

| `event_modifier` | Fires when             | `result_status`     | Extra                                                                         |
| ---------------- | ---------------------- | ------------------- | ----------------------------------------------------------------------------- |
| `create`         | a note is created      | `success` / `error` | `event_value: first_note` on the user's first note; `result_error` on failure |
| `edit`           | a note is edited       | `success` / `error` | `result_error` on failure                                                     |
| `delete`         | a note is deleted      | `success` / `error` | `result_error` on failure                                                     |
| `open`           | the Notes modal opens  | `success`           | —                                                                             |
| `view`           | a note's preview opens | `success`           | —                                                                             |

**`personal_note_share`** — the [share](#sharing-a-note) funnel, a single event covering both the creator and the recipient, under `event_subcontext: share`. The step rides in `event_modifier`; `source_location` is `share_dialog` for creator steps and `recipient_page` for recipient steps.

| `event_modifier` | Side      | Fires when                         | Extra                                                                          |
| ---------------- | --------- | ---------------------------------- | ------------------------------------------------------------------------------ |
| `open`           | creator   | the share dialog opens             | —                                                                              |
| `open`           | recipient | the link page opens                | —                                                                              |
| `create`         | creator   | a share link is created            | `single_use`, `expiry` (e.g. `7d`), `result_status`, `result_error` on failure |
| `reveal`         | recipient | the note is revealed               | `single_use`                                                                   |
| `copy`           | recipient | the revealed note is copied        | —                                                                              |
| `close`          | recipient | the revealed note is dismissed     | —                                                                              |
| `unavailable`    | recipient | the link is dead / expired / used  | —                                                                              |
| `discover`       | recipient | the "Discover OISY" CTA is clicked | `source_detail` (`outro` / `unavailable`)                                      |

Recipient-side steps fire on the logged-out public share page and stay anonymous. This consolidates six former flat `note_share_*` events into one; dashboards filter the funnel by `event_modifier` / `source_location`.

### Trading tracking

The [OISY Trade](#finance-destinations) DEX flows emit two structured Plausible events, both under `event_context: trading` with `event_provider: OISY Trade`, following the domain-service pattern (the action in `event_modifier`, the outcome in `result_status`). They carry only public chain data — token symbols, amounts, limit prices, and USD values — never a principal or PII. USD values are exact (`amount × exchange-rate price`), consistent with the `swap_offer` (Velora) event.

**`limit_order`** — placing and cancelling a limit order.

| `event_modifier` | Fires when           | `result_status`                 | Properties                                                                                                                                                                                        |
| ---------------- | -------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`         | an order is placed   | `executing` → `success`/`error` | `token_symbol`/`token2_symbol` (base/quote), `side`, `order_type`, `token_amount`, `price`, `token_usd_price`/`token2_usd_price`, `token_usd_value`/`token2_usd_value`; `result_error` on failure |
| `cancel`         | an order is canceled | `executing` → `success`/`error` | same block minus `order_type` (the order view carries no time-in-force)                                                                                                                           |

**`deposit_withdraw`** — moving assets in and out of a trading venue's custody account. Venue-agnostic: `event_provider` names the venue.

| `event_modifier` | Fires when          | `result_status`                 | Properties                                                                                      |
| ---------------- | ------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------- |
| `deposit`        | funds are deposited | `executing` → `success`/`error` | `token_symbol`, `token_amount`, `token_usd_price`, `token_usd_value`; `result_error` on failure |
| `withdraw`       | funds are withdrawn | `executing` → `success`/`error` | same                                                                                            |

### Help tracking

The [Help](#help) page emits one structured `help` event under `event_context: help` and `source_location: help_page`, following the domain-service pattern (the action in `event_modifier`, the card in `event_subcontext`, the outcome in `result_status`). The Block explorers card is also on [Tools](#tools), where its `explorer` event carries `source_location: tools_page`.

| `event_modifier` | `event_subcontext`   | Fires when                                  | `result_status`                                       | Extra                                                                                                      |
| ---------------- | -------------------- | ------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `open`           | —                    | the Help page opens                         | `success`                                             | —                                                                                                          |
| `contact`        | `support`            | the help-centre link is clicked             | `success`                                             | `event_key: link`, `event_value`: destination URL                                                          |
| `explorer`       | `network_explorers`  | a blockchain explorer link is clicked       | `success`                                             | `event_key: network` + the network; no `event_provider`                                                    |
| `explorer`       | `provider_explorers` | a provider explorer link is clicked         | `success`                                             | `event_provider`: the provider id; `event_key: network` + the chain                                        |
| `scan`           | `icpswap_withdrawal` | the scan completes                          | `executing` → `success`/`error`/`cancel` (superseded) | `event_key: balances_found` + the count; `source_detail`: pools checked                                    |
| `select_pool`    | `icpswap_withdrawal` | a token pair resolves and its balances load | `success` / `error` (no pool)                         | `token_symbol` / `token2_symbol`, `token_network: icp`; on success `event_key: balances_found` + the count |
| `withdraw`       | `icpswap_withdrawal` | a row's Withdraw button is pressed          | `executing` → `success`/`error`                       | `token_symbol`, `token_network: icp`, `token_standard`                                                     |

Failures carry an allow-listed `result_error_type` — `pool_not_found`, `canister_error` or `unknown` — and never ICPSwap's own message, which is free text the pool canister authors and we cannot bound; the user still sees it in the toast.

Withdrawal events carry **no** `token_amount` and no `token_usd_value`. A stranded ICPSwap balance is a rare event with a distinctive amount that is also visible on-chain, which is the de-anonymising join forbidden by invariant 3 in [`analytics.md`](frontend/analytics.md); the `balances_found` count on `select_pool` carries the same product signal without it.

The same invariant keeps the destination URL out of both `explorer` subcontexts, unlike `contact`: every explorer URL on those two cards embeds a wallet address. The provider and the network carry the whole product signal — which explorer users reach for, and for which chain — with none of the identity.

### Cycles mint tracking

[Minting TCYCLES](#mint-tcycles) emits one structured event, **`cycles_mint`**, under `event_context: compute` and `source_location: token_details`. `token_symbol` is the ICP paid and `token2_symbol` the TCYCLES received. It carries no amounts and no USD value: every mint is a transfer to one of the CMC's deposit accounts with the `MINT` memo, so an exact amount and the event's time would pick out the one block on the public ICP ledger, and with it the sender's account.

| `event_modifier` | Fires when                 | `result_status`                 | Properties                                                      |
| ---------------- | -------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `open`           | the Mint modal opens       | none                            | none                                                            |
| `mint`           | a mint starts and finishes | `executing` → `success`/`error` | `token_symbol`, `token2_symbol`; `result_error_code` on failure |

`result_error_code` says why a mint ended in `error`: `refunded` (the CMC returned the ICP, minus its fees), `failed` (another final CMC answer), and, for mints where nothing moved, `transfer_failed`, `not_trackable`, `timed_out` and `not_sent`. A mint that ends in the modal before any ICP moves reports from there, once its row is deleted (the modal tries the delete up to three times, since a delete also succeeds for a row an earlier, unanswered one already removed); a row the modal could not delete reports the ending itself, as `not_sent`, so the modal and the row never both report it. Every other ending, `not_sent` included, fires from the mint's active user transaction, whichever session closes it, under the loader's rule for every flow it tracks: once in every tab open when the mint ends, never in a tab or session started after one of them has recorded it, and never in another browser or device that loads the row already finished. The event never carries a principal, and never the CMC's own reason text, which can name the caller's account.

### Transaction send tracking

An Ethereum or EVM transaction that [runs out of gas](#a-send-that-runs-out-of-gas) emits one **`transaction_send`** event at `event_severity: error`, once per failed send. `event_context` names the flow: `send`, `convert`, `ai_assistant` or `wallet_connect`.

| Property                      | Value                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `event_key` / `event_value`   | `gas_sent` / the gas limit the transaction was signed with                                            |
| `event_key2` / `event_value2` | `gas_needed` / the gas the network estimates it needs, left out when that estimate fails or times out |
| `token_*`                     | `token_network`, `token_standard`, `token_symbol`, and `token_address` for a contract                 |
| `result_status`               | `error`, with `result_error_severity: major`                                                          |
| `result_error_type`           | `out_of_gas`                                                                                          |
| `result_error_code`           | the node's JSON-RPC code, `-32000`                                                                    |
| `result_error_text`           | the node's own message, only in the wording `out of gas: gas required exceeds: N`                     |

The two gas figures show how far estimates fall short, per token and network. The event never carries the signed transaction, its hash, an address other than the token's contract, the amount or its USD value: the signed transaction alone names the sender, the recipient and the amount, which is why the error ethers wraps around the node's message, with the signed request inside it, stays out too.

### Cycles top-up tracking

[Topping up a canister](#top-up-a-canister) emits one structured event, **`cycles_top_up`**, under `event_context: compute`, with the token paid, TCYCLES or ICP, as `token_symbol`. `source_location` is `token_details` when the modal opens from the TCYCLES page and `tools_page` when it opens from [Tools](#tools), the only place to pay with ICP. It carries no amount, no amount range and no canister ID: any of them, with the event's time, would pick out the one burn on the public cycles ledger, or the one transfer to the canister's CMC deposit account on the public ICP ledger, and with it the user's account. Almost every burn there is below $1, so even a range would single out a larger top-up.

| `event_modifier` | Fires when                                          | `result_status`                 | Properties                                     |
| ---------------- | --------------------------------------------------- | ------------------------------- | ---------------------------------------------- |
| `open`           | the Top up modal opens, or Top up is picked in Send | none                            | none                                           |
| `top_up`         | a top-up starts and finishes                        | `executing` → `success`/`error` | `token_symbol`; `result_error_code` on failure |

`result_error_code` says why a top-up ended in `error`: `refused` (the ledger refused before burning anything, so nothing moved), `refunded` (the canister could not receive the cycles, which came back minus the ledger's fees) or `unknown` (no answer, so the top-up may or may not have gone through). A failed top-up also carries `event_severity` for the monitoring dashboards: `warn` for `refused` and `unknown`, `error` for `refunded`, which cost twice the fee.

Paid with ICP, `result_error_code` takes the mint's codes, with the same meaning: `refunded` (the CMC returned the ICP, minus its fees), `failed` (another final CMC answer), and, where nothing moved, `transfer_failed`, `not_trackable`, `timed_out` and `not_sent`. `event_severity` is `error` for `refunded` and `failed`, `warn` for the others. The events fire as a mint's do: a top-up that ends in the modal before any ICP moves reports from there, once its row is deleted, and every other ending fires from its active user transaction under the loader's rule. The event never carries the CMC's own reason text.

### Private ICP tracking

[Private ICP](#private-icp) emits one structured event, **`private_icp`**, under `event_context: private_icp` and `source_location: token_details`, with no amounts, principals or payment references.

| `event_modifier` | Fires when                      | `result_status`                 |
| ---------------- | ------------------------------- | ------------------------------- |
| `open`           | the modal opens                 | none                            |
| `make_private`   | making ICP private starts, ends | `executing` → `success`/`error` |
| `move_out`       | moving ICP out starts, ends     | `executing` → `success`/`error` |

Only these two actions are tracked because they are ICP ledger transfers, public anyway. A private send, a claim or a take-back never emits an event, on success or failure: the event's time alone would let a reader of the analytics line a session up with one entry on the shielded ledger's public log.

### Contacts tracking

Loading the user's contacts emits one structured **`contact`** event under `event_context: contacts`, following the domain-service pattern (the step in `event_modifier`, the outcome in `result_status`). It never carries a contact name, an address, a contact id, or PII.

The contacts load when the user signs in or opens OISY already signed in: first the contacts without their images, in pages, then the images in batches of 16, so that every certified reply stays below 2 MiB. A load that fails is tried again after 2 seconds and, if that fails too, after another 4 seconds. Once the third attempt fails, the user sees a "Failed to load contacts" error toast. A contact whose image did not load shows without it, and editing that contact reads the image first, so the edit keeps it.

| `event_modifier` | Fires when                 | `result_status` | `event_severity` | Extra                                             |
| ---------------- | -------------------------- | --------------- | ---------------- | ------------------------------------------------- |
| `load_all`       | the third attempt fails    | `error`         | `error`          | `result_error_type`: `call_rejected` or `unknown` |
| `load_all`       | a retry loads the contacts | `success`       | `warn`           | —                                                 |
| `load_images`    | an image batch fails       | `error`         | `warn`           | `result_error_type`: `call_rejected` or `unknown` |

A load that succeeds on the first attempt sends nothing. A failure is tracked by its category only: `call_rejected` when the backend rejected the call, `unknown` for anything else. The error text stays out, since an agent error carries the call context.

### Provider fallback tracking

Every call an EVM send hands to Alchemy after Infura failed it emits one structured `provider_fallback` event under `event_context: providers`. `event_subcontext` names the call that was handed over (`submission`, `nonce` or `fee`), `event_trigger` says why (`error` when Infura answered with one, `timeout` when it did not answer in time), `event_key: network` and `event_value` name the network, and `result_status` is `success` when Alchemy delivered and `error` when it did not either. A submission Alchemy failed that the network turns out to know counts as a `success`, and so does a call Infura still answers while Alchemy is asked.

The event carries no address, no transaction hash and no amount: each would tie it to one wallet, which invariant 3 in [`analytics.md`](frontend/analytics.md) forbids, and the question it answers — how often a provider fails a send, on which call and network — needs none of them.

### Swap receive shortcut tracking

The [shortcuts for what to receive](#choosing-what-to-receive) emit one `swap_receive_shortcut` event under `event_context: tokens`, with what was used in `event_modifier`: `same_network` or `any_token` when that shortcut is tapped, and `other_network` when a token is picked through "_Symbol_ on another network". That is on the tap itself when it reaches one network and sets the token directly, and otherwise on the pick in "Move _symbol_ to"; opening that step and leaving it sends nothing. The pay token goes in `token_*`, and for `other_network` the picked token in `token2_*`. The event carries no amount and no USD value: it answers whether the shortcuts are used, and which one.

---

## Tokens

### Curated tokens vs. metadata-only tokens

OISY ships a curated set of token definitions. Most are **curated tokens**: they appear in the manage-tokens list (so a user can enable them), a subset starts out enabled (see [Fixed and suggested tokens](#fixed-and-suggested-tokens)), and they are selectable elsewhere in the wallet (including as swap destinations).

A definition can instead be marked **metadata-only** (`metadataOnly: true`). A metadata-only token is **not** surfaced by default — it is absent from the manage-tokens list, is never enabled by default, and is not offered as a swap destination. Its curated metadata (name, symbol, decimals, icon, tags, token-group membership) is still used to **enrich a token the user imports manually**: importing that exact ledger / contract address resolves the curated details and places the token in its group, exactly as a curated token would. In short: known to OISY, but surfaced only if the user explicitly adds it.

The tokens added for the 1Sec (OneSec) swap integration are metadata-only:

- On **ICP**, the 1Sec-bridged **USDC** (`53nhb-haaaa-aaaar-qbn5q-cai`) and **USDT** (`ij33n-oiaaa-aaaar-qbooa-cai`).
- On the **EVM** chains (Ethereum, Arbitrum, Base), **BOB**, **CHAT**, and **GLDT**.

A new user does not see any of these in the wallet; a user who wants one imports it by its ledger canister ID / contract address, after which it appears with full metadata and inside its token group.

ICP on the same EVM chains is intentionally **not** metadata-only: some users may already hold a balance in it, and marking it metadata-only would remove it from the default curated token set (potentially hiding that balance unless they explicitly import it). ICP stays curated and suggested there.

### Fixed and suggested tokens

Two sets of curated tokens are enabled without the user switching them on. They differ in whether the user can switch them off and in when OISY stores them in the user's token list:

- **Fixed** tokens are always enabled; Manage tokens does not let the user switch them off. On ICP these are ICP, ckBTC, ckETH and ckUSDC.
- **Suggested** tokens are enabled unless the user has switched them off, and OISY saves one as enabled to the user's token list once the wallet shows a balance in it and the list has no entry for it. A choice the user already made stays, and once saved, the token stays enabled for that user even after it leaves the set. Taking a token out of the suggested set hides it again only from users it was never saved for, such as those who held no balance in it while it was suggested and never switched it on or off.

### Asset types

Every token belongs to one asset type, and the token list can be filtered by it: **All asset types**, then **Crypto**, **Stablecoins**, **Stocks**, **Commodities** and **Compute**, in that order. The types appear as pills above the token list, and as a dropdown in the modals' token lists (Send, Swap, Manage tokens and others). A token group is shown when any of its tokens matches, and the user can hide the filter altogether. Send and Swap opened from the assets page start their token lists on the asset type selected there, as they do on its network; opened from any other page, where the filter is not shown, they start on All asset types.

**Compute** holds the tokens that pay for computation on the Internet Computer. Today that is only **TCYCLES**, which used to sit under Stablecoins. OISY shows it as **ICP Cycles (Trillion)** rather than the ledger's own name, "Trillion Cycles", which does not say which network's cycles they are. At rest its pill looks like its neighbours. What sets it apart is a brand-blue arc that runs two laps around its border when the pill appears and again each time the pointer enters it, then goes away. Selected, it looks like every other selected pill, so which filter is on always reads the same. It runs a set number of laps and not a loop, so the pill does not keep moving above a list people open every day; with reduced motion turned on in the system, there is no arc at all.

TCYCLES is a [suggested](#curated-tokens-vs-metadata-only-tokens) token, so Compute lists it for every user who has not switched it off. A user who switched it off sees the empty state instead, which names the supported token they can enable. Other cycles-backed tokens, such as XTC, stay under Crypto.

### ckSOL

OISY lists **ckSOL**, the chain-key twin of SOL on the Internet Computer (ledger `ls5lp-lqaaa-aaaar-qb5oa-cai`), as a curated token; `CKSOL_ENABLED` (`src/frontend/src/env/cksol.env.ts`) is kept as a kill switch that removes it, the Solana group and its conversions. Like ckBTC and ckETH, it is priced as its twin, shows the ledger's own logo, and shares a token group with its twin: **Solana** holds SOL and ckSOL. It is a [suggested](#curated-tokens-vs-metadata-only-tokens) token, so it is enabled for every user who has not switched it off in Manage tokens. Only the mainnet ledger is listed: a local build reaches no mainnet canister and carries no ckSOL, and the Devnet twin, ckDevnetSOL, is not offered. SOL and ckSOL convert into each other through the Chain Fusion swap provider (see [Chain Fusion as a swap provider](#chain-fusion-as-a-swap-provider)).

In ckSOL Activity, a mint reads **Converted from SOL** and a burn reads **Converted to SOL**, where ckBTC and ckETH burns read **Send**. A mint's details add a **Solana transaction** line with the transaction that swept the deposit, and a burn's details name the Solana address the minter pays out to; both come from the memo the minter writes, and both link to the Solana explorer. A burn without such a memo stays **Send**: it may be ckSOL sent straight to the minter, which pays no SOL for it. The details carry the same label as the row, where ckBTC and ckETH details read **Mint** and **Burn**. The list itself names the minter for both, as it does for every mint and burn. A ckSOL added by hand where OISY does not list it keeps plain mint and burn rows.

The Solana side of a conversion reads as one too, in the row and in the transaction details: SOL from the minter's main address reads **Converted from ckSOL**, and SOL sent to the user's own deposit address reads **Converted to ckSOL**. Where ckSOL is enabled, OISY loads both addresses once per session: the main address from the minter's info, and the deposit address with the same call the SOL → ckSOL quote uses. All four legs show the swap icon in the list, where ckBTC and ckETH mints and burns keep their diagonal arrows.

---

## Send

### First-time destination addresses

A transfer cannot be undone, so OISY stops the user before an asset leaves the wallet towards an address they have never sent to. The one thing that makes a destination familiar is a **previous send of a non-zero amount** to it — the same set the Recently Used tab of the address step lists, so the two always agree. Nothing else counts: not a saved contact, not a transfer received from the address, not the user's own wallet addresses. How far the history reaches is whatever the Recently Used list covers. For Ethereum and the EVM chains that means the same network only. On IC, ICP history is separate from the combined ck/ICRC history, so a previous ICP send leaves the warning standing for an ICRC send to the same address. For Bitcoin and Solana, a send on a test network also counts. For XRP a fresh load reaches back only as far as the most recent page of the account's history, and newer entries are added while the wallet stays open (see [Recently used addresses](#recently-used-addresses)).

Zero-amount sends are excluded deliberately. Anyone can push a zero-value transfer into someone's history, so counting them would let an attacker make a lookalike address vouch for itself.

One account is taken out of that set altogether: the NNS Cycles Minting Canister's deposit account for the user, which minting TCYCLES pays its ICP into. It is never listed as recently used and never counts as familiar, because ICP sent there by an ordinary transfer, without the mint memo, is never minted and cannot be recovered through OISY.

ICP sent to the CMC to top up a canister stays out of that set too: a transfer with the CMC's top-up memo (see [Top up a canister](#top-up-a-canister)) is never listed as recently used and never makes its account familiar. That account is the CMC's deposit account for one canister, a different one for every canister, so the transfer is recognised by its memo. ICP sent there without the memo is never topped up.

Burns never enter that set either, on any ledger: a burn has no recipient the user picked. That includes a TCYCLES top-up, which names its canister in Activity (see [Top up a canister](#top-up-a-canister)) but is never listed as recently used and never makes the canister familiar.

The send flow says so twice. On the address step, entering such an address raises a warning that it appears to be the first send to it and asks the user to verify the address; the hedge is deliberate, since the claim rests on the history that happens to be loaded. It does not block moving on. On the review step the same box returns, its copy reworded in the first person as the statement the user is agreeing to, with a **confirmation checkbox, and the send button stays disabled until it is ticked** — the same layout as the confirmation for a swap that would lose significant value, kept at warning level rather than error: a first send to a new recipient is routine, and red spent on the routine case stops being read. The confirmation belongs to that address and that visit: going back, changing the destination and returning asks again. It is never remembered — there is no "don't warn me about this address", and the only thing that retires the warning is a real send.

Because the set of used destinations is read from the history OISY has loaded, a user whose history is long or still loading can be asked to confirm an address they have sent to before. That is deliberate: a false warning costs one tick, while staying quiet about an address the user has never used is the error that loses funds.

On Ethereum and the EVM chains, part of that history is the copy of earlier transactions OISY saves to its backend, per token. OISY reads that copy back with certified calls only, so a send counts as previous only once the backend's subnet as a whole has answered for it, never on the reply of a single node.

Burning is deliberately **not** exempt. Sending assets to a minter account by mistake destroys them, which is the worst outcome the confirmation exists to prevent, so a first-time minter address is warned about and gated like any other. Minting skips the confirmation on the review step: there the user is the minter and the destination is an ordinary recipient, so a history of previous sends says nothing about it. The address step still warns, which is accepted rather than intended - minting is a rare path and the warning does no harm there. The warning is part of the standard send flow for tokens and collectibles on every chain, of the AI assistant's send review (see [Destinations in the AI assistant's send review](#destinations-in-the-ai-assistants-send-review)), and of a conversion to an address the user enters (below); the other conversion flows and the WalletConnect send review have their own screens and are untouched.

**Conversions to another address.** Converting ckBTC, ckETH or a ckERC-20 token back to its twin pays the user's own address on the twin network by default, which needs no confirmation. When the user enters another address instead, the conversion applies the same rule: the destination step warns, and the review shows the whole address rather than a shortened one, with the same confirmation box, the Convert button staying disabled until it is ticked. Only a previous send on the twin network makes such an address familiar, read from the history OISY has loaded; without any, the address counts as first-time. In practice that asks more often than the send flow: an earlier conversion to the same address is a burn and does not count, and the Ethereum send history only counts on an Ethereum token's page, so a conversion to an Ethereum address, started from the ck token's page, asks every time.

### Destinations in the AI assistant's send review

The AI assistant's send review shows a destination only when it comes from the user: one of their contacts, or an address the user typed in the chat. A message OISY writes on the user's behalf, such as the one sent after a tap on a balance card, does not count, and neither does an address the model comes up with on its own. For any other address no review appears, and the assistant asks the user to type the address or pick a contact. The tokens the model can name for a send or a balance are the fungible ones only, since the assistant does not send NFTs.

A destination the user has never sent to gets the same [first-time warning](#first-time-destination-addresses) as Send, with the confirmation checkbox, and Send stays disabled until it is ticked. A contact counts as first-time too. The history is read for the token being sent rather than for the page the user is on, since the assistant can prepare a send of any token: on Ethereum and the EVM chains the history of that token's network, on IC the ICP history for ICP and the combined ck/ICRC history for every other token. Only the review that can still send asks; an older one in the chat cannot be sent. Unlike Send, a minting account gets no exemption here.

### TCYCLES sent to a canister

Sending TCYCLES to an account a canister owns, with or without a subaccount, does not top the canister up: the TCYCLES land in the canister's account on the cycles ledger, and they become cycles only if the canister's own code withdraws them. The send flow says so on the address step and again on Review, and points to [Top up](#top-up-a-canister) while that flow's flag is on. It does not block the send, since a canister can own TCYCLES on purpose. No other token shows the warning.

### Sending again on the Internet Computer

A send of ICP or an ICRC token gives its transfer a creation time, which the ledger uses to recognise a transfer it already holds. The send flow keeps that transfer, creation time included, while the user stays on the amount and review steps with the same token, amount and destination, and the AI assistant keeps it for the request it shows. When a send ends in an error, the send flow returns to Review and the AI assistant keeps its Send button; pressing Send again submits the same transfer. If the first one reached the ledger, the ledger answers with the block it landed in and OISY shows the send as done; otherwise the transfer goes through as usual. A different token, amount or destination is a new transfer, and so is a send started again from the address step, a new Send, or a new request to the AI assistant, so an intended second payment of the same amount to the same recipient is sent as one. The ledger recognises a transfer for 24 hours after its creation time, so pressing Send again on a review left open longer than that is refused. XTC transfers carry no creation time.

### Sending through the AI assistant

The AI assistant picks the token to send from every enabled network, whichever network the navigation has selected. Its send review names that token's network, and for a token on Ethereum or an EVM network the transaction is built and signed for that network, with the fee paid in its native token. Send stays disabled if the network a send is prepared for is not the token's own.

---

## Pay with a scanned code

At a shop that uses Open CryptoPay, the scanner reads the checkout code and the user picks a token to pay with. OISY then approves the payment provider for the amount (ICP and ICRC tokens) or signs the payment (Ethereum, EVM networks and Bitcoin) and hands it to the provider, which collects it.

### A payment the provider did not confirm

Once the payment is approved or signed and on its way to the provider, an error no longer tells whether the provider collected it: the provider's answer may simply not have come back. The wallet then shows **Payment Not Confirmed**, says that the payment may have gone through, and asks the user to check their activity and the merchant before paying again. The screen offers Close rather than Try again, so a second payment is always a new scan the user chooses to make. An error before that point, while the payment details are requested or before anything is approved or signed, shows **Payment Failed** with Try again, since nothing has left the wallet.

---

## Swap

### Choosing what to receive

Once a pay token is picked, and until something is picked to receive, the empty **You receive** card offers shortcuts to where the money usually goes, in place of the blank field. Each is a view of the receive list for that pay token as it shows on all networks and all asset types: the tokens the providers supporting it reach, on the networks it reaches, without the pay token itself and without the testnet tokens that view leaves out. A shortcut can never offer a token the list would not.

- **Another token on _network_**, the pay token's network. Its second line names up to three of the tokens there, in the list's order, then "and _N_ more". It opens the receive list on that network.
- **_Symbol_ on another network**, the pay token's token group (USDC, ETH, BTC, ICP, or any other group OISY lists) on the other networks the pay token reaches. ckUSDC as the pay token reads "USDC on another network". Wrapped tokens such as WETH, cbBTC and WBTC are groups of their own: from ETH, WETH is another token, never "ETH on another network"; from WETH, "WETH on another network" offers WETH elsewhere. The second line names up to two networks in chain order (Bitcoin, Ethereum, Internet Computer, then A to Z). It opens **Move _symbol_ to**: one row per network, with the token's symbol (or "as ckBTC" when it differs) and the user's balance of it (none for a token the user has not enabled, whose balance OISY does not load, as in the list); a row sets the receive token and goes back to the form. When it reaches a single token there is no step and the row names that token: "ckBTC on Internet Computer" from BTC, "USDT on Ethereum" from ckUSDT, with the token's logo and a network badge, and one tap sets it. Its second line says what that does, by the provider behind the route: "Convert BTC to ckBTC" or "Convert ckUSDT back to USDT" through Chain Fusion (preferred when 1Sec also lists it), "Bridge ICP back to Internet Computer" through 1Sec, otherwise "Move USDC to Solana". It says no rate: fees apply. USDC on Base does not list Internet Computer, because 1Sec only takes a token back to its own network and Chain Fusion links ckUSDC to Ethereum only.
- **Any token**, "_N_ tokens on _M_ networks". It opens the receive list on all networks. It is left out when the two above already cover every token: BTC with NEAR Intents off has nothing else.

A shortcut with nothing behind it is left out, never shown disabled; Bitcoin and XRP have one token each, so neither offers "Another token on" its network. Until OISY has the providers' token lists, and when the pay token reaches nothing, the card is the empty field it always was. A list a shortcut opens starts on all asset types. The swap remembers that receive view and any filters changed in it: reopening after a pick or Back returns to the same-network list, the full token list, or the same-token network list that was chosen. A different shortcut replaces the remembered view. Changing or switching the pay token resets the same-token network view; closing the swap forgets it.

Tapping a picked receive token opens the receive picker; returning with Back keeps the selection. A separate **×** button inside the receive field clears the receive token and its quote, keeping the pay token and amount, and brings the shortcuts back. Focus moves to the first shortcut, or to the empty receive selector while the providers are loading or offer nothing; after a one-tap shortcut, it moves to the receive token. The clear button is shown only with both tokens selected in the shortcuts flow. The same holds in Get Token's swap. There is no Keep link.

The shortcuts do not change what can be received (no route, provider or token is added), ask for no quote before a receive token is picked, add nothing to the pay side, and remember nothing between openings of the swap modal. Review, Swapping and the receive list itself are unchanged. Their use is counted by `swap_receive_shortcut` (see [Swap receive shortcut tracking](#swap-receive-shortcut-tracking)).

### Velora

Swaps from a token on one of OISY's EVM networks are offered by **Velora** as a Delta order, which Velora's solvers fill, or, when Velora has no Delta offer and always from a network's own coin, as a Market transaction through its Augustus v6.2 router. Velora's answers are not signed, so OISY takes no contract from them: the approval or permit, the order and the transaction name only the Delta contract or the router pinned for the network, and a network without one gets no such swap.

Before the user's key signs, a Delta order must be the user's own sale of the reviewed amount of the token, for the token asked for, paid to the user, with no partner fee above the quoted one and with the bridge of its route (none on a same-chain swap, where the amount shown must be the amount the order settles); OISY hashes it with its own copy of the order format. On a swap to another network, the bridge must deliver the token asked for, from the token OISY groups with it on the source network (ETH for ETH, USDC for USDC), and the amount shown cannot exceed what the order settles once the bridge scales it to that token. A Market transaction is decoded and must sell the reviewed amount for the token asked for, pay the user and guarantee at least the minimum the user reviewed; a route OISY cannot read, such as one that buys an exact amount or wraps the network's coin through Velora's RFQ market makers, is not signed. A Market swap settles on the source network only: one to another network is refused before anything is signed. A Market transaction is signed with the gas the node estimates for it plus 20 %, not the limit Velora builds it with, and one the node cannot estimate, which would revert, is not signed. Neither an order nor a transaction may give a partner part of what a fill brings above the quote, leave Velora's share of it uncapped, or measure it from less than the quoted amount. A swap whose minimum fell below the reviewed one stops with the usual slippage message.

### LI.FI

The swap form also asks **LI.FI** for an offer whenever the source is a token on one of the six EVM networks OISY supports (Ethereum, Arbitrum, BSC, Polygon, Base, Robinhood Chain). It covers swaps on the same network, to another of those networks, and to Solana, and is ranked by receive amount with the other providers. From a Solana token, LI.FI is asked for swaps to another Solana token (see below); Solana to an EVM network comes later. A build without LI.FI's integrator id gets no LI.FI offer. Cross-network routes go through two bridges only, Across and NEAR Intents, and only in shapes OISY can verify before signing; LI.FI is asked once more without the bridge its best route took when that route is not one of them, so the other bridge can serve the pair instead. A pair LI.FI has no verifiable route for simply gets no LI.FI offer.

When no provider has an offer for a pair between two EVM networks, but LI.FI's route moves the funds through exactly one token OISY lists, the swap form says so in an info box, in place of the cross-network note. USDC on Base → NVDA on Robinhood Chain is one: LI.FI bridges USDC to USDG and swaps USDG to NVDA from an address it generates for the quote. The box says, in plain terms, that OISY only offers swaps it can fully verify before the user approves, and that the user can swap to the in-between token first and from it to the destination afterwards. Its button sets up the first one, from the same source for the same amount; the second one the user starts like any swap. The in-between token comes from the route OISY refused or, when LI.FI answered with no route at all, from one more request that allows steps after the bridge, within the same time limit, as long as the route it returns is not one OISY could take itself. Such a route is never shown or signed, and the box quotes no amount for it. It does not show for a route through two or more tokens, for a token OISY does not list (enabled or not), for a wrapped native coin on the far side of the bridge (Across pays those out unwrapped), or for a pair with a Solana side. OISY never runs the two swaps itself. Plausible counts when the box shows and when its button is pressed (`swap_two_swaps_hint`).

LI.FI's quotes are not signed, so nothing about the transaction is taken on trust. Before the user's key signs, OISY re-quotes, checks that the transaction calls LI.FI's own contract on that network, decodes it, and refuses it unless it pays the user, in the token asked for, at least the minimum the user reviewed, takes no more than LI.FI's 0.25 % fee, and makes only calls LI.FI's contract has whitelisted. A swap whose price got worse since the review stops with the usual slippage message before any approval is paid for.

The fee shown is the most the swap can cost: the swap transaction's own limit, priced from LI.FI's gas estimate with a 30 % margin and, on Base, its L1 data fee, plus one or two approval transactions for a token that needs them (none when the existing approval already covers the amount, two when a smaller one must be reset first). The balance must cover all of it; "Max" from the network's own coin leaves 10 % more than the fee, which the review prices again. If OISY's own gas estimate at the moment of signing comes out higher than what the user reviewed, the swap transaction is not signed: the review returns with the new maximum and a note that the network fee rose, for the user to confirm. For a token that needs an approval, that approval has already been sent by then; it stays in place for the retry.

**From Solana.** Every Solana mainnet token OISY knows can be picked as a source, devnet and local ones never. LI.FI's Solana routes go through Jupiter only, the one exchange whose transactions OISY can check; LI.FI's best route through another one is not offered, so a Jupiter route may pay a little less. A route from or to SOL is not offered to a wallet that holds wrapped SOL, since it would unwrap all of it; NEAR Intents still serves those swaps. Before signing, OISY re-quotes, checks every instruction of LI.FI's transaction against the ones it expects, and simulates it: the swap is refused unless it spends no more than the amount and the fee, pays at least the minimum the user reviewed, takes no more than LI.FI's 0.25 % fee, and runs through no program OISY does not know. OISY signs LI.FI's transaction exactly as LI.FI built it.

The fee shown for a swap from Solana is the most it can cost: the network fee LI.FI's transaction sets, counted twice since LI.FI prices it anew with every quote, plus the rent of the token accounts it creates. The SOL balance must cover it, on top of the amount for a swap from SOL, and "Max" from SOL leaves room for it. The review simulates the displayed route and refuses one that runs through an exchange OISY cannot verify yet, with a note to choose another provider. If the re-quote at signing costs more than the fee reviewed, nothing is signed: the review returns with the new maximum, its network fee again counted twice, and the note that the network fee rose. A swap from Solana is tracked like the others; it fails once its transaction can no longer land.

**From Bitcoin (local and staging).** Native BTC on mainnet can be a LI.FI source, toward the EVM networks above and Solana, only where BTC is sent through OISY's backend; Bitcoin is never a destination. LI.FI is offered from BTC through Relay only. Before signing, OISY checks that the deposit goes to Relay's own deposit address, which OISY keeps itself rather than taking it from LI.FI's answer. The Relay quote inside LI.FI's answer must take exactly this deposit for the order its memo names, and pay the reviewed token on the reviewed network, at least the minimum shown. OISY also checks that Relay issued that request and is still waiting for its deposit. Relay shows no recipient before the deposit, so that one thing is taken from LI.FI's answer unchecked. LayerSwap and NEAR are not offered from BTC: LayerSwap gives nothing to check, and NEAR Intents is already offered directly, without LI.FI's fee. LI.FI builds a Bitcoin transaction paying the bridge's deposit address, a memo and LI.FI's 0.25 % fee; OISY keeps those three outputs exactly and adds its own coins and change, so the backend can always spend them. Because that transaction has more outputs than a plain send, the fee shown, the balance check and "Max" are priced for it when the LI.FI offer is the one selected, and a LI.FI offer the wallet's spendable coins cannot pay for is not shown. At signing OISY re-quotes; if the new quote's network fee is no longer within 10 % of the fee reviewed, nothing is signed. If it guarantees less than the minimum shown, or LI.FI no longer has a route, nothing is signed either, and the review asks the user to raise the max slippage, as for swaps from EVM networks and Solana. If LI.FI then finds the wallet's coins missing or too small, nothing is signed and the form says the balance is insufficient instead. Below 0.001176 BTC LI.FI is not asked: its fee output could not stay at 0.25 %.

Like the other cross-chain swaps, the modal closes once the transaction is sent, and the swap appears in the Active-transactions panel labelled "LI.FI" until it settles. The row is recorded before the transaction is broadcast, so a swap is never sent untracked; if the network refuses the transaction outright, the row is removed again. If the network's answer is lost instead, OISY sends the same signed transaction again a few times, which cannot run it twice; if the outcome is still unknown, the swap counts as sent and stays tracked until it settles: it is never offered for signing a second time, which could make it run twice.

### When an Ethereum send fails

When an Ethereum or EVM send fails, what OISY says depends on how far the transaction got. If the network could not be reached to read the transaction's nonce, the transaction was never signed, so the message says it was not sent and that trying again is safe. If Infura refused the transaction outright, such as for a balance that cannot cover it, the message states that reason, and a transaction that [runs out of gas](#a-send-that-runs-out-of-gas) keeps its own message. If every provider failed the submission, or answered in a way that leaves it open, such as that the transaction's nonce is already used, OISY cannot know whether the network received the transaction, and the message says exactly that: it may still go through, so the user should wait a minute or two and check their activity before sending it again. A swap whose earlier broadcast attempt may have reached the network gets the same message, even when a later attempt is refused. It never says such a transaction was not sent, because a new attempt is signed with the next nonce, and if the first one did get through, both would execute and the user would pay twice.

The send, convert, swap and AI assistant flows show these messages, and so do WalletConnect transaction requests; the dApp still receives a rejection. A failure OISY cannot explain keeps its flow's generic message.

A send whose outcome OISY cannot know also ends there, so that the same review cannot send it a second time with the next nonce. The send, convert, swap, Harvest stake and unstake, and Liquidium supply and repay dialogs close with that message instead of going back to the review; for any other failure, Harvest and Liquidium keep their own message. The AI assistant's review replaces its Send button with the message, and keeps it that way after the assistant is closed and reopened. Any other failure goes back to the review, where the user can try again.

---

## Activity

### IC transactions and Index-canister outages

For tokens on the Internet Computer, balances and transaction history come from two different canisters: the balance from the token's Ledger canister, the history from its Index canister. OISY refreshes both every 30 seconds.

The two are treated independently, because only one of them is essential. If the Ledger canister cannot be reached the sync fails and the balance is dropped, since a wrong balance is worse than none. If the **Index** canister cannot be reached — it does not answer, or it answers with data OISY can tell is stale, which happens when it runs low on cycles and silently stops following the ledger — the balance still updates normally and the transactions already loaded stay on screen. OISY keeps retrying on the regular 30-second cycle; there is no separate back-off and no point at which it gives up for the session.

The user is only told about it once the problem looks real rather than transient: a warning appears on the Activity page after **three consecutive** failed checks for a token (roughly 90 seconds), listing the affected tokens, and disappears as soon as one check succeeds. Because the check succeeds or fails per token, a single misbehaving token does not implicate the others.

The same warning appears on the token's own page, above its transaction list — naming only that token, and labelling the list as stale rather than replacing it, since what was loaded before the outage is still worth showing. The warning can be dismissed, and the dismissal is remembered **per token and for that outage only**, and is shared between the two places: dismissing it on the token page also stops that token being named on the Activity page. Dismissing it while token A is failing does not silence token B failing later — the warning returns naming only B. And once A's Index canister answers again, A is forgotten, so a fresh outage of A is surfaced again rather than staying hidden for the rest of the session. The dismissal lives in the browser session, not in the user's profile: it is about the outage in front of them, not a lasting preference. Tokens are identified by their ledger canister ID rather than their symbol, so two tokens that happen to share a symbol are never confused for one another.

This is distinct from a token whose issuer provides **no** Index canister at all. There is nothing to retry there and no history will ever load, so that case shows its own notice, which the user can dismiss permanently per token — that one _is_ a lasting preference, and is stored in the user profile.

### Loading older history

The Activity list and a token's own page both load older transactions as the user scrolls to the end of the list. A page that fails to load (the explorer or RPC errors, the Index canister does not answer) is not taken as the start of the history: what is on screen stays, and the list asks again the next time its end is scrolled into view. It does not retry on its own while the end sits on screen. Only a chain that actually has nothing older stops the list for that token.

The Activity list only reaches as far back as it has asked every token to load. Transactions one token brings from further back stay hidden until the list goes that far for all of them, so the other tokens' older transactions are not missing in between. A token whose page failed can still be missing some until the list asks again.

On Ethereum and the EVM networks the retries are spaced out per wallet address and token, so an explorer that keeps failing is not asked on every scroll: after a failed page the token waits 5 seconds before asking again, doubling with each failure in a row up to a minute, and the first page served resets the wait. It never gives up for the session. A scroll that arrives during the wait loads nothing for that token, and the next one after it asks again.

For IC tokens a failed page does not count towards the Index-canister outage warning above. That warning is still driven only by the regular 30-second check, so scrolling during an outage neither brings it on sooner nor clears it.

### Solana history

A Solana transaction is only ever shown as OISY derived it from the chain: what it did to each of the user's balances, a one-line summary, and the instructions it ran. OISY also saves finalized Solana transactions to its backend, per token, but does **not** read them back to show history. The saved copy keeps a single amount and no summary, so a swap saved under the token it bought would read as the amount of the token it sold, and the backend never replaces a transaction it already holds, so a copy saved wrong would stay wrong. A new device or a cleared browser therefore loads its Solana history from the network. Transactions an earlier version cached in the browser without a summary are dropped from that cache when it loads, and fetched again from the network.

The details of the newest Solana transactions are kept in the browser once read from the network, so reloading the app, or enabling a token whose history the wallet already loaded, does not fetch them again. Only transactions the network has finalized are kept, the newest 200 per network. Nothing is kept before sign-in, and signing out removes them along with the rest of the session.

OISY keeps the balances and the newest history of each Solana network up to date with one background loader for the whole network, not one per token. On every refresh it reads all the balances of the network in one request, asks the wallet and the token account of each enabled token for their newest transactions, and fetches only the ones it has not seen yet, each of them once however many of the user's tokens it touched. A transaction then appears in the history of every token whose account returned it, so both sides of a swap arrive together. When the user enables or disables a Solana token, or the network's address changes, the loader of that network starts over.

The balances do not wait on the history, because only the balances are essential. If the balances cannot be read, the refresh is retried up to ten times, one to two seconds apart, and then fails, and the network's balances are dropped, since a wrong balance is worse than none. If only the newest history cannot be read, because a lookup fails, the balances still update. The transactions already loaded stay on screen, and a token whose history has not loaded yet keeps showing it as loading rather than as empty. The history is asked for again on the next refresh, a minute later, with no faster retry and no point at which it gives up. However long it keeps failing, it never keeps the balances from showing. Unlike an IC Index-canister outage, the user is not shown a warning for it.

A transaction the network refuses to return, as it does for a transaction format OISY cannot read yet, does not fail the history at all, and neither does one the network returns but OISY fails to read. Anyone can send a transaction to any address, so one such transaction would otherwise stop the newest history of every token it touches for as long as it stays among the newest. It is left out instead, and everything else loads as usual, in the background refresh and while scrolling back. The data export is refused instead while a transaction of an exported token is left out, since a file that silently misses a transaction is worse than none: it fails with the usual export error until OISY can read that transaction. A rate limit or a network error is not treated this way. Those clear by themselves, so the page is asked for again rather than a transaction dropped for good. Once OISY reads them, a reload shows the transactions it left out.

The user is told about the transactions left out, with a warning that names the tokens whose history misses one: on the Activity page every such token, on a token's own page that token only, even when its list is otherwise empty. It shows as soon as a transaction is left out, without waiting for repeated failures as the IC warning does, since nothing but an update of OISY clears it. The warning can be dismissed, and the dismissal is remembered per token and per transaction for the browser session, shared between the two places. A transaction the token misses later raises the warning again, and so does the same transaction missing from another token's history. OISY also counts these transactions in its anonymous usage statistics, once per transaction and page load, with the network and why it failed, but never the transaction or an address, so that a new kind of transaction shows up before users report it.

Balances and history stay in one loader on purpose, rather than in two independent ones as on Ethereum and the EVM networks. One refresh reads everything the network needs and hands it over in one step, so balances and the transactions that changed them arrive together. The cost is that a history lookup that is slow, rather than failing, still delays that refresh's balances. Splitting the two would remove that delay but not change what the user sees when the history fails.

Scrolling back through Solana history works per network on the Activity page and per token on a token's own page. On the Activity page every token of a Solana network pages through the same merged list of the wallet's and its token accounts' signatures, so a transaction reaches every token it belongs to in the same step: both sides of a swap appear together, never one without the other. When that list runs out, every token of the network is marked as having no more history at once. A token's own page pages through that token's history only, so scrolling a token does not walk through the others' history. Each list remembers where it stopped on its own, never guessing from the transactions already on screen, and starts over after a change of wallet or of the network's enabled tokens. A page that could not be fetched is retried on the next scroll rather than read as the end of the history, and a page that brings nothing new does not stop the list: a few more are asked for in the same step. The data export reaches the full Solana history the same way.

---

## Exchange-rate sourcing

OISY prices tokens against USD (and, for non-USD display currencies, derives an FX rate by cross-referencing BTC). Prices come from two layers that work together rather than as an either/or.

**Backend is the primary source.** When backend exchange rates are enabled, the price worker (`src/frontend/src/lib/workers/exchange.worker.ts`) asks the backend for the caller's token set. The backend prices native tokens plus the caller's priceable custom tokens via CoinGecko (primary) and ICPSwap (supplemental, ICRC-only). By design this is a subset: tokens CoinGecko doesn't cover and ICPSwap can't supplement come back without a price and are simply absent from the backend response. The backend also keeps prices current for at most 2,000 custom tokens at a time, the ones users asked for in the last 10 minutes; a custom token past that is fetched only when a user asks for its price, so it can come back without one until that fetch lands.

**The frontend fills the gaps.** Rather than showing no price for those tokens, the worker then runs its own providers, but **only for the tokens the backend returned without a price** — the missing ERC-20 / SPL / ICRC tokens and any unpriced native singles. It fetches just that missing subset (skipping any category that has nothing missing, and skipping the provider step entirely when the backend priced everything), then merges the provider results into the backend response with **the backend winning on every collision**. The derived ERC-4626 prices are recomputed from the merged ERC-20 prices. When backend rates are disabled, the frontend takes the unchanged full-provider path.

**The fill excludes CoinGecko by default.** `COINGECKO_FALLBACK_PROVIDER_ENABLED` (in `src/frontend/src/env/rest/coingecko.env.ts`, default `false`) governs CoinGecko's participation in the backend-mode fill only: the CoinGecko-only categories (natives, ERC-20, SPL) are skipped entirely and the ICRC gaps are filled via the ICPSwap/Kong cascade alone. The flag is separate from `COINGECKO_PROVIDER_ENABLED` (which stays on and governs the backend-disabled full-provider path), and the BTC-cross FX rate for non-USD display currencies keeps using CoinGecko in both modes — the backend provides no FX substitute. On the provider path that rate comes from the same BTC request as BTC's own price, which also carries the XDR basket's currencies for TCYCLES; in backend mode it has a request of its own.

**Per-provider kill-switches exist in both layers.** Each price provider has a hardcoded enable flag, flipped by editing code rather than runtime config — a code-level kill-switch per provider. The backend exposes two Rust `const` flags (`COINGECKO_PROVIDER_ENABLED`, `ICPSWAP_PROVIDER_ENABLED`); the frontend exposes three `*_PROVIDER_ENABLED` consts in `src/frontend/src/env/rest/` (`COINGECKO_PROVIDER_ENABLED`, `ICPSWAP_PROVIDER_ENABLED`, `KONGSWAP_PROVIDER_ENABLED`). KongSwap is frontend-only. The fallback fill goes through the same flag-gated provider helpers, so a disabled frontend provider does not participate in the fill either.

**Backend mode is environment-scoped.** Backend exchange mode is permitted only on LOCAL/STAGING builds (`BACKEND_EXCHANGE_ENABLED` in `src/frontend/src/env/exchange.env.ts`): there the frontend honours the canister's runtime `exchange_rate_enabled` flag and, when on, uses backend-primary sourcing with the frontend fill. On BETA/PROD builds the frontend never queries the canister flag and always takes the full frontend-provider path (CoinGecko primary with the ICPSwap fallback cascade), regardless of the backend's runtime state.

**TCYCLES is priced at its XDR peg, never from a market.** 1 TCYCLES is worth 1 XDR, the IMF's Special Drawing Right, so the frontend provider path prices it from the IMF's basket (0.57813 USD + 0.37379 EUR + 1.0993 CNY + 13.452 JPY + 0.080870 GBP per XDR), valued with BTC's CoinGecko price in each of those currencies from the BTC request every refresh already sends; its 24h change is the basket's own. TCYCLES is priced whether or not it is enabled, since it costs no request of its own, and it is kept out of the CoinGecko token request and of the ICPSwap/Kong cascade, on the provider path, in the backend-mode fill and in the swap flow's price load for all ICRC tokens, since the thin ICPSwap pool that used to price it swung from 94% below its value to 64% above within a day. A refresh without BTC's price in all five currencies brings no TCYCLES price and falls back to nothing else; as for every token, the last price already on screen stays until a later refresh brings one or the page reloads. The basket's amounts are valid through 2027-07-31 and stay in use through a grace period to 2027-09-30, the next basket being worth the same on its first day and drifting away slowly; from 2027-10-01 no refresh prices TCYCLES until the new amounts ship. From 2027-07-25, every provider-path refresh that includes TCYCLES sends an `xdr_basket_expiry` event with the phase in `event_key` and the whole days left in `event_value`: `expiring_soon` and `grace` at `event_severity` `warn`, then `expired` at `error`. Backend mode, which no deployed environment uses (staging's `exchange_rate_enabled` is off), still takes TCYCLES's price from the backend, which uses ICPSwap, until the backend follows.

---

## User Preferences

### Language and currency selectors

Signed-in users change their UI **language** and their display **currency** on the **Settings** page (`/settings`), inside a dedicated **Preferences** card placed above the Networks card. Each row pairs the existing dropdown (`LanguageDropdown` / `CurrencyDropdown`) with an icon next to the localized label.

The row icons are theme-adaptive: they inherit the surrounding text colour rather than carrying a hardcoded fill, so they keep visual parity with each other in both light and dark mode.

Two UX rules apply to every rendering of the language switcher, anywhere in the app:

1. **The switcher carries a globe icon next to the localized label.** In oisy that is `IconWorld` — the universally-recognised cue Apple/iOS, browsers, Wikipedia, and Google all use for language selection. A translation-script glyph like `IconLanguage` is the wrong cue (it depicts "translation between scripts", not "language selection") and must not be used.
2. **Every language option in the dropdown is an autonym** — rendered in its own script ("Deutsch" not "German", "日本語" not "Japanese", "Русский" not "Russian"). Enforced by the `LANGUAGES` map in `src/frontend/src/env/i18n.ts`.

### User menu

The user-menu popover (the `IconUser` button) carries a **Language** selector for **logged-out users only** — the Settings page lives behind authentication, so the menu is their only entry point. Signed in, the menu drops the language row; the Settings Preferences card takes over.

The user menu also carries the **theme/appearance** selector when signed in (unchanged).

The **currency** selector does **not** appear in the user menu — it is always reached via the Settings Preferences card.

---

## Help

A dedicated page (`/help/`) for resolving problems without filing a ticket. The test for what belongs here is whether it lets a user settle something themselves that would otherwise become a support request. It is laid out like Settings — a stack of cards — so the two read as one family.

Data export is deliberately **not** here: it is a utility, not help. It lives on the [Tools](#tools) page, next to Canister top-up.

### Support

The first card explains where to get help and links out to the OISY help centre. It is the same destination as the user menu's Support link, kept at the top of the page as the fallback for anything the page below cannot resolve.

### Blockchain explorers

OISY's transaction history is an index built from third-party providers, so it can lag behind the chain: a received transfer missing, a balance minutes stale, a send confirmed on-chain but not yet listed. The blockchain explorer is the ground truth, and this card opens it at the user's own address — one link per **enabled mainnet network**, labelled with that network's name and logo. Its text says what the user finds there, their balances and full transaction history, and that blockchains are public ledgers, so all on-chain activity can be checked independently.

The card renders from the user's enabled mainnet networks rather than a fixed list, so switching a network off in Settings removes its link, and a network the wallet gains is one map entry away from having one. Testnets never appear: the card is about real funds, and a user running testnets already knows where the explorer is. Every link but one uses the same explorer host as the rest of the wallet:

- **Internet Computer** opens the ICP dashboard's address page (`dashboard.internetcomputer.org/address/…`) at the user's principal, the address OISY shows them. The page lists the principal's balance on every ledger the dashboard tracks.
- **Bitcoin** is the exception: it uses `mempool.space`, where the network's own explorer is `blockstream.info`. A preference.

As on the provider card below, a link whose address has not loaded is left out, and a card with no available link is hidden.

### Provider transaction status

Swaps and bridge transfers are settled by third parties, and a cross-chain transfer can sit in a provider-internal state for minutes: a deposit seen but not yet credited, one leg filled while the destination leg waits, a refund in flight. OISY shows "pending" for that whole window; the provider's own explorer already says exactly where the transfer is.

This card links straight into those explorers, each pre-filtered to the user's own address — one link per address a provider can settle against:

- **Velora** — the user's order list, on their Ethereum address.
- **NEAR Intents** — three links, for their Ethereum, Solana and Bitcoin addresses.
- **LI.FI** — two links to LI.FI Scan, for their Ethereum and Solana addresses: a LI.FI transfer OISY starts leaves from one of them, Solana-bound ones included.
- **1Sec** — two links, for their principal and their Ethereum address.

One Ethereum address serves every EVM network OISY supports, so the EVM link is offered once per provider rather than per chain. The links point at the providers' production explorers only, and a link whose address has not loaded yet is left out entirely rather than opening an explorer with an empty query; a provider with no available link, and a card with no available provider, disappear the same way.

The links are deliberately **not** gated behind the providers' swap feature flags. Those flags decide whether a _new_ transfer may be started, while this card answers a question about a transfer already made — and a past transfer outlives a flag rollback. It matters most for 1Sec, whose integration is being wound down to its unwrapping direction: the users with the strongest reason to check a 1Sec transfer are the ones holding a bridged position the wallet no longer routes into.

The card links out; it does not read provider state, and it cannot say whether a given transfer is stuck. ICPSwap and KongSwap are not listed — ICP-side activity is already visible in the wallet's own history, and the card below recovers the one ICPSwap failure mode that strands funds.

### ICPSwap Token Withdrawal

OISY swaps ICRC tokens through ICPSwap, which deposits the tokens into a pool canister, swaps them, then withdraws them back. When that final withdrawal fails — the pool canister unavailable, a slow subnet, the browser closed mid-flow — the tokens stay credited to the user inside the pool. The swap flow already retries twice, but once the user leaves the swap wizard OISY previously offered no way back to the funds.

This card recovers them, two ways.

**Scan my pools** checks, in one press, every ICPSwap pool that exists between two tokens active in the user's wallet — the path for someone who does not remember which pair they were swapping. The pool table arrives in a single query and is filtered locally, so the cost is one query plus one balance query per pool that actually exists between two active tokens: a wallet with 17 active ck-tokens reaches 9 pools, not 136 pairs, and enabling every shipped token that has a pool reaches 89. Balance queries go out in bounded batches, so a token-heavy wallet cannot fan out hundreds of simultaneous calls and have the throttled ones look like pools that could not be read. Pools are read independently, so one that fails is reported as unreadable rather than discarding the rest — a partial scan never passes for a complete one. The scan runs only when pressed, never on page load.

The scan only covers pools where **both** legs are active. A swap into a token the user never enabled leaves a pool the scan cannot see, so the card asks the user to enable that token first and then scan again. The second way is to pick the two tokens themselves: it draws on the same enabled tokens, so it reaches the same pools, but as one targeted query rather than the whole pool table. Either way OISY resolves the pool exactly as a swap does, at the single fee tier OISY trades on, and lists the **unused balance** for each leg — the balance the pool credited to the user and never returned. Results are grouped per pool under the pair that identifies it.

ICPSwap also tracks a second, **mistransferred** balance, for tokens transferred to a pool canister without a matching deposit call. That is deliberately **not** covered, because it cannot arise: it belongs to the direct ICRC-1 deposit flow, and OISY swaps exclusively through the ICRC-2 approval flow. ICPSwap agrees — it answers a mistransfer query for a pool's own trading pair with "use deposit and withdraw instead".

Each listed balance has its **own** Withdraw button and withdraws in full. Per-row rather than one button for the pool, so that a partial failure stays visible: a failed withdrawal shows the error from ICPSwap and leaves its row in place to retry, while a successful one re-reads that pool — a single query, not another scan — so the row disappears, or stays showing a remainder if the pool credited more in between. Only the pressed row shows a loading state.

Balances at or below the token's ledger fee are **not shown at all** — they cannot be moved, and offering them would only invite a withdrawal that is bound to fail. When a pair resolves to a pool that holds nothing, the card says so explicitly rather than showing an empty space; when the pair has no pool at all, it says that instead.

ICP and the user's **enabled** ICRC tokens can be picked — ICP always, since it is one leg of most ICPSwap pools but is not an ICRC token and so is absent from the ICRC lists. A token chosen on one side is removed from the other side's options. The order the two tokens are picked in does not matter.

The page deliberately does **not**: scan pools where only one leg is active (roughly half of all pools have ICP as a leg, so that would be hundreds of balance queries — the token has to be enabled first, for manual selection too); scan other fee tiers (every live pool sits on the one OISY trades on); recover funds from any other swap provider; or touch ICPSwap liquidity positions, which OISY does not create. Linking to this page from the swap-failure toast itself, with the pair pre-selected, is a planned follow-up.

---

## Tools

A page (`/tools/`) for what a user does now and then rather than every day, reached from the navigation's **Tools** entry. It shows that OISY does more than hold and send tokens. It is laid out like Settings, a stack of cards:

- **Blockchain explorers**, the same card as on [Help](#help): a link to the user's own address on the blockchain explorer of each enabled network. Its clicks report `source_location: tools_page`.
- **Canister top-up**, behind `CANISTER_TOP_UP_ENABLED` (`src/frontend/src/env/canister-top-up.env.ts`, on in every environment and kept as a kill switch). Its **Top up** button opens [Top up a canister](#top-up-a-canister) without a token, so the user picks what pays. The card leads with the canister: a plain "Top up" in a wallet would read as adding funds to the wallet.
- **Export data**: the CSV exports of tokens and transactions, Basic and Extended, as they were on Settings, with their text and Learn more link shown under the title rather than behind a help toggle, as every card on Tools shows its text. Settings keeps an Export data card that says export has moved and opens Tools.

The page itself is not flagged.

---

## Personal notes

Signed-in users have a private list of free-text **personal notes**, reached from a **Notes** item in the user menu placed directly **after Contacts**. The item opens a Notes modal that lists the user's notes newest-first, with a client-side **search** field to filter them; tapping a note opens a **read-only view**, and add, edit, and delete are all supported.

A note is a free-standing memo — it is **not** attached to any transaction, address, token, or network. Each note is body text plus created/updated timestamps; there is no **stored** title (the list and read-only view show the note's first line in bold as a de-facto title), and no rich text, attachments, tags, or folders.

- **End-to-end encrypted via vetKeys.** Notes are encrypted in the browser before they leave the device and decrypted in the browser on read, so the canister and the node providers only ever store and see **ciphertext**. A per-user symmetric key is derived via vetKD (one key per principal) and cached as a non-extractable `CryptoKey` in memory for the session only — never persisted to disk — so it is derived once per session and discarded on reload or sign-out. One user cannot read or write another user's notes.
- **Lazy loading.** Nothing loads at wallet startup. The notes (and the per-user key) are fetched, derived, and decrypted on the **first** open of the Notes modal; the decrypted notes are cached for the session, so re-opening is instant.
- **Limits.** A note holds up to **2,000 characters** (counted in Unicode code points, so any language / script / emoji is supported), enforced client-side; the backend independently rejects oversized ciphertext. Empty or whitespace-only notes cannot be saved. A user may keep up to **1,000 notes**; at the cap, creating a new note is refused (and the UI disables "Add note") while editing and deleting existing notes still work — no note is ever evicted.
- **Timestamps** are stored as UTC and displayed in the user's local timezone: a never-edited note reads "Created …", an edited note "Updated …" (and rises to the top, since the list sorts by last update).
- **Safe rendering.** Note text is rendered as plain text (auto-escaped, never as HTML), with line breaks handled by CSS and bidi/control characters neutralized on display, so a note cannot execute scripts or reorder surrounding UI. In the read-only view, `http`/`https` URLs become safe links that open in a new tab (`rel="noopener noreferrer"`); no other scheme is linkified.
- **Delete asks for confirmation** (the same pattern as deleting a contact): a "Delete note" prompt naming the note (its first ~15 characters, bold) and warning "This action cannot be undone.", shown as a dialog on desktop and a bottom sheet on mobile, with Cancel / Delete note. A single note that fails to decrypt shows an inline error with a Retry action without affecting the others. If the whole list cannot be loaded — e.g. the encryption-key service is temporarily rate-limited — the modal shows a "temporarily unavailable" state with a Retry action rather than an empty list.

The editor step deliberately has **no (X) and ignores backdrop clicks** — only Cancel or Save exits it — so unsaved text cannot be lost to an accidental dismissal; the list and empty states close normally via X, Close, or the backdrop.

The lifecycle (create / edit / delete, opening the surface, and opening a note's preview) is tracked via the `personal_note` Plausible event — see [Analytics → Personal notes tracking](#personal-notes-tracking).

### Sharing a note

From an open note, the user can create a **share link** that lets anyone holding the link read that one note — no OISY account required. Sharing is always initiated by the user, per note.

- **A snapshot, not a live view.** A share captures the note **as it is at creation**; editing or deleting the note afterwards does not change what an existing link shows. Sharing an updated version means creating a new link.
- **The canister never sees the note.** The note is encrypted in the browser with a fresh per-share key, and only opaque ciphertext is uploaded. The key travels **inside the link itself** and is never sent to OISY, so only someone with the full link can read the note — OISY and the node providers cannot. There is no server-side copy in the clear, so losing the link means losing access.
- **Abuse-resistant by design.** The link carries a random, unguessable identifier, so shares can't be found by guessing; opening a single-use link is rate-limited on the backend; and an expired, already-used, or unknown link all return the **same** "unavailable" response, so links can't be probed to learn which ones exist. Creating shares is itself rate-limited and capped per user.
- **Expiry and single-use.** The creator picks how long the link stays valid — **1 hour, 24 hours, 7 days, or 30 days** — and can optionally make it **single-use**, so it stops opening after it has been viewed once. Expiry is enforced by the backend.
- **No revocation.** Once shared, OISY cannot recall or revoke a link; it simply stops working after it expires or, for a single-use link, after its first view.
- **Limit.** A user may hold up to **100 active share links** at a time. At the cap the Share dialog disables link creation and explains that links free up as they expire or are used; existing shares are never evicted.

The share funnel — dialog open, link created, and the recipient's open / reveal / copy / close / unavailable / discover steps — is tracked via the `personal_note_share` Plausible event; see [Analytics → Personal notes tracking](#personal-notes-tracking).

---

## Tips

A signed-in user can hand tokens to someone as a **link**. The recipient does not need an OISY account, a wallet, or any prior contact with the sender — opening the link and signing in with any Internet Identity is the whole flow. Reached from an **Issue Tip** item in the user menu.

**Currently limited to local and staging builds.** The create surface is behind a rollout flag; beta and production do not show it. The claim route is deliberately **not** behind that flag, so a link already in someone's hands keeps working even while new tips cannot be made — closing the surface must never strand a reservation.

- **No custody, ever.** A tip is an **ICRC-2 allowance**, not a transfer. The tokens stay in the sender's own account, authorised for this one tip under a spender subaccount derived from its id, and the canister holds nothing. If nobody claims, the authorisation simply lapses and the money was never anywhere else. This is also why only tokens whose ledger has an allowance primitive can be tipped — ICP and the ICRC assets — and never a native BTC, ETH or SOL balance.
- **The sender pays two fees, the claimer none.** The ledger charges its transfer fee to the _allowance_ and credits the claimer the full amount, so a reservation has to cover the amount plus that fee — and the reservation itself costs a fee to create. Both are quoted in the sender's confirmation before anything is authorised.
- **The claim code never travels as a URL.** It lives in the link's **fragment**, which browsers do not put on the wire, so it stays out of request paths, referrer headers, web-server logs and anything a crawler fetching the page can see. Two things reach the canister when the tip is created: the code's **SHA-256**, which is what every later check is made against, and an **end-to-end encrypted copy** of the code itself, which only the sender can decrypt and which exists so they can recover their own link later. From then on the plaintext code is sent by whoever holds the link — on the authenticated **review query** as well as the claim update, since comparing it against the stored hash is the only way to check it. So the fragment buys secrecy in transit, in logs and from crawlers; it does not keep the code from the canister once a holder opens the link.
- **The deadline is the sender's choice** — 24 hours to 7 days. A reservation that would lapse before the tip does is refused rather than shipping a deadline that cannot be honoured.
- **What an anonymous reader sees** is the amount, the token and the deadline, and nothing else: never the sender, never the claimer, never the message. The sender's message is revealed only to whoever holds the full link, after they have claimed.
- **The claimer is disclosed to the sender**, and this is stated on the claim screen **before** sign-in — the last moment the recipient can decide whether that is a price they want to pay, and the first moment they can read it without having identified themselves.
- **One link, one payout.** A tip pays out at most once, so retrying a claim whose response was lost is safe: it either collects or reports the tip already claimed. Unknown, expired, cancelled, already-claimed and wrong-code all answer **identically**, so links cannot be probed to learn which ones exist.
- **Limits.** A sender may hold a capped number of live tips at once, and creating, claiming and cancelling are each rate-limited per caller. A tip below the ledger's fee cannot be created.
- **A first-time claimer gets an introduction.** Someone whose OISY account was created by claiming a tip is shown a short welcome afterwards, once — not someone who has used OISY for months and happens to be claiming their first tip.

The link is shown to the sender once, on the share screen, which is the moment to copy it. The wallet keeps an encrypted copy of the claim code so the sender can recover the link later; the surface for that arrives with tips History.

The sender and claimer funnels are tracked via the `tip` Plausible event.

---

## WalletConnect

OISY connects to external dApps over WalletConnect (Reown WalletKit). When a dApp proposes a session, OISY advertises one namespace per chain family for which the signed-in user has a loaded address, so each connection can span Ethereum, Solana, and Bitcoin at once. Multiple dApp connections can be open simultaneously (see [Multiple simultaneous connections](#multiple-simultaneous-connections)).

- **Ethereum (`eip155`)** — supports `eth_sendTransaction`, `eth_sign`, `personal_sign`, `eth_signTypedData_v4`, and `eth_signTypedData` (legacy).
- **Solana (`solana`)** — supports `solana_signTransaction`, `solana_signAndSendTransaction`, and `solana_signMessage`, advertised for the mainnet and devnet addresses that are present (including the legacy CAIP-10 namespaces for compatibility). For `solana_signMessage`, OISY decodes the base58 message and shows the decoded text for review when possible (falling back to the raw value if decoding fails), then returns the base58-encoded Ed25519 signature.
- **Bitcoin (`bip122`)** — supports `getAccountAddresses`, `signMessage`, and `signPsbt`. The namespace is advertised whenever any BTC address (mainnet, testnet, or regtest) is loaded, with one `bip122:<genesis>` chain and matching `bip122:<genesis>:<address>` account per present network, and the `bip122_addressesChanged` event.

The connection review lists what approving the proposal grants, one box per chain family: the networks by name, the methods and the events, worked out exactly as approving works them out. Current WalletConnect SDKs send every namespace a dApp asks for as optional, so the review states what OISY grants rather than what the dApp marked as required. A network a dApp names under two chain IDs (Solana's legacy one, say) is listed once. When the proposal requires something OISY does not support, nothing is listed, and approving fails.

A **message** a dApp asks to sign (`personal_sign` and `eth_sign`, `solana_signMessage`, Bitcoin `signMessage`) is shown in the order its bytes are signed: bidirectional controls and other control characters are left out, the text runs left to right even through Hebrew or Arabic words, so those cannot reorder the digits and punctuation next to them, and its line breaks are kept, so a multi-line sign-in message reads line by line. Signs, joiners and variation selectors stay, so an Arabic number sign, an emoji or a flag shows as it does anywhere else. Only the display changes: OISY signs the message exactly as the dApp sent it.

### Simulated preview of a Solana transaction

Before a Solana `signTransaction` / `signAndSendTransaction` review renders, OISY asks the network to **simulate** the request and shows what it would do **to the user's own accounts**: the native SOL change on the user's address (which absorbs the transaction and priority fees), the per-mint SPL token changes across the user's token accounts, and — separately and as a warning — any change to who controls one of those accounts.

That last part is the reason the preview exists in the form it does. Handing a token account to a new owner, granting a delegate, granting a close authority, or reassigning the account to a different program moves no balance at all: the account keeps exactly the tokens it had. A preview built on amounts alone would show nothing and imply the request is harmless, so OISY diffs the owner, delegate, close-authority and owning-program fields as well as the amounts. A token account the request itself opens for the user has no state before it, so it is compared with the account it was opened as: held by its owner, holding nothing, with no delegate and no close authority. A delegate or a close authority it ends up with is stated like any other change of control, the allowance included: an account opened empty shows no balance that would reveal the grant, and whatever later arrives in it is within the delegate's reach.

A delegate comes with how much it may spend, and the two are one grant: a one-unit approval and an unlimited one name the same delegate. So every change that leaves a delegate in place states its **allowance** after the run, and an approval that keeps the delegate but changes what it may spend, typically raising an existing allowance to the maximum, is a change of its own (**New spending allowance**). An allowance of the largest amount a token account can hold, which is how applications ask for an unlimited one, reads as **any amount** of the token.

The instruction list reads an account the message opens for the user, at an address of its own or at one derived from a seed, as the token account it is about to become, with the rent it costs, taking the mint from the initialisation that follows it — that one, and not the last one at the same address, since an address closed and opened again is two accounts. The rent is the reserve the account costs to exist and no more: a creation can fund a wrapped SOL account with the SOL to wrap along with its rent, and that SOL is the account's balance, not its rent. Where the reserve is not known, as in the activity list, the two cannot be told apart, so the rent of a wrapped SOL account the message opens itself is left unstated, as its balance is. An account the associated token account program opens is funded with exactly its rent, and one of any other mint has nothing to wrap, so those state their funding as it stands. An account a program opens inside itself is not listed again: that creation is already described by the program's own instruction. Nor is an instruction the wallet read and chose not to state — initialising an account it just opened, syncing a wrapped balance — listed as one it could not read: those are absent from the list because they say nothing, not because nothing understood them. A run with nothing at all to list stays an empty list rather than being replaced by the message's own reading, which cannot see an account the run found already there.

An account opened for an application rather than for the System or token program, such as a liquidity position, is listed with the rent the user's wallet pays to open it and the program it is opened for, whether the message opens it or the application does inside its own instruction, and whether its address is a key of its own or derived from a seed. An account opened for the System program is a wallet, whose key holder spends what it holds, so funding one is a payment rather than rent and is not listed this way. That line is often the only one such an instruction has, so without it the instruction would count as one nothing described. Only rent is called rent: lamports beyond what the account's size costs are a payment into an account the program controls, which the line would understate, so such an opening is not listed. What the size costs is scaled from the reserve the chain charges a token account, so where that is not known, as in the activity list, the line is left out as well. The review's fee section states that rent as **App account cost**, a line of its own beside **Account rent**: the user can always close a token account and get its rent back, while the rent in an application's account comes back only if the application's code returns it, so nothing nets it.

An account an application's own program closes, such as a liquidity position handing back its rent, is listed as **Close app account for** the program, with what it sent to the wallet (sent rather than returned: nothing in the request says who funded the account), under the instruction that closed it, since only the program that owns an account can take lamports out of it: the one instruction that calls that program with the account, or, when several do, the last of them once a second simulated run of the message up to it shows the account still held all its lamports there. An emptied account stays loaded for the rest of the message, so a later call can name it again, and a close no instruction can be shown to have made is not listed. The program moves the lamports itself, so no call in the run states the close, and only the account's state before and after the run shows it. Nothing states where the lamports went either, so the close is listed only when the wallet's own change accounts for every lamport the closed accounts held, once the fee and every other line are taken out (an opening counts only when the wallet funded it: a sender opening the recipient's account pays its rent, and so can any other signer), and when no app account that stays open lost lamports, since its program could have paid the wallet from it instead. One that is topped up from elsewhere and then drained by as much ends as it started and passes: no end balance can tell that from a genuine close next to a payment between two other accounts, and in both the wallet receives what the lines state. Otherwise the instruction stays one nothing describes, and the request is refused as before.

Every line that comes from an instruction OISY could not read is grouped under that instruction, even a single one: such an instruction is described only by what it did inside itself, and listed flat its lines would read as ones the message states itself. The heading names the instruction's program. It is called a swap route only when something leaves and something else arrives. Lines that all leave, or all arrive, are what a deposit or a withdrawal looks like too, and an account opening trades nothing, so otherwise the heading says the instruction is one OISY could not read, with what it did beneath it. An instruction OISY could not read with nothing beneath it is the line the signing check below refuses. The activity list's one-line summary reads only a swap route's lines to tell the trade from the rest, so a tip paid under its own instruction is not taken for it.

Every reading of an account — who holds it, and so whether a transfer, an opening, an approval or any other operation on it is the user's, which mint it holds, what it holds in lamports and in tokens, whether it exists at all — is taken as of the instruction that reads it, walked forward from the state before the message: a close ends the account, so an address closed and opened again within one message is two accounts, and the first is read as the account it was. An address with no account open, closed within the message or not opened yet, is nobody's: nothing of the user's leaves it, and SOL sent to it counts as theirs only when the account opened there next is. That holds for the token an unchecked transfer moves, which the instruction does not name, and for whether SOL sent to an account is wrapped too, and SOL sent to an address before anything is open there is read by the account the message opens there next, which is where it ends up. Whose an account is, is read from who held it when its current lifecycle began and not from who signed to close it: the signer is its authority, which is the holder normally and the close authority when one is set, so a third party naming the user as close authority would otherwise have their account read as the user's. An account no run read says nothing either way, and is left as it stands rather than declared somebody else's. A hand-over of its ownership within the message is not followed either: it changes who may act on the account, not whose lamports it holds, and handing the user's account to a program's own address and then closing it is the means of taking them. A close of an account that is not the user's is listed too, when it pays their wallet: the lamports arrive whether or not the account was ever theirs, and left out the balance changes would carry an inflow nothing accounts for. It says the balance was **sent** rather than returned, since it is money they did not have rather than money of theirs coming back, and its rent is neither charged to them nor credited back. One that pays anywhere else is none of their business and is not listed. A close names the token its account holds, the way the line that opens one does, and is left unnamed only when the mint was never read — a token account named after SOL would say the wrong thing. Closing a wrapped SOL account that holds SOL is stated as unwrapping it and closing it, both being what the one instruction does; one holding nothing is only closed — in the one-line summary too, where an unwrap counts as SOL the transaction traded — and an amount nobody read is called an unwrap, which does not understate. What it holds is read as of the close and not before the message: one that pre-dates it can be emptied on the way, so every transfer in and out counts — the wrapping among them, since for that mint the token balance is the lamports — and one from the account to itself counts as neither. An account opened within the message starts from whatever its creation funded above the reserve a token account costs to exist, which is read from the chain: the creation states one figure and the close hands the same one back, so without the reserve the balance is stated as unknown rather than as nothing. Closing an account pays out **every lamport it holds** to the destination the instruction names, and a close that names anything other than the user's own wallet is **refused**. The wallet rather than any account they own, because a close pays lamports and no other account of theirs holds lamports as a balance: paid into a token account they leave under its rent reserve, which is not the balance coming home. A close the message states is refused when the instruction is read, and one a program makes inside its own call is refused from the operation list, which is the only place such a call appears at all. For the closes that remain, the destination is stated. The line says the balance came back only when the destination is the wallet, and otherwise says where it went and names the account, because a close that hands a funded wrapped SOL account to somebody else is otherwise indistinguishable from one that returns it. The wording and the cost answer the same question, so neither can say the balance came home while the other charges for it. The amount is every lamport the account holds rather than its rent alone — for a wrapped SOL account, the rent plus whatever was wrapped, since there the wrapped amount is the lamports. A token balance of any other mint has to be zero for the close to succeed, so it is never what leaves this way. An amount nobody read is named as the account's SOL balance rather than its rent, since the rent is only part of it and there is no telling which kind of account it was. The balance changes measure the wallet, and rent leaving one of the user's token accounts never touches it, so a close paying somebody else moves nothing they could see there. Such a close is refused, the refusal says the balance goes to an address that is not their wallet, and the operation list names the amount and the address. The cost the review quotes, and the activity list's for transactions that already ran, where a close paying somebody else is a record rather than a request, count a close that pays the wallet as reducing what the transaction cost and one that names anywhere else as not. Rent another signer pays to open an account for the user is neither charged to them nor credited back: the account is theirs, but opening it cost them nothing, and closing it into the wallet hands them money they did not have rather than a refund. A close hands on everything the account holds by then — whatever it already held, what the message paid into it, what an earlier close in the same message paid into it, and, for a wrapped SOL account, the wrapped SOL moved in or out of it, whose balance is those lamports rather than a number beside them — so the amount stated at each one is the balance as it stood there. A balance nobody knows stays unknown whatever moves in or out of the account after it, and so does the balance of an account a close of it pays into: that close then states no amount, rather than what arrived since or nothing at all. Asking about the wallet is what keeps a chain of them from counting twice: closing one account into another and that one into the wallet credits the last alone. It is credited with the rent it brings back rather than with the amount it hands over, which can hold more — the SOL wrapped in an account closed into it — and less, when the user's rent came home through an account that was never theirs: each close brings its own account's rent where that account is the user's — for a plain account its reserve and no more where that is known, since lamports held on top come back as a balance rather than as a refund of rent, and for a wrapped SOL account the rent of the opening it ends rather than of any later one at the same address — and whatever the earlier closes into it brought, never more than it hands over. A chain is followed only through the closes the list carries, and a close of somebody else's account is carried only when it pays the wallet, so a chain through two of those in a row is still charged the rent, and what one of them pays into an account of the user's is read as that account's own.

Simulation also sees what a static decode structurally cannot. Effects produced inside cross-program invocations do not exist in an unsigned message, so no decoder can read them; running the message reveals them as account changes.

The balance-changes section is **always present**, whether or not there is an answer to put in it. An absent section is indistinguishable from a transaction that moves nothing, which is the most dangerous thing the review could imply, so when no simulation was obtained the section says so instead: it is headed **Balance changes** rather than _Simulated balance changes_, and states that OISY cannot determine which assets the transaction moves or how much. A run that succeeded and found nothing of the user's changing is a third case and reads as one: headed _Simulated balance changes_ like any other simulated result, carrying the same caveat that the run predicts rather than decides, and saying that the transaction changes nothing in their accounts — an answer rather than the absence of one. Until the review has finished decoding, the section says nothing at all — nothing has been asked yet, and claiming otherwise would put that error on every request for as long as the decode takes.

A token is named by its symbol when OISY lists it or the user added it, enabled or not. Any other token reads as **Unknown token**. A Token-2022 token that carries a symbol of its own shows it after the placeholder, as in **Unknown token (PING)**: whoever creates a token chooses that symbol, so only a token OISY lists reads as its symbol alone. The carried symbol is shown without the characters that display nothing or reorder the text around them, and is cut to twelve characters; one with nothing visible left reads as the plain placeholder, numbered like the others when one view holds more than one. The same names are used in the review's balance changes, its operations and its one-line summary, and in the Activity list and the transaction details. In the review's balance changes, every token OISY does not list also shows its address, the token of an allowance included, with controls to copy it and to open the token's page on the block explorer: the address is what the user can look the token up by. A one-line summary of a swap into such a token is still stated, without the warning about multiple operations, since the swap it describes is a plain one and the placeholder already says the token is unknown.

The preview is deliberately **not** a safety verdict. It runs against the network's state at the current slot, and a program can behave differently when the transaction actually executes, so the review always says so and never claims a transaction is safe or verified. It is also **not** a substitute for the existing checks: a transaction OISY cannot review faithfully is still refused outright, whatever a simulation says about it.

A `signAndSendTransaction` request is sent only when the message already names the user's wallet as its **fee payer**. OISY sends with the wallet as the fee payer, and the fee payer signs. A message that names another account to pay is simulated with the wallet as an account that does not sign, and a program can behave differently for a signer, so the run would describe a different transaction from the one sent. Such a request is **refused**: the review states it as its only notice and holds Approve, and the signing step refuses it too. For a message the wallet already pays for, setting the fee payer changes no account's role, so the transaction sent has the signers and accounts the review ran with. A `signTransaction` request signs the message as the dApp sent it, fee payer included, so the rule does not apply there.

An instruction OISY cannot decode is a warning rather than a refusal, because refusing every undecodable call would block most real dApp interactions — a swap, a mint and a staking flow all carry them. What makes that a warning and not a blindfold is the simulated run, which states what the message would do to the user's own accounts whether or not any decoder understood it. So when a message carries an instruction OISY could not read **and** no simulated balance change describes it, the request is **refused**: nothing then accounts for the part of the transaction the review could not read, and approving it would be approving an effect nobody stated. The review states the refusal as its notice and holds approval, on the same test the signing step applies, so the user learns it before pressing Approve. What counts as describing it is per-instruction, not per-transaction. A simulated run lists what each instruction did, including the calls a program made inside itself, and marks an instruction unaccounted for when nothing anywhere carried its effects — so a routed swap's unreadable router instruction is accounted for by the transfers its own invocations made, while a stake delegation is not accounted for by anything. A run that leaves an instruction unaccounted for has not described it, however much else it shows: the user's lamports move by the fee on every transaction, so the balance changes alone say almost nothing. The accounting is per instruction rather than per effect, so an instruction is treated as described once any one of its calls is. That is why the program behind such an instruction, and any call it makes into a program OISY does not know, are what the confirmation in [Programs OISY cannot read inside a Solana transaction](#programs-oisy-cannot-read-inside-a-solana-transaction) is for: a single transfer of one lamport out of the wallet would otherwise vouch for everything the instruction does with the wallet's signature. This refusal covers a run that left an instruction wholly unaccounted for, and the absence of a run. This does not make the simulation required — a message OISY read in full still signs when a provider times out, is unsupported or is too slow, unless it carries an approval (see [Where a Solana transaction sends its value](#where-a-solana-transaction-sends-its-value)).

Scope is deliberately narrow. The preview reports only the user's own accounts, never the counterparty's; and it is **best effort** — if the simulation fails, is unsupported, is too slow, or reports that the transaction would itself fail, the review renders with exactly the information it would have shown anyway, and says in the balance-changes section that it could not determine them. It never blocks a user from seeing or rejecting a request. For an approval, the spender is shown as before.

### Programs OISY cannot read inside a Solana transaction

A program can call other programs from inside its own instruction, and those calls exist only in the simulated run. OISY keeps a list of the programs a transaction normally reaches, through its own instructions or such calls: the System, Token, Token-2022, associated token account, Compute Budget and Memo programs; the routers (Jupiter, Raydium's router, DFlow, OKX, Titan); the pools of Raydium, Orca, Meteora and pump.fun; the market-maker pools the routers go through; and the Manifest order book. It is sized from the calls ordinary swaps made through those routers and dApps.

When the run calls a program outside that list from inside another program's instruction, or the message calls one itself that the review does not decode either (it decodes the Stake, address lookup table and legacy Memo programs besides the listed ones), the review shows an **orange** notice above its other notices, naming each such program, in the order the run reaches them, by its address and by the name it publishes for itself, when it publishes one. Such a program can move funds the user holds in other apps, like staked SOL or lending deposits, and neither the balance changes nor the operations would show it. The notice says that it **can**, never that it does: OISY knows only that a program it cannot read is involved. It also says that such a program can behave differently when the transaction runs than in the simulated run, so the balance changes shown can differ from what actually happens: nothing OISY can read limits what the program decides at execution, which can depend on accounts that change between the review and the transaction landing. Approve stays disabled until the user ticks **"I understand OISY can't show what this app does"**, and the signing step refuses the request without that confirmation too. The confirmation belongs to one request and is cleared with the next.

On the Operations tab, each transfer of a routed swap that a pool outside the list made inside the router's instruction ends with **via** and that pool, by the name it publishes for itself or else by its address, so a program the notice names can be found next to the transfers it made. A pool on the list carries no such label, since the notice never names it, and neither does a transfer the router makes itself, since the heading above it already names the router. The same lines appear in a transaction's details in the activity list.

A program on the list other than a router is named the same way when, called with the wallet among its accounts, it pays from an account that is not the user's into another one that is not theirs either. Some of the listed pools hold the user's liquidity in a position, which no balance change shows: a withdrawal from it paid to somebody else gets no line, and any other line of the same instruction, a nothing paid to the user, would otherwise account for the whole of it. A payout into an account that pays at least as much on within the same instruction is a hop of a routed swap, a router's account carrying the trade to its next pool, and is not counted: only a program running in that instruction can move anything out of that account, and one the dApp brings itself is named anyway. Routers are left out, since what passes through their own accounts is a swap on its way, or a fee.

It is orange and not red because red on this screen means OISY will not sign, and this request it signs once confirmed; a request OISY refuses anyway shows only its refusal. Applications where users keep balances of their own (lending, derivatives, staking) are left off the list on purpose, since those balances are what the confirmation is about, so a call into the Stake program always asks for it. The list dates: routers keep adding venues, and a venue missing from it asks for the confirmation on every swap routed through it. A run with a nested call that does not name its program is not used at all, since it cannot be said to call only programs on the list.

### What a Solana transaction's fee is made of

The review states the fee under one heading, in up to four lines: **Base**, what the network charges for the message's signatures; **Priority**, what the dApp bids on top; **Account rent**, the rent of the token accounts the message opens, less what the ones it closes hand back; and **App account cost**, the rent of the accounts it opens for applications, described above.

The base fee is charged **per signature**, at 5,000 lamports each, not once per transaction. A message the dApp co-signs alongside the user requires two signatures and pays twice, so the review reads the count from the message itself and states the base fee for every signature it requires — all of them charged to the fee payer. The same total is the room the review allows when it compares the simulated SOL change against what the message says it moves, so a co-signed send or swap is still stated in one line instead of being warned about as a transaction with multiple operations. That room covers the base and priority fees only when the user's wallet is the fee payer: a dApp that sponsors the request pays both itself, so the user's balance carries neither and the comparison allows for neither, while the fee lines still state what the transaction costs. The network also charges for each signature a message has one of its signature-verification programs (Ed25519, Secp256k1, Secp256r1) check; those are not counted yet, which is a follow-up.

OISY's own sends, and the deposit a swap makes, are signed by the user's key alone, so they pay the base fee for a single signature.

### Account creations and handovers in a Solana transaction

The review reduces a message to a single source, destination and amount, so an instruction whose effect that single figure cannot carry is **refused outright** rather than shown in part. Two families of System-program instruction fall there, and so does setting up a stake account for somebody else.

An idempotent creation of an account that is already there did nothing, and is not stated: a line saying an account was opened, for a message that opened none, states an operation that did not happen, along with a rent nobody paid. Whether it was already there is read as of that instruction rather than before the message: an account this one opens and then names again was opened once, and a close between the two puts the address back to nothing, so what follows opens it again. What says it was there is a token account in the state before the message, not lamports at the address: an associated account's address can hold lamports before anything opens an account at it, and the creation then opens one on top of them. Without a run and without a creation earlier in the message, nothing says it existed and the creation stands. An **account creation** is read by what will own the new account. One opened for a program — the wrapped SOL account a routed swap opens before initialising it, or an associated token account's rent — is governed by that program, and its lamports are the cost of the operation the creation belongs to, so it reads as it always has. One owned by the **System program** is different: no application program decides what may leave it, so it is an address with a balance and a key that can spend it, and the review has no field for that — its single destination belongs to the transfer it displays. Those are refused, in all three forms the System program offers (plain, seed-derived, and prefunding). A creation for a program is refused too when it funds the account **beyond the rent its stated size costs**: rent is what the account existing costs, but anything above it is a balance the owning program decides the fate of, and closing an SPL token account hands every lamport it holds to a destination the close names — which one message can open, initialise and close. The exception is a **wrapped SOL account the message hands back to the wallet**: opened for the Token program at a token account's size, initialised for wrapped SOL held by the wallet and closed into the wallet, all by the message's own instructions and in that order, which is how a dApp such as Raydium wraps the SOL a trade spends. There the funding above the rent is the SOL being wrapped, and whatever the trade leaves of it comes back with the close. That close needs the wallet's signature as the account's holder, so a program that hands the account to anyone else or closes it first makes the close fail, and the whole transaction with it; what a program moves out of the account on the way is a transfer the simulation shows, as for any token account of the user's. An address closed and opened again is a second account, and only the opening a close answers for is accepted. Funded with exactly its rent, a creation reads as the cost of the operation it belongs to, which is what opening one legitimately costs. That rent is what the network charges when the request is reviewed, read from it rather than kept in OISY: Solana lowers the price per byte in steps, and a price kept in the wallet would let each cut pass as rent. When the network does not answer, a creation for a program is refused, since there is no line to hold it to. A creation for the **Token or Token-2022 program** must also be **initialised by the same message**, as a token account, a mint or a multisig, through the program it is opened for. Until then the account has no holder, and the token programs let anyone give it one without a signature; whoever does can close it and take every lamport the user paid in. Its rent bounds nothing there either, since the size it is measured by is the one the request states. A creation for a token program that the message leaves uninitialised is therefore refused, with or without a simulation, including one a dApp's own program initialises inside its call, which the message does not state. An account a program opens inside its own instruction, which the review learns of from the simulation alone, is held to the same rent: funded above it, the request is refused as one the review cannot show. That check needs the network's figure, so it applies when the network answers. One the System program owns is refused whatever its funding, as when the message opens it. The plain and seed-derived forms answer that question the same way. The prefunding form is refused whatever it opens the account for: it exists to open an account that already holds lamports, so what it states is what it adds rather than what the account ends up with, and the review has no way to learn the difference. The seed-derived form is included because a derived address has no key of its own, yet lamports can still be moved out of it against a signature from the base it was derived from.

An **account assignment** hands an account to a different program. A plain `assign` names the account as its only account meta and requires that account to sign, so a message can name the connected wallet itself. `assignWithSeed` instead requires the derivation base to sign. In either form, the authorized signer can hand the account to the named program, after which that program, not the System program, governs it. Nothing about that fits an amount, a source or a destination, which is the same reason a token account's authority change is refused, so an assignment is refused too. A program can also make the assignment inside its own call, where the message states nothing and only the simulated run shows it, as a change of the wallet's owning program. When the run hands the connected wallet to another program, the request is refused the same way. That check needs a run; without one, the program's instruction is one OISY could not read and no run describes, which is refused anyway (see [Simulated preview of a Solana transaction](#simulated-preview-of-a-solana-transaction)). An **account creation at the wallet's own address** hands the wallet over the same way. The network opens an account there only while the wallet holds no lamports, for whichever program the creation names, so nothing the user holds moves and the creation reads as a cost the dApp pays. Such a creation, plain or seed-derived, is refused whatever program it is for and however it is funded. A wallet that holds nothing has no account before a run either, so the run compares it with the empty System account it amounts to: a run that opens it for another program, also inside a program's own call, reads as handing it over and is refused.

Every other System-program instruction is read deliberately too. Withdrawing from a nonce account and the seed-derived transfer both state an amount, a source and a destination, so they read as the transfers they are when they pay the wallet, and are refused when they pay anywhere else, for the reason given in [Where a Solana transaction sends its value](#where-a-solana-transaction-sends-its-value). The operation list states them as transfers too, and the balance walks count what they pay into an account: SOL either one pays into the wallet is a line like any other, which is what an application's close is checked against. Paid by somebody else into any account of the user's other than the wallet, a payment of any of the three is stated as SOL received in that account, and as wrapped SOL received when the account is a wrapped SOL one: it reaches the wallet only with the unwrap or the close that pays it on, which is where the wallet's own change counts it. Initialising or re-authorising a nonce account names who may withdraw its balance, and sizing an account states a length and nothing else, so all three are refused on the same test as an assignment. Advancing and upgrading a nonce account are ignored: they use a nonce rather than deciding anything about it. Advancing requires the nonce's authority to sign, but designates no new one and moves no lamports, and a durable-nonce transaction carries it as its first instruction — refusing it would refuse every such request.

Because the set is closed and published, an instruction OISY has never classified is a gap in its own table rather than something unknowable — so an unclassified System instruction is refused rather than warned about. An instruction added to the program in future arrives as a decode that cannot be read at all, and is refused on the same terms rather than failing the review outright. That is the opposite of a call into a program OISY does not know, where refusing everything undecodable would block most real dApp interactions and the warning is the honest answer.

The deliberate cost is that a legitimate System-owned creation is refused as well — a durable nonce account is System-owned and carries data. Recognising that specific pattern is a follow-up; until then the review errs toward refusing.

A **stake account** is governed by two authorities: the withdraw authority can take out everything the account holds, and the stake authority decides where it is delegated and whether it is ever deactivated, which a withdrawal of delegated stake waits on. Changing either authority is refused, and so is **initialising** a stake account that names anybody but the connected wallet for either of them, in the plain and the checked form alike: it is the same handover, made when the account is set up rather than later. The plain form also sets a **lockup**, which holds the balance until a date or an epoch and lets only its custodian lift or extend it in the meantime. A lockup that is set at all is refused, whoever the custodian is, because the review cannot state when the balance becomes withdrawable. No date and no epoch, which is what a staking flow passes, is never in force and leaves the custodian nothing to decide, so it reads as no lockup. Setting a lockup once the account exists is refused on the same terms, in the plain and the checked form alike and whatever it sets: while no lockup is in force the withdraw authority sets one alone, so an account initialised without one, in the same message or earlier, could still be locked by a later instruction. An initialisation that names the user for both authorities and sets no lockup hands nothing to anybody, and keeps the warning the other stake operations carry: the review has no vocabulary for stake, so it says the message does more than the summary shows.

### Token instructions in a batch

The Token and Token-2022 programs can run several of their own instructions as one, a **batch**, which carries each with the accounts it names and runs them one after the other. The signing check reads a batch through what it carries: each instruction in it gets the reading it would get on its own, and one refused there — an authority change, a burn, or a close or an unwrap that pays anyone but the user's wallet — refuses the batch, and the request with it. A batch nested in another is refused too, since neither program runs one, and so is a batch that does not hold together: one that carries nothing, or names more accounts than it has. A batch that passes is read as the instructions it carries, as if the message stated each one itself: the signing check holds them to the same rules as the message's other instructions, the operation list shows their lines under one that names the batch and the program it runs in, and the sources list counts their transfers. A step of it that gets no line, other than the account plumbing the list reads and leaves out, lists the batch as an instruction nobody read too, as the step would be listed if the message stated it on its own. A batch that carries nothing but that plumbing is left out of the list, as its steps would be. A batch a program runs inside its own call is read the same way from the simulated run, which returns it with the instructions it carries, so a close inside it that pays anyone but the wallet is refused like any other close a program makes. Its lines are that program's too: a swap whose legs the program runs in a batch is called a swap route, and its legs are the trade the one-line summary reads, while a batch the message states is only ever a batch. When the run returns calls made inside a batch of more than one step, such as a Token-2022 transfer running its mint's hook, nothing says between which of its steps they ran: the batch is then kept whole, in the operation list and in the sources list, and listed as an instruction nobody read. The review refuses such a request as one it cannot show faithfully, however fully the signing check reads each step, since what the steps pay the wallet then has no line. A batch of one step is read with its calls after it, the order they ran in.

**Unwrapping** lamports out of a wrapped SOL account pays them to the destination the instruction names, which, as for a close, need not be the user's wallet. One that names any other destination is refused when the message states it, and one that pays the wallet states nothing the summary needs, as for a close. The operation list states every unwrap as wrapped SOL leaving the account for its destination, with the amount it names, or everything the account wraps when it names none, and the balance walk counts it, so a later close of the same account hands back what is left. Where nothing read how much an unwrap of everything moves, as when the review has only the message, the line still says it unwraps all of the account's wrapped SOL, to or from the account it names, and leaves the account open. What it pays into another wrapped SOL account, like SOL a System transfer or a close pays in, joins that account's wrapped balance once the account is synced or initialised, and is unknown when the unwrap names no amount; one into the account itself still lowers its balance, the lamports staying in it until a sync counts them again. An unwrap of everything moves the wrapped balance alone, while a close hands back all of it, synced or not. Lamports an account already held unsynced before the message count the same way, read from the reserve the account states; where no reserve was read, as for a transaction already on chain, the account is taken as synced. One that pays the wallet is SOL arriving there, out of the user's own account or somebody else's, and counts as such when the wallet's own change is checked for an application's close: left out, as much unwrapped into the wallet as the closed account held would pass for its lamports coming home. The one-line summary counts it as SOL the transaction traded, as it does for a close that unwraps. **Withdrawing excess lamports** from a token account pays whatever it holds above its reserve and what it wraps, and names no amount. One paying the wallet is listed as excess SOL received from that account, by an amount nobody read, which leaves the wallet's stated change unknown, so no application's close is listed beside it; an account it pays into or out of holds an amount nobody knows from there on. An unwrap a program makes inside its own call is stated there too, beside the balance change that shows the wrapped SOL leaving.

### Token accounts a multisig holds

A token account can be held by a **multisig** rather than by a single key: the Token and Token-2022 programs let an account name a multisig as its owner, and an instruction acting on it carries the keys signing for the multisig after the accounts it names. OISY never opens or lists such an account, and every reading of the user's accounts — the simulated changes, the instruction list, the transfer parties — counts only the accounts the wallet holds itself. So a token instruction with the wallet among the keys signing for a multisig acts on an account the review would not describe: an approval on it, or a transfer out of it, would read as a transaction that changes nothing in the user's accounts. Such a request is **refused**, whether the message states the instruction, carries it in a batch or a program makes it inside its own call: the review states that the transaction cannot be shown accurately and holds Approve, and the signing step refuses it too. A multisig the wallet does not sign for, and an instruction the wallet signs as the account's own owner, read as before. Every account an instruction lists after the ones it names is read as such a key, also when the wallet fills a named role as well, such as the delegate or the close destination, so a transfer whose mint's hook lists the wallet among its extra accounts is refused as well; that is the deliberate cost of reading the keys without loading the multisig.

### Where a Solana transaction sends its value

The review names **no recipient of its own**. It once answered "where does this go?" twice — with a Destinations list and with a single destination field the list suppressed — and two competing answers to one question are worse than one, so the question now belongs entirely to the simulated balance changes above. Those describe every account of the user's that moves, rather than picking counterparties out of the instructions, which a routed swap makes impossible anyway: such a swap performs every transfer inside a cross-program invocation that the unsigned message does not contain.

An approval is the exception. Its delegate is not a recipient, so it keeps its own spender row. Its line among the operations, in the review and in the activity details alike, states how much of which token the spender may spend (**Approve spender for 5 USDC**), since a one-unit approval and an unlimited one name the same spender; the largest amount a token account can hold reads as **any amount** of the token. A line whose mint or amount nobody read, or whose token's decimals nothing gives, names the spender alone, rather than a token or an amount it cannot vouch for: an unchecked approval states no decimals, and a transaction that only approves moves no balance that would give them. A checked approval names its token and decimals, so its line states the amount without a run, but that line is among the operations, a tab away from the spender the summary names; an unchecked approval names no token either. Above the operations, how much an approval lets the spender spend is stated only by the simulated run's allowance, and whether a run is made depends on the message as well as the network: one naming more writable accounts than a run reads gets none. So an approval of either form with no run to read it from is **refused**, the refusal is stated on the review and approval is held.

A **withdrawal from an account other than the wallet** — a stake account, a nonce account, or an address derived from a seed — is **refused unless it pays the wallet**. Each states its amount, the account it leaves and its recipient, but the balance changes measure only the wallet and the user's token accounts, so lamports leaving such an account for anywhere but the wallet would have no line on the review, and nothing would say where they went. Paid into the wallet, the withdrawal shows there as the credit it is and signs as before. A stake withdrawal a program makes inside its own instruction is a call into the Stake program, which always asks for the confirmation in [Programs OISY cannot read inside a Solana transaction](#programs-oisy-cannot-read-inside-a-solana-transaction).

What the review does list is **Sources**: the accounts the transaction spends from, holding the sources of transfers the user's account is the source of, so the user appears only when value genuinely leaves one of their accounts. The list is **hidden when it holds nothing but the wallet the review already names**, since repeating that says nothing, and accounts are listed by the **wallet that owns them** wherever OISY knows it, because SPL transfers name token accounts and nobody recognises their own associated token account. Only transfers count: creating an associated token account, changing an authority or setting a compute budget contributes nothing. Whose an account is, and so which wallet it is listed by, is read at each transfer rather than from the state after the transaction: an address closed and opened for a different holder within the message lends neither holder's transfers to the other. An address with no account open at the transfer, closed earlier in the message or opened there only later, is nobody's, so nothing leaving it is listed as the user's.

The list is built from the same simulation as the preview. When there is no simulation to build it from, OISY falls back to the instructions the message states itself **and says the list is partial**. That warning is not optional: an empty list reads as an answer rather than as a gap.

Listing several sources does not make a self-contradicting transaction showable. A transaction whose instructions **disagree** about source, destination, payer, token or action type is still refused outright. The refusal is **stated on the review itself**, as the only notice — every other one is suppressed, since they all qualify a review that is going to be acted on and the partial-lists warning would tell the user which lists to read on a request that is refused — and approval is held rather than left live: the reason belongs beside the transaction it is about, not in a message that arrives once the review has closed. Rejecting is the way out, as it already is for a review that could not be computed at all. Several addresses that agree about what happened is a swap; instructions that disagree about what happened is something OISY cannot state faithfully at all.

The list currently appears on the WalletConnect sign review. Showing it on an executed transaction in the activity list is a follow-up.

`signPsbt` is **sign-only**: OISY signs the PSBT the dApp provides and returns it, but does not broadcast the resulting transaction itself. Broadcasting is deferred to the dApp (and the `sendTransfer` method is intentionally not offered) so OISY never broadcasts a transaction it cannot fully account for — see the spec's broadcast-atomicity rationale.

The `signPsbt` review shows only values OISY can check. An input that spends one of the wallet's own unspent outputs, as the Bitcoin canister lists them (on mainnet, the only network OISY signs for), is the user's and is priced from that list; any other input is priced from the previous transaction the request includes for it, whose ID must match the output it spends, whichever address the input names. A request that states another value or address for one of the wallet's outputs, or that has an input OISY can price neither way, is **refused**: the review says why and keeps Approve disabled, and the signing step reads the wallet's outputs again and runs the same check. Every request offered for approval therefore states a checked value for each input and a known fee. The review shows a spinner while the wallet's outputs load.

Every Bitcoin request is answered for one account only. `getAccountAddresses`, `signMessage` and `signPsbt` check that the address the request is answered or reviewed with is the address of the key OISY signs with, and refuse the request otherwise, so the address a dApp or the review shows always belongs to the key that signs.

### ckETH conversions requested by an Ethereum dApp

An `eth_sendTransaction` request addressed to the ckETH helper contract, the minter contract whose `deposit(bytes32)` turns ETH into ckETH for the principal it names, is reviewed as a **conversion** when it deposits to the signed-in user's own Internet Computer principal: the review says so, shows the principal the ckETH is credited to, and names the Internet Computer as the destination network. What is signed is the deposit exactly as the dApp sent it.

Any other request to the helper that carries data is **refused**: a deposit to a principal that is not the user's, or data OISY cannot read as such a deposit. The review states why and keeps Approve disabled, and the signing step applies the same check, so a refused request is never signed and there is no way to approve it from the review. A request to the helper that carries no data is signed as a deposit to the user's own principal. The helper is recognised however the dApp writes the letter case of its address.

OISY takes the helper's address from the ckETH minter, and the review loads that information whenever it opens on Ethereum or Sepolia. Until certified minter information confirms the address, every `deposit(bytes32)` request on those two networks is **held**, whatever it is addressed to: the review says OISY can't check the deposit yet and keeps Approve disabled, and the signing step holds it too. When the only answer in is an uncertified one, such as the one OISY fetches in the background right after sign-in, the review asks the minter for the certified answer at once, so a hold lasts about as long as that one call. Once the address is confirmed, the request is reviewed as described above. If the minter information cannot be loaded, the hold lasts for the rest of the session.

Only Ethereum and Sepolia have a ckETH helper contract. On other EVM networks no address is treated as the helper, so a `deposit(bytes32)` there is reviewed like any other call OISY cannot read, as is a deposit call addressed to any contract other than the confirmed helper. The ckETH minter's other helper contract, which deposits to a principal and a subaccount, is not treated as the helper either; its deposits are reviewed as described below.

### Deposits to an Internet Computer account requested by an Ethereum dApp

The ckETH minter's other helper contract mints the ck token of a deposit to whichever account the call names, a principal and a subaccount. An `eth_sendTransaction` request to it that calls `depositEth` (ETH to ckETH) or `depositErc20` (an ERC-20 to its ckERC-20 twin) is reviewed as a **conversion**: the review states the amount and token the wallet pays, names the Internet Computer as the destination network and shows the account the ck token goes to, labelled by the ck token ("ckUSDT recipient"), in the standard text form of an account: the principal alone for a default account, the principal and the subaccount otherwise. What is signed is the deposit exactly as the dApp sent it.

When the account is the signed-in user's default account, the one OISY shows, a note says the request converts the token for the user. Any other account, another subaccount of the user's principal included, gets a warning instead: the account isn't the user's OISY account, OISY can't verify who receives the deposit, and the user should approve only if they trust the app. Approve stays enabled, as it does for a token transfer to any address, since apps such as lending protocols deposit to accounts of their own on the user's behalf.

A deposit to the user's own account on Liquidium is told apart from other accounts: when the account is Liquidium's pool of the deposited asset (its USDT pool for a USDT deposit) and its subaccount is the one Liquidium credits the user's Liquidium profile with, for a supply or a repayment, the note says the request converts the token for the user's Liquidium account, the account is shown with "Liquidium USDT pool" under it, as the review names a known destination under its address, and there is no warning. OISY reads Liquidium's pools and the profile linked to the user's Ethereum address from Liquidium, as its own Liquidium supply does; while it reads them, the review shows a spinner and holds Approve. When Liquidium doesn't answer, or the subaccount credits another profile, the deposit gets the warning for any other account.

A request to the helper that OISY can't read as such a deposit (calldata in another shape, a principal not laid out the way the minter reads it, the zero address as the token), a `depositErc20` of a token the minter does not convert, and a `depositErc20` carrying native value are **refused**: the minter would credit none of them. The review says OISY won't sign it and keeps Approve disabled, and the signing step applies the same check. A `depositErc20` of a token the minter converts but that OISY doesn't list and the user didn't add is reviewed like any other call OISY cannot read, since its amount can't be stated without the token's decimals. Other calls to the helper are reviewed by their calldata, as for any contract.

OISY takes the helper's address and the tokens the minter converts from certified ckETH minter information, as for the ckETH helper. Until that information is in, every `depositEth` and `depositErc20` request on Ethereum and Sepolia is **held**, whatever it is addressed to, with the same notice as a `deposit(bytes32)`. A held request that sends no native value, as a `depositErc20` does, shows no amount, since OISY reads the token amount only once the helper is confirmed. On other EVM networks these calls are reviewed like any other call OISY cannot read.

### Token calls that also send native value

An `eth_sendTransaction` request whose data is an ERC-20 `transfer`, `approve`, `increaseAllowance` or `decreaseAllowance` is reviewed as the token operation it encodes: the amount shown is the token amount, with the recipient or spender the data names. The native value of the transaction (ETH, or the native token of the request's network) is sent to the token contract in the same transaction, and that review has no line for a second amount, so a token call that carries one is **refused** rather than shown in part. The review states the native amount and keeps Approve disabled, and the signing step applies the same check, so such a request is never signed. Standard token contracts accept no native value on these calls, so an ordinary token operation never carries one. An operator grant (`setApprovalForAll`) and a call OISY cannot read are not affected: their review states the native value as the amount.

### Requests OISY can't describe

On Ethereum and the EVM networks, a request whose content OISY can't describe, `eth_signTypedData_v4` typed data that matches none of the schemas the review summarizes or an `eth_sendTransaction` whose calldata OISY can't read, shows its notice in an orange box with the checkbox "I understand OISY can't show what this app does". Approve stays disabled until the box is ticked, as on the Solana review of programs OISY can't read, and the signing step refuses the request when it was not ticked. The box starts unticked for every request.

### Token calls on a token OISY does not list

Such a token call is stated in the token's decimals, which is how its amount is read, so the review needs the token. A token OISY lists, enabled or not, or one the user added, is reviewed from that list. For any other token, the review reads `decimals()` and `symbol()` from the token contract on the request's network when it opens, along with the user's balance of the token, and shows a spinner in place of the summary until the contract answers. Approve stays disabled meanwhile, and Reject is available throughout; the read has no timeout of its own.

The decimals are the scale the contract itself declares for its amounts, so for a conventional ERC-20 implementation an amount scaled by them is the amount the call moves or allows. The symbol is whatever the token's creator chose, and anybody can deploy a token that calls itself "USDC", so it is never shown on its own: the token reads as **Unknown token (PAXG)**, its symbol inside the placeholder, bounded the way the Solana review bounds a mint's own symbol (see [Simulated preview of a Solana transaction](#simulated-preview-of-a-solana-transaction)), and as **Unknown token** when the contract reports no visible symbol. The token's address has a row of its own, with controls to copy it and to open the token's page on the block explorer. For an approval or an allowance change, which are addressed to the token itself, that row takes the place of the destination; a transfer keeps its recipient as the destination. A warning says that OISY does not list the token, that its symbol and the amount come from the token's own contract, and that anyone can create a token with any symbol. It sits beside the notice about what an allowance change authorizes. The balance is shown when the contract reported it, and left out rather than shown as zero when it did not. Approve is then enabled, subject to the review's other checks, and what is signed is the request exactly as the dApp sent it.

The review fails closed when it cannot state the amount: when the contract does not answer for its decimals, when it reports more than the 80 an amount can be formatted in, or when the calldata does not decode. It then shows the amount as unavailable, warns that OISY can't identify or decode the token, and keeps Approve disabled. A contract that is not an ERC-20 token at all, such as an NFT contract whose `approve` shares the ERC-20 selector, has no `decimals()` and falls there. A token call that carries native value is refused as described above, and shows only that refusal.

The token is **not** added to the user's tokens. The review reads it for that request only.

### Uniswap swaps requested by an Ethereum dApp

An `eth_sendTransaction` request that calls `execute` on Uniswap's Universal Router is reviewed as a **swap** when OISY can read all of it. OISY knows the router by its address on each network: versions 2.0.0, 2.1.1 and 2.1.2 on Ethereum, Sepolia, Base, BNB Smart Chain, Polygon and Arbitrum, and 2.1.1 and 2.1.2 on Base Sepolia and Robinhood Chain. The same call to any other address, or to that address on another network, is reviewed like any call OISY cannot read.

The review is titled "Swap" and states:

- **You pay:** the token and amount the transaction takes from the wallet, "You pay at most" when the router takes from the wallet only what the swap uses: for an exact output, and for an exact input into a V3 or V4 pool, which takes less when its liquidity runs out. An amount the wallet hands over up front is exact, whatever the swap: the native coin the transaction sends, or a stated transfer or settlement.
- **You receive at least:** the token and the least the router lets arrive. Tokens the router keeps at the end count as not received.
- **Recipient:** only when the tokens go to an address that is not this wallet.
- **App fee:** each share or amount the swap pays to another address, with that address. A share too small to show reads "< 0.0001%", never 0%.
- **New spending allowance:** when the transaction also grants the router a Permit2 allowance, what it can spend and until when. The allowance lasts beyond the transaction.
- **Valid until:** the earliest of the swap's deadline, the permit's signature deadline and, when the swap pulls the permit's token after it, the allowance's expiration, as Permit2 refuses the permit or that pull after them and the swap reverts; or "No deadline".
- **Interacting with:** "Uniswap Universal Router" with its version and address.

Three red notes can show above the summary, each leaving Approve enabled: when the tokens go to another address, when the swap guarantees no minimum amount, and when the deadline has passed by the device's clock.

Every amount is one the router enforces, read from the router's own commands and checked to be exactly their encoding. OISY describes a swap only when it reads every command, the wallet pays exactly one token, exactly one other token arrives at one address, and every other payment is a fee. A swap through a command OISY does not read (a sub-plan, a batch permit, a bridge deposit, liquidity management), into or out of a token OISY doesn't list, into a token the user added, for an exact amount out of Uniswap V2 pairs paid to anyone but the router, or with an allowance for anyone but the router or one the transaction lets fail, is reviewed like any call OISY cannot read. A token the user added may keep part of each transfer, which the router's minimums leave out; the tokens OISY lists by default are taken to transfer in full wherever the router checks a minimum, apart from FLOKI on Ethereum, which keeps 0.3% of each transfer into or out of its V2 pair and so is described only when it goes to the wallet and no fee is paid in it. Nothing checks what such a V2 swap delivers: the router prices it from the pairs' reserves before the swap, and a token can keep part of each transfer into or out of a pair, as FLOKI does on Ethereum. Uniswap's newer router 2.2.0, its swap proxy and signed executions are not described yet. What is signed is the transaction exactly as the dApp sent it.

### Typed-data signatures

An `eth_signTypedData_v4` request is titled by the struct the signature hashes, and the review's Type row states the same struct. That is the struct EIP-712 roots the digest at, never the `primaryType` the request declares: the declared name is not part of what is signed, so a request cannot rename what it asks for.

The Summary tab describes four approval schemas: Permit2 `PermitSingle` and `PermitBatch`, ERC-2612 `Permit`, and DAI's `Permit`. For each token the signature sets an allowance over, in the order the struct lists them, the review states the token (its symbol when OISY lists it, otherwise the contract address), the amount ("Unlimited" when it is the largest its schema can express) and the expiration. The spender follows once, since a Permit2 batch grants every allowance to the same spender.

It also describes the structs that let tokens leave the wallet on a signature alone: ERC-3009 `TransferWithAuthorization` and `ReceiveWithAuthorization` (USDC's, among other tokens), and Permit2 `PermitTransferFrom` and `PermitBatchTransferFrom`. Each token is stated as for a permit, with its amount and expiration; a Permit2 batch has one deadline, which is stated under each token. An ERC-3009 authorization then states the address it sends to, labelled Destination as in the send review. A Permit2 transfer states its spender instead, since the signature names no recipient: the spender chooses where the tokens go when it takes them. A Permit2 transfer of the largest amount its schema can express reads "Unlimited"; an ERC-3009 value never does, since the authorization moves exactly that value or nothing. Permit2's witness transfers (`PermitWitnessTransferFrom`, which UniswapX orders use, and `PermitBatchWitnessTransferFrom`) bind the transfer to a struct of the dApp's own. The review states their transfer the same way, then, as for a struct it doesn't recognise at all, says it doesn't recognise the rest of the request, lists the structs the signature hashes and holds Approve until the confirmation box is ticked.

Any other valid struct is not summarized: the review says OISY doesn't recognise the content, lists the structs the signature hashes, and holds Approve until the confirmation box is ticked. Typed data that would not sign (it fails to parse or validate, or its domain is on a chain the session was not granted) is refused, with Approve disabled.

### Starting a pairing from the scanner

A WalletConnect pairing is started from the universal scanner by scanning (or pasting) a pairing code. The scanner accepts two forms: a bare `wc:` URI, and an OISY WalletConnect deep-link URL that wraps it — `<OISY host>/wc/?uri=<url-encoded wc: uri>`. When a deep-link URL is scanned, OISY unwraps the inner `uri` and pairs with it. The URL form is only unwrapped when its host is **OISY's own domain** for the running environment (`oisy.com` in production); a `uri` param carried by any other host is never treated as a pairing. A well-formed WalletConnect deep-link URL whose host is a different domain shows a dedicated "this link is for a different domain" error rather than the generic invalid-code message, so the user understands the link was valid but pointed elsewhere.

### Multiple simultaneous connections

OISY supports **several dApp connections at once**, each independently manageable. Connecting a new dApp leaves the already-connected ones in place, and the "Connected Apps" list shows every live session. Each row's close button disconnects only that dApp; a "Disconnect all" control tears every connection down in one tap. When a dApp ends its own session, only that entry is removed and the others keep working. Incoming sign/send requests route to the correct session by topic across all open connections. Previously connected sessions are restored after a page refresh.

Saved connections belong to the identity that approved them. When a different identity signs in on the same browser, OISY drops the saved connections before any request from them can reach it; the dApps are not told. Connections an identity left saved, for example by closing the tab, locking OISY or letting the session expire, are restored when that identity signs back in. Locking and expiry do not tell the dApps, so they still see the wallet as connected while it is locked. Signing out ends them: OISY asks the dApps to disconnect and forgets the identity of the saved connections, so they are dropped at the next start even if a dApp could not be reached. Connections saved before OISY recorded their identity have none and are dropped once. If the saved connections cannot be dropped, for example because another tab still holds them open, WalletConnect does not start and the usual connection error is shown.

Requests are still handled **one at a time**: while a request from one dApp is under review, a request arriving from another is rejected with a "request skipped" notice. Session proposals are likewise reviewed one at a time — the user adds connections sequentially (scan/paste → review → approve, then repeat).

---

## Ethereum

### Transaction fees

When an Ethereum send or approval flow is open, OISY fetches the current network gas fee and keeps it current for as long as the flow stays open. If the wallet is backgrounded — common on mobile, where switching apps, locking the screen, or bouncing between a dApp and OISY during a WalletConnect approval suspends the tab — the fee fetch can be interrupted. OISY recovers on its own: it re-fetches the fee when the wallet returns to the foreground, and retries transient fetch failures automatically, so a send is not left permanently unable to proceed.

When Infura, OISY's primary EVM provider, fails that fee read, or gives no answer within 10 seconds, OISY reads the fee from Alchemy instead, computed the same way, so a failing provider no longer leaves a send or a WalletConnect request without a fee. If both fail, the retries carry on as before. Gas estimation stays with Infura.

A transaction is never submitted without a resolved fee: every Ethereum send path refuses to proceed until the fee is available.

The fee a send quotes is what the transaction is **expected to cost**, not the most it could cost. Ethereum charges the network's own base fee plus whatever tip the sender adds, and refunds the difference between that and the ceiling the sender authorised; it also refunds gas the transaction did not use. Quoting the ceiling would overstate the price, often close to double for a token transfer, because the ceiling deliberately carries headroom for a base-fee rise and because token transfers pad their gas limit. The ceiling still decides whether a send is **affordable**: the balance checks and the "max" amount button hold the user to the worst case, so a send can never start out payable and end up short. When the network does not report a base fee, the quote falls back to the ceiling, since overstating the cost is safer than showing none. The send flow and WalletConnect transaction requests quote an expected cost; swap, convert and stake still quote the maximum. This is currently limited to local and staging builds: beta and production still quote the maximum everywhere, unchanged.

### Transaction nonce

Every Ethereum or EVM transaction carries a nonce, the account's next sequence number, and the network runs an account's transactions strictly in that order. OISY reads it right before signing, as the pending count: the next number after every transaction the provider knows of, pending ones included. When Infura fails that read, or gives no answer within 10 seconds, OISY reads the same count from Alchemy instead, so a failing provider no longer stops a send before it is signed. If both fail, the send stops before anything is signed, and nothing has left the wallet. The confirmed count, which a Velora swap reads to tell whether its transaction was replaced, is no send's nonce and stays with Infura alone.

### Transaction priority

An Ethereum or EVM send lets the user pick how fast it should confirm: **slow**, **standard** or **fast**. This is currently limited to local and staging builds; beta and production keep the previous single-speed form. Standard is the default and the recommendation, and the choice lasts for that one send rather than being remembered. Each option is priced against the same transaction, so the amounts differ only by the tip the sender is willing to add, which is the part of the fee they actually control. That difference is quoted in gwei, a billionth of the native token, because in the token's own units a whole fee is a few millionths and the three options separate only in the eighth decimal; the fiat value beside each one is the same amount in money. The fee row itself stays in the token, since it quotes a single amount with nothing beside it to compare. Picking a different speed re-prices from the sample already in hand rather than asking the network again, so the quoted fee updates immediately. Whatever is chosen is what gets signed. On a small screen the options open in a sheet; on a large one they expand in place. Where the network reports no choice, the row does not appear and the send behaves as it did before. The same choice is offered when a connected dApp asks the wallet to sign a transaction, on every request type it can ask for, since the speed is a property of the transaction rather than of what the transaction does. There the options are priced against the gas limit the dApp asked for, which is the limit that gets signed, so they agree with the fee quoted beneath them. Swaps, conversions and staking still use the standard speed.

### Submitting a transaction

A signed Ethereum or EVM transaction is handed to Infura, OISY's primary EVM provider, for the network. When Infura does not accept it — it answers with an error, or gives no answer within 30 seconds — OISY hands **the same signed transaction** to Alchemy instead. Infura's request stays open meanwhile, and if Infura still accepts the transaction while Alchemy is being asked, the send succeeds with Infura's answer. Alchemy's request stays open in the same way while OISY looks the transaction up. That is safe by construction: the signed bytes fix the transaction's nonce and hash, so the network mines at most one copy however many providers see it, and a resubmission can never become a second payment. Alchemy is asked only after Infura fails, so a healthy Infura is the only provider a send talks to.

An error from a provider does not prove the transaction went nowhere: Infura can pass it on and still fail the request, and a node answers a transaction it already holds with an error of its own. So before a submission is reported as failed, OISY asks Alchemy whether the network knows the transaction, and if it does, the send succeeded. The error the send reports is Infura's, whatever Alchemy answered. When Infura refuses the transaction outright — a balance that cannot cover it, a fee below the network's base fee — that refusal is the send's answer, and the transaction is not handed to Alchemy at all: with the balance or the base fee changed in the meantime, Alchemy could relay what Infura refused, and the refusal would then be reported for a transaction that may still go through. When Infura failed the request in any other way, it may have passed the transaction on, so a refusal from Alchemy afterwards answers only Alchemy's own attempt.

This covers every submission OISY makes itself: send, convert, swap, approvals, ERC-4626 deposits and withdrawals, NFT transfers and WalletConnect, whose dApp receives the hash of that one transaction whichever provider accepted it. Open Crypto Pay is the exception: it hands the signed transaction to the payment provider, which submits it itself. A network Infura does not host, such as Robinhood Chain, is already read over Alchemy and has no second provider to ask. The fallback can be switched off in code, which returns every submission to Infura alone, with no time limit of OISY's own.

### A send that runs out of gas

A node simulates a transaction before it takes it, and refuses one that would run out of the gas it was signed with. The same transaction can still reach the chain through another node, where it reverts and its fee is spent. When a send, a conversion, a send from the AI assistant or a transaction a dApp requests over WalletConnect ends this way, the toast says the send failed because it needed more gas than estimated, that the funds are still in the wallet, and that the network may still have charged a fee. Below that it shows the gas the transaction was signed with, the gas the network now estimates it needs (asked again right after the failure, and left out when that estimate fails or takes longer than 3 seconds), the transaction's hash and the unsigned transaction. These lines give the user something to screenshot or copy for support: the hash tells an explorer whether the transaction was mined, and the unsigned transaction holds every other detail of the send, whether or not it was mined. The signed transaction itself is never shown: it stays valid until its nonce is used, so whoever a screenshot of it reaches could broadcast it. Each sits on its own line, with no blank line before it, since a toast shows little more than two lines and a blank one reads as the end of the message. The [`transaction_send`](#transaction-send-tracking) event records the failure.

### A send that fails for another reason

When a send, a conversion, a send from the AI assistant or a transaction a dApp requests over WalletConnect fails for a reason OISY has no explanation of its own for, the toast says something went wrong and adds the node's own message. When the node refused the broadcast itself, the toast shows that message followed by the transaction's hash and the unsigned transaction, a line each, as for [a send that runs out of gas](#a-send-that-runs-out-of-gas), and never the signed transaction, which stays valid until its nonce is used. Should composing that toast fail, it shows the generic message alone.

### A send that fails for another reason

When a send, a conversion or a send from the AI assistant fails for a reason OISY has no explanation of its own for, the toast says something went wrong and adds the node's own message. When the node refused the broadcast itself, the toast shows that message followed by the transaction's hash and the unsigned transaction, a line each, as for [a send that runs out of gas](#a-send-that-runs-out-of-gas), and never the signed transaction, which stays valid until its nonce is used. Should composing that toast fail, it shows the generic message alone.

---

## Bitcoin

### Pending-transaction reservation

While a BTC send initiated through the wallet is unconfirmed, its UTXOs are reserved on the backend so the next send flow cannot pick the same UTXOs and build a conflicting transaction. Reservations are kept per user (the caller's principal) and auto-expire one hour after they are recorded, on the assumption that a still-unconfirmed transaction at that point has failed and the inputs are free again.

The Bitcoin address scoped to a reservation is always **derived from the authenticated principal** (P2WPKH from the threshold-ECDSA-derived public key). The caller cannot specify which address's pending transactions are read, added, or pruned — there is no API surface for that, and there is no support for a single user owning multiple addresses. The reservation system is a self-affecting UX guard; double-spend itself is prevented by Bitcoin consensus.

### Spendable outputs from the backend (local and staging)

On local and staging builds, every BTC flow loads the outputs it can spend from the backend instead of reading them from the Bitcoin canister itself: send, convert, swap, the AI assistant's send, Liquidium supply and repay, and OpenCryptoPay. One certified call returns them with the pending transactions. It covers every page of the address's outputs, already leaves out those a pending send has reserved, and keeps the 10 000 largest. A wallet with more outputs than the Bitcoin canister returns in one page could previously spend only that first page. Each check for pending transactions before a send refreshes the outputs too, from the same answer. A wallet whose outputs a pending send has all reserved is still told its funds are locked by pending transactions, not that its balance is too low.

If the backend cannot answer, the flow reports that pending transactions are unavailable and offers no send, as it already does when only the pending transactions fail to load. Beta and production load as before.

### BTC balance from the backend (local and staging)

On local and staging builds, the wallet's certified BTC balance is read through the backend, which pays the Bitcoin canister itself. It used to come from the Chain Fusion Signer, which the backend paid too, but against the allowance it grants each user for signing at sign-in, so every read used up part of what the user could sign. A balance the backend cannot read is treated as a failed read, never as a balance of zero. Beta and production read it as before.

### Sending through the backend (local and staging)

On local and staging builds, every BTC send OISY broadcasts itself builds and signs the transaction in OISY, then has the backend broadcast it. That covers Send, Convert, the AI assistant's BTC send, the BTC swaps (Chain Fusion and NEAR Intents), and Liquidium supply and repayment. The backend reserves the inputs in the same step, so no send can pick them up in the meantime. A send there spends at most 38 inputs, the most whose signing a login's approval always covers, and the amount offered as Max stays within that. A wallet spread over more outputs needs more than one send to move everything.

When the broadcast's outcome is unclear, the transaction may have gone out. The user is told to check their activity before sending again, and the flow does not offer the form again: its inputs stay reserved, so a second send would spend other coins and could pay twice. In the AI assistant, the card shows that message in place of its Send button. A send the backend refuses outright returns to the form as before, with the locked-funds message when its inputs are already reserved.

A send stopped by one of the backend's limits returns to the form too, and says why. Too many send attempts in a short while (5 a minute, 20 an hour, 50 a day, failed ones included) tells the user how long to wait. A used-up signing allowance, which OISY grants at sign-in, tells them to sign out and back in to renew it, and to wait up to an hour if it comes back: the backend renews it at most three times an hour. If the pending transactions cannot be loaded right before a send, the user is told the service is unavailable for now.

A swap's activity row is created before its deposit is broadcast, so it is tracked whatever the broadcast answers. A deposit the backend refuses outright removes the row. One whose outcome is unclear keeps it until the deposit is seen. If the deposit never arrives, a NEAR Intents swap fails once its deposit address expires. A Chain Fusion conversion fails once the deposit is still unknown to the Bitcoin network more than an hour after the swap started, since it most likely was never broadcast. Its message says so, and to check the balance before trying again, since such a deposit could still arrive. A deposit that is only waiting in a mempool keeps the conversion in progress, however long it takes to confirm.

A Liquidium supply or repayment is recorded with its transaction before the broadcast, and the record is removed only if the transfer was refused outright. After an unclear outcome a repayment keeps counting against the repay maximum until it settles, so the form does not offer the full debt again. A BTC transfer the network still does not know more than an hour after its record was last written most likely never reached it: its record fails, with the same message, and stops counting against the repay maximum. A repayment whose broadcast is still pending keeps renewing its record, so it is never failed while it waits.

OpenCryptoPay payments in BTC are built and signed in OISY too, with the same 38-input limit. OpenCryptoPay broadcasts them itself, so OISY reserves their inputs just before it hands the transaction over, instead of after. If the reservation fails, nothing is handed over and the payment fails. If the hand-over fails, the payment shows as not confirmed, since OpenCryptoPay may have received it, and its inputs stay reserved until they are spent, or for an hour if they never are.

Beta and production send as before.

---

## XRP Ledger

OISY supports native XRP: balance, receive, send, and transaction history. The address is an XRPL classic address derived from the same threshold-signing setup as the other chains (Ed25519), so no key ever leaves the network.

### Recently used addresses

The address step's **Recently Used** tab lists the addresses the user has sent XRP to, as on the other chains, next to the **Contacts** tab (see [Contacts](#contacts)). The list is built from the loaded history. On XRP a fresh load reads only the most recent page of the account's ledger history (currently ten entries), and entries that arrive while the wallet stays open are added to it. A send older than that page is therefore missing again after the next reload, and its address is treated as first-time again (see [First-time destination addresses](#first-time-destination-addresses)).

Picking an address fills in the address only, never a destination tag. An exchange gives all its customers one address and tells them apart by the tag, so the tag of an earlier send to that address may belong to someone else.

### Destination tags

An XRP payment can carry a **destination tag** — a numeric routing memo that exchanges and custodians use to credit the right customer account. Sending to such a recipient **without** the tag, or with the wrong one, is a well-known and typically **unrecoverable** way to lose funds, because the funds arrive at the right address but cannot be attributed.

The send flow therefore exposes the destination tag as an explicit, optional field rather than hiding it, and a tag of `0` is preserved as a real value rather than treated as "absent". Where a received payment carried a tag, the transaction detail shows it.

### Account reserve

The XRP Ledger requires an account to keep a minimum balance on-ledger for the account to continue to exist. It has two parts: a **base reserve** every account owes, and an **owner reserve** owed once more for every ledger object the account owns — a trust line, an offer, an escrow. An account holding any of those must therefore retain more than the base reserve alone, and both amounts are set by the validators rather than fixed by the protocol.

The maximum sendable amount subtracts the whole reserve as well as the fee, so the full balance is never sendable and an account with several trust lines keeps noticeably more than a bare one. The balance shown is the full ledger balance rather than the spendable remainder.

### One unresolved payment per address

**At most one unresolved XRP payment per XRP address at a time**, held across a page reload and across two OISY sessions signed in as the same user.

Every XRPL transaction carries a `Sequence`, which behaves like an EVM nonce: per-account, strictly increasing, and consumed by inclusion. While a payment is still unresolved, a second one has no safe sequence to take. Reusing the first payment's sequence is refused by the ledger if the first landed, and otherwise replaces it in the node's queue; taking the next sequence leaves a gap, so the second payment cannot be applied until the first is, and it eventually expires — which would tell the user nothing was sent while the original can still go through. Nothing the ledger exposes can prove that nothing is in flight, either: every signal available is positive-only, able to confirm that something is queued but never that nothing is.

So a second send is **refused rather than queued**, and the wallet says an earlier payment is still settling and to wait — about a minute. There is no override, because there is no sequence the second payment could safely use.

The record that holds this is kept server-side per user, so it survives closing the tab and is visible to a second session.

### The send hands off rather than waiting

Sending XRP finishes at the moment the payment is broadcast — it does not hold the user while the ledger decides. The wallet says the payment was submitted, closes, and tracks it from there.

The outcome arrives on its own, once: a confirmation that the payment went through, or a message saying what went wrong. Those messages are deliberately different from each other, because they call for different things — _nothing left your wallet and it is safe to send again_ is not the same as _the payment failed but the network fee was still charged_.

Because the outcome is reported by the record and not by the send window, it reaches the user whether or not that window is still open, whether or not the tab was reloaded, and whether or not they signed out in between. A payment whose session died mid-flight is picked up by the next session that loads, on any browser or device; one whose session died just after writing the outcome is reported by the next session in the same browser. A payment that has already resolved is not reported again when the user signs in on another browser or device.

The payment appears in the notification list while it is settling, showing the amount and the network, and can be dismissed once it has resolved.

A record resolves once the network can answer for it. Every XRP payment is signed with an expiry about 20 ledgers ahead, some 60 to 90 seconds, past which it is either provably included or provably dead; one fresh lookup settles which. If that lookup cannot be made, or its answer cannot be trusted, the record deliberately stays pending and keeps refusing another send from that address, rather than guessing that a new one is safe. Once resolved, the next send reads a fresh sequence from the ledger rather than assuming the previous one plus one — an expired payment consumes no sequence, while a successful or a failed-on-ledger one does.

If the wallet cannot establish whether an earlier payment is still settling — the record cannot be read or written — the send is **refused rather than attempted**, and the wallet says to try again. Proceeding would drop the guarantee at exactly the moment a user is most likely to retry, and would leave the payment with nothing to resolve it.

What this deliberately does not do:

- It does **not** queue the second send. Deferring it until the first resolves would hold the same invariant with better manners, and remains a possible improvement.
- It does **not** resend anything, ever. A payment that resolved as expired is reported, never automatically retried, and the wallet offers no way to resubmit one — the guard is what makes that unnecessary, since a new send is simply refused until the first settles.
- It does **not** claim a payment arrived at the moment it was sent. The send window reports a submission; only the ledger's answer reports an arrival.
- It does **not** block sends on other chains, or XRP sends from a different address — a record for one address says nothing about another's sequence.
- It does **not** cover a payment signed outside OISY from the same account. Nothing in the wallet can.

### Contacts

A contact can hold XRP Ledger addresses like any other network's. Only **classic** addresses (starting with `r`) are accepted. **X-addresses** are rejected, because they bundle a destination tag into the address and a contact stores no tag. Picking a contact therefore never fills in a tag: sending to an exchange still needs the tag entered by hand, and an address that demands one is still refused without it.

The send flow's **Contacts** tab offers every contact with an XRP address, next to the **Recently Used** tab (see [Recently used addresses](#recently-used-addresses)).

---

## Private ICP

The ICP token page has a **Private** hero button, after Receive, Send and Swap, where `PRIVATE_ICP_ENABLED` (`src/frontend/src/env/private-icp.env.ts`) is on: local and staging builds, not beta or production yet. It opens Private ICP: a private balance of ICP held on the Menese shielded ledger (`3pwrb-oiaaa-aaaao-bbqba-cai`, controlled by the Menese Privacy SNS), where amounts, balances and who paid whom are not written to any ledger. All the cryptography, canister calls and wasm are in the `menese-shielded-icp` package. The button is always enabled: a user whose ICP is all private still needs it to move ICP out.

**Opening.** Nothing of Private ICP loads until the modal opens: the package, its two Web Workers (the prover and the claim scanner) and its two wasm modules are dynamic imports, and a session that never opens it makes no call to the shielded ledger or its directory. Opening derives the account's keys from the user's identity through vetKeys (one update call to the shielded directory, whose key the client checks against the IC's master key) and reads the private balance from the ledger's public log; the first open on a device takes a few seconds, shown as "Preparing your private balance". The keys live in memory for the page's lifetime, one engine per principal, so reopening is immediate.

**Overview** shows the private balance and the ICP balance, with **Make private**, **Send privately** and **Move out** (the last two disabled while the private balance is 0).

**Make private** moves ICP from the user's ICP account into the private balance. **Move out** moves private ICP back to the user's own ICP account. Each has a form (the amount, against the ICP balance or the private balance), a **Review** with the exact fees from the engine's quote, and a progress step:

- Make private costs two ICP network fees per deposit (an approval and the transfer). The account's first deposit also adds a note of 0.00000001 ICP, since a private transfer always spends two notes; Review says so. An amount the ICP balance cannot cover with its fees is refused before anything moves.
- Move out costs the ICP network fee plus 0.3% of the amount, taken from the private balance; the whole amount arrives.
- The progress lists only the steps the action takes: getting the proof keys (once per device, 8.9 MB, served by OISY and checked before use against the ceremony manifest and the verifying keys the ledger certifies on chain), preparing the private balance, approving the ICP transfer (Make private only), making the proof on the device, sending it, and updating the balance.

**Send privately** pays private ICP to another principal, from the private balance. The form takes the recipient as principal text and accepts it only when it parses, is written in its canonical form (so what Review shows is exactly who is paid) and is not the anonymous principal. Review shows the recipient and what they receive, which is the whole amount:

- A recipient that already has a private balance is paid directly, for the shielded ledger's transfer fee (read from the ledger when the modal opens).
- A recipient that has none yet is paid with a claimable payment: two transfers, plus the claim fee prepaid on the recipient's behalf, so three transfer fees. Review says so. The recipient claims it in Private ICP, and until then the sender can take it back. The modal does not offer claiming or taking back yet; until it does, the flag stays off outside local and staging builds.

A refusal returns to Review with the engine's reason, which says when nothing was moved. Success closes the modal with a confirmation of the amount; a send's confirmation also carries the payment reference, which identifies the payment to both sides and opens nothing, so it is safe to share.

**Sign-out** with storage clearing closes the engine and deletes the two IndexedDB databases the package keeps (the vetKey-sealed note cache and the proving-key cache), so the device keeps no trace that Private ICP was used.

What this deliberately does not do: show the private balance anywhere but this modal, or count it in portfolio totals (it would need a sync at every sign-in), sync in the background, or offer private ckBTC.

---

## Mint TCYCLES

The TCYCLES token page has a fourth hero button, **Mint**, after Receive, Send and Swap, in every environment; `CYCLES_MINT_ENABLED` (`src/frontend/src/env/cycles-mint.env.ts`) is kept as a kill switch that hides it. It turns ICP into TCYCLES through the NNS **Cycles Minting Canister** (CMC), at the network's rate, into the user's own TCYCLES balance. Only the mainnet cycles ledger's token (`um5iw-rqaaa-aaaaq-qaaba-cai`) has it. The button is always enabled: it does not follow the page's outflow state, which tracks the TCYCLES balance, so a user without any TCYCLES yet can still mint. With no ICP, or less than the 0.0001 ICP fee, the form offers a Max of 0 and cannot continue.

**Form.** The user enters ICP and sees the TCYCLES it mints as an estimate: ICP × the CMC's rate, minus the cycles ledger's 0.0001 TCYCLES deposit fee. It is an estimate because the CMC converts at its rate when the mint runs, not when the user looked. The rate ("1 ICP ≈ N TCYCLES") is read from the CMC, refreshed every minute and read again when Review opens, and the amount waits for it. The fees are the ICP network fee, on top of the amount, and the cycles ledger fee, out of what is received. The form cannot continue without a rate, with no amount, with an amount that with its fee exceeds the balance, or with an amount below the lower bound, which has two parts. The amount must be above 0.0003 ICP, since a refund returns the ICP minus 0.0003 ICP and so returns nothing at or below that, and it must mint more than twice the deposit fee at the current rate, so that a halving of the rate before the mint runs still leaves a positive credit. A notice says that minting cannot be undone.

**Review** shows what is paid and minted with their fiat values, the rate, both fees and the CMC as the minter, and repeats the notice.

**Outcome.** A minted mint closes the modal with a confirmation of the amount actually credited. A refund is reported as an error, with the CMC's reason quoted: the ICP came back, minus 0.0003 ICP, or, for a refund without a refund block, the fees took the whole amount and nothing came back, which the minimum amount rules out at today's CMC fees. Once the ICP has left the wallet, a CMC that has not answered yet never makes the mint a failure: the modal closes and the mint finishes in the background. A transfer the ICP ledger refused moved nothing and returns the user to Review.

**Settlement.** A mint is two calls, an ICP transfer to the CMC and a notify that only the user's own principal can make, so a tab closed in between would strand the ICP. Every mint is therefore an [active user transaction](#cross-session-settlement), opened **before** the transfer and carrying the transfer's creation timestamp; a mint whose row cannot be opened does not start. The Active transactions list shows it as "Mint X ICP → TCYCLES" on the ICP network, with the Cycles Minting Canister as provider. The global poller finishes what the modal did not:

- A row with a deposit is notified until the CMC answers minted, refunded or a final error. Notifying the same deposit twice is harmless (the CMC answers the second call from the first one's result), so the modal and the poller need no coordination beyond the poller waiting a minute of silence on a row first. While the CMC keeps answering that it is still processing, or cannot be reached, the poller asks again about once a minute rather than on every poll. A deposit left un-notified until the CMC's most recent 1,000,000 notifications have moved past it gets `TransactionTooOld`, a final answer: the row closes as failed, with the CMC's reason. That answer cannot tell whether an earlier notify, whose answer no session saw, already minted it, in which case the TCYCLES activity shows the mint; if none did, the ICP stays in the CMC's custody for good, since only the user's own principal could notify it and the CMC no longer will.
- A row without a deposit (its tab died during the transfer, or the transfer call got no answer) is looked up in the certified ICP history of the user's CMC deposit account, by the transfer's sender, creation timestamp, amount and `MINT` memo. That account only holds mint deposits and their burns and refunds, so the search stays short however busy the wallet is. A deposit found is recorded and notified. Once the transfer can no longer land, a row still without one closes as failed, never sent: nothing moved, and the entry confirms that the mint the user started did not happen instead of vanishing from the list. The modal only sends a transfer within a minute of its timestamp and the call expires minutes after that, so that moment is 15 minutes after the row opened on the backend. The poller only acts on it once the ICP index has synced a block the ledger dates later, so a lagging index keeps the row in flight, and no device clock decides it.

Recovery never sends ICP; it only finishes a deposit that exists.

What this deliberately does not do: TCYCLES → ICP (the CMC cannot), minting into a subaccount or for another principal, a Mint entry on the ICP page, labelling the ICP deposit as a mint in Activity, and enabling TCYCLES by default. Putting cycles into a canister is [Top up a canister](#top-up-a-canister).

---

## Top up a canister

The TCYCLES token page has a fifth hero button, **Top up**, after Mint, with a fuel pump icon. It puts cycles from the user's TCYCLES balance into any canister on the Internet Computer through the cycles ledger's `withdraw`, which burns the TCYCLES and deposits the same number of cycles into the canister in one call. Only the mainnet cycles ledger's token has it, and it is disabled whenever Send is, since it spends TCYCLES, except while the signed-in principal has a top-up without an answer, which it then opens to resend.

It is on in every environment; `CYCLES_TOP_UP_ENABLED` (`src/frontend/src/env/cycles-top-up.env.ts`) is kept as a kill switch that hides it.

**From Send.** Sending TCYCLES, picked from the token list or from the TCYCLES page, first asks whether to send them or to top up a canister. Send goes on with the send steps and Top up with the steps below, in the same modal. Back from the destination step or from the canister step returns to that choice, and Back from the choice returns to the token list; on the TCYCLES page, where Send has no token list, the choice offers Cancel instead. Switching to TCYCLES from another token's amount step starts at the choice too, even with an address that would let Send skip its destination step, and Send then asks for that address again, filled in. Picking Top up clears the address Send had, and a picked contact, as a top-up starts without its own canister ID, so Send after a top-up asks for a new address. Picking Top up also resumes a top-up without an answer on its Review, as the Top up button does. A send that started from a scanned address skips the choice: the address is where the user wants to send.

The choice is on for local and staging builds only, behind `CYCLES_SEND_OR_TOP_UP_ENABLED` in the same file, until it has been tried on staging.

**Canister top-up.** Topping up is an OISY feature of its own: the **Canister top-up** card on [Tools](#tools) opens the flow, which can be paid with ICP or TCYCLES, and the TCYCLES page's Top up button opens the same flow with TCYCLES already picked, keeping its label, icon and enabled rule. The modal is titled **Canister top-up** from both. Only Tools offers ICP, and TCYCLES only while `CYCLES_TOP_UP_ENABLED` is on. It is on in every environment; `CANISTER_TOP_UP_ENABLED` (`src/frontend/src/env/canister-top-up.env.ts`) is kept as a kill switch that hides the Tools page's Canister top-up card and gives the TCYCLES page's Top up back its earlier title and canister step.

**Paying with.** From Tools, the first step is what pays. It lists ICP and TCYCLES with their balances, TCYCLES while topping up with TCYCLES is on, so both ways to pay show. A token can pay when its balance covers the fee and an amount above what a refund keeps: more than 0.0004 ICP, or more than 0.0002 TCYCLES. One that can pay is picked, and the canister step's Back returns to the list. One that cannot shows **Not enough to top up** and cannot be picked; while its balance loads, it shows without a reason and cannot be picked yet. TCYCLES, while not enabled, shows **Enable** where its balance would be: Enable adds it to the user's tokens, as Swap does for a destination token, its balance loads, and it can be picked once it can pay. With none that can pay, the step explains that cycles are what a canister runs on, that a top-up adds them and that it can be paid with ICP or TCYCLES, and goes no further. A TCYCLES top-up without an answer still opens the modal on its Review, from Tools too, so it is resent rather than made a second withdrawal.

**Canister.** The first step takes a canister ID and nothing else: a user principal, the anonymous principal, an account with a subaccount, an ICP account identifier, an address on another network or text that is not a principal gets a request for a canister ID, and the principal's checksum catches typos. Before going on, OISY reads the canister's public state, which needs no controller rights. Every canister lists its controllers there, with or without code, so a canister without code is accepted. An ID with no canister behind it is refused: the subnet that hosts the ID's range proves there is none, or the boundary node answers that no subnet hosts the ID. A check that could not be made can be retried, and the step does not go on without it. **Recently topped up** lists the canisters the loaded TCYCLES history shows top-ups to, newest first, each with its last top-up, and picking one fills in the ID and goes on, after the same check as Next. It is read from history alone, so nothing is stored.

**Contacts.** The step shows two tabs, **Recently topped up** and **Contacts**. Recently topped up lists the same canisters as above, each named after the saved contact that holds its ID, if any. Contacts lists every contact address that is a canister ID, by the same rule as the input, one row per address, whether or not it was ever topped up. An ICP account identifier is never listed, even a canister's, since no canister ID can be read back from it. Picking an entry in either tab goes on after the same check as Next. The step opens on Contacts when Recently topped up is empty and Contacts is not, and on Recently topped up otherwise. An empty tab says what it will list. With ICP picked, the step says how the ICP becomes cycles, and Recently topped up says that canisters topped up with ICP cannot be listed there and that saving the canister ID in a contact keeps it at hand: above its entries, or in place of its empty state, which would promise the canister a place there. Its entries still come from the TCYCLES history, whatever pays, since the ICP ledger does not record the canister.

**Amount and Review.** The amount has Max (the balance minus the 0.0001 TCYCLES fee), the fiat value and the fee, and must be more than the fee: a failed deposit is refunded minus the fee, so at or below it nothing would come back. Review shows the canister ID in full, the amount, the fee, the total and a notice that a top-up cannot be undone.

**Outcome.** A top-up that went through closes the modal with a confirmation, and the balance refreshes. A refusal before anything was burned (not enough TCYCLES, the ledger busy, or a device clock the ledger rejects) says that nothing left the wallet and returns to Review, with the clock as the next step where it applies. A deposit the canister could not take is refunded by the ledger: the entered amount comes back minus its 0.0001 TCYCLES fee, so the attempt costs 0.0002 TCYCLES in all, and the error gives both figures. A call without an answer is reported as neither: Review says OISY cannot tell yet, and Top up sends the identical request again, creation time included, which the ledger runs at most once. OISY keeps that request for the principal that sent it from the moment it is sent until the page reloads, and an answer updates it only while no later send, a resend of the same request included, has taken it over, so a Top up modal opened later, even while the call is still in flight after leaving the page, starts on its Review, with its canister and amount filled in, and resends it without passing the Amount step, whose balance check would refuse it once the first one went through. That modal keeps resending it even when its answer arrives while the modal is open, so the same canister and amount never become a second withdrawal, until the request is refused or refunded, by a resend or by the first call's late answer: that settles the request, and the next top-up is a new one. Going back to change it makes a new request. A modal belongs to the principal it opened for: a sign-in with another identity in another tab closes it, so nothing is sent from the other account. A resend that the ledger refuses as too old, more than 24 hours after the first call, stays unknown too, since the first call may have gone through. Any other next attempt, with a changed amount or canister, is a new request, so while the earlier outcome is unknown Review warns that it would add cycles again if the earlier top-up went through, and points to TCYCLES Activity first. The ledger answers a resend as a duplicate of the first call's burn, also when that call was refunded, so OISY looks for the refund among the wallet's TCYCLES transactions: with it the top-up is reported refunded, without it topped up, and when the burn is not among the newest 100 transactions, or they cannot be read, it stays unknown. A refund that is still to come, because the first call's deposit is still running, or not yet listed, is missed, and that resend is reported as topped up.

**Amount and Review with ICP.** The amount has Max (the balance minus the 0.0001 ICP fee), the fiat value, the cycles the canister receives as an estimate, ICP × the CMC's rate, in trillions of cycles ("≈ 2.49T cycles", never TCYCLES, since no token is involved), the rate ("1 ICP ≈ 2.49T cycles") and the fee. The rate is read from the CMC once ICP is picked, every minute after and again when Review opens, and Top up waits for that quote; the amount waits for the rate, and without one the step says so. The amount must be more than 0.0003 ICP: a failed top-up is refunded minus 0.0003 ICP, so at or below that nothing would come back. No cycles ledger is involved, so no other fee applies and the bound does not depend on the rate. Review shows the canister ID in full, the ICP paid with its fiat value, the estimate, the rate, the fee, the total, the Cycles Minting Canister as the converter, and a notice that a top-up cannot be undone and that the cycles cannot be turned back into ICP.

**Outcome with ICP.** The ICP goes to the CMC's deposit account for the canister with the `TPUP` memo, and the CMC, once notified, converts it and deposits the cycles. A top-up that went through closes the modal with a confirmation naming the canister and the cycles the CMC deposited, in trillions, and the ICP balance refreshes. Once the ICP has left the wallet, a CMC that has not answered yet never makes the top-up a failure: the modal closes and the top-up finishes in the background. A refund is reported as an error saying that the canister could not receive the cycles and that the ICP came back minus 0.0003 ICP or, without a refund block, that the fees took the whole amount. Another final CMC answer says the top-up did not go through and the ICP did not come back. Neither quotes the CMC's reason. A transfer the ICP ledger refused moved nothing and returns to Review. One that got no answer may still have landed, so the modal closes and points to Active transactions.

**Settlement with ICP.** Between the transfer and the notify the ICP sits in the CMC's custody, and a closed tab would strand it, so every ICP top-up is an [active user transaction](#cross-session-settlement), as a mint is: opened **before** the transfer, with the canister ID, the amount and the transfer's creation timestamp, since the ICP ledger keeps only a hash of the deposit account. A top-up whose row cannot be opened does not start. The Active transactions list shows it as "Canister top-up X ICP" on the ICP network, with the Cycles Minting Canister as provider and without the canister. The poller finishes it as it finishes a mint. A row with a deposit is notified until the CMC answers topped up, refunded or a final error. A row without one is looked up in the ICP history of the canister's CMC deposit account by the transfer's sender, creation timestamp, amount and `TPUP` memo, and closes as failed, never sent, once the ICP index has synced past 15 minutes after the row opened on the backend. Unlike a mint's, that account is shared by everyone who tops the canister up through the CMC, so the lookup reads all of its deposits since the transfer; only the user's own transfer matches every field. Anyone may notify a top-up, but a notify can only deliver to the canister the transfer was made for, so notifying twice is harmless. Recovery never sends ICP. A TCYCLES top-up is a single call with nothing to settle, so it has no row.

**Activity.** TCYCLES Activity shows a top-up as **Top up**, with its canister under **Canister**, in the list and in the details: not under **To**, since the TCYCLES do not go to the canister, as an approval shows its spender under **For**. The ledger records the canister in the burn's memo, so this covers top-ups made outside OISY too. The refund of a failed top-up shows as **Top-up refund**, and every other burn on the cycles ledger stays **Burn**.

ICP Activity shows an outgoing ICP transfer that carries the CMC's top-up memo, `TPUP`, as the legacy memo or as the 8-byte ICRC-1 memo, as **Top up** too, in the list and in the details. Such a transfer pays ICP to the CMC, which turns it into cycles for a canister. The ICP ledger records only a hash of the CMC's deposit account for that canister, so OISY names the canister only when one of the user's contacts holds a canister ID whose deposit account it is, under **Canister** as for TCYCLES; otherwise the row reads **Canister unknown** and the details **Canister: unknown**. The deposit account itself, its explorer link and Save address never show: ICP sent there without the memo is no top-up. The label rests on the memo alone, so it also covers top-ups made outside OISY. The refund of a failed one is an ordinary incoming transfer without a memo, and stays one.

Activity's **Type** filter has a **Top up** entry that holds both kinds of top-up, which come under neither **Send** nor **Burn**.

What this deliberately does not do: show a canister's cycle balance (only its controllers can read it), save or name canisters outside Contacts, name the canister of an ICP top-up in Activity other than through a contact, or list it in Recently topped up, read Recently topped up from active transactions, offer Top up on the ICP page or pay with any token other than ICP and TCYCLES, create canisters, top up from a subaccount or for another account through an ICRC-2 approval, ask to confirm a first top-up to a canister the way the send flow confirms a first-time destination, finish a stranded ICP top-up without a user session, or carry an amount in analytics.

## Swap

### Chain Fusion as a swap provider

Turning ETH into ckETH, a twinned ERC-20 into its ckERC-20 counterpart, or BTC into ckBTC is offered inside the Swap modal as an ordinary provider named **Chain Fusion**, competing on rate with ICPSwap, KongSwap, Velora, NEAR Intents and 1Sec. Selecting ETH as the pay token puts ckETH among the receive options; selecting ckETH puts ETH among them, and the same holds for every ck twin whose native side is on **Ethereum mainnet** — the only network where the ck helper contracts are deployed. USDC on Base or Arbitrum therefore gets no Chain Fusion offer, because a ckUSDC deposit made there could never be minted.

**Bitcoin joins the swap universe through this provider, and in production only through it.** Before Chain Fusion, a user holding BTC opened Swap and saw no offers at all: no DEX in the list quotes a Bitcoin pair. Bitcoin now appears as a pay token with ckBTC as its sole receive option, and ckBTC offers BTC back alongside whatever the IC DEXes and 1Sec quote. In production the pairing is Bitcoin↔ICP only: Bitcoin never reaches Ethereum or Solana in the network filter, because no provider there can take it. On local and staging, NEAR Intents also serves Bitcoin (see [NEAR Intents as a Bitcoin swap provider](#near-intents-as-a-bitcoin-swap-provider-local-and-staging)).

**SOL and ckSOL convert into each other through this provider** (see [ckSOL](#cksol)). With ckSOL as the pay token, SOL on Solana mainnet is among the receive options, paid out to the user's own Solana address. The ckSOL minter takes its withdrawal fee (0.001 SOL) out of what arrives, the approval's ledger fee (500 lamports of ckSOL) is paid on top, and the minimum is the minter's minimum withdrawal amount (0.002 SOL). Both values are read from the minter for each quote.

With SOL on Solana mainnet as the pay token, ckSOL is among the receive options. The SOL goes to the user's own deposit address, which the minter derives and OISY asks for once per session. The minter mints what arrives there less its automatic deposit fee (0.002 SOL) and the deposit's share of the Solana fee of its sweep (5,000 lamports). The first deposit to the address also leaves 0.00089088 SOL of rent on it for good, so the quote deducts whatever part of that rent the address does not hold yet. These are listed one per row in the provider sheet; the Solana network fee of the transfer is paid on top, as for any SOL send. The minimum is the minter's minimum deposit amount (0.02 SOL). The minter must run the automatic deposit flow, which reports its fee: until it does, there is no offer. Only one SOL → ckSOL conversion runs at a time, because the minter takes one deposit per account at a time: while one is in flight there is no offer, and the form says a conversion is already in progress. On confirm, OISY first registers the deposit address with the minter (`watch_deposit_address`). It sends no SOL unless the minter watches the quoted address with a minimum and a fee no worse than quoted; otherwise the review says why. Nor while the deposit address already holds the minimum, for example SOL sent to it by hand: a scan could sweep that balance alone before the transfer lands. The registration then has the minter convert that balance first, and the form says a conversion is already in progress. From that registration on, the minter scans the address by itself for about 24 hours, so the ckSOL arrives even if OISY is closed.

The offer carries no slippage: a ck conversion is deterministic, so the rate is 1:1 apart from fees, and the form's fee section itemizes those fees one row at a time rather than as a single sum — the provider sheet carries no fees, only the provider's identity and the minimum amount the minter imposes. Two cases are worth calling out:

- A **ckERC-20 withdrawal** is the one case that charges in a _third token_ — the minter's Ethereum gas is paid in ckETH — so the fee list names it separately and the form blocks Review when the user's ckETH balance cannot cover it.
- A **BTC deposit**'s fee depends on the user's own coins, since the Bitcoin network fee falls out of which UTXOs a deposit of that size has to spend. When those coins cannot fund the deposit — the balance is short, the confirmations are not in yet, or another send has already reserved the inputs — no offer appears at all, and the form explains which of those it is rather than quoting a fee the send would then refuse. A deposit is also held to the same minimum amount as a plain Bitcoin send, below which the output would be un-relayable dust.

The quoted receive amount is what the minter actually credits, which is **not** always what the Convert flow shows. Four directions are not 1:1: a **BTC deposit** loses the minter's KYT fee (Convert quotes it 1:1 and is wrong — a 1 000-satoshi deposit mints 900), a **ckBTC withdrawal** loses the Bitcoin network and minter fees, a **ckSOL withdrawal** loses the minter's withdrawal fee, and a **SOL deposit** loses the minter's automatic deposit fee, its share of the sweep fee and, the first time, the deposit address rent. Everything else is 1:1, with its fees charged on top. Either way the fee breakdown lists every component that costs something, and its total is the user's whole cost of the conversion — the part paid out of balance plus the part withheld from what lands.

The pre-existing **Convert** flow is unchanged and still reachable from a token's own page. Both paths coexist; the two mechanisms are identical, only the entry point, the presentation and — for a BTC deposit — the honesty of the quoted amount differ.

### NEAR Intents as a Bitcoin swap provider (local and staging)

Behind `NEAR_INTENTS_BTC_SWAP_ENABLED` (`src/frontend/src/env/rest/near-intents.env.ts`, on for local and staging builds, off in production), NEAR Intents also serves Bitcoin. Native BTC then appears as a pay token toward the NEAR Intents destination chains (Ethereum, Arbitrum, Base, BSC, Polygon and Solana mainnets), competing with the Chain Fusion ckBTC offer, and EVM and Solana tokens quote toward BTC, with the payout going to the user's own BTC address. A destination whose address the user does not hold yet is simply not quoted, so a quote can never pay out to a wrong-chain address.

Funds cannot move before the user has acknowledged the NEAR Intents terms of service, exactly as in the EVM and Solana wizards. A BTC-source swap broadcasts the deposit transaction and becomes an **active user transaction at the moment of broadcast**, not when the flow finishes: a BTC broadcast is irreversible, so the swap is tracked even if a later step throws, and the global poller drives it to success or failure across modal close, refresh and logout, identically to the EVM and Solana NEAR Intents swaps. The spent UTXOs stay reserved while the deposit is pending, so a concurrent send cannot double-spend them.

What this deliberately does not do: no BTC testnet or regtest support (mainnet only, like the rest of NEAR Intents), and no production enablement. With the flag off, production behavior is byte-for-byte the previous sections.

### NEAR Intents as an XRP swap provider (local and staging)

Behind `NEAR_INTENTS_XRP_SWAP_ENABLED` (`src/frontend/src/env/rest/near-intents.env.ts`, on for local and staging builds, off in production), NEAR Intents serves native XRP, and it is XRP's only swap provider. The XRP token page then offers Swap. Native XRP appears as a pay token toward every NEAR Intents destination chain — Ethereum, Arbitrum, Base, BSC, Polygon, Robinhood Chain and Solana mainnets, and Bitcoin while NEAR Intents also serves Bitcoin — and tokens on those chains quote toward XRP. The payout goes to the user's own XRP address, including one that was never funded: 1Click keeps a payout toward XRP at 1 XRP or more, which covers the base reserve that creates the account. A pair toward XRP is not quoted while the XRP address has not loaded.

Funds cannot move before the user has acknowledged the NEAR Intents terms of service. The form holds back the [account reserve](#account-reserve) and the network fee: Max leaves both, and an amount that would not leave them is refused before anything is signed. The deposit is a plain XRP payment to the address 1Click quoted, with the fee the user reviewed and no destination tag. An offer that comes with a deposit memo is left out, so the pair shows as not offered: nothing documents how such a memo has to travel with an XRP payment. Each offer left out sends a `swap_offer` event with `result_error_type: deposit_memo` at `event_severity: error`, and the same check runs again right before the deposit is signed.

**A swap is one transaction, so it shows as one entry.** The deposit creates no XRP send record of its own. The swap's active user transaction is created after the deposit is signed and before it is submitted — the moment an XRP send creates its record — and it carries what the ledger needs to resolve the deposit. It stays **pending** until the deposit resolves on the ledger. A deposit that validates with success moves the swap to **executing**, from where 1Click decides success or failure; a deposit that fails on the ledger or expires fails the swap, with the same message an XRP send would give. 1Click's own status never moves a swap whose deposit has not resolved.

**While its deposit is pending, a swap holds the address** exactly as an unresolved XRP send does ([One unresolved payment per address](#one-unresolved-payment-per-address)): an XRP send or another swap from that address is refused until the deposit resolves, and a swap is refused while a send from that address is unresolved. The server-side refusal covers both, so a second tab is refused too. Once the swap is executing, XRP sends from the address go through while the swap still runs.

What this deliberately does not do: no XRPL testnet, no issued currencies (native XRP only, the only asset 1Click lists on the XRP Ledger), no Chain Fusion route, and no production enablement. With the flag off, swaps and XRP sends behave exactly as the previous sections describe.

### NEAR Intents deposits that never arrive

A NEAR Intents swap from any chain fails on its own once its deposit can no longer arrive. 1Click keeps reporting a deposit address that never received anything as waiting for its deposit, indefinitely, so a deposit that never reached it (an EVM transaction the network accepted and later dropped, for example) would otherwise leave the swap in progress forever, with no way for the user to dismiss it. When 1Click still reports no deposit, or only the deposit transaction's hash that OISY passed to it, after the deadline of the quote it signed, the moment the deposit address becomes inactive (about three days after the swap), the swap fails with a message saying that no deposit arrived before the quote expired and nothing was swapped. The deadline counts only when the quote 1Click returns with the status is the one for the swap's deposit address and its signature verifies.

### NEAR Intents deposits replaced or dropped on an EVM network

A NEAR Intents swap from an EVM network records its deposit transaction (hash, nonce and network) when the deposit is sent. Until 1Click processes the deposit, the swap is also followed on that network, the same way LI.FI and Velora swaps are: when another transaction has taken the deposit's nonce on two polls in a row, the deposit can never arrive, and the swap fails with the message that the transaction was replaced or dropped. A deposit that reverted fails the swap with the generic failure message. A deposit that is only slow to confirm stays in progress, and once 1Click processes the deposit, 1Click alone decides. A deposit hash OISY has passed to 1Click does not count as a deposit that arrived. A dropped deposit whose nonce no later transaction takes reads as still in flight on the network, so this does not settle it; the [quote deadline](#near-intents-deposits-that-never-arrive) does. Swaps sent before this was added carry no deposit transaction and are followed through 1Click only.

### Offers follow the max slippage

Changing the max slippage asks the providers for new offers, the same way changing the amount does: the receive amount shows as loading and Review stays disabled until the offers for the new setting arrive. A provider can bind its offer to the slippage it was asked with, so an offer counts only for that slippage.

NEAR Intents does: 1Click signs a minimum receive amount derived from the slippage into its quote, and the deposit settles against it. Its expected minimum, on the form and on Review, is that signed figure; only a quote without one shows the slippage applied to the quoted amount. The slippage goes to 1Click in whole basis points, rounded down, so a quote never allows more than the setting. Right before the deposit, next to the signature and expiry checks, OISY checks that the quote was requested with the max slippage Review showed; a quote for another one stops before anything is sent, with a message that no funds were sent.

### 1Sec restricted to the unwrapping direction

1Sec (OneSec) bridges tokens between ICP and Ethereum, Base and Arbitrum. OISY offers only the way back out of a bridged position, never the way in: a user who already holds a bridged balance keeps a working exit, and nobody acquires a new one through OISY.

Which leg that is depends on the token, because 1Sec wraps in both directions. Its config records the chain each token is native to, and OISY offers only the leg that returns a token to that chain:

- **ICP-native tokens** — ICP, BOB, GLDT, ckBTC — are wrapped as ERC-20s on the EVM chains. Only **EVM → ICP** is offered, so selecting native ICP (or ICRC BOB / GLDT) as the pay token no longer lists any Ethereum, Base or Arbitrum receive option.
- **EVM-native tokens** — USDC, USDT, cbBTC — are wrapped as ICRC ledgers on ICP. Only **ICP → EVM** is offered, so selecting native USDC on Ethereum no longer lists the 1Sec-bridged USDC on ICP as a receive option.

The rule is enforced once, on the directed pair, so the destination **network** filter narrows with it: a pay token with no reachable 1Sec destination drops the networks it could only have reached through 1Sec, rather than offering a network whose token list is then empty.

Only 1Sec is affected. Chain Fusion still converts ck twins both ways (ckUSDC stays reachable from Ethereum USDC), the IC DEXes still quote ICP-side pairs, and Velora still quotes EVM-side pairs — no token loses a non-1Sec route.

Three tokens in 1Sec's config have no practical effect in OISY: **CHAT** is bridged by 1Sec's canister but is absent from the `onesec-bridge` package's token config, so OISY has never routed it in either direction; and **ckBTC**'s wrapped ERC-20 and **cbBTC**'s wrapped ICRC ledger are not OISY tokens, so the surviving leg of each has no pay token to start from.

What this deliberately does not do: it does not hide, disable or remove a token, and it does not change which tokens 1Sec accepts as a pay token — only which destinations it offers for them. In particular the wrapped ERC-20 of ICP stays a curated, [suggested](#curated-tokens-vs-metadata-only-tokens) token on all three EVM chains, precisely so that a holder's balance stays visible: it was never in most users' custom-token list, so dropping it from the curated set would hide the very balance they need to swap back.

The restriction is a code-level kill switch — `ONESEC_UNWRAP_ONLY` in `src/frontend/src/env/rest/onesec.env.ts`, in the same style as the price-provider flags. Setting it to `false` restores both directions unchanged.

### Cross-session settlement

Every ck conversion outlives the modal. Once the user's funds have left their wallet the conversion becomes an **active user transaction**: a backend-persisted row that keeps settling with the modal closed, survives a tab close, a refresh and a logout, and resumes polling on next login from what it stored rather than from anything held in memory. This is a capability the Convert flow has never had — there, a conversion's progress dies with the modal.

How settlement is observed differs by direction, because the minters answer different questions:

- A **withdrawal** (ckETH → ETH, ckERC-20 → ERC-20, ckBTC → BTC, ckSOL → SOL) is exact. The minter is asked about the withdrawal directly, keyed on the ledger burn index it returned. Note that a freshly submitted withdrawal is unknown to its minter until it indexes the request, which is treated as "still in flight" and never as a failure — a terminal verdict cannot be taken back. A withdrawal the minter reimburses is reported as failed, as soon as that is decided rather than when the refund lands. A ckSOL withdrawal whose Solana transaction fails is reported as failed too; the ckSOL minter does not refund it.
- An **Ethereum mint** (ETH → ckETH, ERC-20 → ckERC-20) has no per-deposit status endpoint, so it is followed the same way the Convert flow's pending "virtual" transaction is: the deposit counts as in flight for as long as the minter has not yet scanned past the Ethereum block it landed in, and the helper contract's deposit log is what confirms, once the minter has, that there was a deposit to mint at all. A transaction that reverted, or that mined without producing a deposit log for this user, is reported as failed rather than quietly counted as a success.
- A **Bitcoin deposit** (BTC → ckBTC) is the one conversion the app has to _finish_, not merely watch: the ckBTC minter credits nothing until someone asks it to look at the deposit address, so a deposit whose tab was closed before its confirmations landed would otherwise sit there indefinitely. The row therefore asks the minter to mint once the deposit has enough confirmations — sparingly, since OISY already does this for every enabled ckBTC wallet, and the request is harmless to repeat — and takes the minter's own answer as the verdict: minted, or rejected because the Bitcoin checker flagged the coins or they were too small to cover the check fee. The one exception is a deposit the Bitcoin network still does not know an hour on, which fails without the minter (see "Sending through the backend"). A deposit that is confirmed but not yet minted, and any failure to reach the minter, leave the conversion in flight so the next attempt retries.
- A **Solana deposit** (SOL → ckSOL) needs nothing from OISY to be minted: the minter watches the deposit address since OISY registered it. The row only follows: about once a minute it asks the minter (`watch_deposit_address`) about the account's latest deposit, takes only a deposit newer than the latest one at the time of the transfer, and only once the transfer is finalized on chain, and then follows that deposit's status until it is minted. A succeeded row shows the minted amount, which can exceed the amount sent when the address already held SOL. A sweep that fails or expires keeps the row in flight: the SOL stays on the address and the minter detects it again as a new deposit. A sweep that fails on chain still takes its fee from the address, though, which can leave it below the minimum; once the minter then names no new deposit, the row fails, saying that the SOL is converted with the next conversion, which the failed row no longer holds up. A finalized transfer the minter never takes, under a minimum raised before its scan for instance, fails the same way once the address holds less than the minimum. A mint that leaves the minimum deposit amount on the address keeps the row in flight too: OISY registers the address again, and the row follows the deposit that sweeps the rest, even after a reload. If the minter names no such deposit and the address no longer holds the minimum, the row closes on that mint. A deposit the minter quarantines is reported as failed: the minter holds the SOL until an upgrade resolves it.

When a row reaches a terminal state it refreshes the wallet and reports into the **swap** analytics funnel — not the convert one — exactly once, including when it finalizes across a page refresh.

**Finished rows make room for new ones.** A user holds at most 100 active user transactions, across every flow that writes them, and a finished row (succeeded or failed) keeps its place until the user dismisses it. When a new row would go over the limit, the finished row updated longest ago is removed to make room, so a user who never dismisses anything is not locked out of the flows that need a row. A row still in progress is never removed; only when all 100 are in progress is a new one refused. Finished rows do not expire on their own: below the limit they stay until dismissed.

**Seen entries stay seen on every device.** When the user closes the notification list, every entry it showed counts as seen for the user, not only for that browser. Another browser or device shows an entry as unread only once it has changed since.

---

## Trade (OISY Trade)

### Price warnings on a limit order

A limit order is priced against two independent references: **current value** — the cross of the two legs' USD prices from the wallet's own price feed — and the venue's **order book** (best bid / best ask). The price section warns whenever those two together say the order is likely to cost the user value, and the wording says which of the situations they are in.

A price that **crosses the book** (a sell at or below the best bid, a buy at or above the best ask) fills almost immediately, and the form says exactly that. A price that does **not** cross rests — but if it sits more than **1% on the wrong side of current value** (a sell below it, a buy above it), it is the price the market reaches first, and it would fill at a value the feed already calls worse than the tokens are worth. That case carries its own warning ("This price is below current value. Your order rests for now, but it may fill very soon, at a loss versus current value."), amber while the give-up is under 5% and red at or beyond it, and the value-difference figure beside the price is coloured with it rather than staying neutral. Inside the 1% band nothing is said and the figure stays neutral: the feed and the book drift against each other continuously, so a sub-1% gap carries no signal. A resting price on the _favourable_ side of current value is never warned about, however far out it sits.

The price field's own label follows the same line, but turns on the **sign alone** rather than the 1% point: "When 1 ICP reaches" / "drops to" describes a price the market has yet to hit, so it holds only while the price is still ahead of current value. A crossing price and a resting price past current value by any amount both read as the immediate sale or purchase they effectively are ("Sell now, while 1 ICP ≥"), because a resting order priced past current value is what the bots monitoring the venue take first. A price a hair past current value therefore relabels without being warned about.

The review step repeats the distinction. At or beyond a **5% give-up — crossing or resting** — "Place order" stays disabled until the user ticks a confirmation checkbox. Each case gets its own one-line acknowledgement: the crossing one an immediate fill at a price worse than market, the resting one that the order may fill very soon at such a price. The side-specific warning itself stays on the form. In between — past 1% but under 5% — the form warns and the review does not block. The boundary is inclusive on both surfaces, so an exact 5% give-up is red and does require the confirmation.

A **fill-or-kill** order is the exception to all of this: it can only execute by crossing, so a FOK price that cannot cross is a blocking error ("it would be canceled") that disables Review and takes precedence over both warnings above.

---

## Lend and borrow (Liquidium)

### SOL (staging)

On staging builds, Liquidium's SOL pool is offered on both of its rails: native SOL from and to the user's Solana address, and ckSOL from and to their Internet Computer account, like the other ck assets. Its markets show as SOL and ckSOL, native first, last in the Markets list. A picker lists native SOL only with the Solana network enabled, and ckSOL only with ckSOL enabled. Local builds have no ckSOL and offer no SOL; beta and production don't offer it yet.

A native SOL supply or repayment sends the amount plus Liquidium's fee from the user's Solana address, and the Solana network fee is paid on top; the balance must cover all three. Liquidium credits nothing below its quoted minimum transfer (0.02 SOL today), so the supply form shows that minimum net of the fee as "Minimum supply" (about 0.0181 SOL) and blocks less. A native repayment below it is blocked too, and the form says to repay with ckSOL. A transfer Solana refused, or one whose transaction expired before it was sent, goes back to the review with a translated message; one that may have left closes with the unknown-outcome message. A native SOL supply or repayment whose transaction failed, or expired on the finalized chain without landing, fails and stops counting against the repay maximum.

A native SOL borrow or withdrawal pays out through the ckSOL minter, which pays out nothing below its minimum withdrawal plus two ckSOL ledger fees (0.002001 SOL today). Both forms show that minimum, as "Minimum borrow" and "Minimum withdrawal", and block less. The minter's withdrawal fee is not shown.

On every build, a SOL position shows with the SOL token and its amount, whichever rail funded it, including one made on Liquidium's own app. Outside staging it can't be acted on from OISY.

Liquidium quotes SOL's provider fee per account, so picking SOL to supply creates the user's Liquidium profile first when there is none, then quotes. The other assets still create the profile when the supply is submitted. A fee quoted for a token picked before never replaces the fee of the one picked now.

A borrow or withdrawal goes only to the user's own address on the chain it pays out on: BTC, Ethereum, Solana or the Internet Computer. Any other chain has no address, so the form can't be submitted rather than paying out to an address of another chain.

Liquidium refuses a withdrawal below its minimum for the asset, even of everything supplied: 5000 sats of BTC, 0.005 ETH, 1 USDC or USDT, and 0.001 SOL today. The withdraw form shows that minimum as "Minimum withdrawal" and blocks less, as the borrow form does with Liquidium's minimum borrow, so a supply smaller than the minimum can't be withdrawn from OISY. Where the rail asks for more, as native SOL's does, both forms show and enforce the rail's minimum instead. ICP has no minimum, and its form shows none.

## Buy (OnRamper)

Users can buy crypto with fiat through an embedded OnRamper widget. OnRamper requires the destination wallet addresses in the widget URL to be HMAC-signed so they cannot be tampered with in transit; OISY holds the signing secret in the backend canister (it never reaches the browser) and the frontend asks the backend to sign the URL before loading the widget.

The widget offers the user's enabled tokens. When the user has filtered the wallet by a network, it offers only that network's tokens, on the Buy and the Sell tab. A network with no token that OnRamper sells (e.g. XRP) still opens the widget with all enabled tokens.

OISY names the tokens to OnRamper by OnRamper's own ids, which it takes from OnRamper's lists of the tokens it buys and the tokens it sells. The match is by network and contract address (the mint on Solana), never by symbol or name, so imported tokens are offered too. A curated token can also carry an id kept by hand, but that id is only the fallback: for a token the list has no single entry for, and while the list is missing. Native coins always use their hand-kept id, since OISY holds them without an address. ICRC tokens are not looked up: OnRamper lists none. An address that OnRamper lists under two ids gets neither from the list, so the widget never offers a different token than the one the user holds. Each tab uses its own list, so a token that OnRamper only buys is offered on the Buy tab only, unless it has a hand-kept id. A tab opens on the open token, or on the asset of an open vault, when that token has an id there; otherwise OnRamper picks.

The lists load while the backend signs the widget URL, so opening is not slower. A list still loading when the URL is signed gets one more second. After that, or when it fails, its tab offers only the tokens with a hand-kept id. Each list is fetched once per page load and kept in memory only. The lists hold OnRamper's data, nothing about the user, and OnRamper receives only the two list requests, never the user's tokens.

The frontend supplies the wallet addresses it derived, but the backend signs them only after **re-deriving each one from the authenticated caller's principal and confirming it matches** — and it signs its own derived value, not the supplied string. So a caller can only ever obtain a signature over addresses they provably own (a signed OISY widget URL can only route a purchase to the signed-in user), and a frontend/backend derivation discrepancy fails the request loudly rather than signing an address the user may not control. If a supplied address does not match, cannot be derived, or the signing secret is not configured, the widget is shown as unavailable rather than loaded with an unverified URL.
