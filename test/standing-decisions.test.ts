// F-256-T23: each standing decision of the owner (docs/decisions/standing-decisions.md) has its date and something that
// enforces it: a file that exists, or a step that is still open. A line with neither is refused.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const PAGE = 'docs/decisions/standing-decisions.md';
const CLOSED = ['implemented', 'verified', 'closed'];

type Status = (step: string) => string | null;
const status: Status = (step) => {
  const file = new URL(`docs/work/tasks/${step}.json`, root);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { status: string }).status : null;
};

function problems(page: string, stepStatus: Status = status): string[] {
  const rows = page.split('\n').filter((l) => /^\| *(?!Decided|-|:)\S/.test(l) || /^\| *\|/.test(l));
  const out = rows.length ? [] : ['no decision is listed'];
  for (const row of rows) {
    const [date = '', what = '', reaches = '', by = ''] = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    const name = /\*\*(.+?)\*\*/.exec(what)?.[1] ?? what.slice(0, 60);
    if (!/^20\d\d-\d\d-\d\d$/.test(date)) out.push(`${name}: no date`);
    if (!reaches) out.push(`${name}: it does not say how far it reaches`);
    const files = [...by.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    // A step of another project (project-harness:F-173-T46) cannot be read here, so it does not count as what enforces it.
    const steps = [...by.matchAll(/(?<![\w-]:)\b[FB]-\d{3}-T\d{2}\b/g)].map((m) => m[0]);
    for (const f of files) if (!existsSync(new URL(f, root))) out.push(`${name}: ${f} does not exist`);
    for (const s of steps) if (stepStatus(s) === null) out.push(`${name}: ${s} is not in the backlog`);
    if (!files.length && !steps.some((s) => !CLOSED.includes(stepStatus(s) ?? 'closed')))
      out.push(`${name}: nothing enforces it, and no open step will`);
  }
  return out;
}

test('every standing decision of the owner names what enforces it', () => {
  assert.deepEqual(problems(readFileSync(new URL(PAGE, root), 'utf8')), []);
});

test('a decision with nothing behind it, a file that is gone and a finished step are refused', () => {
  const line = (by: string, date = '2026-01-02') => `| ${date} | **Lamps off at night.** | The hall | ${by} |`;
  const open: Status = (s) => (s === 'F-001-T01' ? 'planned' : s === 'F-001-T02' ? 'closed' : null);
  const say = (row: string) => problems(row, open).join('; ');
  assert.equal(say(line('F-001-T01')), '');
  assert.equal(say(line('`package.json`, F-001-T02')), '');
  assert.match(say(line('')), /nothing enforces it/);
  assert.match(say(line('F-001-T02')), /nothing enforces it/);
  assert.match(say(line('F-009-T09')), /not in the backlog/);
  assert.equal(say(line('lamp-works:F-009-T09, F-001-T01')), '');
  assert.match(say(line('lamp-works:F-009-T09')), /nothing enforces it/);
  assert.match(say(line('`test/no-such-lamp.test.ts`')), /does not exist/);
  assert.match(say(line('F-001-T01', 'once')), /no date/);
  assert.match(say(line('F-001-T01', '')), /no date/);
  assert.match(problems('').join(), /no decision/);
});
