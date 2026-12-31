# Architecture

## Two planes

**The control plane** (`Connector.Api`, library `Connector.Kit.Hosting`) is
the only thing a consumer talks to. It serves the catalogue, turns a login or
a fetch into a job, relays the questions a provider asks to the consumer and
the answers back, stages results until they are acknowledged, and keeps the
fleet. It holds Postgres (Sqlite in development) and nothing else.

**The data plane** is agents (`Connector.Agent`, library
`Connector.Kit.Agent`): processes that enroll with a control plane once, then
heartbeat, lease jobs, drive providers with the adapter code they carry, and
post results. Every call is outbound from the agent; the control plane never
connects to one.

Both images carry every adapter pack. Which providers an agent serves is
configuration (`ConnectorAgent:Providers`), not a build.

Two kinds of agent exist, and the difference is configuration
(`ConnectorAgent:Class`):

- **pooled** — the operator's fleet, one or more per environment, rendered by
  munni's platform. Stateless between jobs: profiles are wiped, a session
  left open by our own bug is signed out.
- **byo** (bring your own; "household") — one a user runs on their own
  machine, enrolled with a code minted for that user. It serves only that
  user's jobs, keeps browser profiles between jobs, and is the only place a
  `browser_persistent` provider can run.
- **a hosted private slot** (#420 A2) — a byo-class agent munni runs beside
  the environment's control plane (`connector-private-<env>-<n>`), enrolled
  with the environment's standing private-slot code under the subject
  `slot`, which is nobody and is not the fleet: free, it is leased nothing
  and counts for nobody's own machine. The operator binds it to the person
  who asked (their subject becomes its owner; every own-machine rule then
  finds it) and releases it again, which deletes its profile rows, expires
  the sessions pinned to them and asks the agent on its heartbeat to wipe
  the directories (`reset_profiles` → `reset_done`); the slot is free to the
  next person only once the agent has said so.

## Tiers

A provider's manifest declares its runtime:

| Tier | `runtime` | What runs | Where |
| --- | --- | --- | --- |
| T1 | `http` | plain HTTP against the provider's API | inline in the control plane, no agent |
| T2 | `browser_once` | a fresh Chromium per job, thrown away after | pooled agent |
| T3 | `browser_interactive` | a Chromium the human may have to help through | pooled agent, or a household one |
| T4 | `browser_persistent` | one Chromium profile kept between jobs, the provider trusts it | household agent only |

## Who holds which secret

| Custody | Where the session lives between jobs | Providers |
| --- | --- | --- |
| `client` | in a **sealed bundle** the consumer holds (AES-GCM under the control plane's key ring, `sb_v1.<kid>.…`); the control plane keeps only the newest one, sealed, until the consumer says it has stored it | every T1–T3 provider today |
| `agent` | in the household agent's browser profile on the user's own disk; the bundle names the agent and the profile | `asn-persistent` |
| `server` | the session is the consent at the aggregator (its id and the accounts it reaches, never a credential), in the bundle the munni relay keeps for its scheduled syncs ([relay.md](relay.md)) | `gocardless`, `enablebanking` |

A **credential bundle** (`cb_v1.…`) is the same seal around the login
inputs, minted on request so a device can re-connect without asking again;
the control plane forgets it once it is stored, or after 30 days.

Bundles are bound to the provider, the subject and the manifest version they
were sealed for. A bundle presented for another subject, another provider or
a manifest that has since changed does not open, and every such refusal is
the same `session_expired`.

### The newest sign-in waits until it is stored

Some parties take a sign-in once: every use hands out the next one and ends
the one before. An answer that carries the next one can be lost, so an answer
that left is not one that arrived (`SessionService.Waiting.cs`):

- **Counted.** A session's sign-ins are numbered (`sessions.BundleNumber`), the
  number is sealed into each bundle and told beside it. The higher number is
  the newer one; no clock takes part and nobody has to open anything.
- **Waiting.** The newest one rests sealed on the session row
  (`PendingBundle`) and is handed out every time it is asked for, until the
  consumer posts `…/sessions/{id}/stored { number }`. A number lower than the
  waiting one's lets nothing go.
- **Kept at once.** An adapter hands over what the party renewed in the middle
  of a run (`IJobContext.RenewedAsync`; an agent posts it to
  `/agent/v1/jobs/{id}/renewed`), so a run that then fails or a machine that
  dies does not take it along. A cookie-jar party has no such moment: its
  renewed jar comes with the run's result.
- **An older one** is run on what waits, and its holder gets the newest back.
  With nothing waiting it is refused as `session_expired` before the party is
  asked, for a job whose turn came late too, and the session stays `active`
  for whoever holds the newest. This holds for parties whose manifest says
  `rotates_on_use` under client custody; elsewhere an older one still works
  and is used.
- **A newer one** than the database knows means the database was put back from
  a copy: the consumer's wins, the count goes on from it, the old waiting copy
  goes, and a session the old state called `needs_reauth` or `expired` is
  active again. A disconnected one stays disconnected.
- **It ends** when it is stored, when the party refuses it, when the session is
  disconnected, with the sign-in's own life, or after 30 days
  (`Connector:Timeouts:WaitingBundleDays`). After that a consumer without the
  newest has to sign in again.

## A job, end to end

1. `POST /v1/{provider}/login` creates a **session** (queued) and a **login
   job**. A T1 job runs inline; a T2+ job waits for an agent with the right
   class, providers, tier and egress to lease it.
2. The adapter drives the provider. When the provider asks something only the
   human can answer — a code, an app approval, a captcha image, a page that
   must be finished by hand — the agent **raises a challenge**; the session
   becomes `awaiting_input`, and the consumer answers it on the session or
   job route. A `live_view` challenge streams the agent's page as JPEG frames
   the consumer relays to the human, whose taps and keystrokes flow back.
   The agent captures with Chromium's own screencast (#429,
   `LiveScreencast`): a frame only when the compositor drew something new,
   acknowledged on arrival so a change is never dropped, softer (quality 45)
   while the pointer moves and one sharp frame (80) once it settles, the
   caret steadied by an inspector stylesheet the page cannot see, and no
   frame kept from the start of a main-frame navigation until its commit is
   checked against the allowed origins. It POSTs the newest frame (the
   outbound-only leg it always was); the control plane holds that one frame
   in memory and pushes it down `…/live/stream` to the consumer, munni's API,
   which pushes it on to the device - one response per hop for the whole
   login instead of one request per frame.
3. The job succeeds with the session's material sealed into a bundle the
   consumer collects from the session view and says it has stored; the session
   is `active`.
4. Later, the consumer exchanges the bundle for a **ticket** (15 minutes) and
   fetches resources with it: `GET /v1/{provider}/{resource}`. A fetch is a
   job too; it answers with the data, or a job handle to follow, or a
   challenge. Results are staged per session and purged on `ack` or after
   a day. A provider that rotates its session hands back a new bundle with
   the page. Tickets live in memory: a fetch with one from before a restart is
   refused with `X-Connector-Ticket: unknown` beside the envelope, and the
   caller resumes again with the bundle it has.
5. `DELETE /v1/{provider}/sessions/{id}` disconnects: a best-effort upstream
   logout where the manifest declares one and the caller sent the bundle to
   do it with, then a purge regardless.

The state machines live in `Connector.Kit/Sessions` and `Connector.Kit/Jobs`
and refuse every transition they do not list.

## A run that will not stop

A job has a working budget: five minutes, or four times the longest typical
duration among its provider's resources. Time spent waiting on a person does
not count, and that wait ends with the challenge's expiry whatever the
waiting code is doing. When the budget runs out the run is told to stop. A
browser call takes no cancellation, so the agent waits one minute
(`UnwindGrace`) and then leaves the run behind: the failure is posted
(`provider_unavailable`), the lease is no longer renewed, the browser is
closed under it and the slot is free. Starting a browser has its own limit
of 90 seconds (`internal`: the machine could not open one), each step of
closing one has ten, and whatever the agent reads off the page after a run
ended (the failure picture, a recording, a sign-out) is waited for with a
limit too.

## The sweeper

`ExpiryService` runs every 15 s on the host that runs background work and
closes every deadline: a lease past its TTL fails the job back to the queue,
a challenge past its expiry fails its job, a job abandoned for 30 minutes
expires, a job an agent still holds two hours past its working budget is
failed whatever its lease says (`OverrunGraceSeconds`, checked before the
requeue so a job that old is never started again), tickets and enrollment
codes lapse after 15 minutes, staged results
older than a day are purged, a sign-in nobody said to have stored after 30 days,
a failed run's picture after two days unanswered or a month once shared.

## Failure reports (#441 L1)

An agent that fails a job sends the last picture of the page it stopped on
(never while a secret field holds content) and a digest of the page's
shape. The control plane keeps them in `job_artifacts`, keyed by the job
(`JobArtifactService`): the operator's own runs — the lab's
(`X-Connector-Trigger: lab`, honoured for the admin scope only) and a
canary's (stamped `canary`) — are retained at once; a person's run is
held pending, served by no route, until that person says the operator may
look. The app asks "report this failure?" beside the error, and the hub
asks for a scheduled run's. Yes retains the picture for a month, no
deletes it, no answer within two days deletes it too, a disconnect takes
the open question with it, and a picture past `MaxArtifactBytes` (1 MiB)
keeps the digest alone. The jobs table never loses a row; `/v1/admin/jobs`
and `/v1/admin/health` read it by `(ProviderId, CreatedAt)`.

## Recordings (#441 L3)

A lab run may ask to be recorded (`record` on the login or the one-shot
fetch; the lab trigger alone may carry it, and the operator-only `explore`
provider always does). On the agent the job context opens a `TraceBook`
and attaches a `PageRecorder` to the page the lease creates, before its
first navigation: the main frame's navigations, every request and
response (documents, XHR and fetch with their text bodies; scripts,
pictures and fonts as a size and a type), the console, a snapshot of each
page as it settles, and the HTTP client's calls through `TraceHttpHandler`
(the same handler sits in the inline runner's client, reading the book
open for the flow through `TraceScope`). Every entry is redacted on the
way in — by name (authorization, cookie, anything with token, password or
session in it, in headers, query strings, form posts and JSON) and by
value (whatever the run was handed as a secret input or session material)
— and the book is bounded: a body at 64 KiB, a snapshot at 256 KiB, the
whole at 3 000 entries or 6 MiB, past which entries are counted and
dropped. When the adapter is done — on a failure too, which is the run an
adapter author most wants to read — the agent posts the trace gzipped to
`POST /agent/v1/jobs/{id}/trace` before its result; the control plane
keeps it in `job_traces` for the operator's runs only (anybody else's is
dropped unread), renders `digest.md` once, serves both under
`/v1/admin/jobs/{id}/trace`, and sweeps them after `ArtifactRetentionDays`.

