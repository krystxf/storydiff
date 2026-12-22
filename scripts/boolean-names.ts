// An oxlint plugin with one rule: a boolean variable or parameter starts with is, has, should, …
//
// It exists because oxlint has no naming rule, and @typescript-eslint/naming-convention needs type
// information, which oxlint does not give to JS plugins. So a boolean is what the syntax says is
// one: a `boolean` annotation or, without an annotation, a value that can only be a boolean.
//
// Destructured names are not checked: they keep the names of outside data (report.json, GitHub's
// API). Nor are properties, members of types and the parameters of function types.

import type { RuleTester } from 'oxlint/plugins-dev';

// oxlint exports the types of a rule only through the class that tests one.
type Rule = Exclude<Parameters<RuleTester['run']>[1], { createOnce: unknown }>;
type Node = Parameters<NonNullable<ReturnType<Rule['create']>[string]>>[0];

const prefixes = ['is', 'has', 'can', 'will', 'should', 'did', 'was', 'are', 'does', 'needs'].join('|');
// isOpen, _isOpen; IS_CI, _IS_CI. The bare word (`is`) says nothing and does not pass.
const goodName = new RegExp(`^_?(?:(?:${prefixes})[A-Z0-9]|(?:${prefixes.toUpperCase()})_[A-Z0-9_]+$)`);

const comparisons = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof']);

/** `boolean`, also with `undefined` or `null`. */
function isBooleanType(type: Node): boolean {
  if (type.type !== 'TSUnionType') return type.type === 'TSBooleanKeyword';
  const rest = type.types.filter((member) => member.type !== 'TSUndefinedKeyword' && member.type !== 'TSNullKeyword');
  return rest.length === 1 && rest[0]?.type === 'TSBooleanKeyword';
}

function isBooleanValue(value: Node): boolean {
  if (value.type === 'Literal') return typeof value.value === 'boolean';
  if (value.type === 'UnaryExpression') return value.operator === '!';
  if (value.type === 'BinaryExpression') return comparisons.has(value.operator);
  return value.type === 'LogicalExpression' && isBooleanValue(value.left) && isBooleanValue(value.right);
}

export default {
  meta: { name: 'storydiff' },
  rules: {
    'boolean-names': {
      create(context) {
        function check(target: Node, value?: Node | null): void {
          if (target.type === 'AssignmentPattern') return check(target.left, target.right);
          if (target.type !== 'Identifier' || goodName.test(target.name)) return;
          const annotation = target.typeAnnotation?.typeAnnotation;
          if (annotation ? isBooleanType(annotation) : value && isBooleanValue(value)) {
            context.report({ node: target, message: `Start the name of the boolean \`${target.name}\` with is, has, should, can, …` });
          }
        }
        function checkParams(node: Node): void {
          if ('params' in node) for (const param of node.params) check(param);
        }
        return {
          VariableDeclarator: (node) => check(node.id, node.init),
          FunctionDeclaration: checkParams,
          FunctionExpression: checkParams,
          ArrowFunctionExpression: checkParams,
          TSDeclareFunction: checkParams,
          TSEmptyBodyFunctionExpression: checkParams,
        };
      },
    },
  },
} satisfies { meta: { name: string }; rules: Record<string, Rule> };
