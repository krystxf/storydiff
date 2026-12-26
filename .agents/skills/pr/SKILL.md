---
name: pr
description: "Use when writing a PR body, and before merging a PR."
metadata:
  credits:
    skill: show-me
    author: Dex Horthy
    organisation: Humanlayer
    url: "https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md"
---

Use this template for writing the PR body:

```markdown
## What changes

<One or two sentences a reviewer who has not seen the work can follow. Then one bullet per
change, each naming what a user or a caller will notice.>

## Show me

<The smallest visual that makes the key point clear. Pick one or two, not all:>
```

Choose the visual by what the pull request changes:

- **Behaviour or logic**: pseudocode, as a `diff` when the surrounding shape already exists.

  ```diff
   on(approve story)
  -  approve the capture on screen
  +  approve every changed capture of the story
     move to the next undecided story
  ```

- **Runtime flow**: a call tree.

  ```text
  storydiff --review
    capture base, capture head
    diff
    serve review
      wait for decisions
    print result, exit 0 | 1
  ```

- **File layout or a refactor**: a shallow file tree, as a `diff` for moves.

  ```diff
   packages/
  +├── cli/            # the npm package, was scripts/ at the root
   └── ui/
  ```

- **UI structure**: a component tree with the state and boundaries that matter.
- **Interaction between parts**: a Mermaid `sequenceDiagram` or `flowchart`.
- **Something visual** (the report, the website): before and after screenshots, same viewport
  and theme, side by side in a table. Say which browser took them.

Then finish the body:

```markdown
## Checked

<What was run and what it showed, with numbers: test counts, the command, the device or
browser. One bullet each. Only what was really run.>

## Not verified

<What was not run or not looked at, and what could break there. Leave the section out only
if there is nothing.>
```

Rules:

- Lead with what changes, not with how the work went.
- Keep only the calls, files, props and states needed to follow this pull request.
- One pull request, one purpose. If the body needs two "What changes" stories, split the
  pull request.
- The title is a conventional commit subject (`type(scope): what changed`), because the pull
  request is squashed into one commit on `main` with that title.
- End the body with the attribution line the session asks for, if any.

## Before merging

The checks that allow the merge must have run on code that behaves like what will land.
On a draft, `e2e (web, macos)` and `test (swift)` fail at once: they get a Mac when the pull request is
marked as ready for review.

1. `git fetch origin`, then list what `main` changed since the branch last had it:
   `git diff --name-only $(git merge-base origin/main HEAD) origin/main`.
2. Sync when that list has a file the pull request changes, a lockfile, or the lint or TypeScript
   configuration: `git merge origin/main -m "chore: merge main into <branch>"` on the branch
   (merge, do not rebase: pushed commits are not rewritten), resolve conflicts, run the type
   checks and the tests locally, push, and wait for the checks on that new commit.
3. Otherwise the green checks of the branch count, and no sync is needed.
4. Merge with a squash, the only method the repository allows:
   `gh pr merge <n> --squash --subject "<title> (#<n>)" --body ""`. Add `--auto` to let GitHub
   merge as soon as the required checks pass.
5. After a merge without a sync, watch the run on `main`. If it fails, fix it or revert the merge at
   once: nothing else merges on a red `main`.
   There, `e2e (web, macos)` tests the newest `main`, not the merge it shows on. Its checkout step prints
   the commit: any merge up to that one can be the cause, so find it before you revert.
   A cancelled one tested nothing: another push replaced it (watch that push's run), or GitHub had
   no machine and the run is red (re-run the job).

## Stacked pull requests

A pull request that builds on another open one takes that one's branch as its base
(`gh pr create --base <branch>`, or `gh pr edit <n> --base <branch>`), and says so in its body.
Its diff then shows only its own change, and it can be reviewed before the one below lands.

- Merge from the bottom of the stack up. When the one below is squashed and its branch deleted,
  GitHub points the next one at `main`: merge `origin/main` into it then, so that it shows only
  its own commits' changes.
- When the one below gets new commits, merge its branch into the one above.
- Never switch on auto-merge while the base is not `main`: it would merge into the other branch.
