#!/usr/bin/env bash
# Capture one platform's stories for the PR (head) and its base commit.
#
# Env: STORYDIFF_PLATFORM, STORYDIFF_BASE_SHA                                       (required)
#      STORYDIFF_DEVICE, STORYDIFF_THEMES, STORYDIFF_APP_DIR, STORYDIFF_CONFIG_PATH, plus capture.mts's STORYDIFF_* settings
#
# Writes .storydiff-rn/captures/<platform>/{head,base}/. A standalone script, because the Android
# emulator action runs each line of its `script` input as a separate shell. The base capture
# reuses the workspace's node_modules.
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
core="$scripts/../../packages/native-core/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
app_dir="${STORYDIFF_APP_DIR:-.}"
device_id="$(node_ts "$scripts/device.mts" --platform "$STORYDIFF_PLATFORM" --device "${STORYDIFF_DEVICE:-}" --app-dir "$app_dir")"

bash "$core/capture-head-and-base.sh" ".storydiff-rn/captures/$STORYDIFF_PLATFORM" \
  node --disable-warning=ExperimentalWarning "$scripts/capture.mts" --platform "$STORYDIFF_PLATFORM" --device-id "$device_id" \
  --themes "${STORYDIFF_THEMES:-light,dark}" --app-dir "$app_dir" --config-path "${STORYDIFF_CONFIG_PATH:-.rnstorybook}"
