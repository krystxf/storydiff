/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the report and its page carry of a React Native capture: the device, its scale, and the colors
// of its screenshots.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { PNG } from 'pngjs';
import sharp from 'sharp';

import type { Report } from '../src/report.ts';
import { PR_ENV, ok, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-native-report-');
const PRO_MAX_17 = '29B0C565-4251-4E2B-AC29-7354674E3C12';

describe('a React Native report', () => {
  const dir = path.join(tmp, 'report');
  const device = { name: 'iPhone 17 Pro Max', os: 'iOS 26.5', udid: PRO_MAX_17, scale: 3 };
  /** A capture folder as the capture script leaves it: one screenshot per story, and the manifest. */
  function captures(side: string, color: number): string {
    const out = path.join(dir, side);
    fs.mkdirSync(out, { recursive: true });
    const png = new PNG({ width: 30, height: 60 });
    png.data.fill(255);
    for (let i = 0; i < 30 * 20 * 4; i += 4) png.data[i] = color;
    fs.writeFileSync(path.join(out, 'button--primary__light.png'), PNG.sync.write(png));
    fs.writeFileSync(
      path.join(out, 'manifest.json'),
      JSON.stringify([
        { id: 'button--primary', title: 'Button', name: 'Primary', platform: 'ios', theme: 'light', file: 'button--primary__light.png' },
      ]),
    );
    return out;
  }
  let report: Report;
  let html: string;
  before(() => {
    const out = path.join(dir, 'out');
    ok(
      script('diff.ts', ['--base', captures('base', 0), '--head', captures('head', 200), '--out', out], dir, {
        STORYDIFF_CAPTURE: JSON.stringify({ platform: 'react-native', devices: [device] }),
      }),
    );
    report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
    ok(
      script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', path.join(out, 'report.html')], dir, {
        STORYDIFF_LABEL: 'working tree (feature) vs main @ 001d632 · iPhone 17 Pro Max, iOS 26.5',
        GITHUB_REPOSITORY: '',
        PR_NUMBER: '',
      }),
    );
    html = fs.readFileSync(path.join(out, 'report.html'), 'utf8');
  });

  it('says what it was captured on', () => {
    assert.equal(report.platform, 'react-native');
    assert.deepEqual(report.devices, [device]);
    assert.deepEqual(report.totals, { changed: 1, added: 0, removed: 0, unchanged: 0 });
  });

  it('has no accessibility results, rather than none found', () => {
    assert.equal(report.a11yTotals, undefined);
    assert.deepEqual(
      report.items.map((i) => i.a11y),
      [undefined],
    );
  });

  it('gives the page the device, its scale and the label', () => {
    assert.match(html, /"label":"working tree \(feature\) vs main @ 001d632 · iPhone 17 Pro Max, iOS 26\.5"/);
    assert.match(
      html,
      /"platform":"react-native","devices":\[\{"name":"iPhone 17 Pro Max","scale":3\}\],"a11yNote":"Accessibility was not checked for these stories\."/,
    );
    assert.doesNotMatch(html, /"snapshots":\{/); // only screenshots: nothing rendered, nothing live
    assert.doesNotMatch(html, new RegExp(PRO_MAX_17)); // the UDID stays out of a file that is shared
  });

  it('keeps the colors of a screenshot with a color profile (a simulator with a wide color display)', async () => {
    const head = captures('p3', 200);
    // With enough in it for the WebP to be the smaller file: otherwise the PNG is kept.
    const pixels = Buffer.from(Array.from({ length: 200 * 200 * 3 }, (_, i) => (i * 7) % 256));
    const png = await sharp(pixels, { raw: { width: 200, height: 200, channels: 3 } })
      .withIccProfile('p3')
      .png()
      .toBuffer();
    fs.writeFileSync(path.join(head, 'button--primary__light.png'), png);
    const out = path.join(dir, 'p3-out');
    ok(script('diff.ts', ['--base', path.join(dir, 'base'), '--head', head, '--out', out], dir));
    ok(script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', path.join(out, 'report.html')], dir, PR_ENV));
    const page = fs.readFileSync(path.join(out, 'report.html'), 'utf8');
    const [, type, base64 = ''] = page.match(/"after":\{"src":"data:image\/(\w+);base64,([^"]+)"/)!;
    assert.equal(type, 'webp');
    const webp = Buffer.from(base64, 'base64');
    const values = (image: Buffer): Promise<Buffer> => sharp(image, { ignoreIcc: true }).ensureAlpha().raw().toBuffer();
    assert.ok((await values(webp)).equals(await values(png)), 'the same color values');
    assert.deepEqual((await sharp(webp).metadata()).icc, (await sharp(png).metadata()).icc);
  });

  it('leaves a web report as it was', () => {
    const out = path.join(dir, 'web-out');
    ok(script('diff.ts', ['--base', path.join(dir, 'base'), '--head', path.join(dir, 'head'), '--out', out], dir));
    const web = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
    assert.deepEqual(Object.keys(web), ['totals', 'items', 'minPixels', 'threshold']);
    ok(
      script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', path.join(out, 'report.html')], dir, {
        GITHUB_REPOSITORY: '',
        PR_NUMBER: '',
      }),
    );
    assert.doesNotMatch(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /"devices":/);
  });
});
