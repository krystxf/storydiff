// Show progress in the flavor's commit status (`storydiff-ios`, `storydiff-android` or
// `storydiff-rn`) while the job runs. evaluate.ts replaces it with the final success/failure status.
//
// CLI:  node status.ts <pending|error> "<description>"
// Env:  STORYDIFF_FLAVOR                            (ios, android or react-native; required)
//       STATUS_TOKEN, GITHUB_REPOSITORY, HEAD_SHA   (silently skipped when missing)
//       GITHUB_SERVER_URL, GITHUB_RUN_ID            (link the status to the running job)
//       GITHUB_API_URL                              (GitHub Enterprise Server; set by Actions)
// No dependencies, so it can run before the action's npm install.
import { pathToFileURL } from 'node:url';
import { currentFlavor } from './platforms.ts';

export async function setProgress(state: 'pending' | 'error', description: string): Promise<void> {
  const token = process.env.STATUS_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.HEAD_SHA;
  if (!token || !repo || !sha) return;
  const { id } = currentFlavor();
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const api = process.env.GITHUB_API_URL || 'https://api.github.com'; // GitHub Enterprise Server has its own
  const runId = process.env.GITHUB_RUN_ID;
  // Progress is cosmetic: never fail the job because the status could not be set.
  try {
    const res = await fetch(`${api}/repos/${repo}/statuses/${sha}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        'user-agent': id,
      },
      body: JSON.stringify({
        state,
        context: id,
        description: description.slice(0, 140),
        target_url: runId ? `${server}/${repo}/actions/runs/${runId}` : undefined,
      }),
    });
    if (!res.ok) console.warn(`Cannot set progress status: ${res.status} ${await res.text()}`);
    else console.log(`status=${state} · ${description}`);
  } catch (err) {
    console.warn(`Cannot set progress status: ${(err as Error).message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [state, description] = process.argv.slice(2);
  if (state !== 'pending' && state !== 'error') throw new Error('Usage: status.ts <pending|error> "<description>"');
  await setProgress(state, description ?? '');
}
