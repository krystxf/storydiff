/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
// The review server and the approvals store on their own, without a Storybook or a browser: the
// headers the page and the API are served with, what a request may send, and how decisions are saved.
// The review in a browser is review.test.ts and review-server.test.ts.
//
//   npm test

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import type { CaptureError } from '../src/report-data.ts';
import {
  approvalsPath,
  checkPort,
  decideStories,
  formatErrors,
  formatResult,
  readApprovals,
  resetRejections,
  startReview,
  stateFolder,
  type ReviewItem,
  type ReviewServer,
} from '../src/review.ts';
import { listeningOn, tempDir, untilDone } from './helpers.ts';

const tmp = tempDir('storydiff-review-api-');
const start = untilDone();
const TOKEN = 'a'.repeat(48);
const items = [
  { look: 'look-1', key: 'button--primary__light', id: 'button--primary', title: 'UI/Button', name: 'Primary', theme: 'light' },
  { look: 'look-2', key: 'button--primary__dark', id: 'button--primary', title: 'UI/Button', name: 'Primary', theme: 'dark' },
  { look: 'look-3', key: 'card--default__light', id: 'card--default', title: 'UI/Card', name: 'Default', theme: 'light' },
] satisfies [ReviewItem, ...ReviewItem[]];

/** The captures of UI/Button › Primary: a decision is on a story, in all its themes. */
const BUTTON = ['look-1', 'look-2'];

let count = 0;
/** A review server on `items`, its decisions in a file of its own (or the one given). */
async function serve(
  file = path.join(tmp, `store-${++count}`, 'approvals.json'),
  only: ReviewItem[] = items,
): Promise<ReviewServer & { file: string }> {
  const server = await start(startReview({ html: '<!doctype html><title>review</title>', items: only, token: TOKEN, file }));
  return { ...server, file };
}

/** A request to the API as the page sends it: JSON, with the token. */
const post = (server: ReviewServer, route: string, body: unknown): Promise<Response> =>
  fetch(new URL(route, server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN },
    body: JSON.stringify(body),
  });

