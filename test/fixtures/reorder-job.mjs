// @ts-check
// A fake of the coordinator's reorder job (the contract of its tools/reorder.mjs, F-025-T03 + F-026-T05) for NERV's
// tests (F-025-T05: `--added` places references the order does not list yet, moves `from: null`): `show` prints {ok, refs:[{ref,note}], base}; `propose` prints {ok, content, title, moves, base} or
// {ok:false, message} and exits 1 on a refusal. F-164-T26: show-positions / propose-positions (coordinator:F-035-T06,
// docs/solution-positions.json) and show-areas / propose-areas (coordinator:F-035-T08, docs/solution-areas.json), each
// base-checked like propose. Read-only on git, like the real job. Neutral invented data.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const REF = /^[a-z][a-z0-9-]*:[BF]-\d{3}(?:-T\d{2})?$/;

/**
 * @param {string[]} argv
 * @returns {{command: string, checkout: string, refs: string[] | null, refsFile: string, base: string | null, depsFile: string, added: string[], positionsFile?: string} | null}
 */
function options(argv) {
  const [command, ...rest] = argv;
  if (!['show', 'propose', 'show-positions', 'propose-positions', 'show-areas', 'propose-areas'].includes(command))
    return null;
  const o =
    /** @type {{command: string, checkout: string, refs: string[] | null, refsFile: string, base: string | null, depsFile: string, added: string[], positionsFile?: string}} */ ({
      command,
      checkout: process.cwd(),
      refs: null,
      refsFile: '',
      base: null,
      depsFile: '',
      added: [],
    });
  for (let i = 0; i < rest.length; i++) {
    const value = rest[i + 1];
    if (value === undefined) return null;
    if (rest[i] === '--checkout') o.checkout = resolve(value);
    else if (rest[i] === '--refs') o.refs = value.split(',').map((s) => s.trim());
    else if (rest[i] === '--refs-file') o.refsFile = resolve(value);
    else if (rest[i] === '--base') o.base = value;
    else if (rest[i] === '--deps-file') o.depsFile = resolve(value);
    else if (rest[i] === '--added') o.added = value.split(',').map((s) => s.trim());
    else if (rest[i] === '--positions-file') o.positionsFile = resolve(value);
    else return null;
    i++;
  }
  return o;
}

const o = options(process.argv.slice(2));
if (!o) {
  console.error(
    'Usage: node tools/reorder.mjs (show | propose) [--checkout <dir>] [--refs-file <path>] [--base <hash>] [--deps-file <path>] [--added <a,b>]',
  );
  process.exit(2);
}
/** @param {object} r */
const answer = (r) => {
  console.log(JSON.stringify(r));
  process.exit(/** @type {{ok: boolean}} */ (r).ok ? 0 : 1);
};
const hash = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex');
if (o.command.endsWith('-areas')) {
  /** @type {{items: {ref: string, note?: string}[]}} */
  const order = JSON.parse(readFileSync(resolve(o.checkout, 'docs/solution-areas.json'), 'utf8'));
  /** @param {{ref: string, note?: string}[]} items */
  const layout = (items) =>
    `{\n  "items": [\n${items.map(({ ref, note }) => `    { "ref": ${JSON.stringify(ref)}${note ? `, "note": ${JSON.stringify(note)}` : ''} }`).join(',\n')}\n  ]\n}\n`;
  const base = hash(layout(order.items));
  if (o.command === 'show-areas')
    answer({ ok: true, items: order.items.map(({ ref, note }) => ({ ref, note: note ?? '' })), base });
  if (o.base !== base) answer({ ok: false, message: 'the area order changed since the card loaded it; reload it and try again' });
  /** @type {string[]} */
  const refs = JSON.parse(readFileSync(o.refsFile, 'utf8'));
  const at = new Map(order.items.map((i, k) => [i.ref, k + 1]));
  for (const ref of refs) if (!at.has(ref)) answer({ ok: false, message: `unknown area ${ref} in the proposed order` });
  const missing = order.items.find((i) => !refs.includes(i.ref));
  if (missing) answer({ ok: false, message: `the proposal drops ${missing.ref}; a reorder keeps every area` });
  const content = layout(refs.map((ref) => /** @type {{ref: string}} */ (order.items.find((i) => i.ref === ref))));
  const moves = refs.map((ref, i) => ({ ref, from: at.get(ref), to: i + 1 })).filter((m) => m.from !== m.to);
  answer({
    ok: true,
    content,
    moves,
    title: moves.length ? `Reorder solution areas: ${moves.map((m) => `${m.ref} ${m.from}→${m.to}`).join(', ')}` : null,
    base: hash(content),
  });
}
if (o.command.endsWith('-positions')) {
  const file = resolve(o.checkout, 'docs/solution-positions.json');
  // F-185-T02, as coordinator:F-040-T03: queues and parked are written only when they hold something, and a proposal
  // that does not name them keeps the file's.
  /** @param {{now: string[], areas: Record<string, string[]>, queues?: string[][], parked?: string[]}} p */
  const layout = ({ now, areas, queues = [], parked = [] }) =>
    JSON.stringify({ now, areas, ...(queues.length ? { queues } : {}), ...(parked.length ? { parked } : {}) }, null, 2) +
    '\n';
  const current = JSON.parse(existsSync(file) ? readFileSync(file, 'utf8') : '{"now": [], "areas": {}}');
  const base = hash(layout(current));
  if (o.command === 'show-positions')
    answer({ ok: true, now: current.now, areas: current.areas, queues: current.queues ?? [], parked: current.parked ?? [], base });
  if (o.base !== base) answer({ ok: false, message: 'the positions changed since the card loaded it; reload them and try again' });
  const proposal = JSON.parse(readFileSync(/** @type {string} */ (o.positionsFile), 'utf8'));
  const areaRefs = JSON.parse(readFileSync(resolve(o.checkout, 'docs/solution-areas.json'), 'utf8')).items.map(
    (/** @type {{ref: string}} */ i) => i.ref,
  );
  for (const area of Object.keys(proposal.areas))
    if (!areaRefs.includes(area)) answer({ ok: false, message: `${area} is not in docs/solution-areas.json` });
  const content = layout({ queues: current.queues, parked: current.parked, ...proposal });
  answer({ ok: true, content, base: hash(content), title: 'Reorder solution positions and Now pins' });
}
const manifest = JSON.parse(readFileSync(resolve(o.checkout, '.solution.json'), 'utf8'));
// F-164-T16: the order is JSON, { items: [{ ref, note }] }, as the coordinator keeps it (coordinator:F-032-T04).
const content = readFileSync(resolve(o.checkout, manifest.order ?? 'docs/solution-order.json'), 'utf8').replace(
  /\r\n/g,
  '\n',
);
/** @type {{ref: string, note: string}[]} */
let items = [];
try {
  items = JSON.parse(content).items.map((/** @type {{ref: string, note?: string}} */ i) => ({
    ref: i.ref,
    note: i.note ?? '',
  }));
} catch {
  console.log(JSON.stringify({ ok: false, message: 'order: not valid JSON with items' }));
  process.exit(1);
}
/** @param {{ref: string, note: string}[]} list */
const orderJson = (list) =>
  JSON.stringify({ items: list.map(({ ref, note }) => (note ? { ref, note } : { ref })) }, null, 2) + '\n';
