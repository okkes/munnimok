#!/bin/sh
# NAS-side deploy poller (DSM Task Scheduler, ~5 min): GitHub publishes munni-<stack>.tgz + a stamp
# VERSION_<STACK> into $PUBLISHED (deploy-nas.yml); a new stamp unpacks the bundle and runs update.sh.
# A stamp reading "remove" tears the stack down. .applied_<stack> in $LIVE holds the last stamp applied.
#
# It ships IN every bundle and updates itself, so the scheduler runs a throwaway copy (tar would
# overwrite a running script):
#   cd "<live dir>" && cp apply.sh .apply.run && MUNNI_LIVE_DIR="<live dir>" MUNNI_PUBLISHED_DIR="<live dir>/published" sh .apply.run
set -u

LIVE="${MUNNI_LIVE_DIR:-$(cd "$(dirname "$0")" && pwd)}"
PUBLISHED="${MUNNI_PUBLISHED_DIR:-$LIVE/published}"
LOG="$LIVE/deploy.log"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >>"$LOG"; }

date +%s >"$LIVE/.apply.heartbeat" 2>/dev/null || true

# pgrep is not on every NAS
children_of() {
  if command -v pgrep >/dev/null 2>&1; then pgrep -P "$1" 2>/dev/null; return 0; fi
  # "pid (name) state parent …": a name may hold spaces, so each line is cut at its closing bracket
  cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^\([0-9]*\) .*) [^ ]* \([0-9]*\) .*$/\1 \2/' | awk -v parent="$1" '$2 == parent { print $1 }'
}
# PID first, then all under it — listed before anything is killed: the child of a dead parent can no longer be found
tree_of() {
  echo "$1"
  for child in $(children_of "$1"); do tree_of "$child"; done
}

# What the NAS had to carry, one line a look and one every five minutes of a long step, kept for a week
# (host-sample.txt in the live dir). When services lose their database for a few seconds, this says whether the NAS
# itself stood still at that minute and what it was doing (#847). "waited" is the share of the last five minutes in
# which something waited for the processor, the disk or memory, where the kernel counts that. "top" names the five
# programs that hold the most memory, each as name:MB in memory+MB swapped out, added up over a program's processes
# (shared memory counts once a process, so it is an order, not a sum): how much is known without it, not who
host_sample() {
  [ -r /proc/loadavg ] || return 0
  load="$(cut -d' ' -f1-3 /proc/loadavg | tr ' ' ',')"
  mem="$(awk '/^MemAvailable:/ { a = $2 } /^SwapTotal:/ { t = $2 } /^SwapFree:/ { f = $2 } END { printf "%d %d", a, t - f }' /proc/meminfo 2>/dev/null)"
  swaps="$(awk '/^pswpin / { i = $2 } /^pswpout / { o = $2 } END { printf "%d %d", i, o }' /proc/vmstat 2>/dev/null)"
  waits=""
  for what in cpu io memory; do
    share="$(sed -n 's/^some .*avg300=\([0-9.]*\).*/\1/p' "/proc/pressure/$what" 2>/dev/null | head -n 1)"
    waits="$waits $what=${share:--}"
  done
  doing="$(head -n 1 "$LIVE/operation.txt" 2>/dev/null | cut -d' ' -f2,3 | tr ' ' ':')"
  top="$(cat /proc/[0-9]*/status 2>/dev/null | awk '
    /^Name:/ { name = $2; gsub(/[,:]/, "_", name) }
    /^VmRSS:/ { held[name] += $2 }
    /^VmSwap:/ { out[name] += $2 }
    END { for (n in held) { in_mb = int(held[n] / 1024); out_mb = int(out[n] / 1024); printf "%d %s:%d+%d\n", in_mb + out_mb, n, in_mb, out_mb } }' | sort -rn | head -n 5 | cut -d' ' -f2 | tr '\n' ',' | sed 's/,$//')"
  echo "$(date +%s) load=$load mem_available_kb=${mem% *} swap_used_kb=${mem#* } swapped_in=${swaps% *} swapped_out=${swaps#* } waited$waits doing=${doing:--} top=${top:--}" >>"$LIVE/host-sample.txt"
  if [ "$(wc -l <"$LIVE/host-sample.txt")" -gt 2100 ]; then
    tail -n 2016 "$LIVE/host-sample.txt" >"$LIVE/host-sample.txt.new" && mv -f "$LIVE/host-sample.txt.new" "$LIVE/host-sample.txt"
  fi
}

