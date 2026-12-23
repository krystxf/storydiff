/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// The scripts that call GitHub (status.ts, evaluate.ts), against a fake API (github.ts), and the
// pure half of evaluate.ts. No browser and no Storybook: the reports are written by hand.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import { HOSTILE_COMMENTS, inFiveSeconds } from '../../native-core/__tests__/hostile-comments.ts';
import { BROKEN_REPORTS } from '../../native-core/__tests__/reports.ts';
import {
  approvalCheck,
  approvalTargets,
  canApprove,
  FORK_NOTE,
  looksBlocks,
  nextLooks,
  readLooks,
  norm,
  paginate,
  parseApprovals,
  renderComment,
  reportComments,
} from '../src/evaluate.ts';
import type { GhComment } from '../src/github.ts';
import { readLatestBuild } from '../src/latest-build.ts';
import type { CaptureError, Report, ReportItem } from '../src/lib.ts';
import { FakeGitHub, run } from './github.ts';

const GITHUB = { server: 'https://github.com', repository: 'o/r' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-github-'));
let gh: FakeGitHub;
before(async () => (gh = await new FakeGitHub().start()));
after(async () => {
  await gh.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A story as report.json has it once --record-looks has run. */
type Item = ReportItem & { look?: string };
const [LOOK_A, LOOK_B] = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'];
const item = (over: Partial<Item>): Item => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  theme: 'light',
  key: 'ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  look: LOOK_A,
  ...over,
});
const reportOf = (items: ReportItem[]): Report => {
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const i of items) totals[i.status]++;
  const imageUrls = Object.fromEntries(
    items.flatMap((i) => Object.values(i.images ?? {})).map((f) => [f, `https://github.example/user-attachments/${f}`]),
  );
  return { totals, items, minPixels: 20, threshold: 0.1, imageUrls };
};
/** Approved by name, whatever the stories look like. */
const byName = (approved: string[]) => {
  const named = new Set(approved.map(norm));
  return (i: ReportItem) => named.has(norm(i.title)) || named.has(norm(`${i.title} › ${i.name}`));
};
const render = (report: Report, approved: string[] = []) =>
  renderComment(report, { isApproved: byName(approved), headSha: 'abcdef1234', imgUrl: (f) => `https://x/${f}` });
const comment = (body: string, extra: Partial<GhComment> = {}): GhComment => ({
  id: 1,
  body,
  html_url: '',
  updated_at: '2026-06-01T12:00:00Z',
  user: { type: 'User', login: 'dev' },
  ...extra,
});

describe('status.ts', () => {
  it('calls the API that GITHUB_API_URL names (GitHub Enterprise Server)', async () => {
    const env = {
      STATUS_TOKEN: 't',
      GITHUB_REPOSITORY: 'o/r',
      HEAD_SHA: 'abc123',
      GITHUB_API_URL: gh.url,
      GITHUB_SERVER_URL: 'https://ghe.example',
    };
    const res = await run('status.ts', { ...env, GITHUB_RUN_ID: '9' }, { cwd: tmp, args: ['pending', 'Building Storybook…'] });
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(gh.statuses.at(-1), {
      sha: 'abc123',
      state: 'pending',
      context: 'storydiff',
      description: 'Building Storybook…',
      target_url: 'https://ghe.example/o/r/actions/runs/9',
    });
  });
});

describe('a token with a line break in it', () => {
  // fetch() repeats a header that it refuses in its error.
  const [first, second] = ['ghp_firstHalf', 'secondHalf'];
  const runs = (script: string, token: string) =>
    run(
      script,
      {
        GITHUB_TOKEN: token,
        STATUS_TOKEN: token,
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: gh.url,
      },
      { cwd: tmp, args: script === 'status.ts' ? ['pending', 'Working…'] : [] },
    );

  for (const script of ['status.ts', 'evaluate.ts']) {
    it(`is not printed by ${script}`, async () => {
      // The last three end in white space that fetch() does not leave out.
      const ends = ['\u00a0', '\v', '\f'].map((end) => `${first}\n${end}`);
      for (const token of [`${first}\n${second}`, `\n${first}`, `${first} ${second}\n`, ...ends]) {
        const { stdout, stderr } = await runs(script, token);
        assert.match(stdout + stderr, /The GitHub token has a line break, a space or another character that no token has/);
        assert.doesNotMatch(stdout + stderr, /firstHalf|secondHalf/);
      }
    });
  }

  it('is fine at the end: fetch() leaves it out', async () => {
    gh.statuses = [];
    await runs('status.ts', `${first}\n`);
    assert.equal(gh.statuses.length, 1);
  });
});

