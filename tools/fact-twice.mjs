#!/usr/bin/env node
// F-173-T78: the same fact in two pages is named, so that the second page links to the first. The pages are AGENTS.md and
// docs/agents/*.md. A fact is a sentence of twelve words or more that stands word for word, apart from capitals, spaces
// and marks, in two of them. None is allowed; a project that had some when the check came counts them in
// .harness.json ("facts": { "twice": N }), and the count may only fall (tighter.mjs): more than N fails.
// A template's own copy under core/ is not read. F-173-T20 does the same for rules.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_WORDS = 12;

const pagesOf = (root) => [
  ...(existsSync(join(root, 'AGENTS.md')) ? ['AGENTS.md'] : []),
  ...(existsSync(join(root, 'docs/agents'))
    ? readdirSync(join(root, 'docs/agents'))
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => `docs/agents/${f}`)
    : []),
];
const normal = (s) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The facts that stand in two pages: { fact, places: [page, page, …] }, in the order of their first place. */
export function factsTwice(root) {
  const seen = new Map();
  for (const page of pagesOf(root))
    for (const sentence of readFileSync(join(root, page), 'utf8').split(/\r?\n|(?<=[.!?])\s+/)) {
      const fact = normal(sentence);
      if (fact.split(' ').length < MIN_WORDS) continue;
      const places = seen.get(fact) ?? [];
      if (!places.includes(page)) seen.set(fact, [...places, page]);
    }
  return [...seen].filter(([, places]) => places.length > 1).map(([fact, places]) => ({ fact, places }));
}

export function check(root) {
  if (!pagesOf(root).length)
    return { ok: false, lines: ['check:facts: no page was read: AGENTS.md and docs/agents/*.md are not there.'] };
  let given;
  try {
    given = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).facts?.twice;
  } catch (e) {
    if (e.code !== 'ENOENT')
      return { ok: false, lines: ['check:facts: .harness.json cannot be read: it is no valid JSON.'] };
  }
  const found = factsTwice(root);
  const allowed = Number.isInteger(given) && given >= 0 ? given : 0;
  const lines = found.map(
    ({ fact, places }) =>
      `check:facts: in ${places.join(' and ')}: "${fact.split(' ').slice(0, 10).join(' ')} …": say it in one page and link to it from the other.`,
  );
  const ok = found.length <= allowed;
  lines.push(
    ok
      ? `check:facts: ${found.length} fact(s) said twice, at most ${allowed} allowed (facts.twice in .harness.json: lower it when one goes).`
      : `check:facts: ${found.length} fact(s) said twice, more than the ${allowed} allowed (facts.twice in .harness.json); the count may only fall.`,
  );
  return { ok, lines };
}

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  const r = check(fileURLToPath(new URL('../', import.meta.url)));
  for (const l of r.lines) console.log(l);
  process.exit(r.ok ? 0 : 1);
}
