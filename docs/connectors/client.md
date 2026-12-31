# The app's side

The web app (and the native shells around it) never talks to the
connector control plane. It talks to the munni API's relay
([relay.md](relay.md)) and renders what the catalogue declares. This page
is written from `apps/web/src/features/connectors` and
`apps/web/src/application/connections.ts`.

## What a connection is, on a device

| Row | Where | Synced | Holds |
| --- | --- | --- | --- |
| `storeConn` | the owner's store feed (`feed:STORES:{sub}`) | yes — every device of the owner renders it | the connection id, the provider id, the display name, the icon, a hash of the party account, `status: ok \| expired` |
| `storeConnLink` | each space the connection is used in | yes — members see it | the connection id plus a name/icon snapshot, so a member renders it without the owner's feed |
| `connectorConn` | the device only (Dexie `connectorConns`, SQLCipher `connector_conn`) | never | the provider, the relay session id, the last state the relay spoke, the last refusal, `lastSyncAt`, and — on the phone — the bundle |

The connection id is the client's: minted once (a uuid), reused on every
re-login, and the key of every receipt the relay files
(`rcpt:{provider}:{connectionId}:{external id}`), so a sign-in never
duplicates a receipt.

**Custody** (`bundles.ts`): a bundle in the `connectorConn` row means
device custody, wherever the row was written. On the web the bundle lives
in `sessionStorage` and the row carries none — it dies with the tab, and
the card reads *sign in to sync on this device* next time. The bundle is
never synced through spaces and never exported; the E2EE device sync
([architecture.md §7b](../architecture.md)) ferries it as ciphertext
between the owner's devices. A sibling's fresher row is adopted for its
bundle and session, not its memory: this device keeps the later
`lastSyncAt` of the two and the older history either still owes (#730).

**Which one is the newest** (`bundleNumber`): the connector numbers a
session's sign-ins, and within one session the higher number wins on every
device, whatever its clock says (`refreshedAt` decides only between two
sessions). An answer that was overtaken never replaces a newer sign-in
(`keepBundle`).

**Saying it is stored** (`signInStored.ts`): the row is marked
(`bundleUnsaid`) in the write that stores a renewed sign-in. After the sync or
the sign-in the device first shares it with the person's other devices, where
they turned that on, and then posts its number to `…/stored`; the mark goes
once the relay answered. Closed or offline in between, it says so after the
next sync or at the next app open. Until it is said, the connector keeps a
sealed copy, and any device that comes with an older sign-in is run on that.
Shared first, one device's word is enough for all of them: a sibling that is
behind finds the newest among the shared copies. The shared copy is replaced
only by a device that has just looked at it (`seen`, 409 otherwise), and a
newer one found there is taken over.

## The hub (`ConnectionsScreen`)

Settings → Connections, route `/connections`. One card per connection:
the party's picture (the user's own pick, else the brand asset the
catalogue's `logoRef` names, else the kind's icon), the party's health
when it is not `healthy`, the state line, the spaces the connection is
used in, one primary action, and the manage door.

| The device says | The line | The action |
| --- | --- | --- |
| no row on this device, `status: ok` | connected on another device | — |
| no row, `status: expired` | reconnect needed | Reconnect |
| `active` with a bundle | synced *when* · not synced yet | Sync now |
| `active`, no bundle (the tab is gone) | sign in to sync on this device | Sign in |
| `needs_reauth` · `expired` · `failed` · `disabled` | reconnect needed | Reconnect |
| `blocked` | blocked by the party | — |
| `awaiting_input` | the party has a question | Sync now (answers it) |
| the last refusal was `rate_limited` | the party asked for a pause | Sync now |

