// @ts-check
// F-258-T10: new hours for the open steps of every project, from what closed steps like them really took. It prints a
// proposal and changes no project. A saved one is its own proof: it names the time and the commits it was made from, so
// --check makes it again and compares. --write puts a checked one in the step files of one checkout, never more hours
// than before without the owner's yes. What checked it is a review by somebody else than the writer: a JSON file with the
// proposal's digest, `reader`, `at`, `verdict` (agree or changes), `findings` (what was read and found) and, for a project
// whose hours change by more than a quarter, `largest`: { PROJECT: [hours before, hours after] }. It lands with the hours.
// Usage: npm run estimate:proposal -- [--save FILE [--weekly]] [--json] [--lang en|it]
//        npm run estimate:proposal -- --check FILE
//        npm run estimate:proposal -- --write FILE --repo FOLDER --by NAME --review FILE [--owner-said-yes]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { inWork, make, newestMains, reviewOf, risesText, saysBefore, textOf, WORDS, write } from './estimate-make.mjs';
import { projectOf, SOURCES } from './step-evidence.mjs';

const WEEK = 7 * 24 * 3_600_000;
/** @param {string} file @returns {ReturnType<typeof make>} */
const saved = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** @param {string[]} argv */
async function main(argv) {
  const { values: o } = parseArgs({
    args: argv,
    options: {
      save: { type: 'string' },
      weekly: { type: 'boolean' },
      check: { type: 'string' },
      write: { type: 'string' },
      repo: { type: 'string' },
      by: { type: 'string' },
      review: { type: 'string' },
      'owner-said-yes': { type: 'boolean', default: false },
      json: { type: 'boolean' },
      lang: { type: 'string', default: 'en' },
      clones: { type: 'string', default: join(homedir(), '.coordinator-index', 'clones') },
      ...SOURCES,
    },
  });
  if (o.lang !== 'en' && o.lang !== 'it') throw Error('--lang is en or it.');
  const w = WORDS[o.lang];
  const file = o.check ?? o.write;
  if (file) {
    const p = saved(file);
    if (JSON.stringify(make(o, p)) !== JSON.stringify(p)) {
      console.error(w.changed);
      process.exitCode = 1;
      return;
    }
    if (!o.write) return console.log(w.holds);
    if (!o.repo) throw Error('--repo names the folder of the project.');
    const by = o.by?.trim();
    if (!by || !o.review) throw Error('--by names who writes, and --review the file with the review by somebody else.');
    const review = reviewOf(o.review, p, by);
    if (!saysBefore(o.index))
      throw Error(
        'Restart the live index first: this one cannot say what the hours were before, and queues would take more steps.',
      );
    const taken = await inWork(projectOf(o.repo), o.db);
    const done = write(o.repo, p, { review, writer: by, ownerSaidYes: o['owner-said-yes'], taken });
    return console.log([w.wrote(done.wrote, done.left, done.taken), ...risesText(done.waiting, w)].join('\n'));
  }
  if (o.weekly) {
    if (!o.save) throw Error('--weekly needs --save.');
    if (existsSync(o.save) && Date.now() - Date.parse(saved(o.save).at) < WEEK) return console.log(w.fresh);
  }
  const p = make(o, { at: new Date().toISOString(), commits: newestMains(o.clones, o.index) });
  if (o.save) writeFileSync(o.save, `${JSON.stringify(p, null, 2)}\n`);
  if (o.json) console.log(JSON.stringify(p, null, 2));
  else console.log(textOf(p, w));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