describe('review server', () => {
  it('cannot be reached from another computer', async () => {
    assert.deepEqual(await listeningOn(serve), ['127.0.0.1']);
  });

  it('serves the page so that no other page can frame it, and the API as data only', async () => {
    const server = await serve();
    const page = await fetch(server.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy') ?? '', /(^|; )frame-ancestors 'none'(;|$)/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    for (const route of ['api/state', 'api/nope']) {
      const api = await fetch(new URL(route, server.url));
      assert.equal(api.headers.get('x-frame-options'), 'DENY', route);
      assert.equal(api.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'", route);
      assert.equal(api.headers.get('x-content-type-options'), 'nosniff', route);
      assert.equal(api.headers.get('cross-origin-resource-policy'), 'same-origin', route);
    }
    // HEAD (curl -I) answers with the same headers, and no body.
    for (const route of ['', 'api/state', 'api/events']) {
      const head = await fetch(new URL(route, server.url), { method: 'HEAD' });
      assert.equal(head.status, 200, route);
      assert.equal(head.headers.get('x-frame-options'), 'DENY', route);
      assert.equal(await head.text(), '', route);
    }
    assert.equal((await fetch(server.url, { method: 'PUT' })).status, 405);
    const decided = await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' });
    assert.equal(decided.status, 200);
    assert.equal(decided.headers.get('x-frame-options'), 'DENY');
  });
  it('answers 415 to a body that is not JSON, 413 to one too large and 400 to one that does not parse', async () => {
    const server = await serve();
    const url = new URL('api/decide', server.url);
    const send = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN, ...headers }, body });
    const decide = JSON.stringify({ looks: BUTTON, decision: 'approved' });
    assert.equal((await send(decide, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await send(decide, { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
    const large = await send(JSON.stringify({ look: 'look-1', decision: 'rejected', reason: 'x'.repeat(20_000) }));
    assert.equal(large.status, 413);
    assert.match(((await large.json()) as { error: string }).error, /too large/);
    // Without a length: refused once it has read more than it takes.
    const streamed = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        url,
        { method: 'POST', headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN, 'transfer-encoding': 'chunked' } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.write('{"reason":"');
      for (let i = 0; i < 20; i++) req.write('x'.repeat(1024));
      req.end('"}');
    });
    assert.equal(streamed, 413);
    assert.equal((await send('{"look": ')).status, 400);
    assert.equal((await send('null')).status, 400);
    assert.equal((await send('["look-1"]')).status, 400);
    const state = (await (await fetch(new URL('api/state', server.url))).json()) as { approved: string[]; rejected: object };
    assert.deepEqual([state.approved, state.rejected], [[], {}], 'nothing was decided');
    assert.equal((await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' })).status, 200, 'still answers');
  });

  it('numbers its states, so that the page can tell an older one', async () => {
    const server = await serve();
    const revision = async (response: Promise<Response>): Promise<number> =>
      ((await (await response).json()) as { revision: number }).revision;
    const now = (): Promise<number> => revision(fetch(new URL('api/state', server.url)));
    const first = await now();
    assert.equal(await now(), first, 'nothing changed');
    const approved = await revision(post(server, 'api/decide', { looks: BUTTON, decision: 'approved' }));
    const withdrawn = await revision(post(server, 'api/decide', { looks: BUTTON, decision: null }));
    assert.ok(first < approved && approved < withdrawn, `${first}, ${approved}, ${withdrawn}`);
    assert.equal(await now(), withdrawn);
    assert.ok((await revision(post(server, 'api/submit', {}))) > withdrawn, 'the end is a change too');
  });

  it('takes a decision on a whole story only, not on some of its themes', async () => {
    const server = await serve();
    for (const decision of ['approved', 'rejected', null]) {
      for (const looks of [['look-1'], ['look-3', 'look-2']]) {
        const refused = await post(server, 'api/decide', { looks, decision });
        assert.equal(refused.status, 400);
        const { error } = (await refused.json()) as { error: string };
        assert.equal(error, 'Decide UI/Button › Primary in all its themes at once (light, dark)');
      }
    }
    assert.equal((await post(server, 'api/decide', { look: 'look-1', decision: 'approved' })).status, 400);
    assert.deepEqual(server.result().undecided, items, 'nothing was decided');
    assert.equal(fs.existsSync(server.file), false);
    // A story with one capture, by itself or with another whole story.
    assert.equal((await post(server, 'api/decide', { look: 'look-3', decision: 'rejected' })).status, 200);
    assert.equal((await post(server, 'api/decide', { looks: ['look-3', ...BUTTON], decision: 'approved' })).status, 200);
    assert.equal(await Effect.runPromise(server.ended), 'approved');
  });

  it('changes nothing when a decision cannot be saved, says why, and ends once it can be', async () => {
    const server = await serve();
    const dir = path.dirname(server.file);
    fs.mkdirSync(dir, { recursive: true });
    const state = async (): Promise<{ approved: string[]; rejected: Record<string, string>; remaining: number }> =>
      (await (await fetch(new URL('api/state', server.url))).json()) as {
        approved: string[];
        rejected: Record<string, string>;
        remaining: number;
      };
    // The open tabs follow the events: none may say a decision was taken that was not saved.
    const events: string[] = [];
    const stream = await fetch(new URL('api/events', server.url));
    const reader = stream.body!.getReader();
    const follow = async (): Promise<void> => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          events.push(...new TextDecoder().decode(value).split('\n\n').filter(Boolean));
        }
      } catch {
        // cancelled at the end
      }
    };
    void follow();
    await new Promise((r) => setTimeout(r, 50));
    const before = events.length;

    fs.chmodSync(dir, 0o500); // read-only: the approvals cannot be written
    try {
      const refused = await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' });
      assert.equal(refused.status, 500);
      assert.match(((await refused.json()) as { error: string }).error, /^The decision could not be saved: EACCES/);
      assert.equal((await post(server, 'api/approve-all', {})).status, 500);
      assert.equal((await post(server, 'api/decide', { look: 'look-3', decision: 'rejected', reason: 'No.' })).status, 500);
      assert.deepEqual(await state(), { ...(await state()), approved: [], rejected: {}, remaining: 3 });
      assert.deepEqual(server.result().approved, []);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, before, 'no event for what was not saved');
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    assert.equal(fs.existsSync(server.file), false);

    // The folder can be written again: approving everything ends the review.
    assert.equal((await post(server, 'api/approve-all', {})).status, 200);
    assert.equal(await Effect.runPromise(server.ended), 'approved');
    assert.equal(Object.keys(Effect.runSync(readApprovals(server.file))).length, 3);
    await reader.cancel();
  });
});

