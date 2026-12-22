// Which file of the repository each story comes from, for CODEOWNERS. Storybook's index.json names it
// (importPath) from the folder Storybook ran in; report.json has it from the repository's root.
//
// The index is made by the build of the pull request, so what it says is only a claim: a path counts
// when it is a regular file that git lists in the checkout the stories were built from. A link counts
// for nothing, because who owns the link need not own the file behind it.

import fs from 'node:fs';
import path from 'node:path';

import { git } from './git.ts';
import { isRepositoryPath } from './report-check.ts';

type Sources = {
  stories: readonly { id: string; importPath?: unknown }[];
  /** The folder that the command which made the index ran in. */
  ranIn: string;
  /**
   * The folder that a web build wrote to: a command that runs in the root can build the Storybook of a
   * package (`pnpm --filter web …`), and then this is the only trace of the package.
   */
  builtTo?: string;
};

/** A folder's repository, and its path in it (empty for the root); null outside a repository. */
function placeOf(folder: string): { root: string; at: string } | null {
  const [root, prefix = ''] = git(['rev-parse', '--show-toplevel', '--show-prefix'], folder)?.split('\n') ?? [];
  return root ? { root, at: prefix.replace(/\/$/, '') } : null;
}

/** The folder and every one above it, up to the root. */
function upFrom(at: string): string[] {
  const names = at.split('/');
  return [...names.map((_, i) => names.slice(0, names.length - i).join('/')), ''];
}

/** The files that git lists in the checkout: tracked, or new and not ignored. */
function repositoryFiles(root: string): (file: string) => boolean {
  const listed = new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root)?.split('\0'));
  return (file) => {
    if (!isRepositoryPath(file) || !listed.has(file)) return false;
    const onDisk = path.join(root, file);
    return fs.existsSync(onDisk) && fs.lstatSync(onDisk).isFile();
  };
}

const quoted = (value: unknown): string =>
  JSON.stringify(value)
    .slice(0, 100)
    .toWellFormed()
    .replace(/\p{Cc}/gu, ' ');

/**
 * The file of each story, by story id, from the repository's root and in the form of isRepositoryPath().
 * A story without one is left out: with a warning when the index names something else.
 */
export function storyFiles({ stories, ranIn, builtTo }: Sources): Map<string, string> {
  const claims = [...new Set(stories.map((s) => s.importPath).filter((claim) => claim !== undefined))];
  const files = new Map<unknown, string>();
  const run = claims.length ? placeOf(ranIn) : null;
  if (run) {
    const isFile = repositoryFiles(run.root);
    const built = builtTo === undefined ? null : placeOf(path.dirname(builtTo));
    const folders = new Set([...(built?.root === run.root ? upFrom(built.at) : []), run.at]);
    // One folder for the whole index: the one where most of its files are. Looking for each file on its
    // own would give a generated story the file of the same name in a folder further up.
    let best = files;
    for (const folder of folders) {
      const found = new Map<unknown, string>();
      for (const claim of claims) {
        if (typeof claim !== 'string' || path.posix.isAbsolute(claim)) continue;
        const file = path.posix.join(folder, claim);
        if (isFile(file)) found.set(claim, file);
      }
      if (found.size > best.size) best = found;
    }
    for (const [claim, file] of best) files.set(claim, file);
  }
  const unknown = claims.filter((claim) => !files.has(claim));
  if (unknown.length) {
    const more = unknown.length > 3 ? ` and ${unknown.length - 3} more` : '';
    console.warn(
      `  ! no file is recorded for the stories of ${unknown.slice(0, 3).map(quoted).join(', ')}${more}: not a file of the repository`,
    );
  }
  return new Map(
    stories.flatMap(({ id, importPath }) => {
      const file = files.get(importPath);
      return file === undefined ? [] : [[id, file]];
    }),
  );
}
