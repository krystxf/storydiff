#!/usr/bin/env bash
# The "Screenshot & diff" step of action.yml: capture the Storybook of the checked-out commit (head)
# and of the pull request's base commit, then compare the two. Leaves the workspace on the head.
#
# The checkout of the base can swap the files of the action itself, so this has to run from a copy
# outside the workspace; action.yml makes it.
#
# Env: BUILD_COMMAND, STATIC_DIR, BASE_SHA (all required), THEMES, GITHUB_SHA, and what capture.ts
# and diff.ts read.
set -euo pipefail
exec 3>&1 # the step's own output, for the trap below

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Empty when a workflow passes a variable that is not set.
THEMES="${THEMES:-light,dark}"

# build_and_capture <head|base>: fails when the build leaves no new index.json. An earlier one is
# deleted first: with a build that writes to another folder, the head would be compared with itself.
# (Only that file: Turborepo and Nx bring a cached build back when it is gone.)
# A build in Docker can leave the folder to root. Then the file cannot be deleted, and has to be newer
# than the mark "kept" instead. (sleep: bash 3.2, on macOS, compares whole seconds.)
build_and_capture() {
  rm -f -- "$SCRIPTS/kept"
  rm -f -- "$STATIC_DIR/index.json" || { touch "$SCRIPTS/kept"; sleep 1; }
  eval "$BUILD_COMMAND"
  if [ ! "$STATIC_DIR/index.json" -nt "$SCRIPTS/kept" ]; then # without "kept", any index.json is newer
    echo "::error title=Storydiff found no new Storybook::The build of the $1 wrote no index.json to static-dir ($STATIC_DIR). build-command must write there for both the head and the base (with Turborepo or Nx, name that folder in the task's outputs). It is: ${BUILD_COMMAND//$'\n'/%0A}"
    exit 1
  fi
  node "$SCRIPTS/capture.ts" --static "$STATIC_DIR" --out ".storydiff/$1" --themes "$THEMES"
}

# HEAD (the checked-out ref, typically the PR merge result)
build_and_capture head

# BASE: flip the working tree to base, rebuild, restore. Reuses the workspace's
# node_modules so the consumer's build-command resolves normally (no bin gymnastics).

ORIG="$(git rev-parse HEAD)"
# GitHub can name an older base than the one it merged the pull request into (GITHUB_SHA is that merge).
# What others changed in between is in the head, so it has to be in the base too.
if [ "$ORIG" = "${GITHUB_SHA:-}" ] && git rev-parse -q --verify "$ORIG^2" > /dev/null; then
  BASE_SHA="$(git rev-parse "$ORIG^1")"
else # another checkout, such as the pull request's own commit: compare with the commit it branched
  # off. A shallow clone may not have that one.
  BASE_SHA="$(git merge-base "$ORIG" "$BASE_SHA" 2> /dev/null || echo "$BASE_SHA")"
fi
echo "Capturing the base commit ${BASE_SHA:0:7}…"
top="$(git rev-parse --show-toplevel)"
repo=(git --literal-pathspecs -C "$top")

# File lists are NUL-separated, one file each, next to this script.
changes=(diff --name-only --no-renames --ignore-submodules -z) # a checkout leaves submodules alone

# with_files <list> <command…>: run the command with the files of the list as its last arguments.
with_files() {
  [ ! -s "$1" ] || xargs -0 "${@:2}" < "$1"
}

# of_both <git command…>: what the command lists, but only files that differ between the two commits.
# Few files have local changes, while thousands can differ, and git is slow with that many paths.
of_both() {
  local listed="$SCRIPTS/listed" differ="$SCRIPTS/differ"
  "${repo[@]}" "$@" -- > "$listed"
  with_files "$listed" "${repo[@]}" "${changes[@]}" "$ORIG" "$BASE_SHA" -- > "$differ"
  with_files "$differ" "${repo[@]}" "$@" --
}

# warn_dropped <list> <why>: says nothing when the list is empty.
warn_dropped() {
  [ ! -s "$1" ] || echo "::warning title=Storydiff dropped local changes::$2 From here on the job runs without the changes to: $(tr '\0\n\r' ' ' < "$1")"
}

