#!/usr/bin/env bash
# Capture the stories of the PR (head) and of its base commit, on one simulator.
#
# Env: STORYDIFF_ACTION_DIR, STORYDIFF_BASE_SHA, STORYDIFF_SCHEME                 (required)
#      STORYDIFF_APP_DIR, STORYDIFF_PROJECT, STORYDIFF_WORKSPACE, STORYDIFF_TEST,
#      STORYDIFF_DEVICE, STORYDIFF_THEMES, plus capture.mts's STORYDIFF_* settings
#
# Writes .storydiff-ios/captures/ios/{head,base}/. Both builds share one DerivedData folder, so
# the base build only recompiles what the PR changed.
set -euo pipefail

scripts="$STORYDIFF_ACTION_DIR/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
out=".storydiff-ios/captures/ios"
device_id="$(node_ts "$scripts/device.mts" --device "${STORYDIFF_DEVICE:-}")"

capture() {
  node_ts "$scripts/capture.mts" --device-id "$device_id" --out "$1" \
    --app-dir "${STORYDIFF_APP_DIR:-.}" --scheme "$STORYDIFF_SCHEME" \
    --project "${STORYDIFF_PROJECT:-}" --workspace "${STORYDIFF_WORKSPACE:-}" \
    --test "${STORYDIFF_TEST:-}" --themes "${STORYDIFF_THEMES:-light,dark}"
}

# HEAD (the checked-out ref, typically the PR merge result)
echo "Capturing the PR head…"
capture "$out/head"

# BASE: flip the working tree to base, capture, restore. --force also drops anything the head
# build changed in tracked files.
orig="$(git rev-parse HEAD)"
git checkout -q --force --detach "$STORYDIFF_BASE_SHA"
trap 'git checkout -q --force --detach "$orig"' EXIT
echo "Capturing the base commit ${STORYDIFF_BASE_SHA:0:7}…"
capture "$out/base"
