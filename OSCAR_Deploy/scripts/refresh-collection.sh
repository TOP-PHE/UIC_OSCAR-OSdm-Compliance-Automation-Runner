#!/usr/bin/env bash
# Copyright [2026] [International Union of Railways (UIC)]
#
#    Licensed under the Apache License, Version 2.0 (the "License");
#    you may not use this file except in compliance with the License.
#    You may obtain a copy of the License at
#        http://www.apache.org/licenses/LICENSE-2.0

# refresh-collection.sh — Moves the monorepo on the VPS to the release the
# caller names and, when the promotion sends one, starts the server image it
# built.
#
# Invoked exclusively by the refresh-collection.yml and promote-release.yml
# CI workflows over SSH. The matching authorized_keys entry on the VPS pins
# the deploy key to this script via command="...", so a leaked key cannot get
# a shell or run any other command.
#
# Installed once, by hand, OUTSIDE the checkout, as
# /usr/local/sbin/oscar-refresh-collection (see auto-deploy-setup.md, step 4,
# and "OSCAR - Server Hardening.md"), and that copy is the key's command. The
# script pulls the checkout it lives in: run from the checkout, a merge to
# main would change what the deploy key runs, as the `ubuntu` user, who has
# sudo. Re-copy it by hand only after reading it; when the checkout's version
# differs from the installed one, the script says so in its log.
#
# What the caller sends is data, never a command. sshd puts it in
# SSH_ORIGINAL_COMMAND; run by hand, it is the arguments. Accepted: one
# release tag (release-YYYY.NNN), with or without this script's installed
# path before it, and with or without one image digest after it (sha256: and
# 64 hex digits). Anything else is refused before anything moves; so is a
# request that names no release.
#
# Behaviour:
#   - Fast-forwards the local clone to the release named, and to no other
#     (#1510): the tag must exist, be on origin/main, and not be behind the
#     checkout. Never to main's head, and never to "the newest tag": the
#     collection runs inside the server's container, so what reaches it is
#     the release that was approved, whatever other tags the repository
#     holds. A later release tag on main is said in the log, not followed.
#   - With a digest (sent by promote-release.yml, behind the "production"
#     environment): pulls ghcr.io/top-phe/oscar-server@<digest>, writes it as
#     OSCAR_IMAGE_DIGEST in OSCAR_Deploy/.env, which docker-compose.yml
#     requires, and creates the server again from the compose files that made
#     the running one. Production runs that digest: no tag that a registry
#     can move decides what runs.
#   - Waits for the server to be healthy on that image, and fails when it is
#     not (the workflow then goes red).
#   - Then removes the images of that repository that earlier releases left,
#     but the one in service before this one (#1652): by their digests, never
#     an image of another repository, never a prune. What it cannot remove is
#     a NOTE in the log; the deploy is done by then and stays done.
#   - Logs to syslog so you can audit deploys with `journalctl -t oscar-deploy`.

set -euo pipefail

# OSCAR_REPO and the two timings exist for the tests. sshd passes no such
# variable to a key's command (no AcceptEnv for them, no PermitUserEnvironment).
REPO="${OSCAR_REPO:-/opt/OSCAR}"
HEALTH_WAIT_SECONDS="${OSCAR_HEALTH_WAIT_SECONDS:-300}"
HEALTH_POLL_SECONDS="${OSCAR_HEALTH_POLL_SECONDS:-5}"
INSTALLED=/usr/local/sbin/oscar-refresh-collection
IMAGE=ghcr.io/top-phe/oscar-server
DEPLOY_DIR="$REPO/OSCAR_Deploy"
ENV_FILE="$DEPLOY_DIR/.env"
LOG_TAG=oscar-deploy
CHECKOUT_COPY="$DEPLOY_DIR/scripts/refresh-collection.sh"
# Resolved before the `cd` below: $0 may be a relative path.
SELF=$(readlink -f "$0")

log() { logger -t "$LOG_TAG" -- "$1"; printf '%s\n' "$1"; }

# Says, after the pull, whether the installed copy is still the checkout's.
note_installed_copy() {
  if [ "$SELF" = "$(readlink -f "$CHECKOUT_COPY" || true)" ]; then
    log "NOTE: running from the checkout; install the copy outside it (auto-deploy-setup.md, step 4)."
  elif ! cmp -s "$SELF" "$CHECKOUT_COPY"; then
    log "NOTE: $CHECKOUT_COPY differs from the installed $SELF; read it, then copy it by hand."
  fi
}

