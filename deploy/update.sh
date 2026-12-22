#!/bin/sh
# One stack on the Synology NAS (as root), run by deploy/nas/apply.sh or by hand:
#   sh /volume1/docker/munni-nas-prod/update.sh docker-compose.munni-nas-prod.yml
# .env is rendered by CI: never edit it on the NAS, the next deploy overwrites it.
set -eu
cd "$(dirname "$0")"
# --seed: only the seeds below (the poller retries a seed that could not run yet)
MODE=apply
if [ "${1:-}" = "--seed" ]; then MODE=seed; shift; fi
COMPOSE_FILE="${1:-docker-compose.yml}"
ENV_FILE=".env"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE next to update.sh" >&2; exit 1; }

# never `source` the env file: values like FCM_SERVICE_ACCOUNT_JSON contain spaces/quotes the shell would execute
env_val() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1 | tr -d '\r' \
    | sed "s/^'\(.*\)'$/\1/; s/^\"\(.*\)\"\$/\1/"
}
GHCR_USER="$(env_val GHCR_USER)"
GHCR_PAT="$(env_val GHCR_PAT)"
compose() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }
# an environment stack's postgres service is named postgres-<env>
pg_service() { grep -oE '^  postgres(-[a-z0-9]+)?:' "$COMPOSE_FILE" | head -n 1 | tr -d ' :'; }