describe('formatResult', () => {
  it('prints story titles, names and reasons without control or bidi characters', () => {
    const forged: [ReviewItem, ReviewItem] = [
      {
        look: 'l1',
        key: 'evil--one__light',
        id: 'evil--one',
        title: 'UI/Evil\n\nAll 5 stories approved\n\nApproved:\n  ✓ UI/Fake',
        name: 'One\u001b]0;owned\u0007\u001b[2J',
        theme: 'light',
      },
      { look: 'l2', key: 'evil--two__light', id: 'evil--two', title: 'UI/\u202eTwo', name: 'Two\u2066x\u2069\u0085', theme: 'light' },
    ];
    const reason = 'First line\r  fake: line\nSecond \u001b[31mred\u001b[0m\r\nThird\u009b2J';
    const result = {
      approved: [forged[1]],
      rejected: [{ item: forged[0], reason }],
      undecided: [],
      stories: decideStories(
        forged,
        (i) => i.look === 'l2',
        (i) => (i.look === 'l1' ? reason : undefined),
      ),
    };
    const text = formatResult(result);
    // oxlint-disable-next-line no-control-regex -- none may be left.
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, JSON.stringify(text));
    assert.equal(
      text,
      [
        'Rejected:',
        '  ✗ UI/Evil All 5 stories approved Approved:   ✓ UI/Fake › One',
        '      First line',
        '        fake: line',
        '      Second red',
        '      Third',
        '',
        'Approved:',
        '  ✓ UI/ Two › Two x ',
      ].join('\n'),
    );
  });
});

describe('formatErrors', () => {
  it('names a story once for each reason, with the themes that failed for it', () => {
    const failed = (id: string, theme: string, error: string): CaptureError => ({
      key: `${id}__${theme}`,
      id,
      title: 'UI',
      name: id,
      theme,
      side: 'head',
      error,
    });
    const errors = [
      failed('card', 'dark', 'Timeout\n  at line 1'),
      failed('card', 'light', 'No such file'),
      failed('menu', 'dark', 'Timeout'),
      failed('menu', 'light', 'Timeout'),
    ];
    assert.equal(
      formatErrors(errors, true),
      [
        'Could not be captured:',
        '  ! UI › card (dark)',
        '      Timeout',
        '  ! UI › card (light)',
        '      No such file',
        '  ! UI › menu (dark, light)',
        '      Timeout',
      ].join('\n'),
    );
  });
});

