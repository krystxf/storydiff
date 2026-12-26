// The folders storydiff writes to and replaces on the next run: <out>/head, <out>/out and those in
// <out>/cache. --out can name any folder of the user's, the project's own included, where `out/`
// is what Next.js exports to. So nothing is removed by its name alone: a folder is emptied only when
// it carries storydiff's marker, or has the manifest or report of an older version, and only its files.
//
// node:fs in attempt(), not FileSystem, which has no lstat and no copy that skips files or links.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';

import { isRunning } from './processes.ts';
import { isRecord } from './report-check.ts';
import { attempt, Failure } from './runtime.ts';

/** Storydiff's own folder: in the project for the output of a run, and in the repository for the cache. */
export const WORK_FOLDER = '.storydiff';
/** The file that says that storydiff made a folder. */
export const MARKER = '.storydiff-folder';
const MARKER_TEXT = 'storydiff made this folder, and empties it on its next run.\n';

/** A screenshot, a diff image or a snapshot: `<story id>__[<device>__]<theme>[.before].png` (or .webp). 0.7.0 took any theme name. */
const STORY_FILE = /__.+\.(png|webp|snapshot\.json)$/;
const OTHER_FILES = new Set([
  'manifest.json',
  'cache.json',
  'report.json',
  'review.json',
  'storydiff-report.html',
  'storybook',
  'a11y.json',
  'metro.log',
  'failure.png',
  'stuck-screen.png',
  '.DS_Store',
]);

