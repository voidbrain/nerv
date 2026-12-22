// B-441-T13: every test in docs/work/known-flakes.json exists and its record is still open; an empty list passes. Runs
// with check:backlog, because the PR that closes a record often touches only records and then runs no test.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url));
const { flakes } = JSON.parse(readFileSync(join(root, 'docs/work/known-flakes.json'), 'utf8'));
const tasks = join(root, 'docs/work/tasks');
const problems = [];
for (const record of new Set(flakes.map((f) => f.record))) {
  const open = readdirSync(tasks)
    .filter((name) => name.startsWith(`${record}-T`) && name.endsWith('.json'))
    .some((name) => !['closed', 'verified'].includes(JSON.parse(readFileSync(join(tasks, name), 'utf8')).status));
  if (open) continue;
  const tests = flakes.filter((f) => f.record === record).map((f) => `"${f.test}"`);
  problems.push(`${record} has no open step: take its entries out of docs/work/known-flakes.json: ${tests.join(', ')}`);
}
for (const { file, test } of flakes) {
  const path = join(root, file);
  const source = existsSync(path) ? readFileSync(path, 'utf8').replaceAll('${language}', 'en') : '';
  if (!source.includes(test.replace(/\(it\)$/, '(en)')))
    problems.push(`docs/work/known-flakes.json: ${file} has no test "${test}"`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
}
