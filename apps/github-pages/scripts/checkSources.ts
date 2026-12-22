// Finds the shared components whose classes Tailwind does not look for: the site imports them from
// packages/ui, but no @source of its stylesheet names their file. Their HTML would be right and their
// styles silently missing, so astro.config.ts fails the build on them.
import fs from 'node:fs';
import path from 'node:path';

import { listFiles } from './checkLinks.ts';

const UI = path.resolve(import.meta.dirname, '..', '..', '..', 'packages', 'ui');
/** What the site imports the components from, and the file that exports them. */
const ENTRIES = new Map([
  ['@storydiff/ui/react', path.join(UI, 'react', 'index.ts')],
  ['@storydiff/ui/react/site', path.join(UI, 'react', 'site', 'index.ts')],
]);

/** The names and the module of every `import { … } from '…'` and `export { … } from '…'`. */
const listImports = (file: string): { names: string[]; from: string }[] =>
  [...fs.readFileSync(file, 'utf8').matchAll(/\b(?:import|export) \{([^}]*)\} from '([^']+)'/g)].map(([, names, from]) => ({
    names: names.split(',').map((name) => name.trim().split(' as ')[0]),
    from,
  }));

/** The .tsx files behind an import: the component's own, and those of the components it is made of. */
const listComponentFiles = (importer: string, names: readonly string[], from: string): string[] => {
  const entry = ENTRIES.get(from);
  if (entry) {
    return listImports(entry)
      .filter((exported) => exported.names.some((name) => names.includes(name)))
      .flatMap((exported) => listComponentFiles(entry, exported.names, exported.from));
  }
  const file = path.resolve(path.dirname(importer), from);
  if (!file.startsWith(UI) || !file.endsWith('.tsx')) return [];
  return [file, ...listImports(file).flatMap((inner) => listComponentFiles(file, inner.names, inner.from))];
};

/** Every shared component used in `src` that no @source of `stylesheet` covers, as a path in packages/ui. */
export const findMissingSources = (src: string, stylesheet: string): string[] => {
  const sources = [...fs.readFileSync(stylesheet, 'utf8').matchAll(/^@source "([^"]+)";/gm)].map(([, glob]) =>
    path.resolve(path.dirname(stylesheet), glob),
  );
  const used = listFiles(src).flatMap((file) => listImports(file).flatMap(({ names, from }) => listComponentFiles(file, names, from)));
  return [...new Set(used)].filter((file) => !sources.some((glob) => path.matchesGlob(file, glob))).map((file) => path.relative(UI, file));
};
