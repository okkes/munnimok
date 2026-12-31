# The relay

The app never talks to the connector control plane. It talks to the munni
API, and the API's `Connectors/` slice (`server/src/Munni.Api/Connectors`)
carries every call across: it mints the subject, binds sessions to the
signed-in user, passes bundles through memory and back, files what a sync
fetched into the feeds, and bridges the connector's event streams into the
one stream the app already holds. This page is written from that code.

## Configuration (`Connectors:*`)

| Key | Meaning |
| --- | --- |
| `BaseUrl` | The control plane's root on the environment's network. Absent, the relay is not mapped and `/health` reports `capabilities.connectors: false`. |
| `SubjectSalt` | Per-environment secret the user id is HMAC-ed with. Required once `BaseUrl` is set; rotating it severs every connection of the environment. |
| `DevKey` | Development transport: the shared secret sent as `X-Connector-Key`. |
| `M2mAppId`, `M2mAppSecret`, `Audience` | Production transport: a Logto machine-to-machine application minting a client-credentials token for the connector's audience (`Auth:Authority` names the issuer). Required when `DevKey` is empty. The token is minted once and reused until a minute before it expires. |
| `AgentPublicUrl` | Where a household agent dials in from the outside, as the platform publishes it. Absent, enrollment answers a code with no address and the app says household agents are not offered here. |
| `LoginsPerHour`, `SyncsPerHour` | Per-user budgets on the two calls that reach a party (defaults 20 and 60 since 5.7.1: four connections syncing on every app open spent twelve within the hour), on top of the connector's own per-provider interval. |
| `BankRunsPerDay` | #238: the fetch runs a party fetched by the relay alone (server custody: the open-banking aggregators) may make per account and bank day — connect, nightly and older history together (default 4, as few as such banks allow). The API test host raises it, as its stand-in banks hand everyone the same IBANs. |
| `TimeoutSeconds` | One call's ceiling (default 60; a fetch waits at most 25 s at the control plane before it answers 202). |
| `OfferFixtures` | Whether the app's catalogue offers the platform's stand-in parties (`fixture` manifests, the mocks; #526). Off by default: `GET /connectors/providers` leaves them out, `GET /connectors` does not count them, a login or a sync at one answers `unsupported_resource` (404), and the scheduler leaves a kept session at one alone. The lab's bench and canaries reach them through their own door either way. The wizard renders it on for every environment but production (`appChannel` production); the local and test compose files and the API test host turn it on. Each start logs how many people's connections point at a stand-in (a count; nothing is changed). |

A configured relay with a setting that cannot be right (a base URL that is
not one, no salt, half a machine pair) refuses to start with the setting's
name. One whose machine pair has not been written back yet — the platform's
Logto module does that after the environment's first bootstrap — starts
with the relay off and says so in its log; the next start finds the pair.
An unconfigured one is simply absent — never a stand-in.

## What the relay guarantees

- **The subject is minted, never sent.** `u_` + 21 characters of
  base64url(HMAC-SHA256(salt, user id)). The control plane never learns a
  user id, an e-mail or a name.
- **A session route answers only its owner.** `POST login` binds
  `(session, user, provider, connection)` in `ConnectorSessions`; every
  `{sessionId}` route is 404 `unsupported_resource` for anyone else and for
  an id that does not exist — one answer for both. Sync and disconnect are
  bound through the bundle itself (the connector rejects a foreign subject).
- **Bundles pass through memory only** — with one documented exception. The
  two tables the relay owns hold ids, state and references; a test walks
  their properties and the rows after every flow and finds no bundle.
  The exception is a bundle that holds no secret of the person's: a
  household agent's (`secret_custody: agent`) names an agent and a profile,
  an open-banking consent's (`secret_custody: server`, #414) a consent id
  and the accounts it reaches while the operator's key stays in the
  platform's configuration. The relay keeps those on the session row to
  sync unattended ("Scheduled syncs" below); the same scan proves a
  client-custody bundle never lands there. Nothing the relay logs carries
  a body.
- **A lost answer ends no sign-in.** The newest one waits sealed at the control
  plane until a device says it has stored it; this API passes both on and
  writes neither down. A device that comes with an older one is run on the
  waiting one. A ticket the control plane forgot over a restart is asked for
  again within the same sync. Where the relay itself keeps a bundle, it says
  so after a pass nobody watched. A connection that is ending or on hold is
  handed nothing and runs nothing (`ConnectorGate`); a hold leaves the waiting
  copy where it is, so the owner's word is enough to go on.
- **One connection, one row.** The client names a stable `connectionId` on
  every login; a re-login replaces the connection's row, and what the
  connection pulled stays keyed by it (`rcpt:{provider}:{connectionId}:{external id}`).
- **Every document is in this API's casing.** The connector speaks
  snake_case; the relay renders sessions, jobs, challenges, the catalogue and
  the error envelope in camelCase. Data-bearing objects — `config`, `inputs`,
  `params`, `raw` — keep their keys verbatim.
- **Errors keep the connector's envelope and status**:
  `{ error: { code, retriable, userAction, messageKey, detailId, retryAfterSeconds } }`,
  with `Retry-After` when there is a wait. The relay's own refusals speak the
  same envelope: `rate_limited` (429) for the budget, `unsupported_resource`
  (404) for a session that is not yours, `munni_unavailable` (503) when the
  control plane cannot be reached.
- **The live view has buckets of its own** (`ApiRateLimits`): the frame
  poll and the input batches ride `RateLimits:Live:Tokens` /
  `RefillPer10s` (1500 / 400), the pushed stream's OPENS ride
  `RateLimits:LiveStream:Tokens` / `RefillPer10s` (20 / 5) — one
  stream is one request for a whole login, so what is bounded is how often
  one opens (a reconnect after a dropped network), each open holding a
  stream to the control plane. Neither touches the person's other budgets.
  Starting a sign-in or a fetch (`POST …/login`, `POST …/sync`) rides the
  person's budget for costly calls (`RateLimits:Costly`, 30 / 5); a bare
  `429` from that limit reads in the app as `rate_limited` with its
  `Retry-After`, never as a failure.

## Routes (`/connectors`, signed-in user)

| Route | What it does |
| --- | --- |
| `GET /connectors` | what this environment runs: the service descriptor, the provider count, whether household agents are offered |
| `GET /connectors/providers` | the catalogue, with the connector's ETag (send `If-None-Match`, get 304) |
| `GET /connectors/{provider}/options/{field}?q=…` | a `lookup` field's values, listed by the party at connect time (an aggregator's institutions; every other query parameter is context, the step's country) — `{ options: [{ value, label, hasLogo }] }` |
| `GET …/options/{field}/{token}/logo` | the option's logo, vendored by the control plane and kept by the browser for a month; `token` is the value as base64url; anonymous — a public brand image an `<img>` fetches, nothing of anyone's in it |
| `GET /connectors/sessions` | the caller's bindings: session, provider, connection, state, label, times, whether the relay syncs it by itself (`scheduled`, `lastScheduledSyncAt`, `lastScheduleError`) and whether it is on hold after a restore (`held`) |
| `POST /connectors/{provider}/sessions/{sessionId}/confirm` | the owner's word that a connection on hold is still wanted: 204, and it is fetched again. Takes an `Idempotency-Key`; asks the control plane nothing |
| `GET /connectors/accounts` | #524: which account each of the caller's connections reaches — `[{ connectionId, provider, feedSpaceId, accountId }]` from the references the ingest keeps per person (excluded accounts left out). An account row's own `connectionId` names whoever fetched it last, which on an IBAN feed two people connected is not the viewer's; the app files an account under the connection that fetches it from this list |
| `POST /connectors/{provider}/login` | `{ connectionId, inputs?, credentialBundle?, config?, label?, preferAgent?, idempotencyKey? }` → the session view; 200 with the bundle attached, or 202 to follow. `X-Device-Class: native\|web` is honoured; absent, the platform header decides (web bundles live shorter) |
| `GET …/login/{sessionId}` | the view; `bundle` and `bundleNumber` until the device says it has stored them; without either while the connection is on hold |
| `POST …/sessions/{sessionId}/stored` | `{ number }` → 204: the device has stored the sign-in of that number, and the control plane may let its waiting copy go. The number alone travels |
| `POST …/login/{sessionId}/answer` | `{ challengeId, value }` |
| `POST …/login/{sessionId}/cancel` | fails the run in flight |
| `GET …/login/{sessionId}/challenges/{challengeId}/image` | the picture |
| `GET …/challenges/{challengeId}/live/frame?after=n`, `POST …/live/input` | the live view: the newest JPEG frame past `n` (`X-Live-*` headers relayed), the human's taps and keys |
| `GET …/challenges/{challengeId}/live/stream` | #429: the live view pushed. The app holds ONE response here for the whole login; the relay holds one stream to the control plane (`…/live/stream?after=`) and hands each event on as it arrives — so the device talks to this API alone, the control plane and the agents stay on the private network, and the taps still travel through `…/live/input` above. `Last-Event-ID` (or `?after=`) names the picture the app drew; a reconnect gets only a newer one. Frames are re-written from what was validated (`id` = sequence; `{ sequence, width, height, origin?, jpeg }`, nothing else), `: keep-alive` comments are passed on, `end` (`{ code }`) is final; a stream the control plane refuses keeps its status and envelope (404 not yours, 410 over, 400 a `Last-Event-ID` that is not a number). One stream per viewer: a second one for the same user and challenge takes over, and the first is sent `event: superseded` and lets its upstream go (a phone that switched networks; a second tab, which then polls). An upstream silent 30 s is dropped. Headers `text/event-stream`, `no-store`, `X-Accel-Buffering: no`; never a Sentry transaction; opens ride their own rate bucket (below) |
| `POST /connectors/{provider}/sync` | `{ connectionId, bundle, since?, until? }` → resume, fetch every resource the manifest declares, ingest, acknowledge; 200 `{ sessionId, state, ingested, complete, oldest?, session? }` — `complete` is false when the party holds more history than one pass fetches (the adapters walk newest first and cap themselves; the relay runs a resource once per sync), and `oldest` is then the oldest day the pass brought. `until` makes it a pass over older history (#460): only the resources that take an `until` (accounts are all of them already), nothing past the party's floor or before the pass's own `since`, and the pending mirror left alone — the caller passes `until = oldest` (the frontier day is asked again: a cap can cut a day in half) until a pass comes back whole or reaches no further. `session.bundle` only when the provider rotated it, and then the app persists it; 202 `{ jobId, … }` when a fetch outran its window or stopped for a question. #238: a party the relay alone fetches (server custody, the open-banking aggregators) is refused before anything reaches it — 409 `fetched_by_server` (`connect.error.fetched_by_server`, not retriable), as is a collect of one of its jobs |
| `POST /connectors/{provider}/custody` | #238: `{ connectionId, bundle }` → 204. A server-custody consent only a device holds (from before the relay kept every one, or lost at the single delivery) is handed over once: the control plane checks the bundle is the caller's and alive (a resume, nothing fetched), the connection is bound to it and the bundle kept for the scheduler. A binding that already keeps one, or one of another session — a newer sign-in — is left as it is; a party the relay does not fetch answers 400 `invalid_request` |
| `GET …/jobs/{jobId}` | the job's view, without its page of records, with the newest sign-in (`session`) while it waits for a device; refused like a sync while the connection is ending or on hold |
| `POST …/jobs/{jobId}/answer` | `{ challengeId, value }` |
| `POST …/jobs/{jobId}/collect` | `{ bundle, since?, until? }` (the window the sync asked with) once the job succeeded: ingests its page, acknowledges it, then walks on to the resources after the job's — each pass may become a job of its own, answered as 202 with THAT job's view, to follow and collect in turn; 200 with the view, `ingested` (the walk's total) and `complete` once the walk is done; 202 with the job's own view while it still runs. The walk used to end at the collect (2026-10-04: a bank's accounts pass outran its window and the transactions were never asked for) |
| `POST …/jobs/{jobId}/artifacts/share`, `DELETE …/jobs/{jobId}/artifacts` | #441 L1: the person's answer to "report this failure?". A session or job view whose `artifactsJobId` is set says a failed run left a picture that waits on them; yes relays the share under their subject and answers `{ jobId, expiresAt }`, no deletes it (204). Both close the open question on the binding: the relay's scheduler records a failed run's `artifactsJobId` on the row (`PendingArtifactsJobId`) and `GET /sessions` carries it, so the hub can ask for a run nobody was there for |
| `DELETE /connectors/{provider}/sessions/{sessionId}` | `{ bundle?, connectionId? }` → `{ loggedOut, jobId?, reason? }`; the caller's binding row is removed with the connection's account references in the save that writes down the end the control plane is owed, and only then is it asked: 200 with its answer, `reason` `gone` when it no longer had the session, `pending` when it did not end it yet (see "An end that is owed" below); and the reserved rows they tracked go to another live reference of the account or are tombstoned (`ConnectorDisconnector`). Without a binding row — a sign-in that ended took it along — the `connectionId` the app names finds the caller's own references of that connection, unless the caller still has a binding for it under another session. Reaches the control plane with a binding row or without one: a caller must always be able to remove a connection |
| `GET /connectors/private-agents/mine`, `POST /connectors/private-agents/requests`, `DELETE …/requests/{requestId}`, `DELETE /connectors/private-agents/mine` | hosted private agents (#420 A2): the caller's standing `{ offered, free, request?, agent? }` — whether the environment hosts any slot, how many are free, their latest request (`pending`, `approved`, `denied`, `withdrawn`, `released`), the slot bound to them; a request (asking twice is one request; refused where no slot exists or one is already theirs); withdrawing a pending request; giving the slot back (it wipes its profiles before the next person). `DELETE /connectors/agents/{agentId}` on a hosted agent gives it back too — munni's container is never revoked by a user |
| `GET /connectors/agents`, `POST /connectors/agents/enrollment`, `DELETE /connectors/agents/{agentId}`, `GET …/{agentId}/profiles` | the caller's household agents; enrollment answers `{ code, expiresAt, controlPlaneUrl, composeCommand }` — the one line beside `deploy/connectors/household-agent.yml` |

## Scheduled syncs

Client custody syncs only when a device holds the bundle: the app on open,
*Sync now*, after a bank sync. Two custodies are different — a
household-agent party's bundle is a pointer to an agent and a profile on
the person's own machine, an open-banking party's (#414) a consent id and
the accounts it reaches — so the relay keeps those bundles
(`ConnectorSession.KeptBundle`, written at the single delivery and
followed through every rotation) and `ConnectorScheduleService` drives
them the way the api's own open-banking service once did:

- an hourly tick over every kept and active session — and one at once
  when the relay keeps a server-custody consent (#238: the app never
  fetches such a party, so its first fetch is this one; the loop starts
  two minutes after the api); a session runs when
  the provider fetches unattended, its own `min_interval_seconds` has
  passed since the last scheduled run, no `retryAfterSeconds` a
  `rate_limited` refusal set stands (`ScheduleNotBefore`; a refusal without
  one stands down for twelve hours), and — when the party names a
  `preferred_fetch_hour_local` — it is that hour in the bank's zone, from
  the first IBAN the connection reaches (`BankZones`; the party's home
  country otherwise). The fetches declare `X-Connector-Trigger: schedule`,
  so the control plane holds them to the interval as well (a refusal is
  remembered, not fought). A run asks from the day before the session's own
  last scheduled run (`LastScheduledSyncAt`; the connector kit adds the
  settlement lag); a session's first run — a new sign-in or consent makes a
  new session row — sends no `since` and asks the party's floor. A scheduled
  fetch tells each space how many
  booked rows are new to it (push, #610): the rows the feed did not hold
  yet, on an account the space shows, from the day it shows it — a
  reserved row is told when the bank books it, a space the fetch brought
  nothing hears nothing, and neither does a space that was deleted (its
  members and attachments stay on the server); a person's own sync needs
  no push;
- a fetch that became a job is followed for ten minutes and collected
  with the kept bundle (and the next job the collect answers with, and
  the next, until the walk is done); a job that asks a question leaves the session
  `awaiting_input` — the app's card says so and *Sync now* answers it;
- a run that came back partial leaves older history behind
  (`ConnectorSession.BackfillSince/BackfillUntil`, #460): after each run
  that went through, ONE pass over it follows, declared as
  `X-Connector-Trigger: backfill` — the control plane holds those to the
  party's interval on a clock of their own, so a party sees the schedule's
  pass and one older pass per interval. Its refusals leave the
  backfill for the next run; only one the person must act on touches the
  session. For client and agent custody the app does the same right away
  while the person is there (attended: up to ten passes a sync, see
  client.md);
- a shop's older receipts are not a pass of the schedule but a run of the
  control plane ("A shop's older receipts" below); for a shop whose bundle the
  relay keeps, each of these runs starts it again where it stopped;
- a server-custody party (#238: Enable Banking, GoCardless — their banks
  allow as few as four fetches per account a day, and GoCardless counts
  every endpoint) is fetched by this scheduler alone and within a budget:
  every run — the one at connect, the night's, an older pass — counts once
  for every account the connection reaches on the bank's calendar day
  (`BankFetchDays`: provider, account reference, day, count; the bank's
  zone as above, as no party states its window; days past are pruned). A
  night makes ONE run; the older pass is a run of its own in a later tick,
  only after that night's run of the same bank day and only while the most
  any of its accounts spent is under half of `BankRunsPerDay` — so it never
  takes the slots a reconnect needs and never runs in a day before that
  day's night. A night whose accounts already spent the day's budget waits
  for the bank's next midnight (`ScheduleNotBefore`) and logs the counts,
  never the person or the account. A run calls each bank endpoint once:
  the details while unlearned, the balance with the accounts, the
  transactions (adapters.md);
- a refusal the person must act on (`session_expired`,
  `invalid_credentials`, `mfa_failed`, `consent_expired`,
  `unsupported_resource`, `agent_revoked`) drops the kept bundle and marks
  the session `needs_reauth`; `blocked_by_provider` marks it `blocked`;
  every other refusal is kept as `lastScheduleError` and retried next tick;
- what munni's own side broke off (#847, `MunniSide`: no answer from the
  control plane, a 5xx of it without an envelope, a pooled party without an
  agent, the database away) is `munni_unavailable`, never the party's failure:
  the session stays as it is and the same turn is tried again after about one,
  five and fifteen minutes (`ScheduleRetryAt`, `ScheduleRetries`; a cycle that
  could not begin likewise), asking the same days. After the last try the turn
  is spent. A try counts against the bank's day only when it may have reached
  the bank: not when nobody took the request, yes when its answer got lost;
- `GET /connectors/sessions` reports `scheduled`, `lastScheduledSyncAt` and
  `lastScheduleError` per binding.

## A shop's older receipts (#838)

A shop's first fetch asks the last thirty days alone, and the connection is of
use at once. The older receipts follow without the app:

1. **The first fetch.** A sync at a `store` without a `since` is asked from
   thirty days back (`ConnectorHistory.WindowFor`), or, for a connection
   fetched before, from the day before `ConnectorSession.FetchedTo`. It answers
   `complete: true`: what is left is the relay's, not the app's.
2. **The run.** The relay asks the control plane for a history run
   (contract.md, "A history run") down to the party's floor while it still has
   the ticket of that sync. The steps go on in the control plane, newest to
   oldest, whether or not a device is there. The run's id (`HistoryRunId`) is
   the relay's and is stored **before** it asks: when the answer is lost, or the
   relay ends before it comes, the follower asks the control plane for the run
   under that id (at its start and every ten minutes) and the next sync asks
   under the same id, so there is one run and it is read from its first step.
3. **Following it.** `ConnectorHistoryService` looks at every connection with a
   `HistoryJobId` (ten seconds apart while one runs), lands each settled step
   through the ingest, moves `BackfillUntil` down and wakes the spaces it
   touched, so receipts are matched as they land. The day moves only for a step
   whose records are stored and whose window reaches up to it, and a step read
   twice lands on the same receipts. It reads the jobs under the
   person's subject and with `keep_bundle`: **it never holds the sign-in**, and
   the rotated bundle waits at the control plane for a device to store it.
4. **A stop.** A step that fails, or a run that used its ten steps, leaves
   `BackfillUntil` where it is. The next sync that brings the sign-in starts a
   run from there, not sooner than the party's `min_interval_seconds`. A step
   refused for its sign-in marks the session `needs_reauth`; the next sign-in
   of the connection takes the progress over (`TakeOverHistory`).
5. **The end.** `BackfillUntil` null and `HistoryDoneAt` set: no run starts
   again.

`GET /connectors/sessions` carries `history { state, until }` for such a
connection: `filling` while a run goes on, `waiting` until the next sync starts
one, `done` for a day after the last step. A row from before this was kept has no
`FetchedTo`: its first fetch read the whole history, so nothing is read again.

Every shop is client custody, so the relay cannot start a run by itself at
night: that would need the person's sign-in kept here, which "What the relay
guarantees" excludes.

## Bank rows (#414)

Every bank party's rows land through the same ingest, which keeps two
things the api's own bank ingest kept:

- **Pending rows are mirrored, then settled.** A transaction whose
  `external_id` the party prefixed `pending:` lands with `pending: 1`, is
  remembered per account (`ConnectorPendingTxs`), and — once a fetch of
  the transactions resource is complete — every remembered row the party
  no longer reports is tombstoned: booked under a new reference, or
  withdrawn. An incomplete pass settles nothing.
- **The prediction overlay follows the attachment, and it is a floor.** A
  booked row gets a `txMeta` (category, type, `needsReview`) from
  `KeywordPredictor` in every space the account is attached to, written
  once per row and space (the op id is the pair) and stamped with the
  floor clock (`ServerHlc.Floor`): it only fills what nobody said yet, so a
  person's choice — made before the overlay or after it — always outranks
  it. (2026-10-05: stamped with the server's live clock, the first overlay
  the renamed op id wrote re-filed a whole account's history over an
  evening of categorisations; `TxMetaOverlayRepair` runs once per
  database at startup and puts the devices' values back.)
- **An open-banking feed is never overruled.** Enable Banking and
  GoCardless outrank every other party (user rule 2026-10-05). A bank
  login or a statement import that reaches the same IBAN adds its facts —
  the balance, the rows — but never re-stamps whose account it is: the
  row's `provider` and `connectionId` stay the open-banking connection's
  (`ConnectorIngest.FeedRank`), so the account keeps its card and its
  coverage never reads as gone. Another open-banking consent may take the
  stamps over (equal rank). The account op's minute-grained seed is per
  party, so two parties reading one account in the same minute both land.
  On the device, a statement for an account a party feeds asks first: it
  starts unticked with the reason, and the person opts in.
- **The account row names its institution.** An account record's
  `institution` — the value of the party's lookup, an aggregator's
  institution id — lands as the row's `bankId`, so the app shows the
  option's vendored logo on the account row (the anonymous logo route
  above) rather than asking the api's own institutions route.

A feed's deletion reaches the party (`ConnectorDisconnector`): the feed's
account leaves its consent — the consent ends at the party when that was
its last account, and lives on for the others otherwise, the account left
where the party lists it (`ConnectorAccountRef.Excluded`) until the person
connects it again. Deleting the munni account ends every consent.

A removal an older app made, or one that never reached the relay, is
settled at every start (`RemovedConnectionSweep`): only the references
whose connection the person's own feed holds as removed (its `storeConn`
row tombstoned, no live row of it anywhere) and that no binding names. A
binding alone proves nothing either way — an ended sign-in drops it while
the connection waits to be signed in again. A binding such a proven
removal left standing (the person removed the connection while the server
was out of reach, so the scheduler kept fetching it) is ended the way the
relay's disconnect ends one: `ConnectorDisconnector.DisconnectSessionAsync`
signs it out at the control plane with the kept bundle where there is one,
an aggregator's consent ending with it, and forgets the
binding and its references, which retires its source. That runs at every
start (which only writes the end down and waits for nobody) and when the
tombstoned `storeConn` row arrives by `/sync/{space}/push`.
Without a control plane to end it at, the binding is only counted. The
start's log line carries counts only.

**An end that is owed.** Every end of a connection is one path: the save
that forgets the session writes a row in `OwedSteps` (`connector-end`, the
session's id, the bundle the relay kept, never one a device holds), then
the control plane is asked. The row goes when it confirms, or says it does
not know the session. Until then `OwedStepService` asks again: every row
once at a start of the api, then after 2, 4, 8 minutes and so on, six
hours at most. One silence stands for all of them, so a control plane that
is down costs a log line per round; what waits for a day is one error. The
row names a session, so a new sign-in to the same party is not touched.

**On hold.** Where a restore cannot tell which connections were removed
since the backup (a server made anew, a database from before that could
not be read), the api's first start sets `HeldAt` on every connection the
backup holds. Only its owner lifts it (`confirm` above, or a new sign-in
on that connection that went through), or a later start that could read
the database from before.

The save that sets `HeldAt` also owes the control plane a **stop**
(`OwedSteps`, `connector-stop`, on the same rounds as an end): a run over a
shop's older receipts goes on from step to step by itself there, so it has to
be told (contract.md, "Work that is held"). A connection its owner has kept by
the time the stop goes out is not stopped, and one that ended takes its work
along with its end. The row lets go of its run (`HistoryJobId`,
`HistoryRunId`) and keeps `BackfillUntil`, so once it is kept the next sync
starts a run from the last day that is in. Nothing is fetched at the keeping
itself.

**The control plane put back.** Its database can be put back from a backup
under a relay that runs on. `ConnectorRestoreService` asks `GET /v1/restore` at a
start and every minute. A restore that waits there, or a `newest` that lies
before the one kept in `connector-newest` (put back by hand: the relay then marks
it, `POST /v1/restore`), is settled by `ConnectorRestores`:

1. `connector-restore` in `AppSettings` shuts `ConnectorGate` for every
   connection (`munni_unavailable`, 503: it passes by itself).
2. One save settles it. Bound here and active there: it stands. Not bound here:
   removed since, or never bound; its end is owed (`ConnectorEnds`). Bound here
   and not usable there: `needs_reauth`, because the sign-in a device holds opens
   nothing there any more. On hold: stays so; the same id under another person or
   party: put on hold. Every row lets go of its run, and finished account
   erasures ask the control plane once more. `connector-restored:<id>` goes with
   that save, so it happens once.
3. The control plane is released, and the gate opens.

A restart anywhere goes on at the next look. A restore of the relay's own
database settles its own connections first, before the api answers anybody.

`ConnectorGate` is asked wherever a fetch can start: a sync, each resource
of a walk, a job's answer and its collect, a custody hand-over, the
schedule. A session whose end is owed answers as one the control plane
does not know (`unsupported_resource`), one on hold `connection_held` (409).

## Events

Whenever the relay answers with a run still in flight — a login that stopped
to ask, a fetch that became a job — it opens the connector's event stream
for it and republishes every change of the view on `/sync/events` for that
user as

```
data: { "kind": "connector", "provider": …, "sessionId": …, "jobId"?: …, "state": …, "challenge"?: …, "progress"?: …, "error"?: … }
```

never with a bundle or a page of records on it. A client that reads
`/sync/events` for space changes ignores these frames (they carry no
`spaceId`). One bridge per session or job, held at most the control plane's
own ten minutes, gone when the view is terminal. There is no second
EventSource and no per-session stream on the relay.

## Ingest

The server is one more device: every record becomes a sync op with a
deterministic id (`conn:{entity}:{content hash}`), so a re-fetch is a no-op
and a crash between fetch and acknowledgement costs one sync, never a
connection. A page is filed per record by the connector's own id prefix
(`acc_`, `txn_`, `rcp_`, `crd_`, `sdt_`) — a bank's transactions pass
carries its accounts too.

| Record | Lands as | Where |
| --- | --- | --- |
| receipt | `receipt` row: `source` = provider, `date` (the merchant's day), `totalCents`, `currency`, `merchant`, `items` (with `kind` for a line that is not a product), `payment`, `storeRef`, `instanceId` = connection, `documents[]` (`mime`, `filename`, `sizeBytes`, `fileId`) when the manifest offers invoices — what an invoice holds is a `receiptFile` row (`ownerId`, `dataUrl`) written before the receipt that names it (#630) | the owner's store feed (`feed:STORES:{sub}`, registered like `POST /feeds`) |
| account | `account` row: `source: connector`, `provider`, `iban`, `currency`, name and type seeded once, `balanceCents`/`balanceAsOf`, `lastSyncedAt`; a loan's stated terms beside them (below) | the IBAN's feed (co-owned when someone else connected it first and this source is verified; else the person's own copy, below); a card or wallet without an IBAN in a personal `CONN:{provider}:{external id}` feed |
| transaction | `transaction` row: `accountId`, `date`, `amountCents`, `currency`, `merchant`, `description`, `importRef`, `counterIban` | the account's feed; `ConnectorAccountRefs` remembers which feed and row each connector account id maps to, so a job collected later files its rows |
| credit_registration | a liability `account`: type from the registry's kind (instalment → loan, revolving/deferred → credit, mortgage, lease → loan), `originalCents` = the registered amount, `balanceCents` the same while running and 0 (archived) when ended, `paymentCents`/`paymentEvery` when stated, `note` with the registry's own label and arrears code | the personal registry feed (`feed:REG:{sub}`) |
| student_debt | a `loan` account named after the provider: `balanceCents` = the total, `balanceAsOf` = the day interest was calculated to (`as_of`), `originalCents` = what was owed when repayment began, `paymentCents`/`paymentEvery`/`paymentDay` from the instalment and its due day, `interestPctYear`, `note` with the registry's own phase and regime. The sync asks for the `ledger` include, where DUO states its instalment and its booked movements (#566); the movements themselves do not land as transactions | the personal registry feed |

Attaching to a space stays the user's explicit step; ingest never writes a
link and never an overlay.

**A bank loan's terms (#780).** An `account` record may carry `loan`
(`interest_rate`, `original_amount`, `monthly_amount`, `next_payment_due`).
`BankLoanTerms` writes them to `interestPctYear`, `originalCents`,
`paymentCents`/`paymentEvery` and `paymentDay`, and keeps what the bank stated
last in the row's `bankTerms`. A field that is empty or still says that is the
bank's and follows it; any other value was typed by a person and stays.
"No fixed payment" (0) and a plan in another rhythm are left alone, and a due
day that moves up to three days earlier (a weekend) is no new payment day. A
record without `loan` changes nothing.

Every account a page lands also records the fetching person's source for it
in `AccountSources` (feed, account row, person, provider, connection): an
aggregator's consent (`enablebanking`, `gocardless`) is `aggregator` and
verified; any other party is told by the page's or job's `ran_on` —
`environment` is `munni_agent` and verified, `own_machine` is `own_agent` and
asserted, absent is `legacy`. The first verified fetch proves it (`ProvenAt`),
every fetch dates it (`LastFetchAt`); a stronger kind is never downgraded by a
later run elsewhere. A forgotten or swept connection retires its
source (`CountsUntil`) and keeps the row. A statement import — `POST /feeds`
creating a bank account's feed, a push carrying `source: camt053` or
`importBatchId` rows or writing the `:import` account, the watch folder — is
the importer's `file` source. A file or a source with no connection is
`history`.

One account, one primary (#238 stage 8): the first live source is `primary`; a
later one waits as `standby` — a second connection of the same bank, another
party, a co-owner's own — unless it is a stronger kind (aggregator > munni's
machines > the person's own machine > untold) and nobody chose the lead by hand,
or the lead is asserted and it is verified. Only the primary's fetch writes the
account row (balance, stamps) and its transactions; a standby's are left out,
the scheduler never runs a session that only stands by, and a walk skips the
transactions resource for one (its connect-day pass reads the accounts only).
Each switch dates itself: the new primary's rows count from fourteen days
before the old one's last fetch (`CountsFrom`), the old one's to the day of the
switch (`CountsUntil`), and the old one's reserved rows go to the account's
other references. The lead moves when a holder picks a standby
(`POST /feeds/{feed}/accounts/{account}/primary`, an uncapped holder only, a
standby whose session can fetch, never an asserted one beside a verified one
that can), when the primary is removed, and — at the start of every scheduler
cycle — when the primary's session ended (`needs_reauth`, `blocked`, gone) and a
standby's can still fetch. The account row carries what the app shows:
`sources` (the live ones, primary first: id, kind, provider, connection,
role) and `sourceSwitch` (when, why, from, to, `countsFrom`); every fetched
transaction says which connection wrote it (`fetchedBy`), so the app pairs the
two sources' rows of the overlap with the one matcher. A second connection of
the same party no longer ends the first: a renewal signs in on the SAME
connection, and a working consent it renews stays and fetches until the
renewal's first fetch has finished — then it is ended at the party, the
consent with it (`ReplacesSessionId`); an abandoned renewal leaves it as it
was. A start-up fold
(`fold:account-sources:2026-12-10`) records the holders the feeds already had,
asking `POST /v1/admin/sessions/ran-on` where their sessions ran, and logs a
census of counts only.

**Who shares an IBAN's feed.** An IBAN names an account and
proves nothing, so the proof decides (`FeedHolders`): a verified source
(an aggregator's consent, a sign-in on this environment's machines) joins
the IBAN's feed as a holder; an asserted one (the person's own computer, an
untold run) creates the feed when nobody holds it and keeps writing where
the person already is an uncapped holder, and otherwise lands in that
person's own copy of the account — `PersonalFeedSpaceId(iban, sub)`, its
account and rows under `ForkAccountId` / `ForkTransactionId`, which carry the
copy's feed id so a device holding both never takes one row for the other.
When a verified holder arrives, every holder nobody verified is capped at
the feed's head at that moment (`FeedOwners.ReadCapSeq`; an owner among them
hands the feed to the verified holder): pull, bootstrap and `/sync/heads`
hand them nothing past it (heads say `reader`, bootstrap answers 204), their
push is refused read-only, and an attachment they made reads no further.
A space the account is attached to by an uncapped holder reads it as before.
Their own verified source later lifts the cap; a feed whose owner is gone is
taken over by the next verified connection. A holder who removes their own
verified connection keeps reading (the source is retired, not erased).
`POST /feeds` (the statement import) names the feed to write: the IBAN's own
while nobody holds it or the caller holds it uncapped, else the caller's
copy, in one answer shape; a feed nobody holds any more is not claimed by
naming its IBAN. A start-up fold (`fold:feed-read-caps:2026-12-10`, after the
source fold) caps the holders nobody verified beside a verified one at the
last Seq before the connector's first account row, deletes and moves
nothing, and logs counts only.

## Operator (`/lab`, `/control/connectors`, the `admin` scope)

The operator's routes are the connector lab's (#441, [lab.md](lab.md)); the admin portal's Connectors tab hands over to the lab. `GET /lab/ping` is mapped always (403 without the scope); the rest only when the environment runs connectors (404 otherwise), and `GET /lab/me` names the operator's **lab subject** — the pseudonym every lab run belongs to, never the person's app subject.

| Route | What it does |
| --- | --- |
| `GET /lab/status`, `GET /control/connectors/status` | the control plane's status: providers with their health, agents online, the queue, plus `relay.openStreams` |
| `GET /lab/providers`, `GET /lab/providers/{id}` | the catalogue with every manifest and its status beside it |
| `POST /lab/providers/{id}/status` | the kill switch: `{ state: healthy\|degraded\|paused\|retired, reasonKey? }`; the operator and the reason go to the server log |
| `GET /lab/agents`, `DELETE /lab/agents/{id}` | every household agent, whoever owns it; revoke any |
| `POST /lab/agents/enrollment` | a one-time enrollment code under the lab subject with the household compose line — the operator's own test machine |
| `GET /lab/private-agents`, `POST …/requests/{id}/approve`, `POST …/requests/{id}/deny`, `POST …/{agentId}/release` | hosted private agents (#420 A2): `{ total, free, slots: [{ agent, subject?, who? }], requests: [{ id, subject, who?, state, createdAt, decidedAt?, agentId? }] }` — every slot with who holds it (the relay maps each pseudonymous subject to the user's name or e-mail; the control plane never learns it), every open request and the last month's decisions; approving binds the oldest free slot (online, unbound, wiped) to the asker and answers `agent_unavailable` when none is; taking a slot back expires the sessions pinned to it and asks the agent to wipe |
| `GET /lab/canaries` | the operator's own connections that prove a party still works |
| `POST /lab/canaries/{id}/run` | L1: the canary now; the view names the job to follow (the control plane's envelope when it cannot: no canary, a run in flight, a paused party) |
| `GET /lab/jobs`, `GET /lab/jobs/{id}` | L1: the control plane's history with the query passed through (`provider`, `session`, `state`, `kind`, `trigger`, `code`, `since`, `before`, `limit`) plus `user=<sub>` — turned into that person's subject, 404 for nobody — and `who` on every row: the pseudonym mapped back to the person's name or e-mail, computed per call and stored nowhere; the lab's own runs map to nobody |
| `GET /lab/jobs/{id}/artifacts/screenshot` | L1: the picture a failed run left, once the person reported it (or the lab's own run's); the envelope otherwise, never cached |
| `GET /lab/jobs/{id}/trace`, `GET /lab/jobs/{id}/trace/digest.md`, `DELETE /lab/jobs/{id}/trace` | L3: the run's recording camelCased for the lab (`entries[].atMs`, `resourceType`, `bodyTruncated`, `cookies[].valueHash`), its digest as `text/markdown` passed through untouched, and the delete (204; the control plane's envelope otherwise); `trace` on every `/lab/jobs` row summarises it |
| `GET /lab/health` | L1: per-party health — the month's runs by outcome, code and trigger, the people affected, the sessions by state, the canary, the reports to read and the pictures awaiting a person |
| `GET /lab/bench/sessions` | L2: the operator's lab sessions — `{ sessionId, provider, label, state, hasBundle, preferAgent, createdAt, lastUsedAt, lastError }`, never the bundle. The LAB SUBJECT carries the control plane's canary marker (`canary:u_…`), so a session's bundle — sealed for that subject — is the one a canary can be made of |
| `POST /lab/bench/{provider}/login` | L2: `{ inputs?, config?, label?, credentialBundle?, preferAgent?, record? }` (L3: `record` asks the control plane to record the run) → the session view (200 settled, 202 to follow) with every bundle stripped; the relay keeps the session as a `LabSession` row (the operator's own account at the party, the one class of bundle the relay holds for the operator) and sends `X-Connector-Trigger: lab`; no binding, no budget, no event bridge |
| `GET /lab/bench/{provider}/login/{sessionId}`, `POST …/answer`, `POST …/cancel`, `GET …/challenges/{id}/image`, `GET …/challenges/{id}/live/frame?after=n`, `POST …/challenges/{id}/live/input` | L2: the run followed, answered, cancelled; the picture; the live view's frames (`X-Live-*` passed through, 204 while nothing moved) and inputs — for the operator's own lab session only (404 otherwise); the bundle is kept on its single delivery |
| `POST /lab/bench/sessions/{sessionId}/fetch` | L2: `{ resource, params?, record? }` (L3: `record` records the run) → the control plane's one-shot fetch with the kept bundle (`:fetch`), answered as the page (`accepted: false`, `data`, `cursor`, `complete`, `notes`; the records camelCased, nothing ingested, a rotated bundle kept) or 202 `accepted: true` with the job to follow; a refusal that kills the session (`session_expired`, …) drops the bundle and marks it `needs_reauth` |
| `GET /lab/bench/{provider}/jobs/{jobId}`, `POST …/answer` | L2: the job as the lab subject sees it — the page once succeeded (a rotated bundle kept), its question answered |
| `POST /lab/bench/sessions/{sessionId}/canary` | L2: `{ resource, intervalMinutes ≥ 15 }` → `PUT /v1/admin/providers/{id}/canary` with the lab subject and the kept bundle; the lab session row goes (the canary holds and rotates the bundle from then on) |
| `DELETE /lab/bench/sessions/{sessionId}` | L2: the control plane's disconnect with the bundle (an upstream sign-out where the party allows it), then the row is forgotten |
| `GET /lab/jobs/{id}/scaffold?provider=&name=&product=&country=` | L5: the new-service scaffold from a recording — the trace and its digest read from the control plane, turned into a manifest stub, the OBSERVED options (every host and path seen, with what was observed in the doc comments), an adapter stub with a TODO per call, the JSON answers as redacted fixtures, a test skeleton wired to them, a README that says where to register it, and `digest.md`; zipped at their repo paths (`application/zip`, `<provider>-scaffold.zip`). `provider` kebab-case, `name` PascalCase, `product` shop/bank/registry, `country` ISO-3166 alpha-2 (400 otherwise); the control plane's envelope when the job has no recording |
| `GET /lab/bench/retention/runs`, `POST …/runs`, `GET …/runs/{id}`, `POST …/runs/{id}/steps`, `POST …/runs/{id}/finish`, `DELETE …/runs/{id}` | L4: the retention bench's reports, the operator's own (`LabRetentionRun` in `Munni.Api.Lab`, migration `LabRetentionRuns`): a run is `{ provider, resource, agentId?, agentName?, label? }` → `{ id (lrr_…), state: running, steps: [] }`; a step `{ name, state ∈ running/pass/fail/skip, detail?, jobId?, sessionId? }` is written in the order taken and replaced by name (409 once the run ended, at most 32); `finish` is `{ state ∈ passed/failed/aborted }`; the list is newest first, a hundred at most. The lab drives the scenario itself through the bench's routes — sign in on the pinned agent with `record`, fetch, read `/lab/agents`, fetch again and read `/lab/jobs?session=…&kind=fetch`, release the hosted slot and poll the wipe — and writes each verdict here |
| `POST /lab/bench/explore` | L3: `{ url, label?, preferAgent? }` → a sign-in to the control plane's own `explore` provider (operator-only, the lab trigger) with the address as its one input and `record` on: a browser on a fleet agent opens there, the lab's live view drives it with the navigation vocabulary (`navigate`, `back`, `reload`), `done` ends the run; the session is a lab session like any other, the recording lands in the job history. The address must be absolute http(s) (400 otherwise); the agent refuses a private host at run time |
| `GET /lab/providers/{id}/remote-consents`, `DELETE …/remote-consents/{consentId}` | what the operator's account at the party holds (#414): every consent with `origin`, `status`, `reference`, `accountCount` — foreign environments' and legacy ones included — and a revoke, logged with the operator |
| `GET /lab/users/{sub}/sessions` | one user's bindings — the same rows `GET /admin/users/{sub}/diagnosis` now carries as `connectorSessions` |

In production the machine token the relay mints must carry the control
plane's admin scope (`connector:admin`) for these routes; the platform (M2)
grants it to the M2M application.

The admin portal renders these routes on its **Connectors** screen (M6): the
status tiles, every party with the kill switch (pause and resume in one tap,
retire behind the party's id typed — it expires every live session), every
user's agents with revoke, the hosted private agents (requests to approve or
deny, slots with who holds them and a take-back), the canaries; the user
diagnosis lists a user's bindings. The control cockpit's Health page asks the control plane's `GET /v1/health/ready`
(no credential: the database answers yes or no, one of the environment's own
pooled agents is online yes or no; `/v1/health` stays liveness alone). It renders `GET /control/connectors/status`
read-only. Where an environment runs no connectors the routes are not mapped,
the request lands on 404, and both consoles say so.

## Tests

`server/tests/Munni.Api.Tests/Connectors/` boots the real control plane
in-process — `Connector.Kit.Hosting` with every shipped pack, Sqlite,
development auth — behind the relay's HttpClient, and drives the mock
providers through the relay: the catalogue and its ETag, login and binding,
a stranger's 404s, receipts, bank and registry syncs into the feeds, the
captcha and SMS flows with their events, the slow fetch as a job, the
two-factor fetch answered through the job, the kill switch, the fleet, the
enrollment command, the budget, and the write-path scan.
