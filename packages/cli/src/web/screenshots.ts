// The screenshots of a web Storybook, which the capture script takes in Chromium.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { chromium } from 'playwright';

import { readJson, type ManifestEntry } from '../lib.ts';
import { fail, step } from '../messages.ts';
import { runChild, runScript } from '../processes.ts';
import type { Settings } from '../settings.ts';
import { resetFolder } from '../work-folder.ts';

/** Playwright ships without browsers; fetch Chromium the first time (and after Playwright updates). */
export const ensureBrowser = Effect.fnUntraced(function* (settings: Settings) {
  if (fs.existsSync(chromium.executablePath())) return;
  step('Downloading Chromium for screenshots (once per Playwright version)');
  const playwrightCli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  if (!(yield* runChild(settings, process.execPath, [playwrightCli, 'install', 'chromium'])))
    return yield* fail('Downloading Chromium failed. Try: npx playwright install chromium');
});

export const readManifest = (dir: string) => readJson<ManifestEntry[]>(path.join(dir, 'manifest.json'));

/** Take the screenshots of a build of `checkout` into `out`; `side` names it in the warnings. */
export const captureStories = Effect.fnUntraced(function* (
  settings: Settings,
  { staticPath, out, side, checkout }: { staticPath: string; out: string; side: string; checkout: string },
  warnings: string[],
) {
  yield* resetFolder(out);
  const didSucceed = yield* runScript(settings, 'capture', [
    '--static',
    staticPath,
    '--out',
    out,
    '--themes',
    settings.themes,
    '--story-errors',
    '--checkout',
    checkout,
    ...(settings.args['no-a11y'] ? ['--no-a11y'] : []),
  ]);
  if (!fs.existsSync(path.join(out, 'manifest.json'))) return yield* fail('Taking screenshots failed (see above).');
  // Printed already, by the capture.
  for (const m of yield* readManifest(out)) if (m.unsettled) warnings.push(`${m.title} › ${m.name} [${m.theme}], ${side}: ${m.unsettled}`);
  if (!didSucceed)
    console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
});
