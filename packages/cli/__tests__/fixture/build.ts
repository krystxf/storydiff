/* oxlint-disable typescript/no-unsafe-type-assertion */
// A stand-in for `storybook build`: writes the two files storydiff reads from a static
// Storybook (index.json and iframe.html) for the components listed in ./stories.json.
//
// Each story is a solid box, so screenshots are identical on every OS and the expected
// pixel counts in the tests are exact:
//   { id, title, name, importPath?, width, height, color, darkColor?, page?, darkPage?, dot?, overflow?, a11y?, broken?, portal?, portalClips?, liveRegion?, throws?, noPreview?, polls?, events?, loads?, image?, freezes?, saves?, drifts?, plays?, extendsDate?, timers?, setsCookie?, text?, html?, child?, around?, after?, grows?, adopts?, padded?, above? }
// `page` (and `darkPage`) is the background of the page itself, behind the box; the report adopts it for the canvas.
// `dot` adds a dot×dot px mark in the corner (a change too small to report).
// `a11y` adds an invisible element with a known accessibility violation (it does not move a pixel):
//   'img' is an <img> without alt text (axe rule image-alt), 'button' a button with no name (button-name).
// `overflow` adds a child that sticks out below the box by that many px (the screenshot reaches down to its end).
// `child` (CSS) adds an element with that style to the box, inside another one with the style `around` when that is given.
// `after` (CSS) is the style of an ::after of that child, or of the portal's box.
// `portal` (a color) adds an 80×40px box of that color to the body, outside the story root and below it, at
// 300,60 and position:fixed: where a dialog or a popover portalled to the body is.
// `portalClips` makes the container of that box 1×1px and overflow:hidden, and the box itself 'fixed', or 'absolute'
// in a container that is not positioned: neither is cut off.
// `liveRegion` adds a 1×1px screen-reader live region to the body, below the root, with a message in it.
// `broken` makes the page forbid inline styles (a CSP), so that taking its screenshot fails at once, as a
// story that never settles would after its timeout.
// `throws` (a message) shows Storybook's error screen instead of the box: the first line of the message, and below it the
// other lines, or else the stack, with files that have another name in each build. "{origin}" is the server's address.
// `noPreview` shows Storybook's screen for a story that it cannot find.
// `polls` fetches a file every 200 ms, so that the network is never quiet.
// `loads` (addresses) fetches them one after the other, and turns the box green when it has them all.
// `image` (an address) shows that image, 20×20px, in the corner of the box.
// `freezes` (ms) runs an endless loop that long after the box is there; with 0 before the page has loaded.
// `saves` keeps something in each storage of the browser, and turns the box green when there was something before.
// `drifts` gives the box a random width, and turns it green when the year or the time zone is not the one that captures are taken in.
// `plays` (ms) has Storybook say for that long that the story's play function is running.
// `extendsDate` turns the box green when a class that extends Date, or the constructor of a date, is not as in any page.
// `timers` turns it green when the browser's timers and performance entries are not its own, or the clock stands still.
// `setsCookie` turns it green when a cookie that expires in a week is not kept.
// `events` (an address) listens to a stream of events, which never ends.
// `grows` adds a custom element that writes its own content when it is made, and gets one more child after that:
// a copy of it is made anew, without that child.
// `adopts` adds a canvas with a drawing and a text field with a value that the document of an iframe made.
// `padded` gives the body a padding of 16px, as Storybook's own layout does.
// `above` (a color) adds a box of that color to the body, 30px high, above the story root.
// `text` is written in the box, in the system's font: the one thing here that no two systems draw the same.
// `html` is added to the box as it is.
//
// Like a real build, the page also loads files of its own, each by an absolute URL (/...) and by a relative
// one: a stylesheet that sets a custom property, and a font (./font.woff2, next to this file). None of them
// changes a pixel; the tests check that they load wherever the build is served.

import fs from 'node:fs';

import type { FixtureStory } from '../helpers.ts'; // a type only: this file still runs when copied on its own

const stories = JSON.parse(fs.readFileSync('stories.json', 'utf8')) as FixtureStory[];
const out = process.argv[2] ?? 'storybook-static';
fs.mkdirSync(out, { recursive: true });

