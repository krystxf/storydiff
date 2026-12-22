// Render the sticky PR comment AND set the flavor's commit status (`storydiff-ios`,
// `storydiff-android` or `storydiff-rn`).
//
// Visual *changes* block the PR (status = failure) until approved by commenting:
//   approve changes UI/Button            -> every variant of that component
//   approve changes UI/Button › Default  -> a single story (every platform and theme)
// Multiple approvals = multiple lines. Added/removed stories are informational
// and never block. Only repo owners/members/collaborators can approve.
//
// Env: STORYDIFF_FLAVOR (ios, android or react-native), GITHUB_TOKEN, GITHUB_REPOSITORY,
//      PR_NUMBER                                               (required)
//      HEAD_SHA (commit the status attaches to; falls back to COMMIT_SHA)
//      GITHUB_SERVER_URL, GITHUB_API_URL, REPORT, MAX_OPEN, DRY_RUN=1, APPROVALS (dry runs only)
//
// Only type imports from lib.ts: this runs on the approval path, before any npm install.
import fs from 'node:fs';
import type { Report } from './lib.ts';
import { currentFlavor } from './platforms.ts';
import { markers, norm, parseApprovals, renderComment, type GhComment } from './comment.ts';

const flavor = currentFlavor();
const { marker, partMarker, partRe } = markers(flavor);
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const pr = process.env.PR_NUMBER;
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
const headSha = process.env.HEAD_SHA || process.env.COMMIT_SHA || '';

if (!token || !repo || !pr) {
  console.error('Missing GITHUB_TOKEN / GITHUB_REPOSITORY / PR_NUMBER');
  process.exit(1);
}

const api = process.env.GITHUB_API_URL || 'https://api.github.com';
const headers: Record<string, string> = {
  authorization: `Bearer ${token}`,
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'content-type': 'application/json',
  'user-agent': flavor.id,
};
async function gh<T = unknown>(method: string, url: string, bodyObj?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers, body: bodyObj ? JSON.stringify(bodyObj) : undefined });
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

async function fetchComments(): Promise<GhComment[]> {
  let page = 1;
  let all: GhComment[] = [];
  for (;;) {
    const batch = await gh<GhComment[]>('GET', `${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
    all = all.concat(batch);
    if (batch.length < 100 || page >= 10) break;
    page++;
  }
  return all;
}

// Update the existing report comments in place, create missing parts, delete parts no longer needed.
async function upsert(parts: string[], comments: GhComment[]): Promise<string | undefined> {
  let firstUrl: string | undefined;
  for (let n = 1; n <= parts.length; n++) {
    const body = parts[n - 1];
    const existing = comments.find((c) => c.body?.startsWith(partMarker(n)));
    const c = existing
      ? await gh<GhComment>('PATCH', `${api}/repos/${repo}/issues/comments/${existing.id}`, { body })
      : await gh<GhComment>('POST', `${api}/repos/${repo}/issues/${pr}/comments`, { body });
    console.log(`${existing ? 'updated' : 'created'} comment ${c.id} (part ${n}/${parts.length})`);
    if (n === 1) firstUrl = c.html_url;
  }
  for (const c of comments) {
    const n = Number(c.body?.match(partRe)?.[1]);
    if (n > parts.length) {
      await gh('DELETE', `${api}/repos/${repo}/issues/comments/${c.id}`);
      console.log(`deleted stale comment ${c.id} (part ${n})`);
    }
  }
  return firstUrl;
}

async function setStatus(state: 'success' | 'failure', description: string, target_url?: string): Promise<void> {
  if (!headSha) {
    console.log('no HEAD_SHA; skipping commit status');
    return;
  }
  await gh('POST', `${api}/repos/${repo}/statuses/${headSha}`, {
    state,
    context: flavor.id,
    description: description.slice(0, 140),
    target_url,
  });
  console.log(`status=${state} · ${description}`);
}

const reportPath = process.env.REPORT || `.${flavor.id}/out/report.json`;
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as Report;

// DRY_RUN avoids the network; APPROVALS lets a local dry-run simulate approval comments.
const comments = process.env.DRY_RUN ? [] : await fetchComments();
const approved =
  process.env.DRY_RUN && process.env.APPROVALS
    ? new Set(process.env.APPROVALS.split(/[\n,]/).map(norm).filter(Boolean))
    : parseApprovals(comments, { marker, partMarker, partRe });

const { bodies, blocking, description } = renderComment(report, flavor, {
  approved,
  headSha,
  maxOpen: parseInt(process.env.MAX_OPEN || '8', 10),
  imgUrl: (f) => {
    const url = report.imageUrls?.[f];
    if (!url && !process.env.DRY_RUN) throw new Error(`Missing attachment URL: ${f}`);
    return url || f;
  },
});

if (process.env.DRY_RUN) {
  console.log(bodies.join('\n\n===== next comment =====\n\n'));
  console.log(`\n---\nstatus=${blocking ? 'failure' : 'success'} · ${description}`);
  process.exit(0);
}

const htmlUrl = await upsert(bodies, comments);
await setStatus(blocking ? 'failure' : 'success', description, htmlUrl || `${server}/${repo}/pull/${pr}`);
