#!/usr/bin/env node
// Safety rules always loaded; procedures loaded when needed (AGENTS, "Procedures: read before the task"). AGENTS.md
// holds every never and ask-first rule between <!-- safety:start --> and <!-- safety:end -->, and a trigger per
// procedure; the procedures live in their documents. This check fails when:
//   - AGENTS.md has no single safety block, or the block lacks its "Asks first:" or "Never:" rules;
//   - a procedure document states an ask-first or never rule (a sentence opening with the AGENTS labels "Asks first:"
//     or "Never:", or one saying the agent asks first) that is neither, as a whole sentence, in the safety block nor
//     cites it ("(AGENTS, …)" or "AGENTS, \"…\""). A procedure's own domain rules ("Never duplicate an ID") are
//     procedure: a rule about what the agent may do without asking is written with the labels, in AGENTS;
//   - a link from AGENTS.md to a local document does not resolve (a trigger pointing nowhere loads nothing).
// F-173-T02: and each rule of AGENTS.md and docs/agents/areas/*.md has something behind it, or it fails. There is no
// setting to switch this on. The answers stand in tools/rules-enforced.json (the harness's rules, a copied file) and
// docs/rules-enforced.json (the project's own), by the rule's id (its text; a reworded rule is a new one):
//   { by: "check", check, proof, setting? }  what refuses a breach: a package script, or a test or tool file,
//       that CI reaches (not commented out, `if: false`, `continue-on-error` or `|| true`); proof is the test that breaks
//       the rule and sees the refusal ("harness" for one kept there); setting is a .harness.json key the check needs
//   { by: "judgement", who }  no machine can decide it: the reviewer, the owner or the permission block that does
//   { by: "open", step }      nothing yet: the step that will answer, itself still open. "open" in the project's file is
//       how many there may be; it only goes down
//   { by: "text", why }       a fact or a link, not a rule
// `--write` adds the entries still to fill in to docs/rules-enforced.json and keeps the others, `--list` every rule with its answer. Test files that a script runs
// without naming them: rules.tests in .harness.json, { "<folder>/": "<script>" }.
// F-173-T21: a skill (skills/, .claude/skills/) or an agent (.claude/agents/) says what in it needs judgement, in a line
// `Judgement: …` or its `metadata.judgement`; without it, it is a script or a check.
// It warns when AGENTS.md is longer than rules.maxLines (default 200): move procedure detail out, never a rule.
// Settings: .harness.json "rules": { agents?: "AGENTS.md", procedures?: ["docs/BACKLOG-RULES.md", "docs/backlog/*.md",
// "docs/agents/*.md"],
// maxLines?: 200 }.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { idleRules, instructionProblems } from './check-instructions.mjs';
import { procedureAnswers } from './procedures.mjs';
import {
  decision,
  hiddenCopies,
  loosened,
  prose as looseRules,
  changedCopies,
  putOff,
  stopsLanders,
  withoutLook,
} from './tighter.mjs';
import { reached, runsPython, triggers } from './ci-commands.mjs';

export const START = '<!-- safety:start -->',
  END = '<!-- safety:end -->';
