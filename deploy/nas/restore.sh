#!/bin/sh
# Reads one night of a stack's backup back (as root on the NAS), run by deploy/nas/apply.sh for a request the
# Restore workflow sent, or by hand:
#   sh /volume1/docker/munni-nas-prod/restore.sh docker-compose.munni-nas-prod.yml <request folder>
# The request folder holds request.conf (ID, NIGHT, DATABASE, MODE, DEVICES, LIMIT) and key.pem, the key that opens
# the night.
#
# MODE=check     opens every file of the night, restores each dump into a THROWAWAY postgres without a network and
#                counts its rows against the counts kept with the dump. The live services are not touched.
# MODE=swap      restores each dump into a NEW database beside the live one, counts it the same way, and only then
#                stops the stack's other services, renames the live database to <name>__before_<id> and the restored
#                one into its place, and starts the services again. The database from before is kept: removing it
#                is somebody's own later decision. The vault's data is swapped the same way (before-<id> inside it).
#                Until the renames the stack runs on as it was: the long part happens beside it.
# MODE=rehearse  a check on a throwaway postgres that waits for the disk as the live one does, under the swap's
#                limit: it says how long a swap of this night would spend restoring, and touches nothing live.
# MODE=fresh     for a server that was made anew (a replacement NAS, a lost volume) and holds what a first deploy
#                gave it. The roles kept with the night go into the server FIRST: what a dump grants names them,
#                and a service signs in with the password its own database remembers. The server's own superuser
#                stays as the new stack made it. Then everything goes as in a swap, and a database the new server
#                does not have yet is simply put in its place. A swap never touches a server's roles.
# LIMIT (swap, fresh and rehearse) is how many minutes the restoring of all the dumps together may take: a live server
#   waits for the disk at every statement, and a database of very many tables needs most of an hour for that on a
#   NAS. None named: 180. What comes after it (stopping, renaming, starting) keeps its own short limits.
#   `restore.sh --limit <request folder>` prints the seconds the whole request may need, for whoever runs it
#   under a limit of their own (the poller).
# DEVICES (swap and fresh) says what the apps do once they meet the night:
#   recover   (when the request names none) they send back every change they still hold and the night lacks
#   rollback  the newer state was put away on purpose: they take the night as it is and send nothing back
# a root task can start with a short PATH: the usual folders go BEHIND what the caller gave, never in front of it
PATH=$PATH:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
set -u
umask 077
cd "$(dirname "$0")" || exit 1

CALL_LIMIT="${MUNNI_BACKUP_CALL_LIMIT:-120}"
DUMP_LIMIT="${MUNNI_BACKUP_DUMP_LIMIT:-1800}"
SWAP_MINUTES_DEFAULT=180
# minutes_of FOLDER: the request's own limit, else the default; anything but a plain number is the default
minutes_of() {
  asked="$(sed -n 's/^LIMIT=//p' "$1/request.conf" 2>/dev/null | head -n 1 | tr -d '\r')"
  case "$asked" in ''|0*|*[!0-9]*) echo "$SWAP_MINUTES_DEFAULT" ;; *) echo "$asked" ;; esac
}
if [ "${1:-}" = --limit ]; then
  mode="$(sed -n 's/^MODE=//p' "${2:-.}/request.conf" 2>/dev/null | head -n 1 | tr -d '\r')"
  case "$mode" in
    # after the restoring: the services stop, the vault's data moves, the services start, each within DUMP_LIMIT
    swap|fresh) echo $(( $(minutes_of "$2") * 60 + 3 * DUMP_LIMIT + 600 )) ;;
    rehearse) echo $(( $(minutes_of "$2") * 60 + 600 )) ;;
    *) echo 0 ;;
  esac
  exit 0
fi

COMPOSE_FILE="${1:-}"
REQUEST="${2:-}"
ENV_FILE=".env"
[ -n "$COMPOSE_FILE" ] && [ -f "$COMPOSE_FILE" ] && [ -d "$REQUEST" ] || { echo "usage: restore.sh <compose file of this stack> <request folder>" >&2; exit 2; }
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE next to restore.sh" >&2; exit 2; }
STACK="$(basename "$COMPOSE_FILE" | sed 's/^docker-compose\.//; s/\.yml$//')"
STACK_DIR="$(pwd -P)"
LIVE="${MUNNI_LIVE_DIR:-$STACK_DIR}"

