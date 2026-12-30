// CODEOWNERS by GitHub's rules. The first table is the example file of GitHub's documentation, with
// what its comments promise.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseCodeowners } from '../src/codeowners.ts';

/** The owners as one line: users, then teams, then emails. */
function ownersIn(text: string, path: string): string {
  const { users, teams, emails } = parseCodeowners(text).ownersOf(path).owners;
  return [...users.map((user) => `@${user}`), ...teams.map((team) => `team:${team}`), ...emails.map((email) => `mail:${email}`)].join(' ');
}

const DOCUMENTED = `# This is a comment.
*       @global-owner1 @global-owner2

*.js    @js-owner #This is an inline comment.
*.go docs@example.com
*.txt @octo-org/octocats
/build/logs/ @doctocat
docs/* docs@example.com
apps/ @octocat
/docs/ @doctocat
/scripts/ @doctocat @octocat
**/logs @octocat
`;

describe('the documented example', () => {
  const table: [path: string, owners: string][] = [
    ['README.md', '@global-owner1 @global-owner2'],
    ['src/deep/a.css', '@global-owner1 @global-owner2'],
    ['src/a.js', '@js-owner'],
    ['src/a.JS', '@global-owner1 @global-owner2'],
    ['cmd/main.go', 'mail:docs@example.com'],
    ['notes.txt', 'team:octo-org/octocats'],
    ['apps/a.js', '@octocat'],
    ['src/apps/a.js', '@octocat'],
    ['docs/a.md', '@doctocat'],
    ['docs/deep/a.md', '@doctocat'],
    ['src/docs/a.md', '@global-owner1 @global-owner2'],
    ['scripts/a.sh', '@doctocat @octocat'],
    ['src/scripts/a.sh', '@global-owner1 @global-owner2'],
    ['build/logs/a', '@octocat'],
    ['deeply/nested/logs/a/b', '@octocat'],
  ];
  for (const [path, owners] of table) it(`${path} -> ${owners}`, () => assert.equal(ownersIn(DOCUMENTED, path), owners));

  it('a pattern without owners removes them', () => {
    const text = '/apps/ @octocat\n/apps/github';
    assert.equal(ownersIn(text, 'apps/a'), '@octocat');
    assert.equal(ownersIn(text, 'apps/github/a'), '');
    assert.equal(ownersIn(`${text} @doctocat`, 'apps/github/a'), '@doctocat');
  });
});

