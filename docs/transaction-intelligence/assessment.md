# Assessment: an offline-first categorization foundation

Made on 31 December 2026, before anything was built, as the epic asks. It answers the epic's ten questions in order. The detail behind each answer is in [today.md](today.md) (the code as it is), [datasets.md](datasets.md) and [models.md](models.md).

How to read it: "read" means read in the code, "measured" means run and counted. Almost everything about quality is still unmeasured, because munni has no benchmark for bank transactions yet. That is the first thing to build. (It has been built since: the last section holds its first numbers, on made-up payments.)

## The short version

- **The direction of the epic is right**: one vocabulary of predefined categories, knowledge about merchants that is the same for everyone and holds nothing personal, the person's own history on top, a careful fallback to "Other", and all of it working offline.
- **A good part of it exists already**, more than the epic assumes: the person's history decides first, guesses are applied and marked as munni's own, the predefined categories have stable ids shared by every space, and the receipt reader already works exactly by the rule "most specific subcategory, else that main category's Other, else none".
- **The largest gains are cheap and need no model**: fix three faults in today's predictor, replace 617 hand-kept keywords by a merchant list built from public data, and add a small classifier (a few megabytes of plain TypeScript) for merchants nobody has seen.
- **Heavier AI on the device is not where to start.** No published result shows it beating a small trained classifier on short payment texts, it costs 40 MB or more, and it needs a change to the app's content policy. It stays an experiment for later, decided by measurement.
- **AI at runtime on transactions needs your decision**: it was ruled out in #674. The plan below works without it.

## 1. Which assumptions are accurate

