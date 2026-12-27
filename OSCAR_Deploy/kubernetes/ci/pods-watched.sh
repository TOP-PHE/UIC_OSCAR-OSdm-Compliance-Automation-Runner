#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# CI only (#1727, .github/workflows/ci-kubernetes.yml). The dispatcher follows
# its pods by one watch. Where the watch does not work it lists them instead,
# and a run ends all the same: so a scenario that passed in a run pod says
# nothing of the watch. This script reads what the dispatcher says itself.
# When it leaves the watch, 30 s after its last pod, it writes one line:
#
#   [run-dispatcher] the pods were followed for 95 s (lists: 2, watches: 2, changes received: 14)
#
# The script asks the API server whether the dispatcher may watch pods, waits
# for the line that follows the last pod started, then holds every such line
# to a watch that works: one was opened, it sent changes, and the lists are
# the ones that open a watch (one a minute), not one a second. A log that
# says the watch was refused, failed or stopped is refused too. Needs kubectl.
#
#   pods-watched.sh          on the cluster kubectl reaches
#   pods-watched.sh check    the checks of the lines alone, on a log given on stdin
#
#   OSCAR_NAMESPACE   optional, the namespace of deploy/oscar-dispatcher (oscar by default)
#   RUNS_NAMESPACE    optional, the runs' namespace (oscar-runs by default)
#   WAIT_TRIES        optional, how many times the log is read (30 by default)
#   WAIT_PAUSE        optional, the seconds between two reads (3 by default)
set -euo pipefail
OSCAR_NAMESPACE=${OSCAR_NAMESPACE:-oscar}
RUNS_NAMESPACE=${RUNS_NAMESPACE:-oscar-runs}
WAIT_TRIES=${WAIT_TRIES:-30}
WAIT_PAUSE=${WAIT_PAUSE:-3}

fail() { echo "FAIL: $*" >&2; exit 1; }
step() { echo "── $*"; }

asked='the pods were followed for'
shape='followed for ([0-9]+) s \(lists: ([0-9]+), watches: ([0-9]+), changes received: ([0-9]+)\)$'

# check LOG: every line of what the dispatcher asked, held to a watch that works.
check() {
  local log=$1 said lines line seconds lists watches changes
  said=$(grep -E 'the pods cannot be watched|watching the pods (failed|stopped)' <<< "$log" || true)
  [ -z "$said" ] || fail "the dispatcher says its watch did not hold: $said"
  lines=$(grep -F "$asked" <<< "$log" || true)
  [ -n "$lines" ] || fail "the dispatcher's log has no line of what it asked"
  while IFS= read -r line; do
    [[ $line =~ $shape ]] || fail "a line this script cannot read: $line"
    seconds=${BASH_REMATCH[1]} lists=${BASH_REMATCH[2]} watches=${BASH_REMATCH[3]} changes=${BASH_REMATCH[4]}
    [ "$watches" -ge 1 ] || fail "no watch was opened: $line"
    [ "$changes" -ge 1 ] || fail "the watch sent no change of a pod: $line"
    # A watch lasts a minute and a list opens it: twice that, and two more
    # for a short time, is far from the list a second each run made before.
    [ "$lists" -le $((seconds / 30 + 2)) ] || fail "more lists than the watches of that time need: $line"
  done <<< "$lines"
  echo "$lines"
}

if [ "${1:-}" = check ]; then
  check "$(cat)"
  exit 0
fi

step "the dispatcher may watch the pods of $RUNS_NAMESPACE"
can=$(kubectl auth can-i watch pods -n "$RUNS_NAMESPACE" --as="system:serviceaccount:$OSCAR_NAMESPACE:oscar-dispatcher" 2> /dev/null || true)
[ "$can" = yes ] || fail "the dispatcher may not watch pods in $RUNS_NAMESPACE (kubectl auth can-i: ${can:-no answer})"

step "what the dispatcher asked of the API server, said once its last pod has been gone 30 s"
log='' last=''
for _ in $(seq 1 "$WAIT_TRIES"); do
  log=$(kubectl -n "$OSCAR_NAMESPACE" logs deploy/oscar-dispatcher)
  last=$(grep -E "started oscar-|$asked" <<< "$log" | tail -n 1 || true)
  case "$last" in *"$asked"*) break ;; esac
  sleep "$WAIT_PAUSE"
done
grep -qF 'started oscar-' <<< "$log" || fail "the dispatcher started no pod: nothing to read"
case "$last" in
  *"$asked"*) ;;
  *) fail "no line of what the dispatcher asked after the last pod it started: $last" ;;
esac
check "$log"
echo "OK: the dispatcher followed its pods by the watch"
