# Adapters

An adapter is an `IProviderAdapter` plus a `ProviderManifest`, registered by
its pack (`BankAdapters.All`, `ShopAdapters.All`, `RegistryAdapters.All`)
into both hosts. The manifest is the whole contract a consumer sees — the
login form it renders, the resources it may ask for, the tier and custody
that decide where the job runs and where the session lives — and the
adapter is the only code that knows the provider.

The facts below are read from the manifests in the packs. "Unattended" is
whether a stored credential can pull data with nobody there; "headed login"
is whether connecting can hit a wall only somebody at the agent's own browser
can pass. False does not mean nobody is needed — it means whoever is needed
can be reached by relay or by a live view.

## Shops (`ShopConnector.Adapters`)

| Provider | Id | Tier | Unattended | Headed login | Custody | Returns |
| --- | --- | --- | --- | --- | --- | --- |
| Albert Heijn | `ah` | `browser_once` | yes | no | client | receipts |
| Lidl Plus | `lidl` | `browser_interactive` | yes | no | client | receipts |
| Jumbo | `jumbo` | `browser_interactive` | no | no — a walled login is streamed | client | receipts |
| bol.com | `bol` | `browser_interactive` | no | yes | client | receipts |
| Coolblue | `coolblue` | `browser_once` | no | yes | client | receipts |
| Amazon.nl | `amazon-nl` | `browser_interactive`, desktop browser | no | yes | client | receipts |
| MediaMarkt | `mediamarkt-nl` | `browser_interactive`, desktop browser | no | yes | client | receipts, with the invoice PDF |
| Mock ×6 | `mock-store-*` | `http` / `browser_persistent` | yes | no | client / agent | receipts |

Every shop requires NL residential egress from a pooled agent. None declares
an upstream logout that the control plane can reach: custody is `client`, so
the token is in the bundle on the device.

A receipt line names its product (`product_id`) and what its quantity
counts (`quantity_unit`, contract.md) only where a recorded payload shows
what the field is:

| Provider | `product_id` | `quantity_unit` |
| --- | --- | --- |
| Jumbo online orders | the line's `sku` (its product details repeat it; `lineId` restarts at 1 in every order) | `kg` for a line sold and priced by the KG |
| Lidl printed receipt | the article's `data-art-id` (a weighed article's two printed rows share it under two line ids) | `kg` from the weight its continuation row prints |
| Coolblue | the number of the product page the line links to (the review link carries the same one) | none: pieces |
| Mock stores | made up, every line | `kg` on the loose bananas |
| Albert Heijn | none: `products[].id` is on one recorded receipt only, so product and line cannot be told apart | none: AH states no unit |
| MediaMarkt | none: `productId` is the order number plus a line number (one product in two parcels has two) | none |
| bol.com | none: an item's only id is its `order_item_id` | none |
| Amazon.nl | none: the recordings give every article the same scrubbed `/dp/` id | none |
| Jumbo store receipts, Lidl JSON tickets | none: printed text without ids / field names never recorded | none |

A unit is stated only when quantity × unit price gives the line's total
within a cent, so the quantity is the weight itself.

Every shop that states a price per unit is read for `unit_price_exact` too, by
the format its `unit_price` is read by. No recorded payload holds a price finer
than a cent. Coolblue's page states no price per unit at all. MediaMarkt's line
total is its list price times the count and is sent as stated, so it stays on
the rounded price.

### Reading a window

Every shop's list runs newest first and none can be asked for a date range, so a
window is a filter: the reader pages from the newest row, keeps the rows inside
`since` and `until`, and stops at the first page wholly older than `since`. What
a window saves is the expensive part, the page or call per receipt. An older
window pages past everything newer again, so a history run doubles its windows
(`HistoryWalk`) instead of using equal ones. A record's id is the shop's own and
does not depend on the window.

| Provider | The list | Per receipt in the window |
| --- | --- | --- |
| Albert Heijn | 50 a call, by offset | a detail call |
| Lidl Plus | a page at a time, at most `MaxPages` | a detail call |
| Jumbo | orders and till receipts each by their own cursor | a detail call |
| bol.com | five a page, at most `MaxPages` | none; a details page and a download with invoices, up to a ceiling |
| Coolblue | a page at a time, at most `MaxPages` | the order's page (600 KB) |
| Amazon.nl | a list per year, ten a page: an older window starts at its own year | the invoice page |
| MediaMarkt | ten a call, a second apart | none; the order's page with invoices |
| Mock | all at once | none |

### An amount that cannot be read

A receipt is worth importing for its merchant, its day and its lines even
when one of its amounts cannot be read, so every shop adapter follows one
rule (contract.md names the three kinds of figure):

- One amount that is absent, or that cannot be read with certainty, is
  **missing**: the receipt or the line is kept without it, never with a zero
  and never with a guess, and the run's notes name the receipt. An amount in
  another currency than the shop's counts as unreadable.
- A line discount that is there and cannot be read leaves the line without a
  discount: a part-sum is never sent.
- A charge or an order discount the shop states as a row of its own (Amazon's
  postage, promotion and voucher rows) is a line of the fee or discount kind,
  never a product priced at zero; one whose amount cannot be read stays as its
  line with the price missing.
