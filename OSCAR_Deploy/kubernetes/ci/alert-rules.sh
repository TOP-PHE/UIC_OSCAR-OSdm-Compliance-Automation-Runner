#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# CI only (#1655; smoke.sh runs it on a Docker host). The alert chain's rules
# and the weekly test e-mail, on the tools themselves, with the images
# OSCAR_Deploy/docker-compose.metrics.yml pins:
#   1. Prometheus's own tool takes prometheus.yml and every rule file
#      (promtool check config, check rules), and the rules pass their unit
#      tests (promtool test rules, OSCAR_Deploy/prometheus/tests);
#   2. Alertmanager's own tool takes the configuration the server renders
#      from a mail server and a recipient (amtool check-config), in its two
#      forms (STARTTLS required, and TLS from the first byte with
#      SMTP_SECURE=true), and sends
#      each alert where it must go (amtool config routes test): the weekly
#      test alert and the chart's Watchdog to the administrators by the
#      weekly route, InfoInhibitor and "info" alerts to nobody, the others to
#      the administrators as before;
#   3. Alertmanager on that configuration, Loki and Alloy, each started
#      with the compose file's command and files, and Prometheus on
#      prometheus.yml: the three jobs are read, every figure the rules of the
#      group oscar.alert-chain read is there under its job and with its
#      labels, the group's rules evaluate, and the weekly test alert reaches
#      Alertmanager under the administrators' receiver, where it is held
#      outside the weekly window (Monday 08:00 to 09:00 UTC);
#   4. the alert e-mail itself (alert-mail.js): for each form of the mail
#      settings and each kind of mail server, the server's own mailer and
#      Alertmanager's own program, on the file the server renders for it,
#      each send to a stand-in mail server on a loopback address, and both do
#      the same: a message on an encrypted connection, or nothing sent. In a
#      container of the server image that has no network.
#
#   OSCAR_SERVER_IMAGE  the server image to try (the one the job built)
#
# Needs docker with compose, jq, curl and openssl, and OSCAR_Deploy/.env (the
# compose files name it).
set -euo pipefail

: "${OSCAR_SERVER_IMAGE:?}"
root=$(cd "$(dirname "$0")/../../.." && pwd)
deploy="$root/OSCAR_Deploy"
work=$(mktemp -d)
prefix=oscar-alert-rules-ci
net=$prefix
services=(prometheus alertmanager loki alloy)

remove_all() {
  local s
  for s in "${services[@]}"; do docker rm -f -v "$prefix-$s" > /dev/null 2>&1 || true; done
  docker rm -f -v "$prefix-program" > /dev/null 2>&1 || true
  docker network rm "$net" > /dev/null 2>&1 || true
}
trap 'remove_all; rm -rf "$work"' EXIT

step() { echo "── $*"; }
fail() {
  echo "FAIL: $*" >&2
  local s
  for s in "${services[@]}"; do
    if docker inspect "$prefix-$s" > /dev/null 2>&1; then
      echo "-- last lines of $prefix-$s" >&2
      docker logs --tail 20 "$prefix-$s" >&2 2>&1 || true
    fi
  done
  exit 1
}
# within SECONDS COMMAND...: true once COMMAND is, tried each second.
within() {
  local seconds=$1
  shift
  for _ in $(seq 1 "$seconds"); do
    if "$@"; then return 0; fi
    sleep 1
  done
  "$@"
}

# ── What the compose files say ───────────────────────────────────────────────
# The answer holds the values of .env: it is read here and removed, never shown.
[ -f "$deploy/.env" ] || fail "no $deploy/.env: the compose files cannot be read"
(cd "$deploy" && OSCAR_IMAGE_DIGEST="sha256:$(printf '%064d' 0)" docker compose \
  -f docker-compose.yml -f docker-compose.metrics.yml config --format json) > "$work/compose.json"
