# Working in this repository

## Commits

Make atomic commits: one logical change per commit.

- A commit does one thing (a fix, a feature, a rename, a formatting pass) and leaves the repo
  working: type checks and tests pass at every commit.
- Keep unrelated changes apart. A refactor that a feature needs goes in its own commit before the
  feature. Moves and renames are separate from content changes.
- Do not mix generated output (lockfiles, built bundles) with unrelated edits; commit it with the
  change that caused it.
- Message: a conventional commit, `type(scope): what changed`, in the imperative and starting
  in lower case (`fix(report): …`, `feat(cli): …`, `refactor`, `test`, `docs`, `chore`, `ci`,
  `build`, `perf`, `style`, `revert`), then a body saying why when it is not obvious. Lines of
  the body stay under 100 characters.
- Merges follow the same format: `git merge -m "chore: merge main into <branch>"`, and a pull
  request's title is a conventional subject, because it becomes the merge commit.
- Do not squash a series of atomic commits into one "misc" commit, and do not amend commits that
  are already pushed.

The `commit-msg` hook (husky, installed by `pnpm install`) and the `Commits` workflow check the
message format with commitlint and `.commitlintrc`. Keeping commits atomic is a matter of
judgment, not of a check.

## Pull requests

One pull request, one purpose. Its title is a conventional commit subject (`fix(report): …`):
it becomes the merge commit, and the `Commits` workflow checks it. Write the body with the `pr` skill in `.agents/skills/pr`.

Before merging, sync the branch with `main` and wait for the checks on the synced commit, as a
merge queue would. Merge one pull request at a time. The `pr` skill has the steps.

## Releases

The npm package `storydiff-cli` stays on `0.x.x` until the owner says otherwise.
