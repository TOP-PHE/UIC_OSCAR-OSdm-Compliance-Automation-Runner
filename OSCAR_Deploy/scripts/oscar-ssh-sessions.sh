#!/usr/bin/env bash
# Copyright [2027] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# oscar-ssh-sessions.sh - on a Docker host, which sessions were opened over
# SSH (#1818)?
#
# Every minute a timer reads, in this host's journal, the lines sshd itself
# writes when it accepts a session: the account, how it signed in, the key by
# its fingerprint, the address it came from, and when. The sessions a person
# opened are written in data/ssh-sessions.json, each for six hours from the
# pass that read it. The server reads that file: a gauge, a rule, and
# Alertmanager sends one e-mail a session.
#
# Nothing is placed where a session is opened: no file of sshd or of PAM is
# read for writing, no program is started by a login. A session opens the same
# whether this script is installed, stopped or broken.
#
# A session of a promotion is told apart by its key: the account's
# authorized-keys file gives that key one command, the installed deploy
# script, closes forwarding, and holds nothing that widens the session. The
# file is read whole, and has not changed since the session was opened: a
# key's line says what a session may do when the session opens, not later.
# Such a session is listed by `show` and counted by the daily host check; it
# sends no e-mail. A key that is not read that way is a person's.
#
#   install    this script's copy in /usr/local/sbin, the timer, a first pass
#   remove     all of it, and the file the server reads
#   pass       what the timer runs every minute
#   check [<epoch>]
#              one line for the daily host check:
#              <state> <code> <sessions of a person> <sessions of a promotion>
#              counted since <epoch> (default: the last day)
#   show       the sessions of the last 30 days, each with its kind
#
# Settings (environment; the timer reads /etc/default/oscar-host-check, the
# host's own settings, which this script never writes):
#   OSCAR_CONTAINER   the server's container (default: oscar)
#   OSCAR_DATA_DIR    host path of data/ (default: read from the container)
#
# Exit status: 0 done (for `check`: a line was printed, whatever it says),
# 1 it could not be done, 2 a setting or an argument it refuses.
set -uo pipefail
# No word of a file read below is ever a pattern of file names.
set -f

# The words of the commands read below are the C locale's; every time is UTC.
export LC_ALL=C
export TZ=UTC

CMD="${1:-}"
CONT="${OSCAR_CONTAINER:-oscar}"
NAME=oscar-ssh-sessions
RESULT=ssh-sessions.json
# The command a promotion's key is held to (OSCAR - Server Hardening, 3.6).
DEPLOY_COMMAND=/usr/local/sbin/oscar-refresh-collection
# How long a person's session stays in the file the server reads, from the
# pass that read it: long enough for a server that was stopped meanwhile.
TOLD_S=21600
MAX_TOLD=50
# How long a session stays in this host's own list.
KEPT_S=2592000
MAX_KEPT=2000
# A pass with no place of the journal to start from reads this far back.
FIRST_PASS=-15min
# A pass reads this many accepted sessions at most, the latest.
MAX_A_PASS=200
# An authorized-keys file is read this far, and the files of an account this
# many lines in all: one that holds more is not read whole, and no key of
# that account is then read as a promotion's.
MAX_KEYS_BYTES=262144
MAX_KEYS_LINES=500
# `check`: with no pass for this long, the reading is not in service.
LATE_S=600
# How long a pass waits for its turn: the timer's leaves at once, the first
# pass of an installation waits for the one the timer has just started.
TURN_WAIT_S=0
# The folders exist as settings for the tests.
SBIN="${OSCAR_SSH_SESSIONS_SBIN:-/usr/local/sbin}"
UNITS="${OSCAR_SSH_SESSIONS_UNITS:-/etc/systemd/system}"
STATE="${OSCAR_SSH_SESSIONS_STATE:-/var/lib/$NAME}"
SETTINGS=/etc/default/oscar-host-check

say() { echo "$NAME: $1"; }
fail() { echo "$NAME: $1" >&2; exit 1; }
refuse() { echo "$NAME: $1: refused" >&2; exit 2; }
usage() { echo "usage: $(basename "$0") install|remove|pass|check [<epoch>]|show" >&2; exit 2; }

[[ "$CONT" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$ ]] || refuse "OSCAR_CONTAINER is not a container name"
case "$CMD" in install|remove|pass|check|show) ;; *) usage ;; esac