const base = hash(orderJson(items));
const repos = [manifest.id ?? 'solution', ...(manifest.repositories ?? []).map((r) => r.id)];
/**
 * @param {string} message
 * @returns {never}
 */
const fail = (message) => {
  console.log(JSON.stringify({ ok: false, message }));
  process.exit(1);
};

if (o.command === 'show') {
  console.log(JSON.stringify({ ok: true, refs: items.map(({ ref, note }) => ({ ref, note })), base }));
  process.exit(0);
}
let refs = o.refs;
if (o.refsFile) refs = JSON.parse(readFileSync(o.refsFile, 'utf8'));
const dependsOn = o.depsFile ? JSON.parse(readFileSync(o.depsFile, 'utf8')) : {};
if (typeof o.base !== 'string' || o.base !== base)
  fail('the order changed since the card loaded it; reload the list and try again');
if (!Array.isArray(refs) || refs.some((r) => typeof r !== 'string'))
  fail('the proposed order must be a list of references');
const current = new Map(items.map((i) => [i.ref, i]));
for (const ref of o.added) if (current.has(ref)) fail(`${ref} is already in the order`);
const seen = new Set();
for (const ref of refs) {
  if (!REF.test(ref)) fail(`${ref}: write <repo>:<B-/F-ID> or <repo>:<STEP-ID>`);
  if (!repos.includes(ref.slice(0, ref.indexOf(':'))))
    fail(`unknown repository ${ref.slice(0, ref.indexOf(':'))} in ${ref}`);
  if (seen.has(ref)) fail(`${ref} listed twice in the proposed order`);
  seen.add(ref);
  if (!current.has(ref) && !o.added.includes(ref)) fail(`unknown item ${ref} in the proposed order`);
}
for (const ref of o.added) if (!seen.has(ref)) fail(`${ref} is added but not placed in the proposed order`);
for (const item of items) if (!seen.has(item.ref)) fail(`the proposal drops ${item.ref}; a reorder keeps every item`);
const pos = new Map(refs.map((ref, i) => [ref, i]));
const was = new Map(items.map((i, k) => [i.ref, k]));
for (const [a, bs] of Object.entries(dependsOn))
  for (const b of Array.isArray(bs) ? bs : []) {
    if (!pos.has(a) || !pos.has(b) || !was.has(a) || !was.has(b)) continue;
    const before = Math.sign((was.get(a) ?? 0) - (was.get(b) ?? 0));
    const after = Math.sign((pos.get(a) ?? 0) - (pos.get(b) ?? 0));
    if (before !== 0 && after !== 0 && before !== after) fail(`${a} depends on ${b}`);
  }
const next = orderJson(refs.map((ref) => ({ ref, note: current.get(ref)?.note ?? '' })));
const moves = refs
  .map((ref, i) => ({ ref, from: current.has(ref) ? items.findIndex((x) => x.ref === ref) + 1 : null, to: i + 1 }))
  .filter((m) => m.from !== m.to);
console.log(
  JSON.stringify({
    ok: true,
    content: next,
    title: moves.length
      ? `Reorder solution order: ${moves.map((m) => (m.from === null ? `add ${m.ref} at ${m.to}` : `${m.ref} ${m.from}→${m.to}`)).join(', ')}`
      : null,
    moves,
    base: hash(next),
  }),
);