describe('patterns', () => {
  const table: [pattern: string, owned: string[], other: string[]][] = [
    ['*', ['a', 'a/b/c'], []],
    ['/*', ['a'], ['a/b']],
    ['docs/*', ['docs/a.md'], ['docs/a/b.md', 'x/docs/a.md', 'docs']],
    ['/a/b/*', ['a/b/c'], ['a/b/c/d', 'a/b', 'x/a/b/c']],
    ['a/*/c/*', ['a/b/c/d'], ['a/b/c/d/e']],
    ['*.ts', ['a.ts', 'a/b.ts', 'a.ts/b'], ['a.tsx', 'ats']],
    ['src/*.ts', ['src/a.ts'], ['src/b/a.ts', 'x/src/a.ts']],
    ['a?c', ['abc', 'x/abc/d'], ['ac', 'a/c', 'abbc']],
    ['?.md', ['a.md'], ['é.md', '.md']],
    ['??.md', ['é.md', 'ab.md'], ['a.md']],
    ['.a/..b/...', ['.a/..b/.../c'], ['a/b/c']],
    ['é*', ['é', 'x/éa/b'], ['e']],
    ['*a*b*', ['ab', 'xaxbx', 'aab/c'], ['ba', 'a/b']],
    ['a/**/b/**/c', ['a/b/c', 'a/x/b/b/y/c/d'], ['a/c/b']],
    ['/build/logs/', ['build/logs/a', 'build/logs/a/b'], ['build/logs', 'x/build/logs/a']],
    ['apps/', ['apps/a', 'x/apps/a/b'], ['apps', 'myapps/a']],
    ['apps', ['apps', 'x/apps/a'], ['apps2']],
    ['src/ui', ['src/ui/a', 'src/ui'], ['x/src/ui/a', 'src/ui2']],
    ['**/logs', ['logs/a', 'a/b/logs/c'], ['mylogs/a']],
    ['a/**/b', ['a/b', 'a/x/b', 'a/x/y/b/c'], ['a/xb', 'x/a/b']],
    ['abc/**', ['abc/a', 'abc/a/b'], ['abc', 'x/abc/a']],
    ['a**c', ['ac', 'abbc'], ['a/c']],
    ['**', ['a', 'a/b'], []],
    ['a+(b).{c}$', ['a+(b).{c}$'], ['aab.c']],
    ['My\\ Docs/', ['My Docs/a'], ['My', 'Docs/a']],
    ['a\\#b', ['a#b'], ['a', 'a\\#b']],
    ['\\#a', ['#a'], ['a']],
    ['\\[id\\]/', ['[id]/a', 'x/[id]/a'], ['i/a']],
    ['app/\\[id\\]/', ['app/[id]/page.tsx'], ['app/i/page.tsx']],
    ['a#b', ['a'], ['a#b']],
    // No negation: without a slash the `!` is dropped and directories do not match, with one it is a character.
    ['!a', ['a', 'x/a'], ['!a', 'a/b']],
    ['!*.md', ['a.md', 'x/a.md'], ['a.md/b']],
    ['!a/', ['!a/b', 'x/!a/b'], ['a/b']],
    ['!a/b', ['!a/b'], ['a/b', 'x/!a/b']],
    ['/!a', ['!a', '!a/b'], ['a']],
  ];
  for (const [pattern, owned, other] of table) {
    it(pattern, () => {
      for (const path of owned) assert.equal(ownersIn(`${pattern} @me`, path), pattern === 'a#b' ? '' : '@me', path);
      // The rule before it still owns what the pattern does not match.
      for (const path of other) assert.equal(ownersIn(`* @before\n${pattern} @me`, path), '@before', path);
    });
  }

  it('a comment can start inside a pattern, which then has no owners', () => {
    assert.equal(ownersIn('* @before\na#b @me', 'a'), '');
  });
});

describe('lines that cannot be read', () => {
  // GitHub skips them, so the line before still names the owners; they are reported for what they may have covered.
  const table: [line: string, covered: string[], other: string[]][] = [
    ['/[ab] @me', ['a', 'x/a'], []],
    ['app/[id]/ @me', ['app/[id]/a', 'app/a/b'], ['src/app/a', 'src/a']],
    ['app/*/[id]/a.ts @me', ['app/x/[id]/a.ts'], ['app/x/[id]/b.ts', 'src/a.ts']],
    ['lib/a*** @me', ['lib/a', 'lib/b/c'], ['a']],
    ['src/\\a @me', ['src/a', 'src/b/c'], ['a']],
    ['src/a\\', ['src/a'], ['a']],
    ['/ @me', ['a', 'a/b'], []],
    ['! @me', ['!'], []],
    ['\\[draft\\]* @me', ['[draft]a'], []],
    ['\\]a\\[ @me', [']a['], []],
    ['src/a\\[1 @me', ['src/a[1'], ['a[1']],
    ['src/a\\]1 @me', ['src/a]1'], ['a]1']],
    ['./src/ @me', ['src/a', 'src/ui/a'], ['a']],
    ['../src/ @me', ['src/a'], ['a']],
    ['. @me', ['a', 'a/b'], []],
    ['//src/ @me', ['src/a'], ['a']],
    ['src//ui/ @me', ['src/ui/a'], ['src/a', 'ui/a']],
    ['src/./ui @me', ['src/ui/a'], ['src/a']],
    ['src/../ui @me', ['src/ui/a'], ['src/a']],
    ['a me', ['a', 'b/a'], ['b']],
    ['a @me nobody', ['a'], ['b']],
    ['a @first.last', ['a'], ['b']],
    ['a @org/team/sub', ['a'], ['b']],
    ['a x@org/team', ['a'], ['b']],
    ['a admin@localhost', ['a'], ['b']],
    ['a @me\u00a0', ['a'], ['b']],
    ['# a\rb @me', ['a', 'b'], []],
  ];
  for (const [line, covered, other] of table) {
    it(JSON.stringify(line), () => {
      const { ownersOf, unreadable } = parseCodeowners(`* @before\n${line}`);
      assert.deepEqual(unreadable, [{ line: 2, text: line }]);
      for (const path of [...covered, ...other]) {
        const found = ownersOf(path);
        assert.deepEqual(found.owners.users, ['before'], path);
        assert.deepEqual(found.unreadable, covered.includes(path) ? unreadable : [], path);
      }
    });
  }

  it('several are given in the order of the file', () => {
    const { ownersOf, unreadable } = parseCodeowners('a me\na me too\n* @before\na one\nb\na two');
    assert.deepEqual(
      unreadable.map(({ line }) => line),
      [1, 2, 4, 6],
    );
    assert.deepEqual(
      ownersOf('a').unreadable.map(({ line }) => line),
      [4, 6],
    );
  });

  it('a readable line after them settles who owns the file', () => {
    assert.deepEqual(parseCodeowners('a me\na').ownersOf('a'), { owners: { users: [], teams: [], emails: [] }, unreadable: [] });
  });

  it('comments and empty lines are none', () => assert.deepEqual(parseCodeowners('# a @me\n\n \t\n  # [b]\n').unreadable, []));
});

