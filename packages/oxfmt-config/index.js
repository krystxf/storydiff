// The formatting options of the whole repository. The root oxfmt.config.ts imports them; see
// README.md for why each option is what it is. Paths and globs here count from the repository root,
// because oxfmt reads them relative to the configuration file it found (oxfmt.config.ts).

/** @type {import('oxfmt').OxfmtConfig} */
const config = {
  printWidth: 140,
  singleQuote: true,
  trailingComma: 'all',
  // The package.json files keep the order they were written in.
  sortPackageJson: false,
  overrides: [
    // The stylesheets quote strings ("tailwindcss", content: "…") with double quotes.
    { files: ['*.css'], options: { singleQuote: false } },
    // Code samples in the docs stay as written: they are for people to read and copy (aligned
    // comments, the quotes the tool's own docs use), and the website renders them as they are.
    { files: ['*.md'], options: { embeddedLanguageFormatting: 'off' } },
    // The Tailwind classes of the report viewer and the shared components, in Tailwind's order (in className and in cn()/cva()),
    // read from the viewer's own theme. Not for the website: its .astro classes are not sorted.
    {
      files: ['packages/viewer/src/**/*.{ts,tsx}', 'packages/ui/react/**/*.{ts,tsx}'],
      options: {
        sortTailwindcss: { stylesheet: './packages/viewer/src/app/styles.css', functions: ['cn', 'cva'] },
      },
    },
  ],
};

export default config;
