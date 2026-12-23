// Read what a `catch` caught, which can be anything.
//
// packages/cli/src and packages/native-core/scripts have the same file, because each action runs
// with one of the packages only. A test fails when they differ. It runs on the approval path,
// before any npm install: nothing from npm.

import { isRecord } from './report-check.ts';

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a failed command printed: execFileSync puts it on the error. '' for any other error. */
export function outputOf(err: unknown, stream: 'stdout' | 'stderr'): string {
  const output = isRecord(err) ? err[stream] : undefined;
  return typeof output === 'string' || Buffer.isBuffer(output) ? output.toString() : '';
}
