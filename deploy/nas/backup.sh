#!/bin/sh
# One stack's backup on the Synology NAS (as root), run by deploy/nas/apply.sh once a night or by hand:
#   sh /volume1/docker/munni-nas-prod/backup.sh docker-compose.munni-nas-prod.yml
#
# In order:
#   1. dumps every database of the stack's postgres services with pg_dump, plus the roles, and the vault's data
#      where the stack runs the vault;
#   2. restores every dump into a THROWAWAY postgres without a network and counts the rows of every table there
#      against the live counts taken before and after the dump;
#   3. encrypts every file to the stack's backup certificate (the key that opens them is not on the NAS) and
#      moves the night into <backup folder>/<stack>/<date>;
#   4. keeps the last nights and removes older ones, only after a night that was verified.
# It only reads the live services: nothing is changed, stopped or restarted.
# a root task can start with a short PATH: the usual folders go BEHIND what the caller gave, never in front of it
PATH=$PATH:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
set -u
umask 077
cd "$(dirname "$0")" || exit 1

COMPOSE_FILE="${1:-}"
ENV_FILE=".env"
[ -n "$COMPOSE_FILE" ] && [ -f "$COMPOSE_FILE" ] || { echo "usage: backup.sh <compose file of this stack>" >&2; exit 2; }
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE next to backup.sh" >&2; exit 2; }
STACK="$(basename "$COMPOSE_FILE" | sed 's/^docker-compose\.//; s/\.yml$//')"
STACK_DIR="$(pwd -P)"
LIVE="${MUNNI_LIVE_DIR:-$STACK_DIR}"

# never `source` the env file: some of its values contain spaces and quotes the shell would execute
env_val() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1 | tr -d '\r' \
    | sed "s/^'\(.*\)'$/\1/; s/^\"\(.*\)\"\$/\1/"
}
CERT_B64="$(env_val BACKUP_CERT)"
KEEP="$(env_val BACKUP_KEEP)"
case "$KEEP" in ''|*[!0-9]*) KEEP=7 ;; esac
[ "$KEEP" -ge 1 ] || KEEP=7
ROOT_SHARE="$(env_val BACKUP_ROOT)"
[ -n "$ROOT_SHARE" ] || ROOT_SHARE="/backups/munni"

compose() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

STAMP="$(date '+%Y%m%d-%H%M%S')"
DAY="$(date '+%Y-%m-%d')"
WORK="$STACK_DIR/.backup-work"
LOG="$STACK_DIR/backup.log"
STATUS="$LIVE/backup-status_$STACK.txt"
DRILL="munni-backup-drill-$STACK-$STAMP"
FAILED=0
BYTES=0
FILES=0
CANARY=""

# what a reader of the live dir may see: the lines of this script only (times, sizes, table counts). What a failing
# tool prints can quote a row, so that goes into the root-only log alone
: > "$LOG"
: > "$STATUS.new"
chmod 644 "$STATUS.new"
say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG" >> "$STATUS.new"; }

# pgrep is not on every NAS
children_of() {
  if command -v pgrep >/dev/null 2>&1; then pgrep -P "$1" 2>/dev/null || true; return 0; fi
  cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^\([0-9]*\) .*) [^ ]* \([0-9]*\) .*$/\1 \2/' | awk -v parent="$1" '$2 == parent { print $1 }'
}
tree_of() {
  echo "$1"
  for child in $(children_of "$1"); do tree_of "$child"; done
}
# the poller starts no new cycle while one runs, so no call here may wait for ever: 124 = the limit passed and
# the call was killed with what it started. BOUNDED_IN names the file a call reads, else it reads nothing
CALL_LIMIT="${MUNNI_BACKUP_CALL_LIMIT:-120}"
DUMP_LIMIT="${MUNNI_BACKUP_DUMP_LIMIT:-1800}"
BOUNDED_IN=/dev/null
bounded() {
  limit="$1"; shift
  "$@" <"$BOUNDED_IN" &
  call=$!
  waited=0
  while kill -0 "$call" 2>/dev/null; do
    if [ "$waited" -ge "$limit" ]; then
      for p in $(tree_of "$call"); do kill -9 "$p" 2>/dev/null || true; done
      wait "$call" 2>/dev/null || true
      return 124
    fi
    sleep 1
    waited=$(( waited + 1 ))
  done
  wait "$call"
}
# a prefix assignment before a function is not portable (it may stay set afterwards), so the input is named and put back here
bounded_from() { # bounded_from FILE LIMIT cmd…
  BOUNDED_IN="$1"; shift
  from_rc=0
  bounded "$@" || from_rc=$?
  BOUNDED_IN=/dev/null
  return "$from_rc"
}