it('ignores a byte-order mark', () => assert.equal(ownersIn('\ufeff* @me', 'a'), '@me'));

it('reads CRLF line ends, tabs and indented lines', () => {
  assert.equal(ownersIn('* @a\r\n\t b\t@me\t@org/team.x\r\n', 'b'), '@me team:org/team.x');
});

it('nobody owns a file that no pattern matches', () => {
  assert.equal(ownersIn('', 'a'), '');
  assert.equal(ownersIn('b @me', 'a'), '');
});

// What GitHub's API answers for these: "Invalid owner" for those that cannot be read.
it('an email address is one that GitHub takes, whose ending has 2 to 6 letters', () => {
  const emails = ['me+tag@example.com', 'me-x@Sub-1.EXAMPLE.co.uk', 'me%x@example.com', "o'x@example.com", 'me@example.museum'];
  assert.deepEqual(parseCodeowners(`* ${emails.join(' ')}`).ownersOf('a').owners.emails, emails);
  for (const word of [
    'me@localhost',
    'me@example.c',
    'me@example.c0m',
    'me@example.digital',
    'me@example.com,',
    'me@example.com.',
    'me&x@example.com',
    'mé@example.com',
  ]) {
    assert.equal(parseCodeowners(`* ${word}`).unreadable.length, 1, word);
  }
});

describe('stays fast', () => {
  // Each took seconds to hours as a regular expression; now all are below a few milliseconds.
  const table: [pattern: string, path: string][] = [
    [`${'**/a/'.repeat(12)}b`, `${'a/'.repeat(2000)}c`],
    ['**/src/**/test/**/*.snap', `${'src/test/'.repeat(1000)}a.ts`],
    [`${'*a'.repeat(12)}*b`, 'a'.repeat(4000)],
    [`**/${'*a'.repeat(12)}*b`, `${'a'.repeat(200)}/`.repeat(20) + 'c'],
  ];
  for (const [pattern, path] of table) {
    it(pattern, () => {
      const start = performance.now();
      assert.equal(ownersIn(`${pattern} @me`, path), '');
      const took = performance.now() - start;
      assert.ok(took < 1000, `${took} ms`);
    });
  }

  it('an owner that is almost an email address', () => {
    const start = performance.now();
    assert.equal(parseCodeowners(`* a@${'.'.repeat(32_000)}@`).unreadable.length, 1);
    const took = performance.now() - start;
    assert.ok(took < 1000, `${took} ms`);
  });
});
