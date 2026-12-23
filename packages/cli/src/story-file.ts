// Which file of the repository each story comes from, for CODEOWNERS. Storybook's index.json names it
// (importPath) from the folder Storybook ran in, and does not say which folder that is.
//
// The folder is found from the files of the checked-out commit alone, as the pull request controls all
// else that could tell: the workflow's static-dir and build-command, and what the builds write. When
// two folders fit equally well, no file is recorded. So files of the same names elsewhere can hide a
// story's file and not replace it, unless the index has stories without a regular file in the commit
// (generated ones, links, submodules) and another folder has files for more of the index than the right one.

import path from 'node:path';

import * as Effect from 'effect/Effect';

import { git } from './git.ts';
import { isRepositoryPath } from './report-check.ts';

/** The regular files of the commit that `checkout` is on. No links: who owns one need not own the file behind it. */
const filesOfCommit = (checkout: string) =>
  Effect.map(git(['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], checkout), (printed) =>
    (printed ?? '')
      .split('\0')
      .flatMap((line) => /^100\d+ blob \w+\t(.+)$/s.exec(line)?.[1] ?? [])
      .filter(isRepositoryPath),
  );

/** A folder and those above it, up to the root. */
const upFrom = (folder: string): string[] => (folder === '.' ? [folder] : [folder, ...upFrom(path.posix.dirname(folder))]);

const quoted = (value: unknown): string =>
  JSON.stringify(value)
    .slice(0, 100)
    .toWellFormed()
    .replace(/\p{Cc}/gu, ' ');

/**
 * The file of each story, by story id, from the repository's root and in the form of isRepositoryPath().
 * Takes every story of the index, ignored ones too: the more it knows, the surer the folder. A story
 * whose file is not known is left out, with a warning when the index names one.
 */
export const storyFiles = Effect.fnUntraced(function* (stories: readonly { id: string; importPath?: unknown }[], checkout: string) {
  const claims = [...new Set(stories.map((s) => s.importPath).filter((claim) => claim !== undefined))];
  const paths = claims.filter(
    (claim): claim is string => typeof claim === 'string' && claim.length <= 4096 && !path.posix.isAbsolute(claim),
  );
  const tracked = new Set(paths.length ? yield* filesOfCommit(checkout) : []);
  let best: Map<unknown, string>[] = [];
  let most = 1;
  for (const folder of new Set([...tracked].map((file) => path.posix.dirname(file)).flatMap(upFrom))) {
    const found = new Map<unknown, string>();
    for (const claim of paths) {
      const file = path.posix.join(folder, claim);
      if (tracked.has(file)) found.set(claim, file);
    }
    if (found.size > most) best = [];
    if (found.size < most) continue;
    most = found.size;
    best.push(found);
  }
  const files = new Map([...(best[0] ?? [])].filter(([claim, file]) => best.every((found) => found.get(claim) === file)));
  const unknown = claims.filter((claim) => !files.has(claim));
  if (unknown.length) {
    const more = unknown.length > 3 ? ` and ${unknown.length - 3} more` : '';
    console.warn(
      `  ! no file is recorded for the stories of ${unknown.slice(0, 3).map(quoted).join(', ')}${more}: ` +
        'not a file of the commit, or several folders have one of that name',
    );
  }
  return new Map<string, string>(
    stories.flatMap(({ id, importPath }) => {
      const file = files.get(importPath);
      return file === undefined ? [] : [[id, file]];
    }),
  );
});