env_val() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1 | tr -d '\r' \
    | sed "s/^'\(.*\)'$/\1/; s/^\"\(.*\)\"\$/\1/"
}
req_val() { sed -n "s/^$1=//p" "$REQUEST/request.conf" 2>/dev/null | head -n 1 | tr -d '\r'; }
ID="$(req_val ID | tr -cd '0-9a-z')"
NIGHT="$(req_val NIGHT)"
WANTED="$(req_val DATABASE)"
MODE="$(req_val MODE)"
DEVICES="$(req_val DEVICES)"
[ -n "$DEVICES" ] || DEVICES=recover
[ -n "$ID" ] || ID="$(date +%s)"
[ -n "$WANTED" ] || WANTED=all
SWAP_MINUTES="$(minutes_of "$REQUEST")"
KEY="$REQUEST/key.pem"
ROOT_SHARE="$(env_val BACKUP_ROOT)"
[ -n "$ROOT_SHARE" ] || ROOT_SHARE="/backups/munni"

compose() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

WORK="$STACK_DIR/.restore-work"
LOG="$STACK_DIR/restore.log"
STATUS="$LIVE/restore-status_$STACK.txt"
DRILL="munni-restore-drill-$STACK-$ID"
FAILED=0

# the status holds this script's own lines only; what a failing tool prints can quote a row and stays in the root-only log
: > "$LOG"
: > "$STATUS.new"
chmod 644 "$STATUS.new"
say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG" >> "$STATUS.new"; }

children_of() {
  if command -v pgrep >/dev/null 2>&1; then pgrep -P "$1" 2>/dev/null || true; return 0; fi
  cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^\([0-9]*\) .*) [^ ]* \([0-9]*\) .*$/\1 \2/' | awk -v parent="$1" '$2 == parent { print $1 }'
}
tree_of() {
  echo "$1"
  for child in $(children_of "$1"); do tree_of "$child"; done
}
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
took() { # took SINCE: "42 s", "37 min 12 s"
  spent=$(( $(date +%s) - $1 ))
  if [ "$spent" -lt 60 ]; then echo "$spent s"; else echo "$(( spent / 60 )) min $(( spent % 60 )) s"; fi
}
# the restoring of a swap (and of its rehearsal) has ONE limit for all its dumps together: each gets what is left
RESTORING_SINCE=0
left() {
  rest=$(( RESTORING_SINCE + SWAP_MINUTES * 60 - $(date +%s) ))
  [ "$rest" -gt 1 ] || rest=1
  echo "$rest"
}

finish() { # finish ok|failed
  rm -rf "$WORK"
  docker rm -f -v "$DRILL" >/dev/null 2>&1 || true
  echo "RESULT $1 $(date +%s) $STACK $ID ${MODE:--}" >> "$STATUS.new"
  mv -f "$STATUS.new" "$STATUS"
  [ "$1" = ok ]
}
trap 'rm -rf "$WORK"; docker rm -f -v "$DRILL" >/dev/null 2>&1' EXIT

rm -rf "$WORK"
mkdir -p "$WORK" || { say "the work folder could not be made"; finish failed; exit 1; }
case "$MODE" in check|rehearse|swap|fresh) ;; *) say "the request names no mode (check, rehearse, swap or fresh): nothing done"; finish failed; exit 1 ;; esac
# a swap and a fresh recovery both end with the stack running on the night
ONTO_LIVE=0
case "$MODE" in swap|fresh) ONTO_LIVE=1 ;; esac
case "$DEVICES" in recover|rollback) ;; *) say "the request names no known word for the apps (recover or rollback): nothing done"; finish failed; exit 1 ;; esac
say "restore request $ID for $STACK: mode $MODE, night ${NIGHT:-latest}, what: $WANTED"
[ "$ONTO_LIVE" -eq 1 ] && say "the apps: $DEVICES"
[ "$MODE" = check ] || say "the limit for all the restoring: $SWAP_MINUTES min"
[ -s "$KEY" ] || { say "the request holds no key: nothing done"; finish failed; exit 1; }
command -v openssl >/dev/null 2>&1 || { say "no openssl on this NAS: nothing can be opened"; finish failed; exit 1; }