need_root() { [ "$(id -u)" = 0 ] || fail "$CMD needs root: run it with sudo"; }
have() { command -v "$1" > /dev/null 2>&1; }

# ── What a value may be ─────────────────────────────────────────────
# Nothing but these goes on from a line of the journal or of a file: a value
# that is not one is written "unread", and the session is told all the same.
ACCOUNT_RE='^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$'
METHOD_RE='^[a-z][a-z/-]{0,39}$'
IPV4_RE='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
IPV6_RE='^[0-9A-Fa-f.]{0,39}:[0-9A-Fa-f:.]{1,44}(%[A-Za-z0-9_.-]{1,15})?$'
PORT_RE='^[0-9]{1,5}$'
EPOCH_RE='^[0-9]{9,11}$'
KEY_FORM_RE='^[A-Z0-9-]{2,40}$'
FINGERPRINT_RE='^SHA256:[A-Za-z0-9+/]{43}$'
KEY_NAME_RE='^[A-Za-z0-9][A-Za-z0-9@._+-]{0,63}$'
KEY_TYPE_RE='^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)$'
# A key as an authorized-keys file holds it. Its length is counted apart: a
# large count in an expression is slow to read, at every line of every file.
BLOB_RE='^[A-Za-z0-9+/]+={0,2}$'
MAX_BLOB=12000
# A line of the journal as `journalctl -o short-unix` prints it, that sshd
# wrote for a session it accepted; then what that line says.
ACCEPTED_RE='^([0-9]{9,11})\.[0-9]{1,9} [^ ]+ sshd(-session)?\[[0-9]{1,10}\]: Accepted (.*)$'
# The opening of such a line, for grep: the lines of a pass are counted once
# they are read as sshd's own, so that no other line takes the place of one.
ACCEPTED_LINE='^[0-9]{9,11}\.[0-9]{1,9} [^ ]+ sshd(-session)?\[[0-9]{1,10}\]: Accepted '
SAID_RE='^([^ ]{1,40}) for ([^ ]{1,64}) from ([^ ]{1,64}) port ([0-9]{1,5}) ssh2(: ([^ ]{1,40}) ([^ ]{1,60})( .*)?)?$'

