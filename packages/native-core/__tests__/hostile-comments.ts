// Comments made to be slow to read, for the tests of both copies of the approval parser: this
// package's approvals.ts and the web action's evaluate.ts.

import vm from 'node:vm';

// GitHub's own limit is 65,536 characters. At 200,000 the slow search for <!-- took only three seconds.
const SIZE = 500_000;
const fill = (unit: string): string => unit.repeat(SIZE / unit.length);

export const HOSTILE_COMMENTS: Record<string, string> = {
  'only spaces': fill(' '),
  'only tabs': fill('\t'),
  'spaces before the name': `approve changes ${fill(' ')}x\u2028x`,
  'spaces after the name': `approve changes x${fill(' ')}x`,
  'spaces before a > in the name': `approve changes x${fill(' ')}>${fill(' ')}x`,
  'notes in a line that a note cannot end': `approve changes x${fill('  #')}\u2028x`,
  'HTML comments that never close': fill('<!--'),
  'HTML comments that never close, after one that does': `<!-- -->${fill('<!--')}`,
  'closed HTML comments': fill('<!---->'),
  'openings with one close': `${fill('<!--')}-->`,
  'a long fence': fill('`'),
  'a long fence, with lines that almost close it': `\`\`\`\n${fill('`')}${fill(' ')}x`,
  'many short lines in a long fence': `${fill('`')}\n${fill('`\n')}`,
  'longer and longer runs of backticks, none closed': Array.from({ length: 3000 }, (_, i) => '`'.repeat(i + 1)).join(' '),
  'report markers that never end': fill('<!-- storydiff-'),
  'a report marker with a long name': `<!-- storydiff-${fill('a')}`,
  'a report marker with a long number': `<!-- storydiff-bot part=${fill('1')}`,
  'a record of looks that never ends': `<!-- storydiff-looks 1 ${fill(' ')}`,
  'records of looks that never end': fill('\n<!-- storydiff-looks 1 '),
};

/** Run `read`, and stop it with an error after five seconds: the timeout of a test cannot stop a regular expression. */
export const inFiveSeconds = (read: () => unknown): unknown => vm.runInNewContext('read()', { read }, { timeout: 5000 });
