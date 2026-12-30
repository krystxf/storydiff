// Who owns a file, by GitHub's CODEOWNERS rules. Imports nothing, as review-block.ts: the approval
// path and the report can both use it.
//
// The rules are those of GitHub's documentation
// (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners).
// Where it is silent, they are what GitHub was recorded to do
// (https://github.com/chdsbd/codeowners-comparison): which characters can be escaped, that a line with
// `[ ]` or `***` is skipped, what an owner looks like, what `!` does. That recording also settles `\#`,
// which the documentation says does not work: it does. Known difference: on GitHub an escaped bracket
// also matches a path that has the backslash in it; here no path has one.
//
// GitHub skips a line it cannot read without a word. Here such a line is remembered: a file that it may
// have been meant for is not the same as a file nobody owns.

/** Logins without the `@`, teams as `org/team`. All empty: nobody owns the file. */
export type Owners = { users: string[]; teams: string[]; emails: string[] };

/** A line that names nobody because it cannot be read; the first line of the file is 1. */
export type UnreadableLine = { line: number; text: string };

export type Codeowners = {
  /** The owners of a file, by its path from the repository's root (`src/a.ts`). */
  ownersOf: (path: string) => {
    owners: Owners;
    /** The lines that could have named others, had they been readable. */
    unreadable: UnreadableLine[];
  };
  unreadable: UnreadableLine[];
};

type Rule = { pattern: Pattern } & ({ kind: 'rule'; owners: Owners } | { kind: 'unreadable'; at: UnreadableLine });

const nobody = (): Owners => ({ users: [], teams: [], emails: [] });

