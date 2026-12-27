# Deploying to the Synology NAS

The `nas` platform (infra/platforms/nas) is deployed by GitHub Actions
through the DSM File Station API — no SSH, nothing typed on the NAS.

## The one rule

`SYNOLOGY_PATH` (a platform secret, e.g. `/docker/munni-nas/published`)
is the File Station folder bundles land in. The **live dir is its
parent** (`/volume1/docker/munni-nas`): the poller script and the markers
live there, and every stack composes up in its own folder next to it
(`/volume1/docker/munni-nas-shared`, `/volume1/docker/munni-nas-prod`, …).

## Bundles and stamps

`deploy-nas.yml` renders each stack from the committed config
(`node infra/bootstrap.mjs --stack <name> --render-only`), fills the env
template from the stack's GitHub environment (`deploy/nas/render-env.sh`),
and uploads:

- `<stack>.tgz` (e.g. `munni-nas-prod.tgz`) — compose file, `.env`,
  `update.sh`, `initdb/`, and for the shared stack `pgadmin-servers.json`;
- `VERSION_<STACK>` — the stamp (`<sha>.<run number>`; a stamp reading
  `remove` tears the stack down);
- `apply.sh` into the live dir (the poller script rides along with every
  deploy, so it updates itself).

It runs on every successful image build (dev branch → stacks on channel
`dev`, master → `latest`) and on dispatch from the wizard or the Actions
UI. A stack whose GitHub environment does not exist yet was never
bootstrapped: image builds skip it (the Bootstrap chain deploys it once it
ran), and a deploy job whose environment holds no domain yet ends with a
notice instead of a failure.

## Sessions

