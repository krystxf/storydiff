#!/usr/bin/env bash
# The "Screenshot & diff" step of action.yml: capture the Storybook of the checked-out commit (head)
# and of the pull request's base commit, then compare the two. Leaves the workspace on the head.
#
# The checkout of the base can swap the files of the action itself, so this has to run from a copy
# outside the workspace; action.yml makes it.
#
# Env: ACTION_PATH, BUILD_COMMAND, STATIC_DIR, THEMES, BASE_SHA (all required), and what capture.ts
# and diff.ts read.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# HEAD (the checked-out ref, typically the PR merge result)
eval "$BUILD_COMMAND"
node "$ACTION_PATH/packages/cli/src/capture.ts" --static "$STATIC_DIR" --out .storydiff/head --themes "$THEMES"

# BASE: flip the working tree to base, rebuild, restore. Reuses the workspace's
# node_modules so the consumer's build-command resolves normally (no bin gymnastics).

# A plain checkout carries local changes to tracked files over, so what an earlier step patched
# is in both builds. Git refuses it when a changed file differs between the two commits; then
# --force drops every local change, and the warning says so.
checkout() {
  git checkout -q --detach "$1" && return
  local files
  files="$(git diff --name-only HEAD | tr '\n' ' ')"
  git checkout -q --force --detach "$1"
  echo "::warning title=Storydiff dropped local changes::Git could not keep them when it checked out $1. From here on the job runs without the changes to: $files"
}

# The base is built in a process group of its own (set -m), so that all of it can be stopped.
# When it fails or the run is cancelled, the trap does that, then brings the head back for the
# steps that come after: a build that still runs could write into the head's files.
# GitHub sends SIGINT, SIGTERM 7.5 s later, and ends the step after another 2.5 s.
ORIG="$(git rev-parse HEAD)"
base=""
back_to_head() {
  trap '' INT TERM
  if [ -n "$base" ] && kill -TERM -- "-$base" 2>/dev/null; then
    # 2 to 3 s by the clock: on a busy machine a count of short sleeps takes much longer.
    local end=$((SECONDS + 3))
    while [ "$SECONDS" -lt "$end" ] && kill -0 -- "-$base" 2>/dev/null; do sleep 0.1; done
    kill -KILL -- "-$base" 2>/dev/null || true
  fi
  checkout "$ORIG"
}

trap back_to_head EXIT
trap 'exit 130' INT # without a trap of its own, SIGINT does not end the wait below
trap 'exit 143' TERM

# Not in the group: stopping git halfway would leave files of the base in the head's checkout. Bash
# runs a trap only once the command it waits for has ended, so a cancel lets git finish.
checkout "$BASE_SHA"

set -m
(
  eval "$BUILD_COMMAND"
  node "$SCRIPTS/capture.ts" --static "$STATIC_DIR" --out .storydiff/base --themes "$THEMES"
) &
base=$!
set +m
wait "$base"

checkout "$ORIG"
trap - EXIT INT TERM
node "$ACTION_PATH/packages/cli/src/diff.ts" --base .storydiff/base --head .storydiff/head --out .storydiff/out
