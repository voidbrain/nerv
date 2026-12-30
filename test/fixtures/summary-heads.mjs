// @ts-check
import assert from 'node:assert/strict';

/**
 * Each header's name in the Summary's Projects table: its visible label, or the name read for a review's icon (F-166-T26,
 * owner 2026-12-08: "can also use icons for table headers"; its name and what it checks show on hover and focus).
 * @param {(expression: string) => Promise<any>} evaluate
 * @param {string} table an expression for the table
 * @param {string} audit the name of the review every project runs
 * @returns {Promise<string[]>}
 */
export async function summaryHeads(evaluate, table, audit) {
  const heads = await evaluate(
    `[...${table}.querySelectorAll('th')].map((h) => { const b = h.querySelector('button, .bx-data-table-hint-head') ?? h; return (b.querySelector('.bx-data-table-sr-only') ?? b).textContent.trim(); })`,
  );
  const icons = await evaluate(
    `[...${table}.querySelectorAll('.bx-data-table-head-icon')].map((i) => ({ text: i.textContent.trim(), name: i.closest('th').querySelector('.bx-data-table-head-tip strong')?.textContent.trim() }))`,
  );
  assert.ok(
    icons.some((/** @type {{ name: string }} */ i) => i.name === audit),
    `a review heads with its icon, named on hover: ${JSON.stringify(icons)}`,
  );
  for (const icon of icons)
    assert.equal(icon.text.endsWith('*'), icon.name.endsWith('*'), `* marks a review only some projects run: ${icon.name}`);
  return heads;
}

/**
 * F-166-T26: Harness, Bricks and every harness opt-in column of Projects compared centre their marks, head and cells,
 * as the review columns do.
 * @param {(js: string) => Promise<any>} evaluate
 * @param {{ table: string, rows: string[], firstOptIn: string }} where page expressions of the table and its rows, and
 *   the head of the first opt-in column
 */
export async function marksCentred(evaluate, { table, rows, firstOptIn }) {
  const heads = await evaluate(`[...${table}.querySelectorAll('th')].map((h) => h.textContent)`);
  const at = (/** @type {string} */ head) => heads.findIndex((/** @type {string} */ h) => h.includes(head));
  const first = at(firstOptIn);
  assert.ok(first >= 0, `opt-in columns: ${heads}`);
  const optIns = heads.map((/** @type {string} */ _, /** @type {number} */ i) => i).slice(first);
  for (const i of [at('Harness'), at('Bricks'), ...optIns]) {
    const cells = [`${table}.querySelectorAll('th')[${i}]`, ...rows.map((r) => `${r}.children[${i}]`)];
    const align = await evaluate(`[${cells}].map((el) => getComputedStyle(el).textAlign)`);
    assert.deepEqual(align, cells.map(() => 'center'), `column ${heads[i]} is centred`);
  }
}