const norm = (s) => s.replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
// the sentences of a document's prose (code blocks and inline code left out), with their line numbers
function sentences(text) {
  const out = [];
  let fence = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) {
      fence = !fence;
      return;
    }
    if (fence) return;
    for (const s of line.replace(/`[^`\n]*`/g, '').split(/(?<=[.!?])\s+(?=[A-Z*])/))
      if (s.trim()) out.push({ line: i + 1, text: s.trim() });
  });
  return out;
}
// an ask-first or never rule about what the agent may do, as AGENTS words them
// (quoted text, such as a section title, names a rule; it does not state one)
export const isAuthorityRule = (s) => {
  const text = s.text.replace(/"[^"]*"|“[^”]*”/g, '');
  return (
    /^\s*(?:[-*]\s+)?\**(?:Asks? first|Never)\**:/i.test(text) ||
    /\b(?:agents?|it|you)\s+(?:must\s+)?asks?\s+(?:the\s+(?:user|owner)\s+)?(?:first|before)\b/i.test(text) ||
    /\bask(?:s)?\s+(?:the\s+(?:user|owner)\s+)?first\b/i.test(text)
  );
};

const glob = (root, pattern) => {
  if (!pattern.includes('*')) return existsSync(join(root, pattern)) ? [pattern] : [];
  const dir = dirname(pattern),
    re = new RegExp(
      `^${pattern
        .slice(dir === '.' && !pattern.startsWith('./') ? 0 : dir.length + 1)
        .replace(/[\\^$.|?+()[\]{}]/g, '\\$&')
        .replace(/\*/g, '[^/]*')}$`,
    );
  return existsSync(join(root, dir))
    ? readdirSync(join(root, dir))
        .filter((f) => re.test(f))
        .map((f) => (dir === '.' ? f : `${dir}/${f}`))
        .sort()
    : [];
};

/** Each list item of a note, on one line, code blocks left out. */
export function rulesOf(text) {
  const out = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    if (/^\s*(?:[-*]|\d+\.)\s/.test(line)) out.push(line.trim().replace(/^(?:[-*]|\d+\.)\s+/, ''));
    else if (out.length && /^\s+\S/.test(line)) out[out.length - 1] += ` ${line.trim()}`;
  }
  // a line that only points to pages rules nothing
  return out.filter(
    (r) =>
      r
        .replace(/\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/^[^:]{0,40}:/, '')
        .match(/\p{L}{2,}/u) || !/\]\(/.test(r),
  );
}
export const ruleId = (rule) =>
  createHash('sha1')
    .update(rule.replace(/\s*<!-- project -->\s*/, '').trim())
    .digest('hex')
    .slice(0, 8);

const json = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

const TEST_FILE =
  /(?:^|\/)(?:tests?|e2e|specs?|__tests__)\/|[._-](?:test|spec|browser|e2e)\.|(?:^|\/)test-|(?:^|\/)test_[^/]*\.py$|_test\.py$/i;
const FINISHED = ['implemented', 'verified', 'closed'];
/** A reason or a name in words, not a mark that fills the field. */
const words = (text, n) => (String(text ?? '').match(/\p{L}{2,}/gu) ?? []).length >= n;

const git = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
/** A JSON file as the default branch has it; null when it is new, or the branch is not here. */
const onMain = (root, path, branch = 'main') => {
  const r = git(root, 'show', `origin/${branch}:./${path}`);
  try {
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
};

/** Is this page written by a tool of this project? Its first line names the tool, and the tool names the page. */
const writtenBy = (root, page) => {
  const tool = readFileSync(join(root, page), 'utf8').match(
    /^<!--\s*(?:generated|written) by `?([\w./-]+\.m?[jt]s)\b/i,
  )?.[1];
  return !!tool && existsSync(join(root, tool)) && readFileSync(join(root, tool), 'utf8').includes(page);
};

/** The pages that hold a project's rules: AGENTS.md, and docs/agents/areas*.md and areas/. */
const ruleFiles = (root, agentsPath) => {
  const pages = (dir, named) =>
    (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : [])
      .filter((f) => named.test(f))
      .sort()
      .map((f) => `${dir}/${f}`);
  return [agentsPath, ...pages('docs/agents', /^areas.*\.md$/), ...pages('docs/agents/areas', /\.md$/)];
};

