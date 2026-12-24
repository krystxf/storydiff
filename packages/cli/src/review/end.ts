// How a review ended: what it says in the terminal, its exit code, and its part of the JSON.

import type { Report } from '../report.ts';
import { outcome, storiesNotCaptured, type ReviewOutcome } from '../run-result.ts';
import { closingLine, formatErrors, formatResult, plural, summary, type ReviewResult } from './result.ts';
import type { Ended } from './session.ts';

type ReviewEnd = { code: number; outcome: ReviewOutcome };

/** What the words at the end of a review depend on, other than on what was decided. */
type Reviewed = {
  report: Report;
  /** "3 stories": all there were to decide. */
  storiesText: string;
  hasManyThemes: boolean;
};

/**
 * Ends a review that has nothing left to decide: it passes, unless a story could not be captured. `shown` is what it
 * lists, when that is not all that was decided.
 */
export function endDecided(said: string, result: ReviewResult, { report, hasManyThemes }: Reviewed, shown = result): ReviewEnd {
  const { errors = [] } = report;
  const details = formatResult(shown, hasManyThemes);
  if (!errors.length) {
    console.log(`${said}${details ? `\n\n${details}` : ''}`);
    return { code: 0, outcome: outcome('approved', result, report) };
  }
  const notCaptured = storiesNotCaptured(report);
  const failed = `${plural(notCaptured.length, 'story', 'stories')} could not be captured`;
  const which = `the ${notCaptured.length === 1 ? 'story' : 'stories'} that could not be captured`;
  const fix = errors.every((e) => e.side === 'base')
    ? `Only the base fails to show ${which}, so there is nothing to fix here: the review can pass once the base has the fix.`
    : `Fix ${which} and run again. Approved stories stay approved.`;
  const text = [`${said.charAt(0).toLowerCase()}${said.slice(1)}, but ${failed}`, details, formatErrors(errors, hasManyThemes), fix];
  console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
  return { code: 1, outcome: outcome('errors', result, report) };
}

/** How a review that waits for a person ends: by them, by a signal, or by --timeout (undefined). */
export type EndedBy = Ended | 'stopped' | undefined;

/** Print how the review ended (approved, submitted, by --timeout or by a signal), once: nothing ends it a second time. */
export function endReview(how: EndedBy, result: ReviewResult, reviewed: Reviewed, timeout: string | boolean | undefined): ReviewEnd {
  const { report, storiesText, hasManyThemes } = reviewed;
  const { errors = [] } = report;
  if (how === 'approved') {
    if (!errors.length) console.log();
    return endDecided(`All ${storiesText} approved`, result, reviewed);
  }
  const isSubmitted = how === 'submitted';
  const why = how === 'stopped' ? 'Review not finished' : `Review not finished after ${timeout} minutes`;
  const text = [
    `${isSubmitted ? 'review submitted' : why}: ${summary(result)}`,
    formatResult(result, hasManyThemes),
    formatErrors(errors, hasManyThemes),
    isSubmitted ? closingLine(result) : '',
  ];
  // On stderr, as the exit code is 1: a failed hook or tool shows that.
  console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
  // Signals and timeouts leave the review incomplete; a submission is rejected when anything was rejected.
  return { code: 1, outcome: outcome(isSubmitted && result.rejected.length ? 'rejected' : 'incomplete', result, report) };
}
