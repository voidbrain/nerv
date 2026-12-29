// F-173: what a change makes looser. A check that is gone, an exception that is new, a review nobody has to do any more
// and a bug closed without its test all pass every other check, because each reads only the files as they are now. This
// one compares them with the default branch. check-rules.mjs runs it. A person may decide to loosen one:
// .harness.json "loosened": { "<what the message names>": { "reason": "…", "decided": "YYYY-MM-DD, who" } }
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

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
/** Put off is not answered. */
export const putOff = (text) => /\b(?:later|todo|tbd|not yet)\b/i.test(text ?? '');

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
  for (const key of DUTIES) {
    const left = names(at(now.stamp, key));
    for (const name of names(at(before.stamp, key)))
      if (!left.includes(name)) say(`${key} ${name}`, 'gone from .harness.json');
  }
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

const heading = /^### (?:<a id="[^"]*"><\/a>)?(?:\[[^\w[]* ?)?([BF]-\d+)(?:\]\(#top\))?\s*$/m;
/** Records an archive holds in `now` and did not in `before`: a bug names its test, a P1 record its review. */
export function closedWithoutProof(before, now, exists = () => true) {
  const blocks = (text) => text.split(/^(?=### )/m).filter((b) => heading.test(b.split('\n')[0]));
  const name = (b) => heading.exec(b.split('\n')[0])[1];
  const old = new Set(blocks(before).map(name)); // one that is mended there was closed before
  const said = (block, label) =>
    new RegExp(`(?:^|[\\s;(*|])(?:No )?${label}(?:\\*\\*)?:(?:\\*\\*)?\\s*\\p{L}*[^\\s…<]\\S*[^\\n]*`, 'iu').exec(
      block,
    )?.[0];
  const holds = (block, label, fine) => {
    const text = said(block, label);
    if (!text) return false;
    return /No /i.test(text.slice(0, 5)) ? words(text, 5) && !putOff(text) : fine(text);
  };
  const paths = (text) => text.match(/[\w/.-]+\.\w{2,4}\b/g) ?? [];
  return blocks(now)
    .filter((b) => !old.has(name(b)))
    .flatMap((b) => {
      const id = name(b);
      const p1 = /^\|[^|\n]*\|[^|\n]*P1[^|\n]*\| Closed \|/m.test(b);
      return [
        id.startsWith('B') &&
          !holds(b, 'Test', (text) => paths(text).some(exists)) &&
          `${id} is closed without its test: "Test: <path>", or "No test: why none can show the bug", in its evidence`,
        p1 &&
          !holds(b, 'Review', (text) => words(text, 3) && !putOff(text)) &&
          `${id} (P1) is closed without its review: "Review: …", or "No review: why"`,
      ].filter(Boolean);
    });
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
  for (const source of list.core ?? [])
    if (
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
    if (
      createHash('sha256')
        .update(readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n'))
        .digest('hex')
        .slice(0, 16) !== known
    )
      problems.push(
        `${path} is the harness's, and was changed here: change it in project-harness, or name it in "forked" (.harness.json) with the reason`,
      );
  }
  return problems;
}
