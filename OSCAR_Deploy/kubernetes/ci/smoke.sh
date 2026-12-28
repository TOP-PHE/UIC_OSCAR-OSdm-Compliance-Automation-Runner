#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# CI only (#1059, .github/workflows/ci-kubernetes.yml). Drives an OSCAR
# deployed on a cluster through its public API, as the first users of a new
# installation would, then runs one scenario against the OSDM simulator and
# expects it to pass. Needs curl, jq and kubectl.
#
#   OSCAR_URL        where this script reaches OSCAR (a port-forward)
#   SIM_BASE         where OSCAR reaches the simulator, without the provider
#   SIM_SECRET       the secret of gamma.tstmgr01 in the simulator's clients file
#   BOOTSTRAP_TOKEN  PLATFORM_BOOTSTRAP_TOKEN of the Secret oscar-secrets
#   METRICS_TOKEN    METRICS_TOKEN of the same Secret
#   SCENARIO         optional, SIM_SALE_SEARCH_1ADT_38 by default
#   OSCAR_NAMESPACE  optional, the namespace of deploy/oscar (oscar by default);
#                    kubectl reads the Test Manager's activation link there
#   OSCAR_CONTAINER  optional: a Docker container to read it from instead
#                    (docker exec), for the VPS's compose file (#1446). The
#                    volume the server shares with Alertmanager is then tried
#                    too, with that container's image (alerting-volume.sh, #1649)
#   SMOKE_ACCOUNT_FILE  optional: where to write the Test Manager's and the
#                    administrator's e-mail and password, the administrator's
#                    second factor (#1414), the scenario and the run, as JSON,
#                    for later steps that read them back (the data move,
#                    oscar-data.sh; Grafana's sign-in check)
set -euo pipefail
OSCAR_NAMESPACE=${OSCAR_NAMESPACE:-oscar}
# A command in OSCAR's container: the pod's, or a Docker container's.
in_oscar() {
  if [ -n "${OSCAR_CONTAINER:-}" ]; then docker exec "$OSCAR_CONTAINER" "$@"
  else kubectl -n "$OSCAR_NAMESPACE" exec deploy/oscar -- "$@"; fi
}

: "${OSCAR_URL:?}" "${SIM_BASE:?}" "${SIM_SECRET:?}" "${BOOTSTRAP_TOKEN:?}" "${METRICS_TOKEN:?}"
root=$(cd "$(dirname "$0")/../../.." && pwd)
# shellcheck source=totp.sh
. "$(dirname "$0")/totp.sh"
scenario=${SCENARIO:-SIM_SALE_SEARCH_1ADT_38}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
step() { echo "── $*"; }

# call METHOD PATH [TOKEN] [BODY_FILE] [EXTRA_HEADER]
# Prints the HTTP status; the answer is in $work/out.
call() {
  local method=$1 path=$2 token=${3:-} body=${4:-} extra=${5:-}
  local args=(-sS -o "$work/out" -w '%{http_code}' -X "$method")
  if [ -n "$token" ]; then
    local auth
    auth=$(printf 'Authorization: Bearer %s' "$token")
    args+=(-H "$auth")
  fi
  if [ -n "$body" ]; then args+=(-H 'Content-Type: application/json' --data-binary "@$body"); fi
  if [ -n "$extra" ]; then args+=(-H "$extra"); fi
  curl "${args[@]}" "$OSCAR_URL$path"
}

# expect WHAT WANTED GOT
expect() {
  if [ "$3" != "$2" ]; then
    echo "Answer: $(head -c 600 "$work/out")" >&2
    fail "$1: expected HTTP $2, got $3"
  fi
}

json() { jq -n "$@" > "$work/body.json"; echo "$work/body.json"; }

password() { printf 'Ci-%sA1' "$(openssl rand -hex 12)"; }

step "health"
code=$(call GET /health)
expect "GET /health" 200 "$code"
jq -e '.status == "ok"' "$work/out" > /dev/null || fail "health is not ok: $(cat "$work/out")"
jq -e '.compatibility_status == "tested"' "$work/out" > /dev/null \
  || fail "the server and collection in the image are not a release of compatibility.json: $(jq -c '{server_version, collection_version, compatibility_status}' "$work/out")"
want_collection=$(tr -d '[:space:]' < "$root/Bruno_Collection/VERSION")
jq -e --arg v "$want_collection" '.collection_version == $v' "$work/out" > /dev/null \
  || fail "the image holds collection $(jq -r .collection_version "$work/out"), the checkout $want_collection"
jq -c '{server_version, collection_version, release_label}' "$work/out"

# #1489: the program is root's and nobody else may write it; the server's
# user owns only what is written at run time. Owner and mode, as numbers.
step "the image's program files are root's, written by nobody else"
for path in /app /app/package.json /app/src /app/src/server.js /app/public /app/node_modules; do
  owned=$(in_oscar stat -c '%u:%a' "$path") || fail "$path cannot be read in OSCAR's container"
  case "$owned" in
    0:[0-7][0145][0145]) ;;
    *) fail "$path is owned and moded $owned: expected root's (0), not writable by its group or by others" ;;
  esac
