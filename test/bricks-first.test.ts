// F-178-T02 (owner 2026-12-04, "bricks is the shared ui and should be always the base for components"): a NERV
// component that hand-builds a role 🧱 Bricks provides fails, unless the F-178 record lists it as an interim with
// what replaces it. Until 🦺 Harness:F-139-T02 ships the same rule in check:conventions, it runs here, in npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Opening tag with attributes; quoted values may contain `>`. */
const OPENING_TAG = /<[a-z][\w-]*\s(?:[^<>"'=]|=(?:\s*(?:"[^"]*"|'[^']*'))?)*>/gi;
const MENU_POPUP =
  /(?:^|\s)(?:aria-haspopup\s*=\s*(?:"menu"|'menu')|\[attr\.aria-haspopup\]\s*=\s*(?:"'menu'"|'"menu"'))(?=\s|\/?>)/iu;
const EXPANDED = /(?:^|\s)(?:aria-expanded|\[attr\.aria-expanded\])(?=\s|=|\/?>)/iu;

/** A menu button carries aria-haspopup="menu" and aria-expanded on one element, so it is not a disclosure. */
function isMenuButton(tag: string): boolean {
  return !/^<details\b/i.test(tag) && MENU_POPUP.test(tag) && EXPANDED.test(tag);
}

function hasDisclosure(text: string): boolean {
  return /aria-expanded|<details\b/.test(text.replace(OPENING_TAG, (tag) => (isMenuButton(tag) ? ' ' : tag)));
}

interface Role {
  readonly role: string;
  readonly part: string;
  readonly matches: (text: string) => boolean;
}

const byPattern = (pattern: RegExp) => (text: string) => pattern.test(text);

/** Each role Bricks provides, the Bricks part that provides it, and how a hand-built one shows in a template. */
const ROLES: readonly Role[] = [
  { role: 'tablist', part: 'bx-tabs', matches: byPattern(/role="tablist"/) },
  { role: 'switch', part: 'bx-toggle', matches: byPattern(/role="switch"/) },
  { role: 'dialog', part: 'bx-dialog', matches: byPattern(/role="dialog"|<dialog\b/) },
  { role: 'disclosure', part: 'bx-disclosure', matches: hasDisclosure },
  { role: 'combobox', part: 'bx-combobox', matches: byPattern(/role="combobox"/) },
  { role: 'sortable list', part: 'bx-sortable-list', matches: byPattern(/\(dragstart\)|cdkDrag|draggable="true"/) },
  { role: 'drawing', part: 'bx-work-graph or a Bricks chart', matches: byPattern(/<canvas\b|<svg\b/) },
  // F-178-T11: a native control is a hand-built role too.
  { role: 'native select', part: 'bx-select', matches: byPattern(/<select[\s>]/) },
  { role: 'native input', part: 'bx-input', matches: byPattern(/<input[\s>]/) },
  { role: 'native textarea', part: 'bx-textarea', matches: byPattern(/<textarea[\s>]/) },
  { role: 'native button', part: 'bx-button', matches: byPattern(/<button[\s>]/) },
  { role: 'native table', part: 'bx-data-table', matches: byPattern(/<table[\s>]/) },
];

/** F-178-T11: the interim list only goes down. A longer list is a new non-Bricks item; a shorter one must lower the baseline. */
function ratchet(listed: number, baseline: number): string | undefined {
  if (listed > baseline)
    return `${listed} interims, baseline ${baseline}: use the Bricks part; a new interim needs an owner decision quoted on its line and a raised baseline`;
  if (listed < baseline)
    return `${listed} interims, baseline ${baseline}: lower "count" in docs/bricks-interims.json in the same change`;
  return undefined;
}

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
      if (r.matches(text) && !listed.has(`${file} ${r.role}`))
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

/** The two fixture tests below name no native control: their buttons are only the markup around the role under test. */
const unlistedRoles = (files: ReadonlyMap<string, string>, record: string) =>
  unlisted(files, record).filter((line) => !line.includes(' a native '));

test('F-178-T02: a hand-built role fails and names the Bricks part; a listed interim passes', () => {
  const files = new Map([['web/src/tabs.ts', '<div role="tablist"><button role="tab">A</button></div>']]);
  assert.deepEqual(unlistedRoles(files, ''), [
    'web/src/tabs.ts hand-builds a tablist: use bx-tabs from @voidbrain/bricks',
  ]);
  assert.deepEqual(unlistedRoles(files, '- interim: `web/src/tabs.ts` tablist -> bx-tabs, F-000-T01'), []);
  assert.deepEqual(unlisted(new Map([['web/src/ok.ts', '<bx-tabs label="A" />']]), ''), []);
});

test('F-178-T20: a menu button is not a disclosure, while another disclosure in the same file is still found', () => {
  const menu = `<button
    type="button"
    aria-haspopup="menu"
    [attr.aria-expanded]="open()"
  >Menu</button>`;
  const found = (file: string) => [`${file} hand-builds a disclosure: use bx-disclosure from @voidbrain/bricks`];
  for (const ok of [
    menu,
    '<button aria-haspopup="menu" aria-expanded="false">Menu</button>',
    '<button [attr.aria-expanded]="open()" aria-haspopup="menu">Menu</button>',
    `<button\n  [attr.aria-expanded]="open()"\n  aria-haspopup="menu"\n>Menu</button>`,
    `<button [attr.aria-haspopup]="'menu'" [attr.aria-expanded]="open()">Menu</button>`,
    '<button [disabled]="count() > 0" aria-haspopup="menu" [attr.aria-expanded]="open()">Menu</button>',
  ])
    assert.deepEqual(unlistedRoles(new Map([['web/src/menu.ts', ok]]), ''), []);
  for (const bad of [
    '<button type="button" [attr.aria-expanded]="open()">Fold</button>',
    '<button type="button" aria-haspopup="dialog" [attr.aria-expanded]="open()">Open</button>',
    '<details><summary>More</summary><p>Text</p></details>',
    '<button aria-haspopup="menu">Menu</button><button [attr.aria-expanded]="open()">Fold</button>',
    `${menu}\n<button type="button" [attr.aria-expanded]="fold()">Fold</button>`,
    `${menu}\n<details><summary>More</summary></details>`,
  ])
    assert.deepEqual(unlistedRoles(new Map([['web/src/fold.ts', bad]]), ''), found('web/src/fold.ts'));
});

test('F-178-T11: the ratchet fails a longer list, and a shorter one whose baseline was not lowered', () => {
  assert.equal(ratchet(5, 5), undefined);
  assert.match(ratchet(6, 5) ?? '', /new interim needs an owner decision/);
  assert.match(ratchet(4, 5) ?? '', /lower "count"/);
});

test('F-178-T11: native select, input, textarea, button and table are hand-built roles with their Bricks part', () => {
  const html: Record<string, string> = {
    'native select': '<select><option>a</option></select>',
    'native input': '<input type="text" />',
    'native textarea': '<textarea></textarea>',
    'native button': '<button type="button">Go</button>',
    'native table': '<table><tr><td>1</td></tr></table>',
  };
  for (const [role, text] of Object.entries(html)) {
    const part = ROLES.find((r) => r.role === role)?.part;
    assert.ok(part, role);
    assert.deepEqual(unlisted(new Map([['web/src/x.ts', text]]), ''), [
      `web/src/x.ts hand-builds a ${role}: use ${part} from @voidbrain/bricks`,
    ]);
  }
  assert.deepEqual(unlisted(new Map([['web/src/x.ts', '<bx-button>Go</bx-button><bx-input />']]), ''), []);
});

test('F-178-T11: the interim count equals the committed baseline', () => {
  const baseline = JSON.parse(readFileSync('docs/bricks-interims.json', 'utf8')) as { count: number };
  const listed = interims(readFileSync('docs/work/records/F-178.md', 'utf8')).size;
  assert.equal(ratchet(listed, baseline.count), undefined);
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
    return !r || !r.matches(files.get(file!) ?? '');
  });
  assert.deepEqual(stale, [], 'an interim the code no longer has leaves the list');
});