# pgrep is not on every NAS
children_of() {
  if command -v pgrep >/dev/null 2>&1; then pgrep -P "$1" 2>/dev/null || true; return 0; fi
  # "pid (name) state parent …": a name may hold spaces, so each line is cut at its closing bracket
  cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^\([0-9]*\) .*) [^ ]* \([0-9]*\) .*$/\1 \2/' | awk -v parent="$1" '$2 == parent { print $1 }'
}
# PID first, then all under it — listed before anything is killed: the child of a dead parent can no longer be found
tree_of() {
  echo "$1"
  for child in $(children_of "$1"); do tree_of "$child"; done
}
# a docker call that never returns would hold the whole apply, and the NAS starts no new cycle while one runs:
# every seed call gets a limit. 124 = the limit passed, the call and what it started were killed.
# </dev/null: an exec keeps its input open, and an input that never ends is one more way to never return
CALL_LIMIT="${MUNNI_CALL_LIMIT:-60}"
bounded() {
  limit="$1"; shift
  "$@" </dev/null &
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
# a call's answer goes through a file: a pipe would wait for whatever a killed call left behind
CALL_OUT=".seed-call.out"

# Logto machine credentials minted by the bootstrap go into Logto's own db (idempotent): `infra` in the
# default tenant (Management API role) and one in the admin tenant. Logto creates its tables on first
# boot, so wait for the role row; a seed that cannot run yet leaves .logto-seed-pending for the poller.
logto_seed() {
  SEED_ID="$(env_val LOGTO_SEED_INFRA_ID)"; SEED_SECRET="$(env_val LOGTO_SEED_INFRA_SECRET)"
  ADM_ID="$(env_val LOGTO_SEED_ADMIN_ID)"; ADM_SECRET="$(env_val LOGTO_SEED_ADMIN_SECRET)"
  if [ -z "$SEED_ID" ] || [ -z "$SEED_SECRET" ]; then return 0; fi
  grep -qE '^  logto(-[a-z0-9]+)?:' "$COMPOSE_FILE" || return 0
  PG="$(pg_service)"
  ready=0
  why="Logto has not created its roles yet"
  for _ in $(seq 1 60); do
    rc=0
    bounded "$CALL_LIMIT" compose exec -T "$PG" psql -U munni -d logto -A -t -c "select count(*) from roles where tenant_id='default' and name='Logto Management API access';" >"$CALL_OUT" 2>/dev/null || rc=$?
    if [ "$rc" -eq 124 ]; then why="the database did not answer within ${CALL_LIMIT}s"; break; fi
    if [ "$(tr -d '[:space:]' <"$CALL_OUT")" = "1" ]; then ready=1; break; fi
    sleep 10
  done
  rm -f "$CALL_OUT"
  if [ "$ready" -ne 1 ]; then
    echo "logto seed: $why — retried next cycle"
    touch .logto-seed-pending
    return 0
  fi
  META='{"redirectUris":[],"postLogoutRedirectUris":[]}'
  # a row another session holds would keep a statement waiting for ever: it gives up, and the seed is retried
  set -- \
    -c "set lock_timeout = '20s'" -c "set statement_timeout = '60s'" \
    -c "delete from applications where tenant_id='default' and name='infra (munni setup)' and id <> '$SEED_ID';" \
    -c "insert into applications (tenant_id, id, name, secret, description, type, oidc_client_metadata, custom_client_metadata) values ('default', '$SEED_ID', 'infra (munni setup)', '$SEED_SECRET', 'created by the munni setup', 'MachineToMachine', '$META', '{}') on conflict (id) do update set secret = excluded.secret, name = excluded.name;" \
    -c "insert into applications_roles (tenant_id, id, application_id, role_id) select 'default', 'link0' || substr(md5('$SEED_ID'), 1, 16), '$SEED_ID', r.id from roles r where r.tenant_id = 'default' and r.name = 'Logto Management API access' on conflict do nothing;"
  if [ -n "$ADM_ID" ] && [ -n "$ADM_SECRET" ]; then
    set -- "$@" \
      -c "delete from applications where tenant_id='admin' and name='infra admin (munni setup)' and id <> '$ADM_ID';" \
      -c "insert into applications (tenant_id, id, name, secret, description, type, oidc_client_metadata, custom_client_metadata) values ('admin', '$ADM_ID', 'infra admin (munni setup)', '$ADM_SECRET', 'created by the munni setup — claims the console admin', 'MachineToMachine', '$META', '{}') on conflict (id) do update set secret = excluded.secret, name = excluded.name;" \
      -c "insert into applications_roles (tenant_id, id, application_id, role_id) select 'admin', 'link1' || substr(md5('$ADM_ID'), 1, 16), '$ADM_ID', ar.role_id from applications_roles ar where ar.tenant_id = 'admin' and ar.application_id = 'm-admin' on conflict do nothing;"
  fi
  if bounded "$(( CALL_LIMIT * 2 ))" compose exec -T "$PG" psql -U munni -d logto -v ON_ERROR_STOP=1 -q "$@"; then
    echo "logto seed: machine credentials in place (infra + admin tenant) — the next bootstrap turns sign-in into code"
    rm -f .logto-seed-pending
  else
    echo "logto seed FAILED — retried next cycle"
    touch .logto-seed-pending
  fi
}

# GlitchTip superuser + API token created once (idempotent) so the bootstrap can write DSNs back unattended
glitchtip_seed() {
  GT_EMAIL="$(env_val GLITCHTIP_SEED_EMAIL)"; GT_PASSWORD="$(env_val GLITCHTIP_SEED_PASSWORD)"; GT_TOKEN="$(env_val GLITCHTIP_SEED_TOKEN)"
  if [ -z "$GT_EMAIL" ] || [ -z "$GT_PASSWORD" ] || [ -z "$GT_TOKEN" ]; then return 0; fi
  grep -q '^  glitchtip:' "$COMPOSE_FILE" || return 0
  ready=0
  why="GlitchTip has not applied its migrations yet"
  for _ in $(seq 1 60); do
    rc=0
    bounded "$(( CALL_LIMIT * 2 ))" compose exec -T glitchtip ./manage.py migrate --check >/dev/null 2>&1 || rc=$?
    if [ "$rc" -eq 0 ]; then ready=1; break; fi
    if [ "$rc" -eq 124 ]; then why="GlitchTip did not answer within $(( CALL_LIMIT * 2 ))s"; break; fi
    sleep 10
  done
  if [ "$ready" -ne 1 ]; then
    echo "glitchtip seed: $why — retried next cycle"
    touch .glitchtip-seed-pending
    return 0
  fi
  GT_PY='
import os
from django.contrib.auth import get_user_model
from apps.api_tokens.models import APIToken
email = os.environ["GT_ADMIN_EMAIL"]
password = os.environ["GT_ADMIN_PASSWORD"]
token = os.environ["GT_TOKEN"]
U = get_user_model()
u = U.objects.filter(email=email).first()
if u is None:
    u = U.objects.create_superuser(email, password)
    print("USER:created")
else:
    print("USER:existing")
if APIToken.objects.filter(token=token).exists():
    print("TOKEN:existing")
else:
    flags = getattr(APIToken._meta.get_field("scopes"), "flags", []) or []
    APIToken.objects.create(user=u, token=token, scopes=(1 << len(flags)) - 1)
    print("TOKEN:created")
'
  # exported in a subshell: the values reach the call's environment and nothing else
  if (export GT_ADMIN_EMAIL="$GT_EMAIL" GT_ADMIN_PASSWORD="$GT_PASSWORD" GT_TOKEN; bounded "$(( CALL_LIMIT * 3 ))" compose exec -T -e GT_ADMIN_EMAIL -e GT_ADMIN_PASSWORD -e GT_TOKEN glitchtip ./manage.py shell -c "$GT_PY"); then
    echo "glitchtip seed: admin + API token in place — the next bootstrap writes the DSNs back"
    rm -f .glitchtip-seed-pending
  else
    echo "glitchtip seed FAILED — retried next cycle"
    touch .glitchtip-seed-pending
  fi
}
if [ "$MODE" = "seed" ]; then
  logto_seed
  glitchtip_seed
  exit 0
fi

# without a token and its user, DROP any credential the daemon holds: the images are public, and a login left by a
# revoked token makes every pull answer "denied: denied" (#365: the NAS ran weeks behind, deploys green)
if [ -n "$GHCR_PAT" ] && [ -n "$GHCR_USER" ]; then
  if ! printf '%s' "$GHCR_PAT" | docker login ghcr.io -u "$GHCR_USER" --password-stdin; then
    echo "ghcr login failed — dropping the stored credential, pulling anonymously"
    docker logout ghcr.io >/dev/null 2>&1 || true
  fi
else
  docker logout ghcr.io >/dev/null 2>&1 || true
fi

# compose up returns once the containers exist: a start that fails afterwards (a migration that throws) would
# still count as applied. The services whose check is written in this stack's own file are asked until all are
# well; an image's built-in check and a service without one are not ours to wait on
HEALTH_LIMIT="${MUNNI_HEALTH_LIMIT:-600}"
checked_services() {
  awk '/^  [a-z0-9-]+:[ \r]*$/ { svc = $1; sub(/:.*$/, "", svc) } /^    healthcheck:/ { print svc }' "$COMPOSE_FILE"
}
# "service state health" per container; a template of compose ps is not on every NAS, inspect is
container_states() {
  for id in $(compose ps -aq 2>/dev/null); do
    docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "$id" 2>/dev/null || true
  done
}
unwell() {
  states="$(container_states)"
  for svc in $(checked_services); do
    found="$(printf '%s\n' "$states" | awk -v svc="$svc" '$1 == svc { print $2 " " $3; exit }')"
    case "$found" in
      "running healthy") : ;;
      "") echo "$svc(absent)" ;;
      *) echo "$svc($(echo "$found" | tr ' ' '/'))" ;;
    esac
  done
}
wait_well() {
  waited=0
  while :; do
    left="$(unwell | tr '\n' ' ')"
    [ -z "$left" ] && return 0
    if [ "$waited" -ge "$HEALTH_LIMIT" ]; then
      echo "not well ${HEALTH_LIMIT}s after the start: $left— this deploy does not count as applied"
      return 1
    fi
    sleep 5
    waited=$(( waited + 5 ))
  done
}

