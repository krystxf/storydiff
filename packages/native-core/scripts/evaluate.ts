/* oxlint-disable typescript/no-unsafe-type-assertion */
// Render the sticky PR comment AND set the flavor's commit status (`storydiff-ios`,
// `storydiff-android` or `storydiff-rn`).
//
// Visual *changes* block the PR (status = failure) until approved by commenting:
//   approve changes UI/Button            -> every variant of that component
//   approve changes UI/Button › Default  -> a single story (every platform and theme)
// Multiple approvals = multiple lines. Added/removed stories are informational
// and never block. Only people with write access to the repository can approve, and an approval
// covers the look a story had when it was written (see comment.ts): a later change needs a new one.
// A story that could not be captured, on the PR or on its base, blocks too, and no approval covers
// it. The capture jobs already fail then, so no report is made: this is the second guard.
// A report that report-check.ts cannot read, or an error of GitHub's API, sets the status to error,
// whatever it was before. Only when that call fails too does the old status stay.
//
// Env: STORYDIFF_FLAVOR (ios, android or react-native), GITHUB_TOKEN, GITHUB_REPOSITORY,
//      PR_NUMBER                                               (required)
//      HEAD_SHA (commit the status attaches to; falls back to COMMIT_SHA)
//      GITHUB_SERVER_URL, GITHUB_API_URL, GITHUB_GRAPHQL_URL, GITHUB_RUN_ID, GITHUB_OUTPUT, REPORT, MAX_OPEN,
//      DRY_RUN=1, APPROVALS (dry runs only)
//      STORYDIFF_DEFAULT_TOKEN=true: GITHUB_TOKEN is the workflow's own token (github-actions[bot])
//      STORYDIFF_FORK=1: the pull request comes from a fork (the comment warns about it)
//
// Only type imports from lib.ts: this runs on the approval path, before any npm install.

import fs from 'node:fs';

import {
  approvalCheck,
  canApprove,
  hasLook,
  looksBlocks,
  nextLooks,
  readLooks,
  startsLooks,
  withoutNewLooks,
  markers,
  norm,
  parseApprovals,
  renderComment,
  reportComments,
  reportPart,
  type Approval,
  type GhComment,
  type RenderOptions,
} from './comment.ts';
import { currentFlavor } from './platforms.ts';
import { isRecord, parseReport } from './report-check.ts';
import { bearer } from './status.ts';

/** Comments are read 100 to a page, up to this many pages. */
const MAX_PAGES = 100;
const flavor = currentFlavor();
const m = markers(flavor);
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
  authorization: bearer(token),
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

/**
 * Who the token belongs to: the only author whose report comments this run updates or deletes.
 * The workflow's own token is github-actions[bot] (the action says so in STORYDIFF_DEFAULT_TOKEN); a
 * user token is that user (GET /user); a GitHub App's token is its bot, which GET /user refuses and
 * GraphQL's viewer names.
 */
async function whoAmI(): Promise<string> {
  if (process.env.STORYDIFF_DEFAULT_TOKEN === 'true') return 'github-actions[bot]';
  const errors: string[] = [];
  try {
    return (await gh<{ login: string }>('GET', `${api}/user`)).login;
  } catch (err) {
    errors.push((err as Error).message);
  }
  try {
    const graphql = process.env.GITHUB_GRAPHQL_URL || `${api}/graphql`;
    const { data } = await gh<{ data?: { viewer?: { login: string; __typename: string } } }>('POST', graphql, {
      query: '{ viewer { login __typename } }',
    });
    const viewer = data?.viewer;
    if (viewer?.login) return viewer.__typename === 'Bot' && !viewer.login.endsWith('[bot]') ? `${viewer.login}[bot]` : viewer.login;
    errors.push('GraphQL viewer: no login');
  } catch (err) {
    errors.push((err as Error).message);
  }
  throw new Error(`Cannot tell which account github-token belongs to, so the report comment cannot be found safely:\n${errors.join('\n')}`);
}

/**
 * Every comment of the pull request, page by page: the report's own comments and the approvals
 * can be anywhere. Past MAX_PAGES pages (10,000 comments) it stops rather than miss some.
 */