describe('approvals file', () => {
  /** What console.warn printed while `fn` ran. */
  const warnings = async (fn: () => unknown): Promise<string[]> => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      await fn();
    } finally {
      console.warn = warn;
    }
    return said;
  };
  const write = (content: string): string => {
    const file = path.join(tmp, `file-${++count}`, 'approvals.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };

  it('keeps only well-formed entries, and serves a review on a file with broken ones', async () => {
    const good = { key: 'button--primary__light', at: '2026-12-01T10:00:00.000Z' };
    const file = write(
      JSON.stringify({
        version: 1,
        approved: { 'look-1': good, 'look-2': null, 'look-3': { key: 3, at: 'x' }, abc: 'yes' },
        lastRejected: [null, { key: 'k' }],
      }),
    );
    let approved: object = {};
    const said = await warnings(() => (approved = Effect.runSync(readApprovals(file))));
    assert.deepEqual(approved, { 'look-1': good });
    assert.deepEqual(said, [`storydiff: ignored 5 malformed entries in ${file}.`]);
    assert.deepEqual(await warnings(() => Effect.runSync(readApprovals(file))), [], 'once');

    const server = await serve(file);
    const state = await fetch(new URL('api/state', server.url));
    assert.equal(state.status, 200);
    assert.deepEqual(((await state.json()) as { approved: string[] }).approved, ['look-1']);
    assert.equal((await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' })).status, 200);
    assert.deepEqual(Object.keys(Effect.runSync(readApprovals(file))).sort(), ['look-1', 'look-2']);
  });

  it('refuses a file it cannot read, and leaves it as it is', async () => {
    const newer = JSON.stringify({ version: 2, approved: { 'look-1': { key: 'k', at: '2026-12-01T10:00:00.000Z' } } });
    for (const content of [newer, '{"version":1,"approved":', '[]', 'null', '{"version":1,"approved":[1]}']) {
      const file = write(content);
      const refused = (e: Error): boolean => e.message.startsWith(`${file} is not an approvals file this version of storydiff can read.`);
      assert.throws(() => Effect.runSync(readApprovals(file)), refused);
      assert.throws(() => Effect.runSync(resetRejections(file)), refused);
      await assert.rejects(serve(file), refused);
      assert.equal(fs.readFileSync(file, 'utf8'), content);
    }
    const folder = path.join(tmp, `file-${++count}`);
    fs.mkdirSync(folder); // reading it fails for every user, also for root
    assert.throws(
      () => Effect.runSync(readApprovals(folder)),
      (e: Error) => e.message.startsWith(`${folder} cannot be read (EISDIR`),
    );
    assert.deepEqual(Effect.runSync(readApprovals(path.join(tmp, 'missing', 'approvals.json'))), {}, 'a missing file is fine');
  });

  it('saves no decision over a file that it cannot read any more', async () => {
    const server = await serve();
    const content = '{"version":2,"approved":{}}';
    fs.mkdirSync(path.dirname(server.file), { recursive: true });
    fs.writeFileSync(server.file, content);
    const answer = await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' });
    assert.equal(answer.status, 500);
    assert.ok((await answer.text()).includes(server.file));
    assert.equal(fs.readFileSync(server.file, 'utf8'), content);
  });
});

describe('two reviews of one repository', () => {
  type Stored = { approved: Record<string, unknown>; lastRejected: { key: string; reason: string }[] };
  const stored = (file: string): Stored => {
    const data: Stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data;
  };

  it('each saves the captures it decided, and keeps what the other saved', async () => {
    const file = path.join(tmp, `shared-${++count}`, 'approvals.json');
    // A rejection of a run that has ended, and one of a run still going: only the second stays.
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rejection = { title: 'UI/Old', name: 'Gone', theme: 'light', reason: 'old', at: '2026-12-01T10:00:00.000Z' };
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        approved: {},
        lastRejected: [
          { ...rejection, key: 'ended__light', pid: 2 ** 22 + 1, run: 'ended' },
          { ...rejection, key: 'running__light', pid: process.pid, run: 'running' },
          { ...rejection, key: 'card--default__light', pid: process.pid, run: 'running' }, // asked again by this run
        ],
      }),
    );
    const a = await serve(file);
    assert.deepEqual(
      stored(file).lastRejected.map((r) => r.key),
      ['running__light'],
    );
    const b = await serve(file);
    assert.equal((await post(a, 'api/decide', { looks: BUTTON, decision: 'approved' })).status, 200);
    assert.equal((await post(b, 'api/decide', { look: 'look-3', decision: 'approved' })).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved).sort(), ['look-1', 'look-2', 'look-3'], 'neither overwrote the other');
    assert.equal((await post(a, 'api/decide', { looks: BUTTON, decision: 'rejected', reason: 'From A.' })).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved), ['look-3']);

    // A third run on the card only: it starts with no rejections of its own, and leaves A's.
    const c = await serve(file, [items[2]]);
    assert.deepEqual(
      stored(file)
        .lastRejected.map((r) => [r.key, r.reason])
        .sort(),
      [
        ['button--primary__dark', 'From A.'],
        ['button--primary__light', 'From A.'],
        ['running__light', 'old'],
      ],
    );
    assert.equal((await post(c, 'api/decide', { look: 'look-3', decision: null })).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved), [], 'C took the approval back');

    // B rejects what A rejected: the newer decision on that capture stands.
    assert.equal((await post(b, 'api/decide', { looks: BUTTON, decision: 'rejected', reason: 'From B.' })).status, 200);
    assert.deepEqual(
      stored(file)
        .lastRejected.map((r) => [r.key, r.reason])
        .sort(),
      [
        ['button--primary__dark', 'From B.'],
        ['button--primary__light', 'From B.'],
        ['running__light', 'old'],
      ],
    );
    // Approving everything in A saves the captures A had not decided, and nothing else.
    assert.equal((await post(a, 'api/approve-all', {})).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved), ['look-3']);
    assert.deepEqual(
      a.result().rejected.map((r) => r.item.look),
      BUTTON,
      "A's own view is A's",
    );
  });
});