The explore run is the recorder's other door: a browser on a fleet agent
opened at an address the operator typed, driven through the live view
with the navigation vocabulary (`navigate`, `back`, `reload`) that the
control plane refuses on every other run and the agent dispatches only on
a view it opened with navigation allowed — decided from the provider,
never from anything relayed. Public hosts only, checked by the manifest
field's pattern, by the adapter at run time and by every navigation that
follows: the fleet sits on the household's own network, and a browser
pointed at `10.0.0.1` would be the operator inside the NAS.

## Pacing

Three separate things, on purpose:

- **Between two requests inside one fetch:** the agent's politeness gate,
  per provider — the manifest's `min_request_gap_ms` on top of the
  operator's floor, and a provider that answers 429/503 is obeyed
  (`Retry-After`, or 30 s).
- **Between two syncs:** the manifest's `min_interval_seconds` (six hours by
  default), enforced by the control plane for calls that declare
  `X-Connector-Trigger: schedule` — answered `rate_limited` with
  `retry_after_seconds`. A person pressing a button (no header, or `user`) is
  never held to it.
- **Concurrency:** one job per session; a pooled agent takes as many as its
  `MaxConcurrency`; a household agent one for the whole machine.

## Security model

| Layer | Mechanism |
| --- | --- |
| Reachability | munni's platform renders the control plane onto the environment's network (the API side) and the platform's shared network (the pooled agent's side), and publishes ONE host for it — household agents dial it from home. Every route on that host wants the machine token or an agent's own token; the anonymous health route carries no data. |
| Authentication, production | a bearer token from the environment's identity provider for the configured audience (`Connector:Auth:Authority`, `Audience`), minted for the munni API by client credentials; optionally a scope every consumer token must carry (`RequiredScope`). No token, wrong issuer, wrong audience, wrong key: 401, and the caller learns nothing else. |
| Authorisation | `/v1/admin/*` (provider pause/retire, canaries, the whole fleet) needs the `AdminScope` (`connector:admin` by default) on top; a known caller without it is 403. Development has no tokens: one shared header (`X-Connector-Key`) is the whole gate. |
| Subjects | every route that names a session, a job, a ticket or an agent requires `X-Connector-Subject` and answers only its owner. The connector never sees a user id, e-mail or name — the consumer hands it an opaque subject. |
| Agents | enrollment codes are minted per subject (a household agent serves only that subject) or for the fleet; per-agent tokens are stored hashed; revocation kills the token and marks the profiles unhealthy; an agent that learns it is revoked wipes its profiles. |
| Catalogue | both sides digest the manifests they registered; an agent whose digest differs is leased nothing and shown as stale. |
| Secrets in flight | bundles and inputs pass through memory; the live-view routes log no HTTP bodies; no bundle over a stream. |
| Secrets at rest | none for client-custody providers; the bundle key ring and the enrollment HMAC key are the environment's, rotated by key id. While a run is live, what the person typed (its sign-in inputs, its session material, a challenge's answer) rests in the job and challenge rows sealed (`rs_v1`, AES-256-GCM under a key derived from the bundle ring, bound to table, column, row and parent): opened only where a run is handed its work, cleared when the run ends; a start seals any row an older build left as typed. A value sealed under a kid since retired fails its run with `session_expired`. |

What this does not address, so nobody assumes otherwise: a compromised
consumer holds the machine credentials and can drive any user's *live*
session; a compromised host can read a pooled agent's memory while a job
runs. Live runs, never stored secrets, is the accepted blast radius.

## Where munni comes in

The munni API will be the consumer (slice M1): it holds the machine token,
derives an opaque subject per user and environment, relays the session and
challenge routes to the app, stores the sealed bundles with the user's other
device-held secrets, and schedules unattended syncs with the `schedule`
trigger. Munni's platform renders the control plane, its database and the
pooled agent per environment (slice M2). Until then the platform is complete
on its own terms and tested against its mock providers.
