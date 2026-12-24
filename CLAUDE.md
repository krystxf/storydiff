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

## Effect

What touches files, processes, the network or a browser is written with
[Effect](https://effect.website) 4. Before writing any Effect code, first read
`node_modules/effect/AGENTS.md` **completely**, and follow its links when required. For what it does
not cover, search `node_modules/effect/src`; what you remember of Effect can be version 3.

This repository differs from that guide, and has traps of its own:

- Plain TypeScript stays plain: functions without side effects, React components, code that runs
  inside a page (`page.evaluate`) or in the app (`native-a11y/probe*.ts`), and `status.ts`, which
  reports that an install failed.
- Import submodules (`effect/Effect`), never `effect`: the CLI starts in half the time.
- A function that returns an effect is an `Effect.fnUntraced`: nothing here reads the traces of
  `Effect.fn`.
- Commands, files and time are Effect's own services, used where they are needed (`output()`,
  `FileSystem`, `Effect.sleep`) and provided once, by `runMain()`. So a test can replace them, and
  no parameter is there for a test. A service of our own is for what a test has to replace that is
  larger than those.
- What makes requests provides `FetchHttpClient.layer` itself: in `runMain()` it would slow down the
  start of every script.
- A script starts with `runMain()` of `runtime.ts`, which prints the message of the error that ends
  it and exits with 1. A `Failure` is for a message of our own. Another exit code goes into
  `process.exitCode`. Never `process.exit()`: it skips every cleanup.
- An error that a caller can handle is a tagged error in the type. What throws (`JSON.parse`,
  `node:fs`) goes into `attempt()` of `runtime.ts`, or `Effect.try`: outside of them no `catch` sees
  the error. Files go through `FileSystem`, where it can do the same.
- `exists()` of `FileSystem` fails, where `existsSync` says no, when a part of the path is a file or
  cannot be read. For a path that comes from a folder of someone else, add an `orElseSucceed`.
- `Effect.acquireRelease` cannot be interrupted while it acquires. A wait in there (for a lock, a
  device, a page) needs `{ interruptible: true }`, or Ctrl+C and time limits do nothing.
- A child process gets a `forceKillAfter`. Without one, a command that ignores the signal is waited
  for without a limit. `output()` of `runtime.ts` has it.
- A command that can leave a process running, such as git with its hooks, writes to the `outputFile`
  of `processes.ts`. That process holds a pipe open, and Node does not end before a pipe does.
- A library that wants a function returning a promise gets one from `FiberSet.makeRuntimePromise`:
  what `Effect.runPromise` starts there goes on after the program was stopped.
- Print with `console`. Effect's logger prints to stdout, where `--json` puts the result.

Tests run with `node --test`, not with the vitest of the guide: a test runs its effect with
`Effect.runPromise`. It provides what it replaces, new for each test, and checks what came of it more
than which calls were made:

- commands: `fakeCommands` of `packages/native-core/__tests__/fake-commands.ts`, whose test is the
  example to follow;
- time: `TestClock.layer()`. Fork the effect, `TestClock.adjust`, join it: no test waits for real;
- files: a temporary directory and `nodeServices`. `FileSystem.layerNoop({ remove: … })` is for an
  error that a real disk does not give;
- requests: `Effect.provideService(FetchHttpClient.Fetch, …)`.

Signals, git, the browser and whole runs of a script stay tests of the real thing.
