// A stand-in for `storybook build`: writes the two files storydiff reads from a static
// Storybook (index.json and iframe.html) for the components listed in ./stories.json.
//
// Each story is a solid box, so screenshots are identical on every OS and the expected
// pixel counts in the tests are exact:
//   { id, title, name, width, height, color, darkColor?, page?, darkPage?, dot?, overflow?, a11y?, broken?, portal?, portalClips?, liveRegion? }
// `page` (and `darkPage`) is the background of the page itself, behind the box; the report adopts it for the canvas.
// `dot` adds a dot×dot px mark in the corner (a change too small to report).
// `a11y` adds an invisible element with a known accessibility violation (it does not move a pixel):
//   'img' is an <img> without alt text (axe rule image-alt), 'button' a button with no name (button-name).
// `overflow` adds a child that sticks out below the box by that many px (outside the screenshot).
// `portal` (a color) adds an 80×40px box of that color to the body, outside the story root and below it, at
// 300,60 and position:fixed: where a dialog or a popover portalled to the body is.
// `portalClips` makes the container of that box 1×1px and overflow:hidden, and the box itself 'fixed', or 'absolute'
// in a container that is not positioned: neither is cut off.
// `liveRegion` adds a 1×1px screen-reader live region to the body, below the root, with a message in it.
// `broken` makes the page forbid inline styles (a CSP), so that taking its screenshot fails at once, as a
// story that never settles would after its timeout.
//
// Like a real build, the page also loads files of its own, each by an absolute URL (/...) and by a relative
// one: a stylesheet that sets a custom property, and a font (./font.woff2, next to this file). None of them
// changes a pixel; the tests check that they load wherever the build is served.

import fs from 'node:fs';

import type { FixtureStory } from '../helpers.ts'; // a type only: this file still runs when copied on its own

const stories = JSON.parse(fs.readFileSync('stories.json', 'utf8')) as FixtureStory[];
const out = process.argv[2] ?? 'storybook-static';
fs.mkdirSync(out, { recursive: true });

const entries = Object.fromEntries(stories.map((s) => [s.id, { type: 'story', id: s.id, title: s.title, name: s.name }]));
entries['docs--page'] = { type: 'docs', id: 'docs--page', title: 'Docs', name: 'Page' }; // never captured
fs.writeFileSync(`${out}/index.json`, JSON.stringify({ v: 5, entries }));
fs.mkdirSync(`${out}/fonts`, { recursive: true });
fs.copyFileSync(new URL('./font.woff2', import.meta.url), `${out}/fonts/fixture.woff2`);
fs.mkdirSync(`${out}/styles`, { recursive: true });
fs.writeFileSync(`${out}/styles/absolute.css`, ':root { --fixture-absolute-sheet: loaded; }\n');
fs.writeFileSync(`${out}/styles/relative.css`, ':root { --fixture-relative-sheet: loaded; }\n');

fs.writeFileSync(
  `${out}/iframe.html`,
  `<!doctype html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/styles/absolute.css">
<link rel="stylesheet" href="styles/relative.css">
<style>
@font-face { font-family: "Fixture Absolute"; src: url(/fonts/fixture.woff2) format("woff2"); }
@font-face { font-family: "Fixture Relative"; src: url(./fonts/fixture.woff2) format("woff2"); }
</style>
</head>
<body style="margin:0">
<div id="storybook-root"></div>
<script>
const stories = ${JSON.stringify(stories)};
const query = new URLSearchParams(location.search);
const story = stories.find((s) => s.id === query.get('id'));
const dark = (query.get('globals') || '').includes('theme:dark');
if (story.broken) {
  const csp = document.createElement('meta');
  csp.httpEquiv = 'Content-Security-Policy';
  csp.content = "style-src 'none'";
  document.head.append(csp);
}
const box = document.createElement('div');
box.style.cssText = 'position:relative;width:' + story.width + 'px;height:' + story.height + 'px;background:' + (dark ? story.darkColor || story.color : story.color);
if (story.overflow) {
  // A child that sticks out below the box: content larger than the story root's own box.
  const out = document.createElement('div');
  out.style.cssText = 'position:absolute;left:0;top:' + story.height + 'px;width:50px;height:' + story.overflow + 'px;background:#000';
  box.append(out);
}
if (story.dot) {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:absolute;left:0;top:0;width:' + story.dot + 'px;height:' + story.dot + 'px;background:#000';
  box.append(dot);
}
if (story.a11y) {
  // Transparent and 1px, in the corner: the pixels stay those of the solid box, and axe still sees it
  // (it skips display:none, visibility:hidden and aria-hidden, but not opacity).
  const bad = story.a11y === 'img' ? document.createElement('img') : document.createElement('button');
  bad.id = 'a11y-' + story.a11y;
  bad.style.cssText = 'position:absolute;right:0;bottom:0;width:1px;height:1px;opacity:0;padding:0;border:0;margin:0';
  if (story.a11y === 'img') bad.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  box.append(bad);
}
// Stories are live in the CLI's review: a click counts itself on the box (no pixel changes).
box.addEventListener('click', () => { box.dataset.clicked = String(Number(box.dataset.clicked || 0) + 1); });
if (story.portal) {
  const layer = document.createElement('div'); // a portal's container: no size of its own
  const dialog = document.createElement('div');
  dialog.style.cssText = 'position:fixed;left:300px;top:60px;width:80px;height:40px;background:' + story.portal;
  if (story.portalClips) layer.style.cssText = 'top:0;width:1px;height:1px;overflow:hidden';
  if (story.portalClips === 'fixed') layer.style.position = 'absolute';
  if (story.portalClips === 'absolute') dialog.style.position = 'absolute';
  layer.append(dialog);
  document.body.append(layer);
}
if (story.liveRegion) {
  const region = document.createElement('div');
  region.setAttribute('aria-live', 'polite');
  region.style.cssText = 'position:absolute;top:90px;width:1px;height:1px;overflow:hidden;white-space:nowrap';
  region.innerHTML = '<p style="margin:0">Saved to your drafts</p>';
  document.body.append(region);
}
if (story.page) document.body.style.background = dark ? story.darkPage || story.page : story.page;
document.getElementById('storybook-root').append(box);
</script>
</body>
`,
);
console.log(`built ${stories.length} stories -> ${out}`);