/** The pattern, up to a space or a comment, and the rest of the line. A backslash can keep both in the pattern. */
const LINE = /^[ \t]*((?:\\.?|[^ \t#\\])+)(.*)$/s;
/** The characters a pattern can have: a backslash escapes a space, a tab, `#`, `[`, `]` or itself, and nothing else. */
const READABLE = /^(?:\\[ \t#[\]\\]|[^[\]\\\r])*$/;

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Any run of items, an empty one included: `*` among the bytes of a name, `**` among the names of a path. */
const MANY = 'many';
/** Exactly one item, whatever it is: `?`. */
const ONE = 'one';
/** The name of a file or directory: bytes, since `?` on GitHub is one byte and not one character. */
type Name = (number | typeof ONE | typeof MANY)[];
type Pattern = (Name | typeof MANY)[];

/**
 * Whether the pattern fits all of the items. On a mismatch it goes back to the last MANY only, never
 * to an earlier one, so the time is at most the two lengths multiplied, however many there are.
 */
function fits<P, T>(pattern: (P | typeof MANY)[], items: ArrayLike<T>, isFit: (part: P, item: T) => boolean): boolean {
  let at = 0;
  let many = -1;
  let from = 0;
  for (let i = 0; i < items.length;) {
    const part = pattern[at];
    const item = items[i];
    if (part === MANY) {
      many = at++;
      from = i;
    } else if (part !== undefined && item !== undefined && isFit(part, item)) {
      at++;
      i++;
    } else if (many >= 0) {
      at = many + 1;
      i = ++from;
    } else return false;
  }
  return pattern.slice(at).every((part) => part === MANY);
}

const fitsName = (name: Name, bytes: Uint8Array): boolean => fits(name, bytes, (part, byte) => part === ONE || part === byte);

const nameOf = (segment: string): Name =>
  Array.from(segment.matchAll(/\\(.)|\*+|\?|[^\\*?]+/gs)).flatMap(([found, escaped]): Name => {
    if (found.startsWith('*')) return [MANY];
    return found === '?' ? [ONE] : [...bytesOf(escaped ?? found)];
  });

function patternOf(pattern: string): Pattern {
  const segments = pattern.split('/');
  // A slash at the start or in the middle ties the pattern to the root; otherwise it matches at any depth.
  if (segments[0] === '') segments.shift();
  // `!` does not negate. Without a slash it is dropped, and the rest names files, not directories.
  else if (segments.length === 1 && pattern.startsWith('!')) return [MANY, nameOf(pattern.slice(1))];
  else if (segments.length === 1 || (segments.length === 2 && segments[1] === '')) segments.unshift('**');
  const last = segments.pop() ?? '';
  // `**` stands for any number of directories, none included.
  const directories = segments.map((segment) => (segment === '**' ? MANY : nameOf(segment)));
  // `dir/` owns everything inside, as `dir/**` does.
  if (last === '') return [...directories, [MANY], MANY];
  // `docs/*` owns the files of docs/, not those further down (a `*` alone matches at any depth).
  // Any other name can be a directory, and owns what is in it.
  return last === '*' ? [...directories, [MANY]] : [...directories, nameOf(last), MANY];
}

/** The owners a line names, or undefined when one of them cannot be an owner. */
function ownersOf(words: string[]): Owners | undefined {
  const owners = nobody();
  for (const word of words) {
    if (/^@[\w-]+$/.test(word)) owners.users.push(word.slice(1));
    else if (/^@[\w-]+\/[\w.-]+$/.test(word)) owners.teams.push(word.slice(1));
    else if (/^[\w.%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,6}$/.test(word)) owners.emails.push(word);
    else return undefined;
  }
  return owners;
}

/** Whether no path has such a segment: `.`, `..`, or an empty one other than at the start or the end of the pattern. */
const isInNoPath = (segment: string, index: number, { length }: string[]): boolean =>
  ['.', '..'].includes(segment) || (segment === '' && index > 0 && index < length - 1);

/** Whether GitHub can use the pattern: it skips a line with one it cannot read, or the pattern matches nothing. */
function isReadable(pattern: string): boolean {
  if (!READABLE.test(pattern) || pattern.includes('***') || pattern === '/' || pattern === '!') return false;
  if (pattern.split('/').some(isInNoPath)) return false;
  const brackets = Array.from(pattern.matchAll(/\\(.)/gs), ([, escaped]) => escaped).filter((char) => char === '[' || char === ']');
  // Escaped brackets match nothing unless as many open as close, nor at the start of a pattern without a slash.
  if (brackets.filter((char) => char === '[').length * 2 !== brackets.length) return false;
  return pattern.includes('/') || !/^\\[[\]]/.test(pattern);
}

/** What an unreadable pattern may have been meant for, rather too much: a segment that cannot be read is any number of them. */
const widened = (pattern: string): string =>
  pattern
    .split('/')
    .map((segment, ...at) => (!READABLE.test(segment) || /\*\*\*|^!$/.test(segment) || isInNoPath(segment, ...at) ? '**' : segment))
    .join('/');

/** The rule of a line; none for an empty line and a comment. */
function ruleOf(text: string, index: number): Rule[] {
  const at = { line: index + 1, text };
  // Not a line end to GitHub as far as is known, and in no pattern or name: whatever it is, it is no readable line.
  if (text.includes('\r')) return [{ kind: 'unreadable', pattern: patternOf('**'), at }];
  const [, pattern, rest = ''] = LINE.exec(text) ?? [];
  if (!pattern) return [];
  const words = rest.replace(/#.*$/s, '').split(/[ \t]+/);
  if (!isReadable(pattern)) return [{ kind: 'unreadable', pattern: patternOf(widened(pattern)), at }];
  const owners = ownersOf(words.filter(Boolean));
  return [owners ? { kind: 'rule', pattern: patternOf(pattern), owners } : { kind: 'unreadable', pattern: patternOf(pattern), at }];
}

/** Parses the text of a CODEOWNERS file. */
export function parseCodeowners(text: string): Codeowners {
  const rules = text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .flatMap(ruleOf);
  return {
    ownersOf(path) {
      const names = path.split('/').map(bytesOf);
      const unreadable: UnreadableLine[] = [];
      // The last match wins, also when it names nobody.
      for (const rule of rules.toReversed()) {
        if (!fits(rule.pattern, names, fitsName)) continue;
        if (rule.kind === 'rule') return { owners: rule.owners, unreadable };
        unreadable.unshift(rule.at);
      }
      return { owners: nobody(), unreadable };
    },
    unreadable: rules.flatMap((rule) => (rule.kind === 'unreadable' ? [rule.at] : [])),
  };
}
