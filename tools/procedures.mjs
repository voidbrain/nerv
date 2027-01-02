// F-173-T23: what stands behind each instruction of a procedure page (docs/agents, docs/backlog, docs/BACKLOG-RULES.md).
// Copied from the project harness `core/tools/`. An instruction is a paragraph, a list item or a table row. Its answer is
// under "procedures" in tools/rules-enforced.json (the harness's pages) or docs/rules-enforced.json (the project's own):
// check (the tool that refuses a breach; for a part, `rest` says what is left to judge, as "whether …", and `who` judges
// it: these files are public, so it says nothing about the check), judgement (who decides), text (no instruction, and
// why), or open (a script could refuse it, none does): "openProcedures" counts those and only goes down. `check:rules` runs this.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const words = (text, n) => (String(text ?? '').match(/\p{L}{2,}/gu) ?? []).length >= n;
const json = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});

// marks of a tool, and the template's notes to who adopts a page: no instruction to who works
const MARK = /^<!--\s*(?:harness:|prettier-|README checked|[\w-]+(?::\w+)?\s*-->)/;
/** Each paragraph, list item, table row, sentence in a comment and heading that is a sentence, with the line it starts on. */
export function instructionsOf(page) {
  const out = [];
  let fence = false,
    now = null;
  const end = () => {
    if (now) out.push(now);
    now = null;
  };
  // a comment keeps its line breaks, so the line numbers hold
  const lines = page
    .replace(/<!--[\s\S]*?-->/g, (c, at) => {
      if (!MARK.test(c) && words(c, 5))
        out.push({ line: page.slice(0, at).split('\n').length, text: c.replace(/\s+/g, ' ') });
      return c.replace(/[^\n]/g, '');
    })
    .split('\n');
  lines.forEach((line, i) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      end();
      fence = !fence;
      return;
    }
    if (fence) return;
    if (/^#{1,6}\s/.test(line) && words(line, 11)) {
      end();
      out.push({ line: i + 1, text: line.trim() });
    }
    if (!line.trim() || /^#{1,6}\s/.test(line) || /^\s*\|[\s:|-]+$/.test(line)) return end();
    if (/^\s*(?:(?:[-*]|\d+\.)\s|\|)/.test(line)) end();
    if (now) now.text += ` ${line.trim()}`;
    else now = { line: i + 1, text: line.trim() };
  });
  end();
  // the rest of the page would be read as code, and nobody would answer for it
  if (fence) out.push({ line: lines.length, text: 'a code block that never ends' });
  return out;
}
export const instructionId = (text) => createHash('sha1').update(text).digest('hex').slice(0, 8);

/** The answers of every instruction on these pages, and what is wrong with them. `list` has each with its entry; `away`:
 * the harness's answer names a tool that is not in this project, so nothing checks it here; `blind`: the tool is here and
 * looks at nothing yet, and `idle` says why, so the instruction is open. `has` says whether a tool is
 * there, for a reader that has the project's pages and not its tools (a map of the rules in another folder). */
