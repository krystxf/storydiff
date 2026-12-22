// Render the sticky PR comment AND set the `storydiff` commit status.
//
// Visual *changes* block the PR (status = failure) until approved by commenting:
//   approve changes UI/Button            -> every variant of that component
//   approve changes UI/Button › Default  -> a single story (both themes)
// Multiple approvals = multiple lines. Added/removed stories are informational
// and never block. Only people with write access to the repository can approve.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER            (required)
//      HEAD_SHA (commit the status attaches to; falls back to COMMIT_SHA)
//      GITHUB_SERVER_URL, GITHUB_API_URL, GITHUB_GRAPHQL_URL, REPORT, DRY_RUN=1
//      STORYDIFF_DEFAULT_TOKEN=true: GITHUB_TOKEN is the workflow's own token (github-actions[bot])
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Report, ReportItem } from './lib.ts';

const MARKER = '<!-- storydiff-bot -->';
// Reports over GitHub's comment limit continue in extra comments, each tagged with its part number.
const partMarker = (n: number): string => (n === 1 ? MARKER : `<!-- storydiff-bot part=${n} -->`);
const PART_RE = /^<!-- storydiff-bot part=(\d+) -->/;
// Reports posted before the rename (v2.3.0 and older) are taken over and rewritten in place.
const LEGACY_MARKER = '<!-- visual-regression-bot -->';
const LEGACY_PART_RE = /^<!-- visual-regression-bot part=(\d+) -->/;
/** Which part of the report a comment is (1 = the main comment), or 0 if it is not one. */
const reportPart = (body = ''): number =>
  body.startsWith(MARKER) || body.startsWith(LEGACY_MARKER) ? 1 : Number((body.match(PART_RE) ?? body.match(LEGACY_PART_RE))?.[1] ?? 0);
const COMMENT_LIMIT = 65536 - 1000; // headroom for the part header and footer
/** At most this many lines, and characters, of approval lines to copy in the first comment. */
const LISTED = { lines: 50, chars: 8000 };
const HEADING = '## 🖼️ Storydiff';
const STATUS_CONTEXT = 'storydiff';
/** Comments are read 100 to a page, up to this many pages. */
const MAX_PAGES = 100;

export type GhComment = {
  id: number;
  body: string;
  html_url: string;
  user?: { type?: string; login?: string };
};

/** One `approve changes …` line: who wrote it and what it names, normalized with norm(). */
export type Approval = { login: string; target: string };

/**
 * Whether a permission, as GET /repos/{repo}/collaborators/{login}/permission gives it, may approve:
 * write access or more. GitHub reports maintain as write, triage as read, and a custom role as
 * the base role it extends.
 */
export const canApprove = (permission: string | undefined): boolean => permission === 'admin' || permission === 'write';

/** Logins are case-insensitive. */
const sameLogin = (a = '', b = ''): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The report's own comments: tagged with a marker AND written by `login`, the account of the token
 * (anyone can post a comment that starts with the marker). Part 1 first.
 */
export function reportComments(comments: GhComment[], login: string): GhComment[] {
  return comments
    .filter((c) => reportPart(c.body) > 0 && sameLogin(c.user?.login, login))
    .sort((a, b) => reportPart(a.body) - reportPart(b.body));
}

// Normalize an approval target / story key so "UI/Button › Default", "ui/button > default" all match.
export const norm = (s: string): string =>
  String(s)
    .toLowerCase()
    .replace(/\s*[›>]\s*/g, '›')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * A comment of any Storydiff report: this action's (and its old name's) and each native action's
 * (storydiff-ios, storydiff-android, storydiff-rn). Their approval lines are instructions, never
 * approvals, whichever action reads them: with a user token, every report's author is a person.
 */
const ANY_REPORT_MARKER = /<!-- (?:storydiff(?:-[a-z]+)?|visual-regression)-bot(?: part=\d+)? -->/;

/**
 * The approval targets in one comment, normalized with norm(): each line that starts with
 * `approve changes` (or `approve change`), indented by at most three spaces, without a trailing
 * `  # note`. Lines that GitHub does not show as text are skipped: inside a ``` or ~~~ fence, or
 * inside an HTML comment.
 */