# ── What is asked ───────────────────────────────────────────────────────────
# One release tag, and after it the digest of its image when one was built.
REQUEST="${*:-${SSH_ORIGINAL_COMMAND:-}}"
TAG=""
DIGEST=""
if [[ "$REQUEST" =~ ^($INSTALLED[[:space:]]+)?(release-[0-9]{4}\.[0-9]{1,6})([[:space:]]+(sha256:[0-9a-f]{64}))?$ ]]; then
  TAG="${BASH_REMATCH[2]}"
  DIGEST="${BASH_REMATCH[4]}"
else
  # The request is not repeated: it is the caller's text.
  log "FAIL: the request does not name a release (release-YYYY.NNN, then an image digest or nothing; ${#REQUEST} characters): refused, nothing moved."
  exit 2
fi

trap note_installed_copy EXIT

# ── The checkout ────────────────────────────────────────────────────────────
cd "$REPO"

# Refuse to run if there are local edits — we never overwrite manual changes
# silently. If you genuinely need to reset, do it interactively.
if ! git diff --quiet || ! git diff --cached --quiet; then
  log "FAIL: local working tree is dirty in $REPO — refusing to pull."
  exit 1
fi

BEFORE=$(git rev-parse HEAD)
# A failed fetch is said, not silent (its output is kept for that: a tag that moved
# on the remote is refused, "would clobber existing tag").
if ! FETCH_OUT=$(git fetch --tags origin main 2>&1); then
  log "FAIL: git fetch failed — nothing deployed: $(printf '%s' "$FETCH_OUT" | tr '\n' ' ' | cut -c1-400)"
  exit 1
fi
# The release named, and no other: it exists, main holds it, and the checkout
# is not past it already.
if ! TARGET=$(git rev-parse --quiet --verify "refs/tags/$TAG^{commit}"); then
  log "FAIL: no tag $TAG after the fetch — nothing deployed."
  exit 1
fi
if ! git merge-base --is-ancestor "$TARGET" origin/main; then
  log "FAIL: $TAG is not on origin/main — nothing deployed."
  exit 1
fi
if [ "$TARGET" != "$BEFORE" ] && git merge-base --is-ancestor "$TARGET" "$BEFORE"; then
  HELD=$(git describe --tags --match 'release-*' --abbrev=0 2>/dev/null || true)
  log "FAIL: the checkout is past $TAG already (${HELD:-$BEFORE}): a move back is made by hand — nothing deployed."
  exit 1
fi
git merge --ff-only --quiet "$TARGET"
AFTER=$(git rev-parse HEAD)
# Said, not followed: a later release tag on main that this request does not name.
NEWEST=$(git tag --list 'release-*' --merged origin/main --sort=-v:refname | grep -E '^release-[0-9]{4}\.[0-9]+$' | head -n 1 || true)
if [ -n "$NEWEST" ] && [ "$NEWEST" != "$TAG" ]; then
  log "NOTE: origin/main holds another release tag above this one ($NEWEST); the checkout follows the request ($TAG)."
fi

if [ "$BEFORE" = "$AFTER" ]; then
  log "no-op: already at $AFTER ($TAG)"
else
  # The list is read to its end: sed, not head. Under pipefail, a reader that
  # stops at 20 names makes git's SIGPIPE the pipeline's status when git has
  # more to write, and the script would stop there (141), its image not started.
  CHANGED_FILES=$(git diff --name-only "$BEFORE" "$AFTER" | sed -n '1,20p' | tr '\n' ',' | sed 's/,$//')
  log "moved $BEFORE → $AFTER ($TAG; changed: $CHANGED_FILES)"
fi

if [ -z "$DIGEST" ]; then
  exit 0
fi

# ── The image ───────────────────────────────────────────────────────────────
# Docker and the .env file as this user when it may use both, else through
# sudo without a password; with neither, the log says so.
USE_SUDO=0
if docker info >/dev/null 2>&1 && [ -r "$ENV_FILE" ] && [ -w "$ENV_FILE" ]; then
  USE_SUDO=0
elif sudo -n true 2>/dev/null; then
  USE_SUDO=1
else
  log "FAIL: this user can use neither docker and $ENV_FILE nor sudo without a password: image $DIGEST not deployed."
  exit 1
