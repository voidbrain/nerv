// F-256-T15: a page in docs/design that no record or step names is read by nobody. The ones from before the rule are
// listed here, and the list only gets shorter.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const BEFORE = [
  'B-299-T02',
  'F-174-T16',
  'F-174-T51',
  'F-185-T17',
  'F-185-T24',
  'battery-manager-sharing.md',
  'documentation-organization-2026-11-08.md',
  'fpv-blackbox-feasibility.md',
  'gauntlet-protocol-2026-11-08.md',
  'operator-flow-review-2026-11-07.md',
  'queues',
  'summary',
  'telegram-group-and-connected-account-2026-11-21.md',
  'timeline',
];

/** The pages (or folders) of docs/design that nothing in docs/work names. */
function unnamed(pages: readonly string[], records: string): string[] {
  return pages.filter((page) => {
    const at = page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`design/${at}(?![\\w-])`).test(records);
  });
}

test('F-256-T15: every page in docs/design is named by a record', () => {
  const root = join(import.meta.dirname, '..', 'docs');
  const records = readdirSync(join(root, 'work'), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(md|json)$/.test(f))
    .map((f) => readFileSync(join(root, 'work', f), 'utf8'))
    .join('\n');
  const pages = readdirSync(join(root, 'design'))
    .filter((p) => !p.startsWith('.'))
    .sort(); // Windows lists them in another order
  assert.deepEqual(
    unnamed(pages, records),
    BEFORE,
    'name the new page in its record, or take a named one off the list',
  );
});

test('F-256-T15: a new page nothing names is refused, and a longer name is not its name', () => {
  assert.deepEqual(unnamed(['lamps.md', 'lamp'], 'see docs/design/lamps.md'), ['lamp']);
  assert.deepEqual(unnamed(['lamp'], '[plan](../../design/lamp/plan.md)'), []);
});