if [ -n "${MUNNI_BACKUP_DIR:-}" ]; then
  TARGET="$MUNNI_BACKUP_DIR/$STACK"
else
  TARGET="/$(echo "$STACK_DIR" | cut -d/ -f2)/$(echo "$ROOT_SHARE" | sed 's:^/*::')/$STACK"
fi
ours() { head -n 1 "$TARGET/$1/MANIFEST.txt" 2>/dev/null | grep -q "^munni backup $STACK "; }
if [ -z "$NIGHT" ] || [ "$NIGHT" = latest ]; then
  NIGHT=""
  for name in $(ls -1 "$TARGET" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}(_[0-9]{6})?$' | sort -r); do
    if ours "$name"; then NIGHT="$name"; break; fi
  done
fi
case "$NIGHT" in
  ''|*[!0-9_-]*) say "no night of this stack was found in the backup folder: nothing done"; finish failed; exit 1 ;;
esac
ours "$NIGHT" || { say "the night $NIGHT is not in the backup folder: nothing done"; finish failed; exit 1; }
SRC="$TARGET/$NIGHT"
say "night $NIGHT"

sha() { sha256sum "$1" | cut -d' ' -f1; }
# open NAME: the encrypted file as it was written, then its content as it was before encryption
open() {
  line="$(grep "  $1\.cms\$" "$SRC/MANIFEST.txt" | head -n 1)"
  [ -n "$line" ] && [ -f "$SRC/$1.cms" ] || return 1
  [ "$(sha "$SRC/$1.cms")" = "$(echo "$line" | awk '{ print $2 }')" ] || return 2
  openssl cms -decrypt -binary -inform DER -inkey "$KEY" -in "$SRC/$1.cms" -out "$WORK/$1" 2>>"$LOG" || return 3
  [ "$(sha "$WORK/$1")" = "$(echo "$line" | awk '{ print $1 }')" ] || return 4
}
why() { # the reason behind open's answer
  case "$1" in
    1) echo "is not in this night" ;;
    2) echo "IS NOT THE FILE THAT WAS WRITTEN (it changed on the disk)" ;;
    3) echo "CANNOT BE OPENED WITH THIS KEY" ;;
    *) echo "OPENED BUT ITS CONTENT IS NOT WHAT WAS ENCRYPTED" ;;
  esac
}

COUNTS_SQL="select format('%I.%I', table_schema, table_name) || ' ' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1"
same_counts() { # same_counts KEPT RESTORED: the kept counts are those of this very dump, so they must be equal
  [ -s "$1" ] && [ "$(tr -d '\r' < "$1")" = "$(tr -d '\r' < "$2")" ]
}
wanted() { # wanted SERVICE DATABASE
  [ "$WANTED" = all ] || [ "$WANTED" = "$2" ] || [ "$WANTED" = "$1/$2" ]
}

# a server that is thrown away waits for no disk: with that wait on every statement, a restore of a thousand tables
# takes the NAS longer than its limit
DRILL_SETTINGS="-c fsync=off -c synchronous_commit=off -c full_page_writes=off"
# a rehearsal is there to take the time a live server would need: its throwaway server waits like one
[ "$MODE" = rehearse ] && DRILL_SETTINGS=""
drill_start() { # drill_start SERVICE
  id="$(compose ps -q "$1" 2>>"$LOG" | head -n 1)"
  image="$(docker inspect -f '{{ .Config.Image }}' "$id" 2>>"$LOG")"
  # no container of the service (a stack that is down): the image its compose file names
  [ -n "$image" ] || image="$(awk -v want="$1:" '/^  [a-z0-9-]+:[[:space:]]*$/ { name = $1 } name == want && /^    image:/ { print $2; exit }' "$COMPOSE_FILE")"
  [ -n "$image" ] || return 1
  docker rm -f -v "$DRILL" >/dev/null 2>&1 || true
  bounded "$CALL_LIMIT" docker run -d --name "$DRILL" --network none -e POSTGRES_USER=munni -e POSTGRES_PASSWORD="drill-$ID" -e POSTGRES_INITDB_ARGS=--no-sync "$image" $DRILL_SETTINGS >/dev/null 2>>"$LOG" || return 1
  # the first start answers on its socket for as long as the disk makes it take, and is stopped again: only the
  # server that stays listens on an address, so that is where it is asked
  answers=0
  tries=0
  while [ "$answers" -lt 3 ] && [ "$tries" -lt 90 ]; do
    tries=$(( tries + 1 ))
    if docker exec "$DRILL" psql -h 127.0.0.1 -U munni -d postgres -A -t -c 'select 1' >/dev/null 2>&1; then answers=$(( answers + 1 )); else answers=0; fi
    sleep 1
  done
  [ "$answers" -ge 3 ]
}

