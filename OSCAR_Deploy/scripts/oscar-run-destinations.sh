#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# oscar-run-destinations.sh - on a Docker host, where does the runs'
# container connect to (#1685)?
#
# The runs are started in a container of their own (<server>-runner), on a
# network of its own. This script has the kernel's packet filter (nftables)
# note each destination a connection is opened to from that network: the
# address, the protocol, the port, and when it was last seen. Never a packet,
# never what a connection carries. It compares them with what OSCAR knows:
# the OSDM endpoints and the token addresses the companies registered, and
# OSCAR itself, which the server writes in data/run-destinations.txt as host
# names and ports, nothing else.
#
# It notes, it blocks nothing: its rules have no verdict, in a table of their
# own that no other tool reads. TCP and UDP, IPv4.
#
# Two kinds of destination are expected: a host name and port OSCAR knows
# (TCP), and port 53 of a resolver of this host (the names a run looks up are
# asked from the container's network). Anything else is NOT KNOWN.
#
#   install    the noting, the timer that keeps it, this script's copy in
#              /usr/local/sbin; then a proof that it notes (selftest)
#   remove     all of it
#   refresh    what the timer runs every 15 minutes: the rules are those of
#              the runs' network as it is now (what was noted is kept), and
#              the names OSCAR knows are resolved and remembered for three
#              days
#   check      one line for the daily host check: <state> <code> <count>
#   show       the destinations noted in the last two days, each with the
#              name it is known by, or NOT KNOWN
#   selftest   one connection from the runs' container to 192.0.2.1 port 9
#              (an address reserved for documents, that answers nobody),
#              which must then be among the destinations noted
#   forget <address> <tcp|udp> <port>
#              takes one destination out of what is noted, once it was
#              looked into
#
# IPv4 only. A runs' network with IPv6 is said so by `check`. The kernel
# keeps what is noted in memory: a restart of the machine starts it again
# (the timer puts the rules back two minutes after the start).
#
# Settings (environment):
#   OSCAR_CONTAINER   the server's container (default: oscar); the runs'
#                     container is <that name>-runner
#   OSCAR_DATA_DIR    host path of data/ (default: read from the container)
#
# Exit status: 0 done (for `check`: a line was printed, whatever it says),
# 1 it could not be done, 2 a setting or an argument it refuses.
set -uo pipefail

# The words of the commands read below are the C locale's.
export LC_ALL=C

CMD="${1:-}"
CONT="${OSCAR_CONTAINER:-oscar}"
TABLE=oscar_run_destinations
NAME=oscar-run-destinations
# How long a destination stays noted after its last connection.
WINDOW=2d
WINDOW_S=172800
# How long an address a known name resolved to is remembered.
REMEMBER_S=259200
# The file OSCAR writes is refreshed every few minutes: older than this, it is not read.
KNOWN_MAX_AGE_S=86400
# OSCAR counts the runs of the last day: "runs were made and nothing was noted"
# is said only once the rules have been in place that long.
RUNS_COUNTED_S=86400
MAX_KNOWN=2000
TEST_ADDRESS=192.0.2.1
TEST_PORT=9
# The folders exist as settings for the tests.
SBIN="${OSCAR_RUN_DESTINATIONS_SBIN:-/usr/local/sbin}"
UNITS="${OSCAR_RUN_DESTINATIONS_UNITS:-/etc/systemd/system}"
STATE="${OSCAR_RUN_DESTINATIONS_STATE:-/var/lib/$NAME}"
# Where this host's resolvers are written.
RESOLV_FILES="${OSCAR_RUN_DESTINATIONS_RESOLV:-/run/systemd/resolve/resolv.conf /etc/resolv.conf}"

say() { echo "$NAME: $1"; }
fail() { echo "$NAME: $1" >&2; exit 1; }
refuse() { echo "$NAME: $1: refused" >&2; exit 2; }
usage() { echo "usage: $(basename "$0") install|remove|refresh|check|show|selftest|forget <address> <tcp|udp> <port>" >&2; exit 2; }

[[ "$CONT" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$ ]] || refuse "OSCAR_CONTAINER is not a container name"
RUNNER="${CONT}-runner"
case "$CMD" in install|remove|refresh|check|show|selftest|forget) ;; *) usage ;; esac

IPV4='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
SUBNET='^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$'
HOSTNAME_RE='^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'
PORT_RE='^[0-9]{1,5}$'

need_root() { [ "$(id -u)" = 0 ] || fail "$CMD needs root: run it with sudo"; }
have() { command -v "$1" > /dev/null 2>&1; }