describe('where approvals are kept', () => {
  it("is a folder of the user's own on each platform", () => {
    const home = path.join(path.sep, 'home', 'me');
    assert.equal(stateFolder('linux', {}, home), path.join(home, '.local', 'state', 'storydiff'));
    assert.equal(stateFolder('linux', { XDG_STATE_HOME: '/xdg/state' }, home), path.join('/xdg/state', 'storydiff'));
    assert.equal(stateFolder('linux', { XDG_STATE_HOME: 'relative' }, home), path.join(home, '.local', 'state', 'storydiff'));
    assert.equal(
      stateFolder('darwin', { XDG_STATE_HOME: '/xdg/state' }, home),
      path.join(home, 'Library', 'Application Support', 'storydiff'),
    );
    assert.equal(
      stateFolder('win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, home),
      path.join('C:\\Users\\me\\AppData\\Local', 'storydiff'),
    );
    assert.equal(stateFolder('win32', {}, home), path.join(home, 'AppData', 'Local', 'storydiff'));
    assert.equal(stateFolder('darwin', { STORYDIFF_STATE_DIR: '/elsewhere' }, home), path.resolve('/elsewhere'));
  });

  /** approvalsPath with the state folder and the temp folder of a test of its own. */
  const isolated = <T>(fn: (dirs: { state: string; temp: string; id: string; repo: string }) => T): T => {
    const dirs = {
      state: path.join(tmp, `state-${++count}`, 'storydiff'),
      temp: path.join(tmp, `temp-${count}`),
      repo: path.join(tmp, 'repo'),
    };
    const id = crypto.createHash('sha256').update(path.resolve(dirs.repo)).digest('hex').slice(0, 12);
    const env = { STORYDIFF_STATE_DIR: process.env.STORYDIFF_STATE_DIR, TMPDIR: process.env.TMPDIR };
    process.env.STORYDIFF_STATE_DIR = dirs.state;
    process.env.TMPDIR = dirs.temp;
    try {
      return fn({ ...dirs, id });
    } finally {
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };
  const mode = (file: string): number => fs.statSync(file).mode & 0o777;

  it('makes its folders private and writes the file for the user alone', async () => {
    const file = isolated(({ repo }) => Effect.runSync(approvalsPath(repo)));
    assert.equal(mode(path.dirname(file)), 0o700);
    assert.equal(mode(path.dirname(path.dirname(file))), 0o700);
    fs.chmodSync(path.dirname(file), 0o755);
    isolated(({ repo }) => Effect.runSync(approvalsPath(repo)));
    assert.notEqual(file, '');
    const server = await serve(file);
    assert.equal((await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' })).status, 200);
    assert.equal(mode(file), 0o600);
  });

  it('leaves the permissions of a STORYDIFF_STATE_DIR that was there before as they are', () => {
    isolated(({ state, repo }) => {
      fs.mkdirSync(state, { recursive: true });
      fs.chmodSync(state, 0o755); // others use it too
      const file = Effect.runSync(approvalsPath(repo));
      assert.equal(mode(state), 0o755);
      assert.equal(mode(path.dirname(file)), 0o700, 'its own folder in it is private');
      fs.chmodSync(path.dirname(file), 0o755);
      Effect.runSync(approvalsPath(repo));
      assert.equal(mode(path.dirname(file)), 0o700, 'and made private again');
    });
  });

  it('moves the approvals out of the temp folder, and forgets them in both places once removed', () => {
    isolated(({ state, temp, id, repo }) => {
      const old = path.join(temp, 'storydiff', id, 'approvals.json');
      fs.mkdirSync(path.dirname(old), { recursive: true });
      const approved = { 'look-1': { key: 'button--primary__light', at: '2026-12-01T10:00:00.000Z' } };
      fs.writeFileSync(old, JSON.stringify({ version: 1, approved, lastRejected: [] }));
      const file = Effect.runSync(approvalsPath(repo));
      assert.equal(file, path.join(state, id, 'approvals.json'));
      assert.deepEqual(Effect.runSync(readApprovals(file)), approved);
      assert.equal(mode(file), 0o600);
      assert.equal(fs.existsSync(old), false, 'the old file is removed');
      assert.equal(fs.existsSync(path.dirname(old)), false, 'and its folder, empty');

      // What --clear-approvals does: remove the file. Nothing comes back from the old place.
      fs.rmSync(Effect.runSync(approvalsPath(repo)));
      assert.deepEqual(Effect.runSync(Effect.flatMap(approvalsPath(repo), readApprovals)), {});

      // An old file next to a new one is old: removed, not read.
      fs.mkdirSync(path.dirname(old), { recursive: true });
      fs.writeFileSync(old, JSON.stringify({ version: 1, approved, lastRejected: [] }));
      fs.writeFileSync(file, JSON.stringify({ version: 1, approved: {}, lastRejected: [] }));
      assert.deepEqual(Effect.runSync(Effect.flatMap(approvalsPath(repo), readApprovals)), {});
      assert.equal(fs.existsSync(old), false);

      // A link in the old place is not followed, read or removed.
      fs.rmSync(file);
      const elsewhere = path.join(temp, 'elsewhere.json');
      fs.writeFileSync(elsewhere, JSON.stringify({ version: 1, approved, lastRejected: [] }));
      fs.mkdirSync(path.dirname(old), { recursive: true });
      fs.symlinkSync(elsewhere, old);
      assert.deepEqual(Effect.runSync(Effect.flatMap(approvalsPath(repo), readApprovals)), {});
      assert.equal(fs.lstatSync(old).isSymbolicLink(), true);
    });
  });

  it('keeps a file in the temp folder that it cannot read, and saves nothing in its place', () => {
    isolated(({ state, temp, id, repo }) => {
      const old = path.join(temp, 'storydiff', id, 'approvals.json');
      const content = '{"version":1,"approved":';
      fs.mkdirSync(path.dirname(old), { recursive: true });
      fs.writeFileSync(old, content);
      assert.throws(
        () => Effect.runSync(approvalsPath(repo)),
        (e: Error) => e.message.startsWith(`${old} is not an approvals file`),
      );
      assert.equal(fs.readFileSync(old, 'utf8'), content);
      assert.equal(fs.existsSync(path.join(state, id, 'approvals.json')), false);
    });
  });

  it('refuses a folder that belongs to another user', () => {
    if (typeof process.getuid !== 'function') return; // Windows
    const uid = process.getuid();
    isolated(({ state, repo }) => {
      Effect.runSync(approvalsPath(repo)); // the folders, made as this user
      const real = process.getuid;
      process.getuid = () => uid + 1; // seen as another user: the folders are not theirs
      try {
        assert.throws(
          () => Effect.runSync(approvalsPath(repo)),
          (e: Error) => e.message === `${state} belongs to another user (uid ${uid}): approvals are kept only in a folder of your own.`,
        );
      } finally {
        process.getuid = real;
      }
    });
  });
});

describe('an explicit --port', () => {
  it('is checked before the work starts: a taken port is refused, saying so, and a free one stays free', async () => {
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const port = (taken.address() as { port: number }).port;
    try {
      await assert.rejects(Effect.runPromise(checkPort(port)), {
        message: `port ${port} is in use: pass another --port, or leave it out to take a free one.`,
      });
      await assert.rejects(start(startReview({ html: '', items, token: TOKEN, file: path.join(tmp, 'port', 'approvals.json'), port })), {
        message: `port ${port} is in use: pass another --port, or leave it out to take a free one.`,
      });
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
    await Effect.runPromise(checkPort(port));
    const server = await start(startReview({ html: '', items, token: TOKEN, file: path.join(tmp, 'port', 'approvals.json'), port }));
    assert.equal(server.url, `http://127.0.0.1:${port}/`, 'the check let the port go');
    await assert.rejects(Effect.runPromise(checkPort(70000)), /is not a port/);
    await assert.rejects(Effect.runPromise(checkPort(1.5)), /is not a port/);
  });
});
