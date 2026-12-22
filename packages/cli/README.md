# storydiff-cli

Visual regression for Storybook on your machine: `storydiff` builds Storybook for your working
tree (uncommitted changes included) and for the commit your branch started from, screenshots
every story in Chromium, diffs them and opens an HTML report. Nothing is uploaded or posted.

It is the local side of [Storydiff](https://github.com/krystxf/storydiff), a GitHub Action that
posts the same comparison on pull requests. Website, with a sample report to try:
<https://krystxf.github.io/storydiff/>

```sh
cd ~/code/my-app                 # wherever you build Storybook
npx storydiff-cli                # compare with the default branch
npx storydiff-cli develop        # or with another branch, tag or commit
npx storydiff-cli --build-command "pnpm build-storybook"
npx storydiff-cli --review       # approve or reject each changed story; exit 0 once all are approved
npx storydiff-cli --review --json   # the same, with one JSON result on stdout (for coding agents)
```

Installed (`npm i -D storydiff-cli`), the command is `storydiff`. The first run downloads
Chromium. Add `.storydiff/` to your `.gitignore`. `storydiff --help` lists every option.

The full documentation (every option, the review mode, the JSON output, using it as a git hook):
[the CLI section of the Storydiff README](https://github.com/krystxf/storydiff#local-preview), also
at <https://krystxf.github.io/storydiff/docs/cli/>.

## In this repository

This folder (`packages/cli`) is the npm package and also holds the scripts the web GitHub Action
runs (`action.yml` at the repository root runs `src/*.ts` directly with Node).

| Path | What |
|---|---|
| `src/` | The CLI (`cli.ts`), the scripts it shares with the action (capture, diff, the HTML report, the PR comment and status) and the report viewer (`src/report/`). |
| `test/` | End-to-end tests on a fixture Storybook; `test/react` is a real React Storybook. |
| `dev/report-server.ts` | A live preview of the report viewer: `npm run report:dev` from the repository root. |

`npm run build` compiles `src/` to `dist/` and puts the shared design files of `packages/ui` in
`dist/ui/` (the CSS copied, `shapes.ts` compiled to `shapes.js`), so the published package is
self-contained. See
[Development](https://github.com/krystxf/storydiff#development) in the root README.
