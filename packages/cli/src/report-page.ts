// Finds the built report viewer (packages/viewer, built by `pnpm --filter @storydiff/viewer run build`) and
// fills its page. From a checkout (packages/cli/src/*.ts, the GitHub Action, which runs without a
// build step) it is the copy committed in packages/cli/viewer-dist; in the npm package (dist/*.js)
// the package's build (prepack) copied it to dist/viewer.
import fs from 'node:fs';
import path from 'node:path';

const FILES = ['report.html', 'viewer.css', 'viewer.js'] as const;
type ViewerFile = (typeof FILES)[number];

const folder = [path.join(import.meta.dirname, 'viewer'), path.join(import.meta.dirname, '..', 'viewer-dist')].find((d) =>
  FILES.every((f) => fs.existsSync(path.join(d, f))),
);

/** The text of a file of the built viewer. */
function viewerFile(name: ViewerFile): string {
  if (!folder)
    throw new Error(
      'The report viewer is not built (neither dist/viewer nor viewer-dist next to src): pnpm --filter @storydiff/viewer run build',
    );
  return fs.readFileSync(path.join(folder, name), 'utf8');
}

export type ReportPage = {
  title: string;
  /** The report's data as JSON. */
  json: string;
};

/**
 * The report: the viewer's page with its stylesheet, script and data inlined. Replacement functions,
 * so that `$` in the bundle or the data is never read as a pattern. The viewer's build makes sure
 * that the bundle never closes its own element; "<" in the data is escaped so that no story name can
 * close the script element either.
 */
export function reportPage({ title, json }: ReportPage): string {
  const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return viewerFile('report.html')
    .replace('__TITLE__', () => escapeHtml(title))
    .replace('/*__CSS__*/', () => viewerFile('viewer.css'))
    .replace('/*__JS__*/', () => viewerFile('viewer.js'))
    .replace('"__DATA__"', () => json.replace(/</g, '\\u003c'));
}
