// @ts-check
// F-166-T19: tests that evaluate a slice of the old dashboard's scripts get its date helpers, `nervWhen` and
// `nervWhenHtml`, as globals: the two lines of web/public/dashboard/dashboard.js over the shared formatter
// (src/dates.ts), as the page loads them from dates.js.
import { readFileSync } from 'node:fs';
import { formatDate } from '../../src/dates.ts';

const source = readFileSync('web/public/dashboard/dashboard.js', 'utf8');
const start = source.indexOf('function nervWhen(');
const end = source.indexOf('function hhmm(', start);
const esc = (/** @type {unknown} */ s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll("'", '&#39;');
const helpers = new Function('window', 'esc', source.slice(start, end) + ';return { nervWhen, nervWhenHtml };')(
  { nervDates: { formatDate } },
  esc,
);
Object.assign(globalThis, helpers);
/** The old dashboard's date helpers, for tests that call them themselves. */
export const { nervWhen, nervWhenHtml } = /** @type {{ nervWhen: (t: string | number) => string; nervWhenHtml: (t: string | number) => string }} */ (helpers);
