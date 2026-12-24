import assert from 'node:assert/strict';
import { test } from 'node:test';

import { approvalTargets, canApprove, norm, parseApprovals } from '../scripts/approvals.ts';
import { readLooks } from '../scripts/looks.ts';
import { reportComments } from '../scripts/report-comments.ts';
import { comment, m } from './comments.ts';
import { HOSTILE_COMMENTS, inFiveSeconds } from './hostile-comments.ts';

test('norm: › and > and case and spacing all match', () => {
  assert.equal(norm('UI/Button › Default'), norm('ui/button>default'));
  assert.equal(norm('  UI/Button   >  Default '), 'ui/button›default');
});

test('parseApprovals: the lines of people, not of bots, reports or hidden comments', () => {
  const approvals = parseApprovals([
    comment('approve changes UI/Button\nApprove change UI/Card › Default  \r\n  nothing here'),
    comment('approve changes UI/Other', { user: { type: 'User', login: 'outsider' } }),
    comment('approve changes UI/Bot', { user: { type: 'Bot', login: 'x' } }),
    comment('approve changes UI/Bot2', { user: { type: 'User', login: 'renovate[bot]' } }),
    comment('approve changes UI/Ghost', { user: undefined }),
    comment('approve changes UI/Hidden', { minimized: { reason: 'outdated' } }),
    comment('approve changes UI/Shown', { minimized: null }),
    comment('approve changes UI/Ghost', { user: null }), // its author deleted the account
    comment('', { body: null }),
    comment(`${m.marker}\napprove changes UI/Self`),
    comment(`${m.partMarker(2)}\napprove changes UI/SelfPart`),
    comment('To approve:\n```\napprove changes UI/Fenced\n```\napprove changes UI/AfterFence'),
    comment('please approve changes UI/Inline'),
  ]);
  const at = Date.parse('2026-06-01T12:00:00Z');
  assert.deepEqual(approvals, [
    { login: 'dev', target: 'ui/button', at },
    { login: 'dev', target: 'ui/card›default', at },
    { login: 'outsider', target: 'ui/other', at },
    { login: 'dev', target: 'ui/shown', at },
    { login: 'dev', target: 'ui/afterfence', at },
  ]);
});

