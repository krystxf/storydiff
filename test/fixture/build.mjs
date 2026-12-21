// A stand-in for `storybook build`: writes the two files storydiff reads from a static
// Storybook (index.json and iframe.html) for the components listed in ./stories.json.
//
// Each story is a solid box, so screenshots are identical on every OS and the expected
// pixel counts in the tests are exact:
//   { id, title, name, width, height, color, darkColor?, dot?, overflow? }
// `dot` adds a dot×dot px mark in the corner (a change too small to report).
// `overflow` adds a child that sticks out below the box by that many px (outside the screenshot).
import fs from 'node:fs';

const stories = JSON.parse(fs.readFileSync('stories.json', 'utf8'));
const out = process.argv[2] ?? 'storybook-static';
fs.mkdirSync(out, { recursive: true });

const entries = Object.fromEntries(
  stories.map((s) => [s.id, { type: 'story', id: s.id, title: s.title, name: s.name }]),
);
entries['docs--page'] = { type: 'docs', id: 'docs--page', title: 'Docs', name: 'Page' }; // never captured
fs.writeFileSync(`${out}/index.json`, JSON.stringify({ v: 5, entries }));

fs.writeFileSync(
  `${out}/iframe.html`,
  `<!doctype html>
<body style="margin:0">
<div id="storybook-root"></div>
<script>
const stories = ${JSON.stringify(stories)};
const query = new URLSearchParams(location.search);
const story = stories.find((s) => s.id === query.get('id'));
const dark = (query.get('globals') || '').includes('theme:dark');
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
document.getElementById('storybook-root').append(box);
</script>
</body>
`,
);
console.log(`built ${stories.length} stories -> ${out}`);
