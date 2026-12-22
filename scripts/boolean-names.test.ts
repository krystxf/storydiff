// The lint rule of boolean-names.ts, run by oxlint's own rule tester.

import { describe, it } from 'node:test';

import { RuleTester } from 'oxlint/plugins-dev';

import plugin from './boolean-names.ts';

RuleTester.describe = (name, run) => void describe(name, run);
RuleTester.it = (name, run) => void it(name, run);

/** Code in which the rule reports these names, in this order. */
const reports = (code: string, ...names: string[]) => ({
  code,
  errors: names.map((name) => ({ message: new RegExp(`\`${name}\``) })),
});

new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' }, sourceType: 'module' } }).run(
  'boolean-names',
  plugin.rules['boolean-names'],
  {
    invalid: [
      // By annotation.
      reports('let open: boolean;', 'open'),
      reports('let open: boolean | undefined;', 'open'),
      reports('let open: null | boolean;', 'open'),
      reports('function f(open: boolean, shut?: boolean) {}', 'open', 'shut'),
      reports('const f = (open: boolean) => {};', 'open'),
      reports('const f = function (open: boolean) {};', 'open'),
      reports('class A { m(open: boolean) {} }', 'open'),
      reports('abstract class A { abstract m(open: boolean): void }', 'open'),
      reports('declare function f(open: boolean): void;', 'open'),
      // By value.
      reports('let open = true, shut = false;', 'open', 'shut'),
      reports('function f(open = false) {}', 'open'),
      reports('const open = !x;', 'open'),
      ...['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof'].map((op) => reports(`const open = a ${op} b;`, 'open')),
      ...['&&', '||', '??'].map((op) => reports(`const open = !a ${op} (b === c);`, 'open')),
      // Not a prefix: the bare word, a longer word, another case.
      reports('const is = true, island = true, IsOpen = true, OPEN = true, ISLAND = true;', 'is', 'island', 'IsOpen', 'OPEN', 'ISLAND'),
      reports('const _open = true;', '_open'),
    ],
    valid: [
      ...['is', 'has', 'can', 'will', 'should', 'did', 'was', 'are', 'does', 'needs'].map((prefix) => `const ${prefix}Open = true;`),
      'const _isOpen = true, is2x = true, IS_CI = true, HAS_TOKEN = true, _IS_CI = true;',
      'function f(isOpen: boolean, hasMore = false) {}',
      // Destructured names keep the names of the data.
      'const { open = false, a: { shut = true } } = data;',
      'const [open = false] = data;',
      'function f({ open = false }: { open?: boolean }, [shut = true] = []) {}',
      // Only variables and parameters.
      'interface A { open: boolean; m(open: boolean): void }',
      'type F = (open: boolean) => void;',
      'const a = { open: true };',
      'class A { open = true; constructor(private shut: boolean) {} }',
      'function open(): boolean { return true; }',
      // Not plainly a boolean.
      'const open = isOpen(), shut = door.shut, copy = isShut;',
      'const name = a && b, first = !a || b, second = a ?? false;',
      'const count = a + b, minus = -a, text = "true";',
      'const open: Setting = true;',
      'let open: boolean | string;',
      'let open;',
    ],
  },
);
