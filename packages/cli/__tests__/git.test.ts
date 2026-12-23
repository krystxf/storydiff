import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { runGit } from '../src/processes.ts';
import { fixtureRepo, gitIn, isRunning, runEffect, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-git-');

it('does not wait for a process that a git hook leaves running', async (t) => {
  const repo = path.join(tmp, 'repo');
  fixtureRepo(repo, repo);
  const hooks = path.join(tmp, 'hooks');
  const pidFile = path.join(tmp, 'pid');
  fs.mkdirSync(hooks);
  // It keeps git's output open, as a watcher that a hook starts does.
  fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\necho "watching" >&2\nexit 3\n`, {
    mode: 0o755,
  });
  gitIn(repo)('config', 'core.hooksPath', hooks);
  const result = await runEffect(runGit(['worktree', 'add', '--quiet', '--detach', path.join(tmp, 'tree'), 'HEAD'], repo));
  const left = Number(fs.readFileSync(pidFile, 'utf8'));
  t.after(() => isRunning(left) && process.kill(left));
  assert.ok(isRunning(left), 'git was waited for longer than it ran');
  assert.deepEqual(result, { ok: false, said: 'watching' });
});
