// The screenshots of a web Storybook, which the capture script takes in Chromium.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import * as Effect from 'effect/Effect';

import { openBrowser } from '../capture/browser.ts';
import { readManifest } from '../lib.ts';
import { annotate, fail, step } from '../messages.ts';
import { runChild, runScript, type ForCommands } from '../processes.ts';
import type { Settings } from '../settings.ts';
import { resetFolder } from '../work-folder.ts';

/**
 * Playwright ships without browsers; fetch Chromium the first time (and after Playwright updates). Whether it is there,
 * only a start tells: the capture starts a headless one, a download of its own that Playwright gives no path of.
 */
export const ensureBrowser = Effect.fnUntraced(function* (settings: ForCommands) {
  const problem = yield* Effect.scoped(openBrowser).pipe(Effect.as(null), Effect.catch(Effect.succeed));
  if (!problem) return;
  step('Downloading Chromium for screenshots (once per Playwright version)');
  const playwrightCli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  if (!(yield* runChild(settings, process.execPath, [playwrightCli, 'install', 'chromium', '--only-shell'])))
    return yield* fail(
      `Downloading Chromium failed (see above). Check your connection or proxy (HTTPS_PROXY), and run storydiff again.\nStarting it said: ${problem.message}`,
    );
});

/**
 * Take the screenshots of a build of `checkout` into `out`; `side` names it in the warnings. A story of the
 * base that throws is captured with Storybook's error screen: what a change that repairs it is compared with.
 */
export const captureStories = Effect.fnUntraced(function* (
  settings: Settings,
  { staticPath, out, side, checkout, isBase }: { staticPath: string; out: string; side: string; checkout: string; isBase?: boolean },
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
    '--checkout',
    checkout,
    ...(isBase ? [] : ['--story-errors']),
    ...(settings.args['no-a11y'] ? ['--no-a11y'] : []),
  ]);
  if (!fs.existsSync(path.join(out, 'manifest.json'))) return yield* fail('Taking screenshots failed (see above).');
  // Printed already, by the capture.
  for (const m of yield* readManifest(out)) {
    if (!m.unsettled) continue;
    const warning = `${m.title} › ${m.name} [${m.theme}], ${side}: ${m.unsettled}`;
    warnings.push(warning);
    annotate('warning', warning);
  }
  if (!didSucceed)
    console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
});
