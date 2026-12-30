// What a run says: its steps, its warnings, and why it cannot go on.

import * as Effect from 'effect/Effect';

import { Failure, wordsOf } from './runtime.ts';

export const step = (message: string): void => console.log(`\n▸ ${message}`);

/** What makes this run's result less sure than it looks: printed as it comes up, and in the JSON (`warnings`). */
export function warn(warnings: string[], message: string): void {
  warnings.push(message);
  annotate('warning', message);
  console.warn(`\n! ${message}`);
}

/** Show it on the page of the run too, on GitHub: nobody opens the log of a green run. */
export function annotate(kind: 'error' | 'warning', message: string): void {
  if (!process.env.GITHUB_ACTIONS) return;
  const text = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  console.error(`::${kind} title=Storydiff::${text}`);
}

export const fail = (message: string): Failure => new Failure({ message });
/** Say before what went wrong what could not be done. */
export const because = (what: string) =>
  Effect.mapError((cause: { message: string }) => new Failure({ message: `${what}: ${wordsOf(cause)}`, cause }));
