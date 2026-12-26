// Which reviews evaluate.ts counts: who wrote and edited them, who may approve, and the look they name.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { canApprove } from '../src/pull-review.ts';
import type { Report } from '../src/report.ts';
import { entry, item, LOOK_A, LOOK_B, pullRequest, reportOf } from './evaluate.ts';

describe('evaluate.ts: the pure half', () => {
  it('canApprove: write access or more (maintain counts as write; triage as read)', () => {
    assert.deepEqual(['admin', 'write', 'read', 'none', '', undefined].map(canApprove), [true, true, false, false, false, false]);
  });
});

describe('evaluate.ts against the API', () => {
  const { gh, evaluate, review, last } = pullRequest();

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
    assert.deepEqual(last(), ['pending', '2 stories need approval']);
    const asked = gh.sent.filter((r) => r.path.endsWith('/permission')).map((r) => r.path.split('/').at(-2));
    assert.deepEqual(asked.sort(), ['admin', 'reader', 'stranger']);
    assert.match(gh.bodiesBy()[0] ?? '', />stranger<\/a> ➖ does not count · /);

    // Access given (maintain shows as write) or taken away counts from the next evaluation.
    gh.permissions = { reader: 'write', admin: 'read' };
    await evaluate(report);
    assert.deepEqual(last(), ['success', 'All 3 stories approved']);
  });

  it('asks CODEOWNERS of the base branch whose word counts', async () => {
    const report = { ...reportOf([item({ file: 'src/Button.stories.tsx' })]) };
    gh.permissions = { maintainer: 'write', owner: 'write' };
    gh.codeowners = { '.github/CODEOWNERS': 'src/ @owner\n' };
    review('maintainer', entry(item({})));
    await evaluate(report);
    assert.equal(last()[0], 'pending');
    review('owner', entry(item({}), 'rejected'));
    await evaluate(report);
    assert.deepEqual(last(), ['failure', '1 story rejected']);
    review('owner', entry(item({})));
    await evaluate(report);
    assert.equal(last()[0], 'success');
    // A story whose file the run did not find may have an owner: nobody can say who.
    await evaluate(reportOf([item({ file: null })]));
    assert.equal(last()[0], 'pending');
    assert.match(gh.bodiesBy()[0] ?? '', /Nobody can approve it: the file of the story was not found/);
    gh.codeowners = {};
    await evaluate(reportOf([item({ file: null })]));
    assert.equal(last()[0], 'success', 'without CODEOWNERS it needs no file');
    // GitHub hides what a token may not read: that is not a repository without owners.
    gh.canReadFiles = false;
    await evaluate(report, {}, { ok: false });
    assert.deepEqual(last(), ['error', 'Cannot look for CODEOWNERS: github-token needs `contents: read` in the permissions of the job.']);
  });

  it('lets everyone with write access approve a story of an app, whose file is never known', async () => {
    gh.permissions = { maintainer: 'write', owner: 'write', reader: 'read' };
    gh.codeowners = { CODEOWNERS: '* @owner' };
    const statusOf = async (platform: Report['platform'], file: string | null) => {
      await evaluate({ ...reportOf([item({ file })]), ...(platform && { platform }) });
      return last()[0];
    };
    review('reader', entry(item({})));
    assert.equal(await statusOf('ios', null), 'pending', 'a reader does not count');
    review('maintainer', entry(item({})));
    for (const platform of ['ios', 'android'] as const) {
      assert.equal(await statusOf(platform, null), 'success', platform);
      assert.equal(await statusOf(platform, 'App/Stories.swift'), 'pending', `${platform}: a file that is known has its owner`);
    }
    for (const platform of [undefined, 'web', 'react-native'] as const)
      assert.equal(await statusOf(platform, null), 'pending', `${platform}: a file that is merely missing`);
    // A report of several jobs says it of each story.
    for (const [platform, state] of [
      ['ios', 'success'],
      ['web', 'pending'],
    ] as const) {
      await evaluate(reportOf([item({ platform, file: null })]));
      assert.equal(last()[0], state, `a story of ${platform}`);
    }
    review('maintainer', entry(item({}), 'rejected'));
    assert.equal(await statusOf('ios', null), 'failure');
  });

  for (const [where, files, state] of [
    ['the root', { CODEOWNERS: '* @owner' }, 'pending'],
    ['docs/', { 'docs/CODEOWNERS': '* @owner' }, 'pending'],
    ['.github/ before the root', { '.github/CODEOWNERS': '* @maintainer', CODEOWNERS: '* @owner' }, 'success'],
    ['the root before docs/', { CODEOWNERS: '* @maintainer', 'docs/CODEOWNERS': '* @owner' }, 'success'],
    ['a file that GitHub does not send (over 1 MB), which is an error', { CODEOWNERS: { encoding: 'none', content: '' } }, 'error'],
  ] as const) {
    it(`takes CODEOWNERS from ${where}`, async () => {
      gh.permissions = { maintainer: 'write', owner: 'write' };
      gh.codeowners = files;
      review('maintainer', entry(item({})));
      await evaluate(reportOf([item({ file: 'src/Button.stories.tsx' })]), {}, { ok: state !== 'error' });
      assert.equal(last()[0], state);
    });
  }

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
      assert.equal(await statusNow(), 'success', 'the approval is as new as its comment');
      review('maintainer', entry(item({}), 'rejected'));
      gh.hide(edited);
      assert.equal(await statusNow(), 'failure');
    });

    it('an old approval that its author edits stays behind the rejection after it', async () => {
      const approval = review('maintainer', entry(item({})));
      const rejection = review('maintainer', entry(item({}), 'rejected'));
      gh.edit(approval, `${approval.body}\n\nSee my rejection below.`);
      assert.equal(await statusNow(), 'failure');
      gh.edit(rejection, approval.body);
      assert.equal(await statusNow(), 'success', 'the rejection became an approval');
      gh.edit(approval, rejection.body.replace('"approved"', 'rejected'));
      assert.equal(await statusNow(), 'pending', 'what cannot be read is as new as the edit');
      gh.edit(rejection, `${rejection.body}\n`);
      assert.equal(await statusNow(), 'pending', 'and an approval from before it does not settle it');
      review('maintainer', entry(item({})));
      assert.equal(await statusNow(), 'success');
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

    it('a rejection counts when a comment before it is deleted while the comments are read', async () => {
      const filler = Array.from({ length: 99 }, () => gh.comment('chatter', 'x'));
      review('maintainer', entry(item({})));
      gh.permissions = { maintainer: 'write', other: 'write' };
      review('other', entry(item({}), 'rejected')); // the first of page 2
      gh.afterComments = () => (gh.comments = gh.comments.filter((c) => c !== filler[0]));
      assert.equal(await statusNow(), 'failure');
    });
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
        assert.equal(gh.statuses.at(-1)!.description, '1 story needs approval');
        assert.match(res.stdout, /::warning::Cannot check the access of maintainer, so their review does not count \(GET .* -> 403/);
      });
    }
  });

  describe('a review counts for the look it names', () => {
    const [button, card] = [item({}), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' })];

    it('a new look needs a new review; back at the approved look, the review counts again', async () => {
      review('maintainer', entry(button), entry(card));
      await evaluate(reportOf([button, card]));
      assert.deepEqual(last(), ['success', 'All 2 stories approved']);
      await evaluate(reportOf([{ ...button, look: LOOK_B }, card]));
      assert.deepEqual(last(), ['pending', '1 story needs approval'], 'the card keeps its approval');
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
});