async function fetchComments(): Promise<GhComment[]> {
  const all: GhComment[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh<GhComment[]>('GET', `${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
    if (page > MAX_PAGES && batch.length) {
      throw new Error(
        `#${pr} has more than ${MAX_PAGES * 100} comments: too many to read them all. Delete some, or open a new pull request.`,
      );
    }
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/**
 * The answers that say this token may not read who has access (GitHub's words): they are the same on
 * every run. A rate limit is a 403 too, but it passes.
 */
const MAY_NOT_ASK = /^GET \S+ -> 403 [^]*(?:Must have push access|Resource not accessible by)/;

/**
 * The approvals whose authors may approve now: write access or more to the repository, checked
 * with the API once per person. With a token that may not ask, no one approves. Any other failure
 * throws: an approval that may be valid is not dropped without a word.
 */
async function byWriters(approvals: Approval[]): Promise<Approval[]> {
  const logins = [...new Set(approvals.map((a) => a.login))];
  const writers = new Set<string>();
  for (const login of logins) {
    let permission: string | undefined;
    try {
      ({ permission } = await gh<{ permission?: string }>(
        'GET',
        `${api}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
      ));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isMissing = /^GET \S+ -> 404 /.test(message);
      if (!isMissing && !MAY_NOT_ASK.test(message)) throw err;
      console.log(
        isMissing
          ? `Ignoring the approvals of ${login}: not a collaborator of ${repo}.`
          : `Ignoring the approvals of ${login}: cannot check their access to ${repo} (${message.split('\n')[0]}).`,
      );
      continue;
    }
    if (permission === undefined) throw new Error("GitHub's answer has no permission");
    if (canApprove(permission)) writers.add(login);
    else console.log(`Ignoring the approvals of ${login}: ${permission} access to ${repo}; approving needs write access.`);
  }
  return approvals.filter((a) => writers.has(a.login));
}

// Update the report's own comments in place, create missing parts, and delete the rest: parts no
// longer needed, and the other copies of a part, which two overlapping first runs leave.
// A long report writes the parts with the record of looks first, so that a failure in between
// never leaves it without the record: then the others, then the record's new looks, last. With
// no record to keep, as the first time, the parts are posted in the order they are read in.
async function upsert(parts: string[], own: GhComment[], login: string): Promise<string | undefined> {
  let firstUrl: string | undefined;
  const kept = new Set<number>();
  const written = new Map<number, GhComment>();
  async function write(n: number, body: string): Promise<void> {
    const oldest = written.get(n) ?? own.find((c) => reportPart(c.body, m) === n); // the same one for every run
    // An edit that changes nothing may not move the comment's time: then post it again, and delete this one.
    const existing = oldest?.body === body && startsLooks(body) ? undefined : oldest;
    if (existing) kept.add(existing.id);
    if (existing?.body === body) {
      // Unchanged: leave it, so that GitHub keeps its time and no edit event starts another run.
      console.log(`comment ${existing.id} (part ${n}/${parts.length}) is up to date`);
      if (n === 1) firstUrl = existing.html_url;
      written.set(n, existing);
      return;
    }
    const c = existing
      ? await gh<GhComment>('PATCH', `${api}/repos/${repo}/issues/comments/${existing.id}`, { body })
      : await gh<GhComment>('POST', `${api}/repos/${repo}/issues/${pr}/comments`, { body });
    console.log(`${existing ? 'updated' : 'created'} comment ${c.id} (part ${n}/${parts.length})`);
    if (c.user?.login && c.user.login.toLowerCase() !== login.toLowerCase()) {
      console.log(`::warning::The comment was written as ${c.user.login}, not ${login}: the next run will not find it.`);
    }
    if (n === 1) firstUrl = c.html_url;
    written.set(n, c);
  }
  const isKept = parts.length > 1 && readLooks(own).size > 0;
  const all = parts.map((body, i) => ({ n: i + 1, body }));
  const record = isKept ? all.filter(({ body }) => /^<!-- storydiff-looks 1 /m.test(body)) : [];
  for (const { n, body } of record) await write(n, withoutNewLooks(body));
  for (const part of all) if (!record.includes(part)) await write(part.n, part.body);
  for (const { n, body } of record) if (withoutNewLooks(body) !== body) await write(n, body);
  for (const c of own) {
    if (kept.has(c.id)) continue;
    try {
      await gh('DELETE', `${api}/repos/${repo}/issues/comments/${c.id}`);
    } catch (err) {
      if (!/^DELETE \S+ -> 404 /.test((err as Error).message)) throw err; // 404: another run deleted it
    }
    const n = reportPart(c.body, m);
    console.log(`deleted ${n > parts.length ? 'stale' : 'duplicate'} comment ${c.id} (part ${n})`);
  }
  return firstUrl;
}

async function setStatus(state: 'success' | 'failure' | 'error', description: string, target_url?: string): Promise<void> {
  if (!headSha) {
    console.log('no HEAD_SHA; skipping commit status');
    return;
  }
  // GitHub refuses a status with a 4-byte character, such as an emoji, or with more than 140 characters.
  const text = description.replace(/[\u{10000}-\u{10FFFF}]/gu, '?').slice(0, 140);
  await gh('POST', `${api}/repos/${repo}/statuses/${headSha}`, {
    state,
    context: flavor.id,
    description: text,
    target_url,
  });
  console.log(`status=${state} · ${text}`);
  // The action's last step leaves a status that is set here as it is.
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'status-set=true\n');
}

// DRY_RUN avoids the network; APPROVALS lets a local dry-run simulate approval comments, which
// then approve whatever the stories look like.
const isDryRun = Boolean(process.env.DRY_RUN);

/** Read the report and the approvals, write the comment and set the status. */
async function decide(): Promise<void> {
  const reportPath = process.env.REPORT || `.${flavor.id}/out/report.json`;
  const report = parseReport(fs.readFileSync(reportPath, 'utf8'));
  const comments = isDryRun ? [] : await fetchComments();
  const me = isDryRun ? '' : await whoAmI();
  const own = reportComments(comments, m, me);
  const looks = nextLooks(readLooks(own), report.items);
  const unknown = report.items.filter((i) => i.status === 'changed' && !hasLook(i)).length;
  if (unknown) {
    console.log(
      `::warning::${unknown} changed ${unknown === 1 ? 'story has' : 'stories have'} no look in the report (made by an older version?) and cannot be approved: run the workflow again for this commit.`,
    );
  }
  let check: Pick<RenderOptions, 'isApproved' | 'wasApproved'>;
  if (isDryRun && process.env.APPROVALS) {
    const named = new Set(process.env.APPROVALS.split(/[\n,]/).map(norm).filter(Boolean));
    check = { isApproved: (i) => named.has(norm(i.title)) || named.has(norm(`${i.title} › ${i.name}`)) };
  } else {
    // Only the authors of lines that name a changed story need their access checked.
    const changed = report.items.filter((i) => i.status === 'changed');
    const targets = new Set(changed.flatMap((i) => [norm(i.title), norm(`${i.title} › ${i.name}`)]));
    check = approvalCheck(await byWriters(parseApprovals(comments).filter((a) => targets.has(a.target))), looks);
  }

  const { bodies, blocking, description } = renderComment(report, flavor, {
    ...check,
    looks: looksBlocks(looks),
    headSha,
    maxOpen: parseInt(process.env.MAX_OPEN || '8', 10),
    isFork: Boolean(process.env.STORYDIFF_FORK),
    imgUrl: (f) => {
      const url = isRecord(report.imageUrls) ? report.imageUrls[f] : undefined;
      if (typeof url === 'string' && url) return url;
      if (!isDryRun) throw new Error(`Missing attachment URL: ${f}`);
      return f;
    },
  });

  if (isDryRun) {
    console.log(bodies.join('\n\n===== next comment =====\n\n'));
    console.log(`\n---\nstatus=${blocking ? 'failure' : 'success'} · ${description}`);
    process.exit(0);
  }

  const htmlUrl = await upsert(bodies, own, me);
  await setStatus(blocking ? 'failure' : 'success', description, htmlUrl || `${server}/${repo}/pull/${pr}`);
}

try {
  await decide();
} catch (err) {
  // Whatever went wrong, a status from an earlier run must not stay: it may be a green one.
  const [reason = ''] = (err instanceof Error ? err.message : String(err)).split('\n');
  const runId = process.env.GITHUB_RUN_ID;
  if (!isDryRun) {
    await setStatus('error', reason, runId && `${server}/${repo}/actions/runs/${runId}`).catch((e) => console.error(e));
  }
  throw err;
}