# checkout <commit>: git carries local changes to tracked files over, so what an earlier step patched
# is in both builds. It cannot do that for a file that differs between the two commits, and then
# refuses the checkout: drop the changes to those files alone, and say so. An untracked file that the
# other commit has is in the way in the same manner (unless it is ignored: git overwrites it).
checkout() {
  local changed="$SCRIPTS/changed" added="$SCRIPTS/added" dropped="$SCRIPTS/dropped" untracked="$SCRIPTS/untracked" file
  of_both "${changes[@]}" --diff-filter=a HEAD > "$changed"
  of_both "${changes[@]}" --diff-filter=A HEAD > "$added"
  of_both ls-files --others --exclude-standard -z >> "$added"
  cat "$changed" "$added" > "$dropped"
  warn_dropped "$dropped" "Git cannot keep changes to files that differ between the pull request and its base."
  with_files "$changed" "${repo[@]}" checkout -q HEAD --
  with_files "$added" "${repo[@]}" rm -q --cached --ignore-unmatch --
  (cd "$top" && with_files "$added" rm -f --)
  if ! git checkout -q --detach "$1"; then
    "${repo[@]}" "${changes[@]}" HEAD > "$dropped"
    "${repo[@]}" ls-files --others --exclude-standard -z > "$untracked"
    git checkout -q --force --detach "$1"
    # Git also removes untracked files in the way. (A name that ends in / is a repository.)
    while IFS= read -r -d '' file; do
      [[ -f $top/$file || -L $top/$file || ( $file == */ && -d $top/$file ) ]] || printf '%s\0' "$file"
    done < "$untracked" >> "$dropped"
    warn_dropped "$dropped" "Git refused to check out $1, for the reason above."
  fi
  verify_checkout "$1"
}

# verify_checkout <commit>: fail when the workspace is a mix of the two commits. Only files that
# differ between them can be mixed up, and checkout() left no local changes in those. Compares what
# git would write, because git can list a file as changed over its line endings alone.
verify_checkout() {
  local left="$SCRIPTS/left" file wrong=""
  of_both "${changes[@]}" "$1" > "$left"
  while IFS= read -r -d '' file; do
    "${repo[@]}" cat-file --filters "$1:$file" 2>/dev/null | cmp -s - "$top/$file" || wrong+=" $file"
  done < "$left"
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse "$1^{commit}")" ] || [ -n "$wrong" ]; then
    echo "::error title=Storydiff could not check out a commit::The workspace should be on $1, and is not. Files that are not as in that commit:${wrong:- none, but HEAD is elsewhere}"
    return 1
  fi
}

# The base is built in a process group of its own (set -m), so that all of it can be stopped.
# When it fails or the run is cancelled, the trap does that, then brings the head back for the
# steps that come after: a build that still runs could write into the head's files.
# GitHub sends SIGINT, SIGTERM 7.5 s later, and ends the step after another 2.5 s.
# The trap takes the build from $!, which bash sets as it starts the build: a variable set on the next
# line would come too late for a signal in between. Until then $! is this command that does nothing.
: &
before=$!
back_to_head() {
  local base=$!
  trap '' INT TERM
  exec >&3 # the signal can come while a command writes a file list
  if [ "$base" != "$before" ] && kill -TERM -- "-$base" 2>/dev/null; then
    # 2 to 3 s by the clock: on a busy machine a count of short sleeps takes much longer.
    local end=$((SECONDS + 3))
    while [ "$SECONDS" -lt "$end" ] && kill -0 -- "-$base" 2>/dev/null; do sleep 0.1; done
    kill -KILL -- "-$base" 2>/dev/null || true
  fi
  checkout "$ORIG"
}

trap back_to_head EXIT
trap 'exit 130' INT # without a trap of its own, SIGINT does not end the wait below
trap 'exit 143' TERM

# Not in the group: stopping git halfway would leave files of the base in the head's checkout. Bash
# runs a trap only once the command it waits for has ended, so a cancel lets git finish.
checkout "$BASE_SHA"

set -m
build_and_capture base &
set +m
wait $!

checkout "$ORIG"
trap - EXIT INT TERM
node "$SCRIPTS/diff.ts" --base .storydiff/base --head .storydiff/head --out .storydiff/out