/** What stands behind each rule, and what is wrong with the answers. */
export function enforced(root, stamp = {}, agentsPath = 'AGENTS.md') {
  const scripts = json(join(root, 'package.json'))?.scripts ?? {};
  const { run, names } = reached(root, scripts, stamp);
  const files = ruleFiles(root, agentsPath);
  const given = json(join(root, 'tools/rules-enforced.json')) ?? {};
  const shared = given.rules ?? {};
  const own = json(join(root, 'docs/rules-enforced.json')) ?? {};
  const same = (a, b) => a && a.check === b.check && a.by === b.by;
  // a harness rule in the project's own words (its library's name): the same bold name, and the harness's answer
  const name = (rule) => String(rule ?? '').match(/^\*\*[^*]+\*\*/)?.[0];
  const likes = (entry, rule) => {
    const model = entry?.like && shared[entry.like];
    return model && name(rule) && name(rule) === name(model.rule) && same(model, entry) ? entry.like : null;
  };
  const problems = [],
    list = [],
    seen = new Set();
  const named = (path) =>
    Object.entries(stamp.rules?.tests ?? {}).some(([folder, script]) => path.startsWith(folder) && names.has(script));
  const runs = (path) => {
    if (path in scripts) return names.has(path);
    // a Python test file: what a run of pytest or unittest takes, from the folder it runs in (F-173-T95)
    if (/\.py$/.test(path))
      return (
        named(path) ||
        run.split('\n').some((line) => runsPython(line, path) ?? line.replace(/\s#.*$/, '').includes(path))
      );
    if (run.includes(path)) return true;
    const patterns = [...run.matchAll(/[\w./-]*\*[\w./*-]*/g)].map(([p]) => p.replace(/^\.\//, ''));
    const glob = (p) =>
      new RegExp(
        `^${p
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*\*\/?/g, '\u0000')
          .replace(/\*/g, '[^/]*')
          .replaceAll('\u0000', '.*')}$`,
      );
    if (patterns.some((p) => glob(p).test(path))) return true;
    return named(path);
  };
  const setting = (key) => key.split('.').reduce((at, k) => at?.[k], stamp) !== undefined;
  for (const file of files) {
    if (!existsSync(join(root, file))) continue;
    for (const rule of rulesOf(readFileSync(join(root, file), 'utf8'))) {
      const id = ruleId(rule);
      const entry = own.rules?.[id] ?? shared[id];
      const say = (text) => problems.push(`${file}: ${text} [${id}] ${rule.slice(0, 110)}`);
      list.push({ id, file, rule, entry });
      if (seen.has(id)) continue;
      seen.add(id);
      if (
        own.rules?.[id] &&
        shared[id]?.by === 'check' &&
        scripts[shared[id].check] &&
        !same(shared[id], entry) &&
        entry.by !== 'check'
      )
        say('the harness has a check for this rule, and the answer here is weaker:');
      if (!entry)
        say('nothing stands behind this rule (docs/rules-enforced.json; node tools/check-rules.mjs --write):');
      else if (entry.by === 'check') {
        const { check = '', proof } = entry;
        if (!(check in scripts) && !(check && existsSync(join(root, check)))) say(`its check ${check} does not exist:`);
        else if (!runs(check)) say(`its check ${check} never runs in CI:`);
        if (/^\.github\//.test(check)) say('a workflow is no check: name the script it runs:');
        if (!proof) say('no test shows that it refuses a breach (proof):');
        else if (proof === 'harness' && own.rules?.[id] && !same(shared[id], entry) && !likes(entry, rule))
          say('"harness" is the proof of the harness\'s own answers only:');
        else if (proof !== 'harness') {
          if (!TEST_FILE.test(proof)) say('a check is no proof of itself: name the test that breaks the rule:');
          if (!existsSync(join(root, proof))) say(`its proof ${proof} does not exist:`);
          else if (!runs(proof)) say(`its proof ${proof} never runs in CI:`);
        }
        if (entry.setting && !setting(entry.setting)) say(`its check needs ${entry.setting} in .harness.json:`);
      } else if (entry.by === 'judgement') {
        if (!words(entry.who, 2)) say('it names nobody who decides (who):');
      } else if (entry.by === 'open') {
        // the harness's own open steps are the harness's (test:records there looks at them): the same number is another step here
        const mine = own.rules?.[id] && json(join(root, `docs/work/tasks/${entry.step}.json`));
        const task = mine || null;
        if (own.rules?.[id] && !task) say(`its step ${entry.step} does not exist:`);
        else if (task && FINISHED.includes(task.status))
          say(`${entry.step} is ${task.status}, and this rule is still open:`);
      } else if (entry.by === 'text') {
        if (shared[id] && shared[id].by !== 'text') say('the harness says this is a rule:');
        else if (own.rules?.[id] && !words(entry.why, 3)) say('it says "no rule" without a reason (why):');
      } else say('by must be check, judgement, open or text:');
    }
  }
  for (const [id, entry] of Object.entries(own.rules ?? {}))
    if (!seen.has(id))
      problems.push(`docs/rules-enforced.json: ${id}: its rule is gone or reworded: ${entry.rule ?? ''}`);
  const count = (by) => new Set(list.filter((l) => l.entry?.by === by).map((l) => l.id)).size;
  const reworded = new Set(list.map((l) => likes(l.entry, l.rule)));
  for (const id of given.expected ?? [])
    if (!seen.has(id) && !reworded.has(id) && !String(own.without?.[id] ?? '').trim())
      problems.push(
        `${agentsPath}: a rule of the harness is gone or reworded [${id}] ${shared[id]?.rule ?? ''}: take it back, or say why in "without" (docs/rules-enforced.json)`,
      );
  for (const [path, answers] of [
    ['tools/rules-enforced.json', given],
    ['docs/rules-enforced.json', own],
  ]) {
    const n = Object.values(answers.rules ?? {}).filter((e) => e.by === 'open').length;
    const allowed = answers.open ?? 0;
    if (n > allowed) problems.push(`${path}: ${n} open rule(s), ${allowed} allowed: a new rule comes with its check`);
    if (n < allowed) problems.push(`${path}: ${n} open rule(s): lower "open" to ${n}`);
  }
  const before = onMain(root, 'docs/rules-enforced.json', stamp.defaultBranch);
  if (before && (own.open ?? 0) > (before.open ?? 0))
    problems.push(
      `docs/rules-enforced.json: "open" rose from ${before.open ?? 0} to ${own.open}: it only goes down, a new rule comes with its check`,
    );
  return {
    problems,
    list,
    runs,
    summary: `${seen.size} rules: ${count('check')} checked, ${count('judgement')} for judgement, ${count('open')} open${count('text') ? `, ${count('text')} no rule` : ''}`,
  };
}

/** Workflows that run by the clock or after a merge: nobody sees one fail unless "mainWorkflows" names it. */
const unwatched = (root, watched) => {
  const dir = join(root, '.github/workflows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => {
    if (!/\.ya?ml$/.test(f) || watched.includes(f)) return false;
    const text = readFileSync(join(dir, f), 'utf8').replaceAll('\r', '');
    const by = triggers(text.split('\n').filter((l) => !/^\s*#/.test(l)));
    const onTag = /^\s*push:\s*\n\s*tags:/m.test(text) && !/^\s*branches:/m.test(text);
    return by.includes('schedule') || (by.includes('push') && !onTag);
  });
};

/**
 * F-173-T03: checks of the harness that are there and switched off. Each is on, or "off" in .harness.json says why:
 * { "<setting or check:script>": { "reason": "…", "step"?: the open step that switches it on } }.
 */
export function dormant(root, stamp) {
  const scripts = json(join(root, 'package.json'))?.scripts ?? {};
  const { names } = reached(root, scripts, stamp);
  const given = json(join(root, 'tools/harness-files.json'));
  const angular = (stamp.stacks ?? []).includes('angular');
  const coverage = stamp.coverage && typeof stamp.coverage === 'object';
  const on = {
    'audit.dependencies': stamp.audit?.dependencies === 'enforce',
    sourceSize: !!stamp.sourceSize,
    mainWorkflows: Array.isArray(stamp.mainWorkflows) && !unwatched(root, stamp.mainWorkflows).length,
    // which repositories derive from this one: [] when none does (a master never waits on them)
    'workItems.derivedRepositories': !stamp.workItems?.enabled || stamp.workItems.derivedRepositories !== undefined,
    'audit.enforce': !stamp.audit || stamp.audit.enforce === true,
    'reviews.token': !!stamp.reviews?.token,
    'reviews.architecture': !!stamp.reviews?.architecture,
    'reviews.skills': !!stamp.reviews?.skills,
    'workItems.categoryRequired': !stamp.workItems?.enabled || stamp.workItems.categoryRequired === true,
    coverage: !!coverage,
    ...(coverage && { 'coverage.enforce': stamp.coverage.enforce === true }),
    ...(angular && {
      'conventions.pureDirs': (stamp.conventions?.pureDirs ?? []).length > 0,
      'docs/entities.json': existsSync(join(root, 'docs/entities.json')),
    }),
  };
  // a bundle (check:fast) is as good as its parts: each of them has its own line here
  const bundle = (command) => /^npm (?:run|test)\b[^&|;]*(?:&& npm (?:run|test)\b[^&|;]*)+$/.test(command);
  for (const [setting, script] of [
    ['audit.dependencies', 'deps:audit'],
    ['sourceSize', 'check:source-sizes'],
  ])
    if (on[setting] && given && !names.has(script)) on[script] = false;
  if (stamp.sourceSize?.maxLines > 1000) on.sourceSize = false; // a budget nothing reaches is none
  for (const [name, command] of Object.entries(scripts))
    // check:harness reads the template's clone, which CI has not; what CI can see of it is changedCopies, below
    if (/^(?:check:|lint$|format:check$)/.test(name) && name !== 'check:harness' && !bundle(command))
      on[name] = names.has(name);
  // a check that every project of these stacks has, and this one not even as a script
  for (const name of [...(given?.checks?.core ?? []), ...(stamp.stacks ?? []).flatMap((s) => given?.checks?.[s] ?? [])])
    if (!(name in scripts)) on[name] = false;
  const off = stamp.off ?? {};
  const problems = [];
  const say = (text) => problems.push(`.harness.json: ${text}`);
  for (const [key, is] of Object.entries(on)) {
    const why = off[key];
    if (is) {
      if (why) say(`${key} is on: take it out of "off"`);
      continue;
    }
    if (!String(why?.reason ?? '').trim()) {
      say(
        `${key} is switched off, and nothing says why: switch it on${key === 'mainWorkflows' ? `, naming ${unwatched(root, stamp.mainWorkflows ?? []).join(', ') || 'none ([])'}` : ''}, or write "off": { "${key}": { "reason": "…" } }`,
      );
      continue;
    }
    if (why.step === undefined) {
      if (!decision(why))
        say(
          `${key} is off without an end: name the open "step" that switches it on, or why in words and who "decided" on which day that it stays off`,
        );
      continue;
    }
    const task = json(join(root, `docs/work/tasks/${why.step}.json`));
    if (!task) say(`${key} is off until ${why.step}, but ${why.step} does not exist`);
    else if (FINISHED.includes(task.status)) say(`${why.step} is ${task.status}, and ${key} is still off`);
  }
  for (const key of Object.keys(off))
    if (!(key in on) && !given?.core?.includes(key)) say(`"off" names ${key}, which is no check here`);
  return problems;
}

/** F-173-T03: the lines of the harness's safety block, by id, each still there; any other carries the project's mark. */
function safetyLines(text, safety, agentsPath) {
  if (!safety) return [];
  const lines = rulesOf(text.slice(text.indexOf(START) + START.length, text.indexOf(END)));
  const ids = new Set(lines.map(ruleId));
  return [
    ...safety
      .filter((id) => !ids.has(id))
      .map(
        (id) => `${agentsPath}: a line of the harness's safety block is gone or reworded [${id}]: copy the block again`,
      ),
    ...lines
      .filter((l) => !safety.includes(ruleId(l)) && !l.includes('<!-- project -->'))
      .map(
        (l) =>
          `${agentsPath}: safety line that is neither the harness's nor marked <!-- project -->: ${l.slice(0, 90)}`,
      ),
  ];
}

/** F-173-T05: a copied file is the harness's own (its hash is in tools/harness-files.json), or a fork with its reason. */
// F-173-T21: script first
function withoutJudgement(root) {
  const skills = ['skills', '.claude/skills'].flatMap((dir) =>
    existsSync(join(root, dir)) ? readdirSync(join(root, dir)).map((name) => `${dir}/${name}/SKILL.md`) : [],
  );
  return [...skills, ...glob(root, '.claude/agents/*.md')]
    .filter((file) => existsSync(join(root, file)))
    .filter((file) => !/^\s*["*_]*judgement["*_]*:["*_\s]*\S.{14,}/im.test(readFileSync(join(root, file), 'utf8')))
    .map(
      (file) =>
        `${file} says nothing that needs judgement: make it a script or a check, or write "Judgement: …" (AGENTS, "Script first")`,
    );
}

/** F-173-T04: a bug step this branch finishes names a test that exists, or says why none can show the bug. */
export function bugsWithoutTest(root, branch = 'main') {
  const base = `origin/${branch}`;
  const folder = 'docs/work/tasks';
  if (git(root, 'rev-parse', '-q', '--verify', `${base}^{commit}`).status !== 0)
    return process.env.GITHUB_ACTIONS && existsSync(join(root, folder))
      ? [`${base} is not in this checkout, so no finished bug can be compared: fetch-depth: 0 in this job's checkout`]
      : [];
  const done = (t) => FINISHED.includes(t?.status);
  const changed = [
    ...git(root, 'diff', '--name-only', '--relative', base, '--', folder).stdout.split('\n'),
    ...git(root, 'ls-files', '--others', '--exclude-standard', '--', folder).stdout.split('\n'),
  ].filter((f) => /\/B-\d+-T\d+\.json$/.test(f));
  const problems = [];
  for (const file of new Set(changed)) {
    const task = json(join(root, file));
    if (!done(task)) continue;
    const before = git(root, 'show', `${base}:./${file}`);
    try {
      if (before.status === 0 && done(JSON.parse(before.stdout))) continue;
    } catch {
      // unreadable there: judged as new here
    }
    const text = JSON.stringify(task);
    const tests = text.match(/[\w@./-]+\.[a-z]{2,4}\b/g) ?? [];
    const none = /No test:([^"]*)/.exec(text)?.[1];
    if (words(none, 4) && !putOff(none)) continue;
    if (tests.some((p) => TEST_FILE.test(p) && existsSync(join(root, p.replace(/^\.\//, ''))))) continue;
    problems.push(
      `${file}: ${task.id}: a repaired bug names the test that keeps it repaired (its path, in acceptance or evidence), or "No test: why none can show it"`,
    );
  }
  return problems;
}

export function checkRules(root) {
  let stamp = {};
  try {
    stamp = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')) ?? {};
  } catch {
    /* no stamp: defaults; one that is no JSON is refused below */
  }
  const cfg = stamp.rules ?? {},
    agentsPath = cfg.agents ?? 'AGENTS.md',
    maxLines = cfg.maxLines ?? 200;
  const problems = [],
    warnings = [];
  if (!existsSync(join(root, agentsPath)))
    return { problems: [`${agentsPath} is missing`], unanswered: [], list: [], summary: '', warnings, procedures: [] };
  const agents = readFileSync(join(root, agentsPath), 'utf8');
  const starts = agents.split(START).length - 1,
    ends = agents.split(END).length - 1;
  let block = '';
  if (starts !== 1 || ends !== 1 || agents.indexOf(END) < agents.indexOf(START))
    problems.push(`${agentsPath}: needs one ${START} … ${END} block holding the never and ask-first rules`);
  else {
    block = agents.slice(agents.indexOf(START), agents.indexOf(END));
    for (const label of ['Asks first:', 'Never:'])
      if (!block.includes(label)) problems.push(`${agentsPath}: the safety block has no "${label}" rules`);
  }
  // the block's rules as whole sentences and list items, so a fragment of one never counts as the rule
  const safe = new Set(
    sentences(block)
      .flatMap((s) => [s.text, ...s.text.split(/;\s*/)])
      .map((x) =>
        norm(x)
          .replace(/^[-*]\s+/, '')
          .replace(/^(?:asks? first|never):\s*/, ''),
      ),
  );
  const cites = (text) => /\(AGENTS\b|\bAGENTS(?:\.md)?,\s*["“]/.test(text);
  const procedures = [
    ...new Set(
      (cfg.procedures ?? ['docs/BACKLOG-RULES.md', 'docs/backlog/*.md', 'docs/agents/*.md']).flatMap((p) =>
        glob(root, p),
      ),
    ),
  ].filter((p) => p !== agentsPath);
  for (const file of procedures) {
    for (const s of sentences(readFileSync(join(root, file), 'utf8'))) {
      if (!isAuthorityRule(s) || cites(s.text)) continue;
      const rule = norm(s.text)
        .replace(/^[-*]\s+/, '')
        .replace(/^(?:asks? first|never):\s*/, '');
      if (safe.has(rule)) continue;
      problems.push(
        `${file}:${s.line}: an ask-first or never rule only a procedure holds: "${s.text.slice(0, 100)}". Put it in the ${agentsPath} safety block (the procedure may cite it: "AGENTS, …")`,
      );
    }
  }
  const prose = agents.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const [, url] of prose.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g))
    if (!/^[a-z]+:/.test(url) && !existsSync(normalize(join(root, dirname(agentsPath), url))))
      problems.push(`${agentsPath}: the link ${url} leads nowhere`);
  const lines = agents.split('\n').length;
  if (lines > maxLines)
    warnings.push(
      `${agentsPath} has ${lines} lines (rules.maxLines ${maxLines}): move procedure detail to its document and leave a trigger; never move a rule`,
    );
  const { problems: unanswered, list, summary, runs } = enforced(root, stamp, agentsPath);
  unanswered.push(
    ...safetyLines(
      readFileSync(join(root, agentsPath), 'utf8'),
      json(join(root, 'tools/rules-enforced.json'))?.safety,
      agentsPath,
    ),
    ...(existsSync(join(root, '.harness.json'))
      ? [
          ...stopsLanders(root),
          ...withoutLook(root, (w) => warnings.push(w)),
          ...dormant(root, stamp),
          ...changedCopies(root, stamp),
          ...hiddenCopies(root, stamp, Object.keys(json(join(root, 'tools/harness-files.json'))?.files ?? {})),
          ...loosened(root, stamp),
        ]
      : []),
    ...ruleFiles(root, agentsPath).flatMap((f) =>
      looseRules(readFileSync(join(root, f), 'utf8'), json(join(root, 'tools/rules-enforced.json'))?.prose ?? []).map(
        (p) => `${f}: ${p}`,
      ),
    ),
    ...withoutJudgement(root),
    ...bugsWithoutTest(root, stamp.defaultBranch),
  );
  // the rule pages have answers of their own; a page its tool writes and the notes of one release hold no lasting instruction
  const rulePages = ruleFiles(root, agentsPath);
  const lasting = procedures.filter(
    (f) => !rulePages.includes(f) && !f.startsWith('docs/apply/') && !writtenBy(root, f),
  );
  const steps = procedureAnswers(root, lasting, {
    before: onMain(root, 'docs/rules-enforced.json', stamp.defaultBranch),
    beforeShared: onMain(root, 'core/tools/rules-enforced.json', stamp.defaultBranch),
    isNew: (page) => git(root, 'cat-file', '-e', `origin/${stamp.defaultBranch ?? 'main'}:./${page}`).status !== 0,
    runs,
    idle: idleRules(root, stamp),
  });
  unanswered.push(...steps.problems, ...instructionProblems(root, stamp, { warn: (w) => warnings.push(w) }));
  return { problems, unanswered, list, summary, warnings, procedures, steps };
}

// run as a script (also through a symlinked folder), not imported
const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { problems, unanswered, list, summary, warnings, procedures, steps } = checkRules(root);
  if (process.argv.includes('--write')) {
    const path = join(root, 'docs/rules-enforced.json');
    const own = json(path) ?? { version: 1, open: 0, rules: {} };
    const missing = list.filter((l) => !l.entry);
    for (const l of missing) own.rules[l.id] = { rule: l.rule.slice(0, 80), by: '' };
    const unsaid = steps.list.filter((l) => !l.entry);
    if (unsaid.length) own.procedures ??= {};
    for (const l of unsaid) own.procedures[l.id] = { rule: l.text.slice(0, 80), by: '' };
    writeFileSync(path, `${JSON.stringify(own, null, 2)}\n`);
    console.log(`docs/rules-enforced.json: ${missing.length + unsaid.length} entries to fill in.`);
    process.exit(0);
  }
  if (process.argv.includes('--list')) {
    for (const { id, file, rule, entry } of list)
      console.log(
        `${id} ${(entry?.by ?? 'NOTHING').padEnd(9)} ${entry?.check ?? entry?.who ?? entry?.step ?? ''} | ${file}: ${rule.slice(0, 90)}`,
      );
    process.exit(0);
  }
  for (const w of warnings) console.log(process.argv.includes('--github') ? `::warning title=Rules::${w}` : `! ${w}`);
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`${problems.length} rule placement problem(s); see AGENTS.md, "Procedures: read before the task".`);
    process.exitCode = 1;
  }
  if (unanswered.length) {
    console.error(unanswered.join('\n'));
    console.error(
      `${unanswered.length} problem(s) with what stands behind the rules (docs/agents/rule-review.md, "What stands behind a rule").`,
    );
    process.exitCode = 1;
  }
  const n = steps.count;
  console.log(
    `${summary}. Procedures: ${n.instructions} instructions: ${n.check} checked, ${n.part} in part, ${n.judgement} for judgement, ${n.open} open, ${n.text} no instruction${n.away ? `, ${n.away} not here (its tool is not in this project)` : ''}.`,
  );
  if (process.exitCode) process.exit();
  console.log(
    `Rules: the safety block holds the never and ask-first rules; ${procedures.length} procedure document(s) add none of their own; every AGENTS link resolves.`,
  );
}