- A line total multiplied from a price per piece that no amount can hold is
  missing, never a figure wrapped round to another.
- Several rows of one document with no readable amount among them (a page of
  orders, the lines of one receipt) are the document's shape moving. The run
  ends as `provider_changed`, naming the field and the shape of the text,
  never the value. One row alone never ends a run
  (`Support/ChangedDocument`).
- Where an order's total has a page of its own (Coolblue's order page,
  Amazon's invoice), two orders in a row without a stated total, before any
  order of the run gave one, end the run the same way instead of spending a
  request on every order to import a history without totals.

A receipt total that is missing is worked out where the lines can carry it,
and is then marked as estimated (`total_is_derived`):

| Provider | A receipt whose total is missing |
| --- | --- |
| Albert Heijn, Lidl Plus, MediaMarkt, Jumbo store receipts | the sum of its lines as an estimate when every line has a price; else no total |
| Jumbo online orders | the same from the order's lines when lines were asked for; without them no total, and no detail call is made for it |
| Amazon.nl | the list card's total, else the invoice's; with neither the sum of the invoice's lines as an estimate, else no total |
| bol.com, the two older formats, which state an order total | no total: the stated total is not replaced by a sum of ours |
| bol.com, the format without an order total | always our sum, marked as estimated; no total when a line has no price |
| Coolblue | no total: some orders itemise less than was charged, so the sum of the lines is no estimate of it |

A line's total that is multiplied from a price per piece (Amazon.nl, bol.com,
a Jumbo deposit) carries the same mark on the line.

### Where an order stands

MediaMarkt lists an order from the moment it is made, so its receipts carry
`order_state` (contract.md). Every other shop hands over purchases and leaves
it out; the mock stores carry one pending and one cancelled order in every
four weeks.

| MediaMarkt's word | `order_state` | Seen |
| --- | --- | --- |
| `COMPLETED` | `confirmed` | recorded |
| `IN_PROGRESS`, `CREATED` | `pending` | recorded |
| `CANCELLED`, `CANCELED` | `cancelled` | assumed, in no recording |
| `REFUNDED`, `RETURNED` | `refunded` | assumed, in no recording |
| any other word, or none | `unknown` | the run's notes name the word |

munni keeps the word on the receipt's row as `orderState`, and none for a
confirmed order. The table is `MediaMarktOptions.OrderStates`. No order is dropped for its
state. An item's `cancellation` and `returns` are empty in every recording, so
one that is filled is only named in the notes: the order keeps all its lines
and the total the shop states.

An order keeps the day it was placed while its state moves on, so a sync reads
MediaMarkt's orders of the last thirty days again (`settlement_lag_days`). A
state that changes later than that is not seen.

Jumbo's login is a hybrid and both credentials are optional; read the pack's
README before enabling it — Auth0 raises a Turnstile on a risk score, the
adapter checks for the wall before typing the password, and a walled day
streams the page to the account holder. Jumbo's GraphQL protocol is not
settled until a live capture says so.

## Banks (`BankConnector.Adapters`)

| Provider | Id | Tier | Unattended | Headed login | Custody | Returns |
| --- | --- | --- | --- | --- | --- | --- |
| ING | `ing-nl` | `browser_interactive` | no | no | client | accounts, transactions |
| ASN Bank | `asn` | `browser_interactive` | no | no | client | accounts, transactions |
| ASN Bank, own machine | `asn-persistent` | `browser_persistent` | yes | — | agent | accounts, transactions |
| GoCardless | `gocardless` | `http` (inline) | yes | — | server | accounts, transactions |
| Enable Banking | `enablebanking` | `http` (inline) | yes | — | server | accounts, transactions |
| Mock ×5 | `mock-bank-*` | `http` … `browser_persistent` | — | — | client / agent | accounts, transactions |