A bank behind an open-banking aggregator (`secretCustody: server`:
Enable Banking, GoCardless — `fetchedByServer`) is fetched by the relay's
scheduler alone (#238), so its card reads the same on every device and
never offers *Sync now*. The line is *last fetched {when} · fetched
automatically every night* — the latest of the binding's
`lastScheduledSyncAt`, the fetched accounts' `lastSyncedAt` and this
device's last sync — or *not fetched yet · …*, or the schedule's last
error; a question, a block or a consent to renew from the relay's binding
still wins. The only action is *Reconnect*, and only when the consent has
really ended (the binding says so, the relay keeps none, or the
connection is `expired`) — never because this device lacks the consent.

The catalogue sheet lists what the relay serves (`GET /connectors/providers`,
cached in the identity's meta store with its ETag): shops for now, by name,
searchable; *needs your own computer* for `agent.class: byo`, *use the
munni app* for `webSupport: none` on the web, *having trouble* / *paused*
from the party's status, retired parties hidden. Demo and offline
identities see their connections and the doors, never a network call.

## The connect flow (`ConnectFlowSheet`)

`manifestForm.ts` turns the manifest into the form: the non-secret
`config` fields as a leading *Settings* step, then the manifest's own
steps with their fields (type, required, pattern, autofill), validation
per step, and the split into the login body's `inputs` (secrets
verbatim) and `config`. A remote-browser party has no form at all.

`POST /connectors/{provider}/login` carries the connection id, the
fields, the provider's kept credential store when signing in again
(`credentialBundle`), and an idempotency key per attempt. The answer is
either settled (200, the bundle attached) or a run to follow. A run is
followed through the `{ kind: "connector" }` frames the sync engine
republishes in-process (`events.ts`) with a poll behind them; every
frame or tick reads the view afresh, because the bundle never rides a
frame.

Two reads can still cross as a sign-in lands (the sheet's poll and the
hub's follower after a close, a streamed page ending under a poll).
Adoption therefore runs one
at a time per connection and is safe to repeat: an answer for the session
the device row already holds adds what it carries and rewrites nothing
(`keepDeviceRow`), a new connection answered twice is named once, and
the sheet finishes once. A sheet that was closed while an answer was on
its way leaves the sign-in to the hub — it never attaches again.

Every question the party asks is rendered by its typed kind
(`ChallengeCard`):

| Kind | The card | The answer |
| --- | --- | --- |
| `mfa_code` | a code field, the delivery (sms · authenticator · email · app), the countdown | the code |
| `code_display` | the code to enter at the party | "I entered it" |
| `qr_display` | the picture, fetched through the relay, and a waiting line | none — the run sees the scan land on the party's page (DUO) |
| `app_approval` | a waiting card naming the party's app, until when munni waits (the challenge's expiry), and *Stop and try again*; once the run's step moves past `awaiting_human` under the raised card, *Approval received — finishing the sign-in at {party}…* | none — the run watches the party's own page and moves on by itself (ING: the overview's transactions call, up to four minutes); a refusal in the app is nothing it can see, so *Stop and try again* cancels the sign-in and brings the form back, and a sign-in that ends while it waited says how long munni waited and what may have happened (`approvalInApp`, #720) |
| `app_approval`, prompt `connect.challenge.captcha_in_browser` | a check in a browser window | "I passed the check — continue": during a fetch the run cannot see the check pass (Amazon's `NoRedirect`), so the person's word carries it on |
| `image`, text | the picture and a field | the text |
| `image`, taps | the picture; every tap marks a point | `tap.v1:x,y;…;submit`, or `tap.v1:` for "none match" |
| `select_option` | the options | the option's value |
| `redirect` | *Open the party's page* — iOS runs it in the auth session with the party's callback scheme and brings the return address back; Android and the web open it and take a paste; a party that comes back to the app's own return page (open banking, `/gc-callback`) never asks for a paste — on iOS the auth session runs with the APP's scheme and the return page hands the bank's query to it, so the landing address is answered at once; on Android a Custom Tab opens it and the return page re-enters the app through its App Link or its scheme; on the web this very tab goes and comes back | the return address |
| `live_view` | the party's own page streamed as frames (`LiveView`): the sheet grows to the full height and the frame takes every pixel left after the one-line head and the bar (measured, with the page's own aspect — the box is the image, so a tap's fraction is the page's); taps (a down and an up within three percent are one tap, whatever the finger wobbled), moves and scrolls relayed as fractions, a text field, Enter and Backspace; an open keyboard takes its height off the frame instead of pushing it away, and the sheet's drag is locked so every pointer reaches the page; a close button, since a full-height sheet leaves no backdrop; the prompt shows on the desktop only. The frames arrive pushed (#429): `connectorApi.liveStream` opens the relay's `…/live/stream` over fetch (EventSource cannot send the bearer; the path `/sync/events` already proves in the shells) and `liveStream.ts` reads it — a stream that worked and dropped is reopened past the last picture (300 ms), one that fails to open is tried three times (1 s, 2 s), and the poll (`…/live/frame?after=`) serves the view from then on where no stream can be held: a refusal under 500 (an API without the route), a stream that says nothing for 6 s (a proxy buffering it), `superseded` (another tab took it). `end` or a 410 ends the view; closing the view aborts the fetch, and the API lets its upstream go | — (the agent ends the stream) |

A settled login is adopted (`useConnectionOps().adopt`): the device row
and custody first, then the synced `storeConn` row (named after the
party, numbered when the name exists), the `storeConnLink` for the
active space, an activity line, and the first sync. The hub then asks
for a display name and warns when the party account was connected
before (the hash of `providerAccount.externalId`).

## Sync (`connectorSync.ts`)

`POST /connectors/{provider}/sync { connectionId, bundle, since }` with
`since` = the day before the connection's last fetch (the connector kit
widens it once by the party's settlement lag, adapters.md). The last fetch
is the later of this device's `lastSyncAt` and the synced connection row's
`fetchedOn` (#730): a regular pass that lands writes today's UTC day there —
at most once a day, never backwards — so every one of the person's devices,
a new phone, a row a fresh sign-in wrote and a row adopted from a sibling
device ask from the connection's last fetch, not from the party's floor.
Only a connection no device ever fetched asks without a `since` (its whole
history). A 200 keeps the rotated bundle when there is one,
marks the row `active` with `lastSyncAt`, pulls the feeds
(`engine.syncAll()`) and matches receipts into every included space. A
202 is a job: followed through frames and polls, a rotated bundle kept
from any view that shows it, a question answered through the caller
when a human is there (*Sync now* in the hub opens the question in a
sheet) and left for the hub otherwise (`asking`), then collected with
the bundle.

**A shop's older receipts (#838)** are the server's: the first sync brings the
last thirty days and answers `complete: true`, and the relay brings the rest in
by itself (relay.md, "A shop's older receipts"). The device keeps no backfill for
it; the rows arrive like any change from the server and are matched as they
land. The card shows it as a line of its own under *Synced …*
(`conn-history-{id}`, from the `history` of `GET /connectors/sessions`, looked
at again every fifteen seconds while it fills): *Older receipts are still coming
in · back to {date} so far*, *Older receipts from before {date} follow on the
next sync* after a stop, *All older receipts are in* for a day.

**Older history (#460).** This is how a bank's is fetched, and what a shop
synced before #838 still owes. A pass that comes back `complete: false` with
an `oldest` day leaves the days below it — down to the pass's own `since`,
or the party's floor on a first sync — on the device row
(`ConnectorConnRow.backfill`, `nextBackfill`), and the sync goes on with
them at once: pass after pass with `until = oldest` (the frontier day is
asked again; a cap can cut a day in half), each one relay sync and,
when it outruns its window, a job collected with that same window
(`pendingJob.until`), until a pass comes back whole or reaches no
further. Such a job a device left uncollected is resumed at the next sync
and moves the backfill like any older pass; that sync still makes its
regular pass, and only the regular pass moves the last fetch. The hub's
line reads *Fetching older history… (date so far)* meanwhile. These passes
run while the person is there — attended, so the party's unattended budget
never sees them — and at most ten a sync (the relay's per-person budget is
sixty an hour); a cap, the party's pause or a passing fault leaves the rest
on the row for the next sync (*older history follows on the next sync*),
and a party that stops the session (`blocked_by_provider`) is the sync's to
speak. The relay's scheduler takes one such pass per run for the
connections it keeps (relay.md, "Scheduled syncs").

A bank connection's regular pass asks one `since` for all its accounts, so
an account it reaches for the first time (#730: the relay's
`GET /connectors/accounts` for the connection, read before and after the
pass, names one it did not) has nothing from before that `since`: the older
history then reaches down to the party's floor (`until` = the pass's
`since`), for every account of the connection — the ingest absorbs what is
held already. A relay that cannot say (offline) adds nothing.

**A party whose session ends after one pass (#730).** ING ends its session
after a sync, so the older pass right after the regular pass is refused
(`session_expired` or another sign-in code). That refusal is a *miss*, not
the sync's failure: the sync reports what the regular pass brought, the
session is over (bundle dropped, `needs_reauth`: the card asks for the
sign-in the next sync needs anyway) without a failure line, a report
question or a bell, and `backfill.misses` counts it. An older pass that
moves the frontier clears the count; a regular pass leaves it as it is. At
two misses in a row the older history waits: no sync spends a run on it,
the days stay on the row, and the result line says *older history before
{date} waits: the session ends after one fetch* instead of *follows on the
next sync*. The card says it too, under the accounts, with *Fetch it at the
next sync* (`setOlderFirst` → `backfill.first`, this device's row): the next
sync — the one after the sign-in it needs — makes older passes only, from
where they left off, and no regular pass: the last fetch stays, the waiting
count stays, and the party ending the session after the first older pass is
no failure (a sign-in refused at that first pass is, and the choice stays
for the next sync). *Keep the next sync for new transactions* takes the
choice back. Each such sync brings one capped chunk; the card keeps saying
what still waits.

A refusal is spoken in the connector's envelope: `session_expired`,
`invalid_credentials`, `mfa_failed`, `consent_expired` and
`unsupported_resource` drop the bundle and mark `needs_reauth` (the card
reads *reconnect*), unless this device or a sibling holds a newer sign-in
than the refused one: the sync then runs once more on that. A 404 without
the envelope is a gateway's and ends nothing; `blocked_by_provider` marks `blocked`;
`rate_limited` asks for patience with the relay's `retryAfterSeconds`;
anything else is shown with its copy and left to retry.

Triggers: *Sync now*; app open (after adopting fresher bundles from the
E2EE sync, connections not synced for twelve hours); every clean sync
cycle of the engine (fresh bank transactions just landed — connections
not synced for fifteen minutes). Only rows that are `active` with a
bundle in custody are tried. These are munni's own connectors: they have
no daily cap.

**A bank behind an aggregator is never fetched from a device (#238).**
Its banks allow as few as four fetches per account a day, which the
relay's scheduler spends (relay.md, "Scheduled syncs"): `syncConnection`
answers `server` without a call for a party whose cached manifest says
`secretCustody: server`, whatever asked — Sync now, app open, the
fifteen-minute cycle, the first sync after a sign-in, older history. A
device that never read the catalogue asks anyway and the relay refuses it
`fetched_by_server` (409), which is taken as that answer — no failure, no
bell, the consent kept. At app open, before the due syncs,
`handOverCustody` sends a consent only this device holds to
`POST /connectors/{provider}/custody` once (the relay keeps none for that
connection); nothing is fetched, and a device holding no such consent
asks nothing.

## Matching (`application/receiptMatching.ts`)

The relay files receipts into the owner's store feed; the matcher runs
per included space over the rows the pull landed. A rung-1 single on a
transaction still to review attaches itself (`receiptLink` with `txId`,
`auto: 1`). A single whose transaction is already reviewed becomes a
**proposal** — the link carries `proposedTxId` and no `txId` — listed
under *Matches to check* on the Receipts screen and shown on the
transaction itself. Yes attaches it; no adds the transaction to
`rejectedTxIds`, and the receipt is re-evaluated against everything but
those. A receipt's invoices (`documents[]`) ride the link snapshot like
a photo does, so a member opens them without the owner's feed.

## What a receipt holds (`application/receiptFiles.ts`, #630)

A photo and an invoice are not inside the receipt. Each is a
`receiptFile` row (`ownerId`, `dataUrl`) in the same space as the row it
belongs to, and the row names it: `imageId` for the photo,
`documents[].fileId` for an invoice. Receipts and links are read by the
hundred on every pass (matching, the badges, the pickers, the start-up
repairs); a file is read when a receipt is opened. Files sync like any
row, so they are there offline on every device.

- **Ids** come from the owner and the slot (`receiptFileId(ownerId,
  'image' | 'doc:n')`, the server's `ImportIds.ReceiptFileId`), so the
  server, a device and a second device name the same file the same.
- **A link has its own copies** in its space (`copyReceiptFiles`),
  written before the link that names them. A copy that already holds
  the same content is left alone: rewriting a snapshot sends no invoice
  again.
- **A file is never removed with its row.** An edit made on another
  device can bring a removed row back, and it must find its picture.
- **Rows from before #630** held the content themselves. The server
  moved everything it held when the change shipped
  (`ReceiptFileSplit`, once per database); every start of the app moves
  what a device still holds unsplit — a store that never syncs, a start
  without a network, a change that waited offline (`splitReceiptFiles`)
  — and a receipt not split yet is split the moment it is linked. Both
  write **the same ops**: the same op ids (derived from the row and the
  file's content) and the same stamp, the old value's own stamp with a
  `~` behind it. Such a stamp replaces exactly the value it follows and
  loses to every later write, so the split is safe on a copy that is
  behind; the server keeps one of two identical ops; a device that
  pulled the server's finds nothing left to do; and a removed row is
  slimmed too and stays removed.

## Banks (M4)

A bank connection is the same rows as a shop's, minus the receipts
machinery: `adopt` writes the synced connection row with `kind: 'bank'`
and the device row, and no `storeConnLink` — a bank's accounts attach one
by one, like every other feed account. The relay's ingest files the
party's accounts into the IBAN's feed (`feed:{iban}`, co-owned when
someone else connected it first and this connection is verified — an
aggregator or munni's own machines; one run on the person's own computer
lands in their own copy, relay.md "Who shares an IBAN's feed") or a personal `CONN:{provider}:{id}`
feed for a card without an IBAN, with `source: 'connector'`, the party as
`provider`, `lastSyncedAt`, the balance and its date, and the
transactions behind them; the feed is listed by `/sync/heads` (with its
head, #569) on the next round, so a sync (`engine.syncAll()` after the
relay answered) lands the rows without a client change.

The hub's bank card lists those accounts (`useConnectorAccounts`: every
`source: 'connector'` account with the spaces it is attached to). An
account not attached to the active space offers *Attach to {space}*: the
door sets the space attach intent (#310) and opens the space's accounts
screen on the final step, the account picked, the type and the history
start to choose. Nothing joins a space by itself. *Sync now* speaks
transactions and accounts for a bank.

No bank adapter asks the app which accounts to fetch (`select_option` is
unused by the packs; ASN confirms all accounts inside its own page), so
there is no pick at connect time. ING signs in with a form and the app's
approval (`app_approval`), ASN with its own page streamed (`live_view`,
the QR rotates in the frames), the mock banks with a form; a bank that
keeps its sign-in on the user's own computer (`asn-persistent`) is marked
"needs your own computer" in the catalogue and refused with the
connector's `agent_unavailable` until the household agent exists (M5).

On the accounts screens a connector-fed row is treated like an
open-banking one (`fetchesItself()`): the synced-empty fact and the
reconnect hint apply, the stale-export warning does not, and the source
label reads "Fetched by munni from {party}". Beside a statement import
of the same IBAN the bank keeps its own `acct:{iban}:bank` row until the
explicit merge — the ingest follows #311 r4 exactly as open banking does.

Several connections may reach one account; the server makes one its
primary and the others standby (relay.md "Ingest") and tells the app on
the account row: `sources` (the live ones, primary first) and
`sourceSwitch` (the last change of primary), every fetched row naming the
connection that wrote it (`fetchedBy`, `domain/accountSources.ts`). The
account's sheet lists them where there is a standby (`AccountConnections`:
the person's own connection by its name, another holder's by its party)
with *Make primary* on a standby — `POST
/feeds/{feed}/accounts/{account}/primary`, the history line written under
the switch's own id; the bank card's account lines say *Primary* or
*Standby · {primary} fetches it* (`ConnectionRole`). After a sync cycle
`application/sourceSwitch.ts` looks after every switch of the last thirty
days: the old connection's rows from `countsFrom` on are paired with the new
one's by `domain/rowMatch.ts` and the old row is marked replaced by the new
(the stage-5 carry moves each space's work), and a switch munni made — not
one the person chose — is told once: a line in each space's history its
writers keep, and a bell notice per space. A connection that only stands
by is left out of the app-open sync. A fresh sign-in whose bank a
connection of the same party already reaches (the institution picked
matched against the accounts' `bankId`; a party that is one bank by the
party alone) asks first: *Renew* signs in again as that connection — the
same card, `reconnect` throughout — and *Add another login* makes a new
connection (`sameBank.ts`, the `same` phase of `ConnectFlowSheet`).

## Registries (M5)

A registry (BKR, DUO, the mock registries) is the bank pattern: the
relay's ingest files the party's credit registrations and student debt
into the personal `REG` feed as liability `account` rows (`loan`,
`credit`, `mortgage`; `source: 'connector'`, the party as `provider`),
and the hub's registry card lists them with the same *Attach to {space}*
door a bank's accounts have. BKR signs in with an authenticator code;
DUO signs in with DigiD on the person's own computer — a household
agent (below) — and the catalogue says so.

## While it runs

The run's progress is the job's typed step (`connect.progress.*`), and the
waiting states say what they are (user request 2026-10-01): `queued` shows
how many jobs are ahead in the queue (`progress.ahead`, any party’s — the
fleet takes the oldest first), `opening_provider` says a fresh browser is
starting and may take half a minute, and every waiting state shows the
seconds passing, so a spinner is never a spinner.

## Your own computer (`AgentsScreen`)

Settings → Connections → *Your own computer*, route
`/connections/agents`. Some parties will only ever talk to a browser on
the account holder's own connection (DigiD scores the address; ASN keeps
a signed-in profile). A household agent is a container the person runs
on their own machine (`deploy/connectors/household-agent.yml`); it dials
OUT to the environment's control plane, keeps those sign-ins in browser
profiles on that machine, and fetches when asked.

The screen lists the agents the relay knows (`GET /connectors/agents`):
name, health (online · offline · needs an update — the agent runs another
adapter catalogue — · removed), when it last dialled in, and the logins
it keeps as one chip per party. *Add your computer* asks a name and
mints an enrollment (`POST /connectors/agents/enrollment`): a one-time
code, its expiry, and the compose line — `CONNECTOR_URL`,
`ENROLLMENT_CODE`, `docker compose … up -d` — shown with a copy button;
the list keeps polling while a code is out, so the machine appears the
minute it dials in. *Remove* revokes (`DELETE /connectors/agents/{id}`)
after the warning that revoking destroys the profiles that keep the
logins alive. Where the environment publishes no agent address
(`householdAgents: false` on `GET /connectors`) the screen says agents
are not offered and shows no door.

A `byo` party (`agent.required` and `agent.class: byo`) puts the agent
step first in the connect flow: the person's online agents to pick
from (offline ones shown, not offered), the door to *Your own computer*
when there is none, and the login names the pick as `preferAgent`. The
catalogue marks such a party "needs your own computer".

**A private agent hosted by munni** (#420 A2): the same screen offers a
browser on munni's own hardware for this person alone, where the
environment has private slots (`GET /connectors/private-agents/mine` →
`offered`). The card asks for one (`POST /connectors/private-agents/requests`;
asking twice is one request), shows the wait while the admin decides
(polling every fifteen seconds; *Withdraw* takes the request back), says
when the admin declined, and once approved the slot appears in the list
above as *Hosted by munni* — the person's own machine to every party that
needs one, picked in the connect flow like any household agent. *Give back*
(`DELETE /connectors/private-agents/mine`, also what *Remove* does on a
hosted agent) returns the slot after the warning that it is wiped for the
next person. The admin portal hands slots out and takes them back
(relay.md, "Operator").

## Scheduled syncs

For a household-agent party the bundle names an agent and a profile and
holds no secret, so the relay keeps it (see relay.md, "Scheduled
syncs") and syncs the connection by itself: every hour, on the party's
own interval, declared as a scheduled trigger. The hub reads the relay's
bindings once per open (`GET /connectors/sessions`) and, where the relay
knows more than the device, its word wins on the card: *syncs by itself
· last …*, the refusal it last ended on, *the party has a question* when
a scheduled fetch stopped for one (Sync now answers it in the sheet), or
*reconnect needed* when the relay found the session dead. The device's
own row stays the truth for custody.

## Removing a connection

The party is told first (`DELETE /connectors/{provider}/sessions/{id}`
with the bundle when this device holds it, and always the connection id,
so the relay finds the connection's accounts even when an ended sign-in
left it no binding; the relay drops its binding either way), then the
connection's unattached receipts in the store
feed, the `storeConn` row and every `storeConnLink` are tombstoned, the
device row and custody are forgotten, and the E2EE ciphertext is
removed. Attached receipts stay with their transactions (they are
snapshots).

## What the app never does

- Send a subject, a user id or a name to the connector (the relay mints
  the subject).
- Store a password: the form's secrets go into one login request and
  are gone; the party's own page is streamed, never proxied.
- Put a bundle in a synced row, an export, a log or a frame.
- Enumerate parties itself: the catalogue is the relay's; the app only
  maps `logoRef` to the brand assets it ships and spells an id when it
  has nothing better.
- Answer a party's question on the user's behalf.

## Tests

`features/connectors/*.test.ts(x)`: the form functions; one sync pass in
every outcome (settled, rotated, refused, a job followed and collected, a
question answered or left); the frame bus; the hub against a mocked
relay (the catalogue, the form, a code challenge, a refusal with and
without a retry, *Sync now* speaking new receipts, a pause and a dead
session, reconnect and removal); and `copyCoverage.test.ts`, which walks
`server/src/connectors` for every `connect.*` key and every wire enum
and fails on a missing EN, NL or TR entry. `application/receiptMatching.test.ts`
covers attaching, proposing, accepting, rejecting and double-booking;
`application/connectionSync.test.ts` the E2EE device sync with real
crypto.