/** The entries of a list in a JSON file; none when there is no such file or list. */
function listIn(file: string, pick: (json: unknown) => unknown): unknown[] {
  try {
    const list = pick(JSON.parse(fs.readFileSync(file, 'utf8')));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Whether all of these can be files of an older storydiff, by their names. */
const areNamedLikeOutput = (names: string[]): boolean =>
  names.every((name) => STORY_FILE.test(name) || OTHER_FILES.has(name) || name.startsWith('crash-'));

/**
 * Whether a folder without a marker holds the output of an older storydiff and nothing else. Names
 * alone prove nothing (`hero__dark.png` can be anyone's): the manifest or the report must be there
 * too, with stories in it.
 */
function isOldOutput(dir: string, names: string[]): boolean {
  if (!areNamedLikeOutput(names)) return false;
  const stories = [
    ...listIn(path.join(dir, 'manifest.json'), (json) => json),
    ...listIn(path.join(dir, 'report.json'), (json) => (isRecord(json) ? json.items : undefined)),
  ];
  return stories.some((story) => typeof story === 'object' && story !== null && 'id' in story && 'theme' in story);
}

/** Fails when `dir` is a link, also one that leads nowhere: a commit can have it, and it can lead to any folder of the user's. */
export const refuseLink = (dir: string) =>
  attempt(() => {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(
        `${dir} is a symbolic link, which storydiff does not follow: it writes to that folder and removes from it. Remove the link.`,
      );
  });

/** Fails when `dir` holds something that storydiff did not put there. */
export const checkFolder = (dir: string) =>
  attempt(() => {
    const stat = fs.statSync(dir, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory()) throw new Error(`${dir} is a file, and storydiff needs a folder there. Pass another --out folder.`);
    const names = fs.readdirSync(dir);
    if (!names.length || names.includes(MARKER) || isOldOutput(dir, names)) return;
    const listed = names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
    const unfinished = areNamedLikeOutput(names)
      ? ' They can also be what a run of an older version of storydiff left when it was killed: then remove the folder.'
      : '';
    throw new Error(
      `${dir} has files that storydiff did not write (${listed}). storydiff replaces that folder on every run, so it stops here ` +
        `instead of deleting them. Pass another --out folder (the default is .storydiff), or move the files away.${unfinished}`,
    );
  });

const remove = (dir: string) => attempt(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Remove a folder that storydiff made; fails, and removes nothing, when it holds anything else. */
export const removeFolder = (dir: string) => Effect.andThen(checkFolder(dir), remove(dir));

/** The error for a folder that nothing can be written to. */
const cannotWrite = (dir: string) => (e: Failure) =>
  new Failure({ message: `storydiff cannot write to ${dir}: ${e.message}. Pass another --out folder.`, cause: e });

/** The error code of node:fs, when that is what failed. */
export const codeOf = ({ cause }: Failure): unknown => (cause instanceof Error && 'code' in cause ? cause.code : undefined);

/** Write a file unless something has that name: a link that leads nowhere counts too, and is not followed. */
const writeNew = (file: string, text: string) =>
  Effect.catchIf(
    attempt(() => fs.writeFileSync(file, text, { flag: 'wx' })),
    (e) => codeOf(e) === 'EEXIST',
    () => Effect.void,
  );

/**
 * Make `dir` when it is not there, and have git ignore all of it, so that no project has to: with a
 * .gitignore inside it, as pytest and ruff do. A folder of the user's (`--out .`) gets none.
 */
export const makeWorkFolder = Effect.fnUntraced(function* (dir: string) {
  const isNew = yield* attempt(() => fs.mkdirSync(dir, { recursive: true }) !== undefined);
  if (isNew || path.basename(dir) === WORK_FOLDER) yield* writeNew(path.join(dir, '.gitignore'), '*\n');
});

const mark = (dir: string): void => fs.writeFileSync(path.join(dir, MARKER), MARKER_TEXT);

/** An empty folder at `dir`, marked as storydiff's, in place of the one an earlier run left there. */
export const resetFolder = (dir: string) =>
  Effect.andThen(
    checkFolder(dir),
    attempt(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      mark(dir);
    }).pipe(Effect.mapError(cannotWrite(dir))),
  );

/** One try of replaceFolder(): where the earlier result is now. It fails when another run moves `to` in the middle of it. */
const swapIn = Effect.fnUntraced(function* (from: string, to: string) {
  const old = `${from}.old-${crypto.randomBytes(4).toString('hex')}`;
  yield* checkFolder(to);
  yield* attempt(() => {
    if (fs.existsSync(to)) fs.renameSync(to, old);
    fs.renameSync(from, to);
  }).pipe(Effect.tapError(() => remove(old)));
  return old;
});
/** What that fails with. The errors of checkFolder itself have no code. */
const isRace = (e: Failure): boolean => ['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM'].some((code) => code === codeOf(e));

/**
 * Move `from` to where the result of an earlier run is, in one step for whoever reads there. Another
 * run can do the same at the same moment: the last one stays.
 */
export const replaceFolder = (from: string, to: string): Effect.Effect<void, Failure> =>
  attempt(() => fs.mkdirSync(path.dirname(to), { recursive: true })).pipe(
    Effect.andThen(Effect.retry(swapIn(from, to), { times: 99, while: isRace })),
    Effect.flatMap(remove), // not in a try: when it failed there, the next one would remove the new result
    Effect.catchIf(
      (e) => codeOf(e) === 'EXDEV',
      Effect.fnUntraced(function* () {
        // On another volume (a mounted cache folder, say): moved there first, then into place in one step.
        const near = `${to}.new-${crypto.randomBytes(4).toString('hex')}`;
        yield* attempt(() => {
          // The marker first: when this is stopped halfway, what is left is still storydiff's to remove.
          fs.mkdirSync(near);
          mark(near);
          fs.cpSync(from, near, { recursive: true, verbatimSymlinks: true }); // or its links lead back to `from`
        });
        yield* remove(from);
        yield* replaceFolder(near, to);
      }),
    ),
    Effect.uninterruptible,
  );

const RUN_FOLDER = /^run-(\d+)-[0-9a-f]{8}$/;

/** The folders in `dir` whose process, as `pattern` finds it in their names, has ended. */
const leftFolders = (dir: string, pattern: RegExp, hasEnded = (pid: number) => !isRunning(pid)) =>
  attempt(() =>
    fs.readdirSync(dir).filter((name) => {
      const pid = Number(pattern.exec(name)?.[1]);
      return pid && hasEnded(pid) && fs.existsSync(path.join(dir, name, MARKER));
    }),
  );

/**
 * A folder in `work` for this run alone, so that two at once do not write over each other. It is
 * removed when the scope closes; those of runs that were killed before that are removed here.
 */
export const makeRunFolder = Effect.fnUntraced(function* (work: string) {
  if (path.basename(work) === WORK_FOLDER) yield* refuseLink(work); // a link with another name is there because --out names it
  if (yield* attempt(() => fs.statSync(work, { throwIfNoEntry: false })?.isDirectory() === false))
    return yield* new Failure({
      message: `${work} is a file, and storydiff needs a folder there. Move it away, or pass another --out folder.`,
    });
  yield* Effect.mapError(makeWorkFolder(work), cannotWrite(work));
  // This run has no folder yet: one with its pid is of a run that had the same one, as in a new container.
  const left = yield* leftFolders(work, RUN_FOLDER, (pid) => pid === process.pid || !isRunning(pid));
  const dir = path.join(work, `run-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  yield* Effect.acquireRelease(resetFolder(dir), () => Effect.ignore(remove(dir)));
  // Another run that starts now can be removing them too.
  for (const name of left) yield* Effect.ignore(removeFolder(path.join(work, name)));
  return dir;
});

/** How many reports of ended reviews stay: whoever reads the `--json` result still finds its pictures. */
const KEPT_REVIEWS = 3;
/** When the review started, and its process: 2026-12-22T14-01-22-4711. */
const REVIEW_FOLDER = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(\d+)$/;

/** Where this run, a review, puts its report. */
export const reviewFolder = (work: string): string =>
  path.join(work, 'reviews', `${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}-${process.pid}`);

/** Remove the reports of the reviews that have ended, but the newest. */
export const removeOldReviews = Effect.fnUntraced(function* (work: string) {
  const reviews = path.join(work, 'reviews');
  const ended = yield* leftFolders(reviews, REVIEW_FOLDER);
  for (const name of ended.toSorted().slice(0, -KEPT_REVIEWS)) yield* Effect.ignore(removeFolder(path.join(reviews, name)));
});

/**
 * Copy a folder into this run's own, where no other run changes it. (Where the disk can, the copies share their blocks.)
 * Links in it, or `from` itself when it is one, must not lead back to the original: one to a file of the folder leads
 * to the copy of that file. Any other leads where it did, and the servers refuse it as they do in the original.
 */
export const copyFolder = (from: string, to: string, isWanted: (file: string) => boolean = () => true) =>
  attempt(() => {
    const root = fs.realpathSync(from);
    fs.cpSync(root, to, {
      recursive: true,
      mode: fs.constants.COPYFILE_FICLONE,
      filter: (source, copy) => {
        if (!isWanted(source)) return false;
        if (!fs.lstatSync(source).isSymbolicLink()) return true;
        if (!fs.existsSync(source)) return false; // it leads nowhere
        const target = fs.realpathSync(source);
        const inFolder = path.relative(root, target);
        const isInFolder = inFolder !== '..' && !inFolder.startsWith(`..${path.sep}`) && !path.isAbsolute(inFolder);
        fs.symlinkSync(isInFolder ? path.relative(path.dirname(copy), path.join(to, inFolder)) || '.' : target, copy);
        return false;
      },
    });
  });
