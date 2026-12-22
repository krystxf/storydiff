# Sourced by the git hooks in this folder. They are plain hooks: `pnpm install` points git's
# core.hooksPath at this folder, a relative path, so every worktree runs the hooks of its own
# checkout, with or without an install of its own. Set HUSKY=0 to skip them once.
[ "${HUSKY-}" = "0" ] && exit 0
if [ ! -d node_modules ]; then
  echo "git hook: no node_modules in $(pwd). Run pnpm install here first (or HUSKY=0 to skip the hooks once)." >&2
  exit 1
fi