finish() { # finish ok|failed [folder]
  rm -rf "$WORK"
  docker rm -f -v "$DRILL" >/dev/null 2>&1 || true
  if [ "$1" = ok ] && [ -n "$CANARY" ]; then echo "$CANARY" >> "$STATUS.new"; fi
  echo "RESULT $1 $(date +%s) $STACK ${2:--} $BYTES $FILES" >> "$STATUS.new"
  mv -f "$STATUS.new" "$STATUS"
  [ "$1" = ok ]
}
trap 'rm -rf "$WORK"; docker rm -f -v "$DRILL" >/dev/null 2>&1' EXIT

rm -rf "$WORK"
mkdir -p "$WORK" || { say "the work folder could not be made"; finish failed; exit 1; }
say "backup of $STACK started"

# --- where the night goes: below a shared folder that exists, never a new folder at the volume's root
if [ -n "${MUNNI_BACKUP_DIR:-}" ]; then
  TARGET_ROOT="$MUNNI_BACKUP_DIR"
else
  VOLUME="/$(echo "$STACK_DIR" | cut -d/ -f2)"
  SHARE="$VOLUME/$(echo "$ROOT_SHARE" | sed 's:^/*::' | cut -d/ -f1)"
  if [ ! -d "$SHARE" ]; then
    say "the shared folder $(echo "$ROOT_SHARE" | sed 's:^/*::' | cut -d/ -f1) was not found on this volume: nothing written"
    finish failed; exit 1
  fi
  TARGET_ROOT="$VOLUME/$(echo "$ROOT_SHARE" | sed 's:^/*::')"
fi
TARGET="$TARGET_ROOT/$STACK"
( umask 022; mkdir -p "$TARGET" ) || { say "the backup folder could not be made"; finish failed; exit 1; }

# --- the certificate every file is encrypted to
if ! command -v openssl >/dev/null 2>&1; then
  say "no openssl on this NAS: nothing can be encrypted, nothing written"
  finish failed; exit 1
fi
if [ -z "$CERT_B64" ]; then
  say "this stack has no backup certificate yet (its Bootstrap mints it): nothing written"
  finish failed; exit 1
fi
CERT="$WORK/cert.pem"
if ! { printf '%s' "$CERT_B64" | openssl base64 -d -A > "$WORK/cert.der" 2>>"$LOG" && openssl x509 -inform DER -in "$WORK/cert.der" -out "$CERT" 2>>"$LOG"; }; then
  say "the backup certificate cannot be read: nothing written"
  finish failed; exit 1
fi
# CMS is a standard envelope: any openssl opens it with the key alone (openssl cms -decrypt -inform DER -inkey key.pem)
seal() { # seal PLAIN SEALED
  openssl cms -encrypt -binary -stream -aes-256-cbc -outform DER -in "$1" -out "$2" -recip "$CERT" -keyopt rsa_padding_mode:oaep 2>>"$LOG"
}
sha() { sha256sum "$1" | cut -d' ' -f1; }

OUT="$WORK/out"
mkdir -p "$OUT"
MANIFEST="$OUT/MANIFEST.txt"
echo "munni backup $STACK $DAY $(date '+%H:%M:%S')" > "$MANIFEST"
echo "# sha256 of the content, sha256 of the encrypted file, its bytes, its name" >> "$MANIFEST"
keep_file() { # keep_file PLAIN NAME: encrypt it into the night and list it
  if seal "$1" "$OUT/$2.cms" && [ -s "$OUT/$2.cms" ]; then
    size="$(wc -c < "$OUT/$2.cms" | tr -d ' ')"
    echo "$(sha "$1")  $(sha "$OUT/$2.cms")  $size  $2.cms" >> "$MANIFEST"
    BYTES=$(( BYTES + size ))
    FILES=$(( FILES + 1 ))
    return 0
  fi
  rm -f "$OUT/$2.cms"
  return 1
}

