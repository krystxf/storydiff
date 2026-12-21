---
name: storydiff
description: Run a visual regression review of Storybook stories with storydiff before marking a pull request as ready for review, after changing UI components, or when asked to check visual changes in a Storybook project.
---

# storydiff

storydiff builds Storybook for the base branch and for the working tree, screenshots every story, and opens a local review page where the user approves or rejects each visual change. It blocks until the user finishes.

## Prerequisites

- The project has Storybook. Find the build command in the `scripts` of `package.json` (commonly `build-storybook`). The default is `npm run build-storybook`.
- In a monorepo, `cd` to the package that owns Storybook first.
- The first run downloads Chromium and can take a while.

## Run

```sh
npx storydiff-cli [base] --review --json [--build-command "<cmd>"]
```

- `base` defaults to the repository's default branch, which is what the pull request will show.
- Uncommitted changes are included.
- Other flags: `--no-a11y`, `--no-open` (do not open a browser, print the URL), `--port <n>`, `--timeout <minutes>`, `--themes light,dark`.

The command waits for a human. Use a timeout of at least 30 minutes, or run it in the background if your shell tool supports that. As soon as stderr prints `Review N changes ...: http://127.0.0.1:<port>/`, tell the user a review page is waiting and give them that URL. Then wait.

## Read the result

Stdout holds exactly one JSON object as its last output; progress goes to stderr. Parse it and branch on `review.result`. Fields you need: `totals`, `changes[]` (one per story and theme; `key`, `title`, `name`, `theme`, `images.before/after/diff` as absolute PNG paths), `a11y.issues[]`, and `review.rejected[]` (`key`, `title`, `name`, `theme`, `reason`).

- `approved` (exit 0): report the totals in one line, then continue with what the user asked (for example mark the pull request ready).
- `rejected`: for each entry in `review.rejected`, state the story and the user's reason. Open `images.after` and `images.diff` of the matching `changes` entry if looking helps. Fix the component, then run the command again. Repeat until approved. An empty `reason` means the user gave none: look at the diff image, and ask the user what is wrong if it is not evident.
- `incomplete`, or any entry in `review.notReviewed`: not done. Tell the user which stories still need their review and run again when they are ready.

Approvals are remembered on the machine per exact pixels, so a rerun only asks again about rejected, unreviewed and newly changed stories.

## Accessibility

If `a11y` is present, list the issues where `isNew` is true: rule, story, selector (`targets`) and `helpUrl`. Offer to fix them. They never fail the command.

## Rules

- Never approve on the user's behalf.
- Never edit or delete the approvals file.
- Never pass a flag to skip the review.
- Do not mark the pull request ready while `review.result` is not `approved`.
- Do not treat an unintended diff as approved because it looks small.

## Failure cases

- Nothing changed (`changed`, `added` and `removed` are all 0): say so and continue.
- The build fails: show the build error, fix it, rerun.
- No browser can open: rerun with `--no-open` and give the user the URL.
- The command was interrupted (Ctrl+C or timeout; exit 1, `review.result` is `incomplete`, or there is no JSON at all): nothing new was approved. Tell the user and rerun when they are ready; raise `--timeout` if the review simply took longer.

## Example

Stdout (trimmed) after the user rejected one change:

```json
{ "version": 1, "totals": { "changed": 2, "added": 0, "removed": 0, "unchanged": 40 },
  "changes": [ { "key": "ui-button--primary__light", "title": "UI/Button", "name": "Primary", "theme": "light",
                 "images": { "after": "/repo/.storydiff/after.png", "diff": "/repo/.storydiff/diff.png" } } ],
  "review": { "result": "rejected", "approved": ["ui-card--default__light"],
              "rejected": [ { "key": "ui-button--primary__light", "title": "UI/Button", "name": "Primary",
                              "theme": "light", "reason": "Padding shrank, label is cramped" } ],
              "notReviewed": [] } }
```

Correct next step: tell the user "UI/Button › Primary (light) was rejected: padding shrank, label is cramped", open the diff image, restore the padding in the Button component, rerun the command, and tell the user a new review page is waiting. Do not mark the pull request ready.
