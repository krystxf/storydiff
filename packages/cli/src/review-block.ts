// The review block: what a reviewer posts as a comment on the pull request, and the only thing the
// approval check reads. The report writes it (in the browser) and evaluate.ts reads it (in Node, with
// a write token, nothing installed), so this file imports nothing at all.
//
//   ```yaml
//   storydiff-review: 1
//   commit: "<head sha the report was built for>"
//   stories:
//     - story: "<story key as in report.json>"
//       look: "<look hash, 16 hex digits>"
//       verdict: "approved"
//       message: "optional text"
//   ```
//
// It is YAML to people and to GitHub's highlighting. Here it is lines of one fixed shape: read()
// accepts what write() produces and nothing else.

const VERDICTS = ['approved', 'rejected', 'comment'] as const;
type Verdict = (typeof VERDICTS)[number];

export type ReviewEntry = {
  /** The story's key in report.json (one story in one theme). */
  story: string;
  /** What the story looked like to the reviewer: the report's look hash, 16 hex digits. */
  look: string;
  verdict: Verdict;
  message?: string;
};

export type ReviewBlock = {
  /** The head commit the report was built for: 40 hex digits (64 in a SHA-256 repository). */
  commit: string;
  /** At least one. */
  stories: ReviewEntry[];
};

export type ReadResult =
  | { kind: 'block'; block: ReviewBlock }
  /** The comment means to carry a review block, but it counts for nothing. */
  | { kind: 'unreadable'; reason: string }
  /** The comment is not a review. */
  | { kind: 'none' };

const FENCE = '```';
const FIRST_LINE = 'storydiff-review: 1';
const FIELDS = { story: '  - story: ', look: '    look: ', verdict: '    verdict: ', message: '    message: ' };

const isCommit = (value: string): boolean => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const isLook = (value: string): boolean => /^[0-9a-f]{16}$/.test(value);
const verdictOf = (value: string): Verdict | undefined => VERDICTS.find((verdict) => verdict === value);

/**
 * A JSON string that is a YAML string too: JSON leaves a few characters bare that YAML does not
 * allow or breaks lines at. Characters that turn the direction of text are escaped, so that a comment
 * reads as what it says. Runs of three or more backticks are escaped as well, so that no text
 * can look like the fence that ends the block, whatever finds the block; `code` stays readable.
 */
