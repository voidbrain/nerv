// @ts-check
// A fake of the coordinator's reorder job (the contract of its tools/reorder.mjs, F-025-T03 + F-026-T05) for NERV's
// tests (F-025-T05: `--added` places references the order does not list yet, moves `from: null`): `show` prints {ok, refs:[{ref,note}], base}; `propose` prints {ok, content, title, moves, base} or
// {ok:false, message} and exits 1 on a refusal. Read-only on git, like the real job. Neutral invented data.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const START = '<!-- order:start -->';
const END = '<!-- order:end -->';
const ITEM = /^(\d+)\. ([a-z][a-z0-9-]*:[BF]-\d{3}(?:-T\d{2})?)(?: — (.+))?$/;
const REF = /^[a-z][a-z0-9-]*:[BF]-\d{3}(?:-T\d{2})?$/;

/**
 * @param {string[]} argv
 * @returns {{command: string, checkout: string, refs: string[] | null, refsFile: string, base: string | null, depsFile: string, added: string[]} | null}
 */
function options(argv) {
  const [command, ...rest] = argv;
  if (command !== 'show' && command !== 'propose') return null;
  const o =
    /** @type {{command: string, checkout: string, refs: string[] | null, refsFile: string, base: string | null, depsFile: string, added: string[]}} */ ({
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
const manifest = JSON.parse(readFileSync(resolve(o.checkout, '.solution.json'), 'utf8'));
const content = readFileSync(resolve(o.checkout, manifest.order ?? 'docs/solution-order.md'), 'utf8').replace(
  /\r\n/g,
  '\n',
);
const start = content.indexOf(START) + START.length;
const end = content.indexOf(END);
const block = content.slice(start, end);
/** @type {{ref: string, note: string}[]} */
const items = [];
for (const line of block.split('\n').map((l) => l.trim())) {
  if (!line) continue;
  const m = ITEM.exec(line);
  if (!m) {
    console.log(JSON.stringify({ ok: false, message: `order: ${line}: write a numbered item` }));
    process.exit(1);
  }
  items.push({ ref: m[2], note: m[3] ?? '' });
}
const base = createHash('sha256').update(block).digest('hex');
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
const lines = refs.map(
  (ref, i) => `${i + 1}. ${ref}${current.get(ref)?.note ? ` — ${current.get(ref)?.note}` : ''}`,
);
const next = `${content.slice(0, start)}\n${lines.join('\n')}\n${content.slice(end)}`;
const moves = refs
  .map((ref, i) => ({ ref, from: current.has(ref) ? items.findIndex((x) => x.ref === ref) + 1 : null, to: i + 1 }))
  .filter((m) => m.from !== m.to);
const nextBlock = next.slice(next.indexOf(START) + START.length, next.indexOf(END));
console.log(
  JSON.stringify({
    ok: true,
    content: next,
    title: moves.length
      ? `Reorder solution order: ${moves.map((m) => (m.from === null ? `add ${m.ref} at ${m.to}` : `${m.ref} ${m.from}→${m.to}`)).join(', ')}`
      : null,
    moves,
    base: createHash('sha256').update(nextBlock).digest('hex'),
  }),
);