# ── Where things are ────────────────────────────────────────────────
data_dir() {
  local dir="${OSCAR_DATA_DIR:-}"
  if [ -z "$dir" ]; then
    dir=$(docker inspect "$CONT" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' 2>/dev/null || true)
  fi
  [ -n "$dir" ] && [ -d "$dir" ] && printf '%s' "$dir"
}

installed() { [ -e "$UNITS/$NAME.timer" ]; }
iso() { printf '%(%Y-%m-%dT%H:%M:%SZ)T' "$1"; }

# How the last pass ended, for `check`: a word and the instant.
ended() { printf '%s %s\n' "$1" "$(date -u +%s)" > "$STATE/last" 2>/dev/null || true; }

# ── The key of a session ────────────────────────────────────────────
# What a pass has worked out is kept for the rest of that pass: the
# fingerprint of a key, and whose a key of an account is.
declare -A PRINT_OF=()
declare -A KIND_OF=()

# The fingerprint sshd writes for a key, in F_PRINT: SHA-256 of the key as
# the file holds it, in base64 without its padding.
fingerprint_of() {
  local blob="$1" hex
  F_PRINT="${PRINT_OF["$blob"]:-}"
  [ -z "$F_PRINT" ] || return 0
  hex=$(printf '%s' "$blob" | base64 -d 2>/dev/null | sha256sum | cut -c1-64) || return 1
  [[ "$hex" =~ ^[0-9a-f]{64}$ ]] || return 1
  # shellcheck disable=SC2059
  F_PRINT="SHA256:$(printf "$(sed 's/../\\x&/g' <<< "$hex")" | base64 | tr -d '=\n')"
  PRINT_OF["$blob"]="$F_PRINT"
}

# A line of an authorized-keys file, read as sshd reads it: a line that opens
# with a key type has no options; else its options end at the first blank
# outside a quoted text. Sets L_OPTIONS, L_BLOB and L_COMMENT; fails on a line
# that holds no key.
key_line() {
  local text="$1" first i=0 n ch quoted=0 form
  L_OPTIONS=""; L_BLOB=""; L_COMMENT=""
  text="${text#"${text%%[![:space:]]*}"}"
  case "$text" in ''|'#'*) return 1 ;; esac
  first="${text%%[[:space:]]*}"
  if ! [[ "$first" =~ $KEY_TYPE_RE ]]; then
    n=${#text}
    while [ "$i" -lt "$n" ]; do
      ch="${text:i:1}"
      if [ "$ch" = '\' ] && [ "${text:i+1:1}" = '"' ]; then i=$((i + 2)); continue; fi
      if [ "$ch" = '"' ]; then quoted=$((1 - quoted)); fi
      if [ "$quoted" = 0 ] && { [ "$ch" = ' ' ] || [ "$ch" = $'\t' ]; }; then break; fi
      i=$((i + 1))
    done
    L_OPTIONS="${text:0:i}"
    text="${text:i}"
    text="${text#"${text%%[![:space:]]*}"}"
  fi
  read -r form L_BLOB L_COMMENT _ <<< "$text"
  [[ "$form" =~ $KEY_TYPE_RE ]] && [ "${#L_BLOB}" -ge 16 ] && [ "${#L_BLOB}" -le "$MAX_BLOB" ] && [[ "$L_BLOB" =~ $BLOB_RE ]]
}

# Whether the options of a line hold a key to the deploy command: that
# command, once, forwarding closed (`restrict` or `no-port-forwarding`: a
# session that forwards a port runs no command), and beside them only options
# that narrow a session. They are cut at the commas outside a quoted text; an
# option's name is read without regard to case, as sshd reads it.
deploy_options() {
  local options="$1" i n ch quoted=0 one="" commands=0 closed=0
  n=${#options}
  [ "$n" -gt 0 ] || return 1
  for ((i = 0; i <= n; i++)); do
    ch="${options:i:1}"
    if [ "$i" -lt "$n" ] && [ "$ch" = '\' ] && [ "${options:i+1:1}" = '"' ]; then one="$one$ch\""; i=$((i + 1)); continue; fi
    if [ "$ch" = '"' ]; then quoted=$((1 - quoted)); fi
    if [ "$i" -lt "$n" ] && { [ "$quoted" = 1 ] || [ "$ch" != , ]; }; then one="$one$ch"; continue; fi
    case "${one,,}" in
      command=*)
        [ "${one#*=}" = "\"$DEPLOY_COMMAND\"" ] || return 1
        commands=$((commands + 1)) ;;
      restrict|no-port-forwarding) closed=1 ;;
      no-agent-forwarding|no-pty|no-user-rc|no-x11-forwarding) ;;
      from=\"*\"|expiry-time=\"*\") ;;
      *) return 1 ;;
    esac
    one=""
  done
  [ "$quoted" = 0 ] && [ "$commands" = 1 ] && [ "$closed" = 1 ]
}

