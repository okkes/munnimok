# The knowledge pack: sources, build and benchmark sets

Part of the [transaction intelligence assessment](README.md). This is the definition every tool and every contributor works against: what goes into munni's global knowledge about merchants, how it is written down, how one file is built from it, and how its quality is measured.

Everything here lives under `tools/transaction-intelligence/`. Nothing in it is personal, and nothing in it is fetched by the app.

## What may go in

- **Businesses, organisations and brands**, and the words that say what a business does.
- **Never a private person.** No name of a natural person, and no one-person business whose trading name is just a person's name. When in doubt, leave it out.
- **Never anything from somebody's bank account**: no real payment text, amount, date, account number or reference. A descriptor in these files is written to look like one; it is not copied from one.
- **Only categories from the predefined tree** (`apps/web/src/domain/categories.ts`), by id.

## Where every entry comes from

Each entry carries an `origin`:

| `origin` | Meaning | Must also carry |
|---|---|---|
| `curated` | Written or checked by a person who knows the merchant | nothing |
| `source` | Taken from a named public dataset by a script in `sources/` | `refs`: the dataset's id and the record's id in it |
| `ai` | Written by a model from what it knows | `by` (model id) and `on` (date). `refs` only for something the model actually read |

A source says what kind of business something is in its own words (`shop=supermarket`); a row in `knowledge/types/` turns that into a munni category, and that row has an origin too. So when entries disagree about a key, the one a person stands behind most directly is believed first:

1. a `curated` entry;
2. a `source` entry whose kind of business was translated by a `curated` row;
3. an `ai` entry: a model wrote it about that very business;
4. a `source` entry whose kind of business was translated by an `ai` row.

An answer that rests on the fourth is labelled `ai` in the pack, not `source`: nothing a model had a hand in is called a source's. A generated entry or row is never upgraded to another origin by a script; a person upgrades it by checking it. Checking the rows of `knowledge/types/` is the cheapest check there is: one row moves every entry of that kind from the fourth place to the second.

## Source files

Line-based JSON (one object per line), UTF-8, sorted by `name` (or `term`), so that a change shows as a small diff.

### `knowledge/merchants/<region>.jsonl`

`<region>` is a lower-case country code (`nl`, `be`, `tr`, `de`) or `intl` for businesses met everywhere (streaming, app stores, airlines). A region that grows large is split by subject: `nl-shops.jsonl`, `nl-bills.jsonl`. The build reads every file whose name starts with a region.

```json
{"name":"Albert Heijn","aliases":["AH","AH to go","Albert Heijn Online"],"descriptors":["ALBERT HEIJN 1411 AMSTERDAM","AH TO GO UTRECHT CS","AH ONLINE ZAANDAM"],"regions":["NL","BE"],"dir":"out","cat":"groceries","mixed":false,"kind":"supermarket","origin":"ai","by":"claude-fable-5-2","on":"2026-12-31"}
```

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | The name people know the business by |
| `aliases` | no | Other names and short forms it trades under. Not a different business: "Amazon Prime Video" is its own entry, not an alias of "Amazon" |
| `descriptors` | no | Ways it shows up in a bank's text, as a person would see them: upper case, shop numbers, city, processor prefix. Used to test the normalizer and to build benchmark sets |
| `regions` | yes | Countries where it trades, upper-case codes; `["*"]` for everywhere |
| `dir` | no | `out` (default): money leaves the person. `in`: it pays the person (an employer's payroll office, a benefits agency) |
| `cat` | yes | A subcategory id. When the business sells across subcategories, the Other of the one main category that fits (`shoppingOther` for a marketplace). When no single main fits, there is no entry |
| `mixed` | yes | `true` when `cat` is an Other because the business sells across subcategories. It tells the engine that a receipt or the person's history should be preferred |
| `alt` | no | Other subcategory ids that would also be right for a typical payment there. Used by the benchmark, not by the engine |
| `kind` | no | What it is, in one or two plain English words (`supermarket`, `energy supplier`). For people who read the file |
| `type` | source entries only | The source's own kind of business (`shop=supermarket`). It stands in place of `cat`, which the build looks up in `knowledge/types/` |
| `namesake` | no | `true` where the name or an alias reads like a private person and is a business people know under that name ("Jan Linders"). Without it the build refuses such a name. Not needed where a public source lists the same name with a Wikidata id |
| `origin`, `by`, `on`, `refs` | see above | |
| `note` | no | Anything a later reader needs: "became Odido in 2023" |

Rules:
- One entry per business and per thing a payment to it means. A chain with a petrol station and a shop is two entries only if the bank text tells them apart.
- A payment processor is never an entry here (see below).
- A government body, a utility, an insurer, a charity and a school are businesses for this purpose.

### `knowledge/terms/<lang>.jsonl`

Words that say what a business does, per language (`nl`, `en`, `tr`, `de`, `fr`).

```json
{"term":"bakkerij","match":"word","dir":"out","cat":"breakfast","origin":"curated"}
{"term":"tandarts","match":"part","dir":"out","cat":"dental","origin":"ai","by":"claude-fable-5-2","on":"2026-12-31"}
```

`match` says how the term may be found in a normalized name: `word` (a whole word), `prefix` (a word starts with it), `suffix` (a word ends with it, for Dutch and Turkish compounds), `part` (anywhere inside a word; only for terms of six letters or more that cannot sit inside an unrelated word). A term that is also a common word in another meaning does not belong here.

### `knowledge/processors.jsonl`

Payment processors and wallets, and how the real business shows through them.

```json
{"name":"Mollie","prefixes":["MOLLIE*","Mollie Payments","Stg Mollie Payments"],"shows":"after","origin":"curated"}
```

`shows` says where the real business stands in the text: `after` the prefix, `before` it, in the `description`, or `nowhere` (then the payment cannot be placed by its text). A processor never has a category.

### `knowledge/types/<system>.jsonl`

How another system's kind of business translates to a munni category: one file per system (`osm` for OpenStreetMap tags, `overture` for Overture's basic categories).

