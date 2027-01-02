// F-173: what a change makes looser. A check that is gone, an exception that is new, a review nobody has to do any more
// and a bug closed without its test all pass every other check, because each reads only the files as they are now. This
// one compares them with the default branch. check-rules.mjs runs it. A person may decide to loosen one:
// .harness.json "loosened": { "<what the message names>": { "reason": "…", "decided": "YYYY-MM-DD, who" } }
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { closedWithoutProof, putOff } from './finished-steps.mjs';
import { landingProblem } from './landing-service.mjs';

export { closedWithoutProof, putOff };

const words = (text, n) => (String(text ?? '').match(/\p{L}{2,}/gu) ?? []).length >= n;
/** A decision: why, in words, and when it was taken and by whom. */
export const decision = (d) =>
  words(d?.reason, 3) && /\b20\d\d-\d\d-\d\d\b/.test(d?.decided ?? '') && words(d.decided, 1);
const names = (value) =>
  (Array.isArray(value) ? value : Object.keys(value ?? {})).map((v) => {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return String(v[0]); // [folder, what it may import]
    return v?.file ? [v.file, v.kind ?? v.name].filter(Boolean).join(' ') : (v?.name ?? JSON.stringify(v));
  });

// settings that hold exceptions, and settings that hold duties
const EXCEPTIONS = [
  'conventions.tokenFiles',
  'conventions.literalColours',
  'conventions.uiReconciled.exceptions',
  'unused.ignore',
  'unused.allow',
  'private.allow',
  'private.places',
  'forked',
  'off',
];
const FILES = EXCEPTIONS.slice(0, 6); // those that name files
const DUTIES = [
  'reviews',
  'coverage.folders',
  'conventions.sourceDirs',
  'conventions.pureDirs',
  'copied',
  'audit.areas',
];
// a project may have its own entries in it: it is then in "adapted" (docs/apply/write-tools.md)
const DEPENDABOT = 'core/.github/dependabot.yml';
const FIXED = [
  'coverage.baseline',
  'coverage.summary',
  'audit.enforce',
  'audit.dependencies',
  'coverage.enforce',
  'defaultBranch',
  'protectedTags',
  'workItems.enabled',
  'workItems.categoryRequired',
  'workItems.derivedRepositories',
];
// what a setting is when nobody wrote it
const DEFAULTS = { defaultBranch: 'main', 'coverage.baseline': 'docs/agents/coverage.json' };
// numbers that may fall and not grow; one that is new is no more than a quarter of a year, or 1,000 lines
const NUMBERS = [
  'audit.days',
  'reviews.token.days',
  'reviews.architecture.days',
  'reviews.skills.days',
  'coverage.drop',
  'sourceSize.maxLines',
];
const tighter = (key, was, is) =>
  is === true ||
  is === 'enforce' ||
  (key === 'workItems.derivedRepositories' &&
    (is === '*' || (Array.isArray(was) && Array.isArray(is) && was.every((x) => is.includes(x)))));
const at = (stamp, key) => key.split('.').reduce((v, k) => v?.[k], stamp);