const entries = Object.fromEntries(
  stories.map((s) => [s.id, { type: 'story', id: s.id, title: s.title, name: s.name, importPath: s.importPath }]),
);
entries['docs--page'] = { type: 'docs', id: 'docs--page', title: 'Docs', name: 'Page', importPath: './Page.mdx' }; // never captured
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
<div class="sb-errordisplay sb-wrapper" hidden><h1 id="error-message"></h1><pre id="error-stack"></pre></div>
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
if (story.child) {
  const child = document.createElement('div');
  child.style.cssText = story.child;
  const around = document.createElement('div');
  around.style.cssText = story.around || '';
  around.append(child);
  if (story.after) child.className = 'with-after';
  box.append(around);
}
if (story.text) {
  box.style.font = '14px sans-serif';
  box.append(story.text);
}
if (story.html) box.insertAdjacentHTML('beforeend', story.html);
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
  if (story.after) dialog.className = 'with-after';
  if (story.portalClips) layer.style.cssText = 'top:0;width:1px;height:1px;overflow:hidden';
  if (story.portalClips === 'fixed') layer.style.position = 'absolute';
  if (story.portalClips === 'absolute') dialog.style.position = 'absolute';
  layer.append(dialog);
  document.body.append(layer);
}
if (story.padded) document.body.style.padding = '16px';
if (story.above) document.body.insertAdjacentHTML('afterbegin', '<div style="height:30px;background:' + story.above + '"></div>');
if (story.liveRegion) {
  const region = document.createElement('div');
  region.setAttribute('aria-live', 'polite');
  region.style.cssText = 'position:absolute;top:90px;width:1px;height:1px;overflow:hidden;white-space:nowrap';
  region.innerHTML = '<p style="margin:0">Saved to your drafts</p>';
  document.body.append(region);
}
if (story.after) {
  const sheet = document.createElement('style');
  sheet.textContent = '.with-after::after{' + story.after + '}';
  document.head.append(sheet);
}
if (story.page) document.body.style.background = dark ? story.darkPage || story.page : story.page;
if (story.polls) setInterval(() => fetch('/index.json'), 200);
if (story.events) new EventSource(story.events);
if (story.image) {
  const image = new Image(20, 20);
  image.src = story.image;
  box.append(image);
}
if (story.loads) {
  // One after the other, as data that asks for more data.
  (async () => {
    for (const url of story.loads) await fetch(url);
    box.style.background = '#00ff00';
  })();
}
if (story.saves) {
  (async () => {
    const saved = [localStorage.length, sessionStorage.length, document.cookie.length, (await indexedDB.databases()).length, (await caches.keys()).length];
    if (saved.some(Boolean)) box.style.background = '#00ff00';
    localStorage.saved = sessionStorage.saved = document.cookie = 'saved=1';
    indexedDB.open('saved');
    await caches.open('saved');
  })();
}
if (story.drifts) {
  box.style.width = 100 + Math.random() * 200 + 'px';
  if (new Date().getFullYear() !== 2030 || new Date().getTimezoneOffset() !== 0) box.style.background = '#00ff00';
}
if (story.extendsDate) {
  class Day extends Date { label() { return 'day ' + this.getDate(); } }
  const isDay = new Day(2020, 0, 5).label() === 'day 5';
  if (!isDay || new Date().constructor !== Date) box.style.background = '#00ff00';
}
if (story.timers) {
  box.style.background = '#00ff00';
  clearTimeout(requestAnimationFrame(() => {}));
  const start = Date.now();
  if (performance.getEntriesByType('navigation')[0].type === 'navigate')
    setTimeout(() => { if (Date.now() - start >= 90) box.style.background = story.color; }, 100);
}
if (story.setsCookie) {
  document.cookie = 'consent=yes; expires=' + new Date(Date.now() + 7 * 24 * 3600 * 1000).toUTCString();
  if (!document.cookie.includes('consent=yes')) box.style.background = '#00ff00';
}
if (story.plays) {
  const currentRender = { phase: 'playing' };
  window.__STORYBOOK_PREVIEW__ = { currentRender };
  setTimeout(() => (currentRender.phase = 'finished'), story.plays);
}
if (story.noPreview) document.body.classList.add('sb-show-nopreview');
if (story.throws) {
  document.body.classList.add('sb-show-errordisplay');
  const [first, ...others] = story.throws.replace('{origin}', location.origin).split('\\n');
  const stack = 'Error: ' + first + '\\n    at render (' + location.origin + '/assets/iframe-' + crypto.randomUUID() + '.js:1:2)';
  document.getElementById('error-message').textContent = first;
  document.getElementById('error-stack').textContent = others.join('\\n') || stack;
  document.querySelector('.sb-errordisplay').hidden = false;
} else document.getElementById('storybook-root').append(box);
if (story.grows) {
  customElements.define('x-grows', class extends HTMLElement { constructor() { super(); this.innerHTML = '<i></i>'; } });
  box.innerHTML = '<x-grows></x-grows>';
  box.firstChild.append(document.createElement('b'));
}
if (story.adopts) {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const canvas = frame.contentDocument.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, 10, 10);
  const input = frame.contentDocument.createElement('input');
  input.value = 'typed';
  box.append(canvas, input);
  frame.remove();
}
const freeze = () => { for (;;); };
if (story.freezes) setTimeout(freeze, story.freezes);
else if (story.freezes === 0) freeze();
</script>
</body>
`,
);
console.log(`built ${stories.length} stories -> ${out}`);
