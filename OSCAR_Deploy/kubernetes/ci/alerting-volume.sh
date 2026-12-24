#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# CI only (#1649; smoke.sh runs it on a Docker host). On a real Docker, the
# volume the server shares with Alertmanager, each container mounting it as
# OSCAR_Deploy/docker-compose.metrics.yml says:
#   1. the server created first on a new volume, then Alertmanager;
#   2. Alertmanager created first on a new volume, then the server;
#   3. a volume that already holds Alertmanager's own file, as an
#      installation made before #1649 has it, then the one step of the
#      Server Admin Guide, section 14.7.
# In 1 and 2 the volume's folder is the server user's, the server writes the
# file and Alertmanager starts on it. In 3 Alertmanager starts as before, the
# server says its write is refused, and after the guide's step it writes.
#
#   OSCAR_SERVER_IMAGE  the server image to try (the one the job built)
#
# Needs docker with compose, jq, curl, openssl and sudo, and OSCAR_Deploy/.env
# (the compose files name it).
set -euo pipefail

: "${OSCAR_SERVER_IMAGE:?}"
root=$(cd "$(dirname "$0")/../../.." && pwd)
deploy="$root/OSCAR_Deploy"
work=$(mktemp -d)
prefix=oscar-alerting-ci
net=$prefix
server=$prefix-server
am=$prefix-alertmanager

remove_all() {
  docker rm -f -v "$server" "$am" "$am-before" > /dev/null 2>&1 || true
  docker volume rm -f "$prefix-1" "$prefix-2" "$prefix-3" > /dev/null 2>&1 || true
  docker network rm "$net" > /dev/null 2>&1 || true
}
trap 'remove_all; rm -rf "$work"' EXIT

step() { echo "── $*"; }
fail() {
  echo "FAIL: $*" >&2
  if [ -s "$work/exec.err" ]; then tail -n 20 "$work/exec.err" >&2; fi
  for c in "$server" "$am"; do
    echo "-- last lines of $c" >&2
    docker logs --tail 30 "$c" >&2 2>&1 || true
  done
  exit 1
}

# ── What the compose files say ───────────────────────────────────────────────
# The answer holds the values of .env: it is read here and removed, never shown.
[ -f "$deploy/.env" ] || fail "no $deploy/.env: the compose files cannot be read"
(cd "$deploy" && OSCAR_IMAGE_DIGEST="sha256:$(printf '%064d' 0)" docker compose \
  -f docker-compose.yml -f docker-compose.metrics.yml config --format json) > "$work/compose.json"
pick() { jq -er "$1" "$work/compose.json"; }
# A service's mount of the shared volume, as `docker run --mount` takes it,
# without the volume's name.
mount_options() {
  jq -er --arg s "$1" '[.services[$s].volumes[] | select(.type == "volume" and .source == "alertmanager-config")]
    | if length == 1 then .[0] else error("not one mount of alertmanager-config") end
    | "target=\(.target)" + (if .read_only == true then ",readonly" else "" end)
      + (if .volume.nocopy == true then ",volume-nocopy" else "" end)' "$work/compose.json"
}
am_ref=$(pick '.services.alertmanager.image')
am_restart=$(pick '.services.alertmanager.restart')
mapfile -t am_command < <(pick '.services.alertmanager.command[]')
am_mount=$(mount_options alertmanager)
am_target=$(pick '.services.alertmanager.volumes[] | select(.source == "alertmanager-config") | .target')
server_mount=$(mount_options oscar)
config_path=$(pick '.services.oscar.environment.ALERTMANAGER_CONFIG_PATH')
reload_url=$(pick '.services.oscar.environment.ALERTMANAGER_RELOAD_URL')
rm -f "$work/compose.json"
folder=$(dirname "$config_path")
echo "Alertmanager: $am_ref, mount $am_mount, restart $am_restart"
echo "server: $OSCAR_SERVER_IMAGE, mount $server_mount, file $config_path"
[ "$server_mount" = "target=$folder" ] || fail "the server does not mount the volume on the folder of $config_path"
# (By a here-string, not a pipe, #1701: see alert-rules.sh.)
grep -qxF -- "--config.file=$am_target/$(basename "$config_path")" <<< "$(printf '%s\n' "${am_command[@]}")" \
  || fail "Alertmanager does not read the file the server writes"

# Alertmanager's image, by the digest the compose file pins: from Google's
# mirror of Docker Hub when it has it (Docker Hub limits shared addresses).
am_image=$am_ref
case "$am_ref" in
  *@sha256:*)
    mirrored="mirror.gcr.io/${am_ref%%[:@]*}@${am_ref##*@}"
    if docker pull -q "$mirrored" > /dev/null 2>&1; then am_image=$mirrored; fi ;;
esac
[ "$am_image" != "$am_ref" ] || docker pull -q "$am_ref" > /dev/null

