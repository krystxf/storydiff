#!/usr/bin/env bash
# A stand-in for the GitHub CLI in the action self-test (.github/workflows/self-test.yml) when the
# repository has no STORYDIFF_ATTACHMENT_TOKEN secret. Uploading images as pull request
# attachments needs a user token: the workflow's GITHUB_TOKEN cannot do it. So
#
#   gh pr comment <pr> ... --body-file <file> --attach <image> ...
#
# posts the comment without the attachments, each image's local path in the body replaced by
# https://storydiff.invalid/self-test/<file name>, the way GitHub would replace it with its hosted
# address. Every other call goes to the real gh unchanged. All calls use STORYDIFF_STUB_GH_TOKEN
# (the workflow's token) instead of GH_TOKEN, which the action sets to its attachment-token input.
#
# Env: STORYDIFF_REAL_GH        the real gh
#      STORYDIFF_STUB_GH_TOKEN  the token to call GitHub with
set -euo pipefail
real="${STORYDIFF_REAL_GH:?the path of the real gh}"
export GH_TOKEN="${STORYDIFF_STUB_GH_TOKEN:?a token for gh}"

if [ "${1:-}" != pr ] || [ "${2:-}" != comment ] || [[ " $* " != *" --attach "* ]]; then
  exec "$real" "$@"
fi

args=(pr comment)
body=''
shift 2
while [ $# -gt 0 ]; do
  case "$1" in
    --attach) shift 2 ;;
    --body-file)
      body="$2"
      shift 2
      ;;
    *)
      args+=("$1")
      shift
      ;;
  esac
done
[ -n "$body" ] || { echo "gh-stub: gh pr comment --attach without --body-file" >&2; exit 1; }
stub="$(mktemp)"
trap 'rm -f "$stub"' EXIT
sed -E 's#\]\(/[^)]*/([^/)]+)\)#](https://storydiff.invalid/self-test/\1)#g' "$body" > "$stub"
"$real" "${args[@]}" --body-file "$stub"
