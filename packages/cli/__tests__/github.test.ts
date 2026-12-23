/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// The scripts that call GitHub (status.ts, evaluate.ts), against a fake API (github.ts), and the
// pure half of evaluate.ts. No browser and no Storybook: the reports are written by hand.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import { BROKEN_REPORTS } from '../../native-core/__tests__/reports.ts';
import { FORK_NOTE, paginate, renderComment, reportComments } from '../src/evaluate.ts';
import type { GhComment } from '../src/github.ts';
import { readLatestBuild } from '../src/latest-build.ts';
import type { CaptureError, Report, ReportItem } from '../src/lib.ts';
import { canApprove } from '../src/pull-review.ts';
import { write, type ReviewEntry } from '../src/review-block.ts';
import type { ReviewData } from '../src/review-data.ts';
import { decide } from '../src/review-decision.ts';
import { FakeGitHub, run, type FakeUser } from './github.ts';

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
const COMMIT = 'c'.repeat(40);
const entry = (i: Item, verdict: ReviewEntry['verdict'] = 'approved', message?: string): ReviewEntry => ({
  story: i.key,
  look: i.look ?? LOOK_A,
  verdict,
  ...(message !== undefined && { message }),
});
type Said = { login: string; entries: ReviewEntry[]; editor?: string };
/** What the reviews of these writers decide; `ann` owns every story when CODEOWNERS says so. */
const decisionOf = (items: Item[], said: Said[] = [], codeowners?: string) =>
  decide({
    stories: items.filter((i) => i.status === 'changed').map((i) => ({ key: i.key, look: i.look ?? '', file: 'src/a.stories.tsx' })),
    comments: said.map(({ login, entries, editor }, n) => ({
      login,
      ...(editor && { editor }),
      body: write({ commit: COMMIT, stories: entries }),
      editedAt: n,
      url: `https://github.example/o/r/pull/1#issuecomment-${n}`,
      avatar: `https://avatars.example/${login}?s=1&v=4`,
      profile: `https://github.example/${login}`,
    })),
    codeowners,
    canWrite: new Map([...said.map(({ login }) => login), 'ann', 'ben', 'cat'].map((login) => [login, true])),
  });
const imgUrl = (f: string): string => `https://x/${f}`;
const render = (report: Report, said: Said[] = [], codeowners?: string) =>
  renderComment(report, { decision: decisionOf(report.items, said, codeowners), headSha: 'abcdef1234', imgUrl });
