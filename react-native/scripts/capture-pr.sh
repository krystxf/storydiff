#!/usr/bin/env bash
# Capture one platform's stories for the PR (head) and its base commit.
#
# Env: STORYDIFF_ACTION_DIR, STORYDIFF_PLATFORM, STORYDIFF_BASE_SHA        (required)
#      STORYDIFF_DEVICE, STORYDIFF_THEMES, STORYDIFF_APP_DIR, STORYDIFF_CONFIG_PATH, plus capture.mts's STORYDIFF_* settings
#
# Writes .storydiff-rn/captures/<platform>/{head,base}/. A standalone script, because the Android
# emulator action runs each line of its `script` input as a separate shell.
set -euo pipefail

scripts="$STORYDIFF_ACTION_DIR/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
out=".storydiff-rn/captures/$STORYDIFF_PLATFORM"
app_dir="${STORYDIFF_APP_DIR:-.}"
device_id="$(node_ts "$scripts/device.mts" --platform "$STORYDIFF_PLATFORM" --device "${STORYDIFF_DEVICE:-}" --app-dir "$app_dir")"

capture() {
  node_ts "$scripts/capture.mts" --platform "$STORYDIFF_PLATFORM" --device-id "$device_id" --out "$1" \
    --themes "${STORYDIFF_THEMES:-light,dark}" --app-dir "$app_dir" --config-path "${STORYDIFF_CONFIG_PATH:-.rnstorybook}"
}

# HEAD (the checked-out ref, typically the PR merge result)
capture "$out/head"

# BASE: flip the working tree to base, capture, restore. Reuses the workspace's node_modules.
# --force drops the storybook.requires file Metro regenerated for this run.
orig="$(git rev-parse HEAD)"
git checkout -q --force --detach "$STORYDIFF_BASE_SHA"
trap 'git checkout -q --force --detach "$orig"' EXIT
capture "$out/base"
