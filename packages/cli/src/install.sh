#!/bin/bash
# For the GitHub Action: install packages of the workspace this file is in, as the lockfile has them.
#
#   install.sh <options of pnpm install, such as --prod --filter <package>>
#
# With the pnpm that package.json pins, run through npx, so the runner's own pnpm (or none), PATH,
# store and settings stay as they were; its home, store, cache and state are in $RUNNER_TEMP. A frozen
# lockfile was checked against pnpm's minimum release age when it was written: no need to ask the
# registry again.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
pnpm="$(node -p 'require("./package.json").packageManager.split("+")[0]')"
tmp="$RUNNER_TEMP/storydiff-pnpm"
PNPM_HOME="$tmp/home" npx --yes "$pnpm" install --frozen-lockfile "$@" \
  --store-dir "$tmp/store" --cache-dir "$tmp/cache" --state-dir "$tmp/state" --config.minimum-release-age=0