# ── Where things are ────────────────────────────────────────────────
data_dir() {
  local dir="${OSCAR_DATA_DIR:-}"
  if [ -z "$dir" ]; then
    dir=$(docker inspect "$CONT" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' 2>/dev/null || true)
  fi
  [ -n "$dir" ] && [ -d "$dir" ] && printf '%s' "$dir"
}

# The runs' network: "<name> <ipv6: true|false> <subnet>", or nothing when it
# cannot be told (no runs' container, several networks, no IPv4 subnet).
runs_network() {
  local names name v6 subnets subnet
  names=$(docker inspect "$RUNNER" --format '{{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{end}}' 2>/dev/null) || return 1
  set -- $names
  [ "$#" -eq 1 ] || return 1
  name="$1"
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$ ]] || return 1
  v6=$(docker network inspect "$name" --format '{{.EnableIPv6}}' 2>/dev/null) || return 1
  subnets=$(docker network inspect "$name" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null) || return 1
  for subnet in $subnets; do
    if [[ "$subnet" =~ $SUBNET ]]; then printf '%s %s %s\n' "$name" "$v6" "$subnet"; return 0; fi
  done
  return 1
}

table_there() { nft list table inet "$TABLE" > /dev/null 2>&1; }
installed() { [ -e "$UNITS/$NAME.timer" ] || [ -e "$STATE/subnet" ]; }

# ── The rules ───────────────────────────────────────────────────────
# From the runs' network to anywhere else: forwarded (the internet, another
# network of this host) or to this host itself. A destination is an element
# of a set, which the kernel drops $WINDOW after its last connection. The
# table and its sets are declared, never deleted: declared again as they are,
# they keep their elements, and only the chains' rules are written again.
rules_for() {
  local subnet="$1" chain proto
  cat <<EOF
table inet $TABLE {
	set seen_tcp {
		type ipv4_addr . inet_service
		size 8192
		flags dynamic,timeout
		timeout $WINDOW
	}
	set seen_udp {
		type ipv4_addr . inet_service
		size 8192
		flags dynamic,timeout
		timeout $WINDOW
	}
	chain forward {
		type filter hook forward priority -10; policy accept;
	}
	chain input {
		type filter hook input priority -10; policy accept;
	}
}
flush chain inet $TABLE forward
flush chain inet $TABLE input
EOF
  for chain in forward input; do
    for proto in tcp udp; do
      echo "add rule inet $TABLE $chain meta l4proto $proto ip saddr $subnet ip daddr != $subnet ct state new update @seen_$proto { ip daddr . $proto dport }"
    done
  done
}

# The rules are there for this subnet: nothing is done when they already are,
# so what was noted is kept. When the table was not there (a first
# installation, a restart of the machine), the kernel notes from now: the
# instant is kept in $STATE/since.
apply_rules() {
  local subnet="$1" file fresh=1
  if table_there; then fresh=0; fi
  if [ "$fresh" = 0 ] && [ "$(cat "$STATE/subnet" 2>/dev/null)" = "$subnet" ]; then return 0; fi
  mkdir -p "$STATE" && chmod 700 "$STATE" || return 1
  file=$(mktemp "$STATE/.rules.XXXXXX") || return 1
  rules_for "$subnet" > "$file"
  if ! nft -c -f "$file" > /dev/null 2>&1; then rm -f "$file"; return 1; fi
  if ! nft -f "$file" > /dev/null 2>&1; then rm -f "$file"; return 1; fi
  rm -f "$file"
  printf '%s\n' "$subnet" > "$STATE/subnet"
  if [ "$fresh" = 1 ] || [ ! -s "$STATE/since" ]; then date -u +%s > "$STATE/since"; fi
}

# For how many seconds the kernel has been noting: 0 when it cannot be told.
noting_for() {
  local since
  since=$(cat "$STATE/since" 2>/dev/null)
  if [[ "$since" =~ ^[0-9]{1,12}$ ]]; then echo $(( $(date -u +%s) - since )); else echo 0; fi
}