psql_live() { # psql_live SERVICE DATABASE SQL
  bounded "$CALL_LIMIT" compose exec -T "$1" psql -U munni -d "$2" -v ON_ERROR_STOP=1 -A -t -q -c "$3" 2>>"$LOG"
}

# check: the dump goes into a throwaway postgres and is counted there
check_database() { # check_database SERVICE DATABASE
  bounded "$CALL_LIMIT" docker exec "$DRILL" psql -U munni -d postgres -q -c "create database \"$2\"" >>"$LOG" 2>&1 || true
  began="$(date +%s)"
  within="$DUMP_LIMIT"
  [ "$MODE" = rehearse ] && within="$(left)"
  check_rc=0
  bounded_from "$WORK/$1.$2.dump" "$within" docker exec -i "$DRILL" pg_restore -U munni -d "$2" --no-owner --exit-on-error >>"$LOG" 2>&1 || check_rc=$?
  if [ "$check_rc" -eq 124 ] && [ "$MODE" = rehearse ]; then
    say "$1/$2: NOT RESTORED WITHIN THE LIMIT ($SWAP_MINUTES min for all the restoring, over after $(took "$began") on this one). A swap would stop here too, with the live database untouched"
    return 1
  fi
  if [ "$check_rc" -ne 0 ]; then
    say "$1/$2: THE RESTORE FAILED"
    return 1
  fi
  bounded "$CALL_LIMIT" docker exec "$DRILL" psql -U munni -d "$2" -A -t -c "$COUNTS_SQL" > "$WORK/$1.$2.now" 2>>"$LOG" || true
  if same_counts "$WORK/$1.$2.counts.txt" "$WORK/$1.$2.now" && [ "$MODE" = rehearse ]; then
    say "$1/$2: restored in $(took "$began") on a server that waits for the disk as the live one does, $(wc -l < "$WORK/$1.$2.now" | tr -d ' ') tables, every count as it was when the night was made"
  elif same_counts "$WORK/$1.$2.counts.txt" "$WORK/$1.$2.now"; then
    say "$1/$2: CAN BE RESTORED, $(wc -l < "$WORK/$1.$2.now" | tr -d ' ') tables, every count as it was when the night was made ($(took "$began"))"
  else
    say "$1/$2: RESTORED BUT ITS COUNTS ARE NOT THOSE KEPT WITH THE NIGHT"
    return 1
  fi
}

