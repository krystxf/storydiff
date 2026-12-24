// What a run says: its steps, its warnings, and why it cannot go on.

import * as Effect from 'effect/Effect';

import { Failure, wordsOf } from './runtime.ts';

export const step = (message: string): void => console.log(`\n▸ ${message}`);

/** What makes this run's result less sure than it looks: printed as it comes up, and in the JSON (`warnings`). */
export function warn(warnings: string[], message: string): void {
  warnings.push(message);
  console.warn(`\n! ${message}`);
}

export const fail = (message: string): Failure => new Failure({ message });
/** Say before what went wrong what could not be done. */
export const because = (what: string) =>
  Effect.mapError((cause: { message: string }) => new Failure({ message: `${what}: ${wordsOf(cause)}`, cause }));