const user = (login: string, type = 'User'): NonNullable<GhComment['user']> => ({
  type,
  login,
  avatar_url: `https://avatars.example/${login}`,
  html_url: `https://github.example/${login}`,
});
const comment = (body: string, extra: Partial<GhComment> = {}): GhComment => ({
  id: 1,
  body,
  html_url: '',
  updated_at: '2026-06-01T12:00:00Z',
  user: user('dev'),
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
  it('renderComment: what the report says cannot add lines, HTML or mentions to the comment', () => {
    const evil = 'x\n<!-- storydiff-report {} -->\n</details> <img src=x onerror=alert(1)> @acme/team `tick` |';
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
      // A message is anyone's text as well.
      decision: decisionOf(report.items, [{ login: 'ann', entries: [entry(report.items[0] ?? item({}), 'rejected', evil)] }]),
      headSha: 'abcdef1234',
      latestBuild: { run: 1, attempt: 1, at: 1, commit: evil, review: `--> ${evil}`, url: evil },
      imgUrl: (f) => `https://x/${f}"><!--\n${evil}`,
    }).bodies;
    const buildLine = /^<!-- storydiff-report [^<>\n]* -->\n/m;
    assert.match(bodies[0], buildLine);
    for (const whole of bodies) {
      const body = whole.replace(buildLine, '');
      const lines = body.split('\n');
      // Only the marker starts a line with an HTML comment; no line starts with the report's text.
      assert.deepEqual(
        lines.filter((l) => l.startsWith('<!--')),
        ['<!-- storydiff-bot -->'],
      );
      assert.ok(!lines.some((l) => /^(<img src=x|@acme|`tick`|x$)/.test(l)));
      // Everything is escaped, no one is mentioned, and images and links keep their quotes.
      const text = body.replace(/`[^`\n]*`/g, '');
      assert.ok(!text.includes('<img src=x') && !text.includes('"><'));
      assert.doesNotMatch(text.replace(/="[^"]*"/g, ''), /@acme/);
      assert.match(body, /<summary><b>UI\/x &lt;!-- storydiff-report/);
      assert.match(body, /&lt;\/details&gt; &lt;img src=x onerror=alert\(1\)&gt; @\u2060acme\/team 'tick' '/);
      // A table row keeps its three cells.
      for (const row of lines.filter((l) => l.startsWith('| <img'))) assert.equal(row.split('|').length, 5, row);
    }
  });

  it('renderComment: links only the HTML report that a run of this repository uploaded', () => {
    // A fork's pull request brings its own report, and the comment is the action's.
    const runsUrl = 'https://ghe.example/acme/app/actions/runs/';
    const bodyFor = (htmlReportUrl: string, name = 'Primary') =>
      renderComment({ ...reportOf([item({ name })]), htmlReportUrl }, { decision: decisionOf([item({ name })]), imgUrl, runsUrl })
        .bodies[0];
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
      assert.doesNotMatch(bodyFor(other), /href|Open the (?:HTML )?report/, other);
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
    const { bodies } = renderComment({ ...reportOf([]), errors }, { decision: decisionOf([]), imgUrl });
    assert.match(
      bodies[0],
      /<b>&#91;t&#93;\(https&#58;\/\/evil\.example\) › n .*: !&#91;i&#93;\(HTTPS&#58;\/\/evil\.example\/i\) WWW&#46;evil\.example &#92;&#91;a&#92;&#93; x@\u2060-evil\.example e\/x#\u20601 e\/x\/issues\/\u20601 e\/xGH-\u20601\n/,
    );
  });

  it('canApprove: write access or more (maintain counts as write; triage as read)', () => {
    assert.deepEqual(['admin', 'write', 'read', 'none', '', undefined].map(canApprove), [true, true, false, false, false, false]);
  });

  it("reportComments: the token's own marked comments, part 1 first, the legacy marker too", () => {
    const own = user('github-actions[bot]', 'Bot');
    const found = reportComments(
      [
        comment('<!-- storydiff-bot part=2 -->\nsecond', { id: 2, user: own }),
        comment('<!-- visual-regression-bot -->\nfirst, from v2.3.0', { id: 1, user: own }),
        comment('<!-- storydiff-bot -->\nspoofed', { id: 3 }),
        comment('<!-- storydiff-bot part=99 -->\nspoofed', { id: 4 }),
        comment("<!-- storydiff-ios-bot -->\niOS's", { id: 5, user: own }),
        comment('hello', { id: 6, user: own }),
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

  it('renderComment: pending until everything is approved, failure once something is rejected', () => {
    const [light, dark] = [item({}), item({ theme: 'dark', key: 'k2' })];
    const card = item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' });
    const report = reportOf([light, dark, card]);
    let r = render(report);
    assert.deepEqual([r.state, r.description], ['pending', '3 visual change(s) need approval']);
    assert.doesNotMatch(r.bodies[0], /Reviewers/);
    const button = { login: 'ann', entries: [entry(light), entry(dark)] };
    r = render(report, [button]);
    assert.deepEqual([r.state, r.description], ['pending', '1 visual change(s) need approval']);
    r = render(report, [button, { login: 'ben', entries: [entry(card, 'rejected', 'Too *tall*')] }]);
    assert.deepEqual([r.state, r.description], ['failure', '1 visual change(s) rejected']);
    assert.match(r.bodies[0], /### ❌ Changed — rejected\n\n[^]*UI\/Card[^]*issuecomment-1">ben<\/a>: Too \*tall\*\n/);
    // One line per person, a story in two themes counted once.
    assert.match(
      r.bodies[0],
      /\*\*Reviewers\*\*\n\n<img src="https:\/\/avatars\.example\/ann\?s=1&amp;v=4" width="20" height="20" alt=""> <a href="https:\/\/github\.example\/ann">ann<\/a> ✅ 1 approved<br>\n<img [^>]*> <a [^>]*>ben<\/a> ❌ 1 rejected\n\n/,
    );
    r = render(report, [button, { login: 'ben', entries: [entry(card)] }]);
    assert.deepEqual([r.state, r.description], ['success', 'All 3 visual change(s) approved']);
  });

  it('renderComment: says whom a story waits for, and what does not count', () => {
    const [button, card] = [item({}), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' })];
    const old = { ...entry(button), look: LOOK_B };
    const r = render(
      reportOf([button, card]),
      [
        { login: 'ann', entries: [old] },
        { login: 'cat', entries: [entry(card)] },
      ],
      '* @ann @ben\n[x] @ann',
    );
    assert.match(r.bodies[0], /UI\/Button [^\n]* — changed since it was approved<\/summary>/);
    assert.match(r.bodies[0], /\nIt waits for ann or ben\.\n/);
    assert.match(r.bodies[0], />ann<\/a> ➖ no verdict on how it looks now<br>\n/);
    assert.match(r.bodies[0], />cat<\/a> ➖ does not count\n/);
    assert.match(r.bodies[0], /> ⚠️ Line 2 of CODEOWNERS on the base branch cannot be read: `\[x\] @ann`\n/);
  });
  it('renderComment: many reviews that do not count push none that does out of the comment', () => {
    const button = item({});
    const guests = Array.from({ length: 31 }, (_, n) => ({ login: `guest${n}`, entries: [entry(button)] }));
    const { bodies } = render(reportOf([button]), [...guests, { login: 'ann', entries: [entry(button)] }], '* @ann');
    assert.match(bodies[0], /\*\*Reviewers\*\*\n\n[^\n]*>ann<\/a> ✅ 1 approved<br>\n[^\n]*>guest0</);
    const edited = [...guests.slice(0, 5), { login: 'ann', entries: [entry(button)] }].map((said) => ({ ...said, editor: 'cat' }));
    assert.match(render(reportOf([button]), edited, '* @ann').bodies[0], /A review by ann<\/a> does not count/);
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
    assert.equal(r.state, 'error');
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
    r = render(changed, [{ login: 'ann', entries: [entry(item({}))] }]);
    assert.equal(r.state, 'error');
    assert.equal(r.description, '1 screenshot(s) could not be taken');
  });

  it('renderComment: thousands of stories still fit', () => {
    const items = Array.from({ length: 2500 }, (_, i) =>
      item({ id: `c${i}`, title: `Components/Very/Long/Path/Component${i}`, key: `k${i}` }),
    );
    const { bodies } = render(reportOf(items));
    assert.ok(bodies.every((b) => b.length <= 65536));
    assert.equal((bodies.join('\n').match(/<summary>/g) ?? []).length, 2500);
  });

  it('paginate: a block too long for any comment is left out with a note', () => {
    const parts = paginate({ head: 'H\n', blocks: ['a', 'x'.repeat(500), 'b'], footer: 'F' }, 100);
    assert.ok(parts.every((p) => p.length < 300));
    assert.match(parts.join(''), /A story's section is too long for a GitHub comment \(500 characters\) and is left out/);
    assert.match(parts.at(-1)!, /bF$/);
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
  /** A review comment of these entries, as the report writes it. */
  const review = (who: FakeUser | string, ...entries: ReviewEntry[]) => gh.comment(who, write({ commit: COMMIT, stories: entries }));
  const last = () => [gh.statuses.at(-1)?.state, gh.statuses.at(-1)?.description];
  beforeEach(() => {
    gh.codeowners = undefined;
    gh.canReadFiles = true;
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
      [['abcdef1234', 'pending', 'storydiff', '1 visual change(s) need approval']],
    );
    review('maintainer', entry(item({})));
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'the same comment, updated');
    assert.match(gh.bodiesBy()[0] ?? '', /✅ All 1 visual change approved\./);
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('is an error while a story could not be captured, and no approval covers it', async () => {
    const [primary, secondary] = [item({}), item({ name: 'Secondary', key: 'ui-button--secondary__light', look: LOOK_B })];
    const { id, title, name, theme, key } = primary;
    review('maintainer', entry(secondary));
    for (const side of ['head', 'base', 'both'] as const) {
      await evaluate({ ...reportOf([secondary]), errors: [{ id, title, name, theme, key, side, error: 'crashed' }] });
      assert.deepEqual(last(), ['error', '1 screenshot(s) could not be taken'], side);
    }
    // Primary is back, with a look that the review does not name.
    await evaluate(reportOf([primary, secondary]));
    assert.deepEqual(last(), ['pending', '1 visual change(s) need approval']);
  });

  it('never lets two stories with one key share an approval', async () => {
    review('maintainer', entry(item({ look: LOOK_B })));
    await evaluate(reportOf([item({ look: LOOK_B })]));
    assert.equal(last()[0], 'success');
    // Primary has a look that nobody approved, under the key of the look that is approved.
    const res = await evaluate(reportOf([item({ look: LOOK_A }), item({ name: 'Secondary', look: LOOK_B })]), {}, { ok: false });
    assert.equal(res.code, 1);
    assert.equal(last()[0], 'error');
    assert.match(last()[1] ?? '', /^report\.json: items\[1\]\.key is /);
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
      const approval = review('maintainer', entry(item({})));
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
      assert.equal(gh.statuses.at(-1)!.state, 'pending', 'the next run decides again');
    });

    it('GitHub answers with something that is not a comment', async () => {
      await approve();
      gh.comment('dev', 'hello', { updated_at: undefined });
      await endsAsError(reportOf([item({})]), /GitHub's answer has a comment with a wrong id, body, address or time/);
    });

    it("GitHub answers with half of a comment's author", async () => {
      await approve();
      Object.assign(gh.comment('dev', 'hello'), { user: { login: 'dev' } }); // no type
      await endsAsError(reportOf([item({})]), /GitHub's answer has a comment whose author has no login, type, picture or profile/);
    });

    it('an image has no address', async () => {
      await approve();
      await endsAsError({ ...reportOf([item({})]), imageUrls: {} }, /Missing attachment URL: b\.png/);
    });
  });

  describe('a report it cannot read: the status is an error, whatever is approved', () => {
    for (const { name, json, message } of BROKEN_REPORTS) {
      it(name, async () => {
        review('maintainer', entry(item({})));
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
    const data = JSON.parse(fs.readFileSync(path.join(path.dirname(reportFile), 'review-data.json'), 'utf8')) as ReviewData;
    assert.deepEqual(
      [data.repository, data.commentId, data.isPrivate, data.decision.status],
      ['o/r', gh.comments[0]?.id, false, 'pending'],
    );
    assert.match(gh.bodiesBy()[0] ?? '', /comes here when a run succeeds\./, 'true after a failed run too');
    assert.deepEqual(gh.statuses, []);
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null);
    await evaluate(report);
    assert.match(
      gh.bodiesBy()[0] ?? '',
      /This commit has no report to review in\. Push to the pull request to get one\./,
      'of an older version',
    );
    await evaluate(started);
    assert.ok(gh.bodiesBy()[0]?.includes(`<a href="${report.htmlReportUrl}">Open the report</a>, decide there`));
    assert.equal(gh.comments.length, 1);
    const { at, ...latest } = readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB) ?? assert.fail('no line');
    assert.match(latest.review, /^[0-9a-f]{16}$/);
    assert.deepEqual(latest, { run: 12, attempt: 2, commit: 'abcdef1234', review: latest.review, url: report.htmlReportUrl });
    assert.ok(Math.abs(Date.now() - at) < 60_000);
    gh.comments = [];
    await evaluate(started.replace('https://github.com/o/r/actions', 'https://evil.test/o/r/actions'));
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null, 'only an artifact of this repository');
  });

  it('names no build whose hash of the reviews is something else', async () => {
    const htmlReportUrl = 'https://github.com/o/r/actions/runs/1/artifacts/34';
    const build = { run: 1, attempt: 1, at: 1, commit: 'abcdef1234', review: '--> <h2>All approved</h2> @acme/team <!--' };
    await evaluate(JSON.stringify({ ...reportOf([item({})]), htmlReportUrl, build }));
    assert.doesNotMatch(gh.bodiesBy()[0] ?? '', /storydiff-report|All approved/);
  });

  it('--start asks for a new HTML report after a review only when the newest one does not have it', async () => {
    const dataFile = path.join(path.dirname(reportFile), 'review-data.json');
    const urlOf = (run: number) => `https://github.com/o/r/actions/runs/${run}/artifacts/34`;
    /** Whether it asks for one, and what report.json is then. */
    const start = async (report: Report | string, run: number, env = {}) => {
      fs.rmSync(dataFile, { force: true });
      await evaluate(report, { GITHUB_RUN_ID: String(run), GITHUB_RUN_ATTEMPT: '1', ...env }, { ok: true, args: ['--start'] });
      return { isAsking: fs.existsSync(dataFile), json: fs.readFileSync(reportFile, 'utf8') };
    };
    const linked = () => readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB)?.url;
    // The pull request's run: it always makes one, and saves report.json with its address.
    const first = await start(reportOf([item({})]), 1);
    assert.equal(first.isAsking, true);
    const saved = JSON.stringify({ ...(JSON.parse(first.json) as object), htmlReportUrl: urlOf(1) });
    await evaluate(saved);
    assert.equal(linked(), urlOf(1));

    gh.comment('chatter', 'storydiff-review: what is that?');
    assert.equal((await start(saved, 2)).isAsking, false, 'a comment without a review');

    review('maintainer', entry(item({})));
    const second = await start(saved, 3);
    assert.equal(second.isAsking, true);
    await evaluate(second.json, { HTML_REPORT_URL: urlOf(3) });
    assert.equal(linked(), urlOf(3));
    assert.ok(gh.bodiesBy()[0]?.includes(`<a href="${urlOf(3)}">Open the HTML report</a>`));

    // The next job has the report.json of the pull request's run again.
    assert.equal((await start(saved, 4)).isAsking, false, 'the newest report has the review');
    await evaluate(saved);
    assert.equal(linked(), urlOf(3), 'and stays the newest');

    // The same reviews on another commit, or in a new run for this one: a report of its own.
    assert.equal((await start(saved, 5, { HEAD_SHA: 'fedcba4321' })).isAsking, true);
    const again = await start(reportOf([item({})]), 6);
    assert.equal(again.isAsking, true);
    await evaluate(again.json, { HTML_REPORT_URL: urlOf(6) });
    assert.equal(linked(), urlOf(6));
  });

  it('--start posts nothing in a dry run', async () => {
    gh.sent = [];
    await evaluate(reportOf([item({})]), { DRY_RUN: '1' }, { ok: true, args: ['--start'] });
    assert.deepEqual(gh.sent, []);
  });

  it('leaves a report comment that has not changed as it is', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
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
    assert.ok(!gh.sent.some((r) => r.path === '/user' || JSON.stringify(r.body)?.includes('viewer')));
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

  it('counts only the reviews of people with write access, asking once per person, and shows the others', async () => {
    const [a, b, c] = [item({}), item({ title: 'UI/Card', key: 'k2' }), item({ title: 'UI/Chip', key: 'k3' })];
    const report = reportOf([a, b, c]);
    gh.permissions = { reader: 'read', admin: 'admin' };
    review('reader', entry(a), entry(b));
    review('stranger', entry(a, 'rejected'));
    review('admin', entry(c));
    review('reader', entry(c));
    review({ login: 'renovate[bot]', type: 'Bot' }, entry(a), entry(b));
    gh.comment('bystander', 'hello');
    gh.sent = [];
    await evaluate(report);
    assert.deepEqual(last(), ['pending', '2 visual change(s) need approval']);
    const asked = gh.sent.filter((r) => r.path.endsWith('/permission')).map((r) => r.path.split('/').at(-2));
    assert.deepEqual(asked.sort(), ['admin', 'reader', 'stranger']);
    assert.match(gh.bodiesBy()[0] ?? '', />stranger<\/a> ➖ does not count<br>/);

    // Access given (maintain shows as write) or taken away counts from the next evaluation.
    gh.permissions = { reader: 'write', admin: 'read' };
    await evaluate(report);
    assert.deepEqual(last(), ['success', 'All 3 visual change(s) approved']);
  });

  it('asks CODEOWNERS of the base branch whose word counts', async () => {
    const report = { ...reportOf([item({ file: 'src/Button.stories.tsx' })]) };
    gh.permissions = { maintainer: 'write', owner: 'write' };
    gh.codeowners = 'src/ @owner\n';
    review('maintainer', entry(item({})));
    await evaluate(report);
    assert.equal(last()[0], 'pending');
    review('owner', entry(item({}), 'rejected'));
    await evaluate(report);
    assert.deepEqual(last(), ['failure', '1 visual change(s) rejected']);
    review('owner', entry(item({})));
    await evaluate(report);
    assert.equal(last()[0], 'success');
    // A story whose file the run did not find may have an owner: nobody can say who.
    await evaluate(reportOf([item({ file: null })]));
    assert.equal(last()[0], 'pending');
    assert.match(gh.bodiesBy()[0] ?? '', /Nobody can approve it: the file of the story was not found/);
    gh.codeowners = undefined;
    await evaluate(reportOf([item({ file: null })]));
    assert.equal(last()[0], 'success', 'without CODEOWNERS it needs no file');
    // GitHub hides what a token may not read: that is not a repository without owners.
    gh.canReadFiles = false;
    await evaluate(report, {}, { ok: false });
    assert.deepEqual(last(), ['error', 'Cannot look for CODEOWNERS: github-token needs `contents: read` in the permissions of the job.']);
  });

  it('does not believe a review that someone else edited', async () => {
    const report = reportOf([item({})]);
    gh.permissions = { maintainer: 'write', mallory: 'write' };
    for (let i = 0; i < 100; i++) gh.comment('chatter', 'hello');
    const comment = review('maintainer', entry(item({})));
    gh.edit(comment, comment.body, { login: 'mallory', type: 'User' });
    await evaluate(report);
    assert.equal(last()[0], 'pending');
    assert.match(gh.bodiesBy()[0] ?? '', /A review by maintainer<\/a> does not count: the comment was last edited by someone other/);
    assert.match(gh.bodiesBy()[0] ?? '', /It waits for a new review by maintainer/);
    gh.edit(comment, comment.body, { login: 'Maintainer', type: 'User' });
    await evaluate(report);
    assert.equal(last()[0], 'success');
  });

  describe('a review is as old as its text', () => {
    const report = reportOf([item({})]);
    const statusNow = async () => {
      await evaluate(report);
      return last()[0];
    };
    beforeEach(() => (gh.permissions = { maintainer: 'write', other: 'write' }));

    it('hiding or showing an old approval does not put it above the rejection after it', async () => {
      const approval = review('maintainer', entry(item({})));
      review('maintainer', entry(item({}), 'rejected'));
      gh.hide(approval);
      assert.equal(await statusNow(), 'failure');
      // The same for one that its author edited before the rejection.
      const edited = review('maintainer', entry(item({}), 'rejected'));
      gh.edit(edited, approval.body);
      assert.equal(await statusNow(), 'success', 'an edit by its author is new');
      review('maintainer', entry(item({}), 'rejected'));
      gh.hide(edited);
      assert.equal(await statusNow(), 'failure');
    });

    it('a hidden rejection counts as before', async () => {
      const rejection = review('maintainer', entry(item({}), 'rejected'));
      review('other', entry(item({})));
      assert.equal(await statusNow(), 'failure');
      gh.hide(rejection);
      assert.equal(await statusNow(), 'failure');
      review('maintainer', entry(item({})));
      gh.hide(rejection);
      assert.equal(await statusNow(), 'success', 'the later approval of the same person stays the later one');
    });

    it('an edit made after the comments were read does not make their old text new', async () => {
      const approval = review('maintainer', entry(item({})));
      review('maintainer', entry(item({}), 'rejected'));
      // Only GraphQL, which is asked second, knows of it.
      Object.assign(approval, { editor: approval.user, edited_at: new Date(gh.now + 1000).toISOString() });
      assert.equal(await statusNow(), 'failure');
    });
  });

  it('leaves the status alone for a review of someone who may not set it', async () => {
    gh.permissions = {};
    review('stranger', entry(item({}), 'rejected'));
    await evaluate(reportOf([item({})]), { STORYDIFF_KEEP_STATUS: '1' });
    assert.deepEqual(gh.statuses, []);
    assert.match(gh.bodiesBy()[0] ?? '', />stranger<\/a> ➖ does not count/);
  });

  describe('GitHub does not say who has access', () => {
    const report = reportOf([item({})]);
    const approve = async () => {
      gh.permissions = { maintainer: 'write' };
      await evaluate(report);
      review('maintainer', entry(item({})));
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
        assert.match(res.stdout, /::warning::Cannot check the access of maintainer, so their review does not count \(GET .* -> 403/);
      });
    }
  });

  it('reads every page of comments: the report and the reviews can be anywhere', async () => {
    const report = reportOf([item({})]);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    await evaluate(report);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    review('maintainer', entry(item({})));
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
    const postTwice = async (report: Report) => {
      await evaluate(report);
      const first = gh.comments.at(-1)!;
      return [first, gh.comment(gh.me, first.body)] as const;
    };

    it('the later copy of each part is deleted', async () => {
      const report = reportOf([item({})]);
      const [first, second] = await postTwice(report);
      review('maintainer', entry(item({})));
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      assert.ok(gh.comments.includes(first), 'the first one is updated');
      assert.ok(!gh.comments.includes(second), 'the other is gone');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success', 'and it stays approved');
    });

    it('deletes the copies of every part of a long report', async () => {
      const long = reportOf(Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` })));
      await evaluate(long);
      const parts = gh.bodiesBy();
      assert.ok(parts.length > 1);
      for (const body of parts) gh.comment(gh.me, body);
      await evaluate(long);
      const markers = gh.bodiesBy().map((b) => b.split('\n')[0]);
      assert.equal(new Set(markers).size, markers.length, 'one comment per part');
    });

    it('a copy that another run deleted first is no error; any other failure ends as an error', async () => {
      const report = reportOf([item({})]);
      await postTwice(report);
      review('maintainer', entry(item({})));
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

  describe('a review counts for the look it names', () => {
    const [button, card] = [item({}), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' })];

    it('a new look needs a new review; back at the approved look, the review counts again', async () => {
      review('maintainer', entry(button), entry(card));
      await evaluate(reportOf([button, card]));
      assert.deepEqual(last(), ['success', 'All 2 visual change(s) approved']);
      await evaluate(reportOf([{ ...button, look: LOOK_B }, card]));
      assert.deepEqual(last(), ['pending', '1 visual change(s) need approval'], 'the card keeps its approval');
      await evaluate(reportOf([button, card]));
      assert.equal(last()[0], 'success');
    });

    it('deleting the comment takes the approval back', async () => {
      const approval = review('maintainer', entry(button));
      await evaluate(reportOf([button]));
      gh.comments = gh.comments.filter((c) => c !== approval);
      await evaluate(reportOf([button]));
      assert.equal(last()[0], 'pending');
    });

    it('a report without looks (an older version) cannot be approved, and says why', async () => {
      review('maintainer', entry(button));
      const res = await evaluate(reportOf([item({ look: undefined })]));
      assert.equal(last()[0], 'pending');
      assert.match(
        res.stdout,
        /::warning::1 changed story has no look in the report \(made by an older version\?\) and cannot be approved/,
      );
    });

    it('typed approvals do nothing any more', async () => {
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(reportOf([button]));
      assert.equal(last()[0], 'pending');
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
