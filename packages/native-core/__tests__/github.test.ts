// The scripts that call GitHub, against a fake API (github.ts).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { FORK_NOTE } from '../scripts/comment.ts';
import type { Report, ReportItem } from '../scripts/lib.ts';
import { FakeGitHub, run } from './github.ts';
import { tempDir } from './helpers.ts';
import { BROKEN_REPORTS } from './reports.ts';

const [LOOK_A, LOOK_B] = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'];
let gh: FakeGitHub;
before(async () => (gh = await new FakeGitHub().start()));
after(async () => gh.close());

const item = (over: Partial<ReportItem>): ReportItem => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  platform: 'ios',
  theme: 'light',
  key: 'ios__ui-button--primary__light',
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
  return { totals, items, minPixels: 20, threshold: 0.03, imageUrls };
};

describe('the fake GitHub', () => {
  it('reads a character that is split between two chunks of a request', async () => {
    const bytes = Buffer.from(JSON.stringify({ body: 'ボタン' }));
    const half = bytes.indexOf(Buffer.from('ボ')) + 1; // inside the character
    const req = http.request(`${gh.url}/repos/o/r/issues/1/comments`, { method: 'POST' });
    const answered = new Promise((resolve, reject) => {
      req.on('response', (res) => res.resume().on('end', resolve)).on('error', reject);
    });
    req.write(bytes.subarray(0, half));
    await sleep(50); // so that the halves arrive apart
    req.end(bytes.subarray(half));
    await answered;
    assert.equal(gh.comments.at(-1)?.body, 'ボタン');
  });
});

