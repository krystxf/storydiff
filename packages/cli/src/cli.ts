#!/usr/bin/env node
// Local preview: screenshot the Storybook of your working tree and of a base commit, diff them,
// and open a standalone HTML report. Nothing is uploaded and nothing is posted anywhere.
//
//   storydiff [branch] [--build-command <cmd>] [--static-dir <dir>] [--themes light,dark]
//
// Run it from the directory you build Storybook in. `storydiff --help` lists every option.

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';

import { clearCache, megabytes, sayLeft } from './base-cache.ts';
import { removeLeftTrees } from './base-checkout.ts';
import { findBase, missingAtBase } from './base-commit.ts';
import { changedLockfiles, dependencyWarning } from './dependencies.ts';
import { git, mainCheckout } from './git.ts';
import { readVersion } from './lib.ts';
import { makeReport } from './make-report.ts';
import { annotate, because, warn } from './messages.ts';
import { captureNativeSides } from './native/sides.ts';
import { parseOptions } from './options.ts';
import { openInBrowser } from './processes.ts';
import type { Report } from './report.ts';
import { approvalsPath } from './review/approvals.ts';
import { isReviewing, prepareReview, runReview } from './review/run.ts';
import { makeRunFolders } from './run-folders.ts';
import { NOTHING, jsonResult, outcome, printTotals, type ReviewOutcome } from './run-result.ts';
import { attempt, Failure, output, runMain, wordsOf } from './runtime.ts';
import { readOption, readSettings, type Settings } from './settings.ts';
import { captureWebSides } from './web/sides.ts';
import { WORK_FOLDER } from './work-folder.ts';