# swap, first half: the dump goes into a new database beside the live one; the live one is not touched yet
SIDE=""
prepare_database() { # prepare_database SERVICE DATABASE
  side="${2}__restored_$ID"
  if ! psql_live "$1" postgres "create database \"$side\"" >/dev/null; then
    say "$1/$2: the database for the restore could not be made"
    return 1
  fi
  SIDE="$SIDE $1/$2"
  began="$(date +%s)"
  side_rc=0
  bounded_from "$WORK/$1.$2.dump" "$(left)" compose exec -T "$1" pg_restore -U munni -d "$side" --no-owner --exit-on-error >>"$LOG" 2>&1 || side_rc=$?
  if [ "$side_rc" -eq 124 ]; then
    say "$1/$2: NOT RESTORED WITHIN THE LIMIT ($SWAP_MINUTES min for all the restoring, over after $(took "$began") on this one); the live database is untouched. A request can name a longer limit, and a rehearsal says how long this night needs"
    return 1
  fi
  if [ "$side_rc" -ne 0 ]; then
    say "$1/$2: THE RESTORE FAILED; the live database is untouched"
    return 1
  fi
  psql_live "$1" "$side" "$COUNTS_SQL" > "$WORK/$1.$2.now" || true
  if same_counts "$WORK/$1.$2.counts.txt" "$WORK/$1.$2.now"; then
    say "$1/$2: restored beside the live database and counted, $(wc -l < "$WORK/$1.$2.now" | tr -d ' ') tables ($(took "$began"))"
  else
    say "$1/$2: RESTORED BUT ITS COUNTS ARE NOT THOSE KEPT WITH THE NIGHT; the live database is untouched"
    return 1
  fi
  if ! mark_restored "$1" "$side"; then
    say "$1/$2: THE NIGHT COULD NOT BE MARKED AS PUT BACK; the live database is untouched"
    return 1
  fi
}
# an app keeps its place in the database that answered it, and a night is another database: the row written here is how
# the apps learn it (the API names the newest such row on every sync answer). Written into the night BEFORE anything is
# swapped, after the counting: a night that cannot carry it never goes live, so no app meets one unannounced
mark_restored() { # mark_restored SERVICE DATABASE: only the app's own database has the table
  held="$(psql_live "$1" "$2" "select to_regclass('public.\"AppSettings\"') is not null")" || return 1
  [ "$held" = t ] || { mark_connector "$1" "$2"; return; }
  # a swap sets the database from before aside on this same server: its name goes with the mark, so the API can take
  # over from it who lost access since the night. A server made anew has no such database, so nobody can tell which
  # bank and shop connections were removed since: fresh says so, and the API holds them until their owner confirms
  if [ "$MODE" = swap ]; then
    beside="('restore-before:' || to_char(now() at time zone 'utc', 'YYYYMMDD\"T\"HH24MISS\"Z\"') || '-$ID', '${2%%__restored_*}__before_$ID')"
    # the sign-in service's own, where it goes back in the same request: roles and suspended sign-ins are only there
    case "$TODO " in
      *" $1/logto "*) beside="$beside, ('restore-before-sign-in:' || to_char(now() at time zone 'utc', 'YYYYMMDD\"T\"HH24MISS\"Z\"') || '-$ID', 'logto__before_$ID')" ;;
    esac
  else
    beside="('restore-hold:' || to_char(now() at time zone 'utc', 'YYYYMMDD\"T\"HH24MISS\"Z\"') || '-$ID', 'connections')"
  fi
  psql_live "$1" "$2" "insert into \"AppSettings\" (\"Key\", \"Value\") values ('restore:' || to_char(now() at time zone 'utc', 'YYYYMMDD\"T\"HH24MISS\"Z\"') || '-$ID', '$DEVICES'), $beside" >/dev/null || return 1
  say "$1/${2%%__restored_*}: marked as put back, the apps will $DEVICES"
}
# the connector's own database, put back with the app's or alone: it holds the jobs and the connections of that night. Until
# the API has said which connections still stand the connector runs none of them, however the two come up. A night from
# before the table gets it here, in the shape its migration (Restores) would give it
mark_connector() { # mark_connector SERVICE DATABASE: only the connector's database has the table that is asked for
  held="$(psql_live "$1" "$2" "select to_regclass('public.provider_status') is not null")" || return 1
  [ "$held" = t ] || return 0
  psql_live "$1" "$2" "create table if not exists restores (\"Id\" character varying(128) not null, \"MarkedAt\" character varying(28) not null, \"ReleasedAt\" character varying(28), constraint \"PK_restores\" primary key (\"Id\")); insert into restores (\"Id\", \"MarkedAt\") values (to_char(now() at time zone 'utc', 'YYYYMMDD\"T\"HH24MISS\"Z\"') || '-$ID', to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.US') || '0Z')" >/dev/null || return 1
  say "$1/${2%%__restored_*}: marked as put back, nothing is fetched until the api has said which connections stand"
}
drop_sides() {
  for entry in $SIDE; do
    # a restore that was stopped at its limit may still hold a session in the copy: it goes with it
    psql_live "${entry%%/*}" postgres "drop database if exists \"${entry#*/}__restored_$ID\" with (force)" >/dev/null || true
  done
}
# fresh: the night's roles on a server that was made anew. Never its superuser: the scripts and every service of the
# new stack sign in with the password the new stack gave it, and the night holds the one of the server that is gone
roles_onto_live() { # roles_onto_live SERVICE
  rc=0
  open "$1.roles.sql" || rc=$?
  if [ "$rc" -ne 0 ]; then
    say "$1: the file with its roles $(why "$rc")"
    return 1
  fi
  grep -v -E '^(CREATE|ALTER|DROP) ROLE "?munni"?( |;)' "$WORK/$1.roles.sql" > "$WORK/$1.roles.live.sql"
  names="$(sed -n 's/^CREATE ROLE "\{0,1\}\([A-Za-z0-9_]*\)"\{0,1\};$/\1/p' "$WORK/$1.roles.live.sql" | tr '\n' ' ')"
  # a role that is there already answers "already exists" and takes the night's password and rights from the next line
  bounded_from "$WORK/$1.roles.live.sql" "$CALL_LIMIT" compose exec -T "$1" psql -U munni -d postgres -q >>"$LOG" 2>&1 || true
  wanted_roles=0
  list=""
  for name in $names; do wanted_roles=$(( wanted_roles + 1 )); list="$list${list:+, }'$name'"; done
  if [ "$wanted_roles" -gt 0 ]; then
    there="$(psql_live "$1" postgres "select count(*) from pg_roles where rolname in ($list)")" || there=""
    if [ "$there" != "$wanted_roles" ]; then
      say "$1: THE ROLES OF THE NIGHT COULD NOT BE MADE ON THIS SERVER ($wanted_roles kept with the night, ${there:-none} there)"
      return 1
    fi
  fi
  say "$1: the $wanted_roles roles kept with the night are on this server, with the passwords and rights they had; its own superuser is left as it is"
}
# swap, second half: nobody is connected any more, so two renames put the restored database in the live one's place
swap_database() { # swap_database SERVICE DATABASE
  # fresh: a server made anew may not have this database yet; there is nothing to set aside then
  if [ "$MODE" = fresh ] && [ "$(psql_live "$1" postgres "select count(*) from pg_database where datname = '$2'")" = 0 ]; then
    psql_live "$1" postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname = '${2}__restored_$ID' and pid <> pg_backend_pid()" >/dev/null || true
    if psql_live "$1" postgres "alter database \"${2}__restored_$ID\" rename to \"$2\"" >/dev/null; then
      say "$1/$2: PUT IN PLACE; this server had no database of that name"
      return 0
    fi
    say "$1/$2: THE RESTORED DATABASE COULD NOT TAKE ITS PLACE"
    return 1
  fi
  # a console or a pooled connection may come straight back: its sessions are ended and the rename tried three times
  aside=1
  for _ in 1 2 3; do
    psql_live "$1" postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('$2', '${2}__restored_$ID') and pid <> pg_backend_pid()" >/dev/null || true
    if psql_live "$1" postgres "alter database \"$2\" rename to \"${2}__before_$ID\"" >/dev/null; then aside=0; break; fi
    sleep 2
  done
  if [ "$aside" -ne 0 ]; then
    say "$1/$2: THE LIVE DATABASE COULD NOT BE SET ASIDE; it is as it was"
    return 1
  fi
  if ! psql_live "$1" postgres "alter database \"${2}__restored_$ID\" rename to \"$2\"" >/dev/null; then
    psql_live "$1" postgres "alter database \"${2}__before_$ID\" rename to \"$2\"" >/dev/null || true
    say "$1/$2: THE RESTORED DATABASE COULD NOT TAKE ITS PLACE; the live database was put back"
    return 1
  fi
  say "$1/$2: SWAPPED; the database from before is kept as ${2}__before_$ID"
}
# a later database that could not be swapped puts the earlier ones back: the stack never runs on a mix of nights
unswap_database() { # unswap_database SERVICE DATABASE
  psql_live "$1" postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('$2', '${2}__before_$ID') and pid <> pg_backend_pid()" >/dev/null || true
  # fresh: a database that was put in place where the server had none is taken away again, and that is all
  if [ "$MODE" = fresh ] && [ "$(psql_live "$1" postgres "select count(*) from pg_database where datname = '${2}__before_$ID'")" = 0 ]; then
    if psql_live "$1" postgres "alter database \"$2\" rename to \"${2}__restored_$ID\"" >/dev/null; then
      say "$1/$2: taken away again; this server had none before"
    else
      say "$1/$2: COULD NOT BE TAKEN AWAY AGAIN; it holds the night"
    fi
    return 0
  fi
  if psql_live "$1" postgres "alter database \"$2\" rename to \"${2}__restored_$ID\"" >/dev/null && psql_live "$1" postgres "alter database \"${2}__before_$ID\" rename to \"$2\"" >/dev/null; then
    say "$1/$2: put back as it was"
  else
    say "$1/$2: COULD NOT BE PUT BACK; it holds the night, the database from before is ${2}__before_$ID"
  fi
}