pick() { jq -er "$1" "$work/compose.json"; }
# mounts_of SERVICE: what the compose file mounts in it, as `docker run -v`
# takes it: a file or folder of the host as it is, and for a named volume its
# place alone (an empty volume of the container's own, removed with it).
mounts_of() {
  jq -er --arg s "$1" '.services[$s].volumes[]
    | if .type == "bind" then "\(.source):\(.target)" + (if .read_only == true then ":ro" else "" end)
      elif .type == "volume" then .target
      else error("a mount that is neither a host path nor a volume") end' "$work/compose.json"
}
prom_ref=$(pick '.services.prometheus.image')
am_ref=$(pick '.services.alertmanager.image')
loki_ref=$(pick '.services.loki.image')
alloy_ref=$(pick '.services.alloy.image')
# command_of SERVICE: its command, one argument a line (compose gives a list,
# also for a command the file writes as one line).
command_of() { jq -er --arg s "$1" '.services[$s].command | if type == "array" then .[] else . end' "$work/compose.json"; }
mapfile -t prom_command < <(command_of prometheus)
mapfile -t am_command < <(command_of alertmanager)
mapfile -t loki_command < <(command_of loki)
mapfile -t alloy_command < <(command_of alloy)
mapfile -t prom_mounts < <(mounts_of prometheus)
mapfile -t loki_mounts < <(mounts_of loki)
mapfile -t alloy_mounts < <(mounts_of alloy)
# Alertmanager's file is the one rendered below, not the shared volume's.
am_data=$(pick '.services.alertmanager.volumes[] | select(.source == "alertmanager-data") | .target') || am_data=""
rm -f "$work/compose.json"
[ -n "$am_data" ] || fail "the compose file gives Alertmanager no volume for its data"
for n in "${#prom_command[@]}" "${#am_command[@]}" "${#loki_command[@]}" "${#alloy_command[@]}" \
  "${#prom_mounts[@]}" "${#loki_mounts[@]}" "${#alloy_mounts[@]}"; do
  [ "$n" -gt 0 ] || fail "a command or the mounts of a monitoring service were not read from the compose files"
done
am_config=$(printf '%s\n' "${am_command[@]}" | sed -n 's/^--config\.file=//p')
[ -n "$am_config" ] || fail "Alertmanager's command names no configuration file"
# Prometheus reads the checkout's own prometheus.yml and rule files, at the
# places step 1 gives them to promtool.
# (By a here-string, not a pipe: under pipefail a printf stopped while it
# still writes, because grep -q left at its match, reads "not found", #1701.)
grep -q '/prometheus/prometheus\.yml:/etc/prometheus/prometheus\.yml:ro$' <<< "$(printf '%s\n' "${prom_mounts[@]}")" \
  || fail "the compose file does not mount prometheus.yml at /etc/prometheus/prometheus.yml"
grep -q '/prometheus/alerts:/etc/prometheus/alerts:ro$' <<< "$(printf '%s\n' "${prom_mounts[@]}")" \
  || fail "the compose file does not mount the rule files at /etc/prometheus/alerts"

# image_of REF: the image, by the digest the compose file pins: from Google's
# mirror of Docker Hub when it has it (Docker Hub limits shared addresses).
image_of() {
  local ref=$1 mirrored
  case "$ref" in
    *@sha256:*)
      mirrored="mirror.gcr.io/${ref%%[:@]*}@${ref##*@}"
      if docker pull -q "$mirrored" > /dev/null 2>&1; then echo "$mirrored"; return 0; fi ;;
  esac
  docker pull -q "$ref" > /dev/null
  echo "$ref"
}
prom_image=$(image_of "$prom_ref")
am_image=$(image_of "$am_ref")
loki_image=$(image_of "$loki_ref")
alloy_image=$(image_of "$alloy_ref")
echo "Prometheus: $prom_ref"
echo "Alertmanager: $am_ref"
echo "Loki: $loki_ref"
echo "Alloy: $alloy_ref"
echo "server: $OSCAR_SERVER_IMAGE"

