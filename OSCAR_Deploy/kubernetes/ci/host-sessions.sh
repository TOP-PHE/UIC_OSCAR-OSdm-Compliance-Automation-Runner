#!/usr/bin/env bash
# Copyright [2027] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# CI only (#1818), on a runner that is its own Docker host: the sessions
# opened over SSH are read in the journal and end in one e-mail each, and a
# login does not depend on it. Every part is the real one: sshd, the journal,
# systemd's timer, fail2ban and Docker; then, in session-mail.js, the
# server's metrics, Prometheus and Alertmanager.
#
#   1. OSCAR_Deploy/scripts/oscar-ssh-sessions.sh install: the timer runs,
#      and no file of sshd or of PAM is changed by it;
#   2. a person's session from this machine and one from another address,
#      and a promotion's with a deploy key: the timer leaves the first two
#      where the server reads them, each with its key's fingerprint as
#      ssh-keygen prints it; the third is listed as a promotion's and is not
#      in that file;
#   3. the reading broken on purpose, twice (its program fails; the server's
#      container is gone): a session opens all the same, and is told once
#      the reading is back;
#   4. refused attempts from another address: fail2ban counts them, and the
#      daily host check (oscar-host-check.sh) says its two lines and the
#      figures, which the server reads;
#   5. the chain to the e-mail: one e-mail for each session of a person, none
#      that holds the deploy key.
#
#   BUSYBOX   a small image with a shell (the job's)
#
# Needs root through sudo, systemd, docker, jq, ssh and ssh-keygen, and node
# with the server's packages installed (npm ci in Oscar_Server). It installs
# openssh-server and fail2ban on the runner, and makes an account, a network
# namespace and two containers, which it removes at its end.
set -euo pipefail

: "${BUSYBOX:?}"
root=$(cd "$(dirname "$0")/../../.." && pwd)
deploy="$root/OSCAR_Deploy"
script="$deploy/scripts/oscar-ssh-sessions.sh"
installed=/usr/local/sbin/oscar-ssh-sessions
# Not under /tmp: the timer's service has a /tmp of its own.
work=$(mktemp -d "${RUNNER_TEMP:-$HOME}/host-sessions.XXXXXX")
data="$work/data"
account=oscar-ci-session
deploy_command=/usr/local/sbin/oscar-refresh-collection
# Another address than this machine's own: a network namespace, at the other
# end of a pair of interfaces. The two addresses are of a range kept for
# documents.
ns=oscar-ci-ssh
this_side=192.0.2.1
other_side=192.0.2.2
project=oscar_ci

remove_all() {
  docker rm -f -v oscar oscar-alertmanager oscar-ci-program > /dev/null 2>&1 || true
  sudo ip netns del "$ns" > /dev/null 2>&1 || true
  sudo ip link del oscar-ci-h > /dev/null 2>&1 || true
  if [ -x "$installed" ]; then sudo bash "$script" remove > /dev/null 2>&1 || true; fi
  sudo rm -f "$installed" "$deploy_command"
  sudo fail2ban-client unban --all > /dev/null 2>&1 || true
  sudo userdel -r "$account" > /dev/null 2>&1 || true
  sudo rm -rf "$work"
}
trap remove_all EXIT

step() { echo "── $*"; }
fail() {
  echo "FAIL: $*" >&2
  {
    echo "-- the timer and its service"
    systemctl status oscar-ssh-sessions.timer oscar-ssh-sessions.service --no-pager 2>&1 || true
    echo "-- the passes"
    sudo journalctl -t oscar-ssh-sessions -n 30 --no-pager 2>&1 || true
    echo "-- sshd's last lines"
    sudo journalctl _UID=0 _COMM=sshd _COMM=sshd-session -n 30 --no-pager -o short-unix 2>&1 || true
    echo "-- the file the server reads"
    cat "$data/ssh-sessions.json" 2>&1 || true
    echo "-- the sessions listed"
    sudo "$installed" show 2>&1 || true
    echo "-- fail2ban"
    sudo fail2ban-client status sshd 2>&1 || true
    echo "-- the daily check's result"
    cat "$data/host-check.json" 2>&1 || true
  } >&2
  exit 1
}
# within SECONDS COMMAND...: true once COMMAND is, tried each second.
within() {
  local seconds=$1
  shift
  for _ in $(seq 1 "$seconds"); do
    if "$@" > /dev/null 2>&1; then return 0; fi
    sleep 1
  done
  "$@" > /dev/null 2>&1
}

