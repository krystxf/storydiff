import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import { PNG } from 'pngjs';

import { attempt } from '../runtime.ts';
export * from './platforms.ts';

export const decodePng = (bytes: Uint8Array) => attempt(() => PNG.sync.read(Buffer.from(bytes)));

export const readPng = Effect.fnUntraced(function* (file: string) {
  return yield* decodePng(yield* (yield* FileSystem).readFile(file));
});

export function encodePng({ width, height, data }: Pick<PNG, 'width' | 'height'> & { data: Uint8Array }): Buffer {
  const png = new PNG({ width, height });
  png.data.set(data);
  return PNG.sync.write(png);
}

/**
 * Split a command-line string into arguments the way a POSIX shell would, without expanding
 * anything: whitespace separates, '…' is literal, "…" honors \" \\ \$ \`, and \ escapes outside
 * quotes. `-skipMacroValidation 'OTHER_SWIFT_FLAGS=$(inherited) -D CI'` -> 2 arguments.
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let isInWord = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line.charAt(i + 1))) cur += line[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      isInWord = true;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      isInWord = true;
    } else if (/\s/.test(c)) {
      if (isInWord) out.push(cur);
      cur = '';
      isInWord = false;
    } else {
      cur += c;
      isInWord = true;
    }
  }
  if (quote) throw new Error(`Unterminated ${quote} quote in: ${line}`);
  if (isInWord) out.push(cur);
  return out;
}
