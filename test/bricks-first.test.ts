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
  // F-178-T11: native controls count too; each has a Bricks part.
  { role: 'select', part: 'bx-select', pattern: /<select\b/ },
  { role: 'input', part: 'bx-input', pattern: /<input\b/ },
  { role: 'textarea', part: 'bx-input', pattern: /<textarea\b/ },
  { role: 'button', part: 'bx-button', pattern: /<button\b/ },
  { role: 'table', part: 'bx-data-table', pattern: /<table\b/ },
] as const;

/** The interim lines of a record: "- interim: `web/src/x.ts` tablist -> bx-tabs, F-178-T03". */
function interims(record: string): Set<string> {
  const listed = new Set<string>();
  for (const m of record.matchAll(/^- interim: `([^`]+)` ([a-z ]+) -> [^,\n]+, \S.*$/gm)) listed.add(`${m[1]} ${m[2]}`);
  return listed;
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
  const files = new Map([['web/src/tabs.ts', '<div role="tablist"><span role="tab">A</span></div>']]);
  assert.deepEqual(unlisted(files, ''), ['web/src/tabs.ts hand-builds a tablist: use bx-tabs from @voidbrain/bricks']);
  assert.deepEqual(unlisted(files, '- interim: `web/src/tabs.ts` tablist -> bx-tabs, F-000-T01'), []);
  assert.deepEqual(unlisted(new Map([['web/src/ok.ts', '<bx-tabs label="A" />']]), ''), []);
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

// F-178-T11 (owner 2026-12-11, "the number of non bricks item must go down"): the list is a ratchet. The committed
// baseline is docs/bricks-interims.json; a longer list (a new non-Bricks item) fails, and so does a shorter one
// until the baseline is lowered in the same change, so each removal locks in. A new interim needs an owner decision
// quoted on its line, and the baseline raised with it.
test('F-178-T11: native controls are detected and the interim count equals the committed baseline', () => {
  const native = new Map([
    ['web/src/x.ts', '<select></select><input><textarea></textarea><button>a</button><table></table>'],
  ]);
  assert.equal(unlisted(native, '').length, 5);
  const record = readFileSync('docs/work/records/F-178.md', 'utf8');
  const baseline = (JSON.parse(readFileSync('docs/bricks-interims.json', 'utf8')) as { count: number }).count;
  const count = interims(record).size;
  assert.ok(count <= baseline, `the interim list grew to ${count} (baseline ${baseline}): use the Bricks part instead`);
  assert.ok(count >= baseline, `the list shrank to ${count}: lower "count" in docs/bricks-interims.json to ${count}`);
});
