# The connector lab (`apps/lab`, #441)

The lab is the fifth app: the operator's workbench for the connector
platform. It shows which parties work and which are degraded or broken,
lets an operator run a party end to end on the pooled agents or on a
household agent, records what a browser session does so an adapter can
be built or fixed from the trace, and checks what a household agent
keeps. It replaces the admin portal's Connectors screen — the portal's
tab hands over to it — and the `munniscrape/demo-client` it was
inspired by.

Written from the code and kept in step with it; a claim here the code
does not make is a bug in this file.

## Where it runs

- One lab per environment, beside the admin portal: service
  `lab-<env>`, image `munni-lab`, host `munni-<env>-<platform>-lab`,
  port `8388 + 100·slot` (`infra/modules/stack.mjs`). Locally
  `npm run dev -w @munni/lab` on port 5177 against the local compose
  (its api lists the origin).
- The same account and the same `admin` scope as the portal and the
  cockpit: a Logto SPA app of its own (`VITE_LOGTO_APP_ID_LAB`, written
  back by `infra/modules/logto.mjs`), a crash project of its own
  (`<stack>-lab`, `VITE_GLITCHTIP_DSN_LAB`). Nothing baked: the runtime
  overlay (`MUNNI_*`) configures one image for every stack.
- The app is a plain SPA (React, Vite, Vitest, hash routes) that
  shares no runtime code with the member app; its tests run in the Web
  CI job beside the admin's and the cockpit's, under the same coverage
  floor.
- Production's lab runs and reads; it builds nothing. The two tools
  that make a new connector, *Explore* and *Scaffold an adapter*, are
  on only where the api has `Connectors:LabAuthoring`, which the
  wizard renders true for every environment but production (like the
  stand-in shops of `Connectors:StandIns`). Where it is off the api
  answers both with 404, `/lab/me` says `authoring: false`, and the
  console leaves the address row and the scaffold card out and says so
  under Settings.

## The lab subject

Every run the lab starts belongs to a **lab subject** minted per
operator — `SubjectMinter.ForLab`: the control plane's operator marker
(`canary:`) in front of the same HMAC as the app's subject over `lab:`
+ the user id. The control plane knows the lab as that pseudonym and
never as the person; the person's own connections in the app are another
subject entirely (`u_…`, never marked), so nothing the lab connects,
fetches or records shows up in the app or is ingested into a space. The
marker is what lets a lab session become a party's canary (L2): a bundle
opens only against the subject it was sealed for, and only a marked
subject may be enrolled — so a person's bundle can never land in the
canary table, and the lab's can with one tap. `GET /lab/me` names it.

## The relay (`/lab`, the `admin` scope)

`server/src/Munni.Api/Connectors/ConnectorLabEndpoints.cs`, mapped only
when the environment runs connectors; `GET /lab/ping` (`Admin/LabEndpoints.cs`)
is mapped always, so the lab tells "no admin scope" (403) apart from
"this environment runs no connectors" (the relayed routes answer 404).

