/* oxlint-disable typescript/no-unsafe-type-assertion */
// Where the approvals of a review are kept, and how they are read and written (src/review/approvals.ts).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import { approvalsPath, readApprovals, resetRejections, stateFolder } from '../src/review/approvals.ts';
import { BUTTON, post, serve, tmp } from './review-api.ts';

let count = 0;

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