ssh_options=(-o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10)
# A person's session from this machine, then from the other address; each
# runs one command and ends.
from_here() { ssh "${ssh_options[@]}" -i "$work/person" "$account@127.0.0.1" true; }
from_elsewhere() { sudo ip netns exec "$ns" ssh "${ssh_options[@]}" -i "$work/person" "$account@$this_side" true; }
# told N: the file the server reads holds N sessions.
told() { jq -e --argjson n "$1" '.sessions | length == $n' "$data/ssh-sessions.json"; }
the_server_container() {
  docker run -d --name oscar --label "com.docker.compose.project=$project" -v "$data:/app/data" "$BUSYBOX" sleep 3600 > /dev/null
}
sums() { sudo find /etc/ssh /etc/pam.d -type f -exec sha256sum {} + | sort -k 2; }
# A pass started now fails. Tried again when it did not: the timer may have
# started one a moment before the reading was broken.
pass_fails() { ! sudo systemctl start oscar-ssh-sessions.service; }

# ── 0. The machine ───────────────────────────────────────────────────────────
step "0. sshd and fail2ban in service, an account with a person's key and a deploy key, a stand-in of the server's container"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openssh-server fail2ban > /dev/null
sudo ssh-keygen -A > /dev/null
sudo systemctl start ssh
sudo systemctl enable --now fail2ban > /dev/null 2>&1
within 60 sudo fail2ban-client status sshd || fail "fail2ban does not answer for its sshd jail"
echo "sshd: $(sshd -V 2>&1 | head -n 1); fail2ban: $(fail2ban-client --version 2>&1 | head -n 1)"