# every table's row count as "table count" lines, in one statement
COUNTS_SQL="select format('%I.%I', table_schema, table_name) || ' ' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1"
live_counts() { # live_counts SERVICE DATABASE
  bounded "$CALL_LIMIT" compose exec -T "$1" psql -U munni -d "$2" -A -t -c "$COUNTS_SQL" 2>>"$LOG"
}
drill_counts() { # drill_counts DATABASE
  bounded "$CALL_LIMIT" docker exec "$DRILL" psql -U munni -d "$1" -A -t -c "$COUNTS_SQL" 2>>"$LOG"
}
# a restored count must lie between the live count before the dump and the one after it; "tables bad moved"
compare() { # compare BEFORE AFTER RESTORED
  awk '
    FILENAME == ARGV[1] { before[$1] = $2; next }
    FILENAME == ARGV[2] { after[$1] = $2; next }
    {
      tables++
      if (!($1 in before) || !($1 in after)) { bad++; next }
      low = before[$1] + 0; high = after[$1] + 0
      if (low > high) { swap = low; low = high; high = swap }
      if ($2 + 0 < low || $2 + 0 > high) bad++
      else if (low != high) moved++
    }
    END { print tables + 0, bad + 0, moved + 0 }' "$1" "$2" "$3"
}

# --- 1. the dumps
PG_SERVICES="$(awk '/^  [a-z0-9-]+:[[:space:]]*$/ { name = $1; sub(":", "", name) } /^    image:[[:space:]]*postgres:/ { print name }' "$COMPOSE_FILE")"
PLAIN="$WORK/plain"
mkdir -p "$PLAIN"
DUMPED=""
for svc in $PG_SERVICES; do
  if ! bounded "$CALL_LIMIT" compose exec -T "$svc" psql -U munni -d postgres -A -t -c "select datname from pg_database where not datistemplate and datname <> 'postgres' and datname !~ '__(before|restored)_' order by 1" > "$WORK/dbs.txt" 2>>"$LOG" || [ ! -s "$WORK/dbs.txt" ]; then
    say "$svc: its databases could not be listed"
    FAILED=1
    continue
  fi
  if bounded "$CALL_LIMIT" compose exec -T "$svc" pg_dumpall -U munni --globals-only > "$PLAIN/$svc.roles.sql" 2>>"$LOG" && [ -s "$PLAIN/$svc.roles.sql" ]; then
    say "$svc: roles written"
  else
    say "$svc: THE ROLES COULD NOT BE WRITTEN"
    FAILED=1
  fi
  # what a restore set aside (<name>__before_<id>) is no part of a night
  for db in $(tr -d '\r' < "$WORK/dbs.txt"); do
    live_counts "$svc" "$db" > "$WORK/$svc.$db.before" || true
    if bounded "$DUMP_LIMIT" compose exec -T "$svc" pg_dump -U munni -d "$db" -Fc > "$PLAIN/$svc.$db.dump" 2>>"$LOG" && [ -s "$PLAIN/$svc.$db.dump" ]; then
      live_counts "$svc" "$db" > "$WORK/$svc.$db.after" || true
      say "$svc/$db: dump written ($(wc -c < "$PLAIN/$svc.$db.dump" | tr -d ' ') bytes, $(wc -l < "$WORK/$svc.$db.before" | tr -d ' ') tables)"
      DUMPED="$DUMPED $svc/$db"
    else
      say "$svc/$db: THE DUMP FAILED"
      rm -f "$PLAIN/$svc.$db.dump"
      FAILED=1
    fi
  done
done
[ -n "$PG_SERVICES" ] || say "this stack has no postgres service"

