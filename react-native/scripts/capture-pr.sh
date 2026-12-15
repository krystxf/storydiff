#!/usr/bin/env bash
# Capture one platform's stories for the PR (head) and its base commit.
#
# Env: VRT_ACTION_DIR, VRT_PLATFORM, VRT_BASE_SHA        (required)
#      VRT_DEVICE, VRT_THEMES, VRT_APP_DIR, VRT_CONFIG_PATH, plus capture.mts's VRT_* settings
#
# Writes .vrt/captures/<platform>/{head,base}/. A standalone script, because the Android
# emulator action runs each line of its `script` input as a separate shell.
set -euo pipefail

scripts="$VRT_ACTION_DIR/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
out=".vrt/captures/$VRT_PLATFORM"
app_dir="${VRT_APP_DIR:-.}"
device_id="$(node_ts "$scripts/device.mts" --platform "$VRT_PLATFORM" --device "${VRT_DEVICE:-}" --app-dir "$app_dir")"

capture() {
  node_ts "$scripts/capture.mts" --platform "$VRT_PLATFORM" --device-id "$device_id" --out "$1" \
    --themes "${VRT_THEMES:-light,dark}" --app-dir "$app_dir" --config-path "${VRT_CONFIG_PATH:-.rnstorybook}"
}

# HEAD (the checked-out ref, typically the PR merge result)
capture "$out/head"

# BASE: flip the working tree to base, capture, restore. Reuses the workspace's node_modules.
# --force drops the storybook.requires file Metro regenerated for this run.
orig="$(git rev-parse HEAD)"
git checkout -q --force --detach "$VRT_BASE_SHA"
trap 'git checkout -q --force --detach "$orig"' EXIT
capture "$out/base"
