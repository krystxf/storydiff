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
- Merges follow the same format: `git merge -m "chore: merge main into <branch>"`.
- Do not squash commits on a branch yourself, and do not amend commits that are already pushed.
  Atomic commits are for whoever reviews the pull request; GitHub squashes them when it merges.

The `commit-msg` hook (husky, installed by `pnpm install`) and the `Commits` workflow check the
message format with commitlint and `.commitlintrc`. Keeping commits atomic is a matter of
judgment, not of a check.

## Pull requests

One pull request, one purpose. Its title is a conventional commit subject (`fix(report): …`):
the pull request is squashed into one commit on `main` with that title, and the `Commits`
workflow checks it. Write the body with the `pr` skill in `.agents/skills/pr`.

A pull request that builds on another one is stacked on it: its base is the other one's branch,
not `main`, so its diff shows only its own change. GitHub points it at `main` when the one below
merges; merge `main` into it then. Never switch on auto-merge while the base is not `main`.

Before merging, the checks must be green on the code that will land. Sync the branch with `main`
when `main` has changed a file the pull request changes, a lockfile, or the lint or TypeScript
configuration since the checks ran; otherwise the green checks of the branch count. Merge with a
squash, the only method the repository allows:
`gh pr merge <n> --squash --subject "<title> (#<n>)" --body ""`, with `--auto` to let GitHub merge
when the required checks pass. Watch the run on `main` after a merge without a sync, or one that
changes a `cli` path of `.github/filters.yml` (the macOS suite runs only on `main`): if it fails,
fix or revert at once. The `pr` skill has the steps.

## Releases

The npm package `storydiff-cli` stays on `0.x.x` until the owner says otherwise.

A release is the merge of the pull request that release-please keeps open. Never bump the version by
hand. The titles of the merged pull requests decide the version and the changelog: mark a breaking
change with `!` in the title (`feat(cli)!: …`), because the squash with `--body ""` drops footers.
