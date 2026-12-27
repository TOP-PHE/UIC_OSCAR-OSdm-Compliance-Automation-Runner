#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# From a pod made as a run pod is (namespace oscar-runs, its label and
# service account, no token, restricted), says whether <host>:<port> answers:
# prints "open", "closed" or "changing". Used by ci-kubernetes.yml to check
# the run pods' network policy (run isolation option 4, #1130), and by the
# k3s guide on a machine (#1502).
#
#   OSCAR_Deploy/kubernetes/ci/probe-run-network.sh <pod name> <host> <port>
#
# The pod runs probe-run-network.js, the file beside this one, which says
# how it answers. It tries for PROBE_SECONDS (10 by default), every half
# second, and the answer is what the tries of the second half of that time
# say: "open" when every one connected, "closed" when none did, "changing"
# when they did not agree. A pod's traffic follows the policy only once the
# node has taken the pod's address into its rules, a moment after the pod
# starts, and a try made in that moment says nothing of the policy (#1308:
# a try at 17:18:30.3, the rule at 17:18:30.9). The tries are printed on the
# error output, each with its time in milliseconds from the pod's start: a
# job's log keeps what the pod saw.
#
# A pod that did not run, or that ended without one of the three answers,
# says nothing: the script fails then, since "closed" would be read as a
# policy that holds.
set -euo pipefail
name=$1
host=$2
port=$3
# PROBE_IMAGE names the image on a machine that is not the CI's: the run image
# OSCAR uses there (the dispatcher's RUN_IMAGE), which the node already has.
image=${PROBE_IMAGE:-local/oscar-run:ci}
pull=Never
if [ -n "${PROBE_IMAGE:-}" ]; then pull=IfNotPresent; fi
seconds=${PROBE_SECONDS:-10}
case "$seconds" in ''|*[!0-9]*) echo "PROBE_SECONDS is not a whole number" >&2; exit 2 ;; esac

here=$(cd "$(dirname "$0")" && pwd)
script=$(cat "$here/probe-run-network.js")
overrides=$(jq -n --arg n "$name" --arg s "$script" --arg i "$image" --arg pull "$pull" \
  --arg host "$host" --arg port "$port" --arg seconds "$seconds" '{
  spec: {
    restartPolicy: "Never",
    serviceAccountName: "oscar-run",
    automountServiceAccountToken: false,
    securityContext: { runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } },
    containers: [{
      name: $n,
      image: $i,
      imagePullPolicy: $pull,
      command: ["node", "-e", $s, "probe", $host, $port, $seconds],
      securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
      resources: { requests: { cpu: "50m", memory: "64Mi" }, limits: { cpu: "200m", memory: "128Mi" } }
    }]
  }
}')
kubectl -n oscar-runs run "$name" --image="$image" --restart=Never \
  --labels=app.kubernetes.io/name=oscar-run --overrides="$overrides" > /dev/null
phase=""
for _ in $(seq 1 90); do
  phase=$(kubectl -n oscar-runs get pod "$name" -o jsonpath='{.status.phase}')
  case "$phase" in Succeeded|Failed) break ;; esac
  sleep 1
done
# What the pod's Node ended with, and what it wrote, before the pod is removed.
code=""
log=""
case "$phase" in
  Succeeded|Failed)
    code=$(kubectl -n oscar-runs get pod "$name" -o jsonpath='{.status.containerStatuses[0].state.terminated.exitCode}' || true)
    log=$(kubectl -n oscar-runs logs "$name" 2> /dev/null || true)
    ;;
esac
kubectl -n oscar-runs delete pod "$name" --wait=false > /dev/null
case "$phase" in
  Succeeded|Failed) ;;
  *) echo "The probe pod did not run (phase: ${phase:-none}): nothing is known of $host:$port." >&2; exit 1 ;;
esac
case "$code" in
  0) answer=open ;;
  10) answer=closed ;;
  11) answer=changing ;;
  *) echo "The probe pod ended without an answer (exit ${code:-none}): nothing is known of $host:$port." >&2; exit 1 ;;
esac
# What the pod saw, for whoever reads the answer: on the error output.
tries=$(sed -n 's/^tries: //p' <<< "$log")
if [ -n "$tries" ]; then
  echo "$name, each try with its time in ms from the pod's start: $tries" >&2
else
  echo "$name: the pod's tries could not be read; its answer stands." >&2
fi
echo "$answer"