# DSM starts no new cycle while one runs, so a command that never returns would hold every later deploy: the
# cycle keeps the limit itself. 124 = the limit passed, the command and all it started were killed.
# 9>&-: nothing the cycle starts may inherit its lock — left behind, it would keep every later cycle out
STEP_LIMIT="${MUNNI_STEP_LIMIT:-3600}"
# a step that needs longer names it here for its own run (a swap restore says how long it may take)
STEP_NOW=""
limited() {
  step_limit="${STEP_NOW:-$STEP_LIMIT}"
  # until when this step may run: a later cycle that finds the lock held takes its holder for hung only after that
  echo $(( $(date +%s) + step_limit + 300 )) >"$LIVE/.apply.deadline" 2>/dev/null || true
  "$@" 9>&- </dev/null &
  step=$!
  waited=0
  while kill -0 "$step" 2>/dev/null; do
    if [ "$waited" -ge "$step_limit" ]; then
      for p in $(tree_of "$step"); do kill -9 "$p" 2>/dev/null; done
      wait "$step" 2>/dev/null
      return 124
    fi
    sleep 2
    waited=$(( waited + 2 ))
    # no look happens while a step runs: the sample is taken from here meanwhile
    if [ $(( waited % 300 )) -eq 0 ]; then host_sample 2>/dev/null || true; fi
  done
  wait "$step"
}

# never run two applies at once (an image pull can outlast the schedule);
# a holder older than 90 minutes AND past the time its own step may take is a hung apply and is killed: a restore
# beside the live databases may rightly take hours, and killing it between two renames would leave a stack down
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LIVE/.apply.lock2"
  if ! flock -n 9; then
    holder="$(cat "$LIVE/.apply.pid" 2>/dev/null || echo)"
    started="$(cat "$LIVE/.apply.started" 2>/dev/null || echo 0)"
    deadline="$(cat "$LIVE/.apply.deadline" 2>/dev/null | tr -cd '0-9')"
    age=$(( $(date +%s) - started ))
    overdue=0
    [ "$age" -gt 5400 ] && [ "$(date +%s)" -gt "${deadline:-0}" ] && overdue=1
    if [ -n "$holder" ] && [ "$overdue" -eq 1 ] && grep -q "apply" "/proc/$holder/cmdline" 2>/dev/null; then
      log "apply held by PID $holder for ${age}s — killing the stale holder; next cycle retries"
      for p in $(tree_of "$holder"); do kill -9 "$p" 2>/dev/null; done
    elif [ "$overdue" -eq 1 ]; then
      log "apply lock held >90min with no identifiable holder — waiting; if this repeats, reboot the NAS or clear the lock"
    fi
    echo "another apply is running (pid ${holder:-?}, ${age}s) — skipped"
    exit 0
  fi
  echo $$ >"$LIVE/.apply.pid"
  date +%s >"$LIVE/.apply.started"
  rm -f "$LIVE/.apply.deadline"
fi

# What this cycle is doing, for whoever waits on it (a deploy job, a backup or restore somebody asked for): one NOW
# line and the last operations that ended (infra/modules/nasOps.mjs reads it). Written beside and moved into place,
# so a reader never meets half a file; "idle" with the time of this look is how a reader knows the poller runs
OPS="$LIVE/operation.txt"
op_write() { # op_write NOW-LINE [DONE-LINE]
  {
    echo "$1"
    grep '^DONE ' "$OPS" 2>/dev/null | tail -n 19
    if [ -n "${2:-}" ]; then echo "$2"; fi
  } >"$OPS.new" 2>/dev/null && mv -f "$OPS.new" "$OPS"
}
op_begin() { # op_begin KIND STACK [REF]
  OP_KIND="$1"; OP_STACK="$2"; OP_AT="$(date +%s)"
  OP_REF="$(printf '%s' "${3:-}" | tr -cd 'A-Za-z0-9._-')"
  op_write "NOW $OP_KIND $OP_STACK ${OP_REF:--} $OP_AT"
}
op_end() { # op_end ok|failed
  op_write "NOW idle - - $(date +%s)" "DONE $OP_KIND $OP_STACK ${OP_REF:--} $1 $OP_AT $(date +%s)"
}
op_write "NOW idle - - $(date +%s)"
host_sample 2>/dev/null || true
# a night starts at an hour on THIS clock: its zone, for whoever picks that hour without sitting at the NAS
echo "$(date +%s) $(date '+%z %Z')" >"$LIVE/clock.txt.new" 2>/dev/null && mv -f "$LIVE/clock.txt.new" "$LIVE/clock.txt"