describe('status.ts', () => {
  it('calls the API that GITHUB_API_URL names (GitHub Enterprise Server)', async () => {
    const res = await run(
      'status.ts',
      {
        STORYDIFF_FLAVOR: 'android',
        STATUS_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: gh.url,
        GITHUB_SERVER_URL: 'https://ghe.example',
        GITHUB_RUN_ID: '9',
      },
      { cwd: tempDir(), args: ['pending', 'Taking Android screenshots…'] },
    );
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(gh.statuses.at(-1), {
      sha: 'abc123',
      state: 'pending',
      context: 'storydiff-android',
      description: 'Taking Android screenshots…',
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
        STORYDIFF_FLAVOR: 'ios',
        GITHUB_TOKEN: token,
        STATUS_TOKEN: token,
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: gh.url,
      },
      { cwd: tempDir(), args: script === 'status.ts' ? ['pending', 'Working…'] : [] },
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

describe('evaluate.ts against the API', () => {
  const dir = tempDir();
  const reportFile = path.join(dir, 'report.json');
  const evaluate = async (report: Report | string, env: Record<string, string> = {}, opts = { ok: true }) => {
    fs.writeFileSync(reportFile, typeof report === 'string' ? report : JSON.stringify(report));
    const res = await run(
      'evaluate.ts',
      {
        STORYDIFF_FLAVOR: 'ios',
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abcdef1234',
        GITHUB_API_URL: gh.url,
        REPORT: reportFile,
        ...env,
      },
      { cwd: dir },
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
    assert.match(gh.bodiesBy()[0] ?? '', /^<!-- storydiff-ios-bot -->\n## 🍎 Storydiff · SwiftUI\n/);
    assert.deepEqual(
      gh.statuses.map((s) => [s.sha, s.state, s.context, s.description]),
      [['abcdef1234', 'failure', 'storydiff-ios', '1 visual change(s) need approval']],
    );
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'the same comment, updated');
    assert.match(gh.bodiesBy()[0] ?? '', /✅ All 1 visual change approved\./);
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('fails on a story that could not be captured, and an approval written meanwhile does not cover it', async () => {
    const primary = item({});
    const secondary = item({ name: 'Secondary', key: 'ios__ui-button--secondary__light', look: LOOK_B });
    const { id, title, name, platform, theme, key } = primary;
    const last = () => [gh.statuses.at(-1)!.state, gh.statuses.at(-1)!.description];
    await evaluate(reportOf([primary]));

    // Primary fails: whoever approves the component now sees only Secondary.
    for (const side of ['head', 'base', 'both'] as const) {
      const failing = { ...reportOf([secondary]), errors: [{ id, title, name, platform, theme, key, side, error: 'crashed' }] };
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
    assert.match(gh.bodiesBy()[0] ?? '', /UI\/Button › Primary .*its approval is older than these screenshots/);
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
    const output = path.join(dir, 'output');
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

  // The other half of the status-set output above.
  for (const action of ['ios', 'android', 'react-native']) {
    it(`the last step of the ${action} action runs only when the check has set no status`, () => {
      const file = path.join(import.meta.dirname, '../../../actions', action, 'action.yml');
      const steps = fs.readFileSync(file, 'utf8').split(/^    - name: /m);
      assert.match(
        steps.find((s) => s.includes('id: evaluate'))!,
        /run: node .*\/evaluate\.ts"/,
      );
      const last = steps.filter((s) => s.includes('Storydiff did not finish'));
      assert.equal(last.length, 1);
      assert.match(last[0] ?? '', /if: .* && steps\.evaluate\.outputs\.status-set != 'true'\n/);
    });
  }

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
    const endsAsError = async (report: Report | string, reason: RegExp) => {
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

    it('an image has no address', async () => {
      await approve();
      await endsAsError({ ...reportOf([item({})]), imageUrls: {} }, /Missing attachment URL: b\.png/);
    });

    it('the accessibility results cannot be read', async () => {
      const rule = { id: 'r', impact: null, help: 'h', helpUrl: 'u', nodes: [] };
      for (const violations of [[{}], [{ ...rule, allTargets: 'x' }], [{ ...rule, allTargets: [1] }]]) {
        await approve();
        const a11y = JSON.stringify({ violations, newViolations: [], newNodes: 0 });
        const report = JSON.stringify(reportOf([item({})])).replace('"look":', `"a11y":${a11y},"look":`);
        await endsAsError(report, /report\.json: the accessibility results of "ios__ui-button--primary__light" cannot be read/);
      }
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
            context: 'storydiff-ios',
            description: `report.json: ${message}`,
            target_url: 'https://ghe.example/o/r/actions/runs/9',
          },
        ]);
        assert.deepEqual(gh.bodiesBy(), [], 'no report comment');
      });
    }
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
    const spoof = gh.comment('mallory', '<!-- storydiff-ios-bot -->\n## 🍎 Storydiff · SwiftUI\n\n✅ All approved');
    const part = gh.comment('mallory', '<!-- storydiff-ios-bot part=99 -->\nmine');
    await evaluate(report);
    assert.equal(spoof.body.endsWith('✅ All approved'), true, 'not rewritten');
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
    assert.equal(gh.bodiesBy()[0]?.includes(FORK_NOTE), true);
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
      const theirs = gh.comment('mallory', '<!-- storydiff-ios-bot -->\nmine');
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
      assert.match(
        gh.bodiesBy()[0] ?? '',
        /UI\/Button › Primary · <i>iOS · light<\/i><\/b> — its approval is older than these screenshots/,
      );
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
      // The approval comes in while the new screenshots are being taken: it was for the old ones.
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

    it('hiding an old approval does not make it new, and a hidden one does not approve', async () => {
      await evaluate(button(LOOK_A));
      const approval = gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
      gh.hide(approval);
      await evaluate(button(LOOK_B));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('the first report, and a lost record, start every look over', async () => {
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card'); // before any report
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_A));
      assert.equal(state(), 'All 2 visual change(s) approved');
      gh.comments = gh.comments.filter((c) => c.user.login !== gh.me.login); // someone deletes the report comment
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('trusts only the record in its own comments, on lines of their own', async () => {
      await evaluate(button(LOOK_A));
      const record = gh.bodiesBy()[0]?.match(/^<!-- storydiff-looks 1 .* -->$/m)?.[0];
      assert.ok(record);
      // Someone else's copy of the record, dated long ago, next to an old approval.
      const old = gh.comment('maintainer', 'approve changes UI/Button');
      old.updated_at = '2020-01-01T00:00:00Z';
      gh.comment('mallory', `<!-- storydiff-ios-bot -->\n${record.replace(/:[-0-9a-z]+(?= |\s-->)/g, ':1')}`);
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
      // A story title cannot put a record line into the report comment either.
      const forged = reportOf([item({ name: `Primary\n${record.replace(/:[-0-9a-z]+(?= |\s-->)/g, ':1')}\n` })]);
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
      const items = (n: number) =>
        Array.from({ length: n }, (_, i) => item({ id: `s${i}`, title: `UI/C${i}`, name: 'S', key: `ios__s${i}__light` }));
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
});