const HELP = `storydiff — local visual diff of your Storybook against a base commit

Usage: storydiff [branch] [options]      (run where you build Storybook; for React Native, in the Expo app;
                                          for iOS and Android, in the folder of the Xcode project or gradlew)

  branch                  Branch, tag or commit to compare against. Default: the default branch.
                          Your working tree is compared with the commit it forked from that branch.
  --base <ref>            Same as passing the branch as an argument.
  --platform <name>       web, react-native, ios or android. Default: detected. A .rnstorybook folder or
                          the @storybook/react-native package means react-native; a project with a web
                          Storybook too runs web. Without a Storybook, an Xcode project means ios, and
                          gradlew means android.
  --build-command <cmd>   Web: builds Storybook into the static dir. Default: npx storybook build
  --static-dir <dir>      Web: where the build lands. Default: storybook-static
  --themes <list>         Storybook themes to capture (on a device: its appearance, light and dark
                          only). Default: light,dark
  --ignore-story-names <list>  Parts of story names to skip, each from the start of the name
                          or after a space. Default: All Variants
  --min-diff-pixels <n>   Ignore diffs smaller than this; a changed size always counts.
                          Default: 20
  --threshold <0-1>       Per-pixel color sensitivity. Default: 0.03
  --out <dir>             Work and output directory. Default: .storydiff
  --base-install <cmd>    Install dependencies in the base checkout with this command instead of
                          reusing your node_modules (use it when the base has different deps).
                          Like the build command, it gets no keyboard input: a question it asks
                          gets no answer, and npx installs a missing package without asking.
                          iOS and Android: makes what the build needs and git does not have, e.g.
                          "pod install".
  --no-a11y               Skip the accessibility checks (axe-core on the web; for React Native, the
                          checks of the storydiffA11y decorator, which the app must include).
  --no-unchanged-screenshots
                          On a device: leave the screenshots of unchanged stories out of the
                          report, which makes it smaller.
  --no-cache              Rebuild the base screenshots even if this commit was captured before.
  --cache-limit <MB>      Size of the base screenshots that are kept, for all worktrees of the
                          repository together; the least recently used go first. Default: 1000
  --clear-cache           Remove the base screenshots that are kept, and exit.
  --no-open               Do not open the report in the browser.
  --no-html               Write report.json, the PNG screenshots and the snapshots, without the HTML
                          report. Not with --review.
  --fail-on-changes       Exit with code 1 when a story changed, was added or removed, or could not be
                          captured. Not with --review.
  --review                Review the changes before you open a pull request (or in a git hook):
                          serve the report on 127.0.0.1 and wait until every changed story is
                          approved, or the review is submitted. A story is decided once for all its
                          themes and devices. Exit 0 when all are approved; exit 1 when any is
                          rejected (the reasons are printed), not reviewed or could not be captured,
                          or on Ctrl+C or --timeout. A signal before the review is open exits with
                          its own code (Ctrl+C 130, SIGTERM 143, SIGHUP 129). Approvals are saved per
                          checkout, for those exact pixels, in a folder of yours:
                          ~/Library/Application Support/storydiff (macOS), ~/.local/state/storydiff
                          or $XDG_STATE_HOME/storydiff (Linux), %LOCALAPPDATA%\\storydiff (Windows),
                          or the one STORYDIFF_STATE_DIR names.
  --port <n>              Port for --review. Default: a free one.
  --timeout <minutes>     With --review: give up (exit 1) after this long. Default: 0, no limit.
  --json                  Print one JSON object with the result as the last thing on stdout; all other
                          output goes to stderr. For scripts and coding agents.
  --no-focus              With --review on macOS, do not bring the terminal back to the front when the
                          review ends (also: STORYDIFF_NO_FOCUS=1).
  --clear-approvals       Forget this checkout's saved approvals and exit.
  --version               Print the version and exit.

Stories on a device are captured on an iPhone simulator (macOS with Xcode), or on an Android emulator or
phone (the Android SDK): React Native ones in Expo Go, on any; those of an iOS or Android app by a test of
the app (an Android app on macOS or Linux only):
  --device <name|id>      An iPhone simulator (name or UDID), an Android virtual device (the name that
                          "emulator -list-avds" prints, or the adb serial of a running one), or an
                          Android phone (the serial that "adb devices" prints). Several with commas
                          between them are captured one after the other, into one report.
                          Default: iPhone 18 Pro Max; when it is not installed, the newest Pro Max,
                          else the newest iPhone (a warning says which). On Linux and Windows, and
                          for an Android app: the Android emulator that runs, else the first virtual
                          device.
  --os <version>          The iOS version, when the iPhone exists with several (e.g. 26.5).
  --config-path <dir>     React Native: the Storybook config folder. Default: .rnstorybook
  --start-command <cmd>   React Native: starts Metro without opening the app.
                          Default: npx expo start --localhost --no-dev --minify
  --ws-port <n>           React Native: port of the Storybook channel server. Default: a free one.
  --project <path>        iOS: the .xcworkspace or .xcodeproj. Default: the only one in this folder.
  --scheme <name>         iOS: the scheme to test. Default: the name of the project.
  --module <name>         Android: the Gradle module with the stories. Default: app
  --variant <name>        Android: its debuggable build variant. Default: debug
  --test <name>           iOS and Android: the test that takes the screenshots, e.g.
                          AppTests/StorydiffTests or com.example.StorydiffTest. Default: all tests of
                          the scheme or the module.
`;

const clearApprovals = Effect.fnUntraced(function* (repoRoot: string) {
  const cannotClear = because('Cannot clear the approvals');
  const file = yield* approvalsPath(repoRoot).pipe(cannotClear);
  const didExist = fs.existsSync(file);
  yield* attempt(() => fs.rmSync(file, { force: true })).pipe(cannotClear);
  console.log(didExist ? `Cleared the approvals (${file})` : `No saved approvals (${file})`);
});

const clearBaseCache = Effect.fnUntraced(function* (cacheFolder: string) {
  const { freed, left } = yield* clearCache(cacheFolder).pipe(because('Cannot clear the cache'));
  console.log(`Cleared the cache of base screenshots: ${megabytes(freed)} freed (${cacheFolder})`);
  sayLeft(cacheFolder, left);
});

