#!/usr/bin/env node
// F-173-T69: check:fast runs every light check that CI runs, so a change that passes it here is not refused there by
// one of them. Light: the harness's own checks (tools/harness-files.json, `checks.core`: every check:* script of
// core/package-scripts.json), format:check, lint and typecheck; never a test, a build, a browser run or an install.
// Both sides are read as check:rules reads them (ci-commands.mjs): spread out through the scripts they call, and only
// what can stop a change. Setting, .harness.json `checkFast.notHere`: { "<script>": "<why>" }, for a check that needs
// CI's data; an entry that excuses nothing fails.
// `node tools/check-fast.mjs`
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reached, spread } from './ci-commands.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const json = (path) => (existsSync(join(root, path)) ? JSON.parse(readFileSync(join(root, path), 'utf8')) : {});

const { scripts = {} } = json('package.json');
const stamp = json('.harness.json');
const list = json('tools/harness-files.json').checks?.core;
const problems = [];
if (!list) problems.push('tools/harness-files.json has no list of checks: copy it from the harness');
if (!scripts['check:fast'])
  problems.push('package.json has no script check:fast: copy it from core/package-scripts.json');
if (!problems.length) {
  const ci = reached(root, scripts, stamp).names;
  const here = spread('npm run check:fast', scripts).names;
  const missing = [...list, 'format:check', 'lint', 'typecheck'].filter((name) => ci.has(name) && !here.has(name));
  const notHere = stamp.checkFast?.notHere ?? {};
  for (const name of missing)
    if (!(name in notHere))
      problems.push(
        `CI runs ${name} and check:fast does not: add it to check:fast, or, when it needs CI's data, say why in "checkFast.notHere" (.harness.json)`,
      );
    else if (!String(notHere[name] ?? '').trim())
      problems.push(`.harness.json: "checkFast.notHere" does not say why ${name} is not in check:fast`);
  for (const name of Object.keys(notHere))
    if (!missing.includes(name))
      problems.push(`.harness.json: "checkFast.notHere" names ${name}, which needs no excuse: take it out`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('check:fast runs every light check that CI runs.');