sudo useradd --create-home --shell /bin/bash "$account"
# An account that signs in with a key and has no password.
sudo usermod -p '*' "$account"
ssh-keygen -q -t ed25519 -N '' -C person@ci -f "$work/person"
ssh-keygen -q -t ed25519 -N '' -C deploy@ci -f "$work/deploy"
home=$(getent passwd "$account" | cut -d: -f6)
sudo install -d -m 700 -o "$account" -g "$account" "$home/.ssh"
# The deploy key's line, as OSCAR - Server Hardening (3.6) writes it.
{
  cat "$work/person.pub"
  printf 'command="%s",no-agent-forwarding,no-port-forwarding,no-pty,no-X11-forwarding %s\n' "$deploy_command" "$(cat "$work/deploy.pub")"
} | sudo tee "$home/.ssh/authorized_keys" > /dev/null
sudo chown "$account:$account" "$home/.ssh/authorized_keys"
sudo chmod 600 "$home/.ssh/authorized_keys"
printf '#!/bin/sh\necho "a promotion ran"\n' | sudo tee "$deploy_command" > /dev/null
sudo chmod 755 "$deploy_command"
person_print=$(ssh-keygen -lf "$work/person.pub" | awk '{print $2}')
deploy_print=$(ssh-keygen -lf "$work/deploy.pub" | awk '{print $2}')
[[ "$person_print" =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] && [[ "$deploy_print" =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] || fail "ssh-keygen gave no fingerprint"

mkdir -p "$data" "$work/alertmanager"
the_server_container
# An Alertmanager of the same compose project, with a file OSCAR wrote: the
# daily check then reads this host as one that sends its alerts.
printf '# Auto-generated by OSCAR\n' > "$work/alertmanager/alertmanager.yml"
docker run -d --name oscar-alertmanager --label "com.docker.compose.project=$project" --label com.docker.compose.service=alertmanager \
  -v "$work/alertmanager:/etc/alertmanager" "$BUSYBOX" sleep 3600 > /dev/null

sudo ip netns add "$ns"
sudo ip link add oscar-ci-h type veth peer name oscar-ci-n
sudo ip link set oscar-ci-n netns "$ns"
sudo ip addr add "$this_side/30" dev oscar-ci-h
sudo ip link set oscar-ci-h up
sudo ip netns exec "$ns" ip addr add "$other_side/30" dev oscar-ci-n
sudo ip netns exec "$ns" ip link set oscar-ci-n up
sudo ip netns exec "$ns" ip link set lo up

# ── 1. Installed ─────────────────────────────────────────────────────────────
step "1. installed: the timer runs, and no file of sshd or of PAM is changed"
sums > "$work/before.sums"
sudo sshd -T | sort > "$work/before.sshd"
[ "$(sudo bash "$script" check)" = "differs telling_not_installed 0 0" ] || fail "before it is installed, the check does not say so"
sudo bash "$script" install
systemctl is-active --quiet oscar-ssh-sessions.timer || fail "the timer is not active"
sudo cmp "$script" "$installed" || fail "the installed copy is not the checkout's"
[ "$(stat -c '%U %a' "$installed")" = "root 755" ] || fail "the installed copy is not root's, or not 755"
told 0 > /dev/null || fail "the first pass did not leave the file the server reads, with no session"
[ "$(stat -c '%a' "$data/ssh-sessions.json")" = 644 ] || fail "the file the server reads is not 644"

# ── 2. Sessions ──────────────────────────────────────────────────────────────
step "2. a person's session from here and one from $other_side, a promotion's with the deploy key: read by the timer"
from_here || fail "a person's session did not open"
from_elsewhere || fail "a person's session from the other address did not open"
promoted=$(ssh "${ssh_options[@]}" -i "$work/deploy" "$account@127.0.0.1" 'echo "not the deploy command"')
[ "$promoted" = "a promotion ran" ] || fail "the deploy key did not run its one command"
# No pass is started here: the timer's own, within its minute.
within 150 told 2 || fail "the timer did not leave the two sessions of a person where the server reads them"
jq -e --arg account "$account" --arg key "ED25519 $person_print" --arg other "$other_side" '
  ([.sessions[] | select(.account == $account and .method == "publickey" and .key == $key and .key_name == "person@ci")] | length == 2)
  and ([.sessions[].from] | sort == ["127.0.0.1", $other])
  and all(.sessions[]; (.opened_at | fromdateiso8601) > (now - 900) and (.opened_at | fromdateiso8601) <= now + 5)
' "$data/ssh-sessions.json" > /dev/null || fail "a session is not told with its account, its key as ssh-keygen prints it, its name, its address and its time"
if grep -q -- "$deploy_print" "$data/ssh-sessions.json"; then fail "the promotion's session is in the file the server reads"; fi
sudo "$installed" show > "$work/show.txt"
cat "$work/show.txt"
[ "$(awk '$4 == "person"' "$work/show.txt" | wc -l)" = 2 ] || fail "the list does not hold two sessions of a person"
[ "$(awk -v key="$deploy_print" '$4 == "promotion" && index($0, key)' "$work/show.txt" | wc -l)" = 1 ] || fail "the list does not hold the promotion's session, as a promotion's"
[ "$(sudo "$installed" check)" = "ok - 2 1" ] || fail "the check does not say: in service, two sessions of a person, one of a promotion"

# ── 3. Broken on purpose ─────────────────────────────────────────────────────
step "3. the reading broken on purpose: a session opens all the same, and is told once the reading is back"
# Its program fails.
printf '#!/bin/sh\nexit 1\n' | sudo tee "$installed" > /dev/null
within 10 pass_fails || fail "a pass whose program fails did not fail"
sleep 1.2
from_here || fail "with the program of the reading failing, a session did not open"
# The program is back, and the server's container is gone: a pass cannot
# write its result.
sudo install -m 755 "$script" "$installed"
docker rm -f -v oscar > /dev/null
within 10 pass_fails || fail "a pass that cannot write its result did not fail"
[ "$(sudo "$installed" check)" = "differs result_not_written 0 0" ] || fail "the check does not say that the result could not be written"
sleep 1.2
from_here || fail "with a pass that cannot write its result, a session did not open"
# Nothing was placed where a session is opened, at any moment.
sums > "$work/after.sums"
sudo sshd -T | sort > "$work/after.sshd"
cmp "$work/before.sums" "$work/after.sums" || fail "a file of /etc/ssh or /etc/pam.d changed"
cmp "$work/before.sshd" "$work/after.sshd" || fail "a setting of sshd changed"
# Back: installed again over itself, with the server's container there.
the_server_container
sudo bash "$script" install
within 150 told 4 || fail "the sessions opened while the reading was broken were not told once it was back"
[ "$(sudo "$installed" check)" = "ok - 4 1" ] || fail "back in service, the check does not say so"

# ── 4. Refused attempts, and the daily check ─────────────────────────────────
step "4. refused attempts from $other_side: fail2ban counts them, and the daily check says its two lines and the figures"
for i in 1 2 3 4 5 6; do
  sudo ip netns exec "$ns" ssh "${ssh_options[@]}" -o PubkeyAuthentication=no -o PreferredAuthentications=password \
    "no-such-account-$i@$this_side" true > /dev/null 2>&1 || true
done
total() { sudo fail2ban-client status sshd | sed -n "s/^.*Total $1:[[:space:]]*\([0-9]\{1,12\}\)[[:space:]]*\$/\1/p" | head -n 1; }
refused_enough() { [ "$(total failed)" -ge 5 ]; }
banned_once() { [ "$(total banned)" -ge 1 ]; }
within 60 refused_enough || fail "fail2ban did not count the refused attempts"
within 30 banned_once || fail "fail2ban did not ban the address the refused attempts came from"
sudo fail2ban-client status sshd | grep -E 'Total (failed|banned)'
sudo env OSCAR_REPO="$root" bash "$deploy/scripts/oscar-host-check.sh" > "$work/host-check.out" 2>&1 || true
grep -E '^ *(sessions|fail2ban)\b' "$work/host-check.out" || true
result="$data/host-check.json"
[ -f "$result" ] || { cat "$work/host-check.out" >&2; fail "the daily check left no result"; }
jq -e '.format == 3 and ([.lines[] | select(.id == "sessions" or .id == "fail2ban") | [.id, .state, (.codes | length)]] == [["sessions", "ok", 0], ["fail2ban", "ok", 0]])' "$result" > /dev/null \
  || fail "the daily check does not say: the telling of sessions in service, fail2ban in service with its sshd jail"
jq -e --argjson failed "$(total failed)" --argjson banned "$(total banned)" '
  .ssh_sessions.persons == 4 and .ssh_sessions.promotions == 1
  and .ssh_attempts.refused >= 5 and .ssh_attempts.refused <= $failed and .ssh_attempts.banned >= 1 and .ssh_attempts.banned == $banned
  and (.ssh_attempts.since | type == "string")
' "$result" > /dev/null || fail "the daily check's figures are not the sessions opened here and fail2ban's own counts"
# The server reads that result: the two lines, and the figures.
(cd "$root/Oscar_Server" && node -e '
  const H = require("./src/utils/hostCheck");
  const view = H.readHostCheck({ file: process.argv[1] });
  const line = id => view.lines.find(one => one.id === id);
  const right = line("sessions").state === "ok" && line("fail2ban").state === "ok"
    && view.ssh_sessions.persons === 4 && view.ssh_sessions.promotions === 1 && view.ssh_attempts.refused >= 5
    && H.measuresOf(view).sshAttempts.refused === view.ssh_attempts.refused;
  console.log(JSON.stringify({ sessions: line("sessions"), fail2ban: line("fail2ban"), ssh_attempts: view.ssh_attempts, ssh_sessions: view.ssh_sessions }));
  process.exit(right ? 0 : 1);
' "$result") || fail "the server does not read the two lines and the figures in the daily check's result"
# Without its Alertmanager, the same machine is one where no e-mail is sent: the line says so.
docker rm -f -v oscar-alertmanager > /dev/null
sudo env OSCAR_REPO="$root" bash "$deploy/scripts/oscar-host-check.sh" > /dev/null 2>&1 || true
jq -e '[.lines[] | select(.id == "sessions") | [.state, .codes]] == [["differs", ["no_alertmanager"]]]' "$result" > /dev/null \
  || fail "on a host with no Alertmanager, the daily check does not say that no e-mail is sent"

# ── 5. The e-mail ────────────────────────────────────────────────────────────
step "5. one e-mail for each session of a person, by Prometheus and Alertmanager themselves; none holds the deploy key"
# The two programs, out of the images the compose file pins: from Google's
# mirror of Docker Hub when it has them (Docker Hub limits shared addresses).
ref_of() { sed -n "s|^ *image: *\($1:[^ ]*@sha256:[0-9a-f]\{64\}\) *\$|\1|p" "$deploy/docker-compose.metrics.yml" | head -n 1; }
program_of() {
  local ref=$1 to=$2 image program
  [ -n "$ref" ] || fail "the compose file pins no image for $to"
  image="mirror.gcr.io/${ref%%[:@]*}@${ref##*@}"
  docker pull -q "$image" > /dev/null 2>&1 || { image=$ref; docker pull -q "$image" > /dev/null; }
  program=$(docker inspect --format '{{index .Config.Entrypoint 0}}' "$image")
  case "$program" in /*) ;; *) fail "the image $ref names no program it starts" ;; esac
  docker create --name oscar-ci-program "$image" > /dev/null
  docker cp "oscar-ci-program:$program" "$work/$to" > /dev/null || fail "the image $ref holds no $program"
  docker rm -f -v oscar-ci-program > /dev/null
  chmod 755 "$work/$to"
}
program_of "$(ref_of prom/prometheus)" prometheus
program_of "$(ref_of prom/alertmanager)" alertmanager-program
node --no-warnings "$root/OSCAR_Deploy/kubernetes/ci/session-mail.js" --prometheus "$work/prometheus" --alertmanager "$work/alertmanager-program" \
  --sessions "$data/ssh-sessions.json" --absent "$deploy_print" \
  || fail "the sessions of the file did not each end in one e-mail, or an e-mail held the deploy key"

echo "OK: sessions read in the journal and told by e-mail, a promotion's apart; a login that does not depend on it; fail2ban and the figures in the daily check"
