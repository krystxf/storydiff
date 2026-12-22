// The report and the website share packages/ui: the report inlines it, the npm package ships it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { shapes } from '../../ui/shapes.ts';
import { root, withBuildLock } from './helpers.ts';

const NODE = ['--disable-warning=ExperimentalWarning'];
const EMPTY_REPORT = { totals: { changed: 0, added: 0, removed: 0, unchanged: 0 }, items: [], minPixels: 0, threshold: 0 };

/** An empty report made by `script` (src/html-report.ts or dist/html-report.js), as HTML. */
function emptyReport(script: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-ui-'));
  try {
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(EMPTY_REPORT));
    const out = path.join(dir, 'report.html');
    const r = spawnSync(process.execPath, [...NODE, script, '--report', path.join(dir, 'report.json'), '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return fs.readFileSync(out, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The SHAPES the report's script sees: its inlined block of packages/ui/shapes.ts, run on its own. */
function inlinedShapes(html: string): unknown {
  const start = html.indexOf('const { shapes: SHAPES } = (() => {');
  const end = html.indexOf('})();', start);
  assert.ok(start >= 0 && end > start, 'the shapes block is in the report');
  // As JSON: an object made in another realm never deep-equals one of ours.
  return JSON.parse(vm.runInNewContext(`${html.slice(start, end + '})();'.length)}\nJSON.stringify(SHAPES);`) as string);
}

describe('packages/ui', () => {
  it('is inlined into the report once: tokens, grain and shapes', () => {
    const html = emptyReport(path.join(root, 'src', 'html-report.ts'));
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    const count = (s: string, needle: string) => s.split(needle).length - 1;
    assert.equal(count(css, '--primary: oklch(48%'), 1, 'light --primary defined once');
    assert.equal(count(css, '--primary: oklch(82%'), 1, 'dark --primary defined once');
    assert.equal(count(css, '--grain-strength: 0.22'), 1);
    assert.equal(count(html, 'function polygon('), 1, 'shapes.ts inlined once');
    assert.ok(!/^export /m.test(html), 'no export left in the inlined script');
    // From a checkout the types of shapes.ts are stripped at run time: the script must still make the same shapes.
    assert.deepEqual(inlinedShapes(html), shapes);
  });

  it('is in the npm package under dist/ui', () =>
    withBuildLock(() => {
      const built = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
      assert.equal(built.status, 0, built.stderr);
      const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
      assert.equal(packed.status, 0, packed.stderr);
      // npm 10 prints an array of packages, npm 12 an object keyed by package name.
      const listing = JSON.parse(packed.stdout) as unknown;
      const entry = (Array.isArray(listing) ? listing[0] : Object.values(listing as object)[0]) as { files: { path: string }[] };
      const files = entry.files.map((f) => f.path);
      for (const f of ['tokens.css', 'grain.css', 'wordmark.css', 'shapes.js']) assert.ok(files.includes(`dist/ui/${f}`), `dist/ui/${f}`);
      assert.ok(files.includes('dist/ui.js'));
      // The package inlines the compiled dist/ui/shapes.js: the same shapes as the source.
      assert.deepEqual(inlinedShapes(emptyReport(path.join(root, 'dist', 'html-report.js'))), shapes);
    }));
});