**The window a bank is asked for (#730).** A caller's `since` is widened ONCE,
by the manifest's `settlement_lag_days`, in the kit (`ParamBinder`) — the
same for every party — and clamped to the history limit; the bank adapters
ask it as handed (`BankWindow`), with `until` (or today) as the end and 90
days when no `since` is named at all. The lag is 14 days at ING and the mocks
(card payments that book late), 0 at ASN (CAMT statements are booked) and 6
at the aggregators.

**What ING states about a loan (#780).** The `accounts` pass opens each loan's
terms after the list: the agreement's `details_v2` link, or the one the
agreement itself states (`IngLoan`). It reads the interest rate, the amount
lent, the next monthly amount and its date. The names come from the public
code of ING's own loan page; whatever an answer leaves out is noted on the run
with the answer's field names and no values. A loan whose terms cannot be read
keeps its balance and rows.

The two aggregators (#414) are the open-banking door: the person picks the
bank from the party's own list (a `lookup` field the control plane serves
from the aggregator, logos vendored), consents at the bank through a
`redirect` challenge the consumer's return page answers with the landing URL,
and the aggregator hands the accounts over on HTTPS ever after — no browser,
no agent. The session is the consent: its id at the aggregator and the
accounts it reaches (their details learned once), never a credential; the
operator's key is `BankAdapters:GoCardless:*` / `BankAdapters:EnableBanking:*`
configuration, and a party without it is absent from the catalogue. Server
custody lets the consumer's scheduler fetch nightly at
`preferred_fetch_hour_local` in the bank's zone. Transaction identities are
the ones the api's own integration keyed on (`transactionId ??
internalTransactionId`, `pending:` for a pending row, `eb:` + a digest where
Enable Banking gives no reference), so a reconnected bank continues its
history. The account record names its `institution` — the lookup's own
value — so a consumer shows the same logo on the account row. GoCardless
also answers the operator's inventory (every consent on the aggregator
account, with the environment that made it) and reports its per-account
daily budget as the party's quota. Both parties count each endpoint per
account per day (as few as four), so a pass calls each one once: the
details while unlearned, the balance with the `accounts` resource only,
the transactions with `transactions` (whose accounts carry no balance; the
consumer keeps the last one). A pass over older history (#460) sends
its `until` as `date_to` to both and leaves today's pending rows out;
Enable Banking's continuation walk stops at ten pages, and a walk stopped
there with a page still offered is reported partial rather than whole.

The mock banks walk the way live parties do — newest first, stopping at
the cap — so what a capped pass leaves behind is older history;
`BankAdapters:MockRecordCap` (null everywhere but the tests) makes them
cap below the manifest's ceiling.

`asn-persistent` is the household-agent form of ASN: the sign-in the user
does once stays in a browser profile on their own machine, and scheduled
fetches run from there. `AsnDiscoveryAdapter` (`asn-discovery`) is kept in
the pack unregistered: it is the instrument that mapped ASN's screens (it
streams the page and records what each screen is made of) and de Volksbank
serves SNS, RegioBank and BLG Wonen from the same pages — register it to map
a screen, then take it back out. ASN shows a browser it judges outdated a
"Browser updaten" page with its own way on ("Naar ASN Online Bankieren",
#562): both forms press it before the sign-in, the export and the presence
check, and the job's notes say the agent's browser wants renewing
(deploy.md, "Keeping the agents' browsers current").

## Registries (`RegistryConnector.Adapters`)

| Provider | Id | Tier | Unattended | Headed login | Custody | Returns |
| --- | --- | --- | --- | --- | --- | --- |
| BKR | `bkr` | `browser_interactive` | no | no | client | credit registrations |
| DUO | `duo` | `browser_interactive` | no | no (DigiD; a household agent is expected) | client | student debt |
| Mock ×2 | `mock-registry-*` | `http` | — | — | client | credit registrations |

DUO states no total: the record's `total` is the sum of the component
amounts, and where those add up to nothing while DUO states a debt (a debt
in its repayment phase came through as €0.00, #566) the sum of its booked
movements (the `ledger` include) stands in, and without them the balance
DUO states as current. The monthly instalment and its due day are read
from the same ledger, which munni's sync always asks for.

## Verification markers

Every provider fact an adapter uses — a client id, a selector, a money unit,
a portal path — is marked in its options class as OBSERVED (seen in a live
capture on a date) or not. The unconfirmed ones are the ones a deploy may
have to correct: each is reachable from the pack's options section
(`BankAdapters`, `ShopAdapters`, `RegistryAdapters` in both hosts'
configuration), so a provider that moves is a configuration edit rather than
a release. The two hosts must carry the same values; the agent catalogue
digest — over the parties an agent can be leased, raw payloads stripped, so
the inline aggregators a control plane holds the keys for and production's
withheld raw offer move nothing — refuses an agent that does not.

Fixtures — recorded pages and payloads — live beside the adapters and are
embedded in the pack; a parse test needs no network, and a fixture test
that fails is a provider that changed shape.

## Adding a provider

1. Write the manifest: id, kind, runtime, custody, whether it fetches
   unattended, the auth spec (steps and fields, which are secret, the login
   origins), the resources it offers with their record shape and typical
   duration, its limits (`min_interval_seconds`, `min_request_gap_ms`), its
   egress requirement, whether it declares a logout.
2. Write the adapter: `LoginAsync` (drive the sign-in; raise challenges
   through `ctx.AskAsync`; return the session material), `FetchAsync` (return
   normalised records for a resource request), `LogoutAsync`. Press a sign-in
   control by what it is (`ILoginPage.ClickControlAsync` with a
   `ControlSearch`: named selectors, the form of the step's own field, the
   words that rule a control out), never the document's first submit; a
   sign-in that ends without a verdict puts the page's drawn controls
   (`ILoginPage.ControlsAsync`, structure only) in its error detail.
3. Write the fixture tests in the pack's test project: the parser against
   recorded pages, the manifest through `ManifestValidator`, the adapter
   against a `PageShape` stub or a mock page.
4. Register it in the pack's `All`. Both images pick it up; the catalogue,
   the OpenAPI document and the consumer's login form follow from the
   manifest without another change.

A mock provider is an adapter like any other, kept in the pack so the
control plane's own tests and a local run have something to drive. Every
host registers the mocks today, production included; the platform slice
(M2) gives them a switch.