PG_SERVICES="$(awk '/^  [a-z0-9-]+:[[:space:]]*$/ { name = $1; sub(":", "", name) } /^    image:[[:space:]]*postgres:/ { print name }' "$COMPOSE_FILE")"
# the databases of the night, as service/database, from the names of its files
IN_NIGHT="$(sed -n 's/^.*  \([a-z0-9-]*\)\.\([a-z_][a-z0-9_]*\)\.dump\.cms$/\1\/\2/p' "$SRC/MANIFEST.txt")"
TODO=""
for entry in $IN_NIGHT; do
  svc="${entry%%/*}"; db="${entry#*/}"
  echo "$PG_SERVICES" | grep -qx "$svc" || continue
  wanted "$svc" "$db" || continue
  rc=0
  open "$svc.$db.dump" || rc=$?
  if [ "$rc" -eq 0 ]; then open "$svc.$db.counts.txt" || rc=$?; fi
  if [ "$rc" -ne 0 ]; then
    say "$svc/$db: its file $(why "$rc")"
    FAILED=1
    continue
  fi
  TODO="$TODO $entry"
done
VAULT=0
if grep -q '^  vaultwarden:' "$COMPOSE_FILE" && grep -q '  vault\.tar\.gz\.cms$' "$SRC/MANIFEST.txt" && { [ "$WANTED" = all ] || [ "$WANTED" = vault ]; }; then
  rc=0
  open vault.tar.gz || rc=$?
  if [ "$rc" -ne 0 ]; then
    say "vault: its file $(why "$rc")"
    FAILED=1
  elif tar -tzf "$WORK/vault.tar.gz" > "$WORK/vault.list" 2>>"$LOG" && grep -q 'sqlite3$' "$WORK/vault.list"; then
    VAULT=1
    [ "$ONTO_LIVE" -eq 1 ] || say "vault: CAN BE READ, $(wc -l < "$WORK/vault.list" | tr -d ' ') entries with its database"
  else
    say "vault: OPENED BUT IT IS NO ARCHIVE WITH A DATABASE"
    FAILED=1
  fi
