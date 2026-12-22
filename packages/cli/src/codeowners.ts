// Who owns a file, by GitHub's CODEOWNERS rules. Imports nothing, as review-block.ts: the approval
// path and the report can both use it.
//
// The rules are those of GitHub's documentation
// (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners).
// Where it is silent, they are what GitHub was recorded to do
// (https://github.com/chdsbd/codeowners-comparison): which characters can be escaped, that a line with
// `[ ]` or `***` is skipped, what an owner looks like. That recording also settles `\#`, which the
// documentation says does not work: it does.

/** Logins without the `@`, teams as `org/team`. All empty: nobody owns the file. */
export type Owners = { users: string[]; teams: string[]; emails: string[] };

type Rule = { pattern: Pattern; owners: Owners };

const nobody = (): Owners => ({ users: [], teams: [], emails: [] });

/** The pattern, up to a space or a comment. A backslash escapes a space, a tab, `#`, `[`, `]` or itself. */
const PATTERN = /^((?:\\[ \t#[\]\\]|[^ \t#[\]\\])+)(?=[ \t#]|$)(.*)$/s;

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
    if (part === MANY) {
      many = at++;
      from = i;
    } else if (at < pattern.length && isFit(part, items[i])) {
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
  // `dir/` and `dir/**` own everything inside.
  if (last === '' || last === '**') return [...directories, [MANY], MANY];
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
    else if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(word)) owners.emails.push(word);
    else return undefined;
  }
  return owners;
}

/** The rule of a line; none for an empty line, a comment, and a line GitHub skips for its syntax. */
function ruleOf(line: string): Rule[] {
  const [, pattern, rest = ''] = PATTERN.exec(line.replace(/^[ \t]+/, '')) ?? [];
  if (!pattern || pattern === '/' || pattern === '!' || pattern.includes('***')) return [];
  const owners = ownersOf(
    rest
      .replace(/#.*$/s, '')
      .split(/[ \t]+/)
      .filter(Boolean),
  );
  return owners ? [{ pattern: patternOf(pattern), owners }] : [];
}

/** Parses the text of a CODEOWNERS file; the result gives the owners of a file, by its path from the repository's root (`src/a.ts`). */
export function parseCodeowners(text: string): (path: string) => Owners {
  const rules = text.split(/\r?\n/).flatMap(ruleOf);
  // The last match wins, also when it names nobody.
  return (path) => {
    const names = path.split('/').map(bytesOf);
    return rules.findLast(({ pattern }) => fits(pattern, names, fitsName))?.owners ?? nobody();
  };
}