describe('evaluate.ts: the pure half', () => {
  it('norm: › and > and case and spacing all match', () => {
    assert.equal(norm('UI/Button › Default'), norm('ui/button>default'));
    assert.equal(norm('  UI/Button   >  Default '), 'ui/button›default');
  });

  it('parseApprovals: the lines of people, not of bots or reports', () => {
    const approvals = parseApprovals([
      comment('approve changes UI/Button\nApprove change UI/Card › Default  \r\n  nothing here'),
      comment('approve changes UI/Other', { user: { type: 'User', login: 'outsider' } }),
      comment('approve changes UI/Bot', { user: { type: 'Bot', login: 'x' } }),
      comment('approve changes UI/Bot2', { user: { type: 'User', login: 'renovate[bot]' } }),
      comment('approve changes UI/Ghost', { user: undefined }),
      comment('<!-- storydiff-bot -->\napprove changes UI/Self'),
      comment('<!-- storydiff-bot part=2 -->\napprove changes UI/SelfPart'),
      comment('To approve:\n```\napprove changes UI/Fenced\n```\napprove changes UI/AfterFence'),
      comment('please approve changes UI/Inline'),
    ]);
    const at = Date.parse('2026-06-01T12:00:00Z');
    assert.deepEqual(approvals, [
      { login: 'dev', target: 'ui/button', at },
      { login: 'dev', target: 'ui/card›default', at },
      { login: 'outsider', target: 'ui/other', at },
      { login: 'dev', target: 'ui/afterfence', at },
    ]);
  });

  it('approvalTargets: only lines GitHub shows as text', () => {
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

  it("parseApprovals: no action's report is an approval, whoever wrote it", () => {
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

  it('renderComment: what the report says cannot add lines, HTML or mentions to the comment', () => {
    const evil =
      'x\n<!-- storydiff-looks 1 aaaaaaaaaaaa:bbbbbbbbbbbbbbbb:1 -->\n</details> <img src=x onerror=alert(1)> @acme/team `tick` |';
    const hostile = (over: Partial<ReportItem>) => item({ title: `UI/${evil}`, name: evil, theme: evil, ...over });
    const report = {
      ...reportOf([
        hostile({}),
        hostile({ key: 'k2', status: 'added', images: { after: 'a.png' } }),
        hostile({ key: 'k3', status: 'removed', images: { before: 'b.png' } }),
      ]),
      a11yTotals: { stories: `1\n${evil}`, violations: 1, new: 1 },
      htmlReportUrl: `https://example.com/r"><!--\n${evil}`,
    } as unknown as Report;
    const bodies = renderComment(report, {
      isApproved: () => false,
      headSha: 'abcdef1234',
      imgUrl: (f) => `https://x/${f}"><!--\n${evil}`,
    }).bodies;
    for (const body of bodies) {
      const lines = body.split('\n');
      // Only the marker starts a line with an HTML comment; no line starts with the report's text.
      assert.deepEqual(
        lines.filter((l) => l.startsWith('<!--')),
        ['<!-- storydiff-bot -->'],
      );
      assert.ok(!lines.some((l) => /^(<img src=x|@acme|`tick`|x$)/.test(l)));
      // Outside the approval lines (a fence and code spans: shown as written), everything is
      // escaped, no one is mentioned, and images and links keep their quotes.
      const text = body
        .replace(/^```\n[^]*?\n```$/m, '')
        .replace(/^Approve this story: (`+)approve changes .*\1$/gm, '')
        .replace(/`[^`\n]*`/g, '');
      assert.ok(!text.includes('<img src=x') && !text.includes('"><'));
      assert.doesNotMatch(text.replace(/="[^"]*"/g, ''), /@acme/);
      assert.match(body, /<summary><b>UI\/x &lt;!-- storydiff-looks/);
      assert.match(body, /&lt;\/details&gt; &lt;img src=x onerror=alert\(1\)&gt; @\u2060acme\/team 'tick' '/);
      // A table row keeps its three cells.
      for (const row of lines.filter((l) => l.startsWith('| <img'))) assert.equal(row.split('|').length, 5, row);
    }
    // The approval line shows the title as written, to copy, backticks and all.
    assert.ok(bodies[0].includes('approve changes UI/x <!-- storydiff-looks 1'), 'in the fence, as written, on one line');
    const tick = renderComment(reportOf([item({ title: 'UI/`Code`', name: 'A' })]), { isApproved: () => false, imgUrl: (f) => f });
    assert.ok(tick.bodies[0].includes('Approve this story: ``approve changes UI/`Code` › A``'));
  });

  it('renderComment: links only the HTML report that a run of this repository uploaded', () => {
    // A fork's pull request brings its own report, and the comment is the action's.
    const runsUrl = 'https://ghe.example/acme/app/actions/runs/';
    const bodyFor = (htmlReportUrl: string, name = 'Primary') =>
      renderComment({ ...reportOf([item({ name })]), htmlReportUrl }, { isApproved: () => false, imgUrl: (f) => f, runsUrl }).bodies[0];
    const own = `${runsUrl}12/artifacts/34`;
    assert.ok(bodyFor(own).includes(`<a href="${own}">Open the HTML report</a>`));
    for (const other of [
      'https://evil.example/login',
      'https://github.com/acme/app/actions/runs/12/artifacts/34', // another host than the run's
      'https://ghe.example/acme/other/actions/runs/12/artifacts/34',
      `${runsUrl}../../../../evil/app`,
      `${own}/../../../../../../evil/app`,
      `${own}?x`,
      `x${own}`,
      '',
    ]) {
      assert.doesNotMatch(bodyFor(other), /href|Open the HTML report/, other);
    }
    const errors: CaptureError[] = [
      {
        id: 'x',
        key: 'k',
        title: '[t](https://evil.example)',
        name: 'n',
        theme: 'light',
        side: 'head',
        error: '![i](HTTPS://evil.example/i) WWW.evil.example \\[a\\] x@-evil.example e/x#1 e/x/issues/1 e/xGH-1',
      },
    ];
    const { bodies } = renderComment({ ...reportOf([]), errors }, { isApproved: () => false, imgUrl: (f) => f });
    assert.match(
      bodies[0],
      /<b>&#91;t&#93;\(https&#58;\/\/evil\.example\) › n .*: !&#91;i&#93;\(HTTPS&#58;\/\/evil\.example\/i\) WWW&#46;evil\.example &#92;&#91;a&#92;&#93; x@\u2060-evil\.example e\/x#\u20601 e\/x\/issues\/\u20601 e\/xGH-\u20601\n/,
    );
  });

  it('approvalTargets: a note after two spaces or a tab is not part of the name', () => {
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

  describe('a comment of any shape is read in linear time', () => {
    for (const [name, body] of Object.entries(HOSTILE_COMMENTS)) {
      it(name, () => {
        const comments = [comment(body), comment(`<!-- storydiff-bot -->\n${body}`)];
        inFiveSeconds(() => [parseApprovals(comments), readLooks(reportComments(comments, 'dev'))]);
      });
    }
  });

  it('canApprove: write access or more (maintain counts as write; triage as read)', () => {
    assert.deepEqual(['admin', 'write', 'read', 'none', '', undefined].map(canApprove), [true, true, false, false, false, false]);
  });

  it("reportComments: the token's own marked comments, part 1 first, the legacy marker too", () => {
    const own = { type: 'Bot', login: 'github-actions[bot]' };
    const found = reportComments(
      [
        comment('<!-- storydiff-bot part=2 -->\nsecond', { id: 2, user: own }),
        comment('<!-- visual-regression-bot -->\nfirst, from v2.3.0', { id: 1, user: own }),
        comment('<!-- storydiff-bot -->\nspoofed', { id: 3 }),
        comment('<!-- storydiff-bot part=99 -->\nspoofed', { id: 4 }),
        comment("<!-- storydiff-ios-bot -->\niOS's", { id: 5, user: own }),
        comment('approve changes UI/Button', { id: 6, user: own }),
      ],
      'GitHub-Actions[bot]',
    );
    assert.deepEqual(
      found.map((c) => c.id),
      [1, 2],
    );
  });

  it('paginate: blocks are never split; parts carry markers and navigation', () => {
    assert.deepEqual(paginate({ head: 'H', blocks: ['a', 'b'], footer: 'F' }, 100), ['HabF']);
    const parts = paginate({ head: 'HEAD\n', blocks: ['x'.repeat(40), 'y'.repeat(40), 'z'.repeat(40)], footer: '\nFOOT' }, 100);
    assert.equal(parts.length, 2);
    assert.ok(parts[0].startsWith('HEAD\n' + 'x'.repeat(40) + 'y'.repeat(40)));
    assert.ok(parts[0].endsWith('<sub>Continued in the next comment (part 2/2).</sub>\n'));
    assert.ok(parts[1]?.startsWith(`<!-- storydiff-bot part=2 -->\n## 🖼️ Storydiff · part 2/2\n\n${'z'.repeat(40)}\nFOOT`));
  });

  it('renderComment: changes block until approved, per component or per story', () => {
    const report = reportOf([
      item({}),
      item({ theme: 'dark', key: 'k2' }),
      item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' }),
    ]);
    let r = render(report);
    assert.equal(r.blocking, true);
    assert.equal(r.description, '3 visual change(s) need approval');
    assert.match(r.bodies[0], /```\napprove changes UI\/Button\napprove changes UI\/Card\n```/);
    r = render(report, ['UI/Button']);
    assert.equal(r.description, '1 visual change(s) need approval');
    r = render(report, ['ui/button', 'UI/Card > Default']);
    assert.equal(r.blocking, false);
    assert.equal(r.description, 'All 3 visual change(s) approved');
  });
  it('renderComment: a failed capture blocks, whatever is approved', () => {
    const error = (over: Partial<CaptureError> = {}): CaptureError => ({
      key: 'ui-chart--default__light',
      id: 'ui-chart--default',
      title: 'UI/Chart',
      name: 'Default',
      theme: 'light',
      side: 'head',
      error: 'story did not render\n    at render',
      ...over,
    });
    // Nothing else to say: not "no visual changes", which it cannot know.
    let r = render({ ...reportOf([item({ status: 'unchanged', images: undefined })]), errors: [error()] });
    assert.equal(r.blocking, true);
    assert.equal(r.description, '1 screenshot(s) could not be taken');
    assert.match(r.bodies[0], /⚠️ \*\*1\*\* not captured · 1 unchanged · `abcdef1`\n/);
    assert.match(r.bodies[0], /⛔ \*\*1 screenshot could not be taken\*\*/);
    assert.doesNotMatch(r.bodies[0], /ignore-story-names/);
    assert.match(r.bodies[0], /### ⚠️ Not captured\n\n- <b>UI\/Chart › Default · <i>light<\/i><\/b>, on this PR: story did not render\n/);
    assert.doesNotMatch(r.bodies[0], /No visual changes|visual change.* approv/);

    r = render({ ...reportOf([]), errors: [error({ side: 'both' }), error({ side: 'base' })] });
    assert.equal(r.description, '2 screenshot(s) could not be taken');
    assert.match(r.bodies[0], /, on this PR and its base: /);
    assert.match(r.bodies[0], /, on the base: /);
    assert.match(r.bodies[0], /If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`\./);

    // An approval covers changes, not a capture that failed.
    const changed = { ...reportOf([item({})]), errors: [error()] };
    assert.equal(render(changed).description, '1 screenshot(s) could not be taken, 1 visual change(s) need approval');
    r = render(changed, ['UI/Button', 'UI/Chart']);
    assert.equal(r.blocking, true);
    assert.equal(r.description, '1 screenshot(s) could not be taken');
  });

  it('renderComment: thousands of components still fit, and say how many more there are', () => {
    const items = Array.from({ length: 2500 }, (_, i) =>
      item({ id: `c${i}`, title: `Components/Very/Long/Path/Component${i}`, key: `k${i}` }),
    );
    const r = render(reportOf(items));
    assert.ok(r.bodies.every((b) => b.length <= 65536));
    const first = r.bodies[0];
    assert.equal((first.match(/^approve changes Components/gm) ?? []).length, 50);
    assert.match(first, /…and 2450 more components: each story below has its approval line\./);
    assert.equal((r.bodies.join('\n').match(/Approve this story: `approve changes/g) ?? []).length, 2500);
  });

  it('paginate: a block too long for any comment is left out with a note', () => {
    const parts = paginate({ head: 'H\n', blocks: ['a', 'x'.repeat(500), 'b'], footer: 'F' }, 100);
    assert.ok(parts.every((p) => p.length < 300));
    assert.match(parts.join(''), /A story's section is too long for a GitHub comment \(500 characters\) and is left out/);
    assert.match(parts.at(-1)!, /bF$/);
  });

  it('looks: the record round-trips, keeps the time of a look it knows, and starts a new one over', () => {
    const at = (iso: string) => Date.parse(iso);
    const own = (body: string, updated = '2026-06-01T12:00:00Z'): GhComment =>
      comment(`<!-- storydiff-bot -->\n${body}`, { updated_at: updated });
    const a = item({ look: 'aaaaaaaaaaaaaaaa' });
    const card = item({ title: 'UI/Card', name: 'Default', key: 'k2', look: 'cccccccccccccccc' });
    let looks = nextLooks(readLooks([]), [a, card, item({ key: 'k3', status: 'added' }), item({ key: 'k4', look: 'not a look' })]);
    assert.deepEqual(
      [...looks.values()],
      [
        { look: 'aaaaaaaaaaaaaaaa', since: undefined },
        { look: 'cccccccccccccccc', since: undefined },
      ],
    );
    looks = readLooks([own(looksBlocks(looks).join(''))]);
    assert.deepEqual(
      [...looks.values()].map((l) => l.since),
      [at('2026-06-01T12:00:00Z'), at('2026-06-01T12:00:00Z')],
    );
    looks = readLooks([own(looksBlocks(nextLooks(looks, [a, card])).join(''), '2026-06-02T08:00:00Z')]);
    assert.deepEqual(
      [...looks.values()].map((l) => l.since),
      [at('2026-06-01T12:00:00Z'), at('2026-06-01T12:00:00Z')],
    );
    const b = { ...a, look: 'bbbbbbbbbbbbbbbb' };
    const next = nextLooks(looks, [b, card]);
    assert.deepEqual(
      [...next.values()].map((l) => l.since),
      [undefined, at('2026-06-01T12:00:00Z')],
    );

    const approval = (target: string, iso: string) => ({ login: 'dev', target: norm(target), at: at(iso) });
    const check = approvalCheck(
      [approval('UI/Button', '2026-06-01T12:00:00Z'), approval('UI/Card › Default', '2026-06-01T12:00:01Z')],
      looks,
    );
    assert.equal(check.isApproved(a), false, 'written in the same second as the comment: not after it');
    assert.equal(check.wasApproved!(a), true);
    assert.equal(check.isApproved(card), true);
    const edited = [approval('UI/Button', '2026-06-01T12:00:01Z'), approval('UI/Button', '2026-05-31T12:00:00Z')];
    assert.equal(approvalCheck(edited, looks).isApproved(a), true, 'an earlier comment, edited after a later one was written');
    assert.equal(approvalCheck([approval('UI/Button', '2026-06-01T12:00:01Z')], next).isApproved(b), false, 'a new look');
  });

  it('looks: only whole record lines count; a story recorded twice keeps its later time; lines stay short', () => {
    const story = (n: number) => item({ key: `k${n}`, look: 'aaaaaaaaaaaaaaaa' });
    const lines = looksBlocks(nextLooks(new Map(), [story(1)]));
    const [, entry = ''] = lines[0]?.match(/ ([0-9a-f]{12}:[0-9a-f]{16}):- /) ?? [];
    const read = (body: string) => readLooks([comment(body, { updated_at: '2026-06-01T12:00:00Z' })]);
    assert.equal(read(`x <!-- storydiff-looks 1 ${entry}:1 -->`).size, 0, 'not at the start of a line');
    assert.equal(read(`<!-- storydiff-looks 1 ${entry}:1 --> x`).size, 0, 'not the whole line');
    assert.equal(read(`<!-- storydiff-looks 1 ${entry}:1 zz:1 -->`).size, 1, 'a malformed entry is skipped');
    const twice = (a: string, b: string) => [...read(`<!-- storydiff-looks 1 ${a} -->\n<!-- storydiff-looks 1 ${b} -->`).values()];
    const look = 'aaaaaaaaaaaaaaaa';
    assert.deepEqual(twice(`${entry}:1`, `${entry}:2`), [{ look, since: 2000 }], 'twice: the later time');
    assert.deepEqual(twice(`${entry}:2`, `${entry}:1`), [{ look, since: 2000 }], 'in either order');
    const other = entry.replace(look, 'bbbbbbbbbbbbbbbb');
    assert.deepEqual(twice(`${entry}:1`, `${other}:2`), [], 'twice with two looks: dropped');
    assert.deepEqual(twice(`${entry}:1 ${other}:2`, `${entry}:3`), [], 'also when the first look comes back');
    const record = (n: number) =>
      looksBlocks(
        nextLooks(
          new Map(),
          Array.from({ length: n }, (_, k) => story(k)),
        ),
      );
    assert.equal(record(1600).length, 1, 'in one line, a write that fails between two comments cannot lose a half');
    const many = record(2000);
    assert.ok(many.length > 1 && many.every((l) => l.length <= 60000 + 40));
    assert.equal(readLooks([comment(many.join(''), { updated_at: '2026-06-01T12:00:00Z' })]).size, 2000);
  });
});

describe('evaluate.ts against the API', () => {
  const reportFile = path.join(tmp, 'report.json');
  const evaluate = async (
    report: Report | string,
    env: Record<string, string> = {},
    opts: { ok: boolean; args?: string[] } = { ok: true },
  ) => {
    fs.writeFileSync(reportFile, typeof report === 'string' ? report : JSON.stringify(report));
    const res = await run(
      'evaluate.ts',
      {
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abcdef1234',
        GITHUB_API_URL: gh.url,
        REPORT: reportFile,
        ...env,
      },
      { cwd: tmp, args: opts.args },
    );
    if (opts.ok) assert.equal(res.code, 0, res.stderr);
    return res;
  };
  beforeEach(() => {
    gh.comments = [];
    gh.statuses = [];
    gh.me = { login: 'github-actions[bot]', type: 'Bot' };
    gh.graphql = true;
    gh.permissions = { maintainer: 'write' };
    gh.deleteError = 0;
    gh.createsLeft = Infinity;
    gh.commentsError = 0;
    gh.statusError = 0;
  });

  it('writes one sticky comment, updates it in place, and sets the status', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    assert.match(gh.bodiesBy()[0] ?? '', /^<!-- storydiff-bot -->\n## 🖼️ Storydiff\n/);
    assert.deepEqual(
      gh.statuses.map((s) => [s.sha, s.state, s.context, s.description]),
      [['abcdef1234', 'failure', 'storydiff', '1 visual change(s) need approval']],
    );
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'the same comment, updated');
    assert.match(gh.bodiesBy()[0] ?? '', /✅ All 1 visual change approved\./);
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('fails on a story that could not be captured, and an approval written meanwhile does not cover it', async () => {
    const primary = item({});
    const secondary = item({ name: 'Secondary', key: 'ui-button--secondary__light', look: LOOK_B });
    const { id, title, name, theme, key } = primary;
    const last = () => [gh.statuses.at(-1)!.state, gh.statuses.at(-1)!.description];
    await evaluate(reportOf([primary]));

    // Primary fails: whoever approves the component now sees only Secondary.
    for (const side of ['head', 'base', 'both'] as const) {
      const failing = { ...reportOf([secondary]), errors: [{ id, title, name, theme, key, side, error: 'crashed' }] };
      await evaluate(failing);
      assert.deepEqual(last(), ['failure', '1 screenshot(s) could not be taken, 1 visual change(s) need approval'], side);
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(failing);
      assert.deepEqual(last(), ['failure', '1 screenshot(s) could not be taken'], side);
      if (side !== 'both') gh.comments = gh.comments.filter((c) => c !== approval);
    }

    // Primary is back with the look of the first report, which that approval did not see.
    await evaluate(reportOf([primary, secondary]));
    assert.deepEqual(last(), ['failure', '1 visual change(s) need approval']);
  });

  it('never lets two stories with one key share an approval', async () => {
    const twins = (look: string) => reportOf([item({ look }), item({ name: 'Secondary', look: LOOK_B })]);
    await evaluate(reportOf([item({ look: LOOK_B })]));
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(reportOf([item({ look: LOOK_B })]));
    assert.equal(gh.statuses.at(-1)!.state, 'success');
    // Primary has a look that nobody approved, under the key of the look that is approved.
    const res = await evaluate(twins(LOOK_A), {}, { ok: false });
    assert.equal(res.code, 1);
    assert.equal(gh.statuses.at(-1)!.state, 'error');
    assert.match(gh.statuses.at(-1)!.description, /^report\.json: items\[1\]\.key is /);
  });

  it('says whether it has set the status: the last step of the action then leaves it as it is', async () => {
    const output = path.join(tmp, 'output');
    const says = async (report: Report | string) => {
      fs.rmSync(output, { force: true });
      await evaluate(report, { GITHUB_OUTPUT: output }, { ok: false });
      return fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
    };
    assert.equal(await says(reportOf([item({})])), 'status-set=true\n');
    assert.equal(await says('{}'), 'status-set=true\n', 'an error status too');
    gh.statusError = 502;
    assert.equal(await says(reportOf([item({})])), '');
  });

  it('a status that GitHub answers with a 404 is not set, and not said to be', async () => {
    const output = path.join(tmp, 'output-404');
    fs.writeFileSync(output, '');
    gh.statusError = 404;
    const res = await evaluate(reportOf([]), { GITHUB_OUTPUT: output }, { ok: false });
    assert.equal(res.code, 1);
    assert.match(res.stderr, /POST .*\/statuses\/abcdef1234 -> 404/);
    assert.doesNotMatch(res.stdout, /status=/);
    assert.equal(fs.readFileSync(output, 'utf8'), '');
  });

  it('--record-looks leaves a report it cannot read to the check, which sets the status', async () => {
    const [broken] = BROKEN_REPORTS;
    assert.ok(broken);
    fs.writeFileSync(reportFile, broken.json);
    const res = await run('evaluate.ts', { REPORT: reportFile }, { cwd: tmp, args: ['--record-looks'] });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /report\.json as it is: report\.json: not valid JSON/);
    assert.equal(fs.readFileSync(reportFile, 'utf8'), broken.json);
  });

  // The other half of the status-set output above.
  it('the last step of the action runs only when the check has set no status', () => {
    const steps = fs.readFileSync(path.join(import.meta.dirname, '../../../action.yml'), 'utf8').split(/^    - name: /m);
    assert.match(
      steps.find((s) => s.includes('id: evaluate'))!,
      /run: node .*\/evaluate\.ts"/,
    );
    const last = steps.filter((s) => s.includes('Storydiff did not finish'));
    assert.equal(last.length, 1);
    assert.match(last[0] ?? '', /if: .* && steps\.evaluate\.outputs\.status-set != 'true'\n/);
  });

  it('sets a status that GitHub accepts, whatever the report says', async () => {
    const report = JSON.stringify(reportOf([item({})]));
    for (const [status, shown] of [
      ['🔴', '"?"'],
      [`${'x'.repeat(38)}🔴`, `"${'x'.repeat(38)}\uFFFD`], // cut in the middle of the emoji
      ['ボタン', '"ボタン"'],
      ['x'.repeat(200), `"${'x'.repeat(39)}`],
    ]) {
      await evaluate(report.replace('"status":"changed"', `"status":"${status}"`), {}, { ok: false });
      const last = gh.statuses.at(-1)!;
      assert.equal(last.state, 'error');
      assert.equal(last.description, `report.json: items[0].status is ${shown}, expected one of changed, added, removed, unchanged`);
    }
    assert.equal(gh.statuses.length, 4);
  });

  it('cuts a long reason to the 140 characters that GitHub accepts', async () => {
    const before = `${'b'.repeat(200)}.png`;
    const report = { ...reportOf([item({ images: { before, after: 'a.png', diff: 'd.png' } })]), imageUrls: {} };
    await evaluate(report, {}, { ok: false });
    assert.deepEqual(
      gh.statuses.map((s) => s.description),
      [`Missing attachment URL: ${before}`.slice(0, 140)],
    );
  });

  describe('a failure after the report is read does not leave a green status', () => {
    const approve = async () => {
      await evaluate(reportOf([item({})]));
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(reportOf([item({})]));
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      return approval;
    };
    const endsAsError = async (report: Report, reason: RegExp) => {
      const res = await evaluate(report, {}, { ok: false });
      assert.equal(res.code, 1);
      assert.match(res.stderr, reason);
      assert.equal(gh.statuses.at(-1)!.state, 'error');
      assert.match(gh.statuses.at(-1)!.description, reason);
    };

    it('an approval is withdrawn, and GitHub does not answer with the comments', async () => {
      const approval = await approve();
      gh.comments = gh.comments.filter((c) => c !== approval);
      gh.commentsError = 502;
      await endsAsError(reportOf([item({})]), /GET .*\/comments\S* -> 502/);
      gh.commentsError = 0;
      await evaluate(reportOf([item({})]));
      assert.equal(gh.statuses.at(-1)!.state, 'failure', 'the next run decides again');
    });

    it('GitHub answers with something that is not a comment', async () => {
      await approve();
      gh.comment('dev', 'hello', { updated_at: undefined });
      await endsAsError(reportOf([item({})]), /GitHub's answer has a comment with a wrong id, body, address or time/);
    });

    it("GitHub answers with half of a comment's author", async () => {
      await approve();
      Object.assign(gh.comment('dev', 'hello'), { user: { login: 'dev' } }); // no type
      await endsAsError(reportOf([item({})]), /GitHub's answer has a comment whose author has no login or type/);
    });

    it('an image has no address', async () => {
      await approve();
      await endsAsError({ ...reportOf([item({})]), imageUrls: {} }, /Missing attachment URL: b\.png/);
    });
  });

  describe('a report it cannot read: the status is an error, whatever is approved', () => {
    for (const { name, json, message } of BROKEN_REPORTS) {
      it(name, async () => {
        gh.comment('maintainer', 'approve changes UI/Button');
        const res = await evaluate(json, { GITHUB_RUN_ID: '9', GITHUB_SERVER_URL: 'https://ghe.example' }, { ok: false });
        assert.equal(res.code, 1);
        assert.equal(res.stderr, `report.json: ${message}\n`);
        assert.deepEqual(gh.statuses, [
          {
            sha: 'abcdef1234',
            state: 'error',
            context: 'storydiff',
            description: `report.json: ${message}`,
            target_url: 'https://ghe.example/o/r/actions/runs/9',
          },
        ]);
        assert.deepEqual(gh.bodiesBy(), [], 'no report comment');
      });
    }
  });

  it('links the HTML report on the GitHub that the run is on', async () => {
    const ghe = { GITHUB_SERVER_URL: 'https://ghe.example' };
    const htmlReportUrl = 'https://ghe.example/o/r/actions/runs/12/artifacts/34';
    await evaluate({ ...reportOf([item({})]), htmlReportUrl }, ghe);
    assert.ok(gh.bodiesBy()[0]?.includes(`<a href="${htmlReportUrl}">Open the HTML report</a>`));
    await evaluate({ ...reportOf([item({})]), htmlReportUrl });
    assert.equal(gh.bodiesBy()[0]?.includes('Open the HTML report'), false, 'the run is on github.com');
  });

  it('--start makes the comment that the run then fills, with the newest build for the reports that are open', async () => {
    const report = { ...reportOf([item({})]), htmlReportUrl: 'https://github.com/o/r/actions/runs/12/artifacts/34' };
    const start = async () => {
      await evaluate(report, { GITHUB_RUN_ID: '12', GITHUB_RUN_ATTEMPT: '2' }, { ok: true, args: ['--start'] });
      return fs.readFileSync(reportFile, 'utf8');
    };
    const started = await start();
    await start();
    assert.equal(gh.comments.length, 1, 'made once');
    assert.match(gh.bodiesBy()[0] ?? '', /comes here when a run succeeds\./, 'true after a failed run too');
    assert.deepEqual(gh.statuses, []);
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null);
    await evaluate(started);
    assert.equal(gh.comments.length, 1);
    const { at, ...latest } = readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB) ?? assert.fail('no line');
    assert.deepEqual(latest, { run: 12, attempt: 2, url: report.htmlReportUrl });
    assert.ok(Math.abs(Date.now() - at) < 60_000);
    await evaluate(started.replace('https://github.com/o/r/actions', 'https://evil.test/o/r/actions'));
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null, 'only an artifact of this repository');
  });

  it('--start posts nothing in a dry run', async () => {
    gh.sent = [];
    await evaluate(reportOf([item({})]), { DRY_RUN: '1' }, { ok: true, args: ['--start'] });
    assert.deepEqual(gh.sent, []);
  });

  it('leaves a report comment that has not changed as it is', async () => {
    const report = reportOf([item({})]);
    await evaluate(report); // writes the comment, with the new look's time still to come
    await evaluate(report); // writes the time down
    const own = gh.comments.find((c) => c.user.login === gh.me.login)!;
    const written = own.updated_at;
    gh.sent = [];
    await evaluate(report);
    await evaluate(report);
    assert.deepEqual(
      gh.sent.filter((r) => r.method !== 'GET' && r.path !== '/graphql').map((r) => r.method),
      ['POST', 'POST'],
      'two statuses, and no edit',
    );
    assert.equal(own.updated_at, written);
  });

  it('continues a long report in more comments, and deletes the parts it no longer needs', async () => {
    const many = Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` }));
    await evaluate(reportOf(many));
    const parts = gh.bodiesBy();
    assert.ok(parts.length > 1);
    assert.ok(parts.every((b) => b.length <= 65536));
    await evaluate(reportOf([item({})]));
    assert.equal(gh.bodiesBy().length, 1);
  });

  it("updates only the token's own report comments: a copied marker is someone else's comment", async () => {
    const report = reportOf([item({})]);
    const spoof = gh.comment('mallory', '<!-- storydiff-bot -->\n## 🖼️ Storydiff\n\n✅ All approved');
    const part = gh.comment('mallory', '<!-- storydiff-bot part=99 -->\nmine');
    await evaluate(report);
    assert.ok(spoof.body.endsWith('✅ All approved'), 'not rewritten');
    assert.ok(gh.comments.includes(part), 'not deleted');
    assert.equal(gh.bodiesBy().length, 1, 'a report comment of its own');
    assert.ok(!gh.sent.some((r) => r.method !== 'GET' && r.path.endsWith(`/comments/${spoof.id}`)));
    assert.ok(!gh.sent.some((r) => r.path.endsWith(`/comments/${part.id}`)));
  });

  it('knows its own account: a user token, a GitHub App token, the workflow token', async () => {
    const report = reportOf([item({})]);
    // A user's token (PAT): GET /user.
    gh.me = { login: 'Release-Bot-User', type: 'User' };
    await evaluate(report);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    // A GitHub App's token: GET /user refuses it, GraphQL's viewer names the app.
    gh.comments = [];
    gh.me = { login: 'my-app[bot]', type: 'Bot' };
    await evaluate(report);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    // The workflow token: the action says so, and no request is needed.
    gh.comments = [];
    gh.me = { login: 'github-actions[bot]', type: 'Bot' };
    gh.graphql = false;
    await evaluate(report, { STORYDIFF_DEFAULT_TOKEN: 'true' });
    gh.sent = [];
    await evaluate(report, { STORYDIFF_DEFAULT_TOKEN: 'true' });
    assert.equal(gh.bodiesBy().length, 1);
    assert.ok(!gh.sent.some((r) => r.path === '/user' || r.path === '/graphql'));
  });

  it('stops when it cannot tell whose comments are its own', async () => {
    gh.graphql = false;
    const res = await evaluate(reportOf([item({})]), {}, { ok: false });
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /Cannot tell which account github-token belongs to/);
    assert.equal(gh.comments.length, 0);
    assert.deepEqual(
      gh.statuses.map((s) => s.state),
      ['error'],
    );
  });

  it("skips a comment without a body, which GitHub's schema allows", async () => {
    gh.comment('dev', '', { body: undefined });
    await evaluate(reportOf([]));
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('counts only the approvals of people with write access, asking once per person who names a changed story', async () => {
    const report = reportOf([
      item({}),
      item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' }),
      item({ id: 'chip', title: 'UI/Chip', name: 'Default', key: 'k3' }),
    ]);
    gh.permissions = { reader: 'read', admin: 'admin' };
    await evaluate(report);
    gh.comment('reader', 'approve changes UI/Button\napprove changes UI/Card');
    gh.comment('stranger', 'approve changes UI/Button');
    gh.comment('admin', 'approve changes UI/Chip');
    gh.comment('reader', 'approve changes UI/Chip');
    gh.comment('bystander', 'approve changes UI/Gone\napprove changes UI/Button › Other'); // no changed story
    gh.sent = [];
    const res = await evaluate(report);
    assert.equal(gh.statuses.at(-1)!.description, '2 visual change(s) need approval');
    const asked = gh.sent.filter((r) => r.path.endsWith('/permission')).map((r) => r.path.split('/').at(-2));
    assert.deepEqual(asked.sort(), ['admin', 'reader', 'stranger']);
    assert.match(res.stdout, /Ignoring the approvals of reader: read access to o\/r; approving needs write access\./);
    assert.match(res.stdout, /Ignoring the approvals of stranger: not a collaborator of o\/r\./);

    // Access given (maintain shows as write) or taken away counts from the next evaluation.
    gh.permissions = { reader: 'write', admin: 'read' };
    await evaluate(report);
    assert.equal(gh.statuses.at(-1)!.description, 'All 3 visual change(s) approved');
  });

  describe('GitHub does not say who has access', () => {
    const report = reportOf([item({})]);
    const approve = async () => {
      gh.permissions = { maintainer: 'write' };
      await evaluate(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    };

    for (const [name, answer] of Object.entries({
      'a server error': 502,
      'a rate limit': 429,
      'a rate limit that is a 403': { status: 403, body: { message: 'You have exceeded a secondary rate limit.' } },
      'a 403 without a known reason': 403,
      'an answer without a permission': { status: 200, body: {} },
    })) {
      it(`${name} is an error, not a missing approval`, async () => {
        await approve();
        gh.permissions = { maintainer: answer };
        const res = await evaluate(report, {}, { ok: false });
        assert.equal(res.code, 1);
        assert.equal(gh.statuses.at(-1)!.state, 'error');
        assert.match(gh.statuses.at(-1)!.description, /^GET .*\/maintainer\/permission -> |^GitHub's answer has no permission$/);
        gh.permissions = { maintainer: 'write' };
        await evaluate(report);
        assert.equal(gh.statuses.at(-1)!.state, 'success', 'the next run decides again');
      });
    }

    for (const message of ['Must have push access to view collaborator permission.', 'Resource not accessible by integration']) {
      it(`a token that may not ask approves nothing: ${message}`, async () => {
        await approve();
        gh.permissions = { maintainer: { status: 403, body: { message } } };
        const res = await evaluate(report);
        assert.equal(gh.statuses.at(-1)!.description, '1 visual change(s) need approval');
        assert.match(res.stdout, /Ignoring the approvals of maintainer: cannot check their access to o\/r \(GET .* -> 403/);
      });
    }
  });

  it('reads every page of comments: the report and the approvals can be anywhere', async () => {
    const report = reportOf([item({})]);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    await evaluate(report);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'found on page 2, updated');
    assert.equal(gh.statuses.at(-1)!.state, 'success', 'the approval on page 4 counts');
  });

  it('reads 10,000 comments, and stops rather than read only some of more', async () => {
    for (let i = 0; i < 10_000; i++) gh.comment('chatter', 'x');
    await evaluate(reportOf([]));
    assert.deepEqual(
      gh.statuses.map((s) => s.state),
      ['success'],
    );
    const res = await evaluate(reportOf([]), {}, { ok: false }); // its own report is the 10,001st
    assert.notEqual(res.code, 0);
    assert.equal(
      gh.statuses.at(-1)!.description,
      '#1 has more than 10000 comments: too many to read them all. Delete some, or open a new pull request.',
    );
    assert.equal(gh.statuses.at(-1)!.state, 'error');
  });

  it('warns in the comment when the pull request comes from a fork', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    assert.equal(gh.bodiesBy()[0]?.includes(FORK_NOTE), false);
    await evaluate(report, { STORYDIFF_FORK: '1' });
    assert.ok(gh.bodiesBy()[0]?.includes(FORK_NOTE));
    assert.match(gh.bodiesBy()[0] ?? '', /^> \[!WARNING\]\n> This pull request comes from a fork\./m);
  });

  describe('two first runs overlapped and both posted the report', () => {
    /** The comments of two runs that both saw no report comment. */
    const postTwice = async (first: Report, second = first) => {
      await evaluate(second);
      const later = gh.comments.pop()!;
      await evaluate(first);
      const earlier = gh.comments.at(-1)!;
      return [earlier, gh.comment(gh.me, later.body)] as const;
    };

    it('an approval after both counts, and the later copy of each part is deleted', async () => {
      const report = reportOf([item({})]);
      const [first, second] = await postTwice(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      assert.ok(gh.comments.includes(first), 'the first one is updated');
      assert.ok(!gh.comments.includes(second), 'the other is gone');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success', 'and it stays approved');
    });

    it('an approval between the two copies does not count: the look was shown again after it', async () => {
      const report = reportOf([item({})]);
      const [first, second] = await postTwice(report);
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      approval.updated_at = second.updated_at;
      assert.ok(Date.parse(first.updated_at) < Date.parse(approval.updated_at));
      await evaluate(report);
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'failure');
    });

    it('copies that show different looks start the look over, then a new approval counts', async () => {
      const [old, head] = [reportOf([item({ look: LOOK_A })]), reportOf([item({ look: LOOK_B })])];
      await postTwice(old, head);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'failure', 'which look it was for is not known');
      assert.equal(gh.bodiesBy().length, 1);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    });

    it('also when the first copy shows the look of the head already', async () => {
      const [head, other] = [reportOf([item({ look: LOOK_A })]), reportOf([item({ look: LOOK_B })])];
      const [first, second] = await postTwice(head, other);
      await evaluate(head); // it read the comments before the approval below was there
      assert.ok(!gh.comments.includes(first), 'posted again, for a new time');
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      approval.updated_at = second.updated_at; // written with the other look on screen
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'failure');
      assert.equal(gh.bodiesBy().length, 1);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    });

    it('deletes the copies of every part of a long report', async () => {
      const long = reportOf(Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` })));
      await evaluate(long);
      const parts = gh.bodiesBy();
      assert.ok(parts.length > 1);
      for (const body of parts) gh.comment(gh.me, body);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(long);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      const markers = gh.bodiesBy().map((b) => b.split('\n')[0]);
      assert.equal(new Set(markers).size, markers.length, 'one comment per part');
    });

    it('a copy that another run deleted first is no error; any other failure ends as an error', async () => {
      const report = reportOf([item({})]);
      await postTwice(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      gh.statuses = [];
      gh.deleteError = 500;
      const res = await evaluate(report, {}, { ok: false });
      assert.notEqual(res.code, 0);
      assert.deepEqual(
        gh.statuses.map((s) => s.state),
        ['error'],
      );
      gh.deleteError = 404;
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    });

    it("leaves other people's comments with the marker alone", async () => {
      const report = reportOf([item({})]);
      const theirs = gh.comment('mallory', '<!-- storydiff-bot -->\nmine');
      await postTwice(report);
      await evaluate(report);
      assert.ok(gh.comments.includes(theirs));
      assert.equal(gh.bodiesBy().length, 1);
    });
  });

  describe('an approval covers the look it was written for', () => {
    const button = (look: string) => reportOf([item({ look }), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' })]);
    const state = () => gh.statuses.at(-1)!.description;

    it('approve, then a new look needs a new approval; the same look stays approved', async () => {
      await evaluate(button(LOOK_A));
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_A));
      assert.equal(state(), 'All 2 visual change(s) approved');
      await evaluate(button(LOOK_A)); // a rerun, or another push that leaves both as they are
      assert.equal(state(), 'All 2 visual change(s) approved');

      await evaluate(button(LOOK_B)); // a later push changes the button again
      assert.equal(state(), '1 visual change(s) need approval', 'the card keeps its approval');
      assert.match(gh.bodiesBy()[0] ?? '', /UI\/Button › Primary · <i>light<\/i><\/b> — its approval is older than these screenshots/);
      await evaluate(button(LOOK_B)); // re-evaluating does not make the old approval newer
      assert.equal(state(), '1 visual change(s) need approval');

      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(button(LOOK_B));
      assert.equal(state(), 'All 2 visual change(s) approved');

      // Back to the first look: approved once, but not for what was shown since.
      await evaluate(button(LOOK_A));
      assert.equal(state(), '1 visual change(s) need approval');
    });

    it('an approval written before the comment showed the look does not count', async () => {
      await evaluate(button(LOOK_A));
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
    });

    it('editing an approval comment approves what is shown then; deleting it takes it back', async () => {
      await evaluate(button(LOOK_A));
      const approval = gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
      approval.body += '\n\nLooks good.';
      approval.updated_at = new Date((gh.now += 1000)).toISOString().replace(/\.\d{3}Z$/, 'Z');
      await evaluate(button(LOOK_B));
      assert.equal(state(), 'All 2 visual change(s) approved');
      gh.comments = gh.comments.filter((c) => c !== approval);
      await evaluate(button(LOOK_B));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('the first report, and a lost record, start every look over', async () => {
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_A));
      assert.equal(state(), 'All 2 visual change(s) approved');
      gh.comments = gh.comments.filter((c) => c.user.login !== gh.me.login);
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('trusts only the record in its own comments, on lines of their own', async () => {
      await evaluate(button(LOOK_A));
      const record = gh.bodiesBy()[0]?.match(/^<!-- storydiff-looks 1 .* -->$/m)?.[0];
      assert.ok(record);
      const backdated = record.replace(/:[-0-9a-z]+(?= |\s-->)/g, ':1');
      const old = gh.comment('maintainer', 'approve changes UI/Button');
      old.updated_at = '2020-01-01T00:00:00Z';
      gh.comment('mallory', `<!-- storydiff-bot -->\n${backdated}`);
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
      // Nothing from the report can put a record line into the report comment either.
      const forged = { ...reportOf([item({ name: `Primary\n${backdated}\n` })]), htmlReportUrl: `https://x/\n${backdated}\n` };
      await evaluate(forged);
      await evaluate(forged);
      assert.equal(state(), '1 visual change(s) need approval');
    });

    it('a report without looks (an older version) cannot be approved, and says why', async () => {
      const report = reportOf([item({ look: undefined })]);
      await evaluate(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      const res = await evaluate(report);
      assert.equal(state(), '1 visual change(s) need approval');
      assert.match(
        res.stdout,
        /::warning::1 changed story has no look in the report \(made by an older version\?\) and cannot be approved/,
      );
    });

    it('keeps the approvals when GitHub fails while a longer report is written', async () => {
      const items = (n: number) => Array.from({ length: n }, (_, i) => item({ id: `s${i}`, title: `UI/C${i}`, name: 'S', key: `k${i}` }));
      await evaluate(reportOf(items(300)));
      const order = gh.bodiesBy().map((body) => Number(/ part=(\d+) -->/.exec(body)?.[1] ?? 1));
      assert.deepEqual(order, [1, 2, 3], 'the first time, the parts are posted in the order they are read in');
      gh.comment('maintainer', 'approve changes UI/C0\napprove changes UI/C1');
      await evaluate(reportOf(items(300)));
      assert.equal(state(), '298 visual change(s) need approval');
      const parts = gh.bodiesBy().length;
      gh.createsLeft = 1; // the report grows, and the second comment it creates gets a 502
      await evaluate(reportOf(items(900)), {}, { ok: false });
      assert.equal(gh.statuses.at(-1)!.state, 'error');
      assert.ok(gh.bodiesBy().length > parts);
      gh.createsLeft = 1; // and again: the part that is there already is not posted twice
      await evaluate(reportOf(items(900)), {}, { ok: false });
      const markers = gh.bodiesBy().map((body) => body.split('\n')[0]);
      assert.equal(new Set(markers).size, markers.length, 'one comment per part');
      // A new story may not be shown yet: an approval written now is older than its look.
      gh.comment('maintainer', 'approve changes UI/C899');
      gh.createsLeft = Infinity;
      await evaluate(reportOf(items(900)));
      assert.equal(state(), '898 visual change(s) need approval');
      await evaluate(reportOf(items(900)));
      assert.equal(state(), '898 visual change(s) need approval');
    });

    it('keeps the record of thousands of stories across comments', async () => {
      const items = Array.from({ length: 2500 }, (_, i) => item({ id: `s${i}`, title: `UI/C${i % 40}`, name: `S${i}`, key: `k${i}` }));
      await evaluate(reportOf(items));
      assert.ok(gh.bodiesBy().length > 1);
      assert.ok(gh.bodiesBy().every((b) => b.length <= 65536));
      gh.comment('maintainer', Array.from({ length: 40 }, (_, i) => `approve changes UI/C${i}`).join('\n'));
      await evaluate(reportOf(items));
      assert.equal(state(), 'All 2500 visual change(s) approved');
    });
  });

  it('--record-looks adds the look of each changed story, from its head screenshot', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'looks-'));
    fs.writeFileSync(path.join(dir, 'k1.after.png'), 'head bytes');
    fs.writeFileSync(path.join(dir, 'k2.after.png'), 'other bytes');
    const report = reportOf([
      item({ key: 'k1', look: undefined, images: { before: 'k1.before.png', after: 'k1.after.png', diff: 'k1.diff.png' } }),
      item({ key: 'k2', look: undefined, images: { before: 'b.png', after: 'k2.after.png', diff: 'd.png' } }),
      item({ key: 'k3', look: undefined, images: { before: 'b.png', after: '../k1.after.png', diff: 'd.png' } }),
      item({ key: 'k4', look: undefined, status: 'added', images: { after: 'k1.after.png' } }),
    ]);
    const file = path.join(dir, 'report.json');
    fs.writeFileSync(file, JSON.stringify(report));
    const res = await run('evaluate.ts', { REPORT: file }, { cwd: dir, args: ['--record-looks'] });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /recorded the look of 2 changed stories/);
    const items: Item[] = JSON.parse(fs.readFileSync(file, 'utf8')).items;
    const expected = (key: string, bytes: string) => createHash('sha256').update(key).update('\0').update(bytes).digest('hex').slice(0, 16);
    assert.deepEqual(
      items.map((i) => i.look),
      [expected('k1', 'head bytes'), expected('k2', 'other bytes'), undefined, undefined],
    );
  });
});