test('approvalTargets: only lines GitHub shows as text', () => {
  const body = [
    'approve changes UI/A',
    '   approve changes UI/Indented3',
    '    approve changes UI/IndentedCode',
    '> approve changes UI/Quoted',
    '~~~',
    'approve changes UI/InTildes',
    '```', // not the closing fence: tildes opened it
    'approve changes UI/StillInTildes',
    '~~~~',
    '````md',
    'approve changes UI/InLongFence',
    '```',
    'approve changes UI/StillInLongFence',
    '````',
    'approve changes UI/B <!-- a note -->',
    '<!--',
    'approve changes UI/InComment',
    'approve changes UI/StillInComment',
    '-->',
    'text <!-- approve changes UI/InlineComment --> more',
    '<!-- hidden',
    'approve changes UI/InCommentToo --> approve changes UI/NotAtStart',
    '  ```',
    'approve changes UI/InIndentedFence',
    '  ```',
    '- ```',
    '  approve changes UI/InBulletFence',
    '  ```',
    '1. ```md',
    '',
    '   approve changes UI/InNumberedFence',
    '   ```',
    '-\t- ~~~',
    '\t  approve changes UI/InNestedFence',
    '\t  ~~~',
    '1. see:',
    '    ```', // up to three spaces more than the text of its item
    '    log',
    '    ```',
    '```npm test``` is code in a line, not a fence',
    'approve changes UI/AfterCodeInLine',
    '- ```npm test``` in a list too. To approve, comment:',
    '```',
    'approve changes UI/InFenceAfterCodeInLine',
    '    ```', // not the closing fence: four spaces
    'approve changes UI/StillInFence',
    '```',
    '`approve changes UI/InOneBacktick`',
    '`<Button>` is code, and a < b is not HTML',
    'approve changes UI/AfterCodeWithHtml',
    'See <https://example.com/a?b=c>',
    'approve changes UI/AfterLink',
    'email from <dev@example.com> wrote:',
    'approve changes UI/AfterEmail',
    '``approve changes UI/InTwoBackticks``',
    '> ```',
    'approve changes UI/AfterQuotedFence', // the fence ends with the quote
    '``` a\u2028b',
    'approve changes UI/InFenceWithSeparator',
    '```',
    'approve  changes UI/TwoSpaces', // no workflow run starts for these two
    'approve\tchanges UI/Tab',
    'approve changes UI/C',
    'approve changes   ',
  ].join('\n');
  assert.deepEqual(approvalTargets(body), [
    'ui/a',
    'ui/indented3',
    'ui/b',
    'ui/aftercodeinline',
    'ui/aftercodewithhtml',
    'ui/afterlink',
    'ui/afteremail',
    'ui/afterquotedfence',
    'ui/c',
  ]);
  assert.deepEqual(approvalTargets(body.replaceAll('\n', '\r\n')), approvalTargets(body));
  assert.deepEqual(approvalTargets(body.replaceAll('\n', '\r')), approvalTargets(body));
  // The rest of a comment counts for nothing when only a Markdown parser can tell where the fence ends.
  for (const unclear of [
    '```\napprove changes UI/InUnclosedFence',
    'text\n    ```\napprove changes UI/InCodeOverLines\n    ```',
    // Four spaces below a line of text start no fence.
    'Steps:\n    ~~~\n    <pre>x\n    ~~~\n\napprove changes UI/InPre',
    'Steps:\n    ~~~ <pre>\n    ~~~\n\napprove changes UI/InPre',
    'Steps:\n    ~~~\n    `\n    ~~~\napprove changes UI/InCodeOverLines`',
    'Steps:\n     - ~~~\n       <pre>x\n       ~~~\n\napprove changes UI/InPre',
    'Steps:\n    ```\n    x\n    ````\napprove changes UI/InCodeOverLines\n    ```',
    // Not a comment, so the fence below it is one.
    'The marker starts with `<!--`. Then:\n\n```html\n<!-- example -->\napprove changes UI/InFence\n```',
    'text <!--\n\n```\n-->\napprove changes UI/InFence\n```',
    'text\n\n    <!-- x\n\n```\n-->\napprove changes UI/InFence\n```',
    '<!-->\n```\n-->\napprove changes UI/InFence\n```',
    '<!-- a --> <!-- b\n```\n-->\napprove changes UI/InFence\n```',
    '- see:\n\n  <!--\ntext\n```\n-->\napprove changes UI/InFence\n```',
    // HTML can hide what follows it, or show it as code.
    '<pre>\napprove changes UI/InPre\n</pre>',
    '<!--\n--> <pre>\napprove changes UI/InPre\n</pre>',
    '<pre><code>\napprove changes UI/InPreCode\n</code></pre>',
    '<code>\napprove changes UI/InCode\n</code>',
    '<blockquote>\napprove changes UI/InBlockquote\n</blockquote>',
    '<?php\napprove changes UI/InInstruction\n?>',
    '<!DOCTYPE\napprove changes UI/InDeclaration\n>',
    '<![CDATA[\napprove changes UI/InData\n]]>',
    '<img alt="\napprove changes UI/InAttribute\n" src="x">',
    // A line that starts with a comment is HTML, and backticks mean nothing in it.
    '<!-- x --> Use `<pre>` here\n\napprove changes UI/InPre',
    '`<!-- x -->` ``\napprove changes UI/InCodeOverLines\n``',
    // Code in backticks can go on in the next line.
    'See https://a.co/`<pre>`\napprove changes UI/InPre',
    'See http://a.example/`x `\napprove changes UI/InCodeOverLines\n`',
    'See www.a.example/`x `\napprove changes UI/InCodeOverLines\n`',
    '[a](/`u) `\napprove changes UI/InCodeOverLines\n`',
    '[a](/u "`") `\napprove changes UI/InCodeOverLines\n`',
    '\\<!-- <pre> -->\napprove changes UI/InPre\n</pre>', // not a comment, nor the next one to its end
    'x <!-- <pre> --->\napprove changes UI/InPre\n</pre>',
    'To approve, write `\napprove changes UI/InCodeOverLines\n`',
    '`<!--` --> `\napprove changes UI/InCodeOverLines`',
    'Comment this: ```\napprove changes UI/InCodeOverLines```',
    '\\`<pre>`\napprove changes UI/InCodeOverLines`', // the first backtick is escaped
    '- ```\n  log\n```\napprove changes UI/InSecondFence\n```',
    '- see:\n\n  ```\n  log\n```\napprove changes UI/InSecondFence\n```',
    '1. see:\n\n    ```\n   approve changes UI/InDeeperFence\n    ```',
    '- see:\n\n  ```\n     ```\napprove changes UI/InFenceStillOpen\n  ```',
    // Only a list that starts with 1 can start below a line of text: this 2. is text, and its backticks open nothing.
    'I ran the tests again.\n2. ```\n   pnpm test\n   ```\napprove changes UI/InSecondFence\n```',
    '2. ```\n   pnpm test\n   ```\napprove changes UI/InSecondFence',
    '-```\n ```\napprove changes UI/InSecondFence\n```', // no list item without the space
  ]) {
    assert.deepEqual(approvalTargets(`approve changes UI/A\n${unclear}`), ['ui/a'], unclear);
  }
  // The line itself is read before what is unclear in it: a title can have a < or a backtick.
  assert.deepEqual(approvalTargets('approve changes UI/List<T>\napprove changes UI/A'), ['ui/list<t›']);
  assert.deepEqual(approvalTargets('\ufeff```\napprove changes UI/InFenceAfterByteOrderMark\n```'), []);
});

