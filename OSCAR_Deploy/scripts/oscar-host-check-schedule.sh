#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# oscar-host-check-schedule.sh - install (or remove) the daily check that
# what runs on this Docker host is what the release published (#1670).
#
# Copies oscar-host-check.sh to /usr/local/sbin/oscar-host-check (owned by
# root, outside the checkout: a checkout that moves never changes what root
# runs) and installs a systemd timer that runs it once a day, and a few
# minutes after the machine starts. Run it as root, or as a user with sudo.
#
#   oscar-host-check-schedule.sh install   # install or update, run it once
#   oscar-host-check-schedule.sh remove    # stop the timer, remove the files
#   oscar-host-check-schedule.sh status    # the timer, and the last result
#
# Run "install" again after a release that changes oscar-host-check.sh: until
# then the check itself reports its installed copy as differing.
#
# Lines this host does not have (another proxy, a firewall of the provider)
# are named in /etc/default/oscar-host-check, which this script never writes:
#   OSCAR_HOST_CHECK_SKIP="proxy firewall"
set -euo pipefail

ACTION="${1:-status}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SOURCE="$SCRIPT_DIR/oscar-host-check.sh"
TARGET=/usr/local/sbin/oscar-host-check
UNIT=/etc/systemd/system/oscar-host-check.service
TIMER=/etc/systemd/system/oscar-host-check.timer
SETTINGS=/etc/default/oscar-host-check

# A pass of the check writes one line for each word of the check's own list.
# How many is read there, in the copy root runs (the checkout's where none is
# installed), and never written here: the two displays below held "the last
# ten" and "the last twelve" from the time the check had eight lines, and the
# installation showed ten of the check's eleven (#1824).
lines_of_a_pass() {
  local from="$TARGET" count
  [ -r "$from" ] || from="$SOURCE"
  count=$( { sed -n '/^CHECK_LINES="/{s/^CHECK_LINES="\([a-z0-9 ]\{1,400\}\)"$/\1/p;q}' "$from" 2> /dev/null || true; } | wc -w)
  count=$((count + 0))
  if [ "$count" -eq 0 ]; then count=40; fi
  echo "$count"
}

if [ "$(id -u)" -ne 0 ]; then SUDO=sudo; else SUDO=""; fi

case "$ACTION" in
  install) ;;
  remove|off)
    $SUDO systemctl disable --now oscar-host-check.timer > /dev/null 2>&1 || true
    $SUDO rm -f "$UNIT" "$TIMER" "$TARGET"
    $SUDO systemctl daemon-reload
    echo "removed: nothing checks this host any more. The Admin Dashboard keeps the last result, and says its age."
    exit 0 ;;
  status)
    systemctl list-timers oscar-host-check.timer --all --no-pager 2> /dev/null || echo "no timer installed"
    echo "last result:"
    # The last pass's lines: those of the form the check prints, as many as
    # its list has words. What the check said beside them stays in the journal.
    { journalctl -t oscar-host-check --since "-3 days" --no-pager -o cat 2> /dev/null || true; } \
      | { grep -E '^(ok|differs|unknown|skipped) ' || true; } | tail -n "$(lines_of_a_pass)"
    exit 0 ;;
  *) echo "usage: $(basename "$0") <install|remove|status>" >&2; exit 2 ;;
esac

[ -f "$SOURCE" ] || { echo "not found: $SOURCE" >&2; exit 1; }
command -v docker > /dev/null || { echo "docker is not installed on this host" >&2; exit 1; }

$SUDO install -m 0755 -o root -g root "$SOURCE" "$TARGET"

$SUDO tee "$UNIT" > /dev/null <<EOF
[Unit]
Description=OSCAR: is what runs on this host what the release published
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
ExecStart=$TARGET run
EnvironmentFile=-$SETTINGS
SyslogIdentifier=oscar-host-check
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
TimeoutStartSec=300
EOF

$SUDO tee "$TIMER" > /dev/null <<EOF
[Unit]
Description=OSCAR: check this host once a day

[Timer]
OnCalendar=*-*-* 05:10:00 UTC
RandomizedDelaySec=600
OnBootSec=10min
Persistent=true

[Install]
WantedBy=timers.target
EOF

$SUDO systemctl daemon-reload
$SUDO systemctl enable --now oscar-host-check.timer
echo "installed: $TARGET, run once a day by oscar-host-check.timer"
echo "its results:  journalctl -t oscar-host-check   (and the Admin Dashboard)"
echo "first pass:"
# What the journal took from this instant on is this pass: all of it is shown,
# whatever the number of its lines, with what the check said beside them.
first_pass_at=$(date +%s)
$SUDO systemctl start oscar-host-check.service || echo "NOTE: the first pass did not end well: journalctl -t oscar-host-check"
journalctl -t oscar-host-check --since "@$first_pass_at" --no-pager -o cat 2> /dev/null || true
systemctl list-timers oscar-host-check.timer --all --no-pager 2> /dev/null || true
