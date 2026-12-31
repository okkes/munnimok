# How munni categorizes a transaction today

Part of the [transaction intelligence assessment](README.md). A map of the code as it stood at `a6c5cac31` (30 Dec 2026), made before anything was changed.

Everything below is **read, not run**: no tests, builds or app, unless a line says otherwise. Paths are relative to the repository; `web/` = `apps/web/src/`, `api/` = `server/src/Munni.Api/`, `conn/` = `server/src/connectors/`. Line numbers are those of that commit.

## Summary

**Ten facts the assessment needs**

1. **Category order on the device:** what the row already holds → the person's history in this space → their history in other spaces → bundled keywords → nothing (Uncategorized). A matched own account, loan, recurring cost or receipt can then replace or refine it. "Similarity" is an exact match on a normalized merchant key; there is no fuzzy matching.
2. **munni already APPLIES its guess.** It is written into the row when it lands, with `needsReview` still 1 and an `autoFill` mark (#565, #767). It counts in budgets before any Confirm. There is no separate stored field for "suggested category".
3. **For bank-fetched rows the server's keyword guess outranks the person's own history.** The server writes `catId` without an `autoFill` mark, and the device treats an existing `catId` as the row's own (`initDraft`; the test "a category the row already wears outranks the prediction" pins that half). Read in code by two readers; not watched in the running app (§1.3).
4. **Keywords are 77 Dutch rules / 617 words** plus one Dutch extra rule. The EN and TR rules that exist are never active after boot. The ticket's examples are partly in there already: Amazon, Temu → Shopping › Other; MediaMarkt → Electronic; Zalando → Clothing; IKEA → Home Goods. Action → Home Goods (the ticket wants Other).
5. **Predefined categories are global, stable ids in code**, referenced and never copied. A person cannot rename, move or delete one, only hide a main per space. All 14 everyday mains have an Other.
6. **A main category cannot be picked for a transaction**; only subs are offered. The ticket's "fall back to the main itself" has no equivalent in the UI.
7. **The receipt approach is what the ticket thinks it is**, and stricter: Claude answers per receipt line from a server-owned English list of predefined keys, schema-bound, with "Other" and "no match" as separate answers, plus a shared product → category memory holding nothing personal.
8. **No bank transaction description is sent to a model today.** The only runtime AI is the receipt reader.
9. **"Offline" is an identity, not a switch.** Going offline deletes the server account's data. The zero-network rule is enforced at `apiFetch`, but not every `fetch` goes through it: the phone shells' `version.json` check has no identity gate, and Firebase starts natively whoever is signed in (§6).
10. **Bank metadata is thin:** counterparty name, IBAN, description. No MCC anywhere. The connector's transaction `kind` (card, transfer, direct debit…) is dropped at ingest.

**Ticket assumptions the code or earlier decisions contradict**

- *AI for categorizing transactions* contradicts the owner's decision in #674: the Claude API reads receipts and nothing else. Needs an explicit reversal.
- *"Store category suggestions separately from user-confirmed allocations"* contradicts #565/#767, where the owner asked for guesses to be really applied to the transaction.
- *"Mapping a recommendation to the space's category", "categories a user has removed", renaming/moving predefined ones*: mostly moot, because spaces reference the same ids and cannot remove them.
- *Switching to offline mode with a pending online request*: there is no such toggle for a signed-in person.
- *Manually maintained keywords "historically"*: they are still the only cold-start mechanism, and an operator can publish more, but published ones reach only file imports (§1.2).

---

## 1. Where a category comes from

### 1.1 Order on the device
The pass is `suggestRow` (`web/application/reviewPass.ts:265`), for every row waiting in the review or reserved by the bank (`:83`).

| Step | Where | Input | Stored where |
|---|---|---|---|
| 0. The row's own `catId`, unless munni's own untouched fill | `web/domain/reviewDraft.ts:32,41`; `reviewPass.ts:241` | row | synced row/overlay |
| 1. Own-space history | `web/domain/predictCategory.ts:80`; `web/domain/merchantMemory.ts:143` | merchant key, sign, amount, ledger kind | rebuilt from rows each pass, never stored or synced |
| 2. Other spaces' history (predefined categories only) | `predictCategory.ts:81`; `web/application/prediction.ts:47-50` | same | same |
| 3. Keywords | `predictCategory.ts:106-113` | merchant + rename + description | bundled code |
| 4. Counterparty: IBAN names an own account, or PayPal funding | `reviewPass.ts:86`; `web/domain/reviewSuggest.ts` (`applyOwnCounterDefault`) | IBAN, accounts | synced rows |
| 5. Transfer guess without a named account stands down to Uncategorized (#228) | `reviewSuggest.ts` (`resolveTransferPrediction`) | text | – |
| 6. Loan by plan, taught merchant key or bank text | `reviewSuggest.ts` (`suggestLoanCounter`) | amount, key | account row |
| 7. Matching recurring cost: its category replaces the guess | `reviewPass.ts:234,290-295` | key + amount | synced `recurring` |
| 8. Receipt lines file the payment | `reviewPass.ts:296-301` | receipt | synced receipt/link |

There are **no explicit user rules** ("always file X as Y"). Recurring costs and a loan's taught merchant key are the nearest thing.

**History.** Only rows with `needsReview` 0 and a real category teach; Uncategorized, Reimbursed and munni's own fill on a reserved charge do not (`merchantMemory.ts:79`). Votes decay with a 180-day half-life (`:10`), are split by money direction and ledger kind, and an amount within 10 % or 50 cents goes first (`:115,143`). One filing is enough. A percentage spread is predicted only when most filings were spreads; an event needs about two recent votes (`:127`).

**Keywords.** Longest keyword wins; over 3 characters matches as a substring, 3 or fewer as a whole word (`predictCategory.ts:38-42`). By reading, a word such as `action` therefore also matches inside "transaction".

### 1.2 Limits of the keyword data
- `setPredictionCountry` maps NL and BE to Dutch and everything else falls back to Dutch (`predictCategory.ts:11-20`); it runs at boot (`web/app/data.tsx:553`). The EN/TR `activities` rules (`web/domain/keyword-extras.ts`) are therefore never used.
- Operator-published keywords (admin → Catalog) are passed only by the file import (`web/features/accounts/importCamt.ts:170,392`). The review pass passes none (`reviewPass.ts:269`), and the server uses its embedded file only (`api/Accounts/KeywordPredictor.cs:23`).
- A published keyword for an operator-**added** category cannot match: the lookup uses the bundled ids (`predictCategory.ts:26,33-34`, called without a catalogue at `:106`).
- The server's copy has the 77 Dutch rules but not the hand-written extras.

### 1.3 When it runs, and apply or suggest
- **Bank fetch (server):** `OverlayOp` runs the keyword predictor and writes `catId`, `needsReview: 1` into each attached space's overlay at the *floor* clock, so any person's write wins (`api/Connectors/ConnectorIngest.cs:749-763`). No match writes `uncategorized`. Reserved rows get no overlay (`:686-690`).
- **File import (device):** history, then published + bundled keywords; `needsReview: 1` always (`importCamt.ts:159-178`).
- **Background pass (device):** on any change of inputs, debounced 250 ms (`web/application/reviewSuggestions.ts:98`), and in the service worker after a push (`web/sync/swFill.ts`). It stores a device-only map in `meta` (`reviewPass.ts:72`) and `autoFillSpace` **writes** the result into the row (`web/application/autoFill.ts:143`).
- **Transaction form:** no prediction call found in `TxFormSheet.tsx` / `txFormSave.ts`.
- **Bulk edit:** copies the chosen category to rows with the same merchant key and sign (`web/features/transactions/similarRows.ts:12,34`).

**Server keyword versus history.** The overlay has no `autoFill` field, `initDraft` takes an existing `catId` before the prediction, and `reviewSuggest.test.ts` pins "a category the row already wears outranks the prediction". So for a fetched row with a server keyword hit, steps 1–3 should not change the category. Nothing found compares the stamp with the server's floor. The card's reason text could then name history while the category is the server's.

### 1.4 Confidence, alternatives, why
- **Confidence:** none. A `source` (`history`, `history-amount`, `keyword`) and an `evidence` count exist (`predictCategory.ts:47-50`), device-only.
- **Alternatives:** none kept.
- **Why:** one line on the card: "Based on {n} earlier confirmations", "Same amount as before", "Suggested by rules" (`web/features/review/ReviewScreen.tsx:116`; `web/i18n/en.ts:2150-2152`).
- **Suggested vs confirmed in stored data:** `needsReview` 1/0, and `autoFill` = which parts munni wrote plus a hash of the row right after (`web/domain/autoFill.ts:62-65`; `web/db/types.ts`, `TxMetaRow.autoFill`). No source is stored on the row.
- **Nothing matches:** Uncategorized, stays in the review.

## 2. Predefined categories

- **Defined** in `web/domain/categories.ts:22`: 159 rows, 23 mains, two levels. Names are i18n keys in EN/NL/TR; icons are MDI names; keywords live apart. "Built-ins are a static catalog, not synced rows".
- **Ids** are global strings, the same for everyone, some older than their name: `groceries` is now Groceries › Other, `consumption` is Eating out (`:59-62,80-82`).
- **Per space:** nothing is copied. `buildCatalog` merges the bundled list, the operator's published document and the space's own custom rows (`web/domain/catalog.ts:87,96`).
- **Custom categories** are synced `category` rows of one space. A custom sub can hang under a predefined main (`parentId`), except locked mains. There is **no link** from a custom category to a predefined equivalent.
- **What a person can do to a predefined one:** hide a *main* in a space, nothing else (`web/features/categories/ManageCategoriesScreen.tsx:125,137,501,655`). Hiding filters pickers only; no check for hidden mains was found in the prediction path, so munni can still suggest one.
- **Deleting a custom one** detaches its rows to Uncategorized and back to review, in one set (`web/features/categories/categoryOps.ts:299`). It does not come back by itself, except that the merge rule lets a *later edit* from another device revive a tombstone (`web/sync/merge.ts:3-6`).
- **Operator document:** can rename, re-icon, hide, add or tombstone predefined categories for a whole environment without an app release (`web/domain/catalogDoc.ts:46,81`). Tombstoned ids detach their rows once per document version (`web/application/catalogMaintenance.ts:12`). Offline profiles use the version baked in at build time (`web/sync/catalogSync.ts:27`; `apps/web/scripts/bake-catalog.mjs`); the committed default is null.
- **Other:** `isOtherSub` = an explicit `isOther` flag (custom mains' Other; Groceries' `groceries`) **or** a non-custom id ending in `Other` (`catalog.ts:83`). Not name-based. All 14 non-locked visible mains have one; the seven locked mains (`categories.ts:212`) have none. A custom main always gets an Other (`categoryOps.ts:316`).
- **Filing on a main itself:** the picker lists only `childrenOf` and shows mains as headings (`web/features/categories/CategoryPicker.tsx:97,199-212`). The stored field is a plain string, so the data would hold it.
- **Versioned?** The operator document has a `version`; the bundled list has none. The reader's list has a content hash (§3). Merged ids are moved by a coded fold on both sides (`web/domain/categoryMoves.ts:14`; `api/Sync/CategoryMoves.cs`).

## 3. Receipts

**Reader.** `ClaudeReceiptReader` (`api/Shopping/ClaudeReceiptReader.cs`), Anthropic SDK, Messages API, default model `claude-opus-5-6` (`:14`), low effort, JSON-schema output (`:154-163`), fallback models inside the call. It exists only when `ReceiptAi:ApiKey` is set (`api/Program.cs:122`). The admin console sets model, prices and limits (default 20 reads per person per day, 1000 per month: `api/Shopping/ReceiptReadEndpoints.cs:48-49`).

**What is sent**
- *Photo:* the pictures (at most 6) and the rules.
- *Lines of a stored receipt* (`POST /receipts/lines`): merchant, date and time, currency, total, whether the lines add up, every line with kind, name, quantity, prices and discount, and earlier answers as context (`ClaudeReceiptReader.cs:197-216`). No person, space, custom category or product id.

**Vocabulary.** `reader-categories.json`: the everyday expense mains with their subs, English names, a short "about" where subs overlap, `other: true` on each Other. The operator's document is laid over it (`api/Shopping/ReaderCatalog.cs:72`). The schema's category field is an enum of these keys, so another key cannot be named. `Version` hashes entries and rules (`:108`).

**Rules given to the model** (`ClaudeReceiptReader.cs:30-43`): most specific sub that fits; else that main's Other; `no_matching_category` only when no main fits; `not_applicable` for deposits, discounts and fees; the merchant is context, never a limit.

**After the answer.** The server validates every line (`api/Shopping/ReceiptReading.cs:241,261`); a missing, double or invalid answer is `failed`, never "none fits". The device stores it on the receipt as `lineCats` (state, key, list version, tries), one answer for every space (`web/application/receiptCategorise.ts:157`).

**Mapping onto a space.** There is hardly any: the key *is* the space's category id. `suggestedCat` takes a correction a person of the space made for that shop and item name, else the reader's key if the space's catalogue knows it (`web/domain/receiptCats.ts:376`). Corrections are synced `linePreference` rows per space (`web/domain/linePreferences.ts`).

**Lines → payment.** An unsplit expense without its own spread, counterparty or parts, whose amount equals the receipt's total, is filed as a category spread (`cats`), not as a transaction split (`receiptCats.ts:462-508`). Money no line claims stays with the payment's own category; without one the automatic filing stands down (`:466-473`). When a person applies lines by hand, the rest goes to the Other of the one main all lines share, else Uncategorized (`leftoverCat`, `:308`).

**Caches**
- `ReceiptReadOutcomes`: a paid read's reply per person and read id, kept 30 days, so a lost answer is not paid twice. **Not** a category cache (`api/Shopping/ReceiptReadOutcomes.cs:7-26`). `PhotoReads` does the same for photos, for about a day.
- `ProductCategoryCache` **is** the shared knowledge: shop + shop's product id + a hash of the name → key, outcome, list version, model (`api/Shopping/ProductCategoryCache.cs:12-24`). It learns only from receipts the environment itself fetched and nobody rewrote (`:149`), never from photos or from a person's corrections. Other and "none fits" answers expire when the list changes (`:118`). It answers without spending a read and without the AI consent.

**What the person can switch off:** the AI consent (asked once), auto-read of photos, auto-categorise of new shop receipts, photo clean-up (`web/features/shopping/receiptAi.ts:181-237`; per person, `receiptConsent.ts`).

**Judged against the ticket:** the principle matches (predefined keys, Other fallback, explicit no-match, versioned list, shared non-personal cache). Differences: it is per line, not per merchant; it needs a server and a key; it has no confidence, alternatives or provenance beyond model and list version; and an offline profile gets none of it.

## 4. Merchants and descriptions

- **Stored on a raw row:** `merchant`, `description`, `counterIban`, date, amount, currency, `importRef`, `pending`, `fetchedBy` (`ConnectorIngest.cs:730-743`). Without a counterparty name, `merchant` is the first 40 characters of the description (`:736`).
- **Dropped at ingest:** `kind` (`conn/Connector.Kit/Normalization/Records.cs:85-93`), `value_at` and `resulting_balance` are in the connector record but not among the fields written. For aggregator banks `kind` is always `Other` (`conn/BankConnector.Adapters/OpenBanking/OpenBankingRecords.cs`, `ToDraft`).
- **MCC or bank transaction codes:** none found in the connectors or in the CAMT parser of the web app.
- **Per adapter:** ING gives the shop name for card rows and name/IBAN for transfers, and prefers `originalMemos` for the description (`conn/BankConnector.Adapters/Ing/IngTransactions.cs`, `Counterparty`, `Description`). CAMT takes the shop before the first `>` (`Parsing/Camt053Parser.cs`, `WithShopName`). ASN was not read in detail.
- **Normalizing:** `merchantKey` (`web/domain/merchantKey.ts:121`) strips processor prefixes (`ccv, zettle, sumup, payl., ideal, paypal, bck, sepa`, `:4`), text after `>`, order codes (`:84`), dates, times, numbers, trailing Dutch cities (`:17`) and legal forms. The raw text stays untouched.
- **Alias list:** `web/domain/merchantBrands.ts` — 8 keys for the 7 shops with receipts. It already separates "amazon" from prime, web, music, video, digital, kindle. "It is a list on purpose … no model guesses."
- **Processors:** Tikkie is a keyword (money in → received reimbursement; money out → Uncategorized, `web/domain/keyword-categories.ts`, first and last rule). PayPal funding is recognised for linking (`web/domain/paypal.ts`). Mollie, Adyen and Stripe are not in the prefix list.
- **Merchant table with business data:** none. Logos: 253 bundled brand files plus a server logo proxy; neither feeds categories.
- **Fuzzy matching:** none for categories.
- **Raw vs transformation:** raw rows live once in the account's feed space; opinions live in `txMeta` per space (`web/db/joined.ts`, `joinTx`; `web/db/types.ts`, `TxMetaRow`). Offline and demo profiles keep both on one row (`importCamt.ts:333`).

## 5. AI at runtime

| Caller | Provider | Sent | Gate | Counting |
|---|---|---|---|---|
| `POST /receipts/read` | Claude via munni's server | photos | server key + the person's consent (client side) | per person/day, environment/month, tokens per model |
| `POST /receipts/lines` with `ai: true` | same | one receipt's text | same | same |

- Usage and cost: `ReaderUsage` (`ReceiptReading.cs:544`) and `ReaderPrices`/`ReaderAverages` (`api/Shopping/ReaderCosts.cs`), shown in the admin console.
- A search of web, server, admin and infra code for model providers found no other caller. A receipt matched to a payment is sent as the receipt, not as the bank text.
- Offline or demo: refused at `apiFetch`. Signed in without connection: receipt lines stay pending and are retried.
- `docs/privacy-policy-draft.md:49` still says "the names of your categories" are sent and consent is "per device"; both are out of date (#724, F3-09).

## 6. Offline

**Identities:** `user`, `demo`, `offline` (`docs/architecture.md:50-54`; `web/app/session.ts:20`). Going offline converts the account into a local profile after the server deleted its data (`web/features/auth/goOffline.ts:20-23,63`). A signed-in person without connection is still `user`.

**Choke point:** `assertNetworkAllowed` in `web/lib/api.ts:43-50`, called by `apiFetch` (`:101`). Sync uses its own `fetch` (`web/sync/backend.ts:126,137,199`); the engine is only made for users (`web/app/data.tsx:471,504`). `docs/architecture.md:92` names a `NoopSyncBackend`; no such class was found in `apps/web/src`.

| Ticket §9 line | Today | Where |
|---|---|---|
| Munni backend | held | `api.ts:43`; `/health` returns before asking, `api.ts:187` |
| External AI | held (via the backend only) | same |
| External embeddings | not applicable | none exist |
| Web searches | held for offline; the demo may open one | `web/features/transactions/TitleSearch.tsx:6-10` |
| Remote merchant lookups | held (logos via the backend); image-search sheet not traced | – |
| Model / runtime downloads | not applicable | none exist |
| CDN requests | none found; fonts and icons are bundled | `web/main.tsx:6-10` |
| Auth refresh | held: the sign-in SDK is mounted for users only | `web/features/auth/logto.tsx:41-44` |
| Telemetry, analytics, crash reports | held, at hooks and transport | `main.tsx:51-81`; `web/lib/report.ts:32` |
| Background sync | held: worker session cleared | `data.tsx:422`; `web/sync/swSync.ts:52` |
| **Automatic update checks** | **not held** | phones: `web/features/home/UpdateCard.tsx:33` fetches `version.json` with no identity check, mounted on Home (`HomeScreen.tsx:628`). Web: the service worker is registered for everyone (`web/app/pwa.ts:27`), so the browser re-checks `sw.js` |
| Connectivity checks | none found that send a request | – |
| **Other** | **not held** | `/runtime-config.js` is network-first in the worker for everyone (`web/sw.ts:22-39`) |

**Switching while a request runs:** new calls are refused, but `apiFetch` checks once at the start and nothing found cancels a call already out; `engine.stop()` aborts the event stream and timers (`web/sync/engine.ts:172`).

**Phone shells**
- iOS configures Firebase at launch whenever a real config is bundled (`apps/native/ios/App/App/AppDelegate.swift:11-14`), whoever is signed in. Android applies the google-services plugin when its config file exists (`apps/native/android/app/build.gradle:84-86`), and no auto-init switch was found in the app's own files. Whether the SDK then sends anything for an offline profile was **not observed**.
- Other plugins (SQLite, camera, filesystem, haptics, biometrics…) have no network purpose of their own; their source was not audited.

**Tests:** `web/lib/api.test.ts:28,138` and `report.test.ts:30` pin the two gates. No end-to-end test watches real network traffic of an offline profile.

## 7. Platforms and storage

- **Capacitor 8** (`apps/native/package.json`); plugins: sqlite, app, browser, camera, filesystem, haptics, keyboard, preferences, push-notifications, share, status-bar, native-biometric. Custom native: exit reasons and store guard. The web build is copied in (`webDir: ../web/dist`), so everything bundled is in the binary.
- **Storage:** Dexie/IndexedDB in browsers, SQLCipher on phones. No `navigator.storage` persist or estimate call was found, so nothing in the app measures or protects browser quota.
- **Workers:** the only Web Worker is pdf.js (`web/features/shopping/PdfView.tsx:20`). Suggestions run on the main thread in idle time.
- **Background:** service worker on push and Android's one-shot sync, 20 s pull and 25 s fill limits (`web/sync/swSync.ts:39`; `swFill.ts:20`). The shells have no service worker (`pwa.ts:26`) and no background-task plugin.
- **Assets:** everything matching `js,css,html,ico,png,svg,json,woff2,jpg` is precached, at most 4 MiB per file (`apps/web/vite.config.ts:63-68`). The local `dist` folder is 21 MB in total (guide 3.6 MB); not all of it matches the pattern. A larger model or database file would be left out of the precache, and `onnx`/`wasm`/`bin` are not in the pattern.
- **Optional downloadable packs:** none. The nearest is the operator catalogue: one JSON document with ETag refresh and a baked baseline.

## 8. Review flow

- One card per payment, prefilled, with the reason line; all rows shown, unusable ones dimmed (`docs/functionality-checklist.md:121`). The card holds its suggestion while open.
- **Confirm** writes the category, spread, parts, counterparty, recurring cost, event and `needsReview: 0` in one set (`ReviewScreen.tsx`, the write around `:450`).
- **Bulk:** later queue rows with the same key and sign; nothing is ticked until the person ticks it (`:2302-2335`).
- **Later change:** the transaction page writes the category and `needsReview: 0` and offers the same for similar rows (`web/features/transactions/TxDetailScreen.tsx:2337,2392`).
- **Learning** is per merchant key (not description or IBAN), recomputed from confirmed rows. An accepted guess and a corrected one teach equally.
- **Ambiguous merchants:** no notion of them. One Amazon filing as Electronic becomes the guess for later Amazon purchases with money going out, until heavier or same-amount history says otherwise. A receipt can override it by its lines.

## 9. Sync and integrity

- Per-field last-writer-wins with hybrid clocks, the same rule on devices and server (`web/sync/merge.ts:3-6`). `catId`, `cats`, `splits`, `needsReview` and `autoFill` are separate fields.
- **Against the server's guess:** floor clock (`ConnectorIngest.cs:749-751`). It was once a live clock and buried people's filings; `api/Sync/TxMetaOverlayRepair.cs:8` repaired that.
- **Against the device's own fill:** a fill happens only if the row is as the pass read it, inside one atomic set (`autoFill.ts:40,143`), and never on a row whose mark no longer fits (`web/domain/autoFill.ts:93`).
- **Between devices:** another device's fill stands until this device's own answer changes (`autoFill.ts:52-57`). Fills wait for a complete sync round, because an early fill once put reviewed rows back in the review (`web/application/wholeRounds.ts`; #767).
- **Remaining window:** a fill uses a normal clock, not the floor, so a fill made on a device that has not yet heard of an earlier offline Confirm could win by time. The whole-round wait narrows this; not tested here.
- **Deleted category:** detached on the deleting device (§2). An id a space does not know renders as Uncategorized (`catalog.ts:120`).

## 10. Tests, docs, history

**Tests**
- Prediction: `web/domain/predictCategory.test.ts`, `merchantMemory.test.ts`, `catalogDoc.test.ts`, `reviewSuggest.test.ts`; `web/application/prediction.test.ts`, `reviewSuggestions.test.ts`, `autoFill.test.ts`; `web/features/review/ReviewLearns.test.tsx`; server `ImportIdsTests.cs` (keyword predictor).
- Receipts: `receiptCats`, `receiptLineCats`, `linePreferences` tests; server `ReaderCatalogTests`, `ReceiptLinesTests`, `ProductCategoryCacheTests`, `ReceiptReadEndpointsTests`.
- **Quality measurement:** none for bank transactions: no labelled set, no accuracy figure. For receipts one manual check is recorded in #724 (15 made-up receipts, 73 lines, twice per model: 144, 146 and 137 of 146 as expected for Opus, Sonnet, Haiku 5.5). No script for it was found.

**Docs:** `docs/architecture.md:50-60` (identities), `:547` (zero-network); checklist lines 119, 121, 122 (review), 147-149 (categories), 299-302, 317 (receipts).

**Earlier decisions the ticket touches** (ticket numbers; most of these tickets are closed, and the decisions are given here in other words)

| Ticket | What was decided | Relation to the epic |
|---|---|---|
| **#674** | The Claude API reads receipts and nothing else; it is not to detect patterns in transactions either. | **Contradicts** online AI for transactions (epic §§10-12), unless reversed |
| **#565** | A guess is applied to the transaction even before it is confirmed. | Contradicts "store suggestions separately" and "initially only suggestions" |
| **#767** | The guess is really applied to the transaction, not held half-staged in the review. | Same |
| **#161** | History of the space itself first; only without a match there, the history of the person's other spaces. With weights. | Other-space history is a decided source; the epic speaks of "space-specific" only |
| **#724** | Only predefined categories that exist in every space are given to Claude. | Supports the epic |
| **#724** | When no subcategory fits, that main category's Other. | Supports; the same fallback rule |
| **#724** | Product-to-category answers learned earlier do not steer the reading of a newly scanned receipt. | Limits where learned knowledge is reused |
| **#567** | What the person chose themselves weighs most. | Supports "personal first" |
| **#567** | Receipts need not be processed in the EU; the key lives on the server. | Covers receipts, not bank descriptions |
| **#228** | A transfer guess names a tracked account or stands down to Uncategorized. | Agrees with "do not infer internal transfers" |
| **#387 / #390** | Custom categories belong to one space and are copied, never shared. | Agrees |
| **#653** | `groceries` kept its id and became Groceries › Other. | Groceries' Other is not named `groceryOther` |
| **#499** | A person can switch between an offline profile and an account. | The switch is an account conversion, not a mode |
| **#700** | An offline profile and the demo keep their settings on the device and send nothing. | Agrees |
| **#127** (open) | A community pool of anonymised category recommendations, with opt in and out, never fed by demo or offline profiles. | Overlaps; the epic defers crowdsourcing |
| Checklist line 119 | Every transaction passes the review; only the person takes a row out. | Any automatic confirm would contradict it |

## Not found / not checked

- **Not found:** MCC or bank codes; fuzzy matching; user rules; confidence values; a merchant table; any embedding or on-device model; an optional data pack; an accuracy benchmark; an end-to-end zero-network test.
- **Not checked:** whether finding §1.3 shows in the running app; real traffic of the Firebase SDK or the plugins; the ASN adapter and the web's ING/PayPal CSV parsers in detail; the image-search sheet for offline profiles; the admin Catalog screen; whether production has a published catalogue document.
- **Ticket search:** the titles of all tickets, plus searches of their text on selected words; only the tickets in the table above were read, some of them in part. Open tickets by title only, except #127, #529 and #777.
- Where a reference names a function instead of a line, the function was read but its line not noted.

## Appendix: the predefined tree (id — English name)

Generated from `web/domain/categories.ts` and `web/i18n/en.ts`. **Bold** = the main's Other.

**Everyday expense mains**
- `housing` Housing: `housingRent` Rent & Mortgage; `housingUtility` Utility; `housingMaintenance` Maintenance; `housingStorage` Storage Area; `telecom` Telecom & internet; **`housingOther`** Other
- `transport` Transportation: `transportCar` Car Payment; `transportFuel` Gas & Fuel; `transportPublic` Public Transport; `parking` Parking & tolls; `bikes` Bike & maintenance; **`transportOther`** Other
- `grocery` Groceries: `groceryAlcohol` Alcoholic Drinks; `groceryBread` Bread & Grains; `groceryBreakfast` Breakfast & Spreads; `groceryCooking` Cooking Ingredients; `groceryCoffee` Coffee; `groceryDairy` Dairy & Eggs; `groceryDrinks` Drinks; `groceryFish` Fish & Seafood; `groceryFruit` Fruit; `groceryHousehold` Household & Cleaning; `groceryMealKits` Meal Kits; `groceryMeat` Meat; `groceryReadyMeals` Ready-to-Eat Meals; `grocerySnacks` Snacks; `groceryToiletries` Toiletries; `tobacco` Tobacco; `groceryVegetables` Vegetables; **`groceries`** Other (flag `isOther`)
- `consumption` Eating out: `breakfast` Breakfast & Brunch; `sweets` Treats; `restaurants` Dining out; `takeout` Takeaway & Delivery; `lunchWork` Work Dining; `coffee` Coffee & Cafés; `alcohol` Bars & Nightlife; `tips` Tips & Service Charge; **`consumptionOther`** Other
- `personalCare` Personal Care: `haircut` Haircut; `toiletry` Toiletry; `beautyProduct` Health & Beauty; **`personalCareOther`** Other
- `entertainment` Entertainment: `movie` Movie; `concerts` Concerts & Shows; `sportingEvent` Sporting Event; `gambling` Gambling; `hobby` Hobby; `videoGame` Video Game; `dating` Dating; `subs` Streaming; `outdoor` Outdoor & nature; `activities` Activity; **`entertainmentOther`** Other
- `sport` Sport: `gym` Gym Membership; `sportsEquipment` Sports Equipment; **`sportOther`** Other
- `shopping` Shopping: `clothing` Clothing; `electronics` Electronic; `homeGoods` Home Goods; `gift` Gift; `intimateUtility` Adult & intimate; `festivity` Festivity; `houseGarden` House & Garden; `homeAutomation` Home Automation; **`shoppingOther`** Other
- `holiday` Holiday: `flight` Flight; `hotel` Hotel & Airbnb; `carRental` Car Rental; `activity` Activity; **`holidayOther`** Other
- `education` Education: `tuition` Tuition; `course` Course; `book` Book; `schoolSupply` School Supply; `certificate` Certificate; `newspaper` News & magazines; `software` Apps & software; **`educationOther`** Other
- `healthcare` Healthcare: `doctorVisit` Doctor Visit; `dental` Dental Work; `prescription` Prescription; `healthInsurance` Health Insurance; `healthUtility` Health Utility; `mentalCare` Mental Care; **`healthcareOther`** Other
- `pet` Pet: `petFood` Pet Food; `petSupply` Pet Supply; `petInsurance` Pet Insurance; **`petOther`** Other
- `extra` Extra: `birthday` Birthday; `funeralInsurance` Funeral Insurance; `charity` Charity; `taxes` Taxes; `fee` Fee; `interest` Interest; `workExpense` Work Expense; `familyCare` Family Care; `childCare` Child Care; `kidsActivities` Kids & clubs; `insurance` Liability & legal insurance; `fines` Fines; `secret` Secret; **`extraOther`** Other

**Income**
- `income` Income: `salary` Salary; `freelance` Freelance Work; `rental` Rental Income; `investIncome` Investment Income; `giftReceived` Gift; **`incomeOther`** Other

**Locked mains (no Other, no custom subs)**
- `reimbursement` Reimbursement: `reimbursed` Reimbursed; `reimburse` Received reimbursement; `expenseReimburse` Expected reimbursement
- `saving` Saving: `savingWithdraw` Taken out; `savingDeposit` Set aside; `savingInterest` Interest earned; `savingFees` Fees
- `transfer` Transfer: `transferOut` Transfer Out; `transferIn` Transfer In; `cashWithdraw` Cash Withdraw; `cashDeposit` Cash Deposit
- `debt` Debt Payment: `loanRepayment` Repaid; `debtBorrowed` Borrowed; `debtInterest` Interest charged; `debtFees` Fees
- `investment` Investment: `invest` General; `investBuy` Bought securities; `investSell` Sold securities; `investContribution` Invested; `investWithdraw` Withdrawn; `investDividend` Dividends; `investFees` Fees
- `funding` Funding: `fundingOut` To shared account; `fundingIn` From shared account
- `adjustment` Adjustment: `balanceAdjustment` Balance Adjustment

**Hidden**
- `general` General: `uncategorized` Uncategorized
- `expense` Expense (no subs)