test("parseApprovals: no action's report is an approval, whoever wrote it", () => {
  // With a user's token (PAT), every report comment is a person's: each action must skip them all.
  const reports = [
    '<!-- storydiff-bot -->',
    '<!-- storydiff-bot part=2 -->',
    '<!-- storydiff-ios-bot -->',
    '<!-- storydiff-android-bot part=3 -->',
    '<!-- storydiff-rn-bot -->',
    '<!-- visual-regression-bot -->',
  ].map((marker) => comment(`${marker}\n## Storydiff\n\napprove changes UI/Button`, { user: { type: 'User', login: 'pat-owner' } }));
  assert.deepEqual(parseApprovals(reports), []);
});

test('approvalTargets: a note after two spaces or a tab is not part of the name', () => {
  const body = [
    'approve changes UI/Button            # every variant of the component',
    'approve changes UI/Card › Default\t# one story',
    'approve changes Pages/Issue #12',
    'approve changes Pages/Issue #13  # and a note',
    'approve changes UI/Tag #1 # one space: part of the name',
    'approve changes   # nothing but a note',
    'approve changes UI/Last  # a note\r', // half of a Windows line end
  ].join('\n');
  assert.deepEqual(approvalTargets(body), [
    'ui/button',
    'ui/card›default',
    'pages/issue #12',
    'pages/issue #13',
    'ui/tag #1 # one space: part of the name',
    'ui/last',
  ]);
});

for (const [name, body] of Object.entries(HOSTILE_COMMENTS)) {
  test(`a comment of any shape is read in linear time: ${name}`, () => {
    const comments = [comment(body), comment(`${m.marker}\n${body}`)];
    inFiveSeconds(() => [parseApprovals(comments), readLooks(reportComments(comments, m, 'dev'))]);
  });
}

test('canApprove: write access or more (maintain counts as write; triage as read)', () => {
  assert.deepEqual(['admin', 'write', 'read', 'none', ''].map(canApprove), [true, true, false, false, false]);
});
