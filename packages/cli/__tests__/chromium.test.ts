// Whether the CLI downloads Chromium before it takes screenshots. The folder for Playwright's browsers is read when
// Playwright is loaded, so this has a file of its own.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import * as Effect from 'effect/Effect';

import { fakeCommands } from '../../native-core/__tests__/fake-commands.ts';
import { tempDir } from './helpers.ts';

it('the headless Chromium is downloaded when only the full one is there', async () => {
  process.env.PLAYWRIGHT_BROWSERS_PATH = tempDir('storydiff-browsers-');
  const { chromium } = await import('playwright');
  const { ensureBrowser } = await import('../src/web/screenshots.ts');
  // As a first download leaves it that was stopped in between.
  fs.mkdirSync(path.dirname(chromium.executablePath()), { recursive: true });
  fs.writeFileSync(chromium.executablePath(), '');
  const ran: string[][] = [];
  const commands = fakeCommands((_node, _cli, ...args) => {
    ran.push(args);
    return { code: ran.length - 1 };
  });
  const ensured = ensureBrowser({ env: {}, stdout: 'inherit' }).pipe(Effect.provide(commands));
  await Effect.runPromise(ensured);
  assert.deepEqual(ran, [['install', 'chromium', '--only-shell']]);
  // The second download fails: the reason why the browser does not start can be another than that it is not there.
  await assert.rejects(Effect.runPromise(ensured), /Downloading Chromium failed\.[^]*Starting it said: [^]*Executable doesn't exist/);
});
