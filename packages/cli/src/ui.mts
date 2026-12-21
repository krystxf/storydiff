// Finds the shared design files of packages/ui and turns them into what the report inlines.
// From a checkout (packages/cli/src/*.mts, the GitHub Action) they are in ../../ui, that is
// packages/ui; in the npm package (dist/*.mjs) `npm run build` copied them to dist/ui.
import fs from 'node:fs';
import path from 'node:path';

const folder = [path.join(import.meta.dirname, 'ui'), path.join(import.meta.dirname, '..', '..', 'ui')].find((d) =>
  fs.existsSync(path.join(d, 'tokens.css')),
);

/** The text of a file of packages/ui. */
export function uiFile(name: 'tokens.css' | 'grain.css' | 'wordmark.css' | 'shapes.js'): string {
  if (!folder) throw new Error('packages/ui not found (neither dist/ui nor packages/ui next to packages/cli)');
  return fs.readFileSync(path.join(folder, name), 'utf8');
}

/** The report's stylesheet: the shared tokens, grain and wordmark font, then the report's own rules. */
export const reportCss = (own: string): string => `${uiFile('tokens.css')}${uiFile('grain.css')}${uiFile('wordmark.css')}${own}`;

/**
 * The report's script: shapes.js ahead of it, as a script instead of a module. Its `export`
 * keywords are dropped and it runs in its own function, so only `shapes` is visible to the report.
 */
export const reportJs = (own: string): string =>
  `const { shapes: SHAPES } = (() => {\n${uiFile('shapes.js').replace(/^export /gm, '')}\nreturn { shapes };\n})();\n${own}`;