stack_of() { echo "$1" | sed 's/^VERSION_//' | tr 'A-Z_' 'a-z-' | sed 's/^/munni-/'; }
key_of() { echo "$1" | sed 's/^munni-//' | tr 'a-z-' 'A-Z_'; }
compose_of() { ls "$1"/docker-compose.*.yml 2>/dev/null | head -n 1; }
# a cycle that deployed something leaves backups and restores to the next one
deployed=0

apply_stack() { # apply_stack STACK
  stack="$1"
  stamp="VERSION_$(echo "$stack" | sed 's/^munni-//' | tr 'a-z-' 'A-Z_')"
  bundle="$stack.tgz"
  marker=".applied_$stack"
  compose="docker-compose.$stack.yml"
  target="$(dirname "$LIVE")/$stack"
  [ -f "$PUBLISHED/$stamp" ] || return 0
  new="$(cat "$PUBLISHED/$stamp" | tr -d '[:space:]')"
  old="$(cat "$LIVE/$marker" 2>/dev/null || echo none)"
  # "remove" is checked BEFORE the nothing-new shortcut: an older script stored it as a version marker
  if [ "$new" = "remove" ]; then
    [ "$old" = "removed" ] && return 0
    deployed=1
    op_begin remove "$stack"
    if [ -d "$target" ]; then
      log "removal requested for $stack — stopping its containers and deleting $target"
      (cd "$target" && limited docker compose --env-file .env -f "$compose" down -v --remove-orphans) >>"$LOG" 2>&1 || log "compose down failed for $stack (continuing with the folder)"
      rm -rf "$target"
    fi
    rm -f "$PUBLISHED/$bundle" "$PUBLISHED/$stamp"
    echo removed >"$LIVE/$marker"
    log "$stack removed"
    op_end ok
    return 0
  fi
  [ "$new" = "$old" ] && return 0
  deployed=1
  op_begin deploy "$stack" "$new"
  mkdir -p "$target"
  log "new deploy $stamp=$new (was $old) — unpacking $bundle into $target"
  if ! tar -xzf "$PUBLISHED/$bundle" -C "$target"; then
    log "unpack of $bundle FAILED — leaving $stack untouched"
    op_end failed
    return 1
  fi
  log "updating $stack"
  done_rc=0
  limited sh "$target/update.sh" "$compose" >>"$LOG" 2>&1 || done_rc=$?
  if [ "$done_rc" -eq 0 ]; then
    log "$stack ok"
    # the marker first: whoever reads that the deploy ended well finds it applied
    echo "$new" >"$LIVE/$marker"
    op_end ok
  else
    [ "$done_rc" -eq 124 ] && log "$stack: its update was still running after ${STEP_LIMIT}s and was stopped"
    log "$stack FAILED (see above) — what had already started may run the new version; retried next cycle"
    op_end failed
    return 1
  fi
}

rc=0
# the shared stack first: the environments join its network
shared=""
envs=""
for f in "$PUBLISHED"/VERSION_*; do
  [ -f "$f" ] || continue
  s="$(stack_of "$(basename "$f")")"
  case "$s" in *-shared) shared="$s" ;; *) envs="$envs $s" ;; esac
done
[ -n "$shared" ] && { apply_stack "$shared" || rc=1; }
for s in $envs; do apply_stack "$s" || rc=1; done