/** Compare the working tree with the base, and review the changes. */
const compare = Effect.fnUntraced(function* (settings: Settings) {
  const { args, platform } = settings;
  /** What makes this run's result less sure than it looks: printed as it comes up, and in the JSON. */
  const warnings: string[] = [];

  // ---- resolve what to compare ----
  const root = yield* output('git', ['rev-parse', '--show-toplevel']).pipe(because('Run storydiff inside a git repository'));
  const repoRoot = root.replace(/\r?\n$/, ''); // a path can begin or end with a space
  if (args['clear-approvals']) return yield* clearApprovals(repoRoot);
  /** One for the repository, whichever of its worktrees this is and whatever --out says. */
  const cacheFolder = path.join(yield* mainCheckout(repoRoot), WORK_FOLDER, 'cache');
  if (args['clear-cache']) return yield* clearBaseCache(cacheFolder);
  const place = { repoRoot, prefix: (yield* git(['rev-parse', '--show-prefix'])) ?? '' }; // cwd relative to the repo root
  const base = yield* findBase(settings.ref);

  /** Where the approvals are kept, for --review. */
  const approvalsFile = args.review ? yield* prepareReview(args.port, repoRoot) : '';

  const missing = yield* missingAtBase(base, place.prefix, platform);
  if (missing) warn(warnings, `${missing}, so there is nothing to compare with: every story shows as added.`);

  const folders = yield* makeRunFolders(settings, cacheFolder);
  yield* removeLeftTrees;
  if (settings.note) console.log(`\n${settings.note}`);
  const isApp = platform === 'ios' || platform === 'android'; // built without the packages of node_modules
  const hasHeadPackages = !settings.baseInstall && !missing && !isApp;
  const lockfiles = hasHeadPackages ? yield* changedLockfiles({ ...place, baseSha: base.baseSha }) : [];
  const outdated = dependencyWarning(lockfiles, base.shortBase);
  if (outdated) warn(warnings, outdated);

  const sides = { place, base, folders, isBaseMissing: missing !== null };
  /** The devices the stories were captured on, and why they have no accessibility results (on a device). */
  let captured: Pick<Report, 'devices' | 'a11yNote'> = {};
  if (platform === 'web') yield* captureWebSides(settings, sides, warnings);
  else captured = yield* captureNativeSides(settings, sides, warnings);

  const upgraded = lockfiles.length > 0 && { changedLockfiles: lockfiles.map(({ file }) => file) };
  const made = yield* makeReport(settings, sides, { ...captured, ...upgraded });
  const { report, reportHtml, reportJson, isWritten } = made;
  /** The exit code, and with --json the result as the last line of stdout. */
  function finish(code: number, review: ReviewOutcome = outcome('not-run', NOTHING, report)): void {
    process.exitCode = code;
    if (args.json) process.stdout.write(`${JSON.stringify(jsonResult(made, base, warnings, review))}\n`);
  }
  printTotals(report, base.shortBase);

  // The comparison is done and kept: only the page is missing.
  if (!isWritten && !args['no-html']) {
    const isLarger = !args['no-unchanged-screenshots'] && report.items.some((i) => i.status === 'unchanged' && i.images);
    const hint = isLarger ? ' If it is too large, pass --no-unchanged-screenshots.' : '';
    warn(warnings, `Writing the HTML report failed; the results are in ${reportJson}.${hint}`);
    return finish(1);
  }
  if (!args.review) {
    console.log(`Report: ${isWritten ? reportHtml : reportJson}`);
    if (isWritten && !args['no-open']) yield* openInBrowser(reportHtml);
    // A story that could not be compared may have changed: it fails the check too.
    const { totals, errors = [] } = report;
    const isDifferent = totals.changed + totals.added + totals.removed + errors.length > 0;
    return finish(args['fail-on-changes'] && isDifferent ? 1 : 0);
  }

  yield* runReview(settings, made, approvalsFile, finish);
});

const program = Effect.gen(function* () {
  const options = yield* readOption(() => parseOptions(process.argv.slice(2)));
  const { args } = options;
  if (args.help) return console.log(HELP);
  if (args.version) return console.log(yield* readVersion(path.join(import.meta.dirname, '../package.json')));
  // With --json stdout holds only the result: progress and messages move to stderr.
  if (args.json) console.log = console.error;
  // A git hook runs with GIT_INDEX_FILE (and sometimes GIT_DIR) pointing at the commit being made:
  // the temporary base worktree must not touch that index, so git finds the repository from cwd again.
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete process.env[name];
  const settings = yield* readSettings(options);
  yield* Effect.mapError(compare(settings), (cause) => new Failure({ message: `\nstorydiff: ${wordsOf(cause)}`, cause }));
}).pipe(Effect.tapError((error) => Effect.sync(() => annotate('error', wordsOf(error).replace(/^\s*storydiff: /, '')))));
runMain(program, (signal) => {
  if (!isReviewing()) console.error(`\nstorydiff: stopped (${signal})`);
});
