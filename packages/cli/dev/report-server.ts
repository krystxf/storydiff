// A live preview of the report viewer while working on it.
//
//   npm run report:dev -- --from <a report .html> [--port 5178] [--templates packages/cli/src/report]
//
// It takes the data out of an existing report (any storydiff-report.html: an artifact from a pull
// request, the sample on the site) and serves it with the current src/report/report.html, .css
// and .js. Saving one of those files reloads the page. Nothing is captured or diffed here.
import fs from 'node:fs';
import http, { type ServerResponse } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { reportCss, reportJs } from '../src/ui.ts';

const cli = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(cli, '..', '..');
// Relative paths are taken from where `npm run` was typed (npm runs this from packages/cli).
const cwd = process.env.INIT_CWD ?? process.cwd();
const { values } = parseArgs({
  options: { from: { type: 'string' }, port: { type: 'string', default: '5178' }, templates: { type: 'string', default: path.join(cli, 'src', 'report') } },
});
const from = path.resolve(cwd, values.from ?? path.join(repo, 'apps', 'github-pages', 'public', 'demo', 'index.html'));
const templates = path.resolve(cwd, values.templates);
if (!fs.existsSync(from)) {
  console.error(`No report at ${from}. Pass --from <storydiff-report.html>, or build the sample: npm run demo -w @storydiff/github-pages`);
  process.exit(1);
}

/** The JSON between the tags of <script id="report-data">, exactly as the report embeds it. */
function dataOf(file: string): string {
  const html = fs.readFileSync(file, 'utf8');
  const open = html.indexOf('>', html.indexOf('id="report-data"')) + 1;
  const close = html.indexOf('</script>', open);
  if (open <= 0 || close < 0) throw new Error(`${file} is not a storydiff report`);
  return html.slice(open, close);
}
const data = dataOf(from);

const RELOAD = `<script>new EventSource('/__reload').onmessage = () => location.reload();</script>`;
const asset = (name: string): string => fs.readFileSync(path.join(templates, name), 'utf8');
function page(): string {
  const html = asset('report.html')
    .replace('__TITLE__', () => 'Storydiff report (live preview)')
    .replace('/*__CSS__*/', () => reportCss(asset('report.css')))
    .replace('/*__JS__*/', () => reportJs(asset('report.js')))
    .replace('"__DATA__"', () => data);
  // The page's own closing tag is the last one: the viewer's script mentions "</body>" too.
  const end = html.lastIndexOf('</body>');
  return `${html.slice(0, end)}${RELOAD}${html.slice(end)}`;
}

const listeners = new Set<ServerResponse>();
let timer: NodeJS.Timeout | undefined;
fs.watch(templates, () => {
  clearTimeout(timer); // an editor's save is several events
  timer = setTimeout(() => {
    for (const res of listeners) res.write('data: reload\n\n');
  }, 80);
});

http
  .createServer((req, res) => {
    if (req.url === '/__reload') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 500\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    try {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(page());
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(String(e));
    }
  })
  .listen(Number(values.port), '127.0.0.1', () => {
    console.log(`Report preview: http://localhost:${values.port}/\n  data from  ${from}\n  viewer from ${templates}`);
  });