```json
{"type":"shop=supermarket","cat":"groceries","origin":"ai","by":"claude-fable-5-2","on":"2026-12-31"}
{"type":"shop=department_store","cat":"shoppingOther","mixed":true,"origin":"curated"}
{"type":"amenity=atm","cat":null,"origin":"curated","note":"cash is not a purchase"}
```

`cat: null` says on purpose that the type gives no category, and its `note` says why. A type that is not in the file gives none either, and the build's report counts it, so the gaps are visible. A row's `origin` decides how far every entry that goes through it is believed (see "Where every entry comes from").

### `knowledge/sources/<id>/`

One folder per public dataset:

- `README.md`: what it is, where it lives, its licence and what the licence asks of munni, when it was last fetched and which version.
- The script that turns a download into entries with `origin: "source"`. It reads the download from the folder named by the environment variable `MUNNI_TI_DOWNLOADS` (outside the repository); it never fetches anything itself.
- `source.json`: the facts the credits are made from (title, where it lives, version, the day it was fetched, licence, the file with its notice), which file of `knowledge/types/` translates its kinds of business, and the trades for which its kinds are known to be unreliable.
- `entries.jsonl`: what the script wrote, in the shape of a merchants file, each entry with `refs` and with the source's own type in `type`. The category is not in it: the build gives it one through `knowledge/types/`. Committed when it stays under about 2 MB; a larger one is built on demand and stays outside the repository.
- `untyped.jsonl`, where a source names businesses without saying what they are: kept so that a later source or a person can say it; the build does not read it.
- The licence text or notice the source asks to be kept with its data.

The download itself is never committed.

## The build

One command, no network, no secrets, the same output for the same input:

1. Read every source file and check it: required fields, known category ids, `mixed` only on an Other, no duplicate names within a file, nothing that looks like a person, an account number or an e-mail address.
2. Turn every name, alias and descriptor into a key with the app's own normalizer (`apps/web/src/domain/merchantKey.ts`), after its letters are folded to plain ones (`packKey` in `build/readPack.ts`), so the pack and the app can never disagree about what a key is. Four kinds of key are left out, and the report counts each:
   - a key the normalizer took a number out of ("Open32" would claim every "open"), and a statement line that leaves that same key;
   - a key of one letter or none;
   - a key that is a payment processor's name;
   - a key that is a given name and nothing else, unless a person wrote or checked the entry: only a person can say that a payment to "Otto" is the shop.
