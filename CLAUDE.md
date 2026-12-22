# Working in this repository

## Commits

Make atomic commits: one logical change per commit.

- A commit does one thing (a fix, a feature, a rename, a formatting pass) and leaves the repo
  working: type checks and tests pass at every commit.
- Keep unrelated changes apart. A refactor that a feature needs goes in its own commit before the
  feature. Moves and renames are separate from content changes.
- Do not mix generated output (lockfiles, built bundles) with unrelated edits; commit it with the
  change that caused it.
- Message: `type(scope): what changed` in the imperative (`fix(report): …`, `feat(cli): …`,
  `refactor`, `test`, `docs`, `chore`), then a body saying why when it is not obvious.
- Do not squash a series of atomic commits into one "misc" commit, and do not amend commits that
  are already pushed.

## Releases

The npm package `storydiff-cli` stays on `0.x.x` until the owner says otherwise.