# .logto-seed-pending / .glitchtip-seed-pending: a seed that could not run yet (service booting), retried each cycle
for d in "$(dirname "$LIVE")"/munni-*; do
  [ -d "$d" ] || continue
  if { [ -f "$d/.logto-seed-pending" ] || [ -f "$d/.glitchtip-seed-pending" ]; } && [ -f "$d/update.sh" ]; then
    compose="$(ls "$d"/docker-compose.*.yml 2>/dev/null | head -n 1)"
    log "seed pending in $(basename "$d") — retrying"
    op_begin seed "$(basename "$d")"
    if (cd "$d" && limited sh ./update.sh --seed "$(basename "$compose")") >>"$LOG" 2>&1; then
      op_end ok
    else
      log "seed retry in $(basename "$d") failed — next cycle"
      op_end failed
    fi
  fi
done

# backup.sh and restore.sh ride in every bundle. Each stack is backed up once a night (from the hour its env file
# names, three tries an hour apart) and at once when a BACKUP_<STACK> stamp asks: two backups that never count for
# each other. A restore somebody sent (RESTORE_<STACK> + restore-<stack>.key) is answered once. One of these per
# cycle: DSM starts no new cycle, so no deploy either, while this one runs.
export MUNNI_LIVE_DIR="$LIVE"
run_backup() { # run_backup DIR STACK night|asked
  log "backup of $2 ($3) started"
  op_begin backup "$2" "$3"
  backup_rc=0
  (cd "$1" && limited sh ./backup.sh "$(basename "$(compose_of "$1")")") >>"$LOG" 2>&1 || backup_rc=$?
  if [ "$backup_rc" -eq 124 ]; then
    log "backup of $2: still running after ${STEP_LIMIT}s and was stopped"
    echo "RESULT failed $(date +%s) $2 - 0 0" >"$LIVE/backup-status_$2.txt"
  fi
  # each kind keeps its own verdict: one asked for in the afternoon must not stand in front of the night's
  cp -f "$LIVE/backup-status_$2.txt" "$LIVE/backup-status-$3_$2.txt.new" 2>/dev/null && mv -f "$LIVE/backup-status-$3_$2.txt.new" "$LIVE/backup-status-$3_$2.txt"
  if [ "$backup_rc" -eq 0 ]; then
    log "backup of $2 ($3) verified"
    op_end ok
  else
    log "backup of $2 ($3) NOT verified (backup-status_$2.txt says why)"
    op_end failed
  fi
  return "$backup_rc"
}
answer_restore() { # answer_restore DIR STACK KEY ASKED
  request="$1/.restore-request"
  sent="$PUBLISHED/restore-$2.key"
  log "restore request $4 for $2"
  op_begin restore "$2" "$4"
  restore_rc=1
  rm -rf "$request"
  ( umask 077; mkdir -p "$request" && cp "$PUBLISHED/RESTORE_$3" "$request/request.conf" && cp "$sent" "$request/key.pem" ) 2>>"$LOG"
  # the request carries the key that opens the nights: it leaves the shared folder before anything else happens
  rm -f "$sent"
  if [ -s "$request/key.pem" ] && [ -s "$request/request.conf" ]; then
    restore_rc=0
    # the script says how long this request may take (hours, for a restore beside the live databases); an older
    # one says nothing and keeps the cycle's own limit
    need="$( (cd "$1" && sh ./restore.sh --limit "$request") 2>/dev/null | head -n 1 | tr -cd '0-9')"
    [ "${need:-0}" -gt "$STEP_LIMIT" ] && STEP_NOW="$need"
    (cd "$1" && limited sh ./restore.sh "$(basename "$(compose_of "$1")")" "$request") >>"$LOG" 2>&1 || restore_rc=$?
    if [ "$restore_rc" -eq 124 ]; then
      log "restore request $4 for $2: still running after ${STEP_NOW:-$STEP_LIMIT}s and was stopped"
      echo "RESULT failed $(date +%s) $2 $4 -" >"$LIVE/restore-status_$2.txt"
    fi
    STEP_NOW=""
    if [ "$restore_rc" -eq 0 ]; then log "restore request $4 for $2 done"; else log "restore request $4 for $2 NOT done (restore-status_$2.txt says why)"; fi
  else
    log "restore request $4 for $2: its key did not arrive — nothing done"
    echo "RESULT failed $(date +%s) $2 $4 -" >"$LIVE/restore-status_$2.txt"
  fi
  rm -rf "$request"
  rm -f "$PUBLISHED/RESTORE_$3"
  echo "$4" >"$LIVE/.restore-done_$2"
  if [ "$restore_rc" -eq 0 ]; then op_end ok; else op_end failed; fi
}
if [ "$deployed" -eq 0 ]; then
  today="$(date '+%Y-%m-%d')"
  hour="$(date '+%H' | sed 's/^0//')"
  minute="$(date '+%M' | sed 's/^0//')"
  now="$(date +%s)"
  for d in "$(dirname "$LIVE")"/munni-*; do
    [ -d "$d" ] && [ -f "$d/.env" ] && [ "$d" != "$LIVE" ] || continue
    stack="$(basename "$d")"
    key="$(key_of "$stack")"
    # a key whose request is gone (it was answered, or its stamp never came) does not stay in the shared folder
    if [ -f "$PUBLISHED/restore-$stack.key" ] && [ ! -f "$PUBLISHED/RESTORE_$key" ] && [ -n "$(find "$PUBLISHED/restore-$stack.key" -mmin +10 2>/dev/null)" ]; then
      rm -f "$PUBLISHED/restore-$stack.key"
      log "a restore key for $stack lay in the shared folder without a request — removed"
    fi
    if [ -f "$PUBLISHED/RESTORE_$key" ] && [ -f "$d/restore.sh" ]; then
      asked="$(sed -n 's/^ID=//p' "$PUBLISHED/RESTORE_$key" | head -n 1 | tr -cd '0-9a-z')"
      if [ -n "$asked" ] && [ "$asked" != "$(cat "$LIVE/.restore-done_$stack" 2>/dev/null)" ]; then
        answer_restore "$d" "$stack" "$key" "$asked"
        break
      fi
    fi
    # a stack without a certificate has nothing to encrypt to: its Bootstrap has not minted one yet
    [ -f "$d/backup.sh" ] && grep -q '^BACKUP_CERT=.' "$d/.env" || continue
    b_day=""; b_tries=0; b_verdict=""; b_at=0
    [ -f "$LIVE/.backup_$stack" ] && read -r b_day b_tries b_verdict b_at <"$LIVE/.backup_$stack"
    asked=""
    [ -f "$PUBLISHED/BACKUP_$key" ] && asked="$(tr -d '[:space:]' <"$PUBLISHED/BACKUP_$key")"
    at="$(sed -n 's/^BACKUP_HOUR=//p' "$d/.env" | head -n 1 | tr -cd '0-9')"
    # the night a stack owes is the newest one whose hour has come. It stays owed until it is made: a cycle that
    # deployed, another stack's backup, even the day turning only make it later, never skipped
    slot=$(( now - ${hour:-0} * 3600 - ${minute:-0} * 60 + ${at:-3} * 3600 ))
    [ "$slot" -gt "$now" ] && slot=$(( slot - 86400 ))
    kind=""
    if [ -n "$asked" ] && [ "$asked" != "$(cat "$LIVE/.backup-asked_$stack" 2>/dev/null)" ]; then
      kind=asked
    elif [ ! -f "$LIVE/.backup_$stack" ]; then
      # a stack that never had a night owes none from before it was here
      if [ "${hour:-0}" -ge "${at:-3}" ]; then kind=night; fi
    elif [ "${b_at:-0}" -lt "$slot" ]; then
      kind=night; b_tries=0
    elif [ "$b_verdict" != ok ] && [ "${b_tries:-0}" -lt 3 ] && [ $(( now - ${b_at:-0} )) -ge 3600 ]; then
      kind=night
    fi
    [ -n "$kind" ] || continue
    verdict=ok
    run_backup "$d" "$stack" "$kind" || { verdict=failed; rc=1; }
    # what was asked for is noted as answered and nothing else: it is no try of the night and never takes its place
    if [ "$kind" = asked ]; then
      echo "$asked" >"$LIVE/.backup-asked_$stack"
    else
      echo "$today $(( ${b_tries:-0} + 1 )) $verdict $(date +%s)" >"$LIVE/.backup_$stack"
    fi
    break
  done
fi

state=""
for m in "$LIVE"/.applied_*; do [ -f "$m" ] && state="$state $(basename "$m" | sed 's/^.applied_//')=$(cat "$m")"; done
echo "cycle done rc=$rc${state:- (nothing applied yet)}"
exit $rc
