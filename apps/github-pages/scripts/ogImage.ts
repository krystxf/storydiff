// Draws public/og.png, the picture shown when a link to the site is shared (1200 × 630).
//   node scripts/ogImage.ts       (needs Chromium: npx playwright install chromium)
// Run it again after changing the headline; the result is committed.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { chromium, type Browser } from 'playwright';

import { Failure, runMain } from '../../../packages/cli/src/runtime.ts';
import { shapes } from '../src/lib/shapes.ts';

const out = path.join(import.meta.dirname, '..', 'public', 'og.png');
const blob = (shape: string, color: string, size: number, x: number, y: number, turn = 0): string =>
  `<i style="position:absolute;left:${x}px;top:${y}px;width:${size}px;height:${size}px;background:${color};clip-path:${shape};rotate:${turn}deg"></i>`;
const html = `<!doctype html><meta charset="utf-8"><style>
  html,body{margin:0}
  body{width:1200px;height:630px;position:relative;overflow:hidden;background:
    radial-gradient(900px 600px at 100% 0%, oklch(34% 0.09 275 / .9), transparent 70%),
    radial-gradient(700px 500px at 0% 100%, oklch(30% 0.07 200 / .7), transparent 70%), oklch(17% 0.02 275);
    color:oklch(95% 0.01 275);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif}
  .name{position:absolute;left:80px;top:72px;display:flex;align-items:center;gap:16px;font-size:36px;font-weight:700;letter-spacing:-.02em}
  .name i{position:static !important;display:block}
  h1{position:absolute;left:80px;top:188px;width:700px;margin:0;font-size:68px;line-height:1.04;font-weight:700;letter-spacing:-.035em}
  p{position:absolute;left:80px;bottom:72px;margin:0;font-size:28px;color:oklch(80% 0.03 275)}
</style>
<div class="name">${blob(shapes.cookie, 'oklch(80% 0.1 275)', 40, 0, 0)}Storydiff</div>
<h1>See what your pull request does to every component.</h1>
<p>Visual regression for Storybook, in GitHub Actions.</p>
${blob(shapes.burst, 'oklch(74% 0.16 40)', 250, 850, 70, 12)}
${blob(shapes.clover, 'oklch(80% 0.17 155)', 190, 760, 330, 20)}
${blob(shapes.flower, 'oklch(62% 0.02 275)', 170, 985, 380, 0)}`;

const draw = async (browser: Browser): Promise<void> => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: out });
  console.log(`wrote ${out}`);
};

const failed = (cause: unknown): Failure => new Failure({ message: `Could not draw ${out}: ${String(cause)}`, cause });
runMain(
  Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => chromium.launch(), catch: failed }),
    (browser) => Effect.tryPromise({ try: () => draw(browser), catch: failed }),
    (browser) => Effect.promise(() => browser.close()),
  ),
);
