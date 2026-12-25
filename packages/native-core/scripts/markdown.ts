// What the report says goes into Markdown that GitHub renders, and the report can come from a run
// of the pull request's own code: every string from it is escaped, kept on one line (so nothing
// from it starts a line of the comment), and every number is checked.

/** Markdown-safe text: no HTML, no links or images, no code spans or table cells broken, no line breaks, no @mentions. */
export const plain = (text: unknown): string =>
  String(text)
    .toWellFormed()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[`|]/g, "'")
    // A word joiner: @org/team, a@b.c, a/b#1 and a/b/issues/1 are shown, but no one is notified and GitHub links nothing.
    .replace(/@|(?<=#|GH-|\/(?:issues|pull|discussions)\/)(?=\d)/gi, '$&\u2060')
    // The characters that make a link, only shown: [x](y), https://x, www.x. And \, which would break the escape after it.
    .replace(/[[\]\\]|:(?=\/\/)|(?<=www)\./gi, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/\s+/g, ' ')
    .trim();
/** Text for a code span, where GitHub shows entities as they are written. */
export const code = (text: unknown): string => `\`${String(text).replace(/`/g, "'").replace(/\s+/g, ' ').trim()}\``;
/** A code span that shows `text` exactly as written (on one line), backticks included, to copy. */
export const literal = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  const ticks = '`'.repeat(Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = line.startsWith('`') || line.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${line}${pad}${ticks}`;
};
/** One line of a ``` fence: shown as written; it cannot close the fence, which needs a line of its own. */
export const oneLine = (text: unknown): string => String(text).replace(/\s+/g, ' ').trim();
/** A URL in an HTML attribute, a Markdown link or a table cell: nothing in it ends any of them early. */
export const url = (href: unknown): string =>
  String(href)
    .replace(/[\s"'<>()[\]\\`|]/g, (c) => encodeURIComponent(c).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .replace(/&/g, '&amp;');
/** A count from the report, or 0. */
export const num = (n: unknown): number => (Number.isFinite(Number(n)) ? Number(n) : 0);
