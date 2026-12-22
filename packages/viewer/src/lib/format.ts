// Words and numbers as the viewer writes them.

import { getFolders, getIssueCount, getNewIssueCount, type Item } from './model.ts';

export const formatNumber = (n: number): string => n.toLocaleString('en-US');
export const formatStoryCount = (n: number): string => `${formatNumber(n)} ${n === 1 ? 'story' : 'stories'}`;
export const formatStoryName = (item: Pick<Item, 'title' | 'name'>): string => `${item.title} › ${item.name}`;
/** A title as it is shown: "UI/Forms/Input" reads "UI / Forms / Input". (Approving uses the title as it is.) */
export const formatTitle = (title: string): string => getFolders(title).join(' / ');
export const capitalize = (text: string): string => (text ? `${text[0].toUpperCase()}${text.slice(1)}` : text);
/** "dark", "dark and light", "dark, light and contrast". */
export const formatThemeList = (themes: readonly string[]): string =>
  themes.length > 1 ? `${themes.slice(0, -1).join(', ')} and ${themes[themes.length - 1]}` : themes[0] || '';

const formatIssues = (n: number): string => `${formatNumber(n)} accessibility issue${n === 1 ? '' : 's'}`;
export const formatIssuesText = (item: Item): string => {
  const newCount = getNewIssueCount(item);
  return `${formatIssues(getIssueCount(item))}${newCount ? ` (${formatNumber(newCount)} new)` : ''}`;
};

/** What happened to one capture, in a few words. */
export const formatFact = (item: Item): string => {
  if (item.status === 'changed') {
    const pixels = item.diffPixels == null ? [] : [`${formatNumber(item.diffPixels)} px`];
    const resized = item.sizeChanged ? ['resized'] : [];
    return [...pixels, ...resized].join(', ');
  }
  if (item.status === 'unchanged') return 'no changes';
  return item.status === 'added' ? 'new story' : 'removed';
};

export type ReviewEnding = 'approved' | 'submitted' | 'stopped';
/** How the review ended, as the progress note and the end screen say it. */
export const formatReviewEnd = (
  ending: ReviewEnding,
  { approved, rejected, total, failed }: { approved: number; rejected: number; total: number; failed: number },
): string => {
  if (ending === 'stopped') return 'The review has ended';
  const open = total - approved - rejected;
  const errors = `${formatStoryCount(failed)} could not be captured`;
  if (ending === 'approved') return `All ${formatStoryCount(total)} approved${failed ? `, but ${errors}` : ''}`;
  const result = `Review submitted: ${formatNumber(approved)} approved, ${formatNumber(rejected)} rejected${open ? `, ${formatNumber(open)} not reviewed` : ''}`;
  return failed ? `${result}. ${errors}` : result;
};
