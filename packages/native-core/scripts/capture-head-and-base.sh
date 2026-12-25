#!/usr/bin/env bash
# Capture the stories of the PR (head) and of its base commit with one capture command.
#
#   capture-head-and-base.sh <captures dir> <command> [args…]
#
# Runs `<command> [args…] --out <captures dir>/head` on the checked-out commit (typically the PR
# merge result), then checks out the base commit, runs `<command> [args…] --out <captures
# dir>/base`, and restores the checkout, also when the base capture fails. The platforms'
# capture-pr.sh prepare the device and call this.
#
# Env: STORYDIFF_BASE_SHA (required), GITHUB_SHA
set -euo pipefail

if [ "$#" -lt 2 ] || [ -z "${STORYDIFF_BASE_SHA:-}" ]; then
  echo "Usage: STORYDIFF_BASE_SHA=<sha> capture-head-and-base.sh <captures dir> <command> [args…]" >&2
  exit 1
fi
out="$1"
shift

echo "Capturing the PR head…"
"$@" --out "$out/head"

# BASE: flip the working tree to base, capture, restore. --force also drops anything the head
# capture changed in tracked files (build outputs, Metro's regenerated storybook.requires).
orig="$(git rev-parse HEAD)"
# GitHub can name an older base than the one it merged the pull request into (GITHUB_SHA is that merge).
# What others changed in between is in the head, so it has to be in the base too.
if [ "$orig" = "${GITHUB_SHA:-}" ] && git rev-parse -q --verify "$orig^2" > /dev/null; then
  STORYDIFF_BASE_SHA="$(git rev-parse "$orig^1")"
fi
# A checkout leaves submodules on their commit. This moves the ones the workflow has fetched, and drops
# changes in them; a submodule that only the base has stays empty.
trap 'git checkout -q --force --detach "$orig"; git submodule --quiet update --recursive --force' EXIT
git checkout -q --force --detach "$STORYDIFF_BASE_SHA"
git submodule --quiet update --recursive --force
echo "Capturing the base commit ${STORYDIFF_BASE_SHA:0:7}…"
"$@" --out "$out/base"