fi
if [ -z "$TODO" ] && [ "$VAULT" -eq 0 ] && [ "$FAILED" -eq 0 ]; then
  say "the night holds nothing named $WANTED: nothing done"
  FAILED=1
fi

if [ "$FAILED" -eq 0 ] && [ "$ONTO_LIVE" -eq 0 ]; then
  RESTORING_SINCE="$(date +%s)"
  for svc in $PG_SERVICES; do
    echo "$TODO" | grep -q " $svc/" || continue
    rc=0
    open "$svc.roles.sql" || rc=$?
    if [ "$rc" -ne 0 ]; then
      say "$svc: the file with its roles $(why "$rc")"
      FAILED=1
      continue
    fi
    if ! drill_start "$svc"; then
      say "$svc: the throwaway postgres did not start"
      FAILED=1
      continue
    fi
    # what a dump grants or allows names roles of the server it came from: the throwaway one gets them first
    bounded_from "$WORK/$svc.roles.sql" "$CALL_LIMIT" docker exec -i "$DRILL" psql -U munni -d postgres -q >>"$LOG" 2>&1 || true
    for entry in $TODO; do
      [ "${entry%%/*}" = "$svc" ] || continue
      check_database "$svc" "${entry#*/}" || FAILED=1
    done
    docker rm -f -v "$DRILL" >/dev/null 2>&1 || true
  done
  if [ "$FAILED" -eq 0 ] && [ "$MODE" = rehearse ]; then
    say "REHEARSED: a swap of this night would spend about $(took "$RESTORING_SINCE") restoring beside the live databases (its limit: $SWAP_MINUTES min)"
  fi
