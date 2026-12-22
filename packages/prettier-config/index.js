// The one Prettier configuration of the repository. The root package.json points at it with
// `"prettier": "@storydiff/prettier-config"`; see README.md for why each option is what it is.
import { fileURLToPath } from 'node:url';

/**
 * A plugin by absolute path, resolved from this package: with pnpm's isolated node_modules only
 * this package can import its plugins by name.
 * @param {string} name
 */
const plugin = (name) => fileURLToPath(import.meta.resolve(name));

const astro = plugin('prettier-plugin-astro');

/** @type {import('prettier').Config} */
const config = {
  printWidth: 140,
  singleQuote: true,
  trailingComma: 'all',
  plugins: [astro],
  overrides: [
    // The stylesheets quote strings ("tailwindcss", content: "…") with double quotes.
    { files: '*.css', options: { singleQuote: false } },
    // The report viewer's Tailwind classes, in Tailwind's order (in className and in cn()/cva()).
    // The plugin reads the viewer's own theme; it is not used for the website, whose .astro
    // classes it does not sort.
    {
      files: 'packages/viewer/src/**/*.{ts,tsx}',
      options: {
        plugins: [astro, plugin('prettier-plugin-tailwindcss')],
        tailwindStylesheet: fileURLToPath(new URL('../viewer/src/app/styles.css', import.meta.url)),
        tailwindFunctions: ['cn', 'cva'],
      },
    },
  ],
};

export default config;