export function approvalTargets(body: string): string[] {
  const targets: string[] = [];
  let fence = ''; // the open fence's backticks or tildes
  let isInComment = false;
  for (const raw of body.split(/\r?\n/)) {
    if (fence) {
      // A fence closes with at least as many of the same character, and nothing else.
      if (new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`).test(raw)) fence = '';
      continue;
    }
    if (isInComment) {
      // The line that closes a comment is not an approval, even after the -->.
      if (raw.includes('-->')) isInComment = false;
      continue;
    }
    let line = raw;
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = opening[1];
      continue;
    }
    line = line.replace(/<!--[\s\S]*?-->/g, '');
    if (line.includes('<!--')) {
      isInComment = true;
      line = line.slice(0, line.indexOf('<!--'));
    }
    // A note after the name, as the README shows: `approve changes UI/Button    # every variant`.
    // It takes two spaces or a tab before the #, so a title such as "Pages/Issue #12" stays whole.
    line = line.replace(/(?:[ \t]{2,}|\t)#.*$/, '');
    const match = /^ {0,3}approve\s+changes?\s+(.+?)\s*$/i.exec(line);
    const target = match && norm(match[1]);
    if (target) targets.push(target);
  }
  return targets;
}

/**
 * Every approval line in the comments of people: not in a bot's comment, nor in any Storydiff
 * report. Whether its author may approve is for the caller to check (canApprove).
 */
export function parseApprovals(comments: GhComment[]): Approval[] {
  return comments.flatMap((c) => {
    if (!c.body || ANY_REPORT_MARKER.test(c.body)) return []; // a report's own instructions
    if (!c.user?.login || c.user.type === 'Bot' || /\[bot\]$/i.test(c.user.login)) return []; // never trust bots
    const login = c.user.login;
    return approvalTargets(c.body).map((target) => ({ login, target }));
  });
}

/**
 * Split the report into comment-sized parts; blocks are never cut in half. A block too long for any
 * comment (a story with an enormous title) is left out with a note: GitHub would refuse the comment.
 */
export function paginate({ head, blocks, footer }: { head: string; blocks: string[]; footer: string }, limit = COMMENT_LIMIT): string[] {
  const parts: string[] = [];
  let cur = head;
  for (const block of blocks) {
    const b =
      block.length <= limit
        ? block
        : `> ⚠️ A story's section is too long for a GitHub comment (${block.length} characters) and is left out.\n\n`;
    if (cur.length + b.length > limit) {
      parts.push(cur);
      cur = '';
    }
    cur += b;
  }
  parts.push(cur + footer);
  if (parts.length === 1) return parts;
  return parts.map((p, idx) => {
    const n = idx + 1;
    const nav = n < parts.length ? `\n<sub>Continued in the next comment (part ${n + 1}/${parts.length}).</sub>\n` : '';
    return n === 1 ? p + nav : `${partMarker(n)}\n${HEADING} · part ${n}/${parts.length}\n\n${p}${nav}`;
  });
}

/**
 * The approval lines to copy, one per component, in a fence: as many as fit LISTED, then how many
 * more there are (each story below has its own line).
 */
function approvalList(components: string[]): string {
  const lines: string[] = [];
  let chars = 0;
  for (const c of components) {
    const line = `approve changes ${oneLine(c)}`;
    if (lines.length === LISTED.lines || chars + line.length > LISTED.chars) break;
    lines.push(line);
    chars += line.length + 1;
  }
  const more = components.length - lines.length;
  const fence = lines.length ? '```\n' + lines.join('\n') + '\n```\n\n' : '';
  return fence + (more ? `…and ${more} more component${more === 1 ? '' : 's'}: each story below has its approval line.\n\n` : '');
}

// What the report says goes into Markdown that GitHub renders, and the report can come from a run
// of the pull request's own code: every string from it is escaped, kept on one line (so nothing
// from it starts a line of the comment), and every number is checked.

/** Markdown-safe text: no HTML, no code spans or table cells broken, no line breaks, no @mentions. */
const plain = (text: unknown): string =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[`|]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/@(?=\w)/g, '@\u2060'); // a word joiner: @org/team is shown, but no one is notified
/** A code span that shows `text` exactly as written (on one line), backticks included, to copy. */
const literal = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  const ticks = '`'.repeat(Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = line.startsWith('`') || line.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${line}${pad}${ticks}`;
};
/** One line of a ``` fence: shown as written; it cannot close the fence, which needs a line of its own. */
const oneLine = (text: unknown): string => String(text).replace(/\s+/g, ' ').trim();
/** A URL in an HTML attribute, a Markdown link or a table cell: nothing in it ends any of them early. */
const url = (href: unknown): string =>
  String(href)
    .replace(/[\s"'<>()[\]\\`|]/g, (c) => encodeURIComponent(c).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .replace(/&/g, '&amp;');
/** A count from the report, or 0. */
const num = (n: unknown): number => (Number.isFinite(Number(n)) ? Number(n) : 0);

export type RenderOptions = {
  /** Approved components and stories, already normalized with norm(). */
  approved: Set<string>;
  /** The head commit, shown shortened in the summary line. */
  headSha?: string;
  /** How many "needs approval" stories start expanded. */
  maxOpen?: number;
  /** An image file's hosted URL (throws for a missing one outside dry runs). */
  imgUrl(file: string): string;
  limit?: number;
};

export type Rendered = {
  /** The comment bodies: the first is the sticky report, the rest its continuations. */
  bodies: string[];
  blocking: boolean;
  /** The commit status description. */
  description: string;
};

export function renderComment(report: Report, opts: RenderOptions): Rendered {
  const { totals, items } = report;
  const short = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const maxOpen = opts.maxOpen ?? 8;
  const img = (f: string, w = 260): string => `<img src="${url(opts.imgUrl(f))}" width="${w}" alt="">`;
  const titleOf = (i: ReportItem): string => `${plain(i.title)} › ${plain(i.name)} · <i>${plain(i.theme)}</i>`;
  const tableRow = (i: ReportItem): string =>
    `| Before | After | Diff |\n| :--: | :--: | :--: |\n| ${img(i.images!.before!)} | ${img(i.images!.after!)} | ${img(i.images!.diff!)} |\n\n`;
  const isApproved = (i: ReportItem): boolean => opts.approved.has(norm(i.title)) || opts.approved.has(norm(`${i.title} › ${i.name}`));

  const changed = items.filter((i) => i.status === 'changed');
  const added = items.filter((i) => i.status === 'added');
  const removed = items.filter((i) => i.status === 'removed');
  const needs = changed.filter((i) => !isApproved(i));
  const okChanged = changed.filter(isApproved);
  const blocking = needs.length > 0;
  const hasDiffs = changed.length + added.length + removed.length > 0;

  // The head always stays in the first comment; story blocks fill it and any continuation comments.
  let head = `${MARKER}\n${HEADING}\n\n`;
  const blocks: string[] = [];
  // Attach the section heading to its first block so a heading never ends a comment on its own.
  const section = (heading: string, list: string[]): void => {
    if (list.length) blocks.push(`${heading}\n\n${list[0]}`, ...list.slice(1));
  };

  // Informational, like Storybook's default "todo" mode: it never changes the status.
  const a11yLine = ((): string => {
    const t = report.a11yTotals;
    const [violations, stories] = [num(t?.violations), num(t?.stories)];
    if (!t || violations <= 0) return '';
    return `♿ **${violations}** accessibility issue${violations === 1 ? '' : 's'} in **${stories}** ${stories === 1 ? 'story' : 'stories'} (${num(t.new)} new) — see the HTML report\n\n`;
  })();

  if (!hasDiffs) {
    head += `✅ **No visual changes** across ${num(totals.unchanged)} stories${short ? ` · \`${short}\`` : ''}\n${a11yLine && `\n${a11yLine}`}`;
  } else {
    const parts: string[] = [];
    if (changed.length) parts.push(`🔴 **${changed.length}** changed`);
    if (added.length) parts.push(`🟢 **${added.length}** added`);
    if (removed.length) parts.push(`⚪ **${removed.length}** removed`);
    parts.push(`${num(totals.unchanged)} unchanged`);
    head += `${parts.join(' · ')}${short ? ` · \`${short}\`` : ''}\n\n${a11yLine}`;

    if (blocking) {
      const comps = [...new Set(needs.map((i) => i.title))].sort();
      const noun = needs.length > 1 ? 'changes need' : 'change needs';
      head += `> [!IMPORTANT]\n> ⛔ **${needs.length} visual ${noun} approval** before this PR can merge.\n\n`;
      head += `To approve, comment one line per item (\`approve changes <Component>\` covers all its variants):\n\n`;
      head += approvalList(comps);
    } else if (changed.length) {
      head += `✅ All ${changed.length} visual change${changed.length > 1 ? 's' : ''} approved.\n\n`;
    }

    section(
      '### 🔴 Changed — needs approval',
      needs.map((i, idx) => {
        const suffix = i.sizeChanged ? ' — size changed' : '';
        const open = idx < maxOpen ? ' open' : '';
        return (
          `<details${open}>\n<summary><b>${titleOf(i)}</b>${suffix}</summary>\n\n` +
          tableRow(i) +
          `Approve this story: ${literal(`approve changes ${i.title} › ${i.name}`)}\n\n</details>\n\n`
        );
      }),
    );
    section(
      '### ✅ Changed — approved',
      okChanged.map((i) => `<details>\n<summary>✅ <b>${titleOf(i)}</b></summary>\n\n` + tableRow(i) + `</details>\n\n`),
    );
    section(
      `### 🟢 Added <sub>(won't block)</sub>`,
      added.map((i) => `<details>\n<summary><b>${titleOf(i)}</b> — new story</summary>\n\n${img(i.images!.after!, 320)}\n\n</details>\n\n`),
    );
    section(
      `### ⚪ Removed <sub>(won't block)</sub>`,
      removed.map(
        (i) => `<details>\n<summary><b>${titleOf(i)}</b> — removed</summary>\n\n${img(i.images!.before!, 320)}\n\n</details>\n\n`,
      ),
    );
  }
  const htmlReport = report.htmlReportUrl ? ` · <a href="${url(report.htmlReportUrl)}">Open the HTML report</a>` : '';
  const footer = `\n<sub>🤖 Storydiff · compares against the base branch · updates on every push. Approve with <code>approve changes &lt;Component&gt;</code>.${htmlReport}</sub>`;
  const bodies = paginate({ head, blocks, footer }, opts.limit);

  let description: string;
  if (!hasDiffs) description = 'No visual changes';
  else if (blocking) description = `${needs.length} visual change(s) need approval`;
  else if (changed.length) description = `All ${changed.length} visual change(s) approved`;
  else description = 'No changes needing approval';

  return { bodies, blocking, description };
}

async function main(): Promise<void> {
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
    'user-agent': 'storydiff',
  };
  async function gh<T = unknown>(method: string, url: string, bodyObj?: unknown): Promise<T> {
    const res = await fetch(url, { method, headers, body: bodyObj ? JSON.stringify(bodyObj) : undefined });
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
    if (res.status === 204) return undefined as T;
    const data: T = await res.json();
    return data;
  }

  /**
   * Who the token belongs to: the only author whose report comments this run updates or deletes.
   * The workflow's own token is github-actions[bot] (the action says so in STORYDIFF_DEFAULT_TOKEN);
   * a user token is that user (GET /user); a GitHub App's token is its bot, which GET /user refuses
   * and GraphQL's viewer names.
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
    throw new Error(
      `Cannot tell which account github-token belongs to, so the report comment cannot be found safely:\n${errors.join('\n')}`,
    );
  }

  /**
   * Every comment of the pull request, page by page: the report's own comments and the approvals
   * can be anywhere. Past MAX_PAGES pages (10,000 comments) it stops rather than miss some.
   */
  async function fetchComments(): Promise<GhComment[]> {
    const all: GhComment[] = [];
    for (let page = 1; ; page++) {
      const batch = await gh<GhComment[]>('GET', `${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
      if (page === MAX_PAGES) throw new Error(`#${pr} has more than ${MAX_PAGES * 100} comments: too many to read them all.`);
    }
  }

  /**
   * The approvals whose authors may approve now: write access or more to the repository, checked
   * with the API once per person. An author whose access cannot be checked does not approve.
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
        const status = /-> (\d{3})/.exec((err as Error).message)?.[1];
        console.log(
          status === '404'
            ? `Ignoring the approvals of ${login}: not a collaborator of ${repo}.`
            : `Ignoring the approvals of ${login}: cannot check their access to ${repo} (${(err as Error).message.split('\n')[0]}).`,
        );
        continue;
      }
      if (canApprove(permission)) writers.add(login);
      else console.log(`Ignoring the approvals of ${login}: ${permission ?? 'no'} access to ${repo}; approving needs write access.`);
    }
    return approvals.filter((a) => writers.has(a.login));
  }

  // Update the report's own comments in place, create missing parts, delete parts no longer needed.
  async function upsert(parts: string[], own: GhComment[], login: string): Promise<string | undefined> {
    let firstUrl: string | undefined;
    for (let n = 1; n <= parts.length; n++) {
      const body = parts[n - 1];
      const existing = own.find((c) => reportPart(c.body) === n);
      const c = existing
        ? await gh<GhComment>('PATCH', `${api}/repos/${repo}/issues/comments/${existing.id}`, { body })
        : await gh<GhComment>('POST', `${api}/repos/${repo}/issues/${pr}/comments`, { body });
      console.log(`${existing ? 'updated' : 'created'} comment ${c.id} (part ${n}/${parts.length})`);
      if (c.user?.login && !sameLogin(c.user.login, login)) {
        console.log(`::warning::The comment was written as ${c.user.login}, not ${login}: the next run will not find it.`);
      }
      if (n === 1) firstUrl = c.html_url;
    }
    for (const c of own) {
      const n = reportPart(c.body);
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
      context: STATUS_CONTEXT,
      description: description.slice(0, 140),
      target_url,
    });
    console.log(`status=${state} · ${description}`);
  }

  const reportPath = process.env.REPORT || '.storydiff/out/report.json';
  const report: Report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

  // DRY_RUN avoids the network; APPROVALS lets a local dry-run simulate approval comments.
  const comments = process.env.DRY_RUN ? [] : await fetchComments();
  const approved =
    process.env.DRY_RUN && process.env.APPROVALS
      ? new Set(process.env.APPROVALS.split(/[\n,]/).map(norm).filter(Boolean))
      : new Set((await byWriters(parseApprovals(comments))).map((a) => a.target));

  const { bodies, blocking, description } = renderComment(report, {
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

  const me = await whoAmI();
  const htmlUrl = await upsert(bodies, reportComments(comments, me), me);
  await setStatus(blocking ? 'failure' : 'success', description, htmlUrl || `${server}/${repo}/pull/${pr}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