# ── 1. Prometheus's own tool ─────────────────────────────────────────────────
step "1. promtool: prometheus.yml, the rule files, and the unit tests of the alert chain's rules"
# The checkout's files at the places the compose file gives them, the unit
# tests beside the rules as in the checkout (they name ../alerts).
promtool() {
  docker run --rm --entrypoint /bin/promtool \
    -v "$deploy/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
    -v "$deploy/prometheus/alerts:/etc/prometheus/alerts:ro" \
    -v "$deploy/prometheus/tests:/etc/prometheus/tests:ro" \
    "$prom_image" "$@"
}
promtool check config /etc/prometheus/prometheus.yml || fail "promtool refuses prometheus.yml"
rule_files=()
for f in "$deploy"/prometheus/alerts/*.yml; do rule_files+=("/etc/prometheus/alerts/$(basename "$f")"); done
promtool check rules "${rule_files[@]}" || fail "promtool refuses a rule file"
unit_tests=()
for f in "$deploy"/prometheus/tests/*.test.yml; do
  [ -f "$f" ] || fail "no unit test of the rules in OSCAR_Deploy/prometheus/tests"
  unit_tests+=("/etc/prometheus/tests/$(basename "$f")")
done
promtool test rules "${unit_tests[@]}" > "$work/unit-tests.out" 2>&1 \
  || { cat "$work/unit-tests.out" >&2; fail "the rules do not pass their unit tests"; }
cat "$work/unit-tests.out"
grep -q 'SUCCESS' "$work/unit-tests.out" || fail "promtool did not say the unit tests passed"
echo "OK: promtool takes the configuration and the rules, and the rules pass their unit tests"

# ── 2. Alertmanager's own tool ───────────────────────────────────────────────
step "2. amtool: the configuration the server renders, and where each alert goes"
# The server's own function, with a mail server and a recipient set, called
# as the k3s guide calls it to make a cluster's Secret (section 8a, step 1):
# the file an installation's Alertmanager reads.
# render FILE [-e NAME=VALUE]...: that file, with these settings more.
render() {
  local file=$1
  shift
  ENCRYPTION_KEY=$(openssl rand -hex 32) docker run --rm --entrypoint node "$@" \
    -e ENCRYPTION_KEY -e SMTP_HOST=smtp.example.invalid -e SMTP_FROM=oscar@example.invalid \
    -e ALERT_RECIPIENTS=alerts@example.invalid "$OSCAR_SERVER_IMAGE" --no-warnings -e \
    "console.log = console.error; process.stdout.write(require('/app/src/utils/alertmanagerConfig').renderConfig())" \
    > "$file" 2> "$work/render.err" \
    || { tail -n 20 "$work/render.err" >&2; fail "the server did not render Alertmanager's configuration"; }
  sed -n 1p "$file" | grep -q '^# Auto-generated by OSCAR' || fail "what the server rendered is not the file OSCAR writes"
  grep -q 'alerts@example.invalid' "$file" || fail "the rendered configuration does not name the recipient"
  chmod 644 "$file"
}
# amtool_on FILE ARGUMENT...: Alertmanager's own tool, the file at the place
# the compose file gives it.
amtool_on() {
  local file=$1
  shift
  docker run --rm --entrypoint /bin/amtool -v "$file:/etc/alertmanager/alertmanager.yml:ro" "$am_image" "$@"
}
amtool() { amtool_on "$work/alertmanager.yml" "$@"; }
# The connection to the mail server is encrypted in both forms of the file,
# and the pinned Alertmanager takes both:
# - STARTTLS (SMTP_SECURE not set), the file of the steps below: STARTTLS
#   required, and no word on TLS from the first byte;
render "$work/alertmanager.yml"
grep -q '^  smtp_require_tls: *true$' "$work/alertmanager.yml" || fail "the rendered configuration does not require STARTTLS"
if grep -q 'implicit_tls' "$work/alertmanager.yml"; then fail "the rendered configuration names TLS from the first byte without SMTP_SECURE=true"; fi
amtool check-config /etc/alertmanager/alertmanager.yml || fail "amtool refuses the configuration the server renders"
# - a mail server's TLS port (SMTP_SECURE=true), on a port that is not 465:
#   TLS from the first byte on the port named, which Alertmanager would
#   otherwise keep for port 465.
render "$work/alertmanager-tls.yml" -e SMTP_SECURE=true -e SMTP_PORT=2465
grep -q "^  smtp_smarthost: *'smtp.example.invalid:2465'$" "$work/alertmanager-tls.yml" || fail "the configuration rendered with SMTP_SECURE=true does not name the port"
grep -q '^  smtp_force_implicit_tls: true$' "$work/alertmanager-tls.yml" || fail "the configuration rendered with SMTP_SECURE=true does not name TLS from the first byte"
grep -q '^  smtp_require_tls: *true$' "$work/alertmanager-tls.yml" || fail "the configuration rendered with SMTP_SECURE=true does not require an encrypted connection"
amtool_on "$work/alertmanager-tls.yml" check-config /etc/alertmanager/alertmanager.yml || fail "amtool refuses the configuration the server renders with SMTP_SECURE=true"
# goes_to RECEIVER BY LABEL...: the receiver amtool gives an alert of these
# labels, and BY, a text of the route it took (the tree amtool prints names
# each route by its matchers).
goes_to() {
  local want=$1 by=$2
  shift 2
  amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml --tree --verify.receivers="$want" "$@" > "$work/route.out" 2>&1 \
    || { cat "$work/route.out" >&2; fail "an alert with $* does not go to $want"; }
  grep -qF -- "$by" "$work/route.out" || { cat "$work/route.out" >&2; fail "an alert with $* did not take the route $by"; }
  echo "$* → $want ($by)"
}
weekly='OscarAlertingHeartbeat|Watchdog'
goes_to oscar-admins "$weekly" alertname=OscarAlertingHeartbeat severity=heartbeat
goes_to oscar-admins "$weekly" alertname=Watchdog severity=none
goes_to null 'alertname="InfoInhibitor"' alertname=InfoInhibitor severity=none
goes_to null 'severity="info"' alertname=KubeQuotaAlmostFull severity=info
goes_to oscar-admins 'severity="critical"' alertname=OscarServerDown severity=critical
goes_to oscar-admins 'severity="critical"' alertname=OscarAlertmanagerDown severity=critical
goes_to oscar-admins 'default-route  receiver: oscar-admins' alertname=OscarLokiDown severity=warning
# #1818: a session opened over SSH has a route and a receiver of its own; the
# alert that says the sessions are no longer read is mailed like any alert.
goes_to oscar-admins-sessions 'alertname="OscarHostSshSessionOpened"' alertname=OscarHostSshSessionOpened severity=notice account=ubuntu from=192.0.2.7
goes_to oscar-admins 'default-route  receiver: oscar-admins' alertname=OscarHostSshSessionsNotRead severity=warning
echo "OK: amtool takes the configuration; the weekly test alert and a session opened over SSH have each a route of their own to the administrators"

# ── 3. The services themselves ───────────────────────────────────────────────
step "3. Alertmanager, Loki and Alloy as the compose file starts them, and Prometheus on prometheus.yml"
remove_all
docker network create "$net" > /dev/null
# start SERVICE IMAGE PUBLISHED_PORT MOUNT... -- COMMAND...: under its service
# name on the network, which is how prometheus.yml and Alloy's file name it.
start() {
  local service=$1 image=$2 port=$3 args=()
  shift 3
  while [ "$1" != -- ]; do args+=(-v "$1"); shift; done
  shift
  docker run -d --name "$prefix-$service" --network "$net" --network-alias "$service" \
    -p "127.0.0.1::$port" "${args[@]}" "$image" "$@" > /dev/null
}
port_of() { docker port "$prefix-$1" "$2/tcp" 2> /dev/null | head -n 1 | sed 's/.*://'; }
start alertmanager "$am_image" 9093 "$work/alertmanager.yml:$am_config:ro" "$am_data" -- "${am_command[@]}"
start loki "$loki_image" 3100 "${loki_mounts[@]}" -- "${loki_command[@]}"
start alloy "$alloy_image" 12345 "${alloy_mounts[@]}" -- "${alloy_command[@]}"
start prometheus "$prom_image" 9090 "${prom_mounts[@]}" -- "${prom_command[@]}"

prometheus_ready() { curl -fsS -o /dev/null "http://127.0.0.1:$(port_of prometheus 9090)/-/ready" 2> /dev/null; }
within 90 prometheus_ready || fail "Prometheus did not start on prometheus.yml"
query() { curl -fsS --get --data-urlencode "query=$1" "http://127.0.0.1:$(port_of prometheus 9090)/api/v1/query"; }
found() { test "$(query "$1" 2> /dev/null | jq '.data.result | length' 2> /dev/null || echo 0)" -gt 0 2> /dev/null; }
# labelled FIGURE LABEL...: every series of it carries these labels.
labelled() {
  local figure=$1
  shift
  query "$figure" | jq -e '.data.result | length > 0 and all(.[]; . as $r | all($ARGS.positional[]; $r.metric[.] != null))' --args "$@" > /dev/null
}

# The jobs prometheus.yml adds, each answering at the port and path it names.
for job in prometheus alertmanager loki alloy; do
  within 120 found "up{job=\"$job\"} == 1" || fail "Prometheus gets no answer from the job $job"
done
echo "read by Prometheus: $(query 'count by (job) ({job=~"alertmanager|loki|alloy"})' \
  | jq -r '[.data.result[] | "\(.metric.job) \(.value[1]) series"] | join(", ")')"

# The figures the rules of oscar.alert-chain read, each under the job that
# gives it (alert-chain.test.js holds this list to the rules), then the
# labels those rules sum over or name.
figures=(
  'alertmanager_notifications_failed_total{job="alertmanager"}'
  'alertmanager_config_last_reload_successful{job="alertmanager"}'
  'prometheus_notifications_errors_total{job="prometheus"}'
  'prometheus_notifications_dropped_total{job="prometheus"}'
  'prometheus_notifications_alertmanagers_discovered{job="prometheus"}'
  'prometheus_rule_evaluation_failures_total{job="prometheus"}'
  'up{job="alertmanager"}'
  'up{job="loki"}'
  'up{job="alloy"}'
)
for figure in "${figures[@]}"; do
  within 60 found "$figure" || fail "Prometheus holds no $figure"
done
labelled 'alertmanager_notifications_failed_total{job="alertmanager"}' integration reason \
  || fail "alertmanager_notifications_failed_total does not carry integration and reason"
labelled 'prometheus_notifications_errors_total{job="prometheus"}' alertmanager \
  || fail "prometheus_notifications_errors_total does not carry alertmanager"
labelled 'prometheus_notifications_dropped_total{job="prometheus"}' alertmanager \
  || fail "prometheus_notifications_dropped_total does not carry alertmanager"
labelled 'prometheus_rule_evaluation_failures_total{job="prometheus"}' rule_group \
  || fail "prometheus_rule_evaluation_failures_total does not carry rule_group"
test "$(query 'alertmanager_config_last_reload_successful{job="alertmanager"}' | jq -r '.data.result[0].value[1]')" = 1 \
  || fail "Alertmanager says it did not load the configuration the server rendered"
echo "OK: the three jobs answer, and every figure the rules read is there"

# The group's rules, loaded and evaluated by Prometheus itself.
rules_evaluate() {
  curl -fsS "http://127.0.0.1:$(port_of prometheus 9090)/api/v1/rules" > "$work/rules.json" || return 1
  jq -e '[.data.groups[] | select(.name == "oscar.alert-chain") | .rules[].health] | length > 0 and all(. == "ok")' "$work/rules.json" > /dev/null
}
if ! within 120 rules_evaluate; then
  jq '[.data.groups[] | select(.name == "oscar.alert-chain") | .rules[] | {name, health, lastError}]' "$work/rules.json" >&2 || true
  fail "the rules of oscar.alert-chain do not all evaluate"
fi

# The weekly test alert: fired by Prometheus, received by Alertmanager under
# the administrators' receiver, on the configuration with the weekly window.
curl -fsS "http://127.0.0.1:$(port_of alertmanager 9093)/api/v2/status" | jq -er '.config.original' > "$work/loaded.yml" \
  || fail "Alertmanager did not give the configuration it loaded"
grep -q 'oscar-weekly-test' "$work/loaded.yml" && grep -q 'active_time_intervals' "$work/loaded.yml" \
  || fail "the configuration Alertmanager loaded has no weekly window"
received() {
  curl -fsS "http://127.0.0.1:$(port_of alertmanager 9093)/api/v2/alerts" \
    | jq -e 'any(.[]; .labels.alertname == "OscarAlertingHeartbeat" and .labels.severity == "heartbeat" and ([.receivers[].name] == ["oscar-admins"]))' > /dev/null
}
within 120 received || fail "the weekly test alert did not reach Alertmanager under the administrators' receiver"

# The window, on Alertmanager's own counts. Outside it the alert is held: a
# notification suppressed for its active time interval, which only the weekly
# route has. Inside it nothing is held, and an e-mail is tried (to a mail
# server that does not exist).
am_count() {
  curl -fsS "http://127.0.0.1:$(port_of alertmanager 9093)/metrics" | awk -v m="$1" '$1 == m { print $2; found = 1 } END { if (!found) print 0 }'
}
held() { am_count 'alertmanager_notifications_suppressed_total{reason="active_time_interval"}'; }
tried() { am_count 'alertmanager_notifications_total{integration="email"}'; }
in_window() { [ "$(date -u +%u)" = 1 ] && [ "$(date -u +%H)" = 08 ]; }
decided() { [ "$(held)" != 0 ] || [ "$(tried)" != 0 ]; }
if in_window; then before=inside; else before=outside; fi
within 180 decided || fail "Alertmanager neither held nor tried to send the weekly test alert"
if in_window; then after=inside; else after=outside; fi
echo "the weekly window (Monday 08:00 to 09:00 UTC): $before at the start, $after at the end; held $(held), tried $(tried)"
if [ "$before" != "$after" ]; then
  echo "the window opened or closed during the check: its counts are not compared"
elif [ "$before" = outside ]; then
  [ "$(held)" != 0 ] || fail "outside the weekly window, Alertmanager did not hold the weekly test alert"
else
  [ "$(held)" = 0 ] && [ "$(tried)" != 0 ] || fail "inside the weekly window, Alertmanager did not try to send the weekly test alert"
fi
echo "OK: the group's rules evaluate; the weekly test alert reaches Alertmanager and keeps to its window"

# ── 4. The alert e-mail itself ───────────────────────────────────────────────
step "4. the alert e-mail: the server's mailer and Alertmanager, the same mail settings, the same stand-in mail server"
# Alertmanager's own program, the one its image starts, taken out of the
# image the compose file pins and put beside the server's code: a container
# of the server image, without network. There alert-mail.js makes a stand-in
# mail server on loopback addresses and gives it, for each form of the mail
# settings, one send by the server's mailer and one by Alertmanager on the
# file the server renders. Port 465 is one of the forms: the container's
# user may listen on it. The helpers are the tests' own, from the checkout.
am_program=$(docker inspect --format '{{index .Config.Entrypoint 0}}' "$am_image") || am_program=""
case "$am_program" in
  /*) ;;
  *) fail "the Alertmanager image names no program it starts" ;;
esac
docker create --name "$prefix-program" "$am_image" > /dev/null
docker cp "$prefix-program:$am_program" "$work/alertmanager" > /dev/null || fail "the Alertmanager image holds no $am_program"
docker rm -f -v "$prefix-program" > /dev/null
chmod 755 "$work/alertmanager"
docker run --rm --network none --sysctl net.ipv4.ip_unprivileged_port_start=0 --entrypoint node \
  -v "$work/alertmanager:/check/alertmanager:ro" \
  -v "$root/OSCAR_Deploy/kubernetes/ci/alert-mail.js:/check/alert-mail.js:ro" \
  -v "$root/Oscar_Server/tests/helpers:/check/helpers:ro" \
  "$OSCAR_SERVER_IMAGE" --no-warnings /check/alert-mail.js --alertmanager /check/alertmanager --server /app --helpers /check/helpers \
  || fail "with the same mail settings, the server's mailer and Alertmanager do not do the same, or one of them sent without encryption"
echo "OK: the mailer and Alertmanager send on an encrypted connection or send nothing, alike for each form of the mail settings"
