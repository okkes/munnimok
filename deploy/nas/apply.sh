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

# What the NAS had to carry, one line a sample, kept for a week (host-sample.txt in the live dir). When services
# lose their database for a few seconds, this says whether the NAS itself stood still at that minute, what it was
# doing and who was busy (#847). Every figure is a count, a size or the name of a program or container: nothing of
# anybody's data.
#   waited      the share of the last five minutes in which something waited for the processor, the disk or memory;
#               p10 the same over ten seconds, stalled10 the share in which everything waited (where the kernel counts)
#   top         the five programs that hold the most memory, each name:MB in memory+MB swapped out, added up over a
#               program's processes (shared memory counts once a process, so it is an order, not a sum)
#   span        the seconds since the sample before; cpu_top, io_top and fault_top name who used the processor
#               (seconds), the disk (MB) and had to fetch memory back from disk (times) in them
#   containers  the same per container, added up over its processes: name:seconds:MB of disk:times:MB held
#   cpu_ticks   total:idle:waiting-for-disk since the NAS started; disk  KB read:KB written:ms busy:whole disks
PROC="${MUNNI_PROC_DIR:-/proc}"
# two samplers may overlap for a moment: each writes beside the state under a name of its own
SAMPLE_ID="$$"
busy_sample() {
  {
    grep -H -m 1 -e docker "$PROC"/[0-9]*/cgroup
    grep -H -e '^Name:' -e '^VmRSS:' -e '^VmSwap:' "$PROC"/[0-9]*/status
    grep -H . "$PROC"/[0-9]*/stat
    grep -H -e '^read_bytes:' -e '^write_bytes:' "$PROC"/[0-9]*/io
  } 2>/dev/null | awk -v proc="$PROC/" -v state="$LIVE/.sample-state" -v fresh="$LIVE/.sample-state.$SAMPLE_ID" -v names="$LIVE/.sample-containers" -v unnamed="$LIVE/.sample-unnamed" -v now="$(date +%s)" '
    function five(v, kind,    i, n, pick, list, shown) {
      list = ""
      for (i = 0; i < 5; i++) {
        pick = ""
        for (n in v) if (!(n in used) && v[n] > 0 && (pick == "" || v[n] > v[pick])) pick = n
        if (pick == "") break
        used[pick] = 1
        if (kind == "mem") shown = label[pick]
        else if (kind == "cpu") shown = sprintf("%.1f", v[pick] / 100)
        else if (kind == "io") shown = sprintf("%.1f", v[pick] / 1048576)
        else shown = sprintf("%.0f", v[pick])
        list = list (list == "" ? "" : ",") pick ":" shown
      }
      for (n in used) delete used[n]
      return list == "" ? "-" : list
    }
    function three(v,    i, k, pick) {
      for (i = 0; i < 3; i++) {
        pick = ""
        for (k in v) if (!(k in used) && v[k] > 0 && (pick == "" || v[k] > v[pick])) pick = k
        if (pick == "") break
        used[pick] = 1; busy[pick] = 1
      }
      for (k in used) delete used[k]
    }
    function some(n) { return n > 0 ? n : 0 }
    index($0, proc) == 1 {
      line = substr($0, length(proc) + 1)
      cut = index(line, ":")
      slash = index(line, "/")
      if (cut == 0 || slash == 0 || slash > cut) next
      pid = substr(line, 1, slash - 1)
      kind = substr(line, slash + 1, cut - slash - 1)
      rest = substr(line, cut + 1)
      if (kind == "status") {
        split(rest, f, /[ \t]+/)
        if (f[1] == "Name:") { n = f[2]; gsub(/[^A-Za-z0-9._@+-]/, "_", n); name[pid] = n }
        else if (f[1] == "VmRSS:") rss[pid] = f[2]
        else if (f[1] == "VmSwap:") swp[pid] = f[2]
      } else if (kind == "stat") {
        sub(/^.*\) /, "", rest)
        split(rest, f, " ")
        ticks[pid] = f[12] + f[13]
        faults[pid] = f[10]
      } else if (kind == "io") {
        split(rest, f, /[ \t]+/)
        bytes[pid] += f[2]
      } else if (kind == "cgroup") {
        parts = split(rest, part, "/")
        for (i = 1; i <= parts; i++) {
          q = part[i]; sub(/^docker-/, "", q); sub(/\.scope$/, "", q)
          if (length(q) == 64 && q !~ /[^0-9a-f]/) { box[pid] = q; break }
        }
      }
    }
    END {
      span = "-"
      while ((getline row < state) > 0) {
        split(row, s, " ")
        if (s[1] == "@") { if (now - s[2] > 0) span = now - s[2]; known = 1 }
        else if (s[1] == "p") { was_t[s[2]] = s[3]; was_b[s[2]] = s[4]; was_f[s[2]] = s[5] }
        else if (s[1] == "c") { cwas_t[s[2]] = s[3]; cwas_b[s[2]] = s[4]; cwas_f[s[2]] = s[5] }
      }
      close(state)
      while ((getline row < names) > 0) { split(row, s, " "); gsub(/[^A-Za-z0-9._@+-]/, "_", s[2]); called[s[1]] = s[2] }
      close(names)
      for (p in name) {
        n = name[p]; mem[n] += rss[p]; out[n] += swp[p]; t[n] += ticks[p]; b[n] += bytes[p]; mf[n] += faults[p]
        if (p in box) { c = box[p]; ct[c] += ticks[p]; cb[c] += bytes[p]; cf[c] += faults[p]; cm[c] += rss[p] }
      }
      print "@ " now > fresh
      for (n in mem) {
        printf "p %s %.0f %.0f %.0f\n", n, t[n], b[n], mf[n] > fresh
        both[n] = int(mem[n] / 1024) + int(out[n] / 1024)
        label[n] = int(mem[n] / 1024) "+" int(out[n] / 1024)
        if (known && (n in was_t)) { dt[n] = t[n] - was_t[n]; db[n] = b[n] - was_b[n]; df[n] = mf[n] - was_f[n] }
      }
      for (c in ct) {
        printf "c %s %.0f %.0f %.0f\n", c, ct[c], cb[c], cf[c] > fresh
        if (!(c in called)) { called[c] = substr(c, 1, 12); print c > unnamed }
        if (known && (c in cwas_t)) { cdt[c] = ct[c] - cwas_t[c]; cdb[c] = cb[c] - cwas_b[c]; cdf[c] = cf[c] - cwas_f[c] }
      }
      close(fresh)
      printf "top=%s span=%s cpu_top=%s io_top=%s fault_top=%s\n", five(both, "mem"), span, five(dt, "cpu"), five(db, "io"), five(df, "count")
      # a container is named when it is among the three busiest by processor, by disk or by memory fetched back
      three(cdt); three(cdb); three(cdf)
      list = ""
      while (1) {
        pick = ""
        for (c in busy) if (pick == "" || cdt[c] > cdt[pick]) pick = c
        if (pick == "") break
        delete busy[pick]
        list = list (list == "" ? "" : ",") called[pick] ":" sprintf("%.1f", some(cdt[pick]) / 100) ":" sprintf("%.1f", some(cdb[pick]) / 1048576) ":" sprintf("%.0f", some(cdf[pick])) ":" int(cm[pick] / 1024)
      }
      print "containers=" (list == "" ? "-" : list)
    }'
  mv -f "$LIVE/.sample-state.$SAMPLE_ID" "$LIVE/.sample-state" 2>/dev/null
}
# Which container is which only docker knows. It is asked when a sample met one without a name, beside the cycle
# and one question at a time: a docker that does not answer during a stall holds up neither a look nor a sample
containers_named() {
  [ -f "$LIVE/.sample-unnamed" ] || return 0
  rm -f "$LIVE/.sample-unnamed"
  command -v docker >/dev/null 2>&1 || return 0
  asking="$(cat "$LIVE/.sample-naming.pid" 2>/dev/null | tr -cd '0-9')"
  if [ -n "$asking" ] && kill -0 "$asking" 2>/dev/null; then return 0; fi
  ( docker ps --no-trunc --format '{{.ID}} {{.Names}}' >"$LIVE/.sample-containers.new" && mv -f "$LIVE/.sample-containers.new" "$LIVE/.sample-containers" ) </dev/null >/dev/null 2>&1 9>&- &
  echo $! >"$LIVE/.sample-naming.pid" 2>/dev/null || true
}
host_sample() {
  [ -r "$PROC/loadavg" ] || return 0
  load="$(cut -d' ' -f1-3 "$PROC/loadavg" | tr ' ' ',')"
  mem="$(awk '/^MemAvailable:/ { a = $2 } /^SwapTotal:/ { t = $2 } /^SwapFree:/ { f = $2 } END { printf "%d %d", a, t - f }' "$PROC/meminfo" 2>/dev/null)"
  swaps="$(awk '/^pswpin / { i = $2 } /^pswpout / { o = $2 } END { printf "%d %d", i, o }' "$PROC/vmstat" 2>/dev/null)"
  waits=""; short=""; stalled=""
  for what in cpu io memory; do
    share="$(sed -n 's/^some .*avg300=\([0-9.]*\).*/\1/p' "$PROC/pressure/$what" 2>/dev/null | head -n 1)"
    waits="$waits $what=${share:--}"
    share="$(sed -n 's/^some avg10=\([0-9.]*\).*/\1/p' "$PROC/pressure/$what" 2>/dev/null | head -n 1)"
    short="$short,$what:${share:--}"
    share="$(sed -n 's/^full avg10=\([0-9.]*\).*/\1/p' "$PROC/pressure/$what" 2>/dev/null | head -n 1)"
    [ "$what" = cpu ] || stalled="$stalled,$what:${share:--}"
  done
  ticks="$(awk '$1 == "cpu" { total = 0; for (i = 2; i <= 9; i++) total += $i; printf "%.0f:%.0f:%.0f", total, $5, $6; exit }' "$PROC/stat" 2>/dev/null)"
  disk="$(awk '$3 ~ /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|sata[0-9]+|sas[0-9]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+)$/ { r += $6; w += $10; busy += $13; disks += 1 } END { if (disks) printf "%.0f:%.0f:%.0f:%d", r / 2, w / 2, busy, disks }' "$PROC/diskstats" 2>/dev/null)"
  doing="$(head -n 1 "$LIVE/operation.txt" 2>/dev/null | cut -d' ' -f2,3 | tr ' ' ':')"
  busy="$(busy_sample)"
  programs="$(printf '%s\n' "$busy" | sed -n 1p)"
  boxes="$(printf '%s\n' "$busy" | sed -n 2p)"
  echo "$(date +%s) load=$load mem_available_kb=${mem% *} swap_used_kb=${mem#* } swapped_in=${swaps% *} swapped_out=${swaps#* } waited$waits doing=${doing:--} ${programs:-top=- span=- cpu_top=- io_top=- fault_top=-} p10=${short#,} stalled10=${stalled#,} cpu_ticks=${ticks:--} disk=${disk:--} ${boxes:-containers=-}" >>"$LIVE/host-sample.txt"
  if [ "$(wc -l <"$LIVE/host-sample.txt")" -gt 21000 ]; then
    tail -n 20160 "$LIVE/host-sample.txt" >"$LIVE/host-sample.txt.new.$SAMPLE_ID" && mv -f "$LIVE/host-sample.txt.new.$SAMPLE_ID" "$LIVE/host-sample.txt"
  fi
}
# Looks are five minutes apart and a stall lasts seconds. Until the day named, each look also leaves a sampler
# behind that notes the same line every half minute until the next look is due; after that day it is one line a
# look again. The sampler holds nothing of the cycle (not its lock, not its output), ends before the next look and
# gives way to a newer one, so no look ever waits for it
SAMPLE_SECONDS="${MUNNI_SAMPLE_SECONDS:-30}"
SAMPLE_DENSE_UNTIL="${MUNNI_SAMPLE_DENSE_UNTIL:-20270228}"
SAMPLE_RUN=0
sample_now() {
  host_sample 2>/dev/null || true
  containers_named
  [ "$SAMPLE_SECONDS" -ge 10 ] 2>/dev/null || return 0
  [ "$(date '+%Y%m%d')" -le "$SAMPLE_DENSE_UNTIL" ] 2>/dev/null || return 0
  SAMPLE_RUN=$(( SAMPLE_RUN + 1 ))
  sampler="$$.$SAMPLE_RUN"
  echo "$sampler" >"$LIVE/.sampler" 2>/dev/null || return 0
  (
    trap '' HUP
    SAMPLE_ID="$sampler"
    until=$(( $(date +%s) + 285 ))
    left=$(( 300 / SAMPLE_SECONDS - 1 ))
    while [ "$left" -gt 0 ]; do
      sleep "$SAMPLE_SECONDS"
      [ "$(cat "$LIVE/.sampler" 2>/dev/null)" = "$sampler" ] || exit 0
      [ "$(date +%s)" -le "$until" ] || exit 0
      host_sample
      left=$(( left - 1 ))
    done
  ) </dev/null >/dev/null 2>&1 9>&- &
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
    # no look happens while a step runs: the sampling is kept going from here meanwhile
    if [ $(( waited % 300 )) -eq 0 ]; then sample_now; fi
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
sample_now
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