export function procedureAnswers(
  root,
  pages,
  {
    before,
    beforeShared,
    isNew = () => false,
    runs = () => true,
    idle = new Map(),
    has = (tool) => existsSync(join(root, tool)),
  } = {},
) {
  const template = json(join(root, 'tools/rules-enforced.json'));
  const shared = template.procedures ?? {};
  const mine = json(join(root, 'docs/rules-enforced.json'));
  const own = mine.procedures ?? {};
  const problems = [],
    list = [],
    seen = new Set(),
    later = []; // shared checks that do not run here yet, each with the open step that brings it
  for (const file of pages)
    for (const { line, text } of instructionsOf(readFileSync(join(root, file), 'utf8'))) {
      const id = instructionId(text);
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = own[id] ?? shared[id];
      // F-173-T98: a shared answer whose tool this project does not have says nothing about this project
      const away = !own[id] && entry?.by === 'check' && !has(entry.check);
      // F-174-T06: an own check of the project, with a tool of its own, is another matter
      const why =
        entry?.by === 'check' && !away && (!own[id] || own[id].check === shared[id]?.check) ? idle.get(id) : '';
      list.push({ id, file, line, text, entry, ...(away && { away }), ...(why && { blind: why }) });
      const say = (what) => problems.push(`${file}:${line}: ${what} [${id}] ${text.slice(0, 110)}`);
      if (!entry) {
        say('nothing stands behind this instruction (docs/rules-enforced.json, "procedures"):');
        continue;
      }
      if (why)
        say(
          `its check looks at nothing here (${why}): switch it on, or answer { "by": "open", "step": "<the open step that does>", "why": "…" } in docs/rules-enforced.json, "procedures":`,
        );
      const said = own[id] && shared[id]?.by;
      if (said === 'check' && entry.by === 'open') {
        // F-173-T97: the truth about a shared check that does not run here yet; it switches nothing off
        const { check } = shared[id];
        const step = json(join(root, `docs/work/tasks/${entry.step}.json`));
        if (has(check) && runs(check) && !idle.get(id))
          say(`its check runs here: take this answer out, the harness's "check" is true:`);
        if (!step.status) say(`its step ${entry.step} does not exist:`);
        else if (['implemented', 'verified', 'closed'].includes(step.status))
          say(`${entry.step} is ${step.status}, and this is still open:`);
        later.push(id);
      } else if (said && said !== 'text' && entry.by !== 'check' && entry.by !== said)
        say(`the harness answers "${said}" for this instruction, and only a check may replace that:`);
      const part = entry.rest !== undefined || (entry.by === 'check' && entry.who !== undefined);
      if (part && !(words(entry.rest, 3) && words(entry.who, 2)))
        say('its check sees a part, and it names no rest, or nobody who judges it (rest, who):');
      else if (
        part &&
        !(/^whether /.test(entry.rest) && !/;|not (?:seen|asked)|only warns|are skipped/.test(entry.rest))
      )
        say('a rest says what somebody judges, as "whether …", and nothing about the check:');
      if (part && own[id] && shared[id]?.by === 'check' && !shared[id].rest)
        say('the harness checks this instruction in full, and here only a part is left:');
      if (entry.by === 'check') {
        // the harness's answers name its own tools, proven there; a project may not have the tool's part of the stack
        if (own[id] && !(entry.check && has(entry.check))) say(`its check ${entry.check} does not exist:`);
        else if (own[id] && !runs(entry.check)) say(`its check ${entry.check} never runs in CI:`);
      } else if (entry.by === 'judgement') {
        if (!words(entry.who, 2)) say('it names nobody who decides (who):');
      } else if (entry.by === 'text') {
        if (!words(entry.why, 3)) say('it says "no instruction" without a reason (why):');
      } else if (entry.by === 'open') {
        if (!words(entry.why, 3)) say('it is open without a word about the check to write (why):');
      } else say('by must be check, judgement, open or text:');
    }
  for (const [id, entry] of Object.entries(own))
    if (!seen.has(id))
      problems.push(`docs/rules-enforced.json: ${id}: its instruction is gone or reworded: ${entry.rule ?? ''}`);
  const left = Object.values(shared).filter((e) => e.by === 'open').length;
  if (left !== (template.openProcedures ?? 0))
    problems.push(
      `tools/rules-enforced.json: "openProcedures" says ${template.openProcedures ?? 0}, there are ${left}`,
    );
  const open = Object.values(own).filter((e) => e.by === 'open').length,
    allowed = mine.openProcedures ?? 0;
  if (open > allowed)
    problems.push(
      `docs/rules-enforced.json: ${open} open instruction(s), ${allowed} allowed: a new instruction comes with its check or with who judges it`,
    );
  if (open < allowed) problems.push(`docs/rules-enforced.json: lower "openProcedures" to ${open}`);
  const fresh = later.filter((id) => before?.procedures?.[id]?.by !== 'open').length;
  if (before && allowed > (before.openProcedures ?? 0) + fresh)
    problems.push(`docs/rules-enforced.json: "openProcedures" rose to ${allowed}: it only goes down`);
  // a new version too: only a page that main does not have may bring open instructions of its own
  const brought = list.filter((l) => !own[l.id] && l.entry?.by === 'open' && isNew(l.file)).length;
  if (beforeShared && (template.openProcedures ?? 0) > (beforeShared.openProcedures ?? 0) + brought)
    problems.push(`tools/rules-enforced.json: "openProcedures" rose to ${template.openProcedures}: it only goes down`);
  const here = list.filter((l) => !l.away);
  const away = list.length - here.length;
  const byOf = (l) => (l.blind ? 'open' : l.entry?.by);
  const count = (by, rest = false) =>
    here.filter((l) => byOf(l) === by && (!!l.entry.rest && !l.blind) === rest).length;
  return {
    problems,
    list,
    count: {
      instructions: seen.size,
      check: count('check'),
      part: count('check', true),
      judgement: count('judgement'),
      open: count('open'),
      text: count('text'),
      ...(away && { away }),
    },
  };
}