DSM 7.3 answers about one login in fifty with a session id it does not
know itself: the first call with it is refused with error 119 ("SID not
found"), and so is every later one. It happens with nothing else signed
in, from one address, and signing in again at once works. So a login
counts only once DSM has answered a call with it: `session.sh` (sourced
by `upload.sh` and `download.sh`) and `dsmSession` in
`infra/modules/dsm.mjs` read once with the fresh session and sign in
again on 119, four times at most.

DSM lists a sign-in (Control Panel → Info Center → Connected users, or
`SYNO.Core.CurrentConnection` → `list`) until its sign-out arrives, and
for a week when none does. So every path signs out what it signed in,
also on a failure, and a session DSM refused is signed out before the
next one is asked for: DSM accepts that sign-out. One kind still stays
its week: a sign-in whose answer never reached the runner because the
NAS stood still for minutes. Nobody ever held that session's id, so
nobody can sign it out or use it.

## The poller

`deploy/nas/apply.sh` is a DSM Task Scheduler entry (root, every five
minutes) the shared stack's bootstrap creates through the DSM API. Each
cycle it looks at every `VERSION_*` stamp in the published folder — the
shared stack first, then the environments — unpacks a new bundle into the
stack's folder and runs `update.sh` there (`docker compose pull` + `up
-d`, then the seeds). Markers in the live dir: `.applied_<stack>` holds
the stamp last applied (or `removed`), `deploy.log` is the poller's own
log (read by every bootstrap and by `nas-diag.yml`).

**What the NAS is doing.** The NAS does one thing at a time: a deploy, a
seed, a backup or a restore. `operation.txt` in the live dir says which,
for whoever waits on it:

    NOW backup munni-nas-dev - 1798254000
    DONE deploy munni-nas-prod 0a1b2c3d4e.967 ok 1798250000 1798250330

`NOW` names the operation that runs (kind, stack, the deploy's stamp or
the restore's id, since when), or `idle` with the time of the poller's
last look, which is also how a reader knows the poller runs at all. The
`DONE` lines are the last twenty operations that ended, each with its
verdict and its two times. The file is written beside and moved into
place, so a reader never meets half of it. `infra/modules/nasOps.mjs`
reads it for the deploy job and for a backup or restore somebody asked
for: all three are followed the same way.

Seeds (`deploy/update.sh`): an environment's first deploy inserts the
minted Logto machine credentials into Logto's database (`infra` with the
Management API role, and the admin-tenant credential that claims the
console); the shared stack's deploy creates GlitchTip's admin and API
token inside the container. A seed that cannot run yet (the service still
booting) leaves `.logto-seed-pending` / `.glitchtip-seed-pending` and the
poller retries it every cycle. `deploy/nas/after-apply.mjs` waits in the
workflow until the marker matches and the services answer with the
seeded credentials, then the Bootstrap runs once more and writes the app
ids and DSNs back.

**The three parts of a deploy.** After the upload the deploy job follows
the NAS in three steps, each with a limit of its own:

| Step | What it waits for | Limit (minutes) |
| --- | --- | --- |
| Wait for the NAS to be free | its turn: the NAS may be inside a backup, a restore or another stack's deploy | `DEPLOY_WAIT_MINUTES`, 75 |
| The NAS applies the release | the marker of this stamp, counted from the moment the NAS starts on it | `DEPLOY_APPLY_MINUTES`, 25 |
| The services answer | the api's readiness question through the public host | `DEPLOY_VERIFY_MINUTES`, 5 |

Each limit is a repository or environment variable of that name; without
one the default applies. A deploy behind a backup stays queued and its
step says what it waits behind; none of that time counts against the
limit for applying. A deploy that fails on the NAS is tried again at
every look, and the step says how often it failed. A free NAS that has
not looked for a quarter of an hour ends the wait at once: its poller is
not running. While the NAS applies a stack, the job asks the api of
every environment each half minute and lists how often each answered: a
deploy of one stack should leave the others alone, and this is where it
shows when it does not.

**Starting a job again.** The stamp is `<sha>.<run number>`, the same in
every attempt of a run. A job that is started again first asks the NAS
what it has: a deploy it has applied, or is applying right now, is not
sent a second time, and the job only follows it. So a run that turned red
because its wait ran out can be started again to keep watching; the NAS
never gets one deploy twice. A deploy that failed on the NAS and waits for
its next try is sent again, because the bundle may be the corrected one.

When a deploy counts as applied: `update.sh` starts the containers and
then waits (ten minutes at most) until every service whose check is
written in the stack's own file says it is well: the database, the api
(its readiness question, which the migrations at its start come before),
the web app and the control plane. Only then does the poller write the
marker. A start that fails leaves no marker, the poller tries again each
cycle, and the workflow turns red with the poller's log once the limit
for applying has passed. After the marker `after-apply.mjs` asks the
api's readiness question once more through the public host and turns the
run red when no good answer comes.

DSM starts no new run of the task while one is still running, so nothing
a cycle starts may wait for ever. Every seed call has a limit (a minute,
longer for the slow ones) and its statements give up on a lock; a seed
stopped that way is retried like one that came too early. An update as a
whole is stopped after an hour, with everything it started, and retried
in the next cycle (`deploy.log` says so). Nothing a cycle starts inherits
its lock.

## Backups

Every stack is backed up by the NAS itself, once a night. No backup tool
is installed and nothing leaves the NAS: `deploy/nas/backup.sh` rides in
every bundle and the poller runs it.

**What a night holds.** For each Postgres server of the stack: every
database as a `pg_dump` in custom format, the roles, and the row count of
every table. That is an environment's `munni`, `logto` and `connector`
databases, and the shared stack's GlitchTip database. The shared stack's
night also holds the vault's data: its own online copy of its database,
its key files and attachments. Not in a night, because they are rebuilt
or signed in again: caches (Valkey, the OCR models, the vault's icons),
pgAdmin's settings and the connector agents' browser profiles.

**The restore drill.** Before a night counts, each dump is restored into
a throwaway Postgres of the same image, without a network, and every
table is counted there. That server gets the stack's roles first, because
a dump can give rights to them, and it does not wait for the disk: it is
thrown away either way, and with that wait at every statement a database
of very many tables does not fit the limit. A count must equal the live
one, taken before and after the dump; a table written to meanwhile may
lie between the two. One table off and the whole night is thrown away, so
the backup folder only ever holds nights that restored.

**Encryption.** Every file is encrypted with `openssl cms` to the stack's
backup certificate (`BACKUP_CERT` in its env file). The key that opens
them, `BACKUP_KEY`, is minted together with the certificate by the
stack's Bootstrap. It lives in the stack's GitHub environment and as a
note in the platform's vault, and is on the NAS only while a restore
runs. The backup folder can therefore be copied anywhere. A stack has no
pair until its Bootstrap has run once: until then it verifies and deploys
as before, makes no backup, and `backup.yml` is what says so. By hand a file
opens with:

    openssl cms -decrypt -binary -inform DER -inkey key.pem -in FILE.cms -out FILE

**Where and how long.** `<volume>/backups/munni/<stack>/<date>/`: the
platform config's `backup.folder`, a path below a shared folder that must
exist (the script never makes a shared folder). `MANIFEST.txt` lists
every file with the hash of its content and of the encrypted file. The
last seven days stay (`backup.keep`). An older night is removed only
after a new one was verified, and only folders this script made are ever
removed: whatever else lies in that folder is left alone.

**When.** From 03:00 on the NAS's clock (`backup.hour`), one stack per
poller cycle, never in a cycle that deployed. A night that was not
verified is tried again an hour later, three times in all.
`backup-status_<stack>.txt` in the live dir holds the script's own lines
and its verdict. What a failing tool printed stays in `backup.log` in the
stack's folder, which only root reads.

**CI looks at it.** `backup.yml` runs every morning and by hand. Per
stack it reads the verdict and is red when the night was not verified or
none was made in thirty hours. It also opens one small file of the night
with `BACKUP_KEY`: proof that the key GitHub holds fits what the NAS
encrypts. With `run_now` it asks the NAS for a backup at once (a
`BACKUP_<STACK>` stamp) and follows it like a deploy: it says what the
NAS is busy with while the request waits its turn, and the limit for the
backup itself counts from the moment the NAS starts on it. A stack's verify (a
push that touches `infra/`, or the Bootstrap with `verify_only`) tries
the key the same way and says so in one line: a warning when it does not
fit, never a red run, because that is this workflow's part.

**Restoring.** `restore.yml`, by hand only, runs `deploy/nas/restore.sh`
through the poller:

- `check` (the default) opens the night with the key, restores it into a
  throwaway server like the drill's (the night's roles first) and counts
  it against the counts kept with it. Nothing live is touched.
- `swap` first restores and counts each dump beside the live database.
  Then the stack's other services stop, the live database is renamed to
  `<name>__before_<id>` and the restored one takes its name, the vault's
  data likewise (`before-<id>` inside it), and the services start again.
  Nothing is dropped: removing what was set aside is a later decision of
  your own. When one database cannot be swapped, the ones before it are
  put back, so a stack never runs on a mix of nights.
- `rehearse` is a check on a throwaway server that waits for the disk as
  the live one does. It says how long each database took and how long a
  swap of this night would spend restoring. Nothing live is touched.

**How long a swap may take.** The long part of a swap is the restoring
beside the live databases, and the stack runs on as it was all that time:
it stops only for the renames at the end. A live server waits for the
disk at every statement, as it must, and on this NAS that is about a
fifth of a second; a database of very many small tables (the error
monitor's) so needs most of an hour. All the restoring of one request
together has one limit, in minutes: the `limit` input of the run, else
the repository variable `RESTORE_LIMIT_MINUTES`, else 180
(`SWAP_MINUTES_DEFAULT` in `restore.sh`). Past it the restore is stopped,
its copy is removed and the live database is as it was. Run a `rehearse`
before a swap of a large stack and after it has grown: the limit should
be several times what the rehearsal says. Nothing about how safely the
live server writes is changed for a restore.

The poller asks the script how long a request may take
(`restore.sh --limit`) and gives it that instead of its own hour; a later
cycle takes a running one for hung only after that time. The run on
GitHub waits a little longer than the NAS allows itself. A GitHub job
ends after six hours, so a limit above 300 is run by hand on the NAS
(`LIMIT=` in `request.conf`).

The request travels like a deploy: the key and a `RESTORE_<STACK>` stamp
go into the published folder, and the poller takes the key out of that
folder before it does anything else. A key that lies there without a
request is removed after ten minutes. A run's request is named after the
run (`run<id>`), so a job that is started again follows what its first
attempt asked for and restores nothing twice; a new restore is a new run.

A swap puts the server back to that night and marks the app's database
as put back (#829). Every app notices at its next sync and settles its
own copy against the night, with nothing to do on the device. What it
does then is the `devices` word of the request:

- `recover` (the default: the night replaces a database that broke). Each
  device sends back the changes it still holds and the night lacks, its
  deletes too, so what was deleted stays deleted. What the server writes
  itself (a bank's payments, a shop's receipts) is not sent back: the
  server fetches those again.
- `rollback` (the night was chosen to undo something). Each device takes
  the night as it is and sends back nothing of what it had synced. Only
  changes that were never sent, made offline, still go up.

A device that was away meets the mark whenever it comes back, and a swap
made twice is settled twice. Three things a device cannot give back,
because they never were changes of a device: who is a member of which
space, the bank and shop connections, and invitations. Made after the
night, they are made again by hand: invite the member again, connect the
bank again. Until then a device keeps such a space or account as it is
and says so on its Sync page; nothing of it is erased.

Only a swap by `restore.sh` writes the mark. A database put back by other
means leaves the apps unaware, as before: add the row the script adds
(`mark_restored` in `restore.sh`) once the database is in place.

A new pair (`rotate=BACKUP_KEY`) cannot open the nights written before
it, and the vault keeps the newest key only. Rotate only when the key
leaked, and copy the old one out of the vault first if last week's nights
still matter.

The nights lie on the NAS they back up. They cover a broken database, a
bad migration or a mistake, not the loss of the NAS: for that, copy the
backup folder somewhere else (it is encrypted, so anywhere will do).

## Cleanup

`iac.yml` with `cleanup=true` (the wizard's Clean up button): the
environment's GlitchTip projects, its reverse-proxy rules, a `remove`
stamp (the poller stops the containers, drops the volumes, deletes the
folder), its GitHub environment and its platform file (committed by the
workflow). The shared stack goes last, once no environment is left: its
rules, containers, the poller task and the live dir. The wildcard
certificate stays.

## Diagnostics

`nas-diag.yml` downloads `deploy.log` (or any file of the live dir) as an
artifact; every Bootstrap prints the poller's last lines in its summary.
