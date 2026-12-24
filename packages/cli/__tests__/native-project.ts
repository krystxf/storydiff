// A project that is only a few files, for the tests of what the CLI reads from one before it runs anything.

import fs from 'node:fs';
import path from 'node:path';

import { tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-native-');
export const project = (name: string, files: Record<string, string>): string => {
  const dir = path.join(tmp, name);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
};
export const pkg = (deps: Record<string, string>): string => JSON.stringify({ dependencies: deps });
