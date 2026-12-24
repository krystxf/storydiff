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
    '-->',
    'text <!-- approve changes UI/InlineComment --> more',
    '<!-- hidden',
    'approve changes UI/InCommentToo --> approve changes UI/NotAtStart',
    'approve  changes UI/TwoSpaces', // no workflow run starts for these two
    'approve\tchanges UI/Tab',
    'approve changes UI/C',
    'approve changes   ',
  ].join('\n');
  assert.deepEqual(approvalTargets(body), ['ui/a', 'ui/indented3', 'ui/b', 'ui/c']);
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
  assert.deepEqual(['admin', 'write', 'read', 'none', '', undefined].map(canApprove), [true, true, false, false, false, false]);
});