fi
as_needed() { if [ "$USE_SUDO" = 1 ]; then sudo -n "$@"; else "$@"; fi; }

if ! as_needed test -f "$ENV_FILE"; then
  log "FAIL: no $ENV_FILE: image $DIGEST not deployed."
  exit 1
fi

# The compose files and project that made the running server: created again
# from the base file alone, it would lose what an overlay adds (the
# monitoring stack's volume, for one). installation-guide.md reads them the
# same way.
label() { as_needed docker inspect oscar --format "{{ index .Config.Labels \"$1\" }}" 2>/dev/null || true; }
FILES=$(label com.docker.compose.project.config_files)
PROJECT=$(label com.docker.compose.project)
if [ -z "$FILES" ] || [ -z "$PROJECT" ] || [ "$FILES" = "<no value>" ] || [ "$PROJECT" = "<no value>" ]; then
  log "FAIL: no running oscar container made by docker compose to take the compose files from: image $DIGEST not deployed (start it by hand, auto-deploy-setup.md)."
  exit 1
fi
COMPOSE_ARGS=(-p "$PROJECT")
IFS=, read -r -a FILE_LIST <<< "$FILES"
for f in "${FILE_LIST[@]}"; do
  if ! as_needed test -f "$f"; then
    log "FAIL: compose file $f, named by the running oscar container, is not there: image $DIGEST not deployed."
    exit 1
  fi
  COMPOSE_ARGS+=(-f "$f")
done
SERVICES=(oscar)
# The runner agent, when the isolated profile runs one, takes the same image.
if as_needed docker inspect oscar-runner >/dev/null 2>&1; then
  SERVICES+=(oscar-runner)
fi

