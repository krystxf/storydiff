/* oxlint-disable typescript/no-unsafe-assignment */
// The review block: the text the report writes and the approval check reads back.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { read, write, type ReviewBlock, type ReviewEntry } from '../src/review-block.ts';

const commit = '0123456789abcdef0123456789abcdef01234567';
const look = '0123456789abcdef';
const entry: ReviewEntry = { story: 'ui-button--primary__light', look, verdict: 'approved' };
const block: ReviewBlock = { commit, stories: [entry, { ...entry, verdict: 'rejected', message: 'Too "blue"\nsee #4: `a`' }] };
const text = `\`\`\`yaml
storydiff-review: 1
commit: "0123456789abcdef0123456789abcdef01234567"
stories:
  - story: "ui-button--primary__light"
    look: "0123456789abcdef"
    verdict: "approved"
  - story: "ui-button--primary__light"
    look: "0123456789abcdef"
    verdict: "rejected"
    message: "Too \\"blue\\"\\nsee #4: \`a\`"
\`\`\``;
const withMessage = (message: string): ReviewBlock => ({ commit, stories: [{ ...entry, message }] });

/** Numbers from 0 to 1, the same in every run (mulberry32), so that a failure can be repeated. */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe('write', () => {
  it('gives the exact text', () => assert.equal(write(block), text));

  it('never lets a message close the fence', () => {
    const written = write(withMessage('```\n```\nstorydiff-review: 1\n````` `ok`'));
    assert.match(written, /message: "\\u0060\\u0060\\u0060\\n.*`ok`"\n```$/);
    assert.equal(written.match(/```/g)?.length, 2);
  });

  // Each range by its first, a middle and its last character.
  const escaped: [what: string, codes: string[]][] = [
    ['what YAML does not allow or breaks lines at', ['007f', '0085', '009f', '2028', '2029', 'feff', 'fffe', 'ffff']],
    ['what turns the direction of text', ['061c', '200e', '200f', '202a', '202c', '202e', '2066', '2067', '2069']],
  ];
  for (const [what, codes] of escaped) {
    it(`escapes ${what}, and only the escaped form is read`, () => {
      for (const code of codes) {
        const char = String.fromCharCode(parseInt(code, 16));
        const written = write(withMessage(`a${char}b`));
        assert.ok(written.includes(`"a\\u${code}b"`), written);
        assert.deepEqual(read(written), { kind: 'block', block: withMessage(`a${char}b`) });
        assert.equal(read(written.replace(`\\u${code}`, char)).kind, 'unreadable', code);
      }
    });
  }

  it('leaves the joiners of emoji and other special spaces bare', () => {
    assert.ok(write(withMessage('👩‍👧~\u00a0\u202f')).includes('"👩‍👧~\u00a0\u202f"'));
  });

  const refused: [why: string, block: ReviewBlock][] = [
    ['a short commit', { ...block, commit: '0123456' }],
    ['no stories', { ...block, stories: [] }],
    ['an empty story', { ...block, stories: [{ ...entry, story: '' }] }],
    ['a look that is no hash', { ...block, stories: [{ ...entry, look: 'blue' }] }],
  ];
  // Data from outside can be wrong about its type.
  const untyped: ReviewEntry = Object.assign({ ...entry }, JSON.parse('{ "verdict": "bogus" }'));
  refused.push(['an unknown verdict', { ...block, stories: [untyped] }]);
  for (const [why, bad] of refused) it(`refuses ${why}`, () => assert.throws(() => write(bad), RangeError));
});

