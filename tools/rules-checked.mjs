#!/usr/bin/env node
// @ts-check
// F-245-T06 (owner 2026-12-29: "we must check that rules are enforced and applied, and we must enforce that"): each rule of
// AGENTS.md and the area notes names what checks it: an `npm run` script, a test or a tool that exists. A new rule
// without one is refused. Those from before are listed in tools/rules-unchecked.json, which only gets shorter.
//   node tools/rules-checked.mjs          exit 1 with a rule that nothing checks, or a list that is too long
//   node tools/rules-checked.mjs --write  takes the rules that have a check now off the list; it never adds one
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LIST = 'tools/rules-unchecked.json';

/** @param {string} text @returns {string[]} Each list item of a note, on one line. */
export function rules(text) {
  const out = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    if (/^\s*(?:[-*]|\d+\.)\s/.test(line)) out.push(line.trim().replace(/^(?:[-*]|\d+\.)\s+/, ''));
    else if (out.length && /^\s+\S/.test(line)) out[out.length - 1] += ' ' + line.trim();
  }
  return out;
}

/**
 * What the rule names as its check, and is there.
 * @param {string} rule @param {Record<string, string>} scripts @param {(path: string) => boolean} [has]
 */
export function checkOf(rule, scripts, has = existsSync) {
  const script = [...rule.matchAll(/(?:npm run (?:-s )?|`)((?:check|test|lint|typecheck)(?::[\w-]+)?)\b/g)].map((m) => m[1] ?? '');
  const file = [...rule.matchAll(/(?:\.\.\/)*((?:test|tools|\.github\/workflows)\/[\w./-]+\.(?:ts|mjs|yml))/g)].map((m) => m[1] ?? '');
  return script.find((s) => s in scripts) ?? file.find((f) => has(f)) ?? null;
}

/** @param {ReadonlyMap<string, string>} notes @param {Record<string, string>} scripts @returns {string[]} */
export function unchecked(notes, scripts) {
  return [...notes].flatMap(([file, text]) =>
    rules(text)
      .filter((r) => !checkOf(r, scripts))
      .map((r) => `${file}: ${r}`),
  );
}

export function notes() {
  const areas = readdirSync('docs/agents/areas').filter((f) => f.endsWith('.md')).sort();
  return new Map(['AGENTS.md', ...areas.map((f) => `docs/agents/areas/${f}`)].map((f) => [f, readFileSync(f, 'utf8')]));
}

/** @param {readonly string[]} now @param {readonly string[]} known */
export function compare(now, known) {
  return { added: now.filter((r) => !known.includes(r)), gone: known.filter((r) => !now.includes(r)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const all = notes();
  const now = unchecked(all, scripts);
  const { added, gone } = compare(now, existsSync(LIST) ? JSON.parse(readFileSync(LIST, 'utf8')) : now);
  const write = process.argv.includes('--write');
  for (const r of added) console.error(`- nothing checks this rule; write the check, then name it in the rule: ${r}`);
  if (write && !added.length) writeFileSync(LIST, JSON.stringify(now, null, 2) + '\n');
  else for (const r of gone) console.error(`- changed, checked or gone; run node tools/rules-checked.mjs --write: ${r}`);
  if (added.length || (gone.length && !write)) process.exitCode = 1;
  else {
    const n = [...all.values()].reduce((a, t) => a + rules(t).length, 0);
    console.log(`${n} rules; ${n - now.length} name a check that exists, ${now.length} do not yet.`);
  }
}