remove_all
docker network create "$net" > /dev/null

# ── The two containers ───────────────────────────────────────────────────────
# start_alertmanager NAME VOLUME MOUNT_OPTIONS: its command and restart policy
# are the compose file's; its port is published on a free one of the runner.
start_alertmanager() {
  docker run -d --name "$1" --network "$net" --network-alias alertmanager --restart "$am_restart" \
    -p 127.0.0.1::9093 --mount "type=volume,source=$2,$3" "$am_image" "${am_command[@]}" > /dev/null
}
am_port() { docker port "$1" 9093/tcp 2> /dev/null | head -n 1 | sed 's/.*://'; }
# wait_ready NAME SECONDS: a container that restarts gets another port each time.
wait_ready() {
  local port
  for _ in $(seq 1 "$2"); do
    port=$(am_port "$1" || true)
    if [ -n "$port" ] && curl -fsS -o /dev/null "http://127.0.0.1:$port/-/ready" 2> /dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
# loaded NAME FILE: the configuration Alertmanager loaded, as it gives it
# (comments are not kept), into FILE.
loaded() {
  curl -fsS "http://127.0.0.1:$(am_port "$1")/api/v2/status" | jq -er '.config.original' > "$2" \
    || fail "$1 did not give the configuration it loaded"
}

# start_server VOLUME [DOCKER_ARGS…]: read-only and without capabilities, as
# the compose file runs it; waits for /health. The server writes
# Alertmanager's file before it answers anything.
start_server() {
  local volume=$1
  shift
  ENCRYPTION_KEY=$(openssl rand -hex 32) docker run -d --name "$server" --network "$net" --network-alias oscar \
    --read-only --tmpfs /tmp:size=256m,mode=1777 --cap-drop ALL --security-opt no-new-privileges:true \
    -v /app/data -v /app/run-workspaces \
    -v "$root/Bruno_Collection:/collection:ro" -v "$root/compatibility.json:/app/compatibility.json:ro" \
    -e ENCRYPTION_KEY -e BRU_CMD=/usr/local/bin/bru -e COLLECTION_PATH=/collection \
    -e COMPATIBILITY_FILE=/app/compatibility.json -e HOME=/tmp \
    -e ALERTMANAGER_CONFIG_PATH="$config_path" -e ALERTMANAGER_RELOAD_URL="$reload_url" \
    "$@" --mount "type=volume,source=$volume,$server_mount" "$OSCAR_SERVER_IMAGE" > /dev/null
  for _ in $(seq 1 60); do
    if docker exec "$server" node -e "fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2> /dev/null; then return 0; fi
    sleep 2
  done
  fail "the server did not answer /health"
}
in_server() { docker exec "$server" "$@" 2> "$work/exec.err"; }
# What Server Config would say of the file, by the server's own code.
file_state() {
  in_server node --no-warnings -e "console.log = console.error; const a = require('/app/src/utils/alertmanagerConfig').alertingFile(); process.stdout.write(a.state + ' ' + a.writable); process.exit(0)"
}
# The Apply button's own function: writes the file and asks Alertmanager to read it.
apply() {
  in_server node --no-warnings -e "console.log = console.error; require('/app/src/utils/alertmanagerConfig').applyConfig().then((r) => { process.stdout.write(r.ok ? 'ok' : 'failed: ' + r.error); process.exit(0); })"
}
# The volume's folder is the server user's, as the image's folder is, and the
# file in it too: the first two lines of the file are given back.
written_by_server() {
  local seen
  seen=$(in_server stat -c '%u:%g %a' "$folder")
  [ "$seen" = "1000:0 775" ] || fail "the volume's folder is $seen, not the server user's (1000:0 775)"
  seen=$(in_server stat -c '%u' "$config_path") || fail "the server wrote no $config_path"
  [ "$seen" = 1000 ] || fail "$config_path belongs to $seen, not to the server's user"
  in_server head -n 2 "$config_path" > "$work/head"
  sed -n 1p "$work/head" | grep -q '^# Auto-generated by OSCAR' || fail "$config_path is not the file OSCAR writes"
}
# Alertmanager only reads the volume.
read_only_for_alertmanager() {
  local rw
  rw=$(docker inspect "$am" --format '{{range .Mounts}}{{if eq .Destination "'"$am_target"'"}}{{.RW}}{{end}}{{end}}')
  [ "$rw" = false ] || fail "Alertmanager's mount of the volume is not read-only"
  if docker exec "$am" touch "$am_target/.write-check" 2> /dev/null; then fail "Alertmanager can write in the volume"; fi
}
# How many entries a volume holds, seen without changing it.
entries() {
  docker run --rm --entrypoint sh --mount "type=volume,source=$1,target=/seen,readonly,volume-nocopy" \
    "$OSCAR_SERVER_IMAGE" -c 'ls -A /seen | wc -l'
}
mail=(-e SMTP_HOST=smtp.example.invalid -e SMTP_FROM=oscar@example.invalid -e ALERT_RECIPIENTS=alerts@example.invalid)

# ── 1. The server first ──────────────────────────────────────────────────────
step "1. a new volume, the server first: no mail server set, so the file that sends nothing"
start_server "$prefix-1"
written_by_server
sed -n 2p "$work/head" | grep -q '^# Sends nothing:' || fail "with no mail server set, the file is not the one that sends nothing"
[ "$(file_state)" = "silent true" ] || fail "the server says of the file: $(file_state)"
start_alertmanager "$am" "$prefix-1" "$am_mount"
wait_ready "$am" 60 || fail "Alertmanager did not start on the file the server wrote"
loaded "$am" "$work/loaded"
if grep -q 'web.hook' "$work/loaded"; then fail "Alertmanager runs on its image's own file"; fi
if grep -q 'email_configs' "$work/loaded"; then fail "the file that sends nothing names a recipient"; fi
read_only_for_alertmanager
in_server node -e "fetch(process.env.ALERTMANAGER_RELOAD_URL, { method: 'POST' }).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" \
  || fail "the server does not reach Alertmanager's reload at $reload_url"
echo "OK: the folder is the server user's, Alertmanager started on the file that sends nothing"
docker rm -f -v "$server" "$am" > /dev/null

# ── 2. Alertmanager first ────────────────────────────────────────────────────
step "2. a new volume, Alertmanager first: nothing of its image is copied, then the server writes"
start_alertmanager "$am" "$prefix-2" "$am_mount"
sleep 3
seen=$(entries "$prefix-2")
[ "$seen" = 0 ] || fail "Alertmanager's start left $seen entries in the new volume: its image's files are copied there"
start_server "$prefix-2" "${mail[@]}"
written_by_server
if sed -n 2p "$work/head" | grep -q '^# Sends nothing:'; then fail "with a mail server and a recipient, the file sends nothing"; fi
# Alertmanager ended until its file was there; Docker starts it again by itself.
wait_ready "$am" 180 || fail "Alertmanager did not start once the server had written its file"
loaded "$am" "$work/loaded"
grep -q 'oscar-admins' "$work/loaded" && grep -q 'alerts@example.invalid' "$work/loaded" \
  || fail "Alertmanager did not load the recipients of the file the server wrote"
[ "$(apply)" = ok ] || fail "Apply: $(apply)"
[ "$(file_state)" = "recipients true" ] || fail "the server says of the file: $(file_state)"
read_only_for_alertmanager
echo "OK: the folder is the server user's, Alertmanager started by itself on the file with recipients"
docker rm -f -v "$server" "$am" > /dev/null

# ── 3. A volume of an installation made earlier ──────────────────────────────
step "3. a volume that holds Alertmanager's own file: as before, then the guide's one step"
# The mount of before: read-write, the image's content copied into the volume.
start_alertmanager "$am-before" "$prefix-3" "target=$am_target"
wait_ready "$am-before" 60 || fail "Alertmanager did not start with the mount of before"
loaded "$am-before" "$work/before"
docker rm -f -v "$am-before" > /dev/null
start_alertmanager "$am" "$prefix-3" "$am_mount"
wait_ready "$am" 60 || fail "with a file in the volume, Alertmanager did not start"
loaded "$am" "$work/loaded"
cmp -s "$work/before" "$work/loaded" || fail "with a file in the volume, Alertmanager does not run on the file it had"
start_server "$prefix-3" "${mail[@]}"
[ "$(file_state)" = "not_oscars false" ] || fail "the server says of the file: $(file_state)"
# Into a file first: a reader that ends early would end `docker logs` in error.
docker logs "$server" > "$work/server.log" 2>&1
grep -qF "Could not write $config_path" "$work/server.log" \
  || fail "the server's start did not say that its write was refused"
[ "$(apply)" != ok ] || fail "Apply wrote a file the server's user cannot write"
# The step of the Server Admin Guide, section 14.7, as it is written there.
DIR=$(docker inspect "$server" --format '{{range .Mounts}}{{if eq .Destination "/etc/oscar-managed"}}{{.Source}}{{end}}{{end}}')
[ -n "$DIR" ] || fail "the server's mount of the volume was not found"
sudo chown 1000:65534 "$DIR" "$DIR/alertmanager.yml"
[ "$(apply)" = ok ] || fail "after the guide's step, Apply: $(apply)"
loaded "$am" "$work/loaded"
grep -q 'oscar-admins' "$work/loaded" || fail "after the guide's step, Alertmanager did not load the file the server wrote"
[ "$(file_state)" = "recipients true" ] || fail "after the guide's step, the server says of the file: $(file_state)"
echo "OK: Alertmanager started as before; the write was refused and said; after the guide's step the server writes"
