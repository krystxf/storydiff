// Fixtures for the tests of the report comment and of what is read from the comments of a pull request.

import { norm } from '../scripts/approvals.ts';
import { renderComment } from '../scripts/comment.ts';
import type { Report, ReportItem } from '../scripts/lib.ts';
import { FLAVORS } from '../scripts/platforms.ts';
import { markers, type GhComment } from '../scripts/report-comments.ts';

export const ios = FLAVORS.ios;
export const m = markers(ios);
export const comment = (body: string, extra: Partial<GhComment> = {}): GhComment => ({
  id: 1,
  body,
  html_url: '',
  updated_at: '2026-06-01T12:00:00Z',
  user: { type: 'User', login: 'dev' },
  ...extra,
});

export const item = (over: Partial<ReportItem>): ReportItem => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  platform: 'ios',
  theme: 'light',
  key: 'ios__ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  ...over,
});

export const reportOf = (items: ReportItem[]): Report => {
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const i of items) totals[i.status]++;
  return { totals, items, minPixels: 20, threshold: 0.03 };
};

/** Approved by name, whatever the stories look like. */
const byName = (approved: string[]) => {
  const named = new Set(approved.map(norm));
  return (i: ReportItem) => named.has(norm(i.title)) || named.has(norm(`${i.title} › ${i.name}`));
};

export const render = (report: Report, approved: string[] = [], flavor = ios) =>
  renderComment(report, flavor, { isApproved: byName(approved), headSha: 'abcdef1234', imgUrl: (f) => `https://x/${f}` });