3. Settle every key that more than one entry claims, in this order, and say in the report which way each went:
   - by how far each claim is believed (the four places under "Where every entry comes from");
   - among the claims believed most, an entry that carries the key as its own name speaks before one that carries it as an alias or a statement line;
   - where those still differ, the claims believed less decide, when they agree with one of them;
   - where nothing decides: the same main category gives that main's Other and `mixed`; different mains give no key at all.
4. Write the pack (keys, category, flags, origin), the report (counts per region, category and origin; what was dropped and why; how many generated entries a public source agrees with, and how many it contradicts) and the list of sources with their licences.

The pack itself is a build product and is not committed (`out/`). The report and the list of sources are committed beside the knowledge (`knowledge/REPORT.md`, `knowledge/CREDITS.md`), and a test fails when they no longer match a fresh build.

The pack names the version of the category tree it was built against. An app whose tree differs does not use it.

### Reading a pack

One small function answers "what does the pack say about this payment": it takes the pack, the payment's merchant text, its description and its direction, and returns the category with how it was found (a merchant's key, a merchant behind a processor, a term) or nothing. It lives beside the build, is what the benchmark measures, and is what the app will use, so that a number measured here is a number about the app.

Order inside it: a merchant by its key; then the merchant that shows through a processor (the processor's mark in front of or behind the business, or the business named in the description); then a term in the name. A term outranks a directory entry taken from a `source` whose types are known to be unreliable for that trade; the source's `source.json` says which.

Three things find nothing on purpose:

- a payment request: it is a person asking for money, whatever else the text says;
- money coming in from a business that is only known for money going out: it may be a refund, and as well the wages of somebody who works there. A business that pays people (`dir: "in"`) is found for money coming in, and only for that;
- a name that reads as one private person: no term is looked for in it.

## Benchmark sets

`bench/sets/<name>.jsonl`: payments as a bank would show them, each with the category a careful person would choose.

```json
{"id":"nl-cold-0001","merchant":"ALBERT HEIJN 1411","description":"Betaalautomaat 12:31 pasnr 004","amountCents":-2345,"expect":"groceries","accept":["groceryHousehold"],"tags":["nl","card","chain"],"origin":"ai","by":"claude-fable-5-2","on":"2026-12-31"}
```

- `expect` is a subcategory id, or `uncategorized` when a careful person could not tell from the text (a payment to a person, a bare processor name).
- `accept` lists other subcategories that are just as right.
- `tags` allow a result per slice: country, kind of payment (`card`, `ideal`, `debit`, `transfer`), kind of merchant (`chain`, `local`, `online`, `mixed`, `processor`, `person`, `government`).
- `expect` follows the direction of the money, as the app does: money coming in is never expected under a spending category. A refund from a shop expects `uncategorized`, with the income categories that would be right in `accept`.
- A set says in its first line (a `{"set": ..., "country": "NL"}` header object) what it is made of and how, and in which country the person lives. **A set of made-up payments measures made-up payments**; every figure from it says so.
- A payment with `"role": "history"` and a `"date"` is not asked about: it is what the person had confirmed before, for a warm run.
- A set is written apart from the knowledge: whoever writes it does not read `knowledge/`, and whoever writes knowledge does not read `bench/sets/`. Where one model wrote both, the two still share what that model knows, and every figure says that as well.
- Sets made from real payments never enter the repository. They are read from a folder outside it, and only totals are printed.

### The four outcomes

| Outcome | Meaning |
|---|---|
| Exactly right | The subcategory is `expect` or one of `accept` |
| Right main category | Another subcategory of the same main, its Other included |
| Wrong | A subcategory of another main; or any category where `expect` is `uncategorized` |
| Left open | Uncategorized, where `expect` is a category |

Reported for the whole set and per tag, together with: how many were filled at all, and how many of the filled ones were wrong. A change is an improvement when "wrong" does not rise and "exactly right" does.

Two ways to run a set:
- **Cold**: the engine knows nothing about the person. This measures global knowledge.
- **Warm**: the person's confirmed payments are known, except those of the merchant being asked about. This measures what is left for global knowledge to do in real use.

And four engines to ask (`--with`), always after the person's own history: today's predictor (`app`), the pack alone (`pack`), the pack and then the predictor for what the pack left open (`pack+app`), or the other way round (`app+pack`). With a pack the result also says who gave each answer: the history, a keyword, or the pack by a merchant, a processor or a term, and whether that entry stands on a person, a source or a model.
