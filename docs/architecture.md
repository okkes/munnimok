# munni — how it all works

A guided tour of the system: what runs where, how data flows, and what
happens when several people (and their devices) work on the same money.
Diagrams are [Mermaid](https://mermaid.js.org/) — GitHub renders them
inline.

## 1. Bird's eye

munni is **local-first**: every device keeps a full working copy of its
data in the browser's IndexedDB and works entirely from it. The server
is not "the app" — it is a sync relay + storage + the place where
things involving *other people* (accounts, invites, bank connections)
are mediated.

```mermaid
flowchart LR
    subgraph Device["📱 each device (PWA)"]
        UI[React screens]
        IDB[(IndexedDB<br/>Dexie)]
        SW[Service worker<br/>precache · push · pre-sync]
        UI <--> IDB
    end

    subgraph NAS["🖥 Synology NAS (docker compose)"]
        WEB[nginx<br/>static PWA]
        API[Munni.Api<br/>.NET 10 minimal API]
        PG[(PostgreSQL<br/>munni · logto · glitchtip)]
        LOGTO[Logto<br/>OIDC login]
        GT[GlitchTip<br/>error monitoring]
        PGA[pgAdmin<br/>LAN-only]
        API --> PG
        LOGTO --> PG
        GT --> PG
        PGA -.-> PG
    end

    GC[Parties: aggregators<br/>and banks, shops, registries]
    PUSHSVC[Web-push relays<br/>FCM / APNs]

    Device -- "HTTPS (reverse proxy)" --> WEB
    Device <-- "sync: push/pull/SSE<br/>REST: friends/spaces/invites" --> API
    Device <-- "OIDC redirect" --> LOGTO
    API -- "connector control plane<br/>fetch 03:00 bank-local" --> GC
    API -- "notify" --> PUSHSVC -- "wake" --> SW
```

Three identity kinds run the **same app** with different wiring:

| Identity | Storage | Network | Telemetry |
|---|---|---|---|
| **user** (Logto) | IndexedDB per user | full sync + REST | queued offline, flushed online |
| **demo** | IndexedDB, reseeded on sign-out | **zero** — enforced at the `apiFetch` choke point | none, ever |
| **offline** profile | IndexedDB per profile, kept — a device may hold several, each a separate world (spaces split bookkeeping inside one) | **zero** | none, ever |

All three run the same first-run onboarding (profile, language,
country-of-use, optional app lock); conversions between the identity
kinds are product paths (online → offline is Global settings → Go
offline, which adopts the signed-in store; offline → online is #499) —
every new feature must state its fate in both directions.

## 2. Frontend layering

The web app is layered so that everything interesting is a pure
function and everything stateful is thin:

```mermaid
flowchart TD
    SCREENS["features/* screens<br/>(React, testids, i18n EN/NL/TR)"]
    APP["application/* hooks<br/>(useSpaceTransactions, useRecurringOps…)"]
    DOMAIN["domain/* — pure functions<br/>periods · overview · splits · detectRecurring · txFilter"]
    DB["db/ — Dexie schema + Repo<br/>(the ONLY write path)"]
    OUTBOX[("outbox table")]
    ENGINE["sync/engine.ts SyncEngine<br/>HLC clock · debounce · SSE"]
    APIFETCH["lib/api.ts apiFetch<br/>zero-network law lives here"]

    SCREENS --> APP --> DOMAIN
    APP --> DB
    DB -- "every write also appends" --> OUTBOX
    ENGINE -- "flush" --> OUTBOX
    ENGINE --> APIFETCH
    SCREENS -- "liveQuery (reactive reads)" --> DB
```

Key rules:

- **Repo is the single write path.** It stamps every changed field with
  an HLC timestamp and appends an op to the outbox. Screens never touch
  Dexie tables directly for writes.
- **Reads are live.** Screens use `liveQuery`; when sync applies remote
  ops, every open screen re-renders by itself.
- **demo/offline get a `NoopSyncBackend`** — same Repo, same screens,
  the engine simply does nothing, and `apiFetch` *throws* for them so
  no forgotten code path can leak a request.

## 3. The sync protocol (one user, two devices)

Every piece of data belongs to a **space**. Each space has an append-only
op log on the server (`sync_ops`, with a per-space sequence) and a
materialized current state (`entity_rows`) the server keeps by folding
ops in — per **field**, latest HLC wins (LWW).

```mermaid
sequenceDiagram
    participant A as Phone (device A)
    participant S as API + Postgres
    participant B as Laptop (device B)

    A->>A: edit category of tx-42<br/>Repo writes row + outbox op<br/>{fields:{catId}, hlc: t7-A}
    A->>S: POST /sync/{space}/push [ops] (2s debounce)
    S->>S: dedupe by opId · fold per-field LWW<br/>assign seq 118
    S-->>A: {lastSeq: 118}
    S-->>B: SSE "space changed"
    B->>S: GET /sync/{space}/pull?since=112
    S-->>B: ops 113…118
    B->>B: apply per-field LWW into Dexie<br/>liveQuery re-renders open screens
```

- **Offline is the normal case**: ops queue in the outbox for days if
  needed; on reconnect the engine flushes and pulls. Order of arrival
  never matters — HLC per field makes every interleaving converge.
- **A set a person ticks merges tick by tick** (#841): a list in one field
  would let the later device's whole list win, so each member of such a
  set is a field of its own (`accounts/<id>`: 1 ticked, 0 cleared, null
  nobody's word) with its own stamp, on whatever row holds the set; the
  field named after the set says `all` (what comes later included) or
  `some`. A member that was in only because "all" (or its main category)
  held it is written out right *behind* that field's stamp when it lets
  go, so two devices that each take another one out leave both out. The
  mechanism is `domain/tickSet.ts`; the graphs of Trends (`graph` rows,
  read through `domain/graphs.ts`) and a space's own picks on the space
  row use it: the accounts of "All expenses", of the balance band, of
  Safe to spend and of the goals' and the planning pool, the set-asides
  and the main categories switched off (#865). Where "all" is a rule (the
  goals' pool: every savings account), a member's own word counts beside
  the rule (`countsIn`, `ruledWrites`), so a tick on one device and a
  return to the rule on another both stand. The old lists were moved by
  `GraphRowsFold` / `domain/graphFold.ts` and `TickSetsFold` /
  `domain/tickSetsFold.ts`.
- **Other lists of independent answers merge the same way** (#874), a field
  per member on their own row: the payments ignored for a Splitser event
  (`ignored/`, `eventSplit`), the payments and purchases of a goal's
  cash-out (`paidBy/`, `bought/`; the day in `cashedOut` decides for the
  whole, so an undo wins over any pick), the bank rows an entry was taken
  apart from (`notBank/`), the payments a receipt is on (`on/`) and was
  turned down for (`rejected/`). A member can carry a value, null = not
  there: the money a plan gives an unplanned row (`oneOff/<row>`: cents) and
  a declined copy offer (`declined/<id derived from the offer>`: the names
  then on offer). Which payment of a receipt leads is `txId` while the
  receipt is on it, else the first by id (`domain/receiptLink.ts`: never
  read `txId` off the row). An ORDER stays one list, the later one wins
  whole, but its hide switches are ticks beside it (`homeHidden/`,
  `txDetailHidden/`, `segmentHidden/`; `domain/blockOrder.ts`). The old
  lists were moved by `MemberListsFold` / `domain/memberListsFold.ts`: a
  device reads its few rows (space, plan, goal, Splitser link) at every
  start, its transactions and receipt links once per store and once more on
  a confirmed copy (meta key `memberListsMoved`). Another list of
  independent answers goes the same way; exclusive picks (a budget's
  categories) and a record's own content (a payment's parts) do not.
- **Pages by size, not only by count** (#630): a pull answers at most
  1,000 ops and about 2 MB of them, a push carries at most 300 ops and
  about 2 MB — a receipt's photo or invoice is one op (a `receiptFile`
  row), and a thousand of those are no download. The server asks the
  database for the sizes first (`octet_length`, answered from a value's
  header) and then reads only the page it sends; an op larger than a
  page travels alone.
- **New device** (#606): a space the device has no cursor for is taken as
  its rows, not its history — `GET /sync/{space}/bootstrap` hands the
  materialized rows out in pages (2,000 rows or about 2 MB of row data,
  whichever comes first; `after` names the page before). Each row comes
  with the stamp of every field, so the device lays it down by the same
  per-field rule a pulled change follows. The first page names the
  space's head as it stood before the rows were read: once every page
  is in, the cursor is set there and an ordinary pull brings whatever
  was written meanwhile. A snapshot cut short leaves a mark (the head,
  the next page) and goes on from it; a feed read only up to an archive
  point gets `204` and replays its capped history instead, since rows
  as they stand cannot be cut off at that point.
- Deletes are tombstones, so an offline device cannot resurrect a row.
- **Both sides check the version** (#752): a round asks `/health` first and
  syncs only on an answer that fits (`lib/protocol.ts`); no answer is no
  verdict, and the round waits. Every request names the app's protocol in
  `X-Munni-Protocol`, and the sync routes answer `426 client-outdated` to a
  request that names none or one below the server's minimum — the app
  shows its update screen. Rows of a kind a build does not know are
  skipped; the device keeps which kinds it skipped where, and a build that
  knows one pulls those spaces from their start once. A build older than
  that record kept none, so every device also takes the scopes of its
  events from their start one time (`retakeScopesOnce`).

## 4. Two people, one shared space

The server checks membership (`space_members`) on every sync call, but
stays **domain-agnostic** — it stores field bags, it does not know what
a "transaction" is. People-things (friendships, invites, membership,
roles) are classic REST, *not* synced data.

```mermaid
sequenceDiagram
    actor Alice
    actor Bob
    participant S as API

    Alice->>S: POST /spaces/{id}/invites (friend Bob, role contributor)
    S-->>Bob: web push "Alice invited you…"
    Bob->>S: POST /spaces/invites/{id}/accept
    S-->>Alice: push "Bob joined" — open app refreshes member list live
    Bob->>S: bootstrap + pull the space

    par concurrent edits on the SAME transaction
        Alice->>S: push {notes:"dinner", hlc t9-alice}
        Bob->>S: push {catId:"dining", hlc t9-bob}
    end
    Note over S: different fields → both survive.<br/>Same field → later HLC wins, on every device identically.
    S-->>Alice: pull → sees Bob's category
    S-->>Bob: pull → sees Alice's note
```

Editing presence ("Alice is reviewing — view only") rides the same SSE
channel, so two people rarely collide in the first place.

**Deleting a space erases it (#615).** A delete of the space's own row is
the one op the server reads: pushed by an owner, and standing by the merge's
rule (an edit made after it keeps the space), it takes the space out of
reach in the same save — no members, no account attachments, no
invitations — and removes its rows and ops right after (`Sync/SpaceErasure`).
Only the id stays (`ErasedSpaces`), so a device that still held the space
cannot give birth to an empty one with its next push: every door answers it
403 with `space-deleted`, and it drops its copy saying the space was deleted.
The device that deleted it drops its copy once the server stops listing the
space. Anybody else's delete of that row is not applied. An erase a restart
cut short is finished at the next start.

## 5. Bank data path (the connector platform)

Raw bank transactions are **stored once, in Postgres**, as ops in the
account's own **feed space** (`uuidv5("feed:" + IBAN)`). A bank is a
**party of the connector platform** (docs/connectors/, #367/#414): an
open-banking aggregator (GoCardless, Enable Banking — `http` parties the
control plane runs inline, the consent kept by the relay) or a bank the
platform reads through a browser (ING, ASN). The party is only ever asked
for the *delta*; clients never talk to a bank or an aggregator at all —
they sync from our copy like any other space.

```mermaid
sequenceDiagram
    participant CRON as ConnectorScheduleService (hourly tick)
    participant CP as Control plane (the party's adapter)
    participant AGG as Aggregator / bank
    participant PG as Postgres (feed space)
    participant SW as Closed phone (service worker)
    participant APP as Open laptop (SSE)

    Note over CRON: due when the party's interval passed and, where it names one,<br/>03:00 at the BANK's local time (zone from the IBAN's country)<br/>past a rate_limited refusal's retry-after
    CRON->>CP: fetch transactions with the kept consent
    CP->>AGG: the party's own calls (budget reported back as quota)
    AGG-->>CP: bank rows
    CP-->>CRON: normalised records (external_id = the bank's reference, pending: for unbooked rows)
    CRON->>PG: ingest as ops (deterministic ids → re-fetches and reconnects dedupe; pending mirror; prediction overlay per attached space)
    CRON-->>APP: SSE → pull now
    CRON-->>SW: web push "3 new transactions"
    SW->>PG: background pull (pre-sync while awake)
    Note over SW: notification tap opens an app whose data is already there
```

The same deterministic-id trick makes a client-side **CAMT.053 file
import** of the same account merge cleanly with fetched data — the
file never leaves the device; only the resulting ops sync.

**Account tiers** (2026-07): *linked* (open banking) and *imported*
(statement uploads) accounts are user-level feed spaces attached to
spaces per-space (`accountLink`, with a history-from window and
detach); *manual* accounts are space-scoped and are the only tier that
accepts hand-typed transactions. Rows state their tier + provenance
(created here / yours / shared by a member) and last-sync freshness.
Two users consenting to the same IBAN share ONE feed (family
accounts): each consent is independent, fetch quota is spent once, and
one user's cleanup can never revoke the other's access. Imported rows
carry their upload batch (`importBatchId`, `importedBy`) for per-batch
rollback, and a reconcile hands an imported account's edits over to
the bank-fed rows that cover it; what comes next (roles on a shared
account, moving from one feed to another) is #238.

Rate budget math: GoCardless allows ~4 calls/endpoint/day. The nightly
schedule spends **1** transactions + **1** balances call per account per
day (details only on first link), leaving headroom for retries after a
429 deferral; the party reports the allowance it last saw as its `quota`,
which the admin portal and the cockpit show per party.

## 6. Notifications, three ways

| Path | When | How |
|---|---|---|
| **SSE** | app open | `/sync/events` → engine pulls; screens re-render via liveQuery; member lists/invites refresh on the same signal |
| **Web push** | app closed | server → FCM/APNs → service worker shows a localized notification (EN/NL/TR mirrored into worker storage) and pre-syncs the space |
| **Local reminders** | app opening | recurring-cost due-date reminders computed on device — the server never learns your recurring costs |

A notification **click** focuses the open app and posts a whitelisted
`NAVIGATE` message (friend request → Friends, invite → Spaces); a push
that arrives while the app is open is re-broadcast as a window event so
whatever screen you're watching refreshes in place.

## 7. What the server can and cannot see

- It sees space membership, op envelopes (entity name, field bags,
  HLCs) and bank data it fetched itself. That's what sync needs.
- It does **not** interpret finances: no category totals, no budgets,
  no reports server-side. All analysis (overview, recurring detection,
  budgets when they land) is client-side domain code — which is also
  why it works offline.
- Auth: Logto issues OIDC tokens; the API validates the bearer and
  provisions users just-in-time from `sub`. CI/test mode swaps in a
  header (`X-User-Sub`) so e2e can run without Logto.
- Errors: Sentry-protocol → GlitchTip; demo/offline identities send
  nothing, signed-in users queue crash reports offline and flush later.
- Performance (2026-10-09): the same protocol carries sampled traces to
  GlitchTip's Performance view — route-pattern transactions and sync
  rounds on the web, route-template transactions with their queries and
  party calls on the api and the connector — under the same gates, with
  every id scrubbed; what is traced where, the rates, the dev budgets and
  how to read a slow Confirm: [observability.md](observability.md).
- Exchange rates are the one dataset that belongs to nobody: the ECB's
  daily fixings (units per euro, ten decimals, the day and the source)
  in the `ExchangeRates` table, filled by `RatesFetchService` (the full
  history into an empty table, the last 90 days after a start or a
  skipped day, then each day's fixing after 16:30 Frankfurt time,
  asked again every half hour until it is out). All routes are signed
  in and spend from the person's ordinary budget; each currency answers
  from its newest fixing on or before the day, never an older one than
  seven days, so a currency the ECB stopped publishing is absent:
  - `GET /rates` and `GET /rates?date=YYYY-MM-DD` →
    `{ date, base: "EUR", rates: { USD: 1.085, EUR: 1 } }` (numbers);
    404 when no currency answers that day, 502 until the first fetch.
  - `GET /rates/range?from=…&to=…&currencies=USD,TRY` →
    `{ source: "ECB", base: "EUR", from, to, days: [{ date, rates: { USD: "1.085" } }] }`
    (decimal text): every fixing day of the range oldest first, led by
    the one that answers `from` when `from` has none; at most 1,100 days
    and 40 codes, else 400; 503 until the first fetch.
  - The public `GET /health` names the newest fixing day held as
    `ratesDay` (null until the first fetch), so a fill that stopped is
    seen from outside.

## 7b. Connections on your other devices (E2EE, opt-in)

A connection's credential bundle — the sealed session key a party hands
munni through the connector platform (#367, docs/connectors/client.md) —
is device-only by default: the phone keeps it in its encrypted store, the
web keeps it in the tab. The opt-in sync (the SC1–SC3 design, carrying
bundles now) keeps the privacy law intact by making the server **dumb
storage for ciphertext**:

- **CSK** — one AES-GCM-256 *Connection Sync Key* per user, minted on
  the first device that enables the feature. It encrypts every
  connection's bundle before upload and never leaves a device unwrapped.
- **Device keys** — each device holds a P-256 ECDH keypair; only the
  public half is uploaded. The CSK travels between devices ECIES-style:
  an ephemeral keypair agrees (ECDH → HKDF-SHA256 → AES-GCM) with the
  *target's* public key, so only the target's private key can unwrap.
- **Fingerprints** — SHA-256 of the public point, shown as a 6-digit
  code on both screens during approval. The human comparison is the
  defence against the server substituting its own key (MITM).
- **Server surface** (`/me/connection-sync/*`): device registry (public
  key + optional wrap), one ciphertext blob per connection id, and
  DELETEs for revocation. No crypto server-side; nothing stored is
  readable.

### Enrollment & approval

```mermaid
sequenceDiagram
    participant P as Phone (enrolled)
    participant S as Server (dumb storage)
    participant D as Desktop (new)
    D->>D: generate P-256 keypair
    D->>S: register deviceId + publicJwk
    D-->>D: shows 6-digit fingerprint
    P->>S: list devices
    S-->>P: desktop's publicJwk (pending)
    P-->>P: shows the same fingerprint
    Note over P,D: human compares the two codes
    P->>P: wrap CSK to desktop's public key (ECDH+HKDF+AES-GCM)
    P->>S: store wrappedCsk for desktop
    D->>S: poll wrap
    S-->>D: wrappedCsk (opaque to S)
    D->>D: unwrap with private key → CSK
    D->>S: fetch connection ciphertext
    D->>D: decrypt with CSK → the bundle syncs here too
```

### Day-to-day flow

```mermaid
flowchart LR
    A[sign in / a sync rotates the bundle] -->|encrypt with CSK| B[(server: ciphertext per connection)]
    B -->|pull at app open| C[other device]
    C -->|the higher sign-in number wins| D[local connectorConn row + custody]
    E[revoke a device] --> F[server deletes its wrap]
    F --> G[the next rotation leaves the revoked device behind]
```

Loss of *all* devices means the CSK is gone — which loses ONLY the
synced session bundles: financial data, receipts and everything else
live in normal server-side sync and come back with a fresh sign-in. You
sign in to the parties once more. That asymmetry is deliberate — no
escrow, no server-side recovery, no honeypot.

## 8. Activity, admin & the rest of the household

- **Activity history**: a synced per-space `activity` entity records
  who did what (newest 200 rows or 90 days); actors are frozen display
  names + subs so every member's device renders "You" correctly.
- **Admin console** (`apps/admin`): operator-only SPA behind its own
  Logto app + explicit server-side grant list — quota, user diagnosis,
  GDPR deletion, catalog publishing. Shares no code with the member
  app.
- **Connector lab** (`apps/lab`, #441, docs/connectors/lab.md): the
  operator's workbench for the connector platform — parties and their
  health with the kill switch, the fleet and the hosted slots, the
  canaries; the test bench, the recorder and the retention checks
  follow. Same account and admin scope as the console, its own Logto
  app and crash project, a lab subject per operator so nothing it does
  reaches the app.
- **Infrastructure as code** (`infra/`): stack files + bootstrap mint
  secrets, render compose/env, drive Logto (apps, social connectors)
  and DSM reverse-proxy rules; see infra/README.md for the
  zero-to-running checklist. The NAS domain is a repo secret.

## 8b. Where things live

| Area | Path |
|---|---|
| Screens / features | `apps/web/src/features/*` |
| Pure domain logic | `apps/web/src/domain/*` |
| Dexie schema + Repo | `apps/web/src/db/*` |
| Sync engine + HLC | `apps/web/src/sync/*` |
| Service worker | `apps/web/src/sw.ts` (+ `sync/swNotifications.ts`) |
| A browser stuck on an old build: its way out | `apps/web/src/app/newBuild.ts` (the gate's Reload) and `deploy/nginx/shell-rescue.js`, which the web container serves inside `/runtime-config.js` — the one script an old shell still reads from the network |
| API endpoints | `server/src/Munni.Api/*` (vertical slices) |
| Sync fold/merge (C# twin of the client) | `server/src/Munni.Api/Sync/*` |
| Connector relay, ingest + schedule (banks included) | `server/src/Munni.Api/Connectors/*` |
| Exchange rates: the table, its daily fetch and the `/rates` routes | `server/src/Munni.Api/Rates/*` |
| The connector platform (control plane, adapters, agent) | `server/src/connectors/*` |
| Compose stacks + runbook | `deploy/` |
| Docs | `docs/` holds living documentation only; a design lives in its GitHub ticket, and retired design docs stay in git history |

The authoritative sync semantics live in code, twice on purpose:
`apps/web/src/sync/` (TypeScript) and `server/src/Munni.Api/Sync/`
(C#) implement the same per-field LWW fold, and the convergence test
suites on both sides keep the twins honest. The accounts ⇄ spaces
evolution (global accounts, feed attachments, overlays) builds on
exactly the feed-space mechanics described in §5; its original design
doc (`shared-accounts-design.md`) shipped and lives in git history.

---

# Security review (PSD2 lens)

> Originally a standalone review (2026-07-19, v2.19.x), merged here
> 2026-07-23 and re-verified against the shipping code. munni is an
> **account-information consumer** (read-only AIS): it never initiates
> payments and never sees bank credentials — SCA happens exclusively
> at the bank, brokered by a licensed AISP (GoCardless Bank Account
> Data or Enable Banking).

## S1 · The apps in isolation

### S1.1 Web app (`apps/web`) — local-first PWA

```mermaid
flowchart TB
  subgraph Browser["Browser / WebView sandbox"]
    UI["React screens"]
    APP["application layer<br/>(pure orchestration)"]
    DOM["domain layer<br/>(pure functions, fully unit-tested)"]
    REPO["Repo (HLC clock, outbox)"]
    STORE["StorageBackend seam"]
    DEXIE[("IndexedDB (Dexie)")]
    SQL[("SQLCipher via<br/>@capacitor-community/sqlite<br/>(native, encrypted at rest)")]
    ENG["SyncEngine<br/>(push/pull per space, SSE)"]
    SW["Service worker<br/>(precache, Web Push, bg sync)"]
  end
  UI --> APP --> DOM
  APP --> REPO --> STORE
  STORE --> DEXIE
  STORE --> SQL
  REPO --> ENG
  SW -. "mirrored short-lived token only" .-> ENG
```

* **Local-first**: every feature works offline; the server is only a sync
  relay. All writes go through the Repo → outbox → sync engine.
* **Encryption at rest**: on native shells the store runs on SQLCipher
  with a Keychain/Keystore-held passphrase. Browser storage relies on the
  OS user profile sandbox.
* **The phone's store (#739)**: one encrypted database per profile, and
  no second kind to fall back on. Every way back is the same: a base,
  and the changes since laid over it. For an account the base is the
  server; for an offline profile it is a copy of the database on the
  phone, taken before the database opens, once a day and whenever the
  app's build changed, two kept (`db/phoneStore.ts`). The changes stand
  in a small encrypted journal beside the database (`db/storeJournal.ts`):
  triggers note what was touched, `db/storeTender.ts` carries it over,
  checks the day's copy and looks for damage once a day. A rebuilt
  database is made beside the old one and becomes the current one by its
  name (`db/storeFiles.ts`), so a start cut short at any point finds
  either the old or the new one whole; the old file goes when the new one
  has proven itself — a whole sync round, or a copy of it found sound.
* **What can go wrong with it** (`db/storeFaults.ts`): a locked phone is
  waited for; a full one is named and nothing is changed; a key that is
  gone or a damaged file is put right as above; anything else is tried
  once more and then shown with its reason (`app/StoreTroubleScreen.tsx`:
  Try again, Rebuild, a backup file, Diagnose). A new key is never made
  in silence beside databases it cannot open. The key's real state, the
  files and the engine's own words come from the shells' `StoreGuard`
  plugin (`StoreGuardPlugin.swift`, `StoreGuardPlugin.java`); the
  databases stay out of the phone's own backup, which would carry them
  without their key.
* **Phones that ran on IndexedDB** after an earlier build could not open
  their encrypted database are moved at their first start
  (`db/storeReturn.ts`, `db/storeLegacy.ts`): copied whole, read back,
  and the copy in IndexedDB deleted once the new database has proven
  itself. Until it has moved, that copy is the identity's base: the
  person's own "Rebuild" moves what of it reads, and a key the phone
  does not give is replaced when nobody else waits for it.
* **Work that a start was cut short in** is counted or ended
  (`db/storeNote.ts`): a move or a repair that ended the app three times
  is asked about instead of begun again, and an erase that had begun is
  ended by the next start, whichever identity starts.
* **Backup file** (`application/backupFile.ts`, `lib/sealedFile.ts`): an
  offline profile's whole content in one file, encrypted with a password
  (PBKDF2-SHA256 with 600 000 rounds, AES-256-GCM in numbered pieces), so
  it opens on another phone or in a browser. It leaves the device only
  where the person puts it; the kept shop and bank sign-ins are not in it.
* **Start this device afresh** (`application/deviceAfresh.ts`) empties the
  synced tables, the outbox and the sync state in one transaction
  (`StorageBackend.emptySynced`) and lets the ordinary first sync fill
  the copy; what lives on the device alone stays.
* **Device identity (#685)**: a device is one id (`db/device.ts`), the
  node of its HLC stamps and the key of its row on the server; it lives
  in the app's storage. The phone app keeps it a second time in the
  phone's keychain (`nativeKeep` in `lib/platform.ts`) and takes it
  back at the start when the storage holds none, so an iPhone app
  installed again is the device it was. The id in storage always wins
  and overwrites the kept one: a disconnected device, whose id the
  server refuses for good, makes its successor at once. Android keeps
  nothing past an uninstall.
* **Telemetry discipline**: demo/offline identities have a hard
  zero-network gate (enforced at the single `apiFetch` choke point, the
  Sentry `beforeSend`/`beforeSendTransaction` gates and a gated
  transport under the offline queue). Only signed-in users emit crash
  reports and performance traces (`docs/observability.md`).
* **Planning (#128)**: a plan is two synced entities — `plan` (one per
  space × period × kind: actual, sandbox, blueprint; deterministic ids so
  two devices starting the same period converge) and `planSubject` (a
  mirrored budget/recurring/loan/goal, or an own expense subject with
  categories and a target; `fundedCents` is the only money field). The
  arithmetic (`domain/planning.ts`) is pure; `application/planningModel.ts`
  builds one model from the store without React so the screens, the home
  block, the tab dot, the category picker and the service worker alert
  (`sync/swPlanning.ts`) read the same numbers. The sync engine skips ops
  of entities a build does not know, so retiring an entity (allocation,
  topic) never stalls a pull.

### S1.2 Native shells (`apps/native`) — thin Capacitor wrappers

* Same web bundle, packaged; no additional business logic.
* OS integration only: push token registration (FCM/APNs), biometric app
  lock, haptics, camera (receipts), universal links
  (`/gc-callback`, `/splits/join/*`, `/invite*`).
* Keyboard resizes the WebView natively; the webview origin is
  `capacitor://localhost` — cookies/storage are app-sandboxed.

### S1.3 API (`server/`) — .NET 10, vertical slices

```mermaid
flowchart TB
  subgraph API[".NET 10 API"]
    AUTH["JWT bearer auth<br/>(Logto authority, audience-checked)"]
    SYNC["Sync endpoints<br/>(per-space oplog, LWW)"]
    GCE["Connector relay<br/>(/connectors/*: login, sync, lookups)"]
    FETCH["ConnectorScheduleService<br/>(scheduled fetch of kept consents)"]
    SOC["Social (friends, spaces, invites)"]
    PUSHM["PushNotifier<br/>(WebPush + FCM router)"]
    ADMEP["/admin/* (grant-gated)"]
  end
  AUTH --> SYNC & GCE & SOC & ADMEP
  FETCH --> GCE
  SYNC --> DB[("PostgreSQL")]
  GCE --> DB
  GCE --> CP["Connector control plane<br/>(the parties' adapters)"]
  CP --> AISP["GoCardless / Enable Banking / a bank's site"]
  PUSHM --> FCMX["FCM / WebPush"]
```

* **Access model**: every space read/write checks membership; feed spaces
  (raw bank data) are readable only through ownership or an explicit
  attachment (`SpaceAccountLink`), with archived links frozen at a
  sequence ceiling (departed members keep exactly the history they had).
* **AISP credentials** (GoCardless secret, Enable Banking RS256 private
  key) live only in the control plane's configuration (Docker env from the
  NAS `.env`, rendered by the wizard), never in the api's, never in any
  client bundle; the api holds a consent's id and the accounts it reaches,
  sealed by the control plane.
* **Admin surface** is a separate Logto application and additionally
  gated by an explicit server-side admin grant list.

### S1.4 Admin console (`apps/admin`)

Operator-only React SPA: overview, user management (incl. GDPR deletion
and per-user sync-chain diagnosis), the connector parties (the kill
switch, each party's budget, an aggregator's inventory of consents with
revocation), the household agents and canaries, category catalog
publishing. Shares **no code** with the member app and holds no bank data
of its own — everything goes through `/admin/*`.

## S2 · Cross-app flows

### S2.1 Sign-in (OIDC, code + PKCE)

```mermaid
sequenceDiagram
  participant App as Web/native app
  participant Logto
  participant API
  App->>Logto: authorize (code + PKCE, https universal-link redirect on native)
  Logto-->>App: code → tokens (access + rotating refresh)
  App->>API: Bearer access token (audience: munni API)
  API->>Logto: JWKS validation (cached)
  Note over App: token refresh is single-flighted;<br/>only a REJECTED bearer can clear the session
```

### S2.2 Bank consent (read-only AIS; SCA at the bank)

```mermaid
sequenceDiagram
  participant User
  participant App
  participant API as API (relay)
  participant CP as Control plane
  participant AISP as GoCardless/EB
  participant Bank
  App->>API: login at the party (country, the bank from its lookup, return_url = munni /gc-callback)
  API->>CP: the party's adapter creates the consent
  CP->>AISP: create consent, redirect=munni /gc-callback
  CP-->>App: redirect challenge (the bank's page, the reference to expect)
  App->>AISP: user follows the consent page (same tab; the system browser on a phone)
  AISP->>Bank: SCA — credentials + strong auth AT THE BANK only
  Bank-->>AISP: consent granted (90 days, read-only scopes)
  AISP-->>App: redirect to /gc-callback (universal link)
  App->>API: answer the challenge with the landing address
  API->>CP: the adapter completes the consent → the session's material (consent id + accounts, sealed)
  API-->>App: the connection; the relay keeps the consent and fetches it nightly
  Note over API: a rate_limited refusal sets a not-before;<br/>a consent's end at the party goes through the party's logout
```

munni never sees bank credentials; the control plane holds the AISP's
account ids sealed in the session, the api the IBAN and the transaction
data the user consented to. Consents are revocable in-app (the account's
deletion ends the consent at the party) and auto-expire.

### S2.3 Sync (the only data plane)

Per-space append-only oplog; hybrid logical clocks; last-writer-wins per
field. Devices push queued ops and pull since a cursor; membership is
re-derived server-side on every request. Access loss (leaving a space,
revoked share) purges the local copy on the next sync.

### S2.4 Push

Data payloads carry facts, not content decisions; visible text is
localized per device (server-side for FCM, in the service worker for Web
Push). Tokens are stored per user and pruned on 404/410.

## S3 · Security controls, mapped

| Concern (PSD2 / AIS lens) | Control in munni |
| --- | --- |
| SCA | Never performed by munni — delegated to the bank via a licensed AISP. |
| Scope of access | Read-only account information; no payment initiation exists anywhere in the codebase. |
| Consent lifetime | AISP-enforced (90 days); in-app revoke; server cleanup revokes idle consents at the provider. |
| Bank credentials | Never touch munni — entered only on the bank's own pages. |
| AISP secrets | Server-side env only; never in client bundles or the repo. |
| Transport | TLS everywhere (DSM reverse proxy, HSTS); native shells pin to https universal-link origins. |
| Abuse limits | In the API, never at the proxy: a budget per signed-in person (sync, ordinary calls and vendor-backed calls each their own), per operator and per machine caller, and per client address only for callers nobody signed in — the address the environment's own proxy saw (`TrustedProxies`), a forwarded header from anyone else is ignored. A refusal is `429` with `Retry-After`; the app waits it out with its writes still queued. |
| At rest (server) | PostgreSQL on the operator's NAS volume; deletion pipeline erases user data + revokes consents + deletes the IdP identity (prod). |
| At rest (device) | Native: always the SQLCipher store, its copies and its journal with it, passphrase in Keychain/Keystore and out of the phone's backups; app lock via OS biometrics. A backup file of an offline profile is encrypted with the person's own password. |
| AuthN | OIDC code+PKCE via Logto; refresh tokens rotate in the browsers, the phone app's never do (a fixed 90 days — docs/native-auth-popupless.md); audience-checked JWTs; single-flighted refresh to avoid rotation races. |
| AuthZ | Space membership checks on every sync route; feed access derives from ownership/attachment with archive ceilings; admin = separate app + the access token's `admin` scope (a Logto role). |
| Multi-user shared accounts | Each consent lives independently per user; one user's cleanup can never revoke another's access. |
| Telemetry | PII-scrubbed error events only; demo/offline identities emit zero network traffic by construction. |
| Data minimization | Server stores only what sync needs (ops + derived rows); budgets/goals stay client-side interpretation of synced facts; no analytics/tracking of any kind. |
| Auditability | Append-only oplog per space; admin diagnosis surfaces the exact chain (feeds, attachments, consents) per user. |

## S4 · Trust boundaries at a glance

```mermaid
flowchart LR
  classDef boundary stroke-dasharray: 5 5;
  U["User devices<br/>(untrusted network)"]:::boundary -->|TLS + JWT| P["NAS perimeter<br/>(operator-controlled)"]:::boundary
  P -->|mTLS-equivalent secrets| T["AISP / FCM<br/>(contracted third parties)"]:::boundary
  T -->|regulated interface| B["Banks (ASPSP)"]:::boundary
```

Residual risks worth stating honestly: the NAS is a single-operator,
single-node deployment (no HSM, no WAF beyond DSM defaults);
browser-profile storage on the plain web app is not additionally
encrypted; server data is not yet encrypted at rest, one database
role per environment owns the api's, Logto's and the connector's
databases (that hardening is #582); the nightly backups (#581,
`deploy/nas/README.md`) are encrypted but lie on the NAS they back up,
so they do not cover the loss of the NAS itself; and
GlitchTip receives stack traces which could incidentally contain
identifiers if a future code path interpolated them (the current
reporting scope tags are curated to avoid this).