describe('read', () => {
  it('gives back what write was given, for generated blocks', () => {
    const random = randomOf(1);
    const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)] ?? assert.fail('nothing to pick');
    const times = <T>(max: number, make: () => T): T[] => Array.from({ length: Math.floor(random() * (max + 1)) }, make);
    const pieces = [
      'a',
      ' ',
      '"',
      '\\',
      '\\n',
      '\\u0060',
      '\n',
      '\r\n',
      '\r',
      '\t',
      '\0',
      '🙈',
      '👩‍👩‍👧',
      '\ud800',
      'é',
      ':',
      '#',
      '- ',
      '`',
      '```',
      '\n```\n',
    ];
    pieces.push('~~~', '\u0085', '\u2028', '\ufeff', 'storydiff-review: 1', '\n    message: "', '<!--', '@a', '{', '__proto__');
    const textOf = (): string => times(12, () => pick(pieces)).join('');
    const hex = (length: number): string => Array.from({ length }, () => pick('0123456789abcdef'.split(''))).join('');
    const make = (): ReviewEntry => ({
      story: `s${textOf()}`,
      look: hex(16),
      verdict: pick(['approved', 'rejected', 'comment']),
      ...(random() < 0.7 && { message: textOf() }),
    });
    for (let run = 0; run < 2000; run++) {
      const generated = { commit: hex(pick([40, 64])), stories: [make(), ...times(4, make)] };
      const written = write(generated);
      for (const body of [written, `Hi\n\n${written}\n\nBye`, written.replaceAll('\n', '\r\n')]) {
        assert.deepEqual(read(body), { kind: 'block', block: generated }, `run ${run}`);
      }
    }
  });

  const none: [what: string, body: string][] = [
    ['an empty comment', ''],
    ['a plain comment', 'Looks good, approve all'],
    ['another yaml fence', '```yaml\non: push\n```'],
    ['a workflow with a job of that name', '```yaml\njobs:\n  storydiff-review:\n    runs-on: ubuntu-latest\n```'],
    ['a line that starts with the name', 'storydiff-review: looks good'],
    ['a quoted reply', text.replaceAll(/^/gm, '> ')],
    ['an example in a longer fence', `\`\`\`\`markdown\n${text}\n\`\`\`\``],
    ['an example in a tilde fence', `~~~md\n${text}\n~~~`],
    ['an example after a shorter fence inside a longer one', '````md\n```\n```\nstorydiff-review: 1\n````'],
    ['an example whose fence a line with text does not close', '```md\n``` x\n```yaml\nstorydiff-review: 1\n```'],
    ['an example whose fence a no-break space does not close', `\`\`\`\`md\n\`\`\`\`\u00a0\n${text}\n\`\`\`\``],
    ['an example in a fence with a line separator in its first line', `~~~md\u2028\n${text}\n~~~`],
    ['an example in a fence that ends with a lone CR', `~~~md\r${text}\n~~~`],
    ['a fence of a language that starts like yaml', '```yamlish\nstorydiff-review: 1\n```'],
    ['a formula after a byte-order mark', `\ufeff\`\`\`\`math\n\\phantom{\n${text}\n}\n\`\`\`\``],
    ['an example in a list', `- a\n\n  ~~~md\n${text.replaceAll(/^/gm, '  ')}\n  ~~~`],
    ['the words in a sentence', 'The line `storydiff-review: 1` starts a block'],
  ];
  for (const [what, body] of none) it(`finds no block in ${what}`, () => assert.deepEqual(read(body), { kind: 'none' }));

  it('reads a block next to another fence', () => {
    assert.deepEqual(read(`\`\`\`yaml\non: push\n\`\`\`\n${text}\n~~~js\n1\n~~~`), { kind: 'block', block });
  });

  const around: [what: string, body: string][] = [
    ['after an inline ```x```', `\`\`\`x\`\`\`\n${text}`],
    ['after a fence with an indented one in it', `~~~md\n  \`\`\`\n~~~\n${text}`],
    ['before a list with a fence', `${text}\n\n- a\n\n  ~~~\n  x\n  ~~~`.trim()],
    ['after a fence indented by four spaces, which is none', `    ~~~md\n${text}`],
    ['after a closing fence with spaces and tabs', `~~~\n~~~ \t\n${text}`],
    ['after a byte-order mark', `\ufeff${text}`],
    ['with lone CR line ends', text.replaceAll('\n', '\r')],
  ];
  for (const [what, body] of around) it(`reads a block ${what}`, () => assert.deepEqual(read(body), { kind: 'block', block }));

  // GitHub shows none of these blocks (all but the last few), whatever seems to end the HTML before them.
  const hidden: [what: string, before: string, after: string][] = [
    ['in a comment', '<!--', '-->'],
    ['in a comment that never ends', '<!--', ''],
    ['in a comment that starts after text', 'Hi <!-- there', '-->'],
    ['in a comment in a list', '- <!--', '-->'],
    ['in a comment that starts where another ends', '<!-- a\n--> <!--', '-->'],
    ['in a comment that starts where pre ends', '<pre>\n</pre><!--', '-->'],
    ['in a comment inside a paragraph, after an empty line', '<p>\n<!--\n', '-->'],
    ['in an open attribute', "<p title='\n", "\n'>"],
    ['in an open attribute in a list', "- <p title='\n", "\n'>"],
    ['in an open attribute in a quote', "> <p title='\n", "\n'>"],
    ['in an open attribute with a comment in it', "<p title='<!--\n-->", "'>"],
    ['in an open attribute of an indented tag', "   <p title='\n", "\n'>"],
    ['after a fence in a list that HTML ends', "- a\n\n  ~~~\n<p title='\n  ~~~", "'>"],
    ['after a fence that the end of a comment ends', '<!--\n```md\n-->\n', ''],
    ['after an open fence that a closing tag follows', '<details>\n\n```diff\n\n</details>\n', ''],
    ['in a script', '<script>\n', '</script>'],
    ['in upper case', '<TEXTAREA>\n', '</TEXTAREA>'],
    ['in a processing instruction', '<?x\n', '?>'],
    ['in a declaration', '<!X\n', '>'],
    // Shown, and refused all the same: nobody has to tell the two apart.
    ['after a whole comment', '<!-- a -->\n', ''],
    ['after a closing tag', '</details>\n', ''],
    ['after an autolink', '<https://a.b>\n', ''],
  ];
  for (const [what, before, after] of hidden) {
    it(`refuses a block ${what}`, () => {
      const result = read(`${before}\n${text}\n${after}`);
      assert.ok(result.kind === 'unreadable', result.kind);
      assert.match(result.reason, /there is HTML, or .* before it/);
    });
  }

  for (const [before, after] of [
    ['1 < 2 <- <3 < b', ''],
    ['> a quote\n\n- **a** list', ''],
    ['', '<details>\n\n</details> <!-- a -->'],
  ]) {
    it(`reads a block between ${JSON.stringify([before, after])}`, () => {
      assert.deepEqual(read(`${before}\n${text}\n${after}`), { kind: 'block', block });
    });
  }

  it('stays linear on hostile text', () => {
    const size = 2 ** 19;
    const fill = (piece: string): string => piece.repeat(size / piece.length);
    // Eight times the longest comment GitHub takes. These take some 10 ms each; what looks at a line again
    // for each of its pieces takes many seconds.
    for (const body of [...['<!--', '<', '`', '~~~ ', '```\n', '\r', ' ', '\\u0060', '<p '].map(fill), `${fill('<!--')}${fill('x')}-->`]) {
      const start = performance.now();
      assert.notEqual(read(`${body}\nstorydiff-review: 1`).kind, 'block');
      const took = performance.now() - start;
      assert.ok(took < 2000, `${JSON.stringify(body.slice(0, 8))}: ${took} ms`);
    }
  });

  const line = (at: number): RegExp => new RegExp(`^line ${at} of the block`);
  const [, first, sha, stories, story, hash, verdict] = text.split('\n');
  assert.ok(first && story && verdict);
  const unreadable: [what: string, body: string, reason: RegExp][] = [
    ['two blocks', `${text}\n${text}`, /more than one/],
    ['a block and a loose one', `${text}\n${first}`, /more than one/],
    ['no fence', text.replaceAll('```yaml', '').replaceAll('```', ''), /not in a .* fence at the start of a line: paste/],
    ['a fence in a list item', `- ${text.replaceAll('\n', '\n  ')}`, /at the start of a line: paste/],
    ['an invisible character before the fence', `\u200b${text}`, /at the start of a line: paste/],
    ['a block after a list with a fence', `- ~~~md\n  x\n  ~~~\n\n${text}`, /an earlier fence/],
    ['a block in a fence after a byte-order mark', `\ufeff~~~\n${text}\n~~~`, /an earlier fence/],
    ['a block after a list whose fence ends with it', `- a\n\n  ~~~\n~~~\n${text}\n~~~`, /an earlier fence/],
    ['the same with backticks', `- a\n\n  \`\`\`\`\n\`\`\`\`\n${text}\n\`\`\`\``, /an earlier fence/],
    ['a block after a closed fence in a list', `- a\n\n   ~~~js\n   x\n   ~~~\n\n${text}`, /an earlier fence/],
    ['a block after a list with an open fence', `* x\n  ~~~md\n\n${text}`, /an earlier fence/],
    ['a block in an open fence after an indented one', `* x\n  ~~~\n  ~~~\n~~~md\n${text}`, /an earlier fence/],
    ['a block after a list with a fence and another fence', `* x\n  ~~~\n  ~~~\n~~~\n~~~\n${text}`, /an earlier fence/],
    ['a block in an open fence', `~~~\n${text}`, /an earlier fence/],
    ['a fence without a language', text.replace('```yaml', '```'), /does not start/],
    ['a yml fence', text.replace('```yaml', '```yml'), /does not start/],
    ['a YAML fence', text.replace('```yaml', '```YAML'), /does not start/],
    ['spaces around the first words', text.replace(first, ' storydiff-review : 1'), line(1)],
    ['an indented fence', text.replace('```yaml', ' ```yaml'), /does not start/],
    ['a longer fence', text.replace('```yaml', '````yaml').replace(/```$/, '````'), /does not start/],
    ['an open fence', text.slice(0, -4), /not closed/],
    ['a version of two digits', text.replace(first, 'storydiff-review: 12'), line(1)],
    ['another version', text.replace(first, 'storydiff-review: 2'), line(1)],
    ['a line before the first', text.replace(first, `# mine\n${first}`), line(1)],
    ['a short commit', text.replace(commit, '0123456'), line(2)],
    ['a commit of 41 digits', text.replace(commit, `${commit}0`), line(2)],
    ['a commit of 63 digits', text.replace(commit, 'a'.repeat(63)), line(2)],
    ['a commit of 65 digits', text.replace(commit, 'a'.repeat(65)), line(2)],
    ['an upper-case commit', text.replace(commit, commit.toUpperCase()), line(2)],
    ['no commit', text.replace(`${sha}\n`, ''), line(2)],
    ['no stories line', text.replace(`${stories}\n`, ''), line(3)],
    ['no entries', `\`\`\`yaml\n${first}\n${sha}\n${stories}\n\`\`\``, line(4)],
    ['an empty story', text.replace(entry.story, ''), line(4)],
    ['a bare value', text.replace(story, story.replaceAll('"', '')), line(4)],
    ['a single-quoted value', text.replace(story, story.replaceAll('"', "'")), line(4)],
    ['a value that is no string', text.replace(story, '  - story: 1'), line(4)],
    ['other indentation', text.replace(story, story.trim()), line(4)],
    ['a look that is no hash', text.replace(`"${look}"`, '"blue"'), line(5)],
    ['keys in another order', text.replace(`${hash}\n${verdict}`, `${verdict}\n${hash}`), line(5)],
    ['another verdict', text.replace('"approved"', '"Approved"'), line(6)],
    ['a property of every object as verdict', text.replace('"approved"', '"toString"'), line(6)],
    ['no verdict', text.replace(`${verdict}\n`, ''), line(6)],
    ['another key', text.replace(verdict, `${verdict}\n    by: "me"`), line(7)],
    ['a key twice', text.replace(verdict, `${verdict}\n${verdict}`), line(7)],
    ['an empty line', text.replace(verdict, `${verdict}\n`), line(7)],
    ['a space after a value', text.replace(verdict, `${verdict} `), line(6)],
    ['a comment after a value', text.replace(verdict, `${verdict} # yes`), line(6)],
    ['an escape write does not use', text.replace('"approved"', '"\\u0061pproved"'), line(6)],
    ['a message with bare backticks', write(withMessage('x')).replace('"x"', '"a```"'), line(7)],
    ['a message with a bare quote', write(withMessage('x')).replace('"x"', '"a "b" c"'), /line 7 of the block is not the entry's message/],
  ];
  for (const [what, body, reason] of unreadable) {
    it(`refuses ${what}`, () => {
      const result = read(body);
      assert.ok(result.kind === 'unreadable', result.kind);
      assert.match(result.reason, reason);
    });
  }
});