| Route | What it does |
| --- | --- |
| `GET /lab/ping` | 200 `{ admin: true }` for an admin, 403 otherwise — the lab's first call |
| `GET /lab/me` | `{ subject, name, email }` — the operator's lab subject and who sits behind it |
| `GET /lab/status`, `GET /control/connectors/status` | the control plane's status: providers with their health and budget, agents online, the queue, plus `relay.openStreams` |
| `GET /lab/providers`, `GET /lab/providers/{id}` | the catalogue with every manifest and its status beside it — what the Providers screen and the test bench read |
| `POST /lab/providers/{id}/status` | the kill switch: `{ state: healthy\|degraded\|paused\|retired, reasonKey? }`; the operator and the reason go to the server log |
| `GET /lab/providers/{id}/remote-consents`, `DELETE …/{consentId}` | what the operator's account at the party holds (#414), every consent with its `origin`; a revoke, logged with the operator |
| `GET /lab/agents`, `DELETE /lab/agents/{id}` | every agent whoever owns it (the fleet, the people's own machines, the hosted slots), each with `lab: true` when it was enrolled under the caller's lab subject — the machines that take the lab's runs beside the fleet (#576); revoke any |
| `POST /lab/agents/enrollment` | a one-time enrollment code **under the lab subject** with the household compose line — the operator's own test machine, serving the lab's runs and nobody else's |
| `GET /lab/private-agents`, `POST …/requests/{id}/approve`, `POST …/requests/{id}/deny`, `POST …/{agentId}/release` | hosted private agents (#420 A2), with who holds each slot (the relay maps the pseudonym to the person per call and stores it nowhere) |
| `GET /lab/canaries` | the operator's own connections that prove a party still works |
| `GET /lab/jobs`, `GET /lab/jobs/{id}`, `…/trace`, `…/trace/digest.md`, `…/artifacts/screenshot`, `GET /lab/health` | the runs, one run's recording and picture, the health view — these and the status, catalogue and canary reads above also open to the lab's reader (below) |
| `GET /lab/users/{sub}/sessions` | one user's bindings — the rows the admin diagnosis carries as `connectorSessions` |

The cockpit (`apps/control`) keeps its read-only `/control/connectors`
twin: the status and an aggregator's inventory, never a write.

### The lab's reader: a machine account (#635)

A recording used to be readable only by a signed-in person. Each
environment with connectors now has a machine account, the **lab reader**,
whose one grant is the scope `lab:read` on the api (`Auth/LabReadScope.cs`).

| It may read | It may not |
| --- | --- |
| `GET /lab/status`, `/lab/providers`, `/lab/providers/{id}`, `/lab/canaries`, `/lab/health` | anything that acts: the bench, the kill switch, a canary run, an enrollment, a revoke, deleting a recording, the scaffold |
| `GET /lab/jobs`, `/lab/jobs/{id}`, its `/trace`, `/trace/digest.md` and `/artifacts/screenshot` | who a run belongs to: no `who` on a run, `?user=` answers 403 |

- **Nobody's account.** A client-credentials token carries the application's
  id as `sub` and as `client_id`; the api takes that as a machine
  (`MachineCaller`), makes no user row and no device for it, and answers 403
  `machine-not-admitted` on every route not marked `AdmitsMachines`. The
  operator's routes refuse it by the `admin` policy before that.
- **Made by the Bootstrap.** `ensureLabReader` (`infra/modules/logto.mjs`)
  puts the scope on the api's resource, a machine role that grants only it,
  and an app of its own holding the role. No deploy needs the credential, so
  the vault is its only store: the item `Lab reader M2M` in the environment's
  folder, filed again on every run and left in place by a run in which Logto
  did not answer. An environment's cleanup removes the app and the role.
- **Used from the wizard's computer.** `node infra/lab-read.mjs <env> jobs
  provider=bol kind=login`, `… job <jobId>`, `… recording <jobId> <dir>`
  (trace.json, digest.md, screenshot.png), `… get <path>`. It opens the vault
  with the wizard's values, asks Logto for a token that names the scope, and
  prints no address.

A recording exists for lab runs only and has its secrets removed before it
is stored (`JobTrace`); what it still shows is the operator's own account
at the party.

## The screens (slices L0–L5)

- **Dashboard** — parties accepting work, agents online, jobs in flight
  and awaiting input, open event streams; every party with its state,
  since when and why; the environment's build, protocol and capabilities.
  An environment without connectors says so.
- **Providers** — every party banks first: its name and id, kind, tier
  (`T1 http` … `T4 browser persistent`), where it runs (inline, the
  fleet with its egress claim, the person's own machine; a headed login
  when the party demands one), state, since, budget; the kill switch per
  row (pause, resume, mark healthy, retire behind the typed id).
- **Provider** — the manifest's promises as facts (custody, unattended
  fetch, web support, logout, credential store, auth flow, session shape,
  the challenges it may raise, login origins, limits), the sign-in fields
  with their step, type and secrecy, the resources with their params and
  caps, the status with the kill switch and an optional reason key, the
  inventory (loaded on demand, revoke asks first and names the origin),
  the canary that proves it.
- **Agents** — online of total, pooled against own machines and hosted
  slots; every agent with class, health (revoked, stale catalogue,
  online, offline), heartbeat freshness and the logins it keeps, revoke
  with the cost named; the private slots with their requests (approve,
  deny) and holders (take back); **Enrol a browser for the lab** — a code
  under the lab subject and the compose line, copyable.
- **Canaries** — party, resource, interval, last run, verdict; L1: run
  now per row, the last run a link.
- **Jobs** (L1) — every run the control plane made, newest first: who
  asked (a person by name — the relay maps the pseudonym, the control
  plane never learns it — the schedule, the lab, a canary), the party,
  the run, how it ended, what it left behind; narrowed by party, state,
  kind, trigger, code and user, the filters living in the hash
  (`#/jobs?provider=ah&state=failed`) so a narrowed list is a link. A
  run in full: the facts, the error with its operator detail, what the
  adapter said, what it asked for, and the picture — shown once the
  person reported it (fetched with the lab's credentials), named as
  waiting while they have not. What was typed is on no view.
- **Provider** (L1) — a Health card: the last day, week and month by
  runs, successes, failures, open runs, people affected and who asked;
  failures today by code as the wire spells them; the last success and
  the last failure (a link to the run); sessions by state; the reports
  to read and the pictures awaiting the person; `every run →` into the
  narrowed history; the canary card runs the canary now.
- **Dashboard** (L1) — failed runs today with the people affected, and
  the failure reports to read.
- **Bench** (L2) — the test bench: the operator's own connections at the
  parties, made under the lab subject. Pick a party and sign in on the
  manifest's own form (its steps and fields, the party's config, a label),
  say where the run happens (no preference, munni's pooled agents, or —
  for a party that keeps its browser on one machine, the only runs the
  queue pins — one of the lab's own machines), and watch the run: the step, the queue position, the
  notes, and whatever the party asks — a code, a picture to tap (the taps
  encoded as the control plane reads them), a choice, a page to open and
  the address it returns, or the live browser (the lab's own live view:
  frames long-polled past the last sequence, taps/moves/scrolls/text/keys
  batched every 80 ms as fractions of the frame). A settled session is
  listed with its state, whether its bundle is kept, where it runs, when
  it was last used and the last error; its page fetches any resource with
  the params the manifest declares (a date, a multi pick, the accounts) in
  one round trip — or follows the job when the run outruns the window,
  answering its question — and lists the records by their columns; **make
  canary** hands the bundle to the control plane for the resource and
  interval chosen (the lab session goes with it); **disconnect** signs out
  at the party and forgets the session. A party's page carries a
  *connect in the lab* door.
- **Recorder** (L3) — *record this run* on the connect form and the
  fetch form asks the control plane to record the run: the browser's
  navigations, every request and response (documents, XHR and fetch
  with their text bodies; scripts, pictures and fonts as a size and a
  type), the console, a snapshot of each page, and the HTTP client's
  calls — redacted before anything is written (secret-named headers,
  fields and query values read `«redacted:n»`, a cookie is a length and
  a hash, whatever the run was handed as a credential is masked
  wherever it appeared). The job page names the recording; **Recording**
  (`#/jobs/{id}/trace`) is the timeline — scripts, pictures and fonts
  folded by default, narrowed by kind and text, an entry opening to its
  headers and body, the cookie jar at the end — with `digest.md` (the
  page an adapter author reads first: pages, the calls worth reading
  with the shape of every JSON answer, forms by field name, the jar,
  the console) and `trace.json` as downloads, and a delete.
- **Explore** (L3) — the bench's address box opens an explore run: a
  browser on a fleet agent at that address (a public host — never the
  NAS's own network), driven through the live view with an address bar,
  back and reload besides taps and keys, recorded from the first byte;
  *done* ends it (*another 30 minutes* extends the window), and the
  recording opens. The control plane's `explore` provider is
  operator-only: out of every catalogue, refused on every door but the
  lab's, and navigation is refused on every live view but its own. A run
  left behind is never lost (#576): the bench asks a session still
  signing in for its state afresh, its session page carries the run
  itself — the live view to drive — and a lab sign-in still open on the
  job page links there.
- **Agent** (L4) — one machine in full: its class, heartbeat, catalogue
  match, the hosted slot's holder, what it claimed on its last heartbeat
  (the parties and runtimes it serves, its egress, its concurrency), the
  logins it keeps with their health, the runs it took (the history
  narrowed by `agent`), the retention runs made on it; revoke, take a
  hosted slot back, and *retention bench on this agent*. The Agents list
  links each row.
- **Retention bench** (L4) — pick an agent and a party (the resource, a
  label, and for a hosted slot whether to release it afterwards): the lab
  signs in on that agent through the bench's own connect flow with the
  recording on, fetches once, reads what the agent kept (skipped for a
  party that keeps its session in the bundle rather than on the agent),
  fetches again and reads the run's steps — a run that signed in again
  (`authenticating`, `awaiting_human`) fails the step — and, when asked,
  releases the slot and polls the fleet until it is free and keeps
  nothing. Every verdict is written to the relay as it lands, so the run
  survives the tab; the history lists runs newest first with their
  verdicts, a run page is its report (steps with details, the jobs and
  recordings linked), abort and delete.
- **New service** (L5) — the Recording screen's *Scaffold an adapter*
  card: name the party (its kebab id, its Pascal type name, the product
  — shop, bank or registry — and the country) and download the zip the
  relay builds from the recording: a manifest stub (kind, country,
  runtime and agent as observed, the fields the recording posted, one
  resource, every TODO a promise to confirm), the OBSERVED options
  (the first page, the host that answered the JSON, a constant per
  call with what was observed in its comment), an adapter stub with a
  TODO per call that refuses honestly until written, the JSON answers
  worth reading as redacted fixtures with a README naming each, a test
  skeleton (the manifest validates; one skipped test per fixture), a
  README that says where to register it, and `digest.md`. Every path is
  a repo path: unpack at the root. Explore a site that has no adapter
  yet, press done, open the recording, scaffold — that is the wizard.
- **Settings** — the operator, the lab subject, the sign-in mode, the
  api, the build and the identity provider.

## What follows (the plan on #441)

L1 done (2026-10-06: the job history, per-party health, failure reports
with the person's consent — see architecture.md "Failure reports" — the
lab trigger, canary run-now, one fetch in flight per session and
resource); L2 done (2026-10-06: the bench — see above; the lab subject
now carries the canary marker, lab sessions rest on the relay as
`LabSession` rows in `Munni.Api.Lab`, the bench's routes under
`/lab/bench`); the test bench plan read: the
test bench (connect with challenges and the live view, agent targeting,
fetch and records by shape, lab sessions, lab-managed canaries); L3 done
(2026-10-06: the recorder — see above and architecture.md "Recordings";
`record` on the lab's login and fetch, the `explore` provider, the
navigation vocabulary, `job_traces` with digest.md, the lab's Recording
screen); L4 done (2026-10-06: the retention bench — see above; the
history narrowed by `agent`, the job's agent kept after its lease, the
agent's claims on its view, `LabRetentionRun` on the relay); L5 done
(2026-10-06: the new-service scaffold — see above; `LabScaffold` on the
relay, `GET /lab/jobs/{id}/scaffold`). The plan on #441 is complete.