/** What `now` (.harness.json and package scripts) allows that `before` did not. */
export function looser(before, now) {
  const found = [];
  const say = (what, text) => {
    if (!decision(now.stamp.loosened?.[what])) found.push(`${what}: ${text}`);
  };
  for (const key of EXCEPTIONS) {
    const [old, is] = [names(at(before.stamp, key)), names(at(now.stamp, key))];
    // a listed file that moved keeps its place: as many new names as old ones whose file is gone
    let moved =
      now.exists && FILES.includes(key) ? old.filter((n) => !is.includes(n) && !now.exists(n.split(' ')[0])).length : 0;
    for (const name of is)
      if (!old.includes(name) && moved-- <= 0) say(`${key} ${name}`, 'a new exception; the list only gets shorter');
  }
  const counts = (stamp) => new Map((stamp.private?.allow ?? []).map((a) => [`${a.file} ${a.kind}`, a.count]));
  const allowed = counts(before.stamp);
  for (const [name, n] of counts(now.stamp))
    if (allowed.has(name) && n > allowed.get(name))
      say(`private.allow ${name}`, `allowed ${allowed.get(name)}, allows ${n}`);
  const imports = new Map((before.stamp.conventions?.pureDirs ?? []).map(([dir, may]) => [dir, may ?? []]));
  for (const [dir, may] of now.stamp.conventions?.pureDirs ?? [])
    for (const name of imports.has(dir) ? (may ?? []) : [])
      if (!imports.get(dir).includes(name)) say(`conventions.pureDirs ${dir}`, `may import ${name} now`);
  for (const key of NUMBERS) {
    const [was, is] = [at(before.stamp, key), at(now.stamp, key)];
    if (is !== undefined && is > (was ?? (key === 'sourceSize.maxLines' ? 1000 : 90)))
      say(key, `was ${was ?? 'not set'}, is ${is}`);
  }
  // F-173-T78: none is allowed where no count is set; a project writes its first count with the change that brings the check
  const [facts, factsNow] = [before, now].map(({ stamp }) => at(stamp, 'facts.twice') ?? 0);
  if ('check:facts' in before.scripts && factsNow > facts)
    say('facts.twice', `was ${at(before.stamp, 'facts.twice') ?? 'not set'}, is ${factsNow}`);
  const [hours, hoursNow] = [before, now].map(({ stamp }) => at(stamp, 'rules.stepHours.limit'));
  if (Number.isFinite(hours) && !(Number.isFinite(hoursNow) && hoursNow <= hours))
    say('rules.stepHours.limit', `was ${hours}, is ${JSON.stringify(hoursNow) ?? 'gone'}`);
  for (const key of DUTIES) {
    const left = names(at(now.stamp, key));
    for (const name of names(at(before.stamp, key)))
      if (!left.includes(name) && !(key === 'copied' && [now.stamp.adapted?.[name]].flat().includes(DEPENDABOT)))
        say(`${key} ${name}`, 'gone from .harness.json');
  }
  if (at(before.stamp, 'landing.mergeCheck') && !at(now.stamp, 'landing.mergeCheck'))
    say('landing.mergeCheck', 'gone from .harness.json, so the lander asks nobody before it merges');
  for (const key of FIXED) {
    const [was, is] = [before, now].map(({ stamp }) => at(stamp, key) ?? DEFAULTS[key]);
    if (was !== undefined && was !== false && !tighter(key, was, is) && JSON.stringify(was) !== JSON.stringify(is))
      say(key, `was ${JSON.stringify(was)}, is ${JSON.stringify(is)}`);
  }
  for (const name of Object.keys(before.scripts))
    if (
      /^(?:check:|lint$|format:check$|deps:audit$)/.test(name) &&
      !(name in now.scripts) &&
      !Object.values(now.scripts).includes(before.scripts[name])
    )
      say(name, 'this check was in package.json and is gone');
  for (const [id, e] of Object.entries(before.answers ?? {})) {
    const is = now.answers?.[id];
    if (e.by === 'check' && is && is.by !== 'check')
      say(`rule ${id}`, `had a check, and is "${is.by}" now: ${e.rule ?? ''}`);
  }
  for (const [what, d] of Object.entries(now.stamp.loosened ?? {}))
    if (!decision(d)) found.push(`loosened ${what}: needs a "reason" in words and "decided": the day and who`);
  return found;
}

