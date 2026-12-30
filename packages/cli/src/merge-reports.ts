// Joins what the capture jobs of one workflow run left (`mode: capture` of the action) into one report:
// .storydiff/parts, as GitHub downloads the artifacts, becomes .storydiff/out. A job that failed ends this
// one too, so that a report without its stories turns nothing green.
//
// This job can write to the pull request, and code of the pull request made the parts: of each only the
// regular files right in its folder are read, and never a path or a link that a report names.
//
//   node merge-reports.ts
//
// Env: NEEDS   how the jobs before this one ended: toJSON(needs) of the workflow

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Schema from 'effect/Schema';

import { decodeJson, readJson } from './lib.ts';
import { fail } from './messages.ts';
import { quoted } from './report-check.ts';
import { reportSchema, type Report } from './report.ts';
import { attempt, runMain } from './runtime.ts';

const PARTS = '.storydiff/parts';
/** What the jobs of this run saved for its reviews: a job without a mode does, and this one in an earlier attempt. */
const SAVED = '.storydiff/reports';
const OUT = '.storydiff/out';

/** The regular files right in a folder, with a name as storydiff makes them (safe() in lib.ts): another could write into the log. */
const filesIn = (dir: string) =>
  attempt(
    () => new Set(fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isFile() && /^[\w.-]+$/.test(f.name) ? [f.name] : []))),
  );

/** The report in a folder that GitHub downloaded. */
const readReport = Effect.fnUntraced(function* <S extends Schema.ConstraintDecoder<unknown>>(dir: string, schema: S) {
  if (!(yield* filesIn(dir)).has('report.json')) return yield* fail(`${quoted(dir)} has no report.json`);
  return yield* Effect.mapError(readJson(path.join(dir, 'report.json'), schema), ({ message }) => fail(quoted(message)));
});
/** A saved report of one platform has it at the top, one that was joined does not. */
const savedSchema = Schema.Struct({ platform: Schema.optionalKey(Schema.String) });

const needsSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ result: Schema.Literals(['success', 'failure', 'cancelled', 'skipped']) }),
);

/** Whether a job was skipped. Fails when one did not end well, or when nobody told. */
const checkJobs = Effect.gen(function* () {
  const jobs = Object.entries(yield* decodeJson('The input `needs`', process.env.NEEDS || '{}', needsSchema));
  if (!jobs.length) {
    const line = 'needs: ${{ toJSON(needs) }}';
    return yield* fail(
      `A job with \`mode: report\` has to know how the capture jobs ended: list them in the \`needs\` of the job, and give the action \`${line}\`.`,
    );
  }
  const failed = jobs.flatMap(([job, { result }]) => (result === 'failure' || result === 'cancelled' ? [job] : []));
  if (failed.length) return yield* fail(`No report, because its stories would be missing: ${failed.join(', ')} did not succeed.`);
  return jobs.some(([, { result }]) => result === 'skipped');
});

/** The folder of each part: the last one of a job that ran again. */
const findParts = attempt((): string[] => {
  if (!fs.existsSync(PARTS)) return [];
  const folders = fs.readdirSync(PARTS, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? [f.name] : []));
  // One artifact alone gets no folder of its own.
  if (!folders.length || fs.existsSync(path.join(PARTS, 'report.json'))) return [PARTS];
  const parts = folders.map((folder) => {
    const [, job = folder, runAttempt = 0] = /^(.+)-\d*-(\d+)$/.exec(folder) ?? []; // the number between them is only of this one
    return { job, runAttempt: Number(runAttempt), dir: path.join(PARTS, folder) };
  });
  const last = new Map<string, (typeof parts)[number]>();
  for (const part of parts.toSorted((a, b) => a.runAttempt - b.runAttempt)) {
    if (last.get(part.job)?.runAttempt === part.runAttempt)
      throw new Error(
        `Two jobs left the same part, ${quoted(part.job)}. A workflow that is called twice does that: call it once, with a matrix in it.`,
      );
    last.set(part.job, part);
  }
  return [...last.values()].map(({ dir }) => dir);
});

