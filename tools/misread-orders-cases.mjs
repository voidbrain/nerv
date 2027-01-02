// F-256-T77: the misread orders as cases for NERV's own evaluation of the models. A job only reads and writes the set:
// a run on the models themselves is NERV's own evaluation, never a queue's job.
//   node tools/misread-orders-cases.mjs                        one JSON line for each case: id, prompt (the order), expected (what he meant)
//   node tools/misread-orders-cases.mjs record ID ORDER MEANT  writes an order down with what he meant
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { misreadCases, parseMisreadSet, recordMisreadOrder } from '../src/misread-orders.ts';

const file = fileURLToPath(new URL('../evals/misread-orders-v1.json', import.meta.url));

function readSet() {
  return parseMisreadSet(JSON.parse(readFileSync(file, 'utf8')));
}

export function readMisreadCases() {
  return misreadCases(readSet());
}

export function writeMisreadOrder(id, order, meant, now = new Date()) {
  const set = recordMisreadOrder(readSet(), { id, order, meant, recordedAt: now.toISOString() });
  writeFileSync(file, JSON.stringify(set, null, 2) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, id, order, meant] = process.argv.slice(2);
  if (what === 'record' && id && order && meant) writeMisreadOrder(id, order, meant);
  else for (const c of readMisreadCases()) console.log(JSON.stringify(c));
}
