// What a run found, in the words that it prints and as the JSON of --json.

import path from 'node:path';

import type { BaseCommit } from './base-commit.ts';
import { a11yIssues } from './lib.ts';
import type { MadeReport } from './make-report.ts';
import type { Report } from './report.ts';
import { captureName, printable, type ReviewResult } from './review/result.ts';

export type ReviewOutcome = {
  // `errors`: nothing is rejected or left open, but a story could not be captured, so the review did not pass.
  result: 'approved' | 'rejected' | 'incomplete' | 'errors' | 'not-run';
  // Per capture (story and theme), as in 0.3.0.
  approved: string[];
  rejected: { key: string; title: string; name: string; theme: string; reason: string }[];
  notReviewed: string[];
  // Per story, which is what the reviewer decides: Storybook ids, and a rejection with its themes.
  stories: {
    approved: string[];
    rejected: { id: string; title: string; name: string; themes: string[]; reason: string }[];
    notReviewed: string[];
    /** Nobody could decide these (they are not in the total). Why is in the top-level `errors`. */
    notCaptured: string[];
  };
  storyCounts: { total: number; approved: number; rejected: number; notReviewed: number; notCaptured: number };
};

export const NOTHING: ReviewResult = { approved: [], rejected: [], undecided: [], stories: { approved: [], rejected: [], undecided: [] } };

/** The stories that could not be captured on a side: neither changed nor unchanged, and never passed over. */
export const storiesNotCaptured = ({ errors = [] }: Report): string[] => [...new Set(errors.map((e) => e.id))];

/** The JSON's review part for a review result. */
export function outcome(result: ReviewOutcome['result'], r: ReviewResult, report: Report): ReviewOutcome {
  const s = r.stories;
  const notCaptured = storiesNotCaptured(report);
  return {
    result,
    approved: r.approved.map((i) => i.key),
    rejected: r.rejected.map(({ item, reason }) => ({ key: item.key, title: item.title, name: item.name, theme: item.theme, reason })),
    notReviewed: r.undecided.map((i) => i.key),
    stories: {
      approved: s.approved.map((x) => x.id),
      rejected: s.rejected.map((x) => ({ id: x.id, title: x.title, name: x.name, themes: x.themes, reason: x.reason })),
      notReviewed: s.undecided.map((x) => x.id),
      notCaptured,
    },
    storyCounts: {
      total: s.approved.length + s.rejected.length + s.undecided.length,
      approved: s.approved.length,
      rejected: s.rejected.length,
      notReviewed: s.undecided.length,
      notCaptured: notCaptured.length,
    },
  };
}

/** All that --json gives. */
export function jsonResult(
  { outDir, reportHtml, reportJson, report, isWritten }: MadeReport,
  { baseLabel, baseSha }: BaseCommit,
  warnings: string[],
  review: ReviewOutcome,
) {
  const abs = (f?: string): string | undefined => (f ? path.join(outDir, f) : undefined);
  const changes = report.items
    .filter((i) => i.status !== 'unchanged')
    .map((i) => ({
      key: i.key,
      title: i.title,
      name: i.name,
      theme: i.theme,
      device: i.device,
      status: i.status,
      diffPixels: i.diffPixels,
      ratio: i.ratio,
      images: { before: abs(i.images?.before), after: abs(i.images?.after), diff: abs(i.images?.diff) },
    }));
  const a11y = report.a11yTotals && { ...report.a11yTotals, issues: a11yIssues(report.items) };
  return {
    version: 1,
    platform: report.platform,
    ...(report.devices && { devices: report.devices }),
    base: `${baseLabel}@${baseSha}`,
    report: isWritten ? reportHtml : undefined,
    reportJson,
    totals: report.totals,
    changes,
    errors: (report.errors ?? []).map(({ key, title, name, theme, device, side, error }) => ({
      key,
      title,
      name,
      theme,
      device,
      side,
      error,
    })),
    ...(a11y ? { a11y } : {}),
    // Never "0 issues" for a run that checked nothing.
    ...(report.platform !== 'web' && !a11y
      ? { accessibility: { checked: false, reason: report.a11yNote ?? 'No story could be checked.' } }
      : {}),
    warnings,
    review,
  };
}

export type JsonResult = ReturnType<typeof jsonResult>;

/** Print how many stories changed, and which could not be compared. */
export function printTotals({ totals, errors = [] }: Report, shortBase: string): void {
  console.log(
    `\n${totals.changed} changed · ${totals.added} added · ${totals.removed} removed · ${totals.unchanged} unchanged` +
      (errors.length ? ` · ${errors.length} not captured` : ''),
  );
  if (errors.length) {
    const where = { base: `on ${shortBase}`, head: 'in your working tree', both: 'on either side' };
    console.warn(`\n! Not compared: ${errors.length} screenshot${errors.length === 1 ? '' : 's'} could not be taken`);
    for (const e of errors) {
      console.warn(printable(`  ✗ ${e.title} › ${e.name} [${captureName(e)}], ${where[e.side]}: ${e.error.split('\n')[0]}`));
    }
  }
}
