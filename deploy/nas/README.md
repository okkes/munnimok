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

    NOW backup munni-nas-dev night 1798254000
    DONE deploy munni-nas-prod 0a1b2c3d4e.967 ok 1798250000 1798250330

`NOW` names the operation that runs (kind, stack, the deploy's stamp, the
restore's id or which backup it is: `night` or `asked`; since when), or
`idle` with the time of the poller's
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

**What the NAS had to carry.** Every look also adds one line to
`host-sample.txt` in the live dir, and a long step keeps that going: the
load, the memory still free, the swap in use and how much was swapped in
and out, the share of the last five minutes in which something waited for
the processor, the disk or memory (`waited`; `p10` is the same over the
last ten seconds and `stalled10` the share in which everything waited,
where the kernel counts that), what the NAS was doing, and the five
programs that hold the most memory (`top=name:MB in memory+MB swapped
out`, added up over a program's processes; shared memory counts once a
process, so read it as an order, not as a sum).

From the second sample on, a line also names who was busy in the `span`
seconds since the sample before: `cpu_top` (seconds of processor),
`io_top` (MB read and written) and `fault_top` (how often a program had
to fetch memory back from disk: the one that was made to wait), five
programs each. `containers=name:seconds:MB of disk:times:MB held` says
the same per container, added up over the processes that run in it, for
every container that is among the three busiest by processor, by disk or
by memory fetched back. `cpu_ticks=total:idle:waiting for disk` and
`disk=KB read:KB written:ms busy:disks` count since the NAS started, over
the whole disks: the difference between two lines is what happened
between them. A program that ended or only just began is left out of the
lists, not guessed at.

Which container is which only docker knows. It is asked when a sample met
a container without a name, beside the cycle and one question at a time,
so a docker that does not answer during a stall holds up neither a look
nor a sample; until it has answered, a container goes by the first twelve
characters of its id, and `.sample-containers` in the live dir holds the
names that are known.

A stall lasts seconds and looks are five minutes apart. So until the day
`SAMPLE_DENSE_UNTIL` in `apply.sh` names (28 February 2027), each look
leaves a sampler behind that writes the same line every thirty seconds
until the next look is due. It holds neither the cycle's lock nor its
output, ends before the next look and gives way to a newer one, so no
look ever waits for it. A sample only reads counters the kernel keeps
anyway; on a development computer one takes about a twentieth of a second
of one processor (measured there with fewer processes, not on the NAS).
After that day a look
writes one line again, with the same fields. A week of lines is kept at
either pace.

All stacks share this one machine, so when services of several stacks
lose their database for a few seconds at the same moment, this file says
whether the NAS itself stood still then, during what, and who was busy
(#847). It holds counts, sizes and names of programs and containers,
nothing of anybody's data; the names are of everything that runs on the
NAS, also what is not munni's. `nas-diag.yml` with
`file=host-sample.txt` fetches it.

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

**A limit that is reached is not a failure.** A red step says which of
two things happened. *FAILED on the NAS*: the NAS tried and lists the try
as failed (`DONE … failed`), with the poller's own lines beside it.
*Could not be confirmed*: the job stopped waiting while the NAS was still
on it, or before the NAS said how it ended; nothing is known to have gone
wrong, and the deploy may still be applied or already is. The apply step
also leaves `outcome=applied|failed|unconfirmed` for the steps after it.
A backup or a restore somebody asked for says the same two things.

**Starting a job again.** The stamp is `<sha>.<run number>`, the same in
every attempt of a run. A job that is started again first asks the NAS
what it has: a deploy it has applied, is applying right now, or holds
from an earlier attempt and has not started on, is not sent a second
time, and the job only follows it. So a run that turned red because its
wait ran out can be started again to keep watching; the NAS never gets
one deploy twice. A deploy that failed on the NAS and waits for its next
try is sent again, because the bundle may be the corrected one. A backup
asked for carries its run (`run<id>`) the same way: started again, the
job follows the first request and no second backup is made.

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
its key files and attachments. Receipt pictures and invoices that people
chose to keep are rows of the app's own database (the kind
`receiptFile`), not files beside it, so every night's `munni` dump holds
them; a photo that is only being read is never stored by the server. Not
in a night, because they are rebuilt or signed in again: caches (Valkey,
the OCR models, the vault's icons), pgAdmin's settings, and the connector
agents' own state and browser profiles. The full list is under
"Everything a stack keeps on the NAS" below.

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
poller cycle, never in a cycle that deployed. The hour and the days kept
are set on the wizard's platform card (the platform config stays the one
place they are written; a stack gets them with its next deploy). The
card names the NAS's time zone from `clock.txt`, a line the poller leaves
in the live dir at every look, and asks before fewer days are saved:
the next verified night removes what is older. A night that finds the NAS
busy (a deploy, another stack's backup, a restore) is owed until it is
made, also after midnight: it is late, never skipped. A night that was
not verified is tried again an hour later, three times in all.

**The night's backup and one somebody asked for are two backups.** One
asked for (a `BACKUP_<STACK>` stamp) is made at once, whatever the hour,
verified like any other, and noted as answered in
`.backup-asked_<stack>`. It is no try of the night and never takes the
night's place: asked for at one o'clock, the night still comes at three;
asked for at the hour, both are made, one a cycle. The night's own record
is `.backup_<stack>` (day, tries, verdict, when). A second backup on one
day gets the time in its folder's name and counts as that day for the
days that are kept.

`backup-status_<stack>.txt` in the live dir holds the last backup's own
lines and its verdict; `backup-status-night_<stack>.txt` and
`backup-status-asked_<stack>.txt` hold the last one of each kind, so a
backup asked for in the afternoon neither hides a night that failed nor
is laid at a good night's door. What a failing tool printed stays in
`backup.log` in the stack's folder, which only root reads.

**CI looks at it.** `backup.yml` runs every morning and by hand. Per
stack it reads the night's own verdict and is red when the night was not
verified or none was made in thirty hours. It also opens one small file of the night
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
- `fresh` is for a server that was made anew: the roles kept with the
  night go into it first, then everything goes as in a swap. See
  "Recovery on a new server or a new NAS" below. A swap never changes a
  server's roles.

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
  the night as it is and sends back nothing of what it had synced.
  Changes that were never sent, made offline, are kept on the device and
  sent by nothing: the app asks on Settings → Sync, per space, whether to
  send or discard them. Sending brings back what they changed, also where
  the night no longer has it. An app from before protocol 22 would send
  them by itself; the server refuses such an app until it is updated.

A device that was away meets the mark whenever it comes back, and a swap
made twice is settled twice. Three things a device cannot give back,
because they never were changes of a device: who is a member of which
space, the bank and shop connections, and invitations. Made after the
night, they are made again by hand: invite the member again, connect the
bank again. Until then a device keeps such a space or account as it is
and says so on its Sync page; nothing of it is erased.

**Who has access after a swap.** The night knows who had access then.
Who lost it since is known only to the database the swap set aside,
whose name the swap writes beside its mark (`restore-before:<id>`). At
its first start after the swap, before it answers anybody, the API reads
that database and takes away again what was taken away since the night:

- an account that was erased, with its data and its sign-in;
- a person whose access was suspended in the admin console;
- a member who left a space or was removed from it, and a role that was
  narrowed;
- a device that was disconnected, a withdrawn invitation, an ended
  friendship;
- a bank or shop connection that was removed, and an account, a shop or
  an event that a space no longer shares;
- a space that was erased: erased again after `recover`. After `rollback`
  it is back, as the rollback asked.

Nothing is ever given: a member, an invitation or a connection added
since the night stays away until it is made again by hand. A space made
after the night is not on the server; only a device of somebody who
owned it makes it again (`restore-owners:<space>`).

When it is done the API writes `restore-carried:<id>` with a count per
kind and says the same in the log, in lines that begin with
`restore access:`. Three things it cannot know and leaves as the night
had them, counted in that row:

- who had left a space that was erased since and that a `rollback`
  brings back: it returns with the members of the night, without the
  erased accounts;
- a bank account or a shared event that was deleted since: no mark is
  kept of those, so it is back. Its bank connection stays ended; the
  person deletes the account again;
- a space whose owner left, and whose new owner joined after the night,
  has no owner: a warning line counts them, nobody is promoted, and one
  is given by hand.

An invitation or a friend request that was accepted since the night is
spent: invite again. The apps are told whether everything was taken over
(`access` in what `GET /sync/generation` answers); where it was not, the
owner of a shared space is asked to check who is in it.

Keep `<name>__before_<id>` until the row `restore-carried:<id>` is
there. If that database cannot be read the API starts, lets nobody in
(every app reads "munni isn't available right now", keeps everything and
comes back by itself), writes one error line (`restore access: the
database from before the restore could not be used …`) and asks again
every minute. The same holds for the sign-in service's database
(`restore-before-sign-in:<id>`), and where the pass finished but names a
permission it could not read. When it can never be read, look at who has
access by hand and then let people in with one row, written on the
server itself:

```sh
docker compose --env-file .env -f <compose file> exec -T <postgres service> \
  psql -U munni -d munni -c "insert into \"AppSettings\" (\"Key\", \"Value\") select replace(\"Key\", 'restore:', 'restore-open:'), 'by hand' from \"AppSettings\" where \"Key\" like 'restore:%' order by \"Key\" desc limit 1 on conflict do nothing"
```

It counts at once, needs no restart, and holds for that restore only.

**Bank and shop connections.** The connector's database is put back to
the night as well, so it again knows connections that were removed
since. The pass above forgets each of them and writes down that the
connector is owed its end (`OwedSteps`); the API then asks the connector
by itself, at its start and again at a growing distance, until it
confirms. It does not matter whether the connector is up at that moment,
and nothing is fetched from such a connection meanwhile. An end that is
still owed after a day is one error line in the API's log.

After `fresh` nobody can tell which connections were removed since the
night. The mark says so (`restore-hold:<id>`), and the API's first start
puts **every** bank and shop connection on hold: nothing is fetched from
any of them. Each person sees "On hold after a restore" on the
connection's card, under Connected services or All accounts, and keeps
or removes it there; signing in again on it counts as keeping it. Its
owner, and nobody else, is also told by the notice an app shows once
after a restore and by the sync button on Home, until every connection
of theirs is kept or removed, on whichever device. The
admin console's Bank connections page counts how many still wait. The
hold is put on once (`restore-held:<id>`): a restart does not repeat it.
The same happens after a `swap` whose database from before cannot be
read. When a later start can read it, the connections that still stood
there are released by themselves and the removed ones are ended.

A run over a shop's older receipts that was under way that night goes no
further while its connection is on hold: the connector ends what the
night had queued when it starts, and the hold tells it once more to stop
(owed until it confirms, as an end is). A step on a person's own machine
hears of it within a minute. When the owner keeps the connection,
the next sync goes on from the last day that is in; nobody signs in for
it. There is nothing to look at by hand.

**The connector's database put back**, with the others or alone
(`DATABASE=connector`). The restore leaves a mark in it (a row in its
table `restores`). A connector that starts on such a database ends the
jobs of that night and fetches nothing until the API has said which
connections still stand. The API notices by itself: it looks when it
starts and every minute after, so it need not be restarted, and either
of the two may come up first. It settles each restore once
(`connector-restored:<id>` in `AppSettings` holds the counts, one
warning line in its log says them) and releases the connector:

- a connection both know goes on as it was; nobody is asked anything;
- one the API no longer has was removed since the night: it is ended at
  the connector again, and what an erased account had there is erased
  again;
- one made after the night is unknown to the connector: its card says to
  sign in again. The receipts and payments it brought stay, and older
  ones go on from where they were;
- one that was on hold stays on hold. One the two describe differently
  is put on hold.

Until that is done, a minute at most when both are up, a sync says that
munni could not do this right now and that nothing is wrong with the
connection. The apps do not start afresh for it: only the app's own database moves them.
A connector database put back by hand, without `restore.sh`, carries no
mark; the API notices it at its next look, because the last change it
names lies before one it named earlier. In that minute the connector
serves as that night: stop the API first when you do it by hand. Look
yourself at two things afterwards: the lab's canaries, and household
machines revoked since the night, which the connector knows again.

**The sign-in service.** Its database is put back to the night too. The
mark of a `swap` names the one that was set aside
(`restore-before-sign-in:<id>`), and the API's first start compares the
two, reading only, and asks the sign-in service through its management
interface to take away again what was taken away since:

- an operator's role. Until the service has confirmed it, and for tokens
  it handed out before that, the API refuses that person as an operator
  by itself (`operator-ended:<person>`);
- a sign-in that was suspended: the API refuses that person on every
  device from the first start on, before the service has heard of it;
- a sign-in that was deleted: it is suspended, not deleted, unless an
  invitation made it and nobody ever signed in to it. An account erased
  in munni is erased by the pass above;
- a sign-up invitation that was withdrawn or used.

The service need not be up at that moment: what is owed is kept and asked
again like the connections above. `restore-carried-sign-in:<id>` holds the
counts, and the log says them in lines that begin with `restore access:`.
Nothing is given: a role, a lifted suspension or an invitation from after
the night is given again by hand. Keep `logto__before_<id>` until that row
is there; where it cannot be read, nobody is let in, as above, until it
can be read or the row `restore-open:<id>` is written.

One thing cannot be carried: people who changed their password or
sign-in method since the backup change it again. Until then the old one
works. Somebody who changed it because it had leaked has to be told.

Every mode that puts a database back writes the mark, a new one each
time: `swap` and `fresh`. `check` and `rehearse` put nothing back and
write nowhere. A database put back by other means leaves the apps
unaware: see "Putting a database back without the workflow" below.

A new pair (`rotate=BACKUP_KEY`) cannot open the nights written before
it, and the vault keeps the newest key only. Rotate only when the key
leaked, and copy the old one out of the vault first if last week's nights
still matter.

The nights lie on the NAS they back up. They cover a broken database, a
bad migration or a mistake. Losing the NAS itself is the next section.

## Recovery on a new server or a new NAS

### What the loss of the NAS takes with it

| What | Where it is kept | After the NAS is gone |
|---|---|---|
| Code, templates, scripts, images | the repository and its registry | still there |
| The platform's config | the `MUNNI_PLATFORM_NAS` variable on GitHub | still there |
| Every secret of `infra/secrets.manifest.json`: the generated ones (database passwords, the key that seals connector sessions, push keys, machine credentials, the agents' fleet code) and the operator's own (banks, shops, stores) | each stack's GitHub environment; a workflow can use them, nobody can read them back | still there, for a workflow |
| `BACKUP_KEY`, the key that opens a stack's nights | the stack's GitHub environment, and a note in the platform's vault | for a workflow only: the vault is on the NAS |
| The databases: the app's (with the kept receipt pictures and invoices in it), the sign-in service's, the connector's, the error monitor's, each with its server's roles; and the vault's data | the NAS, and the nights in the backup folder **on the same NAS** | **gone, unless the backup folder was copied elsewhere** |
| DSM's settings for munni: reverse-proxy rules, the certificate, the live dir, the poller task | DSM | made again by the Bootstrap |
| Caches, pgAdmin's settings, the connector agents' state and browser profiles, the poller's own records | the NAS | gone and not needed: rebuilt, enrolled or signed in again |
| What each phone and browser holds | the device | still there: a device sends back what the night lacks (`recover`) |

### Everything a stack keeps on the NAS

Nothing of anybody's data is written to a folder of the NAS outside
these volumes: the servers keep no files of their own, and a statement
file or a receipt picture reaches the server as rows, never as a file.

| Volume or folder | What it holds | In a night |
|---|---|---|
| `pgdata` (each environment) | the database server: `munni` (everything people entered or imported: payments, accounts, spaces, plans, receipts with their lines, and the kept receipt pictures and invoices as rows), `logto` (accounts, sign-in methods, passkeys), `connector` (bank and shop connections with their sealed sessions, jobs), and the server's roles | yes: a dump of each database, the roles, the count of every table |
| `glitchtipdb` (shared) | the error monitor's database | yes |
| `vaultdata` (shared) | the vault: its database, key files and attachments | yes; its icon cache not |
| `agentstate…`, `privatestate…` (each environment) | which agent a container is to the connector platform | no: an agent enrols again by itself with its stack's fleet code |
| `agentprofiles…`, `privateprofiles…` (each environment) | the agents' browser profiles | no: a shop or bank is signed in again when it is next needed |
| `pgadmindata` (shared) | pgAdmin's own settings | no: rendered again |
| no volume: Valkey, the OCR service | a cache, the models | no: rebuilt |
| the live dir | bundles, the env files rendered from GitHub, logs, the poller's records and samples | no: made again by the Bootstrap and the first deploys |
| the backup folder | the nights | it is the backup: this is what must also exist elsewhere |

### Before it happens

A recovery can only give back what left the NAS while it still ran.
Neither of the first two does so by itself:

1. **The backup folder.** It holds encrypted files only, so any place
   will do: another NAS, a bucket, a disk that is taken away. A DSM Hyper
   Backup task on the shared folder, scheduled after the night's hour, is
   enough. Until such a copy exists the nights do not cover the loss of
   the NAS or of its volume.
2. **Each stack's backup key.** While the NAS runs, the vault note
   "Backup key (`<stack>`)" shows it. Keep a copy where the NAS is not.
   GitHub alone is enough for the recovery below, but then GitHub is the
   only place that has it, and only a workflow can use it there.
3. **The nights are looked at.** `backup.yml` is green every morning; a
   `check` of a night now and then proves that it opens and restores; a
   `rehearse` says how long the real thing would take.
4. **The platform config is published.** The wizard says so when this
   computer's copy differs from the one on GitHub.
5. **The operator's own secrets** (banks, shops, stores) can be had again
   from where they were issued. GitHub gives them to workflows only; the
   wizard's store on the set-up computer is the one readable copy.

### A database server made anew: mode `fresh`

A night holds each server's roles beside its dumps (`<service>.roles.sql`).
On the server a dump was taken from, those roles exist, so a `swap` never
touches them. A server made anew does not have them, or has them with
other passwords: the sign-in service makes its tenant roles with a new
password at its first start and keeps that password in its own database.
Put the night's database back there with a `swap`, and the service can no
longer sign in to its own database.

`fresh` is a swap with one step before it: the roles kept with the night
go into the new server first, with the passwords and rights they had. The
one role left out is the server's own superuser, which every service of
the new stack signs in with: it keeps the password the new stack gave it.
A role that is there already gets the night's password; none is dropped.
After that everything goes as in a swap: restored and counted beside what
the server holds, marked for the apps, then the renames. What the first
deploy gave the new server is kept as `<name>__before_<id>`, and a
database the new server does not have yet is simply put in its place.

Nothing else of a server is carried over. A dump does not hold settings
or rights given to a database as a whole; today no database here has any.

### The recovery, step by step

In this order. Every step is a workflow run or the wizard; nothing is
typed on the NAS.

1. **Nothing is rotated.** Every secret stays as GitHub holds it. The
   night's connector sessions open only with the key that sealed them,
   and a night only with its stack's backup key. A Bootstrap mints what
   is missing and leaves the rest.
2. **The new NAS**, prepared as for a first set-up (the wizard's platform
   page): DSM, Container Manager, the shared folders, the deploy account.
   Give it the address the old one had if at all possible: the installed
   apps know that address.
3. **The backup folder**, put back where the platform config says
   (`backup.folder`, by default `/backups/munni`), from the copy that was
   kept elsewhere.
4. **Configuration.** The platform's document is on GitHub and every job
   reads it from there. A computer that is to run the wizard fetches it
   on the platform card. A new address or DSM account is stored with the
   wizard, so the platform's secrets on GitHub name the new NAS.
5. **The shared stack.** Run its Bootstrap: it makes the proxy rules, the
   certificate, the live dir and the poller task, and chains a Deploy.
   Once that is applied, run `restore.yml` with mode `fresh`, the stack
   and its name once more in `confirm`. The error monitor's database and
   the vault's data are back: its database, its keys and its attachments,
   so every note in it, the backup keys among them. Run the Bootstrap
   once more.
6. **Each environment.** Run its Bootstrap (it chains a Deploy): that
   gives an empty stack on a database server made anew. Once it is
   applied, run `restore.yml` with mode `fresh` for its stack; `devices`
   stays `recover`. The night's roles go in first, then `munni`, `logto`
   and `connector`. The kept receipt pictures and invoices come with
   `munni`: they are rows of it. Then its Bootstrap once more, which
   chains a Deploy: what the Bootstrap keeps on GitHub (app ids, machine
   credentials) is then that of the sign-in database that came back.
7. **What comes back by itself.** The agents enrol again with their
   stack's fleet code. Caches fill again. The apps settle themselves
   against the night at their next sync and send back what they still
   hold (`recover`, above). Banks and shops are fetched again by the
   server.
8. **What people do again.** A shop asks for its sign-in on a device the
   next time it is needed. Members, connections and invitations made
   after the night are made again by hand. What was taken away after the
   night is back as well, an erased account included: a server made anew
   has no database from before to read it from. Look at accounts,
   members, roles and devices, and in the sign-in service at who is an
   operator, which sign-ins are suspended and which invitations are open; the app asks every owner of
   a shared space to check who is in it. Bank and shop connections wait
   by themselves: each person keeps or removes their own ("Bank and shop
   connections" above).
9. **Look.** The readiness of each api, a sign-in, one sync, a kept
   receipt picture opened on a second device, one bank fetch. Then
   `backup.yml` with `run_now` for each stack: the new NAS has its first
   verified night. Set the copy of the backup folder up again.
10. **Later.** What the first deploy made is kept beside the night
    (`__before_<id>`, `before-<id>` in the vault). Drop it when sure.

A night is only ever put back on the stack whose name its manifest
carries: production's night cannot be restored into another stack.

**What is lost for good** is what was written after the last night that
had left the NAS and that no device still holds: the error monitor's
events and the vault's changes since that night, and the memberships,
connections and invitations named in step 8.

### Putting a database back without the workflow: the limits

`restore.yml` is the supported way. A database can also be put back by
hand: a `pg_restore` of a dump that was opened with the key, a volume
copied back, a snapshot of the NAS. It then runs, but none of this is
done for you:

- **The apps are not told.** A device keeps its place in the database it
  synced with and forgets a change once the server took it. Both are only
  true for the database that answered. Put back without the mark, the
  server lacks what devices believe it has and nothing sends it again:
  devices then differ from each other and from the server without any
  message, what was deleted since the night is back for a newly installed
  device only, and nobody is told. The mark is one row in the app's
  database, written before its services start:
  `insert into "AppSettings" ("Key", "Value") values
  ('restore:<UTC time, as 20270131T030000Z>-<a name>', 'recover')`, or
  `'rollback'` to have devices take the night as it is. Written later it
  still works: the devices settle at their next sync. A second row,
  `('restore-hold:<the same time and name>', 'connections')`, written
  before the API starts, puts every bank and shop connection on hold
  until its owner keeps or removes it, as `fresh` does.
- **Nothing is counted.** The workflow restores beside the live database
  and counts every table against the night before anything is renamed.
  By hand a half-restored database can go live.
- **Nothing is set aside.** The workflow keeps what was live as
  `<name>__before_<id>`. A restore over the live database destroys it.
- **Access is the copy's.** Who lost access since the copy was made is
  known only to the database the workflow sets aside and names beside
  its mark. Put back by hand, an erased account, a removed member, a
  narrowed role, a disconnected device, an operator's role, a suspended
  sign-in, a withdrawn invitation and, without the `restore-hold:`
  row above, a removed connection are all back as the copy had them, and
  each is taken away again by hand.
- **One night for the whole stack.** The app's, the sign-in service's
  and the connector's databases belong together: an account or a
  connection that one of them knows and another does not leaves rows
  nobody can reach. The workflow puts back all of them or none.
- **Roles.** On a server that was made anew the night's roles go in first
  (that is `fresh`), or the sign-in service cannot sign in to its own
  database.
- **Only into its own stack.** Sealed connector sessions and push keys
  fit the stack whose secrets sealed them. A night in another stack is a
  stack that cannot open them, and, given production's secrets, one that
  acts as production towards banks, shops and phones.
- **A copy of the volume taken while the server runs** is not a backup of
  a database unless the whole volume is frozen in one instant. That is
  why a night is made of dumps.

### What was tried, and what was not

Tried on 27 December 2026, on real containers with made-up rows, on a
docker network that reaches nothing outside: a stack of Postgres 18, the
sign-in service (which keeps roles of its own) and the vault made a
verified night and was thrown away with its volumes. A server made anew,
with another database password, got the night back.

- After a plain `swap` on the new server none of the sign-in service's
  roles could sign in with the password its database remembers. That is
  why `fresh` exists. The swap had left the server's roles alone.
- After `fresh` the night's roles were on the server with the night's
  passwords and every one of them could sign in; the superuser still
  signed in with the new stack's password; every table counted equal to
  the night; what the new server had held was kept as `__before_<id>`;
  the mark for the apps was written; the sign-in service answered on the
  night.

Not tried: everything outside the database servers on a real replacement
NAS (DSM, the Bootstrap's proxy rules and certificate on another machine,
a new address). Those steps are the ones of a first set-up, which is how
every stack here came to be, but nobody has rehearsed them on a second
NAS.

### Trying a recovery without touching production

- `check` and `rehearse` on the NAS restore into a throwaway server
  without a network. They can be run on any night at any time.
- `fresh` itself is tried on made-up data: two compose projects on a
  docker network marked `internal`, one that makes a night and is thrown
  away, one made anew that gets it back. Nothing on such a network can
  reach a bank, a shop, a phone or the production stack.
- Never deploy a second copy of a production stack to try a recovery: it
  would carry production's keys and act as production towards banks,
  shops and phones.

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
