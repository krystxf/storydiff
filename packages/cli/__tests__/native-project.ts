// A folder with the given files: a project to look at, or what a capture left behind.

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
