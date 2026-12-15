// Read-only reconciliation plan. No fetch, checkout, merge, configuration or project writes.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, relative, isAbsolute, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
// B-018: a relative template.path is relative to the main checkout, so every worktree (a sibling directory or
// .claude/worktrees/<name>) finds the same template; outside Git it is relative to the project root.
const mainCheckout = (at) => {
  try {
    const common = execFileSync('git', ['-C', at, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return basename(common) === '.git' ? dirname(common) : at;
  } catch {
    return at;
  }
};
const stampTemplate = (at, path) => {
  const expanded = path.replace(/^~(?=\/|$)/, homedir());
  return isAbsolute(expanded) ? expanded : resolve(mainCheckout(at), expanded);
};
export function preview(root, template, to) {
  root = realpathSync(root);
  template = realpathSync(template);
  const git = (...args) =>
    execFileSync('git', ['--no-optional-locks', '-C', template, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024, // B-188: past Node's 1 MiB default
    }).trimEnd();
  const stamp = JSON.parse(readFileSync(resolve(root, '.harness.json'), 'utf8'));
  const tags = git('tag', '--list', 'v*', '--sort=-v:refname')
    .split('\n')
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t));
  const tag = to ?? tags[0];
  if (!tags.includes(tag)) throw Error('Target must be an existing published-format release tag');
  const at = (ref, path) => {
    try {
      return execFileSync('git', ['--no-optional-locks', '-C', template, 'show', `${ref}:${path}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 256 * 1024 * 1024, // B-188: past Node's 1 MiB default; an overflow fails, never reads as missing
      });
    } catch (e) {
      if (e.code === 'ENOBUFS') throw Error(`${ref}:${path} is over 256 MiB, too large to read`);
      return null;
    }
  };
  const safe = (path) => {
    if (typeof path !== 'string' || !path || isAbsolute(path) || path.split(/[\\/]/).includes('..'))
      throw Error('Invalid project path');
    const full = resolve(root, path);
    if (existsSync(full)) {
      const rel = relative(root, realpathSync(full));
      if (rel.startsWith('..') || isAbsolute(rel)) throw Error(`Project path escapes checkout: ${path}`);
    }
    return full;
  };
  const copiedAt = (ref, list) => {
    try {
      return JSON.parse(at(ref, list) ?? '{}').copied ?? {};
    } catch {
      return {};
    }
  };
  // B-129: a copy the target release lists only in the fragment of a stack the project does not have is removed.
  const otherStack = new Map();
  if (Array.isArray(stamp.stacks)) {
    const own = new Set(Object.keys(copiedAt(tag, 'core/.harness.json')));
    const fragments = git('ls-tree', '--name-only', tag)
      .split('\n')
      .filter((d) => d && d !== 'core')
      .map((d) => [d, copiedAt(tag, `${d}/.harness.fragment.json`)]);
    for (const [stack, copied] of fragments)
      if (stamp.stacks.includes(stack)) for (const path of Object.keys(copied)) own.add(path);
    for (const [stack, copied] of fragments)
      if (!stamp.stacks.includes(stack))
        for (const path of Object.keys(copied)) if (!own.has(path)) otherStack.set(path, stack);
  }
  const rows = [];
  for (const kind of ['copied', 'forked', 'adapted'])
    for (const [path, mapping] of Object.entries(stamp[kind] ?? {})) {
      const file = safe(path),
        here = existsSync(file) ? readFileSync(file, 'utf8') : null;
      if (kind === 'copied' && otherStack.has(path)) {
        rows.push({
          path,
          kind,
          comparisons: [{ source: mapping, action: 'other-stack-remove-review' }],
          protectedRules: [],
          preservation: `${tag} copies it only for the ${otherStack.get(path)} stack, which this project does not have: delete it and drop it from \`copied\`, and remove any link to it.`,
        });
        continue;
      }
      const sources = kind === 'forked' ? [mapping.from] : [mapping].flat();
      const base = `v${kind === 'forked' ? mapping.base : stamp.version}`;
      const comparisons = sources.map((source) => {
        if (typeof source !== 'string' || !source || source.startsWith('-') || source.split(/[\\/]/).includes('..'))
          throw Error('Invalid template source');
        const before = at(base, source),
          after = at(tag, source);
        let action;
        if (after === null) action = 'source-missing-review';
        else if (here === null) action = 'missing-review';
        else if (kind === 'adapted')
          action =
            before === null ? 'base-unknown-review' : before === after ? 'upstream-unchanged' : 'manual-reconcile';
        else if (here === after) action = 'unchanged';
        else if (before === null) action = 'base-unknown-review';
        else if (before === after) action = 'local-change-review';
        else if (here === before) action = 'copy-update';
        else action = 'conflict-review';
        return { source, action };
      });
      rows.push({
        path,
        kind,
        comparisons,
        protectedRules: here?.split('\n').filter((line) => /<!-- project -->|Project override/.test(line)) ?? [],
        preservation:
          kind === 'adapted'
            ? 'Keep all project content; markers are review aids, not a complete semantic inventory.'
            : 'Review local differences before any replacement.',
      });
    }
  // B-128: a file the release adds to a template copied list (core, and each stack's fragment) that the stamp does
  // not map yet. Compared with the same list at the stamp's release, so a file a project left out is not listed again.
  const mapped = new Set(rows.flatMap((r) => [r.path, ...r.comparisons.map((c) => c.source)]));
  const lists = [
    'core/.harness.json',
    ...(stamp.stacks ?? []).filter((s) => s !== 'core').map((s) => `${s}/.harness.fragment.json`),
  ];
  for (const list of lists) {
    const before = copiedAt(`v${stamp.version}`, list);
    for (const [path, source] of Object.entries(copiedAt(tag, list)))
      if (typeof source === 'string' && !(path in before) && !mapped.has(path) && !mapped.has(source))
        rows.push({
          path,
          kind: 'copied',
          comparisons: [{ source, action: 'new-in-template-review' }],
          protectedRules: [],
          preservation: `Added to ${list} since ${stamp.version}: copy it and add it to \`copied\`, or record why the project leaves it out.`,
        });
  }
  // F-108-T05: a script the release adds or changes in a package-scripts.json the project uses. An own script of the
  // same name with other content is an override to keep or adopt, never replaced silently.
  const scriptsAt = (ref, list) => {
    try {
      return JSON.parse(at(ref, list) ?? '{}');
    } catch {
      return {};
    }
  };
  let own;
  try {
    own = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    own = {};
  }
  const listed = new Set();
  for (const list of ['core', ...(stamp.stacks ?? []).filter((s) => s !== 'core')].map(
    (s) => `${s}/package-scripts.json`,
  )) {
    const before = scriptsAt(`v${stamp.version}`, list);
    for (const [name, command] of Object.entries(scriptsAt(tag, list))) {
      if (before[name] === command || own[name] === command || listed.has(name)) continue;
      listed.add(name); // the same script in core and a stack fragment is one row
      const action = !(name in own)
        ? 'script-new-review'
        : own[name] === before[name]
          ? 'script-update'
          : 'script-override-review';
      rows.push({
        path: `package.json#scripts.${name}`,
        kind: 'script',
        comparisons: [{ source: list, action }],
        protectedRules: [],
        preservation:
          action === 'script-override-review'
            ? `The project has its own "${name}"; keep it as a project override (say so in .harness.json or a project line) or adopt the template's: ${command}`
            : `Set "${name}" to: ${command} (copy any tool it runs first, from the release's copied list)`,
      });
    }
  }
  return {
    schemaVersion: 1,
    templateRelease: tag,
    releaseCommit: git('rev-parse', `${tag}^{commit}`),
    base: stamp.version,
    templateDirty: !!git('status', '--porcelain'),
    rows,
    checks: [
      'Verify remote tag/source online under APPLY before applying; this preview never fetches.',
      'Resolve every manual/conflict/base-unknown/source-missing/new-in-template review; no automatic semantic rule verification.',
      'Run owning project checks, copied-file parity, links and backlog/archive preservation.',
      'Record evidence and actual friction; no project is modified by this preview.',
    ],
  };
}
const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    const args = process.argv.slice(2),
      values = {};
    for (const arg of args) {
      const m = arg.match(/^--(template|to|json)(?:=(.+))?$/);
      if (!m || m[1] in values || (m[1] !== 'json' && !m[2]) || (m[1] === 'json' && m[2]))
        throw Error(`Invalid or duplicate argument: ${arg}`);
      values[m[1]] = m[2] ?? true;
    }
    const root = fileURLToPath(new URL('..', import.meta.url));
    const stamp = JSON.parse(readFileSync(resolve(root, '.harness.json'), 'utf8'));
    const given = values.template ?? process.env.HARNESS_HOME;
    const template = given
      ? String(given).replace(/^~(?=\/|$)/, homedir())
      : stamp.template?.path
        ? stampTemplate(root, stamp.template.path)
        : '';
    if (!template) throw Error('Provide --template=PATH or HARNESS_HOME');
    const result = preview(root, template, values.to);
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(
        `READ ONLY: ${result.base} → ${result.templateRelease} (${result.releaseCommit}); template dirty: ${result.templateDirty}`,
      );
      for (const row of result.rows) {
        console.log(`${row.path} [${row.kind}]: ${row.comparisons.map((c) => `${c.source}: ${c.action}`).join('; ')}`);
        for (const rule of row.protectedRules) console.log(`  KEEP/REVIEW: ${rule}`);
      }
      for (const check of result.checks) console.log(`Check: ${check}`);
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
