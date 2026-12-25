// Show progress in the flavor's commit status (`storydiff-ios`, `storydiff-android` or
// `storydiff-rn`) while the job runs. evaluate.ts replaces it with the final success/failure status.
//
// CLI:  node status.ts <pending|error> "<description>"
//       node status.ts capture-failed "<platform label>" <captures dir>   (see captureFailure)
// Env:  STORYDIFF_FLAVOR                            (ios, android or react-native; required)
//       STATUS_TOKEN, GITHUB_REPOSITORY, HEAD_SHA   (silently skipped when missing)
//       GITHUB_SERVER_URL, GITHUB_RUN_ID            (link the status to the running job)
//       GITHUB_API_URL                              (GitHub Enterprise Server; set by Actions)
// No dependencies, so it can run before the action's npm install, and report that it failed.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { messageOf } from './errors.ts';
import { currentFlavor } from './platforms.ts';
import { STUCK_SCREEN_FILE } from './same-screen.ts';

/** GitHub Enterprise Server has its own. */
export const API = process.env.GITHUB_API_URL || 'https://api.github.com';
/** The name of the commit status, and of the work folder. */
export const statusContext = (): string => currentFlavor().id;

/**
 * The authorization header. fetch() repeats a header that it refuses in its error, token and all, so
 * a token it would refuse stops here. White space at the end is fine: fetch() leaves it out.
 */
function bearer(token: string): string {
  if (/^[\x21-\x7e]+[\t\n\r ]*$/.test(token)) return `Bearer ${token}`;
  throw new Error('The GitHub token has a line break, a space or another character that no token has. Check the secret it comes from.');
}

/** Send one request, and give the response whatever its status. */
export const send = async (token: string, method: string, url: string, body?: unknown): Promise<Response> =>
  fetch(url, {
    method,
    headers: {
      authorization: bearer(token),
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': statusContext(),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((cause: Error) => {
    // fetch() says only "fetch failed": the reason is the cause of its error.
    throw new Error(`${method} ${url}: ${String(cause.cause instanceof Error ? cause.cause : cause)}`, { cause });
  });

export async function setProgress(state: 'pending' | 'error', description: string): Promise<void> {
  const token = process.env.STATUS_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.HEAD_SHA;
  if (!token || !repo || !sha) return;
  const context = statusContext();
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const runId = process.env.GITHUB_RUN_ID;
  // Progress is cosmetic: never fail the job because the status could not be set.
  try {
    const res = await send(token, 'POST', `${API}/repos/${repo}/statuses/${sha}`, {
      state,
      context,
      description: description.slice(0, 140),
      target_url: runId ? `${server}/${repo}/actions/runs/${runId}` : undefined,
    });
    if (!res.ok) console.warn(`Cannot set progress status: ${res.status} ${await res.text()}`);
    else console.log(`status=${state} · ${description}`);
  } catch (err) {
    console.warn(`Cannot set progress status: ${messageOf(err)}`);
  }
}

/**
 * The error status of a capture job that did not finish, and the error to show in the run. A
 * capture that stopped because the app did not render the stories (React Native's capture.ts)
 * left the screen it was stuck on in a pass folder (head or base) of `capturesDir`: then the
 * status says so, and that this is no visual change.
 */
export function captureFailure(label: string, capturesDir: string): { description: string; error?: string } {
  const passes = fs.existsSync(capturesDir) ? fs.readdirSync(capturesDir) : [];
  const stuck = passes.map((pass) => path.join(capturesDir, pass, STUCK_SCREEN_FILE)).find((file) => fs.existsSync(file));
  if (!stuck) return { description: `${label} screenshots did not finish. Open the run for details.` };
  return {
    description: `${label}: the app did not render the stories (the same screen for each). Not a visual change: re-run the job.`,
    error:
      `${label}: the app did not render the stories. The screen stayed the same from story to story (it is saved as ` +
      `${path.basename(path.dirname(stuck))}/${STUCK_SCREEN_FILE} in the logs artifact). ` +
      "This is not a visual change. Re-run the job; if it happens again, look for the app's error in metro.log.",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [state, description, capturesDir] = process.argv.slice(2);
  if (state === 'capture-failed') {
    const failure = captureFailure(description ?? '', capturesDir ?? '');
    if (failure.error) console.log(`::error::${failure.error}`);
    await setProgress('error', failure.description);
  } else if (state === 'pending' || state === 'error') {
    await setProgress(state, description ?? '');
  } else {
    throw new Error('Usage: status.ts <pending|error> "<description>" | status.ts capture-failed "<label>" <captures dir>');
  }
}