# ── What OSCAR knows ────────────────────────────────────────────────
# data/run-destinations.txt, written by the server: "written <instant>",
# "runs_last_day <n>", then "host <name> <port>" lines. Prints
# "<runs_last_day>" on a first line, then "<name> <port>" lines. Fails when
# the file is not there, is not the server's, or is old.
known_names() {
  local dir file written="" runs="" word a b now age count=0 out=""
  dir=$(data_dir) || return 1
  file="$dir/run-destinations.txt"
  [ -f "$file" ] && [ -r "$file" ] || return 1
  while read -r word a b _; do
    case "$word" in
      written) written="$a" ;;
      runs_last_day) runs="$a" ;;
      host)
        if [[ "$a" =~ $HOSTNAME_RE ]] && [[ "$b" =~ $PORT_RE ]] && [ "$count" -lt "$MAX_KNOWN" ]; then
          out="$out$a $b"$'\n'; count=$((count + 1))
        fi ;;
    esac
  done < "$file"
  [[ "$written" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || return 1
  [[ "$runs" =~ ^[0-9]{1,9}$ ]] || return 1
  now=$(date -u +%s)
  age=$(( now - $(date -u -d "$written" +%s 2>/dev/null || echo 0) ))
  [ "$age" -le "$KNOWN_MAX_AGE_S" ] || return 1
  printf '%s\n%s' "$runs" "$out"
}

# The addresses of a name, IPv4, one a line. An address is its own.
addresses_of() {
  if [[ "$1" =~ $IPV4 ]]; then printf '%s\n' "$1"; return 0; fi
  getent ahostsv4 "$1" 2>/dev/null | awk '{ print $1 }' | grep -E "$IPV4" | sort -u
}

# Resolves the known names and remembers what they resolved to:
# "<epoch> <address> <port> <name>" lines, kept $REMEMBER_S.
remember_known() {
  local names now tmp name port address
  names=$(known_names) || return 1
  now=$(date -u +%s)
  mkdir -p "$STATE" && chmod 700 "$STATE" || return 1
  tmp=$(mktemp "$STATE/.resolved.XXXXXX") || return 1
  {
    printf '%s\n' "$names" | tail -n +2 | while read -r name port; do
      [ -n "$name" ] || continue
      addresses_of "$name" | while read -r address; do printf '%s %s %s %s\n' "$now" "$address" "$port" "$name"; done
    done
    if [ -f "$STATE/resolved" ]; then
      awk -v now="$now" -v keep="$REMEMBER_S" '$1 ~ /^[0-9]+$/ && now - $1 <= keep' "$STATE/resolved"
    fi
  } | sort -k2,4 -k1,1nr | awk '!seen[$2 " " $3 " " $4]++' > "$tmp"
  mv -f "$tmp" "$STATE/resolved"
}

# The resolvers a container's names are asked of: those of this host's own
# resolv.conf files, and of the runs' container's dns setting. Docker asks
# them from the container's network, so they are among what is noted.
resolvers() {
  local f
  {
    for f in $RESOLV_FILES; do
      if [ -r "$f" ]; then awk '$1 == "nameserver" { print $2 }' "$f"; fi
    done
    docker inspect "$RUNNER" --format '{{range .HostConfig.Dns}}{{.}} {{end}}' 2>/dev/null | tr ' ' '\n'
  } | { grep -E "$IPV4" || true; } | sort -u
}

# ── What was noted ──────────────────────────────────────────────────
# One set, read as JSON: "<address> <proto> <port> <seconds left>" lines. An
# element that is not read as an IPv4 address and a port fails the reading:
# a destination is never passed over, and nothing but an address and a
# number goes on from here.
read_set() {
  local proto="$1" json
  json=$(nft -n -j list set inet "$TABLE" "seen_$proto" 2>/dev/null) || return 1
  printf '%s' "$json" | python3 -c '
import json, re, sys
proto = sys.argv[1]
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(3)
found = None
for item in data.get("nftables", []) if isinstance(data, dict) else []:
    if isinstance(item, dict) and isinstance(item.get("set"), dict):
        found = item["set"]
if found is None:
    sys.exit(3)
for elem in found.get("elem") or []:
    left = ""
    if isinstance(elem, dict) and isinstance(elem.get("elem"), dict):
        left = elem["elem"].get("expires", "")
        elem = elem["elem"].get("val")
    parts = elem.get("concat") if isinstance(elem, dict) else None
    if not (isinstance(parts, list) and len(parts) == 2 and isinstance(parts[0], str) and isinstance(parts[1], int) and not isinstance(parts[1], bool)):
        sys.exit(4)
    if not re.fullmatch(r"[0-9]{1,3}(\.[0-9]{1,3}){3}", parts[0]) or not 0 <= parts[1] <= 65535:
        sys.exit(4)
    print(parts[0], proto, parts[1], left if isinstance(left, int) and not isinstance(left, bool) else "-")
' "$proto"
}

# Every destination noted, with what it is known by ("-" when by nothing):
# "<address> <proto> <port> <seconds left> <name>". A name OSCAR knows is
# known for TCP; port 53 of one of this host's resolvers is "(resolver)".
noted() {
  local tcp udp dns
  tcp=$(read_set tcp) || return 1
  udp=$(read_set udp) || return 1
  dns=$(resolvers | tr '\n' ' ')
  printf '%s\n%s\n' "$tcp" "$udp" | { grep -E "^[0-9.]+ (tcp|udp) [0-9]+ " || true; } | awk -v resolved="$STATE/resolved" -v dns="$dns" '
    BEGIN {
      while ((getline line < resolved) > 0) { split(line, f, " "); if (!((f[2] " " f[3]) in name)) name[f[2] " " f[3]] = f[4] }
      n = split(dns, d, " "); for (i = 1; i <= n; i++) resolver[d[i]] = 1
    }
    {
      known = "-"
      if ($2 == "tcp" && (($1 " " $3) in name)) known = name[$1 " " $3]
      else if ($3 == 53 && ($1 in resolver)) known = "(resolver)"
      print $1, $2, $3, $4, known
    }'
}

# ── check: one line for the daily host check ────────────────────────
check() {
  local net v6 subnet names runs list total unknown
  if ! installed; then echo "skipped not_installed 0"; return 0; fi
  # The packet filter answers root only.
  if [ "$(id -u)" != 0 ] || ! have nft || ! have python3; then echo "unknown destinations_not_read 0"; return 0; fi
  if ! net=$(runs_network); then echo "unknown network_not_read 0"; return 0; fi
  read -r _ v6 subnet <<< "$net"
  if [ "$v6" = true ]; then echo "unknown ipv6_not_noted 0"; return 0; fi
  if ! table_there || [ "$(cat "$STATE/subnet" 2>/dev/null)" != "$subnet" ]; then echo "unknown network_changed 0"; return 0; fi
  if ! names=$(known_names); then echo "unknown known_not_read 0"; return 0; fi
  runs=$(printf '%s\n' "$names" | head -n 1)
  if ! list=$(noted); then echo "unknown destinations_not_read 0"; return 0; fi
  # The proof of the noting (selftest) is not a destination of a run.
  list=$(printf '%s\n' "$list" | grep -v "^$TEST_ADDRESS tcp $TEST_PORT " || true)
  total=$(printf '%s\n' "$list" | grep -c . || true)
  # Runs of the last day and nothing noted: the rules do not see them, unless
  # they were put in place during that day (those runs may be from before).
  if [ "$runs" -gt 0 ] && [ "$total" -eq 0 ] && [ "$(noting_for)" -ge "$RUNS_COUNTED_S" ]; then echo "unknown nothing_noted 0"; return 0; fi
  unknown=$(printf '%s\n' "$list" | awk '$5 == "-"' | grep -c . || true)
  if [ "$unknown" -gt 0 ]; then echo "differs unknown_destination $unknown"; else echo "ok - 0"; fi
}

# ── show ─────────────────────────────────────────────────────────────
show() {
  local list seen
  need_root
  installed || fail "the noting is not installed on this host (sudo $0 install)"
  list=$(noted) || fail "the destinations noted could not be read (nft, python3)"
  printf '%-16s %-5s %-6s %-14s %s\n' ADDRESS PROTO PORT "LAST SEEN" "KNOWN AS"
  printf '%s\n' "$list" | grep . | sort -t. -k1,1n -k2,2n -k3,3n -k4,4n | while read -r address proto port left name; do
    if [[ "$left" =~ ^[0-9]+$ ]]; then seen="$(( (WINDOW_S - left) / 60 )) min ago"; else seen="?"; fi
    if [ "$name" = "-" ]; then name="NOT KNOWN"; fi
    printf '%-16s %-5s %-6s %-14s %s\n' "$address" "$proto" "$port" "$seen" "$name"
  done
  echo "(a destination stays listed $WINDOW after its last connection; KNOWN AS is the name OSCAR registered, for TCP, or this host's resolver)"
}

# ── selftest ─────────────────────────────────────────────────────────
selftest() {
  need_root
  table_there || fail "the rules are not there (sudo $0 refresh)"
  docker exec "$RUNNER" node -e "const s = require('node:net').connect({ host: '$TEST_ADDRESS', port: $TEST_PORT }); s.on('error', () => {}); setTimeout(() => s.destroy(), 1500);" > /dev/null 2>&1 \
    || fail "the runs' container ($RUNNER) could not be asked to open a connection"
  sleep 1
  if read_set tcp | grep -q "^$TEST_ADDRESS tcp $TEST_PORT "; then
    nft delete element inet "$TABLE" seen_tcp "{ $TEST_ADDRESS . $TEST_PORT }" > /dev/null 2>&1 || true
    say "noting works: a connection from $RUNNER to $TEST_ADDRESS port $TEST_PORT was noted (and taken out again)"
  else
    fail "a connection from $RUNNER to $TEST_ADDRESS port $TEST_PORT was NOT noted: the rules do not see the runs' network on this host. Nothing is checked until this is understood; 'sudo $0 remove' takes the noting out."
  fi
}

# ── refresh ──────────────────────────────────────────────────────────
refresh_rules() {
  local net subnet
  net=$(runs_network) || fail "the runs' network could not be read (is $RUNNER there?)"
  read -r _ _ subnet <<< "$net"
  apply_rules "$subnet" || fail "the rules could not be put in place (nft refused them)"
}
NAMES_NOT_READ="the names OSCAR knows could not be read (data/run-destinations.txt: the server writes it from 1.11.669, where the runs have a container of their own)"
refresh() {
  need_root
  refresh_rules
  remember_known || fail "$NAMES_NOT_READ"
}

# ── install / remove ─────────────────────────────────────────────────
install_all() {
  local tool
  need_root
  for tool in nft docker python3 getent systemctl; do have "$tool" || fail "$tool is needed and is not on this host"; done
  runs_network > /dev/null || fail "there is no runs' container ($RUNNER) on one network of its own: this host starts its runs in the server's container, and there is nothing to note apart"
  # Run from its own installed copy, there is nothing to copy.
  if ! cmp -s "$0" "$SBIN/$NAME"; then install -m 755 "$0" "$SBIN/$NAME" || fail "the copy in $SBIN could not be written"; fi
  cat > "$UNITS/$NAME.service" <<EOF
[Unit]
Description=OSCAR: the destinations of the runs' container are noted, the known names resolved (#1685)
After=docker.service

[Service]
Type=oneshot
ExecStart=$SBIN/$NAME refresh
EOF
  cat > "$UNITS/$NAME.timer" <<EOF
[Unit]
Description=OSCAR: every 15 minutes, the noting of the runs' destinations is kept (#1685)

[Timer]
OnBootSec=2min
OnUnitActiveSec=15min

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload || fail "systemd could not read the new units"
  systemctl enable --now "$NAME.timer" > /dev/null 2>&1 || fail "the timer could not be started"
  refresh_rules
  say "installed: $SBIN/$NAME, kept every 15 minutes by $NAME.timer"
  say "what is noted:  sudo $SBIN/$NAME show   (and the line 'destinations' of the daily host check)"
  # The proof first: without it nothing below means anything.
  selftest
  remember_known || say "NOTE: $NAMES_NOT_READ. The timer tries again every 15 minutes; until then the daily check says the list could not be read."
}

remove_all() {
  need_root
  systemctl disable --now "$NAME.timer" > /dev/null 2>&1 || true
  rm -f "$UNITS/$NAME.timer" "$UNITS/$NAME.service"
  systemctl daemon-reload > /dev/null 2>&1 || true
  if have nft && table_there; then nft delete table inet "$TABLE" > /dev/null 2>&1 || fail "the rules could not be removed"; fi
  rm -rf "$STATE"
  rm -f "$SBIN/$NAME"
  say "removed: the rules, the timer, what was remembered, and $SBIN/$NAME"
}

forget() {
  local address="${2:-}" proto="${3:-}" port="${4:-}"
  need_root
  [[ "$address" =~ $IPV4 ]] || refuse "forget: not an IPv4 address"
  case "$proto" in tcp|udp) ;; *) refuse "forget: the protocol is tcp or udp" ;; esac
  [[ "$port" =~ $PORT_RE ]] || refuse "forget: not a port"
  nft delete element inet "$TABLE" "seen_$proto" "{ $address . $port }" > /dev/null 2>&1 || fail "$address $proto $port is not among the destinations noted"
  say "forgotten: $address $proto $port (it is noted again at its next connection)"
}

case "$CMD" in
  install) install_all ;;
  remove) remove_all ;;
  refresh) refresh ;;
  check) check ;;
  show) show ;;
  selftest) selftest ;;
  forget) forget "$@" ;;
esac