# --- 2. the restore drill: a postgres of the same image, no network, a volume that goes with it
# a server that is thrown away waits for no disk: with that wait on every statement, a restore of a thousand tables
# takes the NAS longer than its limit
DRILL_SETTINGS="-c fsync=off -c synchronous_commit=off -c full_page_writes=off"
drill_start() { # drill_start SERVICE
  id="$(compose ps -q "$1" 2>>"$LOG" | head -n 1)"
  image="$(docker inspect -f '{{ .Config.Image }}' "$id" 2>>"$LOG")"
  # no container of the service (a stack that is down): the image its compose file names
  [ -n "$image" ] || image="$(awk -v want="$1:" '/^  [a-z0-9-]+:[[:space:]]*$/ { name = $1 } name == want && /^    image:/ { print $2; exit }' "$COMPOSE_FILE")"
  [ -n "$image" ] || return 1
  docker rm -f -v "$DRILL" >/dev/null 2>&1 || true
  bounded "$CALL_LIMIT" docker run -d --name "$DRILL" --network none -e POSTGRES_USER=munni -e POSTGRES_PASSWORD="drill-$STAMP" -e POSTGRES_INITDB_ARGS=--no-sync "$image" $DRILL_SETTINGS >/dev/null 2>>"$LOG" || return 1
  # the server restarts once after its first start, and that first start answers on its socket for as long as the
  # disk makes it take: only the server that stays listens on an address, so that is where it is asked
  answers=0
  tries=0
  while [ "$answers" -lt 3 ] && [ "$tries" -lt 90 ]; do
    tries=$(( tries + 1 ))
    if docker exec "$DRILL" psql -h 127.0.0.1 -U munni -d postgres -A -t -c 'select 1' >/dev/null 2>&1; then answers=$(( answers + 1 )); else answers=0; fi
    sleep 1
  done
  [ "$answers" -ge 3 ]
}
for svc in $PG_SERVICES; do
  echo "$DUMPED" | grep -q " $svc/" || continue
  if ! drill_start "$svc"; then
    say "$svc: the throwaway postgres for the restore drill did not start"
    FAILED=1
    continue
  fi
  if [ -s "$PLAIN/$svc.roles.sql" ]; then
    bounded_from "$PLAIN/$svc.roles.sql" "$CALL_LIMIT" docker exec -i "$DRILL" psql -U munni -d postgres -q >>"$LOG" 2>&1 || true
  fi
  for entry in $DUMPED; do
    [ "${entry%%/*}" = "$svc" ] || continue
    db="${entry#*/}"
    bounded "$CALL_LIMIT" docker exec "$DRILL" psql -U munni -d postgres -q -c "create database \"$db\"" >>"$LOG" 2>&1 || true
    if bounded_from "$PLAIN/$svc.$db.dump" "$DUMP_LIMIT" docker exec -i "$DRILL" pg_restore -U munni -d "$db" --no-owner --exit-on-error >>"$LOG" 2>&1; then
      drill_counts "$db" > "$PLAIN/$svc.$db.counts.txt" || true
      set -- $(compare "$WORK/$svc.$db.before" "$WORK/$svc.$db.after" "$PLAIN/$svc.$db.counts.txt")
      expected="$(wc -l < "$WORK/$svc.$db.before" | tr -d ' ')"
      if [ "$1" -ne "$expected" ] || [ "$1" -eq 0 ]; then
        say "$svc/$db: RESTORED BUT TABLES ARE MISSING ($1 of $expected)"
        FAILED=1
      elif [ "$2" -ne 0 ]; then
        say "$svc/$db: RESTORED BUT $2 TABLE(S) HOLD ANOTHER NUMBER OF ROWS THAN THE LIVE ONES"
        FAILED=1
      elif [ "$3" -ne 0 ]; then
        say "$svc/$db: RESTORED and counted, $1 tables; $3 were written to while the dump ran and lie between the count before and after"
      else
        say "$svc/$db: RESTORED and counted, $1 tables, every count equal to the live one"
      fi
    else
      say "$svc/$db: THE RESTORE FAILED"
      FAILED=1
    fi
  done
  docker rm -f -v "$DRILL" >/dev/null 2>&1 || true
done

