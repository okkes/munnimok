# The HTTP contract

The authoritative document is the one the control plane serves:
`/openapi/v1.json`, browsable at `/scalar`. This page is the reading guide —
the conventions the document cannot say — and it is tested against the
document by `Connector.Api.Tests/ApiDocumentTests`.

Everything is JSON in `snake_case`; enums are lower snake strings; nulls are
omitted.

## Headers

| Header | Direction | Where | Meaning |
| --- | --- | --- | --- |
| `Authorization: Bearer …` | request | every `/v1` route, production | the consumer's machine token (see architecture: security) |
| `X-Connector-Key` | request | every `/v1` route, development | the shared secret, when one is configured |
| `X-Connector-Subject` | request | every route naming a session, job, ticket or agent; optional beside a body `subject`, and must then agree | the user the call is made for — opaque to the connector |
| `X-Connector-Ticket` | request | `GET /v1/{provider}/{resource}`, `…/ack` | a ticket from `sessions/resume` |
| `X-Connector-Trigger` | request | login, fetch | `user` (default), `schedule` (held to the provider's `min_interval_seconds` since the session's last scheduled fetch — each session its own clock, a login the subject's), `backfill` (a schedule's pass over older history, #460: held to the same interval on a clock of its own), `history` (fetch only: the older records of a new connection, see "A history run") or `lab` (the operator's own run; honoured for the admin scope only, and the one trigger that may carry `record`) |
| `X-Device-Class` | request | login | `native` (default) or `web`; web bundles live shorter |
| `Idempotency-Key` | request | login, a history run | a repeated login with the same key for the same subject returns the same session; a history run asked for again under its id (64 characters at most) is the run that exists, also after it ended or the control plane restarted |
| `X-Manifest-Version` | response | the routes that read a provider's manifest: login, session view, resume, disconnect, fetch, ack, job view | which contract version of that provider answered |
| `ETag` / `If-None-Match` | catalogue | `GET /v1/providers`, `/v1/providers/{id}` | the catalogue changes on a deploy or a health change; revalidate instead of refetching |

## Routes

### Consumer, `/v1`

| Route | What it does |
| --- | --- |
| `GET /providers`, `GET /providers/{id}` | the catalogue: every manifest with its health grafted on. A `fixture: true` manifest is the platform's own stand-in party (the mocks, #526): served like any other — tests and the lab's bench run the protocol through it — and left out by a consumer of what it offers people |
| `GET /status` | providers (each with `quota` — `limit`, `remaining`, `reset_at`, `seen_at` — when the party last said something about its budget, and `inventory: true` when it keeps an inventory at the operator's account, the only parties `GET /admin/providers/{id}/remote-consents` answers for), agents online/revoked, queue depth |
| `GET /{provider}/options/{field}?q=…` | the values of a `lookup` field, listed by the party at connect time (an aggregator's institutions); every other query parameter is context (the step's country); `{ options: [{ value, label, has_logo }] }` |
| `GET /{provider}/options/{field}/{token}/logo` | the option's logo, vendored by the control plane once and cached for a month; `token` is the option's value as base64url (a party may name an option `ASN Bank\|NL`); 404 when the party has none |
| `GET /health` (anonymous, outside the group) | liveness |
| `POST /{provider}/login` | start a session: `subject`, `inputs` or a `credential_bundle`, `config`, `consent`, `prefer_agent`, `label`, `record` (#441 L3: the run's browser and HTTP calls are recorded, redacted, for the operator; `invalid_request` on any trigger but `lab`) → 200 with the session (active, bundle attached) or 202 to follow. An operator-only provider (`operator_only` on the manifest; the lab's `explore`) answers the lab trigger alone — `unsupported_resource` otherwise — and is left out of `GET /providers` |
| `GET /{provider}/login/{sessionId}` | the session view; `bundle` with its `bundle_number` until that is said to be stored |
| `GET /{provider}/login/{sessionId}/events` | the same view as server-sent events until terminal or active; never carries the bundle |
| `GET …/challenges/{challengeId}/image` | a challenge's picture (PNG) |
| `POST /{provider}/login/{sessionId}/answer` | `challenge_id`, `value` |
| `POST /{provider}/login/{sessionId}/cancel` | fails the run in flight |
| `GET …/challenges/{challengeId}/live/frame?after=n`, `POST …/live/input` | the live view: newest JPEG frame past `n` (long poll), the human's taps and keys (`move`, `down`, `up`, `scroll`, `text`, `key`); #441 L3 adds `navigate` (`url`: http(s), a public host, no user-info), `back` and `reload` — refused as a whole batch on every run but an `explore` run's, where the operator drives their own browser |
| `GET …/challenges/{challengeId}/live/stream?after=n` | #429: the same frames pushed — `text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no`; `retry: 1000` on open, then one `event: frame` per picture (`id` = its sequence, `data` = `{ sequence, width, height, origin?, jpeg }` with the JPEG in base64), a `: keep-alive` comment after `LiveStreamKeepAliveSeconds` (10) of quiet, and `event: end` + `{ code }` (`challenge_expired`) when the view is over — the run is re-read every second and at once when its job's entry is dropped. `Last-Event-ID` (or `after`) resumes: only a picture newer than it is sent, no backlog. Refused before the first byte exactly as the poll (410 `challenge_expired`, 400 `unsupported_resource`); held at most `LiveStreamSeconds` (600) and to the challenge's expiry. The consumer is munni's API, never a device |
| `POST /{provider}/sessions/resume` | `subject`, `bundle` → a ticket (15 min) |
| `POST /{provider}/sessions/{sessionId}/stored` | `number` → 204: the caller has stored the sign-in of that number, so the waiting copy goes unless it is a newer one ([architecture.md](architecture.md), "The newest sign-in waits until it is stored") |
| `DELETE /{provider}/sessions/{sessionId}` | disconnect, with an optional `bundle` for the upstream logout |
| `POST /{provider}/sessions/{sessionId}/stop` | `before` → 204: munni's server put the connection on hold. See "Work that is held" |
| `GET /restore`, `POST /restore`, `POST /restore/{id}/release` | what the two sides say to each other after this database was put back from a backup; no subject. See "Work that is held" |
| `GET /{provider}/{resource}?…` | fetch with a ticket: 200 data page, 202 job handle, or a challenge; a fetch of a resource already in flight for the session is handed that job's 202 instead of a second run (prod 2026-10-06: a phone reopening the app queued four Amazon fetches behind one another) |
| `POST /{provider}/{resource}:fetch` | one round trip: `subject`, `bundle`, `params`, `record` (#441 L3, the lab trigger only) |
| `POST /{provider}/{resource}/ack` | `cursor` → purges the staged rows up to it |
| `GET /{provider}/jobs/{jobId}`, `…/events`, `POST …/answer` | following a fetch that did not finish inside its window; identical contract to a login. `session` (`bundle`, `number`, `rotated`) carries the newest sign-in until it is said to be stored; `?keep_bundle=true` leaves it out, for a caller that keeps none; a succeeded step of a history run carries `history` |
| `GET /{provider}/history/{runId}` | what became of a history run whose start was never answered: its first step, or `unsupported_resource` when the person has no run under that id |
| `POST /{provider}/jobs/{jobId}/artifacts/share`, `DELETE /{provider}/jobs/{jobId}/artifacts` | #441 L1: what a failed run left behind — the last picture of the page (never taken while a secret field holds content) and a digest of the page's shape — is the person's to give. A session or job view whose `artifacts_job_id` is set says a picture waits on their answer; yes retains it for the operator for a month (`{ job_id, expires_at }`), no deletes it, no answer within two days deletes it too, and a disconnect takes the open question with it. Both go through the same subject join as the view |
| `GET /agents`, `POST /agents/enrollment`, `DELETE /agents/{agentId}`, `GET /agents/{agentId}/profiles` | the caller's household agents: list, mint an enrollment code (`subject`, `name`), revoke, profile health — a hosted slot in the caller's list (`hosted`, `bound`) is given back by the delete, never revoked |
| `GET /private-agents/mine`, `POST /private-agents/requests`, `DELETE /private-agents/requests/{requestId}`, `DELETE /private-agents/mine` | hosted private agents (#420 A2): the caller's standing (`offered`, `free`, `request`, `agent`), a request (`subject`; asking twice is one request; refused where no slot exists or one is already theirs), withdrawing a pending one, giving the slot back |

### Operator, `/v1/admin` (admin scope)

| Route | What it does |
| --- | --- |
| `POST /providers/{id}/status` | the kill switch: `state` (`healthy`, `degraded`, `paused`, `retired`), `reason_key`; retiring expires every session |
| `GET /providers/{id}/remote-consents`, `DELETE /providers/{id}/remote-consents/{consentId}` | what the operator's account at the party holds (an aggregator's every consent, with `origin` — the environment that made it — `status`, `reference`, `account_count`) and a revoke for each; `unsupported_resource` for a party that keeps no inventory |
| `GET /canaries`, `PUT /providers/{id}/canary`, `DELETE /providers/{id}/canary` | the operator's own connections that prove a provider still works |
| `POST /canaries/{id}/run` | #441 L1: the canary now, not on its next due minute — the view names the job to follow; refused while its last run is still in flight or the provider is paused |
| `GET /jobs`, `GET /jobs/{jobId}` | #441 L1: the history, newest first, narrowed by `provider`, `subject`, `session`, `agent` (#441 L4: the machine that ran it, kept on the row as `agent_id` after the lease ends — the inline runner is `agt_inline`), `state`, `kind`, `trigger` (`user`, `schedule`, `lab`, `canary`, `none`), `code`, `since`, `before` and `limit` (100, up to 500; `truncated` says when the limit cut the list); every column that says what happened — the progress, attempts, the agent, the error with its operator detail, the notes, the validated params and config, what it left behind (`artifacts`: `none`, `pending`, `retained`, with `dom_digest` and `has_screenshot` once retained) — and none of the ones that say what was typed: inputs and material have no field on this view |
| `POST /sessions/ran-on` | `session_ids` (at most 500) → `{ sessions: [{ session_id, ran_on? }] }`, every asked session once: `own_machine` when any of its succeeded runs was on a machine a person enrolled, `environment` when every one was the platform's own, absent when none tells (no succeeded run, a machine whose enrolment names nobody, an unknown session). For a consumer placing runs it collected before results carried `ran_on` (see Records) |
| `GET /jobs/{jobId}/artifacts/screenshot` | the picture a failed run left, once retained (PNG, never cached); `unsupported_resource` while pending, once declined, or when none was taken |
| `GET /jobs/{jobId}/trace`, `GET /jobs/{jobId}/trace/digest`, `DELETE /jobs/{jobId}/trace` | #441 L3: a run's recording — the trace as JSON (`entries[]` with `seq`, `at_ms`, `kind` ∈ navigation/request/response/console/dom/note, `via` ∈ browser/http, method, url, status, `resource_type`, `content_type`, size, `headers[]`, a text body cut at 64 KiB, a document snapshot cut at 256 KiB; `cookies[]` as name, domain, path, flags, expiry, `value_length` and `value_hash` — never a value; `truncated`/`dropped` when the book ran out of room), `digest.md` as `text/markdown` (pages, the calls worth reading with the shape of every JSON answer, forms by field name, the jar, the console), and the delete (204, 404). Every header, field and query value whose name says secret reads `«redacted:n»`; every value the run was handed as a credential or session material is masked wherever it appeared. Kept `ArtifactRetentionDays` (30), then swept; `trace` on the job view summarises it |
| `GET /health` | per-provider health off the month's jobs: windows `24h`, `7d`, `30d` with outcomes, open runs, failures by code, runs by trigger and the people affected (distinct sessions of people's runs that failed — lab and canary runs are the operator's); the last success and failure, sessions by state, the canary's last word, the reports to read and the pictures still waiting on a person |
| `GET /agents`, `DELETE /agents/{agentId}` | every agent, whoever owns it, with `capabilities` as it last claimed them (#441 L4: the parties and runtimes it serves, its egress, its concurrency); revoke any |
| `GET /private-agents`, `POST /private-agents/requests/{requestId}/approve`, `POST …/deny`, `POST /private-agents/{agentId}/release` | the hosted slots (`total`, `free`, `slots[{agent, subject}]`) and the requests (pending first, a month of decisions); approving binds the oldest free online wiped slot to the asker (`agent_unavailable` when none); taking a slot back expires the sessions pinned to it and asks the agent to wipe |

### Agent, `/agent/v1` (agent token)

| Route | What it does |
| --- | --- |
| `POST /enroll` | `code`, `name`, `capabilities` → `agent_id`, `token`, `heartbeat_seconds`; the code authenticates this one call |
| `POST /heartbeat` | capabilities, profile health, running count, `reset_done` → lease TTL, `revoked`, `reset_profiles` (a released hosted slot wipes every browser profile, keeps serving and answers `reset_done` on its next beat; asked until it does), the control plane's `catalog_digest` (the agent-served digest: the parties an agent can be leased, raw stripped — never the catalogue's own, which moves with the inline parties and the raw offer) |
| `POST /jobs/lease` | long poll for a job matching the agent's capabilities, or 204 |
| `POST /jobs/{jobId}/renew`, `/progress`, `/challenge`, `GET /jobs/{jobId}/answer`, `POST /jobs/{jobId}/result`, `/fail` | the job's life. A 200 to `/result` is the acknowledgement: until then the agent keeps the result (in memory, thirty minutes, eight results or 32 MB at most) and offers it again; a job that has ended answers 200 as well and changes nothing. After a start or a standstill the control plane takes no lease back for one lease's length |
| `POST /jobs/{jobId}/live/frame`, `GET /jobs/{jobId}/live/input?after=n` | the live view from the agent's side |
| `POST /jobs/{jobId}/trace` | #441 L3: the run's recording, JSON (`Content-Encoding: gzip` honoured), posted while the job is still leased and before its result or failure; kept only for the operator's run (the lab's, a canary's) — answered `{ entries, bytes }`, zero when dropped; past `MaxTraceBytes` (8 MiB packed) it is refused. A leased job's `record` flag is what starts the recording on the agent |

## Errors

Every failure is one envelope:

```json
{ "error": { "code": "rate_limited", "retriable": true, "user_action": "wait",
             "message_key": "connect.error.rate_limited", "retry_after_seconds": 3540 } }
```

`message_key` is what the consumer localises; `detail_id` names a log entry
for an internal failure; nothing in the envelope is prose. The table is the
kit's `ErrorCatalog`:

| `code` | HTTP | retriable | `user_action` |
| --- | --- | --- | --- |
| `invalid_credentials` | 401 | no | `reauth` |
| `session_expired` | 401 | no | `reauth` |
| `mfa_failed` | 401 | no | `reauth` |
| `mfa_timeout` | 408 | yes | `retry` |
| `challenge_expired` | 410 | yes | `retry` |
| `blocked_by_provider` | 403 | no | `wait` |
| `provider_changed` | 502 | no | `wait` |
| `provider_unavailable` | 503 | yes | `retry` |
| `rate_limited` | 429 | yes | `wait` |
| `agent_unavailable` | 503 | yes | `start_your_agent` |
| `agent_revoked` | 403 | no | `reconnect` |
| `unsupported_resource` | 400 | no | `none` |
| `invalid_request` | 400 | no | `none` |
| `consent_expired` | 403 | no | `reconnect` |
| `reconciliation_failed` | 502 | no | `wait` |
| `work_held` | 503 | yes | `wait` |
| `internal` | 500 | yes | `retry` |

A thing that is not the caller's — somebody else's session, job, ticket or
agent — is `unsupported_resource`, exactly as a thing that does not exist.

## Challenges

A challenge is the provider asking the human something. `type`:

| `type` | The human… | `answer_kind` |
| --- | --- | --- |
| `mfa_code` | types the code from an SMS, an e-mail or an authenticator (`delivery`, `length`) | `text` |
| `code_display` | reads a code shown here and types it somewhere else | `text` (acknowledgement) |
| `qr_display` | scans a picture with the provider's app | passive |
| `app_approval` | approves in the provider's app; the agent waits | passive |
| `image` | looks at a picture and answers — a captcha, a "pick the taxis" grid | `text`, or `taps` (`tap.v1:x,y;x,y;submit`, fractions of the picture) |
| `select_option` | picks one of `options` | `text` (the option's value) |
| `redirect` | finishes something at `url` and comes back (`return_pattern`) | `text` |
| `live_view` | drives the provider's own page through a relayed picture | the frame and input routes |

Every challenge carries `expires_at`; the agent waits for the answer up to
it. A challenge nobody answered fails the job with the reason its agent
reports, for which an agent still at work has a minute
(`Timeouts:ChallengeReportSeconds`); without a report the job fails
`challenge_expired`.

## Records

A fetch page is `{ resource, data: { items: [...] }, cursor, complete, notes,
session?, ran_on? }`. `ran_on` says where the run ran, read off how its machine
was enrolled and never off the class an agent declares on its heartbeats:
`environment` (the control plane's inline runner, the operator's fleet, a
hosted private slot) or `own_machine` (an agent a person enrolled with their own
code); absent when the run reached no machine or the machine's enrolment names
nobody. A job view carries the same field for its job, a session view for the
session's latest run. Items are the kit's normalisation records, one shape per
resource as the catalogue's `returns` says: `account`, `transaction`,
`receipt` (lines, totals, an optional invoice document), `credit_registration`
(BKR), `student_debt` (DUO). Their schemas are in the OpenAPI document under
`components/schemas`. Amounts are minor units with a currency; hashes make
a record stable across fetches so a consumer can reconcile. A record's
`external_id` is the party's id within one session; an `account` may also
carry `identity`, the party's name for the account across consents (Enable
Banking's identification hash, #491) — a consumer keys a card or wallet
without an IBAN on it, or a new consent of the same wallet reads as a new
account.

A receipt line is `name`, `kind` (`product`, `fee`, `deposit`, `discount`,
`adjustment`, `unattributed`), `quantity`, `unit_price`, `total` and an
optional `discount`, plus three optional fields:

- `product_id` — the shop's own id for the **product**, the same on every
  order that holds it; never an order-line id. Trimmed, at most 64
  characters, only letters, digits and `. _ : / -`; anything else is no id.
  An adapter states it only where a recorded payload shows the field is the
  product's, because a consumer may share what it learns about a product
  between everyone who bought it.
- `quantity_unit` — what `quantity` counts: `kg`, `g`, `l` or `ml`, with
  `quantity` the weight or volume itself; absent means pieces. Stated only
  where the shop states it.
- `unit_price_exact` — the price per unit in whole units of the currency, as
  text (`"1.859"`), only where the shop states it finer than the currency's
  minor unit; `unit_price` beside it is the rounded one, or absent where the
  reader takes no such figure for an amount. A line total that is worked out is
  quantity times the exact price, rounded once.

A line without them is written exactly as before, and its receipt keeps the
same `content_hash`; a line that gains a `product_id` or a `quantity_unit` moves
the hash, so a consumer that keys on it takes the line in again. A line that
gains `unit_price_exact` does not, nor does a total worked out from it: a receipt
fetched before the field existed stays the same receipt.

Every money figure of a receipt (its `total`, a line's `total`) is one of
three kinds, and a consumer must keep them apart:

- **confirmed** — the party states it (the shop's own total, a printed line
  price): the figure, with `total_is_derived` false or absent.
- **estimated** — worked out, not stated: the receipt's `total` summed from
  its lines where the shop states none, or a line's `total` as quantity times
  unit price. The figure, with `total_is_derived: true` on the receipt or on
  the line.
- **missing** — not known: the source holds none, or it could not be read
  without guessing. The field is absent; it is never sent as zero and never
  guessed. A line whose price is missing is still sent, for its name.

A receipt is sent whenever it proves a purchase (a merchant and a date), even
with a missing total; it then states its `currency` where the source does.
Where both `currency` and `total` are present they agree; the control plane
stages a contradicting `currency` as the total's. `reconciled` is a verdict on
a check: present only when the total is confirmed and every line has a price
(`false`: the lines do not add up to the stated total). It is absent where no
check could be made, and no `unattributed` line is made up there. An older
agent that sends none of this keeps working: every figure it sends reads as
confirmed. The kind of each figure takes part in the `content_hash`, so a
figure that becomes known later moves it.

A receipt may say where its order stands in `order_state`, one of five words:

- `confirmed` — completed: a purchase.
- `pending` — placed, and not completed or not paid yet.
- `cancelled` — called off.
- `refunded` — sent back or paid back; the purchase itself stays as it was.
- `unknown` — the shop names no state, or one the adapter does not know. A
  consumer never reads it as completed.

Absent means `confirmed`: a shop that states no state hands over purchases
only. An order in any state is sent, with the lines and figures the shop
states. A state other than `confirmed` takes part in the `content_hash`, so an
order that is completed or called off later is a changed record; `confirmed`
does not, so a completed order hashes as it does without the field.

## A history run

`GET /{provider}/{resource}?since=…&until=…` with `X-Connector-Trigger: history`
reads everything between the two days newest to oldest in steps, each a fetch job
of its own, and answers 202 with the first at once. Both days are required
(`invalid_request`). Asked for again while one runs, or under the
`Idempotency-Key` it was started with, the answer is its **first** step: a caller
that has to ask has read none of them.

- **The windows** are 90 days for the first step and double after it, down to
  `since`. A step its record cap cut short goes on from its oldest day (asked
  again: the cap can cut a day in half). A step that brings nothing is followed
  by one down to `since`. A run ends after ten steps; what it leaves is asked for
  in a run of its own.
- **The next step** is queued in the transaction that ends the one before, with
  the session material that step left, so it rests sealed on a live job row and
  nowhere else, and a restart loses neither. Steps follow each other at once: the
  run is one long first fetch cut in pieces, paced by `min_request_gap_ms` and
  not by `min_interval_seconds`.
- **Beside it** a session still runs one job at a time, oldest first: a fetch
  asked for meanwhile goes between two steps. Every run of a session goes on the
  newest material, also when the bundle its caller holds is spent.
- **A succeeded step's view** carries `history`: `until` (the last day the step was
  asked for), `reached` (everything from that
  day up to it is read), `next_job_id`, `done` (it reached `since`) and `lapsed` (nobody
  read it within the retention and its records are gone: ask its window again).
- **A step that fails** ends the run. What the steps before it brought stands.

## Work that is held

Munni's server knows which connections may be fetched from; this service would
go on with what it has queued. Two things hold it back.

**A stop.** `POST /{provider}/sessions/{sessionId}/stop` ends every job of the
session that was asked for up to `before` (a step of a history run counts as old
as its run) and keeps the session. A sign-out goes on. Asked again it changes
nothing. A stopped job ends `work_held` and queues no next step. The machine that
runs it sends the party nothing more: an inline run is held back before its next
request, an agent learns it at its next lease renewal, at most a third of the
lease later. An answer that still comes in is not kept, but the sign-in the party
renewed with it is, once, for the session's next run: the older one is spent.

**A restore.** A row in the table `restores` says that this database was put back
from a backup. `deploy/nas/restore.sh` writes it before the database goes live;
for one put back by hand munni's server does (`POST /restore`, `id`). Until that
row is released:

- the jobs of that night are ended at the start (`work_held`): the service that was
  running went on with each of them after the backup was made, and the sign-in
  they carry has been spent since;
- nothing is queued or handed out for a session from before the row, a sign-out
  excepted, and `sessions/resume` refuses it (`work_held`). A sign-in made since
  goes on as ever. Canaries wait.

`GET /restore` answers `newest`, the last moment any session changed (it only
grows, so an earlier one than was seen before is another copy of this database),
and while a restore waits its `id` and every session of a person: `session_id`,
`provider`, `subject`, `state`, `restored`. `POST /restore/{id}/release` lets go of
that restore and those before it.

## Idempotency and streams

A login repeated with the same `Idempotency-Key` for the same subject and
provider returns the existing session rather than a second one. Streams
(`…/events`) send the same view the poll returns, one event per change, and
end when the view is terminal (or active, for a login); a stream never hands
over a bundle: a caller reads the view for it.