PREVIOUS=$(as_needed grep -E '^OSCAR_IMAGE_DIGEST=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)
# The image the server runs before this deploy, as its container names it:
# what .env names, unless .env was changed by hand since.
WAS_RUNNING=$(as_needed docker inspect oscar --format '{{.Config.Image}}' 2>/dev/null || true)

# OSCAR_IMAGE_DIGEST=<digest> in .env: the line replaced, else added on a
# line of its own. Only a checked digest ever reaches it.
set_digest() {
  if as_needed grep -qE '^OSCAR_IMAGE_DIGEST=' "$ENV_FILE"; then
    as_needed sed -i "s|^OSCAR_IMAGE_DIGEST=.*|OSCAR_IMAGE_DIGEST=$1|" "$ENV_FILE"
  else
    if [ -n "$(as_needed tail -c 1 "$ENV_FILE")" ]; then
      printf '\n' | as_needed tee -a "$ENV_FILE" >/dev/null
    fi
    printf 'OSCAR_IMAGE_DIGEST=%s\n' "$1" | as_needed tee -a "$ENV_FILE" >/dev/null
  fi
}

if ! as_needed docker pull --quiet "$IMAGE@$DIGEST" >/dev/null; then
  log "FAIL: docker pull $IMAGE@$DIGEST failed: nothing changed."
  exit 1
fi
WANT_ID=$(as_needed docker image inspect --format '{{.Id}}' "$IMAGE@$DIGEST")

set_digest "$DIGEST"
if ! (cd "$DEPLOY_DIR" && as_needed docker compose "${COMPOSE_ARGS[@]}" up -d --no-deps "${SERVICES[@]}"); then
  if [ -n "$PREVIOUS" ]; then
    set_digest "$PREVIOUS"
    log "FAIL: docker compose up failed for $DIGEST; .env names the previous image again ($PREVIOUS). Check the containers by hand."
  else
    log "FAIL: docker compose up failed for $DIGEST. Check the containers by hand."
  fi
  exit 1
fi
log "starting ${SERVICES[*]} on $IMAGE@$DIGEST (before: ${PREVIOUS:-none})"

# ── The images of earlier releases ──────────────────────────────────────────
# Every deploy pulls its image by digest and nothing else on the machine
# removes one: about 800 MB a release, until the disk is full (#1652). Called
# once the server is healthy on the new image, and only then.
#
# Kept: the image in service, and the one in service before it (the digest
# .env named and the one the container was made from), for a way back without
# a download (auto-deploy-setup.md, "Rolling back production"). When the
# image in service did not change (a promotion run again), the one before it
# is not known, and nothing is removed.
#
# Removed: the other digests of this repository, each by its own reference,
# `docker image rm <repository>@<digest>`. That names one reference of this
# repository and nothing else, so an image of another repository is never
# touched, and without --force docker refuses an image a container uses.
# Never a prune: it would take the monitoring stack's images too.
#
# The list is docker's, of every repository, read here for this one's lines:
#   --digests  one line per digest (without it, an image pulled by digest
#              is one line that names none);
#   --all      a Docker CLI may leave an image without a tag out of its list
#              (the CLI's current source does; 29.0 did not yet), and an
#              image pulled by digest has none.
# Nothing is removed unless that list holds the image just started: a list
# that does not show it is not one to remove from.
#
# The caller ignores this function's status: nothing in it fails a deploy.
remove_earlier_images() {
  local listed repo digest before removed=0 kept=0 failed=0 first_failed=""
  # The digests to keep, and whether the image in service before is known.
  local keep=" $DIGEST " known=0
  before="${WAS_RUNNING#"$IMAGE@"}"
  if [ "$before" = "$WAS_RUNNING" ]; then
    before=""
  fi
  for digest in "$PREVIOUS" "$before"; do
    if [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] && [ "$digest" != "$DIGEST" ]; then
      keep+="$digest "
      known=1
    fi
  done

  if ! listed=$(as_needed docker image ls --all --digests --format '{{.Repository}} {{.Digest}}' 2>/dev/null); then
    log "NOTE: docker did not list its images: none of $IMAGE removed."
    return 0
  fi
  # This repository's digests, each once.
  local -a ours=()
  local seen=" "
  while read -r repo digest _; do
    if [ "$repo" = "$IMAGE" ] && [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] && [[ "$seen" != *" $digest "* ]]; then
      ours+=("$digest")
      seen+="$digest "
    fi
  done <<< "$listed"
  if [[ "$seen" != *" $DIGEST "* ]]; then
    log "NOTE: docker's list of images does not show $IMAGE@$DIGEST: none of $IMAGE removed."
    return 0
  fi
  if [ "$known" = 0 ]; then
    log "images of $IMAGE: 0 removed, ${#ours[@]} kept (the image in service did not change, or .env named none: the one before it is not known)"
    return 0
  fi

  for digest in "${ours[@]}"; do
    if [[ "$keep" == *" $digest "* ]]; then
      kept=$((kept + 1))
    elif as_needed docker image rm "$IMAGE@$digest" >/dev/null 2>&1 </dev/null; then
      removed=$((removed + 1))
    else
      failed=$((failed + 1))
      first_failed="${first_failed:-$digest}"
    fi
  done
  log "images of $IMAGE: $removed removed, $((kept + failed)) kept"
  if [ "$failed" -gt 0 ]; then
    log "NOTE: docker did not remove $failed of the images of earlier releases (a container uses them, or it refused; the first: $IMAGE@$first_failed). They are among those kept; the deploy is not affected."
  fi
  return 0
}

# Healthy, on the image just pulled, within the wait.
WAITED=0
RUNNING_ID=""
STATE=""
while :; do
  RUNNING_ID=$(as_needed docker inspect --format '{{.Image}}' oscar 2>/dev/null || true)
  STATE=$(as_needed docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no health check{{end}}' oscar 2>/dev/null || true)
  if [ "$RUNNING_ID" = "$WANT_ID" ] && [ "$STATE" = "healthy" ]; then
    log "deployed $IMAGE@$DIGEST: oscar is healthy (after ${WAITED} s)"
    # After that line, which the promotion reads, and whatever it does: 0.
    remove_earlier_images || true
    exit 0
  fi
  if [ "$WAITED" -ge "$HEALTH_WAIT_SECONDS" ]; then
    break
  fi
  sleep "$HEALTH_POLL_SECONDS"
  # A poll of 0 s (the tests) still ends.
  WAITED=$((WAITED + (HEALTH_POLL_SECONDS > 0 ? HEALTH_POLL_SECONDS : 1)))
done
if [ "$RUNNING_ID" != "$WANT_ID" ]; then
  log "FAIL: after ${HEALTH_WAIT_SECONDS} s, oscar does not run $IMAGE@$DIGEST."
else
  log "FAIL: oscar runs $IMAGE@$DIGEST but is not healthy after ${HEALTH_WAIT_SECONDS} s (${STATE:-no state})."
fi
exit 1