/** The report of a part, with its platform and its number in the names, and its images copied to the joined report. */
const takePart = Effect.fnUntraced(function* (dir: string, number: number) {
  const { platform, ...part } = yield* readReport(dir, reportSchema);
  if (!platform) return yield* fail(`${quoted(dir)} does not say its platform`);
  const files = yield* filesIn(dir);
  // The number and not the platform: with the longest id, a name has no space for more.
  const nameOf = (file: string): string => `${number}-${file}`;
  const renamed = (names: Record<string, string | undefined>): Record<string, string> =>
    Object.fromEntries(
      Object.entries(names).map(([side, file = '']) => {
        if (!files.has(file)) throw new Error(`${quoted(dir)} names a file that it does not have: ${quoted(file)}`);
        return [side, nameOf(file)];
      }),
    );
  const named = <T extends { id: string; key: string; title: string }>(story: T): T => ({
    ...story,
    id: `${platform}__${story.id}`,
    key: `${platform}__${story.key}`,
    title: `${platform}/${story.title}`,
  });
  const items = yield* attempt(() =>
    part.items.map(({ images, snapshots, ...item }) => ({
      ...named(item),
      platform,
      ...(images && { images: renamed(images) }),
      ...(snapshots && { snapshots: renamed(snapshots) }),
    })),
  );
  const disk = yield* FileSystem;
  files.delete('report.json');
  yield* Effect.forEach(files, (file) => disk.copyFile(path.join(dir, file), path.join(OUT, nameOf(file))), { concurrency: 8 });
  return { ...part, platform, items, errors: (part.errors ?? []).map(named) };
});

const mergeReports = Effect.gen(function* () {
  const disk = yield* FileSystem;
  const joined = path.join(OUT, 'report.json');
  yield* disk.makeDirectory(OUT, { recursive: true });
  // A review takes what this run saved last. When this job fails, that is no report, and not one of another job or an
  // earlier attempt. It keeps the platform: "Re-run failed jobs" does not run the job again that saved a report.
  const { platform } = fs.existsSync(SAVED) ? yield* readReport(SAVED, savedSchema) : {};
  yield* disk.writeFileString(joined, JSON.stringify({ platform }));
  if (platform)
    return yield* fail('A job of this run made a report of its own. Give the action `mode: capture` in every job that takes screenshots.');
  const isSkipped = yield* checkJobs;
  const folders = yield* findParts;
  if (!folders.length && !isSkipped)
    return yield* fail('No job of this run left screenshots. Give the action `mode: capture` in the jobs that take them.');

  const parts = yield* Effect.forEach(folders, takePart);
  const items = parts.flatMap((part) => part.items);
  const errors = parts.flatMap((part) => part.errors);
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  const keys = new Set<string>();
  for (const { key, status } of items) {
    if (keys.has(key))
      return yield* fail(
        `Two jobs have the story ${quoted(key)}, and the report could show only one of them. Rename it in one of them, or give one of the Storybooks a \`titlePrefix\`.`,
      );
    keys.add(key);
    totals[status]++;
  }
  const a11y = parts.flatMap((part) => part.a11yTotals ?? []);
  const sum = (field: 'stories' | 'violations' | 'new'): number => a11y.reduce((all, part) => all + part[field], 0);
  const devices = new Map(parts.flatMap((part) => part.devices ?? []).map((device) => [device.name, device]));
  const notes = parts.flatMap(({ platform, a11yNote }) => (a11yNote ? `${platform}: ${a11yNote}` : []));
  const lockfiles = [...new Set(parts.flatMap((part) => part.changedLockfiles ?? []))];
  const report: Report = {
    ...(devices.size && { devices: [...devices.values()] }),
    ...(notes.length && { a11yNote: [...new Set(notes)].join(' ') }),
    ...(lockfiles.length && { changedLockfiles: lockfiles }),
    totals,
    ...(a11y.length && { a11yTotals: { stories: sum('stories'), violations: sum('violations'), new: sum('new') } }),
    items,
    ...(errors.length && { errors }),
    minPixels: 0, // each job had its own
    threshold: 0,
  };
  yield* disk.writeFileString(joined, JSON.stringify(report, null, 2));
  console.log(`joined ${parts.length} part${parts.length === 1 ? '' : 's'}: ${parts.map(({ platform }) => platform).join(', ') || 'none'}`);
});

runMain(mergeReports);
