/* oxlint-disable typescript/no-unsafe-type-assertion */
// The version that a release pull request sets. This runs in a required check, so a wrong version is
// stopped before the merge, which is what tags it: publish.yml only keeps it off npm.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { root } from './helpers.ts';

const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) as Record<string, unknown>;

it('stays on 0.x.y, the same in package.json and in the manifest of release-please', () => {
  const { version } = readJson('package.json');
  assert.match(String(version), /^0\.\d+\.\d+$/);
  assert.equal(readJson('../../.release-please-manifest.json')['.'], version);
});
