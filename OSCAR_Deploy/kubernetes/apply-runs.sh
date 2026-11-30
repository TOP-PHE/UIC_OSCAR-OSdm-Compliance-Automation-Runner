#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0
#
# Applies the runs' namespace (OSCAR_Deploy/kubernetes/runs) with the nodes'
# own addresses added to what a run pod may not reach (#1502).
#
#   apply-runs.sh
#
# A run pod may reach public addresses: the providers tested. A node whose
# address is public is one of them, and a node answers on ports no run has a
# use for (the Kubernetes API, the kubelet). NetworkPolicy has no word for
# "the nodes", so their addresses are listed: each node's InternalIP and
# ExternalIP, read from the cluster. Private addresses are refused by the
# policy already; listing one changes nothing.
#
# The script writes overlays/site-runs/kustomization.yaml (git leaves that
# folder alone), which is `runs` plus one exception per address, and applies
# it. Run it wherever the guides said `kubectl apply -k …/runs`, and again
# after a node is added or changes its address: the file is made again each
# time. Applying `runs` alone afterwards would take the exceptions away.
#
# NODE_ADDRESSES="203.0.113.7 2001:db8::7" adds addresses the cluster does not
# know of (a second address of a machine). Needs bash and kubectl (or oc:
# KUBECTL=oc), with the rights `kubectl apply -k …/runs` needs and the right
# to read the nodes.
set -euo pipefail

KUBECTL=${KUBECTL:-kubectl}
here=$(cd "$(dirname "$0")" && pwd)
site="$here/overlays/site-runs"

# The addresses: the cluster's, then those given.
internal=$("$KUBECTL" get nodes -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address}')
external=$("$KUBECTL" get nodes -o jsonpath='{.items[*].status.addresses[?(@.type=="ExternalIP")].address}')
addresses=$(printf '%s\n' "$internal" "$external" "${NODE_ADDRESSES:-}" | tr -s ' \t' '\n' | sed '/^$/d' | sort -u)
if [ -z "$addresses" ]; then
  echo "No node address read from the cluster: nothing applied." >&2
  exit 1
fi

# One exception per address. The paths name the rule "the providers, on
# public addresses only" of runs/network-policy.yaml: its IPv4 block, then its
# IPv6 block (kubernetes-manifests.test.js holds them to that file).
ipv4='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
ipv6='^[0-9a-fA-F:]*:[0-9a-fA-F:]*:[0-9a-fA-F:]*$'
exceptions=""
while IFS= read -r address; do
  if [[ $address =~ $ipv4 ]]; then
    block=0
    range="$address/32"
  elif [[ $address =~ $ipv6 ]]; then
    block=1
    range="$address/128"
  else
    echo "Not an IP address: $address" >&2
    exit 2
  fi
  exceptions="$exceptions
      - op: add
        path: /spec/egress/2/to/$block/ipBlock/except/-
        value: \"$range\""
done <<< "$addresses"

mkdir -p "$site"
cat > "$site/kustomization.yaml" <<EOF
# Written by OSCAR_Deploy/kubernetes/apply-runs.sh: do not edit, run it again.
# The runs' namespace, and the nodes' own addresses closed to the run pods.
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../../runs
patches:
  - target:
      kind: NetworkPolicy
      name: oscar-run
    patch: |-$exceptions
EOF

# Kubernetes makes the default service account of a new namespace itself, a
# moment after the namespace. An apply that makes the namespace can meet it
# ("serviceaccounts \"default\" already exists") and end in an error with
# everything else applied (#1505). A second apply finds the account and sets
# it; an apply that fails twice fails for another reason.
if ! "$KUBECTL" apply -k "$site"; then
  echo "── Applying once more: a new namespace's default service account can be met while Kubernetes makes it." >&2
  "$KUBECTL" apply -k "$site"
fi
echo "── Closed to the run pods, besides private addresses: $(printf '%s' "$addresses" | tr '\n' ' ')"
