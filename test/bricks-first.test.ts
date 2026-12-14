// F-178-T02 (owner 2026-12-04, "bricks is the shared ui and should be always the base for components"): a NERV
// component that hand-builds a role 🧱 Bricks provides fails, unless the F-178 record lists it as an interim with
// what replaces it. Until 🦺 Harness:F-139-T02 ships the same rule in check:conventions, it runs here, in npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Each role Bricks provides, the Bricks part that provides it, and how a hand-built one shows in a template. */
const ROLES = [
  { role: 'tablist', part: 'bx-tabs', pattern: /role="tablist"/ },
  { role: 'switch', part: 'bx-toggle', pattern: /role="switch"/ },
  { role: 'dialog', part: 'bx-dialog', pattern: /role="dialog"|<dialog\b/ },
  { role: 'disclosure', part: 'bx-disclosure', pattern: /aria-expanded|<details\b/ },
  { role: 'combobox', part: 'bx-combobox', pattern: /role="combobox"/ },
  { role: 'sortable list', part: 'bx-sortable-list', pattern: /\(dragstart\)|cdkDrag|draggable="true"/ },
  { role: 'drawing', part: 'bx-work-graph or a Bricks chart', pattern: /<canvas\b|<svg\b/ },
  // F-178-T11: native controls count too (bx-* parts never match: `<bx-button` is not `<button`).
  { role: 'select', part: 'bx-select', pattern: /<select\b/ },
  { role: 'input', part: 'bx-input', pattern: /<input\b/ },
  { role: 'textarea', part: 'bx-input', pattern: /<textarea\b/ },
  { role: 'button', part: 'bx-button or bx-icon-button', pattern: /<button\b/ },
  { role: 'table', part: 'bx-data-table', pattern: /<table\b/ },
] as const;

/** The interim lines of a record: "- interim: `web/src/x.ts` tablist -> bx-tabs, F-178-T03". */
function interims(record: string): Set<string> {
  const listed = new Set<string>();
  for (const m of record.matchAll(INTERIM)) listed.add(`${m[1]} ${m[2]}`);
  return listed;
}
const INTERIM = /^- interim: `([^`]+)` ([a-z ]+) -> [^,\n]+, \S.*$/gm;

/**
 * F-178-T11 (owner 2026-12-11, "the number of non bricks item must go down"): the interims without an owner decision
 * quoted on their line (`owner YYYY-MM-DD: "…"`) are held to the committed baseline: more fails (a new hand-built item
 * cannot be added), fewer fails until the baseline is lowered in the same change (each removal locks in).
 */
function ratchet(record: string, baseline: number): string | null {
  const unapproved = [...record.matchAll(INTERIM)].filter((m) => !/owner \d{4}-\d\d-\d\d: "[^"]+"/.test(m[0])).length;
  if (unapproved > baseline)
    return `${unapproved} interims, baseline ${baseline}: use the Bricks part, or quote the owner's decision on the new line`;
  if (unapproved < baseline)
    return `${unapproved} interims, baseline ${baseline}: lower docs/bricks-interims.json to ${unapproved}`;
  return null;
}

/** What each file hand-builds and the record does not list, each with the Bricks part to use instead. */
function unlisted(files: ReadonlyMap<string, string>, record: string): string[] {
  const listed = interims(record);
  const found: string[] = [];
  for (const [file, text] of files)
    for (const r of ROLES)
      if (r.pattern.test(text) && !listed.has(`${file} ${r.role}`))
        found.push(`${file} hand-builds a ${r.role}: use ${r.part} from @voidbrain/bricks`);
  return found;
}

function webSources(dir = 'web/src'): Map<string, string> {
  const files = new Map<string, string>();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    // Forward slashes on every platform: the record lists the files as web/src/<name>.ts (Windows joins with \).
    const path = join(dir, e.name).replaceAll('\\', '/');
    if (e.isDirectory()) for (const [p, t] of webSources(path)) files.set(p, t);
    else if (e.name.endsWith('.ts')) files.set(path, readFileSync(path, 'utf8'));
  }
  return files;
}

test('F-178-T02: a hand-built role fails and names the Bricks part; a listed interim passes', () => {
  const files = new Map([['web/src/tabs.ts', '<div role="tablist"><button role="tab">A</button></div>']]);
  // F-178-T11: the hand-built tab's native button counts too (changed deliberately: native controls are roles now).
  assert.deepEqual(unlisted(files, ''), [
    'web/src/tabs.ts hand-builds a tablist: use bx-tabs from @voidbrain/bricks',
    'web/src/tabs.ts hand-builds a button: use bx-button or bx-icon-button from @voidbrain/bricks',
  ]);
  const listed = ['tablist -> bx-tabs', 'button -> bx-button'].map(
    (r) => `- interim: \`web/src/tabs.ts\` ${r}, F-000-T01`,
  );
  assert.deepEqual(unlisted(files, listed.join('\n')), []);
  assert.deepEqual(unlisted(new Map([['web/src/ok.ts', '<bx-tabs label="A" />']]), ''), []);
});

test('F-178-T11: the interim list only goes down; a new one needs the owner quoted on its line', () => {
  const line = (f: string) => `- interim: \`web/src/${f}.ts\` button -> bx-button, F-178-T09`;
  const two = [line('a'), line('b')].join('\n');
  assert.equal(ratchet(two, 2), null);
  assert.match(ratchet([two, line('c')].join('\n'), 2)!, /3 interims, baseline 2: use the Bricks part/);
  assert.match(ratchet(line('a'), 2)!, /lower docs\/bricks-interims.json to 1/);
  assert.equal(ratchet([two, line('c') + ' (owner 2026-12-12: "keep it")'].join('\n'), 2), null);
  assert.deepEqual(
    unlisted(new Map([['web/src/f.ts', '<button type="button">A</button><bx-select label="B" />']]), ''),
    ['web/src/f.ts hand-builds a button: use bx-button or bx-icon-button from @voidbrain/bricks'],
  );
});

test('F-178-T11: the interims match the committed baseline', () => {
  const record = readFileSync('docs/work/records/F-178.md', 'utf8');
  const { count } = JSON.parse(readFileSync('docs/bricks-interims.json', 'utf8')) as { count: number };
  assert.equal(ratchet(record, count), null);
});

test('F-178-T02: every hand-built role in web/src is a listed interim, and every interim is still there', () => {
  const record = readFileSync('docs/work/records/F-178.md', 'utf8');
  const files = webSources();
  assert.deepEqual(
    unlisted(files, record),
    [],
    'use the Bricks part, or list the interim in docs/work/records/F-178.md',
  );
  const stale = [...interims(record)].filter((key) => {
    const [file, ...role] = key.split(' ');
    const r = ROLES.find((x) => x.role === role.join(' '));
    return !r || !r.pattern.test(files.get(file!) ?? '');
  });
  assert.deepEqual(stale, [], 'an interim the code no longer has leaves the list');
});
