#!/usr/bin/env bash
# Capture the stories of the PR (head) and of its base commit, on one Android device.
#
# Env: STORYDIFF_BASE_SHA                                                           (required)
#      STORYDIFF_APP_DIR, STORYDIFF_MODULE, STORYDIFF_VARIANT, STORYDIFF_TEST,
#      STORYDIFF_THEMES, plus capture.ts's STORYDIFF_* settings
#
# Writes .storydiff-android/captures/android/{head,base}/. Both builds run in the same Gradle
# daemon, so the base build reuses what it can.
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
core="$scripts/../../../packages/native-core/scripts"
node_ts() { node --disable-warning=ExperimentalWarning "$@"; }
ANDROID_SERIAL="$(node_ts "$scripts/device.ts")"
export ANDROID_SERIAL

bash "$core/capture-head-and-base.sh" .storydiff-android/captures/android \
  node --disable-warning=ExperimentalWarning "$scripts/capture.ts" \
  --app-dir "${STORYDIFF_APP_DIR:-.}" --module "${STORYDIFF_MODULE:-app}" --variant "${STORYDIFF_VARIANT:-debug}" \
  --test "${STORYDIFF_TEST:-}" --themes "${STORYDIFF_THEMES:-light,dark}"