const quote = (value: string): string =>
  JSON.stringify(value).replace(/`{3,}|[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff\ufffe\uffff]/g, (found) =>
    Array.from(found, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''),
  );

/** The value of a line `<prefix><JSON string>`, when the string is written as quote() writes it. */
function unquote(line: string | undefined, prefix: string): string | undefined {
  if (!line?.startsWith(prefix)) return undefined;
  const written = line.slice(prefix.length);
  try {
    const value: unknown = JSON.parse(written);
    return typeof value === 'string' && quote(value) === written ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The block as the text to post. Throws a RangeError for a block that read() would refuse: a review
 * that counts for nothing must not look like one that was sent.
 */
export function write({ commit, stories }: ReviewBlock): string {
  if (!isCommit(commit)) throw new RangeError('a review block needs the full commit sha');
  if (!stories.length) throw new RangeError('a review block needs at least one story');
  const lines = [`${FENCE}yaml`, FIRST_LINE, `commit: ${quote(commit)}`, 'stories:'];
  for (const { story, look, verdict, message } of stories) {
    if (!story) throw new RangeError('an entry of a review block needs a story');
    if (!isLook(look)) throw new RangeError('an entry of a review block needs a look of 16 hex digits');
    if (!verdictOf(verdict)) throw new RangeError('an entry of a review block needs a verdict');
    lines.push(FIELDS.story + quote(story), FIELDS.look + quote(look), FIELDS.verdict + quote(verdict));
    if (message !== undefined) lines.push(FIELDS.message + quote(message));
  }
  return [...lines, FENCE].join('\n');
}

/**
 * Where HTML starts in a line without ending there, and what ends it: Markdown sees no fence in between, and in a comment
 * nobody sees one. Wider than CommonMark, so that a block is rather refused than hidden: a comment can
 * start anywhere in a line, and any tag at the start of one runs to the next empty line.
 */
const HTML: [start: RegExp, end: RegExp][] = [
  [/<!--(?!.*-->)/s, /-->/],
  [/^ {0,3}<(?:pre|script|style|textarea)(?=[\s>]|$)(?!.*<\/(?:pre|script|style|textarea)>)/is, /<\/(?:pre|script|style|textarea)>/i],
  [/^ {0,3}<\?(?!.*\?>)/s, /\?>/],
  [/^ {0,3}<!\[CDATA\[(?!.*\]\]>)/s, /\]\]>/],
  [/^ {0,3}<![a-z](?!.*>)/is, />/],
  [/^ {0,3}<\/?[a-z][a-z0-9-]*(?=[\s/>]|$)/i, /^[ \t]*$/],
];

type Fence = { open: string; lines: string[]; close: string | undefined };

/**
 * The fenced code blocks of a comment and the lines outside them, by CommonMark's rules, which GitHub
 * follows. One difference is left: fences inside a list or a quote are not looked for. A block in a
 * quote is somebody else's, and one that is indented in a list is refused.
 */
function fencesOf(body: string): { fences: Fence[]; outside: string[] } {
  const fences: Fence[] = [];
  const outside: string[] = [];
  let current: Fence | undefined;
  let marker = '';
  let htmlEnd: RegExp | undefined;
  for (const line of body.split(/\r\n|\r|\n/)) {
    const [, run = '', rest = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/s.exec(line) ?? [];
    if (current) {
      if (run.startsWith(marker) && /^[ \t]*$/.test(rest)) {
        current.close = line;
        current = undefined;
      } else current.lines.push(line);
    } else if (htmlEnd) {
      outside.push(line);
      if (htmlEnd.test(line)) htmlEnd = undefined;
    } else if (run && !(run.startsWith('`') && rest.includes('`'))) {
      marker = run;
      current = { open: line, lines: [], close: undefined };
      fences.push(current);
    } else {
      outside.push(line);
      htmlEnd = HTML.find(([start]) => start.test(line))?.[1];
    }
  }
  return { fences, outside };
}

const isMarked = (line: string): boolean => /^\s*storydiff-review\s*:/.test(line);
/** Not a fence of another language: a ```markdown fence can show a review block as an example. */
const isYaml = (open: string): boolean => /^ {0,3}[`~]+\s*(?:ya?ml\b.*)?$/i.test(open);

/** The review block in a comment's body. Text around it is allowed, and every line end of Markdown. */
export function read(body: string): ReadResult {
  const { fences, outside } = fencesOf(body);
  const [fence, ...others] = fences.filter(({ open, lines }) => isYaml(open) && lines.some(isMarked));
  const isLoose = outside.some(isMarked);
  if (!fence && !isLoose) return { kind: 'none' };
  if (!fence) return unreadable('it is not in a ```yaml fence of its own (after HTML, leave an empty line first)');
  if (others.length || isLoose) return unreadable('the comment has more than one review block');
  if (fence.open !== `${FENCE}yaml`) return unreadable('its fence does not start with ```yaml');
  if (fence.close !== FENCE) return unreadable('its fence is not closed with ```');
  return parse(fence.lines);
}

const unreadable = (reason: string): ReadResult => ({ kind: 'unreadable', reason });

function parse(lines: string[]): ReadResult {
  const wrong = (at: number, expected: string): ReadResult => unreadable(`line ${at + 1} of the block is not ${expected}`);
  if (lines[0] !== FIRST_LINE) return wrong(0, `\`${FIRST_LINE}\``);
  const commit = unquote(lines[1], 'commit: ');
  if (commit === undefined || !isCommit(commit)) return wrong(1, 'the commit');
  if (lines[2] !== 'stories:') return wrong(2, '`stories:`');
  const stories: ReviewEntry[] = [];
  let at = 3;
  do {
    const story = unquote(lines[at], FIELDS.story);
    if (!story) return wrong(at, 'the story of an entry');
    const look = unquote(lines[++at], FIELDS.look);
    if (look === undefined || !isLook(look)) return wrong(at, "the entry's look");
    const verdict = verdictOf(unquote(lines[++at], FIELDS.verdict) ?? '');
    if (!verdict) return wrong(at, "the entry's verdict");
    const message = unquote(lines[++at], FIELDS.message);
    if (message !== undefined) at++;
    stories.push({ story, look, verdict, ...(message !== undefined && { message }) });
  } while (at < lines.length);
  return { kind: 'block', block: { commit, stories } };
}