done

step "/metrics asks for its token"
code=$(call GET /metrics)
expect "GET /metrics without the token" 404 "$code"
code=$(call GET /metrics "$METRICS_TOKEN")
expect "GET /metrics with the token" 200 "$code"
grep -q '^oscar_' "$work/out" || fail "no oscar_ metric in /metrics"

step "first administrator"
admin_email=admin@ci-smoke.example.org
admin_password=$(password)
body=$(json --arg e "$admin_email" --arg p "$admin_password" '{email: $e, password: $p}')
code=$(call POST /v1/auth/bootstrap/platform-user "" "$body" "x-platform-bootstrap-token: $BOOTSTRAP_TOKEN")
expect "bootstrap" 201 "$code"

login() {
  local b c
  b=$(json --arg e "$1" --arg p "$2" '{email: $e, password: $p}')
  c=$(call POST /v1/auth/login "" "$b")
  expect "login of $1" 200 "$c"
  jq -r .token "$work/out"
}

# An administrator must have a second factor (#1414): the first sign-in sets
# it up, as the sign-in page does: the password, a new secret, its first code.
step "the administrator's second factor"
b=$(json --arg e "$admin_email" --arg p "$admin_password" '{email: $e, password: $p}')
code=$(call POST /v1/auth/login "" "$b")
expect "login of the administrator" 200 "$code"
jq -e '.mfa == "setup" and (.token | not)' "$work/out" > /dev/null || fail "an administrator's password alone opened a session: $(cat "$work/out")"
mfa_token=$(jq -r .mfa_token "$work/out")
code=$(call POST /v1/auth/mfa/setup "" "$(json --arg t "$mfa_token" '{mfa_token: $t}')")
expect "second factor set-up" 200 "$code"
admin_mfa_secret=$(jq -r .secret "$work/out")
code=$(call POST /v1/auth/mfa/setup/confirm "" "$(json --arg t "$mfa_token" --arg c "$(totp "$admin_mfa_secret")" '{mfa_token: $t, code: $c}')")
expect "second factor on" 200 "$code"
admin_token=$(jq -r .token "$work/out")

step "Server Config says what runs, and lists what the image carries (#1757)"
code=$(call GET /health)
expect "health" 200 "$code"
running=$(jq -r .server_version "$work/out")
code=$(call GET /v1/admin/config "$admin_token")
expect "Server Config" 200 "$code"
jq -e --arg v "$running" '.server_info
    | .version == $v and (.bruno_version | type == "string") and (.system.name | type == "string")
      and (.database.migration | type == "number") and (.database.bytes > 0)' "$work/out" > /dev/null \
  || fail "Server Config does not say what runs: $(jq -c '.server_info | {version, bruno_version, system, database}' "$work/out")"
code=$(call GET /v1/admin/components "$admin_token")
expect "the list of components" 200 "$code"
# In the image every list is there: npm's for the server and for Bruno, Node's
# own, the notice of the pages' script, and the system's.
jq -e '[.groups[] | select(.count > 0 and (has("unread") | not)) | .key] == ["server", "bruno", "runtime", "pages", "system"]' "$work/out" > /dev/null \
  || fail "a list of components was not read in the image: $(jq -c '[.groups[] | {key, count, unread}]' "$work/out")"
jq -e '(.groups[] | select(.key == "bruno")) as $b
    | ([$b.components[] | select(.name == "@usebruno/cli")] | length == 1) and ($b.title | test("^Bruno CLI [0-9]"))' "$work/out" > /dev/null \
  || fail "the Bruno CLI is not in its own list, or its version is not read"
echo "   components: $(jq -r '[.groups[] | "\(.key) \(.count)"] | join(", ")' "$work/out")"
code=$(call GET /v1/admin/components/download "$admin_token")
expect "the list as a workbook" 200 "$code"
[ "$(head -c 2 "$work/out")" = "PK" ] || fail "the workbook of the components is not an .xlsx"