| The epic assumes | What the code shows |
|---|---|
| Receipts are categorized from the predefined vocabulary, with a fallback to "Other" and an honest "no match" | Yes, and stricter than assumed: the model can only answer with a key from a server-owned list, per receipt line ([today.md §3](today.md#3-receipts)) |
| Keywords are kept by hand | Yes: 77 Dutch rules with 617 words, ported once from an older project |
| The person's own history is used | Yes, first of all, weighted and fading with age; then the history of the person's other spaces; then keywords |
| Raw bank data and a space's opinion about it are separate | Yes: raw rows once per account, the category per space |
| Predefined categories are one shared vocabulary | Yes: stable ids in code, never copied per space |
| munni is offline-first on web, Android and iOS | Yes; the prediction already runs on the device |
| Amazon belongs in Shopping › Other, MediaMarkt in Electronic | Already so today, by keyword |

## 2. Which assumptions are incorrect, outdated or unsupported

- **"Offline mode" is not a switch.** It is a kind of profile. A signed-in person without a connection is still an account that syncs later; an offline profile is a different identity, and converting to it deletes the account's data on the server. "Switching to offline while an online request is pending" has no equivalent.
- **A space cannot rename, move or delete a predefined category.** It can only hide a main category. So "map the recommendation to the space's own categories" is nothing to build for predefined ones. Custom categories have no link to a predefined one, so global knowledge cannot reach them; the person's history does.
- **There is no "fall back to the parent".** A payment is always filed on a subcategory; a main category cannot be picked. The chain is: subcategory, else that main's Other, else Uncategorized. Seven locked mains (Transfer, Saving, Debt and so on) have no Other at all.
- **Bank data is thinner than the epic assumes.** A fetched payment has a counterparty name, sometimes an IBAN, and a description. There is no merchant category code anywhere, and the bank's own kind of transaction (card, transfer, direct debit) is thrown away when a payment is stored.
- **The three models named in the epic are not usable**: English, North American formats, ten to seventeen flat labels, trained on generated data. One of them fell from 98 % on its own validation to 67 % on real payments ([models.md §3](models.md#3-the-three-models-named-in-the-ticket)).
- **There is no confidence today**, no second choice, and no stored reason beyond one line on the review card.
- **Keywords are not history.** They are still the only thing munni has for a merchant it has never seen, on the device and on the server.

## 3. Which proposed features already exist

- **Personal first, then global**: own space, other spaces, keywords, in that order.
- **Applied, and marked as munni's guess**: a guess is written into the payment with a mark that says which parts munni filled; the payment stays in the review until the person confirms it.
- **Normalizing a merchant's name**: payment processors, order codes, dates, numbers, Dutch city names and legal forms are stripped to get one key per merchant.
- **A reason on the review card**: "Based on 3 earlier confirmations", "Same amount as before", "Suggested by rules".
- **Shared knowledge that holds nothing personal**: the receipt reader's memory of "this product of this shop is that category" is exactly the kind of global knowledge the epic describes, already built and with its rules decided (#724).
- **A versioned document that reaches every device, with a copy baked into the app for offline profiles**: the operator's category catalogue. It is the natural carrier for a knowledge pack.
- **Limits, consent and cost counting for AI**, for the receipt reader.
- **One gate for "this profile sends nothing"**, with tests.

## 4. Which requirements conflict with earlier decisions or existing behaviour

| The epic asks | Earlier decision | What I propose |
|---|---|---|
| Online AI for transactions, used generously | #674: the Claude API reads receipts and nothing else | Your decision (D1 below). The plan does not depend on it |
| Store suggestions apart from what the person confirmed; at first only suggest | #565, #767: a guess is really applied to the payment | Keep applying. The existing mark is the separation; it gains a source and a confidence |
| Knowledge specific to a space | #161: the person's other spaces are a source too | Keep both, as today |
| Automatic categorization where confidence is high | Functionality checklist: every payment passes the review, only the person takes it out | Keep the review. Confidence decides what is filled in, never what is confirmed |
| Zero requests in offline mode, update checks included | The phone apps ask munni's own site once a day whether a newer build exists, whoever uses them; the web app's service worker is refreshed by the browser | Your decision (D4) |
| Crowdsourced improvement, later and separately | #127 asks for a community pool | Stays out of this epic, as the epic says |

Two rules of the project shape the build: a change to what is stored always ships with a migration and a protocol step, never with compatibility code; and the repository is public, so every dataset that lands in it is being redistributed.

## 5. What to retain, adjust, simplify or remove

**Retain**
- Global knowledge apart from personal knowledge, and nothing personal in the global part.
- The predefined vocabulary and the fallback to Other.
- A pipeline that rebuilds the knowledge from its sources by one command, with a record of where every entry came from and under which licence.
- Generated knowledge marked as generated.
- A benchmark before and after every step, with the epic's four outcomes: exactly right, right main category, wrong, left open.
- Offline enforced in one place and proven by a test that watches real traffic.

**Adjust**
- *Suggestions stored apart* becomes *fills that carry their source and confidence*.
- *Fall back to the parent* becomes *fall back to the main's Other*.
- *Personal knowledge as new stored data* becomes *what it is today*: recomputed on the device from confirmed payments. Nothing new syncs, so nothing about sync changes.
- *On-device AI* starts as merchant knowledge plus a small linear classifier in plain TypeScript. It runs everywhere, iOS 15 included, without WebAssembly and without touching the content policy.
- *Online AI* is used first where it costs nothing at runtime: while building the global knowledge. At runtime only if you decide D1, and then only on the server and only with a cleaned merchant name.
- *Knowledge packs* start as one pack carried inside the app. Optional downloads come when there is a second pack worth downloading.

**Simplify or leave out for now**
- AI that comes with the phone or the browser. Android's sends usage figures to Google with no switch to turn that off; Apple's exists only on recent phones; Chrome's speaks no Dutch or Turkish and is desktop only ([models.md](models.md#which-os--or-browser-provided-ai-is-provably-on-device-only)).
- Generative models on a phone: six to twenty times larger than a small classifier, slower, and not shown to be better at this.
- Separate native runtimes per platform. One implementation in TypeScript behaves the same on all three.
- Merchant category codes as an input: munni never receives one. Classification systems stay useful one step earlier, inside the pipeline, to translate "this business is a bakery" into a munni category once.

## 6. What is missing from the epic

- **A baseline.** Nobody knows how good today's predictor is. Without it no later number means anything.
- **Three faults in today's predictor**, each lowering quality now:
  1. For a payment fetched from a bank, the server's keyword guess outranks the person's own history. The server writes its guess as if it were a choice, and the device then leaves it alone.
  2. A keyword longer than three letters matches anywhere inside a text, so "action" also matches "transaction", "plus" matches "surplus" and "huur" matches "verhuur".
  3. The English and Turkish keyword rules are never used, and keywords an operator publishes reach file imports only.
- **Where the prediction runs.** Today there are two keyword predictors, one in TypeScript and one in C#, with different data. One engine, on the device, is the simpler end state; the server then only needs to stop presenting its guess as a choice.
- **People are not merchants.** A large share of payments go to private persons. Global knowledge must never learn a person's name, and a name must never be sent anywhere. The pipeline needs a rule for it, and so does any online step.
- **The bank's kind of transaction**, dropped today, is cheap evidence (a direct debit is rarely a restaurant).
- **Storage on phones and in browsers.** The app's cache skips files above 4 MB, and a browser that runs short of space evicts a site's whole storage at once, the ledger included. The app never asks the browser to protect it.
- **Text handed to a model can carry instructions.** A merchant name is typed by a stranger. An online step must treat it as data, get no tools, and have its answer checked against the list of allowed categories.
- **Licences have consequences even for a hobby project.** Flexibility covers "non-commercial only" terms. It does not cover data that may not be redistributed, and attribution or share-alike duties still apply to whatever ships in a public repository.
- **Upkeep.** Who rebuilds the knowledge, how often, and how a wrong entry is corrected by hand so that the next rebuild keeps the correction.
- **The category tree changes.** Knowledge must be tied to a version of the tree, and follow a category that is merged or moved.

## 7. Which datasets, technologies and models are worth investigating further

**Datasets** (every source, with what was counted in it and its licence, is in [datasets.md](datasets.md)):

Three facts decide what is worth using.

- **No open, labelled set of Dutch bank payments exists.** Every labelled set that was found is American, British or Indian, or generated from templates. That includes the ones the epic names. So accuracy can only be measured on test payments we write ourselves, and on your own confirmed payments (D6).
- **Public directories hold a business's clean name, not what a bank statement shows.** "Albert Heijn" is public; "AH to go 5812 Utrecht" is not. The names a statement uses have to be written, and that is the work Claude Code is suited for. Each such entry is marked as generated.
- **Translating between classification systems is small work.** No published bridge exists between merchant codes, the Dutch and European activity codes and map categories. None is needed: each source's own list of types (276 in the largest one) is mapped once, by hand, to munni's categories.

Worth building on, in this order:

1. **name-suggestion-index** for chains and brands: curated by hand, 501 brand entries for the Netherlands, 399 for Belgium, 1,131 for Germany, 243 for Türkiye and 1,365 worldwide. BSD licence.
2. **All The Places** for chains the first one misses and for the towns a chain is in, which helps to strip a town from a statement line. Public domain.
3. **Overture Maps places** for independent businesses: about 380,000 distinct consumer-facing names in the Netherlands after dropping doubtful records, about 3.3 MB compressed. Permissive licences, no share-alike. It is noisy: for some trades (bakers, butchers, driving schools) the type from one of its two main suppliers is wrong nearly every time, so a Dutch trade word in the name must outrank the directory.
4. **Two small Dutch registers**: recognised garages (public domain) and childcare centres (public domain; centres only, never the childminders working from home).
5. **openenrichment** for payment processors and worldwide merchants, with real statement examples. Public domain.
6. **A hand-made list of a few hundred names** that directories miss and households pay every month: insurers, energy and water companies, housing corporations, tax offices, subscriptions.
7. **OpenStreetMap** as an independent test of the above. Its licence is share-alike, so it is kept out of the pack (D5).

Not worth using: the labelled transaction sets (wrong countries, mostly generated), the Chamber of Commerce's open file (it has no names), and lists of merchant category codes per merchant (American). For a Dutch direct debit the creditor's id contains its Chamber of Commerce number, which the pipeline can resolve to an activity code; that belongs in the build, never on a device.

Directories also list people who trade under their own name. An entry that looks like a person's name is dropped before anything is published.

**Models** (the full comparison is in [models.md](models.md)):

1. A character n-gram classifier with logistic regression, in TypeScript, 1 to 5 MB. The baseline every other candidate must beat, and the one that can keep learning on the device.
2. `clips/e5-small-trm-nl`, a small Dutch-cut encoder (about 41 MB), beside its multilingual parent.
3. `minishlab/potion-multilingual-128M`, static embeddings with a cut vocabulary (about 13 MB), no neural runtime.
4. `ibm-granite/granite-embedding-97m-multilingual-r2` as the quality reference among small multilingual encoders.
5. EmbeddingGemma 2 (text part) as the candidate for a larger optional pack.

Claude is the online reference in every comparison, and today's keyword predictor is the floor.

## 8. The recommended architecture, and why

```text
payment (name, description, direction, amount, account kind)
  │
  ├─ 1. normalize ────────── one key per merchant (exists; gets more processors and countries)
  │
  ├─ 2. personal ─────────── confirmed payments of this space, then of the person's other spaces (exists)
  │
  ├─ 3. global knowledge ─── read-only pack inside the app, built by the pipeline:
  │                            merchants and brands → category, with source and "mixed" marks
  │                            words and word parts → category, per language
  │                            a small classifier for everything else
  │
  ├─ 4. decide ───────────── each source gives candidates with a calibrated confidence
  │                            main category sure enough?      no → Uncategorized
  │                            subcategory sure enough?        no → that main's Other
  │                            otherwise the subcategory
  │
  └─ 5. fill ─────────────── written into the payment as munni's own guess, with its source and
                             confidence; the review card says why; only the person confirms
```

- **One engine, in TypeScript, on the device.** It is the only place that works for an offline profile, and one implementation cannot disagree with itself. The server keeps no knowledge of its own.
- **The pack is data, not code**, built by a pipeline that anyone can rerun: sources in, one file out, with a list of sources and licences beside it. It is tied to a version of the category tree.
- **Personal beats global, always.** Global knowledge only speaks where the person's own history is silent.
- **Confidence is measured, not invented.** Each source is calibrated on merchants it has not seen, and the two thresholds are chosen from the benchmark: what a wrong category costs against what an empty one costs.
- **Nothing is fetched.** The pack ships inside the app, so strict offline holds by construction. A later, larger pack is an explicit download with its own storage and its own switch.
- **An online step, if you allow one, sits behind all of this**: for merchants the device could not place, the server answers from a shared memory that holds merchant and category and nothing else, and asks a model only for what that memory does not know.

Why this and not a model first: the published results agree that knowing the merchant decides most cases, that a small trained classifier is close to large models on short texts when it has data, and that everything degrades on merchants nobody has seen. So the order of spending is knowledge, then a small classifier, then anything heavier, each kept only if the benchmark shows it earns its size.

## 9. The recommended phases, and what depends on what

| Phase | What | Needs |
|---|---|---|
| 1 | This assessment; a benchmark and the baseline of today's predictor; the three faults fixed; the pipeline and a first pack, used by the benchmark only | Nothing. Done: its numbers are at the end of this page |
| 2 | The engine in the app: the pack as a source, confidence, the fallback to Other, the reason on the card; the small classifier | Phase 1's numbers; D2 and D3 |
| 3 | Offline proven: the remaining requests closed, and a test that watches an offline profile's traffic | D4 |
| 4 | Optional: an online step on the server; heavier models tried on real phones | D1; your phones |
| 5 | Packs as optional downloads; more countries and languages | Phase 2 in use |
| 6 | Crowdsourced knowledge, designed and reviewed on its own | Outside this epic (#127) |

Each phase ends with the benchmark run again and its numbers written here.

## 10. Decisions that are yours

- **D1. May a payment's text go to a model at runtime?** #674 says no. If yes, my proposal: only the cleaned merchant name of payments the device could not place; never an amount, date, account number, reference or anything that looks like a person; behind the consent that exists for receipts; asked once per merchant for the whole server.
- **D2. Fill or suggest?** My proposal: keep filling (#565, #767), and store the source and confidence with the fill.
- **D3. The server's own guess for fetched payments.** The fault is fixed either way. The question is whether the server keeps guessing at all once the device has a better engine. My proposal: it stops, and writes "Uncategorized, to review" until a device fills it.
- **D4. How strict is offline?** Should the phone apps stop asking for a newer build when an offline profile uses them (the store updates the app anyway), and is the browser refreshing the web app's own files acceptable as the one exception?
- **D5. Licences.** Everything proposed for the pack is public domain or permissive (CC0, BSD, MIT, Apache 2.0, CDLA Permissive 2.0, CC BY 4.0): it needs a credits file with the licence texts, nothing more. Three points are yours. (a) OpenStreetMap is share-alike: a file that mixes it with other sources must itself be offered under its licence. My proposal: use it to test only, never in the pack. (b) One merchant list asks for a fixed credit line shown inside the app. My proposal: leave it out; it has no Dutch merchant. (c) Projects under AGPL or without any licence are read to find gaps and never copied. "Non-commercial only" terms would be acceptable by your words in the epic; none of the chosen sources has them.
- **D6. A benchmark on real payments.** The only real labels are your own confirmed payments. With the export task you already have (round 71's rules: a local copy, nothing leaves the computer, only totals are reported), today's predictor and every later step can be measured on them.
- **D7. Keep the bank's kind of transaction.** A new stored field on new payments; additive.

## Phase 1: what was built, and what it measured

Added on 31 December 2026, after the ten answers above.

Built: the benchmark (`tools/transaction-intelligence/bench/`), the three faults of today's predictor fixed (#897, #898, #899), the build of a knowledge pack with its rules (`tools/transaction-intelligence/build/`, defined in [knowledge-pack.md](knowledge-pack.md)), and a first pack: 6,241 businesses with a category, 15,642 merchant keys, 3,158 trade words in five languages, 84 processor prefixes, 116 KB compressed. The benchmark is the only thing that reads the pack; nothing in the app does yet.

**How to read every figure here.** They count made-up payments: six sets, 1,204 payments, written by a model from what it knows of how bank statements look. No real payment was used. The pack's knowledge was written by the same model, in runs that did not see the sets, and the sets were written without seeing the knowledge. The two still share what that model knows, so the pack's figures flatter it. They show that the machinery works and where today's predictor goes wrong. They do not show how good the pack is on a real account: that needs confirmed payments of a real person (D6, #910). Nothing in the pack has been checked by a person yet.

All runs are cold: nothing is known about the person. Per set: exactly right / right main category / wrong / left open, then the share of the filled payments that was filled wrong. "Exactly right" includes a payment that was rightly left open because nobody could tell from its text.

| Set (payments) | Today's predictor before the fixes | After the fixes | The pack alone | The pack, then today's keywords |
|---|---|---|---|---|
| Netherlands (600) | 317 / 3 / 83 / 197, 27.9 % | 308 / 3 / 59 / 230, 22.9 % | 473 / 3 / 2 / 122, 0.6 % | 490 / 4 / 41 / 65, 9.7 % |
| Netherlands, first small set (144) | 90 / 3 / 14 / 37, 14.4 % | 94 / 0 / 3 / 47, 3.6 % | 105 / 1 / 0 / 38, 0.0 % | 126 / 1 / 1 / 16, 0.9 % |
| Belgium (120) | 41 / 0 / 6 / 73, 18.2 % | 39 / 0 / 2 / 79, 7.4 % | 84 / 3 / 0 / 33, 0.0 % | 89 / 3 / 2 / 26, 2.5 % |
| Germany (120) | 27 / 0 / 31 / 62, 72.1 % | 30 / 0 / 3 / 87, 21.4 % | 86 / 1 / 0 / 33, 0.0 % | 89 / 1 / 0 / 30, 0.0 % |
| Türkiye (120) | 27 / 0 / 4 / 89, 30.8 % | 27 / 0 / 0 / 93, 0.0 % | 77 / 0 / 1 / 42, 1.7 % | 81 / 0 / 1 / 38, 1.6 % |
| Abroad and worldwide services (100) | 30 / 0 / 7 / 63, 26.9 % | 29 / 0 / 4 / 67, 18.2 % | 68 / 0 / 1 / 31, 1.8 % | 74 / 0 / 3 / 23, 4.5 % |

What the figures say, with the caution above:

- **The fixes make today's predictor wrong less often and silent more often.** On the Dutch set 83 wrong answers became 59, on the German one 31 became 3, and more payments are left open (197 became 230).
- **Knowing the merchant decides most cases**, as the published results said. On the Dutch set the pack gives 339 payments a category, 2 of them wrong, and leaves 122 open that should have one. Today's predictor gives 258 a category, 59 of them wrong, and leaves 230 open.
- **After the pack, today's keywords do more harm than good on what is left.** In the Dutch set the keywords answered 84 payments the pack had left open and 39 of those answers were wrong (46 %): mostly a payment between people filed as a repayment or as salary, and a fee where there was none. This is the strongest argument so far for D3 and for #903: the keywords should not be the fallback behind the pack as they are.
- **Asking the keywords first and the pack second is worse** than the other way round on every set where they differ (59 wrong against 41 on the Dutch one).
- **Who stands behind the pack.** Of the 15,642 keys, 13,188 rest on an entry a model wrote about that business and 2,454 on a public source whose kind of business a model translated to a category. None rests on a person yet. The 248 rows that translate kinds of business are the cheapest thing to check: reading them moves those 2,454 keys to "a public source, checked by a person".

Still open from this phase, each with its ticket: the engine in the app (#903), a measurement on real confirmed payments (#910), the names the app's merchant key reads wrongly, which the build ran into (#914: a sub-brand that falls into its brand's key, a generic word followed by a town, names that carry a number), and a category munni filled in that can still win over one a person confirmed offline on another device (#913).
