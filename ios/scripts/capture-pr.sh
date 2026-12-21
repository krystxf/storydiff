#!/usr/bin/env bash
# Capture the stories of the PR (head) and of its base commit, on one simulator.
#
# Env: STORYDIFF_BASE_SHA, STORYDIFF_SCHEME                                         (required)
#      STORYDIFF_APP_DIR, STORYDIFF_PROJECT, STORYDIFF_WORKSPACE, STORYDIFF_TEST,
#      STORYDIFF_DEVICE, STORYDIFF_THEMES, plus capture.mts's STORYDIFF_* settings
#
# Writes .storydiff-ios/captures/ios/{head,base}/. Both builds share one DerivedData folder, so
# the base build only recompiles what the PR changed.
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
core="$scripts/../../packages/native-core/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
device_id="$(node_ts "$scripts/device.mts" --device "${STORYDIFF_DEVICE:-}")"

bash "$core/capture-head-and-base.sh" .storydiff-ios/captures/ios \
  node --disable-warning=ExperimentalWarning "$scripts/capture.mts" --device-id "$device_id" \
  --app-dir "${STORYDIFF_APP_DIR:-.}" --scheme "$STORYDIFF_SCHEME" \
  --project "${STORYDIFF_PROJECT:-}" --workspace "${STORYDIFF_WORKSPACE:-}" \
  --test "${STORYDIFF_TEST:-}" --themes "${STORYDIFF_THEMES:-light,dark}"