step "company and Test Manager"
code=$(call POST /v1/admin/companies "$admin_token" "$(json '{name: "CI smoke", slug: "ci-smoke"}')")
expect "create company" 201 "$code"
company_id=$(jq -r .company.id "$work/out")
tm_email=tm@ci-smoke.example.org
tm_password=$(password)
# Since 1.11.466 nobody sets another person's password: the administrator
# invites the company's first Test Manager, who chooses a password from the
# link e-mailed to them. CI has no mail, and since 1.11.598 (#1477) the
# database keeps the SHA-256 of a link's token, not the token: the link
# cannot be read there. The script gives the invitation a token of its own,
# writing its SHA-256 where the server keeps the link's, which only someone
# holding the server's database can do.
body=$(json --arg e "$tm_email" --arg c "$company_id" '{email: $e, role: "test_manager", company_id: $c}')
code=$(call POST /v1/admin/users "$admin_token" "$body")
expect "invite the first Test Manager" 201 "$code"
token=$(cat /proc/sys/kernel/random/uuid)
changed=$(in_oscar node -e '
  const { DatabaseSync } = require("node:sqlite");
  const { createHash } = require("node:crypto");
  const db = new DatabaseSync(process.env.OSCAR_DB_PATH || "/app/data/oscar.db", { timeout: 5000 });
  const kept = createHash("sha256").update(process.argv[2], "utf8").digest("hex");
  const done = db.prepare("UPDATE password_reset_tokens SET token = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(kept, process.argv[1]);
  process.stdout.write(String(done.changes));' "$tm_email" "$token" 2>/dev/null)
[ "$changed" = 1 ] || fail "no activation link was made for the Test Manager"
code=$(call POST /v1/auth/password-reset/confirm "" "$(json --arg t "$token" --arg p "$tm_password" '{token: $t, password: $p}')")
expect "choose the Test Manager's password" 200 "$code"
tm_token=$(login "$tm_email" "$tm_password")

step "endpoint, credentials, data file (simulator gamma)"
code=$(call PATCH /v1/company "$tm_token" "$(json --arg a "$SIM_BASE/gamma" '{api_base: $a}')")
expect "endpoint" 200 "$code"
body=$(json --arg t "$SIM_BASE/gamma/oauth/token" --arg s "$SIM_SECRET" \
  '{auth_mode: "oauth2", oauth_profile: "oauth2_basic", token_url: $t, client_id: "gamma.tstmgr01", client_secret: $s}')
code=$(call PATCH /v1/me/credentials "$tm_token" "$body")
expect "credentials" 200 "$code"
datafile="$root/Bruno_Collection/data_base/simulator_datafile.json"
jq -e --arg s "$scenario" 'any(.scenarios[]; .code == $s)' "$datafile" > /dev/null \
  || fail "no scenario $scenario in the simulator's data file"
jq --arg s "$scenario" '.scenariosToRun = [$s]' "$datafile" > "$work/datafile.json"
code=$(call PUT /v1/company/datafile/json "$tm_token" "$work/datafile.json")
expect "data file" 200 "$code"

step "run $scenario"
code=$(call POST /v1/runs "$tm_token" "$(json '{}')")
expect "launch" 202 "$code"
run_id=$(jq -r '.runs[0].id' "$work/out")
[ -n "$run_id" ] && [ "$run_id" != null ] || fail "no run in $(cat "$work/out")"
status=QUEUED
for _ in $(seq 1 120); do
  code=$(call GET "/v1/runs/$run_id" "$tm_token")
  expect "run status" 200 "$code"
  status=$(jq -r .status "$work/out")
  case "$status" in QUEUED|RUNNING) sleep 5 ;; *) break ;; esac
done
code=$(call GET "/v1/runs/$run_id/assertions" "$tm_token")
expect "checks" 200 "$code"
summary=$(jq -c .summary "$work/out")
echo "run $run_id: $status, checks $summary"

show_log() {
  call GET "/v1/runs/$run_id/logs" "$tm_token" > /dev/null || true
  jq -r '.events[]? | "\(.level) \(.request_name // "-") \(.message)"' "$work/out" | tail -n 80 >&2 || true
}
if [ "$status" != COMPLETED ]; then show_log; fail "the run ended $status"; fi
failed=$(jq -r '.failed // 0' <<< "$summary")
total=$(jq -r '.total // 0' <<< "$summary")
if [ "$failed" != 0 ]; then show_log; fail "$failed of $total checks failed"; fi
if [ "$total" -lt 20 ]; then show_log; fail "only $total checks: the scenario did not run through"; fi
echo "OK: $scenario passed $total checks on the cluster"
if [ -n "${SMOKE_ACCOUNT_FILE:-}" ]; then
  jq -n --arg e "$tm_email" --arg p "$tm_password" --arg s "$scenario" --arg r "$run_id" \
    --arg ae "$admin_email" --arg ap "$admin_password" --arg am "$admin_mfa_secret" \
    '{tm_email: $e, tm_password: $p, admin_email: $ae, admin_password: $ap, admin_mfa_secret: $am, scenario: $s, run_id: $r}' > "$SMOKE_ACCOUNT_FILE"
fi

# #1649, on a Docker host only: the volume the server shares with
# Alertmanager, on a real Docker, whichever container is created first.
if [ -n "${OSCAR_CONTAINER:-}" ]; then
  step "the volume shared with Alertmanager (alerting-volume.sh)"
  OSCAR_SERVER_IMAGE=$(docker inspect "$OSCAR_CONTAINER" --format '{{.Config.Image}}') \
    bash "$(dirname "$0")/alerting-volume.sh"
fi

# #1655, on a Docker host only: the alert chain's rules on Prometheus's own
# tool, the configuration this server renders on Alertmanager's, and the
# services themselves, with the images the compose file pins.
if [ -n "${OSCAR_CONTAINER:-}" ]; then
  step "the alert chain's rules and the weekly test e-mail (alert-rules.sh)"
  OSCAR_SERVER_IMAGE=$(docker inspect "$OSCAR_CONTAINER" --format '{{.Config.Image}}') \
    bash "$(dirname "$0")/alert-rules.sh"
fi