# --- the vault's data: its own online copy of the database, then the folder without the live database files
if grep -q '^  vaultwarden:' "$COMPOSE_FILE"; then
  online=1
  bounded "$CALL_LIMIT" compose exec -T vaultwarden /vaultwarden backup >>"$LOG" 2>&1 || online=0
  if [ "$online" -eq 1 ]; then
    bounded "$DUMP_LIMIT" compose exec -T vaultwarden tar -czf - -C /data --exclude=./db.sqlite3 --exclude=./db.sqlite3-wal --exclude=./db.sqlite3-shm --exclude=./icon_cache --exclude=./tmp --exclude='./before-*' --exclude='./incoming-*' . > "$PLAIN/vault.tar.gz" 2>>"$LOG" || rm -f "$PLAIN/vault.tar.gz"
    # only the copies the command above makes, by the name it gives them
    bounded "$CALL_LIMIT" compose exec -T vaultwarden sh -c 'rm -f /data/db_20[0-9][0-9][0-9][0-9][0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9].sqlite3' >>"$LOG" 2>&1 || true
  else
    # an older vault has no online copy: the folder as it stands, the database with its journal
    bounded "$DUMP_LIMIT" compose exec -T vaultwarden tar -czf - -C /data --exclude=./icon_cache --exclude=./tmp --exclude='./before-*' --exclude='./incoming-*' . > "$PLAIN/vault.tar.gz" 2>>"$LOG" || rm -f "$PLAIN/vault.tar.gz"
  fi
  if [ -s "$PLAIN/vault.tar.gz" ] && tar -tzf "$PLAIN/vault.tar.gz" > "$WORK/vault.list" 2>>"$LOG" && grep -q 'sqlite3$' "$WORK/vault.list"; then
    if [ "$online" -eq 1 ]; then
      say "vault: data written ($(wc -c < "$PLAIN/vault.tar.gz" | tr -d ' ') bytes, $(wc -l < "$WORK/vault.list" | tr -d ' ') entries, the database as its own online copy)"
    else
      say "vault: data written ($(wc -c < "$PLAIN/vault.tar.gz" | tr -d ' ') bytes, $(wc -l < "$WORK/vault.list" | tr -d ' ') entries, copied while running)"
    fi
  else
    say "vault: ITS DATA COULD NOT BE WRITTEN"
    rm -f "$PLAIN/vault.tar.gz"
    FAILED=1
  fi
fi

# --- 3. encrypt, with a small file CI opens to prove the key it holds fits this certificate
if [ "$FAILED" -eq 0 ]; then
  for f in "$PLAIN"/*; do
    [ -f "$f" ] || continue
    if ! keep_file "$f" "$(basename "$f")"; then
      say "$(basename "$f"): COULD NOT BE ENCRYPTED"
      FAILED=1
    fi
  done
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$WORK/canary.txt"
  if keep_file "$WORK/canary.txt" canary.txt; then
    # a line of the status: its content's hash and the encrypted file, which CI opens with the key it holds
    CANARY="CANARY $(sha "$WORK/canary.txt") $(openssl base64 -A -in "$OUT/canary.txt.cms" 2>>"$LOG")"
  else
    say "THE ENCRYPTION DOES NOT WORK ON THIS NAS (see the log)"
    FAILED=1
  fi
fi
rm -rf "$PLAIN"

if [ "$FAILED" -ne 0 ]; then
  say "BACKUP NOT VERIFIED: nothing was added to the backup folder and no older night was removed (root reads $LOG)"
  finish failed
  exit 1
fi

# --- the night appears whole or not at all; a second run on one day gets the time in its name
NIGHT="$DAY"
[ -e "$TARGET/$NIGHT" ] && NIGHT="${DAY}_$(date '+%H%M%S')"
if ! ( umask 022; mkdir "$TARGET/.incoming-$STAMP" && cp "$OUT"/* "$TARGET/.incoming-$STAMP/" && chmod 644 "$TARGET/.incoming-$STAMP"/* && mv "$TARGET/.incoming-$STAMP" "$TARGET/$NIGHT" ) 2>>"$LOG"; then
  rm -rf "$TARGET/.incoming-$STAMP"
  say "BACKUP NOT VERIFIED: the night could not be moved into the backup folder"
  finish failed
  exit 1
fi
say "$FILES files, $BYTES bytes, in $STACK/$NIGHT"

# --- 4. the last days stay. Only a folder this script made counts as a night, and only such a folder is ever removed
ours=""
for name in $(ls -1 "$TARGET" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}(_[0-9]{6})?$'); do
  if head -n 1 "$TARGET/$name/MANIFEST.txt" 2>/dev/null | grep -q "^munni backup $STACK "; then ours="$ours $name"; fi
done
kept_days="$(for name in $ours; do echo "$name" | cut -c1-10; done | sort -u -r | head -n "$KEEP")"
removed=0
for name in $ours; do
  echo "$kept_days" | grep -qx "$(echo "$name" | cut -c1-10)" && continue
  rm -rf "${TARGET:?}/$name"
  removed=$(( removed + 1 ))
done
[ "$removed" -gt 0 ] && say "$removed older night(s) removed; the last $KEEP days are kept"

say "BACKUP VERIFIED: $STACK/$NIGHT"
finish ok "$NIGHT"