# The authorized-keys files of an account, one a line: where sshd says it
# reads them for that account (%h the account's folder, %u its name), else
# its default. sshd is asked for the account, so that a setting it has for
# some accounts only is followed.
keys_files() {
  local account="$1" home p patterns
  home=$(getent passwd "$account" 2>/dev/null | cut -d: -f6)
  [ -n "$home" ] && [ -d "$home" ] || return 1
  patterns=$(sshd -T -C "user=$account" 2>/dev/null | sed -n 's/^authorizedkeysfile[[:space:]]\{1,\}//p' | head -n 1)
  [ -n "$patterns" ] || patterns=".ssh/authorized_keys .ssh/authorized_keys2"
  for p in $patterns; do
    p="${p//%%/$'\001'}"; p="${p//%h/$home}"; p="${p//%u/$account}"; p="${p//$'\001'/%}"
    case "$p" in /*) ;; *) p="$home/$p" ;; esac
    printf '%s\n' "$p"
  done
}

# The key a session of that account was opened with: K_KIND is "promotion"
# when every line that holds the key gives it the deploy command alone and
# the account's files were read whole, else "person"; K_NAME is the comment
# of the first such line, or "-". K_SETTLED is the instant the files read
# were last changed, as the file system says it: session_of takes the key as
# a promotion's only for a session opened after it. A file is opened once:
# what is read and what is asked of the file system are of the same file,
# and the file system is asked once the file is read.
key_of() {
  local account="$1" wanted="$2" files file text seen=0 held=0 deploy=0 whole=1 known said changed size
  K_KIND=person; K_NAME="-"; K_SETTLED=0
  known="${KIND_OF["$account $wanted"]:-}"
  if [ -n "$known" ]; then read -r K_KIND K_SETTLED K_NAME <<< "$known"; return 0; fi
  files=$(keys_files "$account") || return 0
  while IFS= read -r file; do
    [ -f "$file" ] && [ -r "$file" ] || continue
    said=""
    {
      while IFS= read -r text || [ -n "$text" ]; do
        seen=$((seen + 1))
        if [ "$seen" -gt "$MAX_KEYS_LINES" ]; then whole=0; break; fi
        key_line "$text" || continue
        fingerprint_of "$L_BLOB" && [ "$F_PRINT" = "$wanted" ] || continue
        held=$((held + 1))
        if [ "$held" = 1 ] && [[ "$L_COMMENT" =~ $KEY_NAME_RE ]]; then K_NAME="$L_COMMENT"; fi
        if deploy_options "$L_OPTIONS"; then deploy=$((deploy + 1)); fi
      done < <(head -c "$MAX_KEYS_BYTES" <&8)
      said=$(stat -c '%Z %s' - <&8 2>/dev/null) || said=""
    } 8< "$file"
    read -r changed size _ <<< "$said"
    if [[ "$changed" =~ $EPOCH_RE ]] && [[ "$size" =~ ^[0-9]{1,15}$ ]] && [ "$size" -le "$MAX_KEYS_BYTES" ]; then
      if [ "$changed" -gt "$K_SETTLED" ]; then K_SETTLED="$changed"; fi
    else
      whole=0
    fi
  done <<< "$files"
  if [ "$held" -gt 0 ] && [ "$deploy" = "$held" ] && [ "$whole" = 1 ]; then K_KIND=promotion; fi
  KIND_OF["$account $wanted"]="$K_KIND $K_SETTLED $K_NAME"
}

# ── The journal ─────────────────────────────────────────────────────
# The lines sshd wrote since the last pass, in $1. sshd is told by what the
# journal itself notes of the writer (root, and the program's name), never by
# a word of the line. The place of the journal the pass stopped at is kept in
# $2, a copy: the pass moves it to $STATE once its result is written.
read_journal() {
  local out="$1" place="$2" from=()
  if [ ! -s "$place" ]; then from=(--since "$FIRST_PASS"); fi
  journalctl _UID=0 _COMM=sshd _COMM=sshd-session -o short-unix --no-pager --quiet \
    --cursor-file="$place" "${from[@]}" > "$out" 2>/dev/null && return 0
  # A place the journal no longer reads: once more, from a short while back.
  [ -s "$place" ] || return 1
  rm -f "$place"
  journalctl _UID=0 _COMM=sshd _COMM=sshd-session -o short-unix --no-pager --quiet \
    --cursor-file="$place" --since "$FIRST_PASS" > "$out" 2>/dev/null
}

# One accepted session, as a line of this host's list:
# <opened> <noted> <account> <method> <key form> <fingerprint> <from> <port> <kind> <key name>
session_of() {
  local opened="$1" said="$2" noted="$3" method=unread account=unread from=unread port=0 form="-" print="-"
  local m_method m_account m_from m_port m_form m_print
  K_KIND=person; K_NAME="-"
  if [[ "$said" =~ $SAID_RE ]]; then
    m_method="${BASH_REMATCH[1]}"; m_account="${BASH_REMATCH[2]}"; m_from="${BASH_REMATCH[3]}"
    m_port="${BASH_REMATCH[4]}"; m_form="${BASH_REMATCH[6]}"; m_print="${BASH_REMATCH[7]}"
    if [[ "$m_method" =~ $METHOD_RE ]]; then method="$m_method"; fi
    if [[ "$m_account" =~ $ACCOUNT_RE ]]; then account="$m_account"; fi
    if [[ "$m_from" =~ $IPV4_RE ]] || [[ "$m_from" =~ $IPV6_RE ]]; then from="$m_from"; fi
    port="$m_port"
    if [[ "$m_form" =~ $KEY_FORM_RE ]] && [[ "$m_print" =~ $FINGERPRINT_RE ]]; then form="$m_form"; print="$m_print"; fi
  fi
  if [ "$method" = publickey ] && [ "$print" != "-" ] && [ "$account" != unread ]; then
    key_of "$account" "$print"
    # What a key's line says counts for a session opened after the file was
    # last changed: a line changed since says nothing of that session.
    if [ "$K_KIND" = promotion ] && [ "$K_SETTLED" -ge "$opened" ]; then K_KIND=person; fi
  fi
  # A certificate is accepted for what signed it, not for a line of the key's
  # own: its session is never read as a promotion's.
  case "$form" in *-CERT) K_KIND=person ;; esac
  printf '%s %s %s %s %s %s %s %s %s %s\n' "$opened" "$noted" "$account" "$method" "$form" "$print" "$from" "$port" "$K_KIND" "$K_NAME"
}

# The lines of this host's list that are whole, from $1: nothing else is read
# back from it.
whole_lines() {
  local opened noted account method form print from port kind name rest
  [ -f "$1" ] || return 0
  while read -r opened noted account method form print from port kind name rest; do
    [ -z "$rest" ] && [[ "$opened" =~ $EPOCH_RE ]] && [[ "$noted" =~ $EPOCH_RE ]] || continue
    [[ "$account" =~ $ACCOUNT_RE ]] && [[ "$method" =~ $METHOD_RE ]] && [[ "$port" =~ $PORT_RE ]] || continue
    [[ "$from" =~ $IPV4_RE ]] || [[ "$from" =~ $IPV6_RE ]] || [ "$from" = unread ] || continue
    if [ "$print" != "-" ]; then [[ "$form" =~ $KEY_FORM_RE ]] && [[ "$print" =~ $FINGERPRINT_RE ]] || continue; fi
    case "$kind" in person|promotion) ;; *) continue ;; esac
    [ "$name" = "-" ] || [[ "$name" =~ $KEY_NAME_RE ]] || continue
    printf '%s %s %s %s %s %s %s %s %s %s\n' "$opened" "$noted" "$account" "$method" "$form" "$print" "$from" "$port" "$kind" "$name"
  done < "$1"
}

# ── pass ────────────────────────────────────────────────────────────
not_written() { ended result_not_written; fail "$1"; }
work_parent() { if [ -d /run ] && [ -w /run ]; then printf /run; else printf '%s' "${TMPDIR:-/tmp}"; fi; }

pass() {
  local dir now entry count=0 persons=0 promotions=0 sep="" opened noted account method form print from port kind name key
  need_root
  mkdir -p "$STATE" && chmod 700 "$STATE" || fail "$STATE could not be made"
  # One pass at a time: a second one leaves, and the next minute is its turn.
  exec 9> "$STATE/lock" || fail "$STATE could not be written"
  if [ "$TURN_WAIT_S" -gt 0 ]; then
    flock -w "$TURN_WAIT_S" 9 || fail "another pass did not end in $TURN_WAIT_S s"
  else
    flock -n 9 || exit 0
  fi
  dir=$(data_dir) || not_written "the server's data folder was not found (is the container $CONT there? else set OSCAR_DATA_DIR in $SETTINGS)"
  WORK=$(mktemp -d "$(work_parent)/$NAME.XXXXXX") || not_written "no folder to work in"
  trap 'rm -rf "$WORK"' EXIT
  now=$(date -u +%s)

  if [ -s "$STATE/cursor" ]; then cp "$STATE/cursor" "$WORK/cursor" || not_written "the place in the journal could not be copied"; fi
  if ! read_journal "$WORK/journal" "$WORK/cursor"; then
    ended journal_not_read
    fail "the journal could not be read (journalctl)"
  fi

  # The sessions of this pass, then the list kept, the earlier noting first
  # when a session is read twice.
  while IFS= read -r entry; do
    # Without the blanks a line may end with.
    entry="${entry%"${entry##*[![:space:]]}"}"
    [[ "$entry" =~ $ACCEPTED_RE ]] || continue
    session_of "${BASH_REMATCH[1]}" "${BASH_REMATCH[3]}" "$now"
  done < <(grep -E "$ACCEPTED_LINE" "$WORK/journal" | tail -n "$MAX_A_PASS") > "$WORK/new"
  { whole_lines "$STATE/sessions"; cat "$WORK/new"; } \
    | awk -v now="$now" -v kept="$KEPT_S" 'now - $1 <= kept && !seen[$1 " " $3 " " $7 " " $8]++' \
    | sort -s -n -k1,1 | tail -n "$MAX_KEPT" > "$WORK/sessions"

  # What the server reads: the sessions a person opened, for six hours from
  # the pass that read them.
  {
    printf '{\n  "format": 1,\n  "read_at": "%s",\n  "sessions": [' "$(iso "$now")"
    while read -r opened noted account method form print from port kind name; do
      key=""; if [ "$print" != "-" ]; then key="$form $print"; fi
      if [ "$name" = "-" ]; then name=""; fi
      printf '%s\n    { "opened_at": "%s", "account": "%s", "method": "%s", "key": "%s", "key_name": "%s", "from": "%s" }' \
        "$sep" "$(iso "$opened")" "$account" "$method" "$key" "$name" "$from"
      sep=","
    done < <(awk -v now="$now" -v told="$TOLD_S" '$9 == "person" && now - $2 <= told' "$WORK/sessions" | tail -n "$MAX_TOLD")
    printf '\n  ]\n}\n'
  } > "$WORK/result"
  chmod 644 "$WORK/result"

  # This host's list first: a result that is not written is made again from
  # it at the next pass. The place in the journal last: lines read twice are
  # one session, lines passed over would be none.
  mv -fT "$WORK/sessions" "$STATE/.sessions.$$" && mv -fT "$STATE/.sessions.$$" "$STATE/sessions" || not_written "this host's list could not be written"
  if ! mv -fT "$WORK/result" "$dir/.ssh-sessions.$$"; then not_written "the result could not be written in the data folder"; fi
  if ! mv -fT "$dir/.ssh-sessions.$$" "$dir/$RESULT"; then
    rm -f "$dir/.ssh-sessions.$$"
    not_written "the result could not be written in the data folder"
  fi
  if [ -s "$WORK/cursor" ]; then
    mv -fT "$WORK/cursor" "$STATE/.cursor.$$" && mv -fT "$STATE/.cursor.$$" "$STATE/cursor" || not_written "the place in the journal could not be kept"
  fi
  ended ok

  while read -r _ _ _ _ _ _ _ _ kind _; do
    count=$((count + 1))
    if [ "$kind" = promotion ]; then promotions=$((promotions + 1)); else persons=$((persons + 1)); fi
  done < "$WORK/new"
  if [ "$count" -gt 0 ]; then say "$count session(s) read in the journal: $persons of a person, $promotions of a promotion"; fi
  return 0
}

# ── check: one line for the daily host check ────────────────────────
check() {
  local since="${1:-}" now word at dir persons=0 promotions=0 opened kind level
  now=$(date -u +%s)
  if [ -n "$since" ]; then [[ "$since" =~ $EPOCH_RE ]] || refuse "check: not an instant"; else since=$((now - 86400)); fi
  if ! installed; then echo "differs telling_not_installed 0 0"; return 0; fi
  # This host's list is root's.
  if [ "$(id -u)" != 0 ]; then echo "unknown sessions_not_read 0 0"; return 0; fi
  if ! systemctl is-active --quiet "$NAME.timer" 2>/dev/null; then echo "differs timer_not_active 0 0"; return 0; fi
  # sshd writes the line of a session it accepts at its default level, INFO,
  # and at the levels that say more.
  level=$(sshd -T 2>/dev/null | sed -n 's/^loglevel[[:space:]]\{1,\}//p' | head -n 1)
  case "${level^^}" in
    INFO|VERBOSE|DEBUG|DEBUG1|DEBUG2|DEBUG3) ;;
    QUIET|FATAL|ERROR) echo "differs sshd_not_logging 0 0"; return 0 ;;
    *) echo "unknown sessions_not_read 0 0"; return 0 ;;
  esac
  word=""; at=""
  if [ -r "$STATE/last" ]; then read -r word at _ < "$STATE/last"; fi
  [[ "$at" =~ $EPOCH_RE ]] || { echo "unknown sessions_not_read 0 0"; return 0; }
  if [ $((now - at)) -gt "$LATE_S" ]; then echo "differs no_pass_lately 0 0"; return 0; fi
  case "$word" in
    ok) ;;
    journal_not_read) echo "unknown journal_not_read 0 0"; return 0 ;;
    result_not_written) echo "differs result_not_written 0 0"; return 0 ;;
    *) echo "unknown sessions_not_read 0 0"; return 0 ;;
  esac
  dir=$(data_dir) && [ -f "$dir/$RESULT" ] || { echo "differs result_not_written 0 0"; return 0; }
  while read -r opened _ _ _ _ _ _ _ kind _; do
    [ "$opened" -ge "$since" ] || continue
    if [ "$kind" = promotion ]; then promotions=$((promotions + 1)); else persons=$((persons + 1)); fi
  done < <(whole_lines "$STATE/sessions")
  echo "ok - $persons $promotions"
}

# ── show ────────────────────────────────────────────────────────────
show() {
  local opened noted account method form print from port kind name key
  need_root
  installed || fail "the reading of sessions is not installed on this host (sudo $0 install)"
  printf '%-20s %-16s %-10s %-40s %s\n' "OPENED (UTC)" ACCOUNT KIND FROM KEY
  while read -r opened noted account method form print from port kind name; do
    key="$method"
    if [ "$print" != "-" ]; then key="$form $print"; fi
    if [ "$name" != "-" ]; then key="$key ($name)"; fi
    printf '%-20s %-16s %-10s %-40s %s\n' "$(printf '%(%Y-%m-%d %H:%M:%S)T' "$opened")" "$account" "$kind" "$from" "$key"
  done < <(whole_lines "$STATE/sessions")
  echo "(a session is listed 30 days. KIND person: an e-mail was asked for it; promotion: its key holds the deploy command alone, no e-mail)"
}

# ── install / remove ────────────────────────────────────────────────
install_all() {
  local tool read_now
  need_root
  for tool in journalctl systemctl docker flock sshd getent sha256sum base64 stat head; do have "$tool" || fail "$tool is needed and is not on this host"; done
  data_dir > /dev/null || fail "the server's data folder was not found (is the container $CONT there? else set OSCAR_DATA_DIR in $SETTINGS)"
  # Run from its own installed copy, there is nothing to copy.
  if ! cmp -s "$0" "$SBIN/$NAME"; then install -m 755 "$0" "$SBIN/$NAME" || fail "the copy in $SBIN could not be written"; fi
  cat > "$UNITS/$NAME.service" <<EOF
[Unit]
Description=OSCAR: the sessions opened over SSH are read in the journal (#1818)

[Service]
Type=oneshot
ExecStart=$SBIN/$NAME pass
EnvironmentFile=-$SETTINGS
SyslogIdentifier=$NAME
# Its lines at "notice"; systemd's own "Starting/Finished" every minute, at
# "info", are left out of the journal.
SyslogLevel=notice
LogLevelMax=notice
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
TimeoutStartSec=60
EOF
  cat > "$UNITS/$NAME.timer" <<EOF
[Unit]
Description=OSCAR: every minute, the sessions opened over SSH are read (#1818)

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload || fail "systemd could not read the new units"
  systemctl enable --now "$NAME.timer" > /dev/null 2>&1 || fail "the timer could not be started"
  say "installed: $SBIN/$NAME, run every minute by $NAME.timer"
  # A first pass now: what it reads shows that this host's journal is read.
  ( TURN_WAIT_S=30; pass ) || fail "the first pass did not end well; nothing is told until it does"
  read_now=$(whole_lines "$STATE/sessions" | grep -c . || true)
  if [ "$read_now" -gt 0 ]; then
    say "this host's journal is read: $read_now session(s) listed (sudo $SBIN/$NAME show)"
  else
    say "NOTE: no session opened over SSH was found in the last minutes of this host's journal."
    say "      Open one, wait a minute, then look:  sudo $SBIN/$NAME show"
  fi
  say "an e-mail follows a person's session within a few minutes, where Alertmanager is installed"
}

remove_all() {
  local dir
  need_root
  systemctl disable --now "$NAME.timer" > /dev/null 2>&1 || true
  rm -f "$UNITS/$NAME.timer" "$UNITS/$NAME.service"
  systemctl daemon-reload > /dev/null 2>&1 || true
  if dir=$(data_dir); then rm -f "$dir/$RESULT"; fi
  rm -rf "$STATE"
  rm -f "$SBIN/$NAME"
  say "removed: the timer, this host's list, the file the server reads, and $SBIN/$NAME"
}

case "$CMD" in
  install) install_all ;;
  remove) remove_all ;;
  pass) pass ;;
  check) check "${2:-}" ;;
  show) show ;;
esac
