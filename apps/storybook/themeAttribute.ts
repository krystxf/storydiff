import type { AtRule, Plugin } from 'postcss';

const DARK_SCHEME = /^\(prefers-color-scheme:\s*dark\)$/;

/**
 * The design has no theme switch: its dark tokens follow the reader's system (prefers-color-scheme).
 * Storybook's toolbar needs one, so here, and only here, the same rules hang on an attribute:
 * `@media (prefers-color-scheme: dark) { :root {…} }` becomes `:root[data-theme="dark"] {…}`.
 */
export const themeAttribute = (): Plugin => ({
  postcssPlugin: 'storydiff:theme-attribute',
  AtRule: {
    media: (media: AtRule) => {
      if (!DARK_SCHEME.test(media.params)) return;
      media.walkRules((rule) => {
        rule.selectors = rule.selectors.map((selector) =>
          selector.startsWith(':root') ? selector.replace(':root', ':root[data-theme="dark"]') : `:root[data-theme="dark"] ${selector}`,
        );
      });
      media.replaceWith(media.nodes ?? []);
    },
  },
});