fi

if [ "$FAILED" -eq 0 ] && [ "$MODE" = fresh ]; then
  for svc in $PG_SERVICES; do
    echo "$TODO" | grep -q " $svc/" || continue
    roles_onto_live "$svc" || FAILED=1
  done
  [ "$FAILED" -eq 0 ] || say "nothing was restored: no database of this server was touched"
fi

if [ "$FAILED" -eq 0 ] && [ "$ONTO_LIVE" -eq 1 ]; then
  RESTORING_SINCE="$(date +%s)"
  for entry in $TODO; do
    prepare_database "${entry%%/*}" "${entry#*/}" || { FAILED=1; break; }
  done
  if [ "$FAILED" -ne 0 ]; then
    drop_sides
    say "nothing was swapped: every live database is as it was"
  else
    say "everything is restored and counted beside the live databases in $(took "$RESTORING_SINCE") (limit: $SWAP_MINUTES min): now the services stop and the names change"
    # everything but the database servers stops: nothing may write while the names change
    OTHERS="$(compose config --services 2>>"$LOG" | grep -v -x -F "$(echo "$PG_SERVICES" | tr ' ' '\n')" | tr '\n' ' ')"
    # shellcheck disable=SC2086
    bounded "$DUMP_LIMIT" compose stop $OTHERS >>"$LOG" 2>&1 || say "some services did not stop in time"
    SWAPPED=""
    for entry in $TODO; do
      if swap_database "${entry%%/*}" "${entry#*/}"; then SWAPPED="$entry $SWAPPED"; else FAILED=1; break; fi
    done
    if [ "$FAILED" -ne 0 ]; then
      for entry in $SWAPPED; do unswap_database "${entry%%/*}" "${entry#*/}"; done
      drop_sides
    fi
    if [ "$FAILED" -eq 0 ] && [ "$VAULT" -eq 1 ]; then
      vault_id="$(compose ps -a -q vaultwarden 2>>"$LOG" | head -n 1)"
      vault_image="$(docker inspect -f '{{ .Config.Image }}' "$vault_id" 2>>"$LOG")"
      # the night is unpacked beside what the vault holds first; only a whole one with its database takes its place,
      # and what the vault held goes into before-<id> inside its own data
      if [ -n "$vault_image" ] && bounded_from "$WORK/vault.tar.gz" "$DUMP_LIMIT" docker run --rm -i --network none --volumes-from "$vault_id" --entrypoint sh "$vault_image" -c "set -e; cd /data; rm -rf incoming-$ID; mkdir incoming-$ID; tar -xzf - -C incoming-$ID; cd incoming-$ID; for f in db_20*.sqlite3; do if [ -f \"\$f\" ]; then mv \"\$f\" db.sqlite3; fi; done; [ -f db.sqlite3 ]; cd /data; mkdir before-$ID; for f in * .[!.]*; do case \"\$f\" in before-*|incoming-*|'*'|'.[!.]*') ;; *) mv \"\$f\" before-$ID/ ;; esac; done; for f in incoming-$ID/* incoming-$ID/.[!.]*; do if [ -e \"\$f\" ]; then mv \"\$f\" /data/; fi; done; rmdir incoming-$ID" >>"$LOG" 2>&1; then
        say "vault: SWAPPED; what it held before is kept in before-$ID inside its data"
      else
        say "vault: ITS DATA COULD NOT BE SWAPPED; what it held is in its place or in before-$ID inside its data (root reads the log)"
        FAILED=1
      fi
    fi
    if bounded "$DUMP_LIMIT" compose up -d >>"$LOG" 2>&1; then
      say "the services were started again"
    else
      say "THE SERVICES DID NOT START AGAIN (root reads the log)"
      FAILED=1
    fi
  fi
fi

if [ "$FAILED" -eq 0 ]; then
  say "RESTORE DONE ($MODE): night $NIGHT"
  finish ok
  exit 0
fi
say "RESTORE NOT DONE ($MODE): read the lines above (root reads $LOG)"
finish failed
exit 1
