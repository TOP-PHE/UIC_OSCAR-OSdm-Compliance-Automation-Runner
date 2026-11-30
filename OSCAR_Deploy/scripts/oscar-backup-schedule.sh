#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# oscar-backup-schedule.sh - choose the DR backup frequency (issue #543).
#
# Installs (or removes) a systemd timer that runs the backup at the chosen
# cadence. Run it as the user that can reach Docker and the data dir (the deploy
# user), with sudo available for writing the systemd units.
#
# The timer runs a copy, not the checkout's file (#1510): oscar-backup.sh and
# oscar-backup-status.sh are copied to /usr/local/lib/oscar-backup, owned by
# root, outside the checkout. A checkout that moves to a release never
# changes what the timer runs. Run this script again, with the same
# frequency, after a release that changes either file: `status` says when the
# checkout's files differ from the installed ones.
#
#   oscar-backup-schedule.sh daily      # every day   02:30
#   oscar-backup-schedule.sh weekly     # every Monday 02:30
#   oscar-backup-schedule.sh monthly    # the 1st      02:30   (Patrick's baseline)
#   oscar-backup-schedule.sh on-demand  # remove the timer; run backups by hand
#                                        # (use this for a DR drill)
#   oscar-backup-schedule.sh status     # show the current timer
#
# Config baked into the timer (override via env before running):
#   OSCAR_BACKUP_PASSPHRASE_FILE  (default: $HOME/.oscar-backup-pass)
#   OSCAR_BACKUP_DIR              (default: $HOME/oscar-backups)
#   OSCAR_BACKUP_KEEP             (default: 6)
#   OSCAR_BACKUP_USER            run the backup as this user (default: current)
set -euo pipefail

FREQ="${1:-status}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKUP_SH="$SCRIPT_DIR/oscar-backup.sh"
RUN_USER="${OSCAR_BACKUP_USER:-$(id -un)}"
PASS_FILE="${OSCAR_BACKUP_PASSPHRASE_FILE:-$HOME/.oscar-backup-pass}"
OUT_DIR="${OSCAR_BACKUP_DIR:-$HOME/oscar-backups}"
KEEP="${OSCAR_BACKUP_KEEP:-6}"
# The two folders exist as settings for the tests.
INSTALL_DIR="${OSCAR_BACKUP_INSTALL_DIR:-/usr/local/lib/oscar-backup}"
SYSTEMD_DIR="${OSCAR_SYSTEMD_DIR:-/etc/systemd/system}"
INSTALLED_SH="$INSTALL_DIR/oscar-backup.sh"
UNIT="$SYSTEMD_DIR/oscar-backup.service"
TIMER="$SYSTEMD_DIR/oscar-backup.timer"

if [ "$(id -u)" -ne 0 ]; then SUDO=sudo; else SUDO=""; fi

# The Admin Dashboard's status (#572): the frequency, retention and next run.
record_status(){
  OSCAR_BACKUP_DIR="$OUT_DIR" OSCAR_BACKUP_KEEP="$KEEP" "$SCRIPT_DIR/oscar-backup-status.sh" schedule \
    || echo "note: the Admin Dashboard status was not written (set OSCAR_DATA_DIR if the container is down)"
}

case "$FREQ" in
  daily)   CAL="*-*-* 02:30:00" ;;
  weekly)  CAL="Mon *-*-* 02:30:00" ;;
  monthly) CAL="*-*-01 02:30:00" ;;
  on-demand|off|none)
    $SUDO systemctl disable --now oscar-backup.timer >/dev/null 2>&1 || true
    $SUDO rm -f "$UNIT" "$TIMER" "$INSTALLED_SH" "$INSTALL_DIR/oscar-backup-status.sh"
    $SUDO rmdir "$INSTALL_DIR" 2>/dev/null || true
    $SUDO systemctl daemon-reload
    echo "on-demand: timer and installed copies removed."
    record_status
    echo "run a backup by hand:  OSCAR_BACKUP_PASSPHRASE_FILE=$PASS_FILE $BACKUP_SH"
    exit 0 ;;
  status)
    systemctl list-timers oscar-backup.timer --all --no-pager 2>/dev/null || echo "no timer installed (on-demand)"
    # What the timer runs, and whether the checkout has moved on since.
    if [ -f "$UNIT" ]; then
      RUNS=$(sed -n 's/^ExecStart=//p' "$UNIT" | head -n 1)
      echo "the timer runs: ${RUNS:-nothing named}"
      if [ "$RUNS" != "$INSTALLED_SH" ]; then
        echo "NOTE: that is not the installed copy ($INSTALLED_SH): run this script again with the frequency wanted."
      else
        for f in oscar-backup.sh oscar-backup-status.sh; do
          cmp -s "$SCRIPT_DIR/$f" "$INSTALL_DIR/$f" || echo "NOTE: $SCRIPT_DIR/$f differs from the installed $INSTALL_DIR/$f: read it, then run this script again."
        done
      fi
    fi
    exit 0 ;;
  *) echo "usage: $(basename "$0") <daily|weekly|monthly|on-demand|status>" >&2; exit 2 ;;
esac

[ -f "$BACKUP_SH" ] || { echo "backup script not found: $BACKUP_SH" >&2; exit 1; }
[ -f "$SCRIPT_DIR/oscar-backup-status.sh" ] || { echo "status script not found: $SCRIPT_DIR/oscar-backup-status.sh" >&2; exit 1; }

# The copies the timer runs: root's, outside the checkout.
$SUDO install -d -m 0755 -o root -g root "$INSTALL_DIR"
$SUDO install -m 0755 -o root -g root "$BACKUP_SH" "$INSTALLED_SH"
$SUDO install -m 0755 -o root -g root "$SCRIPT_DIR/oscar-backup-status.sh" "$INSTALL_DIR/oscar-backup-status.sh"

$SUDO tee "$UNIT" >/dev/null <<EOF
[Unit]
Description=OSCAR DR backup
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
User=$RUN_USER
Environment=OSCAR_BACKUP_PASSPHRASE_FILE=$PASS_FILE
Environment=OSCAR_BACKUP_DIR=$OUT_DIR
Environment=OSCAR_BACKUP_KEEP=$KEEP
ExecStart=$INSTALLED_SH
EOF

$SUDO tee "$TIMER" >/dev/null <<EOF
[Unit]
Description=OSCAR DR backup ($FREQ)

[Timer]
OnCalendar=$CAL
Persistent=true

[Install]
WantedBy=timers.target
EOF

$SUDO systemctl daemon-reload
$SUDO systemctl enable --now oscar-backup.timer
record_status
echo "installed: oscar-backup.timer ($FREQ, OnCalendar='$CAL'), runs $INSTALLED_SH as $RUN_USER"
echo "passphrase: $PASS_FILE | archives: $OUT_DIR | keep: $KEEP"
echo "NOTE: ensure $PASS_FILE exists (chmod 600) and $RUN_USER can reach Docker."
systemctl list-timers oscar-backup.timer --all --no-pager 2>/dev/null || true
