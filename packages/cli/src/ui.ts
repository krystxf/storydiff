// Finds the shared design files of packages/ui and turns them into what the report inlines.
// From a checkout (packages/cli/src/*.ts, the GitHub Action) they are in ../../ui, that is
// packages/ui; in the npm package (dist/*.js) `npm run build` copied them to dist/ui, with
// shapes.ts compiled to shapes.js.
import fs from 'node:fs';
// The default import, not `{ stripTypeScriptTypes }`: the npm package runs on Node 20, which does
// not have it (and never needs it, see shapesJs).
import module from 'node:module';
import path from 'node:path';

const folder = [path.join(import.meta.dirname, 'ui'), path.join(import.meta.dirname, '..', '..', 'ui')].find((d) =>
  fs.existsSync(path.join(d, 'tokens.css')),
);

/** The text of a file of packages/ui. */
export function uiFile(name: 'tokens.css' | 'grain.css' | 'wordmark.css' | 'shapes.ts' | 'shapes.js'): string {
  if (!folder) throw new Error('packages/ui not found (neither dist/ui nor packages/ui next to packages/cli)');
  return fs.readFileSync(path.join(folder, name), 'utf8');
}

/**
 * packages/ui/shapes.ts as JavaScript. The npm package has it compiled (dist/ui/shapes.js, made by
 * `npm run build`). A checkout has only the TypeScript: its types are removed by Node's own type
 * stripper, the one that runs these scripts from source (Node 22.18 or later, which has
 * module.stripTypeScriptTypes). It replaces each type with spaces, so the code is unchanged.
 */
export function shapesJs(): string {
  if (folder && fs.existsSync(path.join(folder, 'shapes.ts'))) {
    if (typeof module.stripTypeScriptTypes !== 'function') {
      throw new Error(`Node ${process.version} cannot remove the types of packages/ui/shapes.ts: running from source needs Node 22.18 or later`);
    }
    return module.stripTypeScriptTypes(uiFile('shapes.ts'));
  }
  return uiFile('shapes.js');
}

/** The report's stylesheet: the shared tokens, grain and wordmark font, then the report's own rules. */
export const reportCss = (own: string): string => `${uiFile('tokens.css')}${uiFile('grain.css')}${uiFile('wordmark.css')}${own}`;

/**
 * The report's script: the shapes ahead of it, as a script instead of a module. Their `export`
 * keywords are dropped and they run in their own function, so only `shapes` is visible to the report.
 */
export const reportJs = (own: string): string =>
  `const { shapes: SHAPES } = (() => {\n${shapesJs().replace(/^export /gm, '')}\nreturn { shapes };\n})();\n${own}`;
