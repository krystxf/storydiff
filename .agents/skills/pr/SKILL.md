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

Sync with `main` first, the way a merge queue would: the checks that allow the merge must have
run on the code that will actually land.

1. `git fetch origin`, then on the pull request's branch:
   `git merge origin/main -m "chore: merge main into <branch>"`. Merge, do not rebase: pushed
   commits are not rewritten.
2. Resolve conflicts, then run the type checks and the tests locally.
3. Push, and wait for the checks on that new commit. Green checks from before the sync do not
   count.
4. If `main` moved again in the meantime, start over. Merge only when the branch contains the
   current `main` and its checks are green.
5. Merge with a squash, the only method the repository allows:
   `gh pr merge <n> --squash --subject "<title> (#<n>)" --body ""`.
6. Merge pull requests one at a time. After each merge, the next one syncs again.

Skip the sync only when the branch already contains `origin/main`
(`git merge-base --is-ancestor origin/main HEAD`).
