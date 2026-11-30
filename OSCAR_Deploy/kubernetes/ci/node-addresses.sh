#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# The nodes' own addresses are closed to the run pods (#1502), checked on the
# CI's k3s. The runner's own address is private, which the runs' policy
# refuses already, so the machine is given a public address for the check:
# 203.0.113.10, a documentation address, on its loopback interface.
#
#   OSCAR_Deploy/kubernetes/ci/node-addresses.sh
#
# 1. With the runs' namespace as `kubectl apply -k …/runs` leaves it, a pod
#    made as a run pod is gets an answer from that address on the Kubernetes
#    API's port: what apply-runs.sh is for. Were it closed already, "closed"
#    after the script would prove nothing, so the check fails then.
# 2. apply-runs.sh as the guide runs it (the addresses the cluster knows),
#    then with the address the cluster does not know.
# 3. From then on the address does not answer a run pod, on the API's port or
#    the kubelet's, and OSCAR's internal port still does.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
probe="$here/probe-run-network.sh"
apply="$here/../apply-runs.sh"
site="$here/../overlays/site-runs/kustomization.yaml"
STAND_IN=203.0.113.10
API_PORT=6443
KUBELET_PORT=10250

sudo ip addr add "$STAND_IN/32" dev lo
# The address is the machine's: the API answers there from the machine itself.
curl -sk -o /dev/null -m 5 -w "the API on $STAND_IN, from the machine: HTTP %{http_code}\n" "https://$STAND_IN:$API_PORT/version"

before=$("$probe" node-before "$STAND_IN" "$API_PORT")
echo "runs alone: port $API_PORT of the machine's public address is $before to a run pod"
test "$before" = open

# As the guide runs it: the addresses the cluster knows.
"$apply"
node_ip=$(kubectl get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}')
grep -q "value: \"$node_ip/32\"" "$site"

# With the address the cluster does not know.
NODE_ADDRESSES="$STAND_IN" "$apply"
grep -q "value: \"$node_ip/32\"" "$site"
grep -q "value: \"$STAND_IN/32\"" "$site"
kubectl -n oscar-runs get networkpolicy oscar-run -o jsonpath='{.spec.egress[2].to[0].ipBlock.except}' | grep -q "$STAND_IN/32"

# The node takes a changed policy into its rules a moment after it is applied:
# each port is tried up to three times, a pod of its own each time.
for port in "$API_PORT" "$KUBELET_PORT"; do
  result=open
  for attempt in 1 2 3; do
    result=$("$probe" "node-$port-$attempt" "$STAND_IN" "$port")
    if [ "$result" = closed ]; then break; fi
    sleep 5
  done
  echo "after apply-runs.sh: port $port of the machine's public address is $result to a run pod"
  test "$result" = closed
done

test "$("$probe" internal-after oscar-internal.oscar.svc.cluster.local 3003)" = open
echo "OSCAR's internal port still answers a run pod"
