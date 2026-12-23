import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { fixtureRepo, gitIn, isRunning, ok, root, run, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-git-');

it('does not wait for a process that a git hook leaves running, nor does storydiff itself', (t) => {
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
  const source = (name: string): string => JSON.stringify(path.join(root, 'src', name));
  const args = ['worktree', 'add', '--quiet', '--detach', path.join(tmp, 'tree'), 'HEAD'];
  const code = `
    import * as Effect from ${JSON.stringify(import.meta.resolve('effect/Effect'))};
    import { runGit } from ${source('processes.ts')};
    import { runMain } from ${source('runtime.ts')};
    runMain(Effect.map(runGit(${JSON.stringify(args)}, ${JSON.stringify(repo)}), (result) => console.log(JSON.stringify(result))));`;
  const { stdout } = ok(run(process.execPath, ['--input-type=module', '--eval', code], tmp));
  const left = Number(fs.readFileSync(pidFile, 'utf8'));
  t.after(() => isRunning(left) && process.kill(left));
  assert.ok(isRunning(left), 'it was waited for');
  assert.deepEqual(JSON.parse(stdout), { ok: false, said: 'watching' });
});
