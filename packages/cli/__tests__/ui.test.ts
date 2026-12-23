/* oxlint-disable typescript/no-unsafe-type-assertion */
// The report and the website share packages/ui: the report gets it through the viewer's bundle
// (packages/cli/viewer, built into packages/cli/viewer-dist), and the npm package ships that bundle.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { chromium, type Browser } from 'playwright';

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

describe('packages/ui', () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch();
  });
  after(() => browser.close());

  /** The shapes the report's page uses: the `--shape-*` properties its script sets. */
  async function pageShapes(html: string): Promise<Record<string, string>> {
    const page = await browser.newPage();
    try {
      // Offline: the wordmark font is the only thing a report loads.
      await page.route(/^https?:/, (route) => route.abort());
      await page.setContent(html);
      const names = Object.keys(shapes);
      return await page.evaluate(
        (list) => Object.fromEntries(list.map((name) => [name, document.documentElement.style.getPropertyValue(`--shape-${name}`)])),
        names,
      );
    } finally {
      await page.close();
    }
  }

  it('is inlined into the report once: tokens, grain and shapes', async () => {
    const html = emptyReport(path.join(root, 'src', 'html-report.ts'));
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    const count = (s: string, needle: string) => s.split(needle).length - 1;
    // The stylesheet is minified by the viewer's build.
    assert.equal(count(css, '--primary:oklch(48%'), 1, 'light --primary defined once');
    assert.equal(count(css, '--primary:oklch(82%'), 1, 'dark --primary defined once');
    assert.equal(count(css, '--grain-strength:.22'), 1);
    assert.equal(count(html, '<script type="application/json" id="report-data">'), 1, 'the data');
    assert.ok(!/^export /m.test(html), 'no module syntax in the inlined script');
    // The page makes the same shapes as packages/ui/shapes.ts.
    assert.deepEqual(await pageShapes(html), shapes);
  });

  it('points to the licences of the code it bundles, in every report', () => {
    const html = emptyReport(path.join(root, 'src', 'html-report.ts'));
    assert.match(html, /<script>\n\/\*! storydiff report viewer\. [^*]*see THIRD-PARTY-NOTICES\.txt \*\//);
    const notices = fs.readFileSync(path.join(root, 'viewer-dist', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    for (const name of ['react', 'react-dom', 'scheduler', '@radix-ui/react-dialog', 'cmdk', 'clsx', 'tailwindcss']) {
      assert.match(notices, new RegExp(`^- ${name.replace('/', '\\/')} \\d+\\.\\d+\\.\\d+ \\(MIT\\)$`, 'm'), name);
    }
    assert.match(notices, /^Copyright \(c\) Meta Platforms, Inc\. and affiliates\.$/m);
    assert.doesNotMatch(notices, /\/Users\/|\/home\/|[A-Z]:\\/, 'no paths of the machine that built it');
  });

  it('is in the npm package under dist/viewer', async () => {
    const { files, html } = withBuildLock(() => {
      const built = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
      assert.equal(built.status, 0, built.stderr);
      const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
      assert.equal(packed.status, 0, packed.stderr);
      // npm 10 prints an array of packages, npm 12 an object keyed by package name.
      const listing = JSON.parse(packed.stdout) as unknown;
      const entry = (Array.isArray(listing) ? listing[0] : Object.values(listing as object)[0]) as { files: { path: string }[] };
      return { files: entry.files.map((f) => f.path), html: emptyReport(path.join(root, 'dist', 'html-report.js')) };
    });
    for (const f of ['report.html', 'viewer.css', 'viewer.js', 'THIRD-PARTY-NOTICES.txt']) {
      assert.ok(files.includes(`dist/viewer/${f}`), `dist/viewer/${f}`);
    }
    assert.ok(files.includes('dist/report-page.js'));
    // The viewer is built in: the package needs no React, and no workspace package, of its own.
    const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    for (const name of ['react', 'react-dom', '@storydiff/ui']) assert.equal(dependencies[name], undefined, name);
    // The package's report makes the same shapes as the source.
    assert.deepEqual(await pageShapes(html), shapes);
  });
});
