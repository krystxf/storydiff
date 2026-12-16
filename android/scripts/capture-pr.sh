#!/usr/bin/env bash
# Capture the stories of the PR (head) and of its base commit, on one Android device.
#
# Env: STORYDIFF_ACTION_DIR, STORYDIFF_BASE_SHA                                    (required)
#      STORYDIFF_APP_DIR, STORYDIFF_MODULE, STORYDIFF_VARIANT, STORYDIFF_TEST,
#      STORYDIFF_THEMES, plus capture.mts's STORYDIFF_* settings
#
# Writes .storydiff-android/captures/android/{head,base}/. Both builds run in the same Gradle
# daemon, so the base build reuses what it can.
set -euo pipefail

scripts="$STORYDIFF_ACTION_DIR/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
out=".storydiff-android/captures/android"
ANDROID_SERIAL="$(node_ts "$scripts/device.mts")"
export ANDROID_SERIAL

capture() {
  node_ts "$scripts/capture.mts" --out "$1" \
    --app-dir "${STORYDIFF_APP_DIR:-.}" --module "${STORYDIFF_MODULE:-app}" --variant "${STORYDIFF_VARIANT:-debug}" \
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
