/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the tests of the HTML report in a browser share: the report of the fixture Storybook, copies
// of it with other data, and a desktop browser that has it open. The report's data is checked in
// scripts.test.ts. Not a test file itself.

import fs from 'node:fs';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';

import type { ReportData } from '../src/report-data.ts';
import { PR_ENV, captureAndDiff, ok, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-viewer-');
export const work = path.join(tmp, 'pipeline');
export const out = path.join(work, 'out');
export const file = path.join(out, 'storydiff-report.html');

export function makeReport(): void {
  captureAndDiff(work, out);
  ok(script('html-report.ts', ['--report', path.join(out, 'report.json')], work, PR_ENV));
}

/** A copy of the report, next to it, with its data changed by `edit`. */
export const variant = (name: string, edit: (data: ReportData) => void): string => {
  const html = fs.readFileSync(file, 'utf8');
  const start = html.indexOf('>', html.indexOf('id="report-data"')) + 1;
  const end = html.indexOf('</script>', start);
  const data: unknown = JSON.parse(html.slice(start, end));
  edit(data as ReportData);
  const copy = path.join(out, `${name}.html`);
  fs.writeFileSync(copy, html.slice(0, start) + JSON.stringify(data).replace(/</g, '\\u003c') + html.slice(end));
  return copy;
};

/** A desktop browser with the report open in one page, and the errors that this page logs. */
export function reportPage() {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const text = (selector: string): Promise<string> => page.locator(selector).innerText();
  const pressed = (selector: string): Promise<string | null> => page.locator(selector).getAttribute('aria-pressed');
  // The tally and the compare modes are radio groups: one choice at a time.
  const checked = (selector: string): Promise<string | null> => page.locator(selector).getAttribute('aria-checked');

  /** Loads the report anew, at the story and mode of `hash`. */
  const openReport = async (hash = ''): Promise<void> => {
    await page.goto('about:blank'); // the page writes its link late: it could write the last story over this one
    await page.goto(`file://${file}${hash}`);
  };

  /** Opens a browser with the report, at the story and mode of `hash`. */
  async function setUp(hash = ''): Promise<{ browser: Browser; page: Page }> {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openReport(hash);
    return { browser, page };
  }
  const tearDown = (): Promise<void> => browser.close();

  return { errors, text, pressed, checked, openReport, setUp, tearDown };
}
