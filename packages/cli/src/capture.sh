#!/usr/bin/env bash
# The "Screenshot & diff" step of action.yml: runs the CLI of this checkout on the pull request that is
# checked out in the current folder, and leaves report.json and the screenshots in .storydiff/out.
#
# Env: ARGS (the `args` input: options of the CLI, as written in a shell), BASE_SHA, GITHUB_SHA
set -eo pipefail # not -u: to the bash of macOS an empty array is not set

eval "args=($ARGS)"
# GitHub can name an older base than the one it merged the pull request into (GITHUB_SHA is that merge).
# What others changed in between is in the head, so it has to be in the base too.
if [ "$(git rev-parse HEAD)" = "$GITHUB_SHA" ]; then BASE_SHA=HEAD^1; fi
# With --help, for example, the CLI makes no report, and the next steps would take an older one for it.
rm -f .storydiff/out/report.json
# exec, because GitHub sends the signals of a cancel only to the step's own process. Our own options are
# last, where they win: the next steps read .storydiff/out/report.json.
exec node "$(dirname "${BASH_SOURCE[0]}")/cli.ts" "${args[@]}" --platform web --base "$BASE_SHA" \
  --out .storydiff --no-open --no-cache --no-html