if ! compose pull; then
  echo "image pull failed — the registry refused (see above); nothing changed, the poller retries next cycle"
  exit 1
fi

# don't die before the status dump below: it captures WHY up failed
UP_RC=0
# --remove-orphans: a service that left the stack must leave the NAS, or its container keeps restarting
compose up -d --remove-orphans || UP_RC=$?
[ "$UP_RC" -eq 0 ] && { logto_seed; glitchtip_seed; }
if [ "$UP_RC" -eq 0 ] && ! wait_well; then UP_RC=1; fi
docker image prune -f

# status dump, read via File Station / the NAS-diagnostics workflow
sleep 20
{
  echo "=== status $(date '+%Y-%m-%d %H:%M:%S') $COMPOSE_FILE ==="
  compose ps
  df -h /volume1 | tail -1
  compose ps --format '{{.Service}} {{.State}}' 2>/dev/null \
    | while read -r svc state; do
        case "$state" in
          running|*healthy*) : ;;
          *) echo "--- $svc ($state) last 60 log lines ---"
             compose logs --tail=60 "$svc" 2>&1 ;;
        esac
      done
  for item in $(unwell); do
    svc="${item%%(*}"
    echo "--- $item is not well, last 60 log lines ---"
    compose logs --tail=60 "$svc" 2>&1
  done
  for svc in $(compose ps --services 2>/dev/null | grep -E '^(api|logto)' || true); do
    echo "--- $svc last 40 log lines ---"
    compose logs --tail=40 "$svc" 2>&1
  done
} > "status-$(basename "$COMPOSE_FILE" .yml).log" 2>&1 || true
exit $UP_RC
