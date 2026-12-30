// The old dashboard is plain scripts outside the Angular build; it reads dates through the same formatter as the rest
// of NERV (src/dates.ts), built here into a classic script that sets window.nervDates, and it stays signed in the same
// way (src/browser-half.ts, window.nervSignIn; F-130-T59). Never a second implementation.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

export function buildDashboardDates(source = readFileSync('src/dates.ts', 'utf8')) {
  const code = stripTypeScriptTypes(source).replace(/^export /gm, '');
  return `// Built from src/dates.ts by tools/build-dashboard-dates.mjs; do not edit.\n(() => {\n${code}\nwindow.nervDates = { formatDate };\n})();\n`;
}

export function buildDashboardSignIn(source = readFileSync('src/browser-half.ts', 'utf8')) {
  const code = stripTypeScriptTypes(source).replace(/^export /gm, '');
  return `// Built from src/browser-half.ts by tools/build-dashboard-dates.mjs; do not edit.\n(() => {\n${code}\nwindow.nervSignIn = { browserHalf, keepBrowserHalf, renewBrowser, KEPT_AFTER_MS };\n})();\n`;
}

const out = process.argv[2];
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buildDashboardDates());
  writeFileSync(join(dirname(out), 'sign-in.js'), buildDashboardSignIn());
}