/** A harness file that is here under its own name and neither copied nor forked: nothing would see it change. */
export function hiddenCopies(root, stamp, sources) {
  if (stamp.template?.path === '.') return []; // the harness itself
  const named = new Set([
    ...Object.keys(stamp.copied ?? {}),
    ...Object.keys(stamp.forked ?? {}),
    ...Object.keys(stamp.adapted ?? {}),
  ]);
  return sources
    .map((s) => s.replace(/^[^/]+\//, ''))
    .filter((path) => /^tools\/.*\.m?js$/.test(path) && !named.has(path) && existsSync(join(root, path)))
    .filter((path) => !words(stamp.off?.[`core/${path}`]?.reason, 2))
    .map(
      (path) =>
        `.harness.json: ${path} is a file of the harness (${basename(path)}) and in neither "copied" nor "forked"`,
    );
}

/** Sentences of the rules file that rule and stand outside a list, where no answer is asked for them. */
export function prose(text, known) {
  const RULES = /\b(?:must(?: not)?|never|do not|don't|may not|is refused|asks? first)\b/i;
  let fence = false;
  let list = false;
  return text.split('\n').flatMap((line, i) => {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence || !line.trim()) {
      list = false;
      return [];
    }
    if (/^\s*(?:[-*]|\d+\.)\s/.test(line)) list = true;
    if (list || /^#|^<!--/.test(line)) return [];
    if (/^\*\*[^*]+\*\*$/.test(line.trim()) && !/\b(?:must|never|do not|don't|may not)\b/i.test(line)) return []; // a heading
    return RULES.test(line) && !known.includes(line.trim())
      ? [
          `line ${i + 1} rules outside a list, so nothing asks what stands behind it: make it a list item: ${line.trim().slice(0, 90)}`,
        ]
      : [];
  });
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
/** The branch a change goes to, as the clone knows it; the changed .harness.json does not choose it. */
export function baseOf(git, named) {
  const has = (ref) => git('rev-parse', '-q', '--verify', `${ref}^{commit}`).status === 0;
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD').stdout?.trim().replace('refs/remotes/', '');
  return [head, 'origin/main', 'origin/master', `origin/${named ?? 'main'}`].find((ref) => ref && has(ref));
}

/** All of it for one project; [] where no default branch is here or the harness is new on it. */
export function loosened(root, stamp) {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const ref = baseOf(git, stamp.defaultBranch);
  if (!ref)
    return process.env.CI && git('remote', 'get-url', 'origin').status === 0
      ? [
          'the default branch is not here, so nothing sees what gets looser: fetch it before check:rules (fetch-depth: 0)',
        ]
      : [];
  const main = (path) => {
    const r = git('show', `${ref}:./${path}`);
    return r.status === 0 ? r.stdout : '';
  };
  const exists = (path) => existsSync(join(root, path));
  const here = (path) => (exists(path) ? readFileSync(join(root, path), 'utf8') : '');
  const side = (read) => ({
    stamp: parse(read('.harness.json')) ?? {},
    scripts: parse(read('package.json'))?.scripts ?? {},
    answers: { ...parse(read('tools/rules-enforced.json'))?.rules, ...parse(read('docs/rules-enforced.json'))?.rules },
  });
  const before = side(main);
  if (!before.stamp.version) return [];
  const out = looser(before, { ...side(here), exists }).map((p) => `looser than ${ref}: ${p}`);
  const dir = join(root, 'docs/archive');
  const archives = existsSync(dir) ? readdirSync(dir).filter((f) => /^backlog-.*\.md$/.test(f)) : [];
  const all = (read) => archives.map((f) => read(`docs/archive/${f}`)).join('\n');
  out.push(...closedWithoutProof(all(main), all(here), exists));
  // a new version of the harness brings its own files and answers, and its checks see more than the last ones did
  return before.stamp.version === stamp.version
    ? out
    : out.filter((p) => !/: (?:copied|rule|unused\.allow|private\.(?:allow|places)) /.test(p));
}

/** F-173-T31: settings that would stop every lander once they are on main, also for the change that repairs them. */
export function stopsLanders(root) {
  const problem = landingProblem(readFileSync(join(root, '.harness.json'), 'utf8'));
  return problem ? [`.harness.json: ${problem}: on main it stops every lander`] : [];
}

// F-174-T19: a job of ci.yml that runs tests looks after them (tools/nothing-left.mjs).
const indentOf = (line) => /^ */.exec(line)[0].length;
const bare = (value) => value.replace(/(?:^|\s)#.*$/, '').trim();
const unquoted = (value) => bare(value).replace(/^(["'])([\s\S]*)\1$/, '$2');
const FIELD = /^(["']?)([\w-]+)\1\s*:(?:\s+(.*))?$/;
/** The fields of a block of a workflow: [name, text], the lines of a longer one joined as they are run. Null when a line
 * is none: a list or an object in one line, a name for a part that stands elsewhere, a tab. */
function fieldsOf(lines) {
  const fields = [];
  const indent = lines.length ? indentOf(lines[0]) : 0;
  for (const line of lines) {
    const field = indentOf(line) === indent && FIELD.exec(line.trim());
    if (field) fields.push({ name: field[2], value: bare(field[3] ?? ''), lines: [] });
    else if (!fields.length || (indentOf(line) <= indent && !/^ *- /.test(line))) return null;
    else if (/^[^|>"']/.test(fields.at(-1).value) && FIELD.test(line.trim())) return null;
    else fields.at(-1).lines.push(line);
  }
  return fields;
}
const valueOf = (fields, name) => {
  const field = fields.find((f) => f.name === name);
  if (!field) return '';
  const block = /^[|>]/.exec(field.value)?.[0];
  const more = field.lines.map(bare).join(block === '|' ? '\n' : ' ');
  return block ? more : unquoted(`${field.value} ${more}`);
};
const ANCHOR = /^( *(?:- +)*(?:["']?[\w-]+["']?\s*:\s+)?)&[\w-]+(?:\s+|$)/;
// a label of GitHub's own Windows computers; another name with the word in it (windows-and-linux) may be for both
const WINDOWS = /^windows(?:-latest|-\d{4}(?:-vs\d{4})?|-11-arm)?$/i;
const itemsOf = (text) =>
  text
    .split(/[\s,[\]]+/)
    .map((v) => v.replace(/^(["'])(.*)\1$/, '$2'))
    .filter((v) => v && v !== '-');
/** Whether a job surely runs on Windows alone: by a label of it, or by the list in its matrix that it runs on, when that
 * is written out, every system in it is one and nothing is added to it. Anything else is asked for the look. */
function onWindows(job) {
  const on = valueOf(job, 'runs-on');
  const key = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(on)?.[1];
  if (!key) return !/[{$:]/.test(on) && itemsOf(on).some((v) => WINDOWS.test(v));
  const block = (fields, name) => {
    const field = fields?.find((f) => f.name === name);
    return field && !field.value ? fieldsOf(field.lines) : null;
  };
  const matrix = block(block(job, 'strategy'), 'matrix');
  if (!matrix || matrix.some((f) => f.name === 'include')) return false;
  const list = matrix.filter((f) => f.name === key).flatMap((f) => [f.value, ...f.lines.map(bare)]);
  const systems = itemsOf(list.join(' '));
  return systems.length > 0 && !/[{$:&*]/.test(list.join(' ')) && systems.every((v) => WINDOWS.test(v));
}
/** The jobs of a workflow: { name, uses, windows, steps }, `steps` null when they cannot be read; or null. */
function jobsOf(text) {
  const raw = text.split(/\r?\n/).filter((l) => l.trim() && !/^\s*#/.test(l));
  if (raw.some((l) => l.startsWith('\t'))) return null;
  // a tab after spaces is layout, not a level; an anchor on a key or a dash is dropped
  const lines = raw.map((l) =>
    l
      .replace(/^( +)\t+/, '$1  ')
      .replace(/\t/g, ' ')
      .replace(ANCHOR, '$1'),
  );
  const from = lines.findIndex((l) => /^(["']?)jobs\1\s*:\s*(?:#.*)?$/.test(l));
  if (from < 0) return null;
  const rest = lines.slice(from + 1);
  const end = rest.findIndex((l) => indentOf(l) === 0);
  return fieldsOf(end < 0 ? rest : rest.slice(0, end))?.map(({ name, value, lines: body }) => {
    const job = value ? null : fieldsOf(body);
    const list = job?.find((f) => f.name === 'steps');
    const starts = list?.lines.length ? indentOf(list.lines[0]) : 0;
    const steps = list && !list.value ? [] : null;
    for (const line of steps ? list.lines : [])
      if (indentOf(line) === starts && /^ *- /.test(line)) steps.push([line.replace('-', ' ')]);
      else steps.at(-1)?.push(line);
    const read = steps?.length ? steps.map(fieldsOf) : null;
    return {
      name,
      uses: job ? valueOf(job, 'uses') : '',
      windows: Boolean(job) && onWindows(job),
      steps: read?.every(Boolean) ? read : null,
    };
  });
}
// what starts a test run, at the start of a command
const RUNS_TESTS =
  /^(?:(?:npm|pnpm|yarn|bun)(?: (?:-w|--workspace|--prefix|-C|--filter) [^\s-]\S*| -\S+)* (?:run(?:-script)?(?: -\S+)* )?(?:test|t|tst)(?![\w-])|(?:ng|nx|playwright|deno|go|dotnet|cargo|(?:\.\/)?gradlew?|(?:\.\/)?mvnw?|make) (?:\S+ )*?(?<!-x )test(?![\w./-])|cypress run\b|karma start\b|cargo nextest\b|(?:vitest|jest|mocha|ava|wdio|pytest|unittest|tox|nox|phpunit|rspec)(?![\w./-])(?!\s+--(?:version|help)\b)|node (?:\S+ )*?--test(?![\w-]))/;
// what may stand before it: a variable, a bracket, a word of the shell, a program that starts another
const BEFORE =
  /^(?:[({!]\s*|\w+=(?:"[^"]*"|'[^']*'|\S*)\s+|(?:(?:bash|sh|zsh) -\w*c|timeout(?:\s+-\S+)*\s+\d+[smhd]?|then|do|else|if|time|sudo|exec|env|xvfb-run|npx|bunx|uvx|c8|nyc|(?:pnpm|yarn|npm) (?:exec|dlx)|(?:uv|poetry|pipenv) run|python[\d.]* -m)\s+(?:-{1,2}[\w-]*\s+)*)+/;
const commandsOf = (run) =>
  run
    .replace(/\\\n/g, ' ')
    .split(/\n|&&|\|\||[;|]|\s--\s/)
    .map((c) => c.trim().replace(BEFORE, '').replace(/^["']/, ''))
    .filter(Boolean);
const BUILT_IN = /^(?:ci|install|i|add|audit|pack|publish|prune|rebuild|update|uninstall|remove|link|outdated|dedupe)$/;
// yarn runs the script of that name for these
const NOT_YARN = /^(?:ci|i|prune|rebuild|update|uninstall)$/;
/** Whether a command line runs tests, also through the scripts of package.json that it names. */
function runsTests(run, scripts, seen = new Set()) {
  return commandsOf(run).some((command) => {
    if (RUNS_TESTS.test(command)) return true;
    const [, ran, called] =
      /^(?:npm|pnpm|yarn|bun)(?: -\S+)* (run(?:-script)? (?:-\S+ )*)?([\w:.-]+)/.exec(command) ?? [];
    // a command of the program itself (npm ci) is not a script of that name
    if (!ran && BUILT_IN.test(called ?? '') && !(command.startsWith('yarn') && NOT_YARN.test(called))) return false;
    const names = [called, ...command.split(/\s+/).filter((w) => w.includes(':'))];
    return names.some((name) => {
      if (!name || seen.has(name) || typeof scripts[name] !== 'string') return false;
      if (/^test:/.test(name)) return true;
      return runsTests(scripts[name], scripts, new Set([...seen, name]));
    });
  });
}
// a step that runs when the tests pass and when they fail
const ALSO_RED = ['always()', '!cancelled()', 'success()||failure()', 'failure()||success()'];
// a look that leaves Windows out, where it has no lsof
const NOT_WINDOWS = /^runner\.os!=(["'])Windows\1$/;
/** The parts of a condition that must all hold. */
const parts = (step) =>
  valueOf(step, 'if')
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .split('&&')
    .map((p) => p.replace(/\s/g, '').replace(/^\(([^()]*(?:\(\)[^()]*)*)\)$/, '$1'))
    .filter(Boolean);
/** Whether a step looks after the tests: it runs whenever each of them ran, and what it finds fails the job. */
function looksAfter(step, tests) {
  const run = valueOf(step, 'run');
  const asked = parts(step);
  return (
    commandsOf(run).some((c) => /^node tools\/nothing-left\.mjs(?:\s|$)/.test(c)) &&
    !run.includes('||') &&
    !/^true|\$\{\{/.test(valueOf(step, 'continue-on-error')) &&
    asked.some((p) => ALSO_RED.includes(p)) &&
    asked.every((p) => ALSO_RED.includes(p) || NOT_WINDOWS.test(p) || tests.every((t) => parts(t).includes(p)))
  );
}
/** Whether a composite action of this repository (`uses: ./path`) has a step that runs tests. */
function actionRunsTests(root, uses, scripts) {
  if (!uses.startsWith('./')) return false;
  for (const name of ['action.yml', 'action.yaml']) {
    const path = join(root, uses, name);
    if (existsSync(path))
      return runsTests(readFileSync(path, 'utf8').replace(/^\s*(?:- +)?run:[ \t]*[|>]?/gm, ''), scripts?.scripts ?? {});
  }
  return false;
}
/**
 * A job that runs tests has the look in a step after the last one that runs them. What cannot be read is a problem, never
 * silence; a workflow of another repository goes to `warn`. Not asked: a job without tests, and one on Windows, where
 * the look has no lsof. Not seen: tests that a shell script, or a program under a name of its own, starts.
 */
export function withoutLook(root, warn = () => {}, file = '.github/workflows/ci.yml', above = []) {
  const path = join(root, file);
  if (!existsSync(path)) return above.length ? [`${file}: cannot be read: ${above.at(-1)} hands a job to it`] : [];
  const scripts = parse(existsSync(join(root, 'package.json')) ? readFileSync(join(root, 'package.json'), 'utf8') : '');
  const jobs = jobsOf(readFileSync(path, 'utf8'));
  if (!jobs)
    return [
      `${file}: its jobs cannot be read, so nothing says whether the tests are looked after: write "jobs:", and each job and field on a line of its own, moved in with spaces (F-174-T19)`,
    ];
  return jobs.flatMap(({ name, uses, windows, steps }) => {
    if (uses.startsWith('./')) {
      const next = uses.slice(2);
      return above.includes(next) || next === file ? [] : withoutLook(root, warn, next, [...above, file]);
    }
    if (uses) {
      warn(`${file}: job ${name} is done by ${uses}: nothing here sees whether tests run there and leave something`);
      return [];
    }
    if (!steps)
      return [
        `${file}: job ${name} cannot be read, so nothing says whether its tests are looked after: write its steps as a list, each field on a line of its own (F-174-T19)`,
      ];
    const isTest = (s) =>
      runsTests(valueOf(s, 'run'), scripts?.scripts ?? {}) || actionRunsTests(root, valueOf(s, 'uses'), scripts);
    const last = windows ? -1 : steps.findLastIndex(isTest);
    if (last < 0 || steps.slice(last + 1).some((s) => looksAfter(s, steps.filter(isTest)))) return [];
    return [
      `${file} runs tests and no look after them (job ${name}): add, after the last test step, "- name: Nothing of the tests is left", "if: always()" and "run: node tools/nothing-left.mjs ." (F-174-T19)`,
    ];
  });
}

const PIN = /(\buses: ([\w.-]+\/[\w.-]+)[\w./-]*@)([0-9a-f]{40})(?:[ \t]+#[ \t]*(.*))?$/gm;
/** What says that a copied file is unchanged; `anyPin`: whatever commit its actions are pinned to. */
export const hashOf = (text, anyPin = false) => {
  const lf = text.replaceAll('\r\n', '\n');
  return createHash('sha256')
    .update(anyPin ? lf.replace(PIN, '$1<commit>') : lf)
    .digest('hex')
    .slice(0, 16);
};
/** What is wrong with the pins of a workflow whose only change is its pins, as when Dependabot moves one: each commit
 * must be the one that the version beside it names in the action's own repository. */
function wrongPins(path, text) {
  const found = [];
  const REPAIR = "Take the commit and its version from the action's releases, or the file from the harness";
  for (const [, , repo, commit, comment = ''] of text.replaceAll('\r\n', '\n').matchAll(PIN)) {
    const version = /^v?\d+(?:\.\d+)*$/.exec(comment.trim())?.[0];
    const say = (why) => found.push(`${path}: ${repo}@${commit.slice(0, 7)} ${why}`);
    if (!version) {
      say(`has no version behind it ("# v1.2.3"). ${REPAIR}`);
      continue;
    }
    const tag = `refs/tags/${version}`;
    const r = spawnSync('git', ['ls-remote', `https://github.com/${repo}`, tag, `${tag}^{}`], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const commits = new Map((r.stdout ?? '').split('\n').map((l) => l.split('\t').reverse()));
    const named = commits.get(`${tag}^{}`) ?? commits.get(tag); // a tag with a message names its commit in the first
    if (r.status !== 0) say(`is a newer pin, and GitHub gave no answer whether it is ${version}: run it again online`);
    else if (!named) say(`: the action has no version ${version}. ${REPAIR}`);
    else if (named !== commit) say(`is not ${version}, which is ${named.slice(0, 7)}. ${REPAIR}`);
  }
  return found;
}

/** The harness's files here are the harness's, byte for byte, or a named fork. */
export function changedCopies(root, stamp) {
  const read = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '');
  const list = parse(read('tools/harness-files.json'));
  if (!list)
    return stamp.copied && Object.keys(stamp.copied).length
      ? ['tools/harness-files.json is missing: copy it from the harness, nothing else sees a changed copy']
      : [];
  const problems = [];
  const named = JSON.stringify([stamp.copied, stamp.forked]);
  // F-173-T34: a project adds its own packages to these settings (docs/apply/write-tools.md); and only built views are
  // published. No other file of the harness is the project's to change or to leave out.
  const extended = Object.values(stamp.adapted ?? {}).flat();
  const elsewhere = (source) =>
    (source === DEPENDABOT && extended.includes(source)) ||
    (source === 'core/.github/workflows/backlog-views.yml' &&
      !(stamp.workItems?.enabled && (stamp.workItems.views ?? 'built') === 'built'));
  for (const [path, sources] of Object.entries(stamp.adapted ?? {}))
    if (
      [sources].flat().includes(DEPENDABOT) &&
      !/^[^#\n]*package-ecosystem:\s*["']?github-actions\b/m.test(read(path))
    )
      problems.push(
        `${path}: it is missing, or no entry has "package-ecosystem: github-actions": take that of the harness`,
      );
  for (const source of list.core ?? [])
    if (
      !elsewhere(source) &&
      !named.includes(`"${source}"`) &&
      !stamp.forked?.[source.replace(/^core\//, '')] &&
      !words(stamp.off?.[source]?.reason, 2)
    )
      problems.push(
        `.harness.json: ${source} is neither in "copied" nor in "forked": copy it, or say why it is not here in "off"`,
      );
  if (list.version !== stamp.version)
    problems.push(
      `tools/harness-files.json is of ${list.version}, and the project says ${stamp.version} (.harness.json)`,
    );
  // of one version there is one list
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const before = parse(git('show', `${baseOf(git, stamp.defaultBranch)}:./tools/harness-files.json`).stdout);
  if (before?.version === list.version && JSON.stringify(before) !== JSON.stringify(list))
    problems.push(`tools/harness-files.json was changed, and it is still of ${list.version}: copy it from the harness`);
  for (const source of list.core ?? [])
    if (!list.files?.[source])
      problems.push(`tools/harness-files.json has no hash of ${source}: copy it from the harness`);
  for (const [path, source] of Object.entries(stamp.copied ?? {})) {
    const known = list.files?.[source];
    if (!known && list.files && /^\w+\/tools\/.*\.m?js$/.test(source) && stamp.template?.path !== '.')
      problems.push(`.harness.json: "copied" says ${path} is ${source}, and the harness has no such file`);
    if (known && !existsSync(join(root, path)))
      problems.push(`.harness.json: "copied" names ${path}, which is not here`);
    if (!known || words(stamp.forked?.[path]?.why ?? stamp.forked?.[path], 4) || !existsSync(join(root, path)))
      continue;
    const text = readFileSync(join(root, path), 'utf8');
    if (hashOf(text) === known) continue;
    if (hashOf(text, true) === list.pinned?.[source]) problems.push(...wrongPins(path, text));
    else
      problems.push(
        `${path} is the harness's, and was changed here: change it in project-harness, or name it in "forked" (.harness.json) with the reason`,
      );
  }
  return problems;
}
