// Stops a command with everything it started. A signal sent to a shell does not reach the build that
// runs in it, and a process group of its own would take the terminal away from a build that asks something.

import { spawnSync } from 'node:child_process';

/** `pid` and all the processes under it, parents first. Only `pid` where `ps` is missing. */
export function processTree(pid: number): number[] {
  const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '';
  const rows = listed
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  // The loop also goes over what it adds: the children of the children.
  for (const parent of tree) tree.push(...rows.filter(([, ppid]) => ppid === parent).map(([child]) => child));
  return tree;
}

/** Whether a process is running. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // it is, as another user's
  }
}

function send(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // it ended before
  }
}

/** Stop `pid` and everything under it; what still runs after `patience` ms is killed. Resolves when all are gone. */
export async function stopProcessTree(pid: number, signal: NodeJS.Signals, patience = 5000): Promise<void> {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']); // no signals there
    return;
  }
  // Listed now: when a parent ends, its children are no longer under it.
  let left = processTree(pid);
  for (const one of left) send(one, signal);
  const waitFor = async (ms: number): Promise<void> => {
    const deadline = Date.now() + ms;
    for (;;) {
      left = left.filter(isRunning);
      if (!left.length || Date.now() > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  await waitFor(patience);
  for (const one of new Set(left.flatMap(processTree))) send(one, 'SIGKILL');
  await waitFor(1000);
}
