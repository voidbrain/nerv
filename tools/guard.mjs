#!/usr/bin/env node
// Guards for the rules an agent must never break without asking (AGENTS, "What the agent does on its own, and what
// it asks first"; BACKLOG-RULES, "Closure and archives"). The rules live there; this script only enforces them and
// cites them. It depends on git and Node only, so plain git, any agent and Claude Code get the same refusals.
//   node tools/guard.mjs install    opt-in: install it as the git pre-push hook (never replaces another hook)
//   node tools/guard.mjs status     is the hook installed
//   node tools/guard.mjs pre-push <remote>
//       the hook itself: reads git's "<local ref> <local sha> <remote ref> <remote sha>" lines and refuses a push to the
//       default branch, a force-push (a remote branch rewound or replaced), a published tag moved or deleted, and a
//       pushed branch whose archives lost or changed a line that was on the default branch where the branch left it.
//       Deleting another branch is allowed: merged branches are deleted without asking.
//   node tools/guard.mjs claude
//       optional Claude Code PreToolUse adapter: reads the hook's JSON on stdin and exits 2 (refused, reason on
//       stderr) for a git push to the default branch or a forced one, and for an Edit, MultiEdit or Write that removes
//       or changes a line of an archive. It reads commands, not a shell: the pre-push hook is the full check.
//       B-179: it also refuses an Agent call whose prompt lacks the standard brief (npm run new -- brief; read-only
//       agent types are exempt), a PR branch update from its base (gh pr update-branch, gh api PUT …/update-branch)
//       and a merge outside the lander (gh pr merge, gh api PUT …/merge).
//       B-218: it also refuses an install or a build (npm ci, npm install, npm run build; pnpm, yarn, bun and ng build
//       too) in a primary checkout that has other worktrees,
//       also where the command gets there only when a cd or the clone before it fails. It sees agents' commands only:
//       a person's own shell runs no adapter.
// A refusal is an "ask first" rule, not a ban: once the owner has said yes to that one operation, run it with
// HARNESS_GUARD_ALLOW naming the rule (default-branch, force-push, archive, agent-brief, pr-update, manual-merge,
// primary-install), e.g. HARNESS_GUARD_ALLOW=force-push; the adapter also reads it as an assignment before the command.
// Settings: .harness.json "defaultBranch" when the remote's default cannot be read.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES = {
  'default-branch':
    'never push to the default branch: open every change as a PR against it (AGENTS, "Checks before you finish")',
  'force-push':
    'rewriting published history, force-pushing or moving a published tag is asked first (AGENTS, "What the agent does on its own, and what it asks first")',
  archive:
    'archives only grow: never change or remove a line already on the default branch; add a dated correction instead (BACKLOG-RULES, "Closure and archives")',
  'agent-brief':
    'brief every agent that works with `npm run new -- brief`: its standard rules, never a hand-made list (parallel work, "Agents stop at ready")',
  'pr-update':
    'an agent never updates a waiting PR from main: the lander does, one train at a time (parallel work, "Agents stop at ready", "One lander")',
  'manual-merge':
    'only the lander merges: `node tools/merge-when-green.mjs <PR>…` (AGENTS, "What the agent does on its own, and what it asks first"; parallel work, "One lander")',
  'primary-install':
    'the primary checkout is shared, so an agent installs and builds in a worktree of its own (AGENTS, "What the agent does on its own, and what it asks first"; parallel work, "Each worktree installs its own dependencies")',
};
const ZERO = /^0+$/;
const MARK = 'harness guard: node tools/guard.mjs pre-push';
// a pre-push hook runs the guard: the one install writes, or a line added by hand to another hook
export const isGuardHook = (text) => /tools\/guard\.mjs"?\s+pre-push\b/.test(text);

export function allowed(rule, env = process.env) {
  return (env.HARNESS_GUARD_ALLOW ?? '').split(/[\s,]+/).includes(rule);
}
const refusal = (rule, detail) => ({
  rule,
  message: `Refused: ${detail}. Rule: ${RULES[rule]}. If the owner approved this operation, rerun it with HARNESS_GUARD_ALLOW=${rule}.`,
});

function gitIn(root) {
  return (...args) => {
    try {
      // B-157: archives grow past Node's 1 MiB default; a read that still fails is null, and the caller says so
      return execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 256 * 1024 * 1024,
      });
    } catch {
      return null;
    }
  };
}
/** The default branch: .harness.json "defaultBranch", else the remote's HEAD, else main. */
export function defaultBranch(root, remote = 'origin') {
  const git = gitIn(root);
  let stamp = {};
  try {
    stamp = JSON.parse(readFileSync(resolve(root, '.harness.json'), 'utf8'));
  } catch {
    /* no stamp: defaults */
  }
  return (
    stamp.defaultBranch ??
    git('symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`)
      ?.trim()
      .slice(remote.length + 1) ??
    'main'
  );
}
// the remote git pushes to, by name; a push to a bare URL is compared with origin
const remoteName = (root, name) => (name && gitIn(root)('remote')?.split('\n').includes(name) ? name : 'origin');

const isArchive = (path) => /^docs\/archive\/[^/]+\.md$/.test(path) && !path.endsWith('/README.md');
// Lines that count as history: not blank, not a file or section heading (those may change when a record moves), and
// not inside a generated archive-recap block (archive-recap.mjs rewrites it; check-backlog validates it).
export function historyLines(text) {
  const out = [];
  let recap = false;
  for (const line of text.split('\n')) {
    if (line.includes('<!-- archive-recap:start -->')) {
      recap = true;
      continue;
    }
    if (line.includes('<!-- archive-recap:end -->')) {
      recap = false;
      continue;
    }
    if (!recap && line.trim() && !/^#{1,2} /.test(line)) out.push(line);
  }
  return out;
}
/** Lines of `before` (a multiset) missing from `after`: what an edit removed or changed. */
export function lostLines(before, after) {
  const have = new Map();
  for (const line of after) have.set(line, (have.get(line) ?? 0) + 1);
  return before.filter((line) => {
    const n = have.get(line) ?? 0;
    if (n) have.set(line, n - 1);
    return !n;
  });
}

/** The refusals for one push, from git's pre-push lines; `remote` is the name git passes the hook. */
export function checkPush(root, lines, env = process.env, remote = 'origin') {
  remote = remoteName(root, remote);
  const git = gitIn(root),
    branch = defaultBranch(root, remote),
    found = [],
    seen = new Map(),
    unread = new Set();
  // B-157: an archive the guard cannot read is reported as unread, never compared as empty
  const archives = (rev) => {
    if (!seen.has(rev))
      seen.set(
        rev,
        (git('ls-tree', '--name-only', rev, 'docs/archive/')?.split('\n').filter(isArchive) ?? []).flatMap((f) => {
          const text = git('show', `${rev}:${f}`);
          if (text === null) unread.add(f);
          return historyLines(text ?? '');
        }),
      );
    return seen.get(rev);
  };
  for (const line of lines.filter((l) => l.trim())) {
    const [, localSha, remoteRef, remoteSha] = line.trim().split(/\s+/);
    if (!remoteRef) continue;
    if (remoteRef === `refs/heads/${branch}` && !allowed('default-branch', env))
      found.push(refusal('default-branch', `${ZERO.test(localSha) ? 'deleting' : 'pushing to'} ${branch}`));
    // a published tag moved or deleted
    if (
      remoteRef.startsWith('refs/tags/') &&
      !ZERO.test(remoteSha) &&
      localSha !== remoteSha &&
      !allowed('force-push', env)
    )
      found.push(
        refusal(
          'force-push',
          `${ZERO.test(localSha) ? 'deleting' : 'moving'} the published tag ${remoteRef.slice(10)}`,
        ),
      );
    if (ZERO.test(localSha) || !remoteRef.startsWith('refs/heads/')) continue; // deleting a branch other than the default one (merged branches go on their own)
    // the remote commit is not in what is pushed: a rewrite (an unknown commit counts too: git only lets that through forced)
    if (
      !ZERO.test(remoteSha) &&
      !allowed('force-push', env) &&
      git('merge-base', '--is-ancestor', remoteSha, localSha) === null
    )
      found.push(refusal('force-push', `rewriting ${remoteRef.slice(11)} on the remote`));
    // what the archives held where this branch left the default branch must all still be there; lines the default
    // branch gained since are not this branch's to keep
    const base = git('merge-base', localSha, `${remote}/${branch}`)?.trim() || `${remote}/${branch}`;
    if (base === localSha) continue; // nothing new on it
    const before = archives(base);
    if (allowed('archive', env)) continue;
    const after = before.length ? archives(localSha) : [];
    if (unread.size)
      found.push(
        refusal('archive', `the guard could not read ${[...unread].join(', ')}, so it cannot tell what changed`),
      );
    else {
      const lost = lostLines(before, after);
      if (lost.length)
        found.push(
          refusal(
            'archive',
            `${remoteRef.replace('refs/heads/', '')} drops or changes ${lost.length} archive line(s) already on ${branch}, first "${lost[0].slice(0, 80)}"`,
          ),
        );
    }
  }
  return found;
}

// --------------------------------------------------------------------------------------------- Claude Code adapter

// Shell words of each simple command, split on separators; a quoted word that holds a command (bash -c "…", eval '…')
// is split again. Enough to see a git push and its arguments, not a shell parser: the pre-push hook is the full check.
// The simple commands of a command line: split on ; | & && || ( ) $( ` and newlines outside quotes; a heredoc's body
// is text, not commands (B-179 review: a commit message or PR body naming `gh pr merge` is not a merge).
// parts() keeps the empty ones, what ended each (`end`), so a reader can follow && chains and subshells, and the
// commands substituted inside its double quotes (`subs`).
const HEREDOC = /^<<-?\s*(['"]?)([\w.-]+)\1/;
/** Where the closing line of the heredoc opened at `from` ends; -1 when it has none. */
function bodyEnd(line, from, end) {
  for (let at = line.indexOf('\n', from); at >= 0;) {
    const next = line.indexOf('\n', at + 1),
      stop = next < 0 ? line.length : next;
    if (line.slice(at + 1, stop).trim() === end) return stop;
    at = next;
  }
  return -1;
}
/** Where a `$(…)` whose text starts at `from` ends, past its quotes, escapes, comments and heredoc bodies; -1 when no
 * end is found. */
function closing(line, from) {
  let quoted = false;
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    const end = !quoted && c === '<' && line[i - 1] !== '<' && line.slice(i).match(HEREDOC)?.[2];
    const body = end ? bodyEnd(line, i, end) : -1;
    if (body >= 0) i = body - 1;
    else if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (c === '$' && line[i + 1] === '{') i = Math.max(i, line.indexOf('}', i));
    else if (c === '(' && (!quoted || line[i - 1] === '$')) {
      i = closing(line, i + 1);
      if (i < 0) return -1;
    } else if (quoted) continue;
    else if (c === ')') return i;
    else if (c === "'" || (c === '#' && /[\s;(]/.test(line[i - 1]))) {
      i = line.indexOf(c === '#' ? '\n' : c, i + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}
// With `plain` a quoted string is only text: how a line is read when a substitution in it never ends, so that nothing
// after it is hidden.
function parts(line, plain = false) {
  const out = [];
  let cur = '',
    quote = null,
    subs = [],
    heredocs = [];
  const cut = (end) => {
    out.push({ text: cur.trim(), end, subs });
    cur = '';
    subs = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') cur += c + (line[++i] ?? '');
      else if (!plain && quote === '"' && (c === '`' || line.startsWith('$(', i))) {
        const to = c === '`' ? line.indexOf('`', i + 1) : closing(line, i + 2);
        if (to < 0) return parts(line, true);
        subs.push(line.slice(i + (c === '`' ? 1 : 2), to));
        cur += line.slice(i, to + 1);
        i = to;
      } else {
        cur += c;
        if (c === quote) quote = null;
      }
    } else if (c === '\\') cur += c + (line[++i] ?? '');
    else if (c === '"' || c === "'") cur += quote = c;
    else if (line.startsWith('<<', i) && line[i + 2] !== '<') {
      const m = line.slice(i).match(HEREDOC);
      if (m) {
        heredocs.push(m[2]);
        i += m[0].length - 1;
      } else cur += c;
    } else if (c === '\n' && heredocs.length) {
      cut(c);
      // skip each body up to its closing line
      let at = i + 1;
      for (const end of heredocs) {
        const lines = line.slice(at).split('\n');
        const n = lines.findIndex((l) => l.trim() === end);
        at = n < 0 ? line.length : at + lines.slice(0, n + 1).join('\n').length + 1;
      }
      heredocs = [];
      i = at - 1;
    } else if (line.startsWith('&&', i) || line.startsWith('||', i) || line.startsWith('$(', i)) {
      cut(line.slice(i, i + 2));
      i++;
    } else if (c === '&' && (line[i - 1] === '>' || line[i + 1] === '>')) cur += c;
    else if (';|&\n()`'.includes(c)) cut(c);
    else cur += c;
  }
  cut('');
  return out;
}
const wordsOf = (part) => part.match(/"[^"]*"|'[^']*'|\S+/g)?.map((x) => x.replace(/^["']|["']$/g, '')) ?? [];
// the commands w hands over as one text: after -c (also -lc) of a shell or a program that starts one, or after eval
const SHELL = /(^|\/)((ba|z|da|k|c|tc|fi)?sh|su|npx|script|flock)$|^\$\{?SHELL\}?$/;
const handedOver = (w) =>
  w.filter(
    (x, i) =>
      /\s/.test(x) &&
      (w[i - 1] === 'eval' || (/^-\w*c$/.test(w[i - 1]) && w.slice(0, i - 1).some((n) => SHELL.test(n)))),
  );
// an approval written before the command w; a shell passes it on to the command it is handed
const approval = (w) => w.slice(0, startOf(w)).filter((x) => x.startsWith('HARNESS_GUARD_ALLOW='));
const words = (command, depth = 0) =>
  parts(command).flatMap(({ text, subs }) => {
    if (!text) return [];
    const w = wordsOf(text);
    if (depth >= 2) return [w];
    const handed = handedOver(w).flatMap((x) => words(x, depth + 1).map((v) => [...approval(w), ...v]));
    return [w, ...handed, ...subs.flatMap((x) => words(x, depth + 1))];
  });

// a path relative to the repository, compared through real paths (a symlinked checkout, /var and /private/var on macOS)
const real = (path) => {
  let p = path,
    rest = [];
  while (!existsSync(p) && dirname(p) !== p) {
    rest.unshift(p.slice(dirname(p).length + 1));
    p = dirname(p);
  }
  return resolve(realpathSync(p), ...rest);
};
const inside = (root, path) => relative(real(root), real(path)).split('\\').join('/');

// agent types that only read, search or review: they do no work a brief governs
const READ_ONLY_AGENTS = new Set([
  'Explore',
  'Plan',
  'claude-code-guide',
  'statusline-setup',
  'web-fetch',
  'mechanical-reviewer',
  'design-reviewer',
]);
const isAgentCall = (call) => ['Agent', 'Task'].includes(call.tool_name);

// a gh call that updates a PR from its base or merges it; the lander does both through the API, not through gh
function ghRule(w) {
  let at = startOf(w);
  if (!/(^|\/)gh$/.test(w[at] ?? '')) return null;
  // gh's global flags before the subcommand: -R/--repo take a value
  for (at++; w[at]?.startsWith('-'); at++) if (/^(-R|--repo)$/.test(w[at])) at++;
  const [sub, verb] = w.slice(at);
  if (sub === 'pr') return verb === 'update-branch' ? 'pr-update' : verb === 'merge' ? 'manual-merge' : null;
  if (sub !== 'api') return null;
  const args = w.slice(at + 1);
  if (args[0] === 'graphql') {
    const q = args.join(' ');
    return /\bupdatePullRequestBranch\b/.test(q)
      ? 'pr-update'
      : /\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(q)
        ? 'manual-merge'
        : null;
  }
  const method = args
    .map((a, i) => (/^(-X|--method)$/.test(a) ? args[i + 1] : a.match(/^(?:-X|--method=)(\w+)$/)?.[1]))
    .find(Boolean);
  if (method?.toUpperCase() !== 'PUT') return null;
  const path = args.map((a) => a.match(/(?:^|\/)pulls\/[^/?]+\/(update-branch|merge)(?:\?|$)/)?.[1]).find(Boolean);
  return path ? (path === 'update-branch' ? 'pr-update' : 'manual-merge') : null;
}

// where a command starts: past variable assignments, and the words that run the next one with their options
const WRAPPERS = new Set(['env', 'sudo', 'command', 'exec', 'nohup', 'time', 'npx', 'do', 'then', 'else', '!', '{']);
const RUNS_NEXT = /^(nice|timeout|caffeinate|xargs|corepack|if|elif|while|until)$/;
// their options that take a value which is no number (B-212-T02)
const VALUED = {
  env: /^(-u|--unset)$/,
  sudo: /^(-[ug]|--user|--group)$/,
  timeout: /^(-s|--signal)$/,
  xargs: /^-[IJEda]$/,
};
const startOf = (w) => {
  let i = 0;
  while (/^\w+=/.test(w[i]) || WRAPPERS.has(w[i]) || RUNS_NEXT.test(w[i])) {
    const valued = VALUED[w[i]];
    for (i++; /^(-|\d)/.test(w[i] ?? ''); i++) if (valued?.test(w[i])) i++;
  }
  return i;
};
const INSTALLS =
  /^(ci|clean-install|ic|cit|install|i|it|install-test|add|update|up|upgrade|uninstall|un|remove|rm|prune|rebuild|rb|dedupe)$/;
/** The package manager command w runs, when it installs or builds in a folder: { prefix } names another folder. */
function packageInstall(w) {
  let at = startOf(w);
  const tool = w[at]?.match(/^(?:.*\/)?(npm|pnpm|yarn|bun|ng)$/)?.[1];
  if (!tool) return null;
  const positional = [];
  let prefix = '';
  for (at++; at < w.length && w[at] !== '--'; at++) {
    const word = w[at].replace(/\d*[<>].*$/, '');
    // everywhere else, or nothing installed
    if (/^(-g|--global|-h|--help|-v|--version|--dry-run|--package-lock-only)$/.test(word)) return null;
    if (/^(--prefix|-C|--dir|--cwd)$/.test(word)) prefix = w[++at] ?? '';
    else if (/^--(prefix|dir|cwd)=/.test(word)) prefix = word.slice(word.indexOf('=') + 1);
    else if (/^(--workspace|--filter|-F)$/.test(word) || (word === '-w' && tool === 'npm')) at++;
    else if (word && !word.startsWith('-')) positional.push(word);
  }
  const [verb = '', script] = positional;
  const installs = tool === 'ng' ? verb === 'build' : INSTALLS.test(verb) || (tool === 'yarn' && !verb);
  const builds =
    (/^run(-script)?$/.test(verb) && /^(build|deps:install)$/.test(script)) ||
    (/^(pnpm|yarn)$/.test(tool) && verb === 'build');
  return installs || builds ? { prefix } : null;
}
/** The folder a word names from `from`; null when only the shell knows it (a variable, cd -). */
function folder(from, word) {
  const path = (word ?? '~').replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
  if (/[$`*]|^-$/.test(path)) return null;
  return isAbsolute(path) ? path : from && resolve(from, path);
}
/** The installs and builds of a command line, each with the folders it may run in: `sure`, and `left` where it
 * runs when a cd, or a command its && chain needs, fails. */
function installs(line, cwd, depth = 0) {
  const all = parts(line),
    found = [],
    outer = [];
  let here = [cwd],
    left = [],
    lost = [], // left behind by a cd of the && chain that is still going: reached once the chain has ended
    stops = false,
    before = '';
  for (const [i, { text, end, subs }] of all.entries()) {
    const w = text ? wordsOf(text) : [],
      at = startOf(w),
      // the then branch runs only when its condition succeeded, as after &&
      joins = end === '&&' || /^then\b/.test(all.slice(i + 1).find((p) => p.text)?.text ?? '');
    if (w[at] === 'set' && w.slice(at + 1).some((x) => /^-\w*e|^errexit$/.test(x))) stops = true;
    if (w[at] === 'cd' || w[at] === 'pushd') {
      const word = w.slice(at + 1).find((x) => !/^-\w|^--$|^\d*[<>]/.test(x));
      const to = here.map((from) => folder(from, word));
      // it stays behind when an earlier link fails (set -e does not stop for that), or when this folder is not there
      if (/^(&&|\|\|)$/.test(before) || (!stops && to.some((d) => !d || !existsSync(d)))) lost.push(...here);
      here = to;
    }
    const install = packageInstall(w);
    if (install) {
      const into = (dirs) => (install.prefix ? dirs.map((d) => folder(d, install.prefix)) : dirs);
      found.push({ w, sure: into(here), left: into(left) });
    }
    if (depth < 2)
      for (const dir of here.filter(Boolean)) {
        for (const x of subs) found.push(...installs(x, dir, depth + 1));
        for (const x of handedOver(w))
          found.push(...installs(x, dir, depth + 1).map((f) => ({ ...f, w: [...approval(w), ...f.w] })));
      }
    if (end === '||') {
      // `|| exit` and `|| { …; exit 1; }`: nothing after it runs where the failure left the shell
      const next = all.slice(i + 1).map((p) => p.text);
      const group = next[0]?.startsWith('{') ? next.slice(0, next.indexOf('}')) : next.slice(0, 1);
      if (group.some((x) => /^(\{\s*)?(exit|return)\b/.test(x))) lost = [];
    }
    if (end === '(' || end === '$(') outer.push({ here, left, lost });
    else if (end === ')' && outer.length) ({ here, left, lost } = outer.pop());
    else if (!joins && text) {
      left = [...left, ...lost];
      lost = [];
    }
    if (text) before = joins ? '&&' : end;
  }
  return found;
}
/** Whether dir is in the primary checkout of a repository that has other worktrees: that checkout's folder, or ''. */
function sharedCheckout(dir) {
  if (!dir || !existsSync(dir)) return '';
  const git = gitIn(dir);
  const [primary, ...others] = (git('worktree', 'list', '--porcelain') ?? '')
    .trim()
    .split('\n\n')
    .filter((x) => !/^prunable/m.test(x))
    .map((x) => x.split('\n')[0].slice('worktree '.length));
  const top = git('rev-parse', '--show-toplevel')?.trim();
  return top && others.length && real(top) === real(primary) ? top : '';
}

/** The refusals for one Claude Code tool call (PreToolUse input: { tool_name, tool_input, cwd }); checkBrief is
 * new.mjs's, needed for an Agent call. */
export function checkToolCall(root, call, env = process.env, checkBrief = null) {
  const input = call.tool_input ?? {},
    found = [];
  if (isAgentCall(call) && !READ_ONLY_AGENTS.has(input.subagent_type) && !allowed('agent-brief', env)) {
    const missing = checkBrief ? checkBrief(String(input.prompt ?? '')) : ['tools/new.mjs could not be read'];
    if (missing.length)
      found.push(
        refusal(
          'agent-brief',
          `the agent "${input.description ?? ''}" lacks ${missing.length} standard rule(s), first "${missing[0].replace(/^missing rule: /, '').slice(0, 80)}"`,
        ),
      );
  }
  if (call.tool_name === 'Bash' && typeof input.command === 'string') {
    const branch = defaultBranch(root),
      cwd = call.cwd ?? root;
    // an approval written before the command, as git and its pre-push hook would see it
    const approves = (w) => (rule) =>
      allowed(rule, env) ||
      approval(w).some((x) => allowed(rule, { HARNESS_GUARD_ALLOW: x.slice('HARNESS_GUARD_ALLOW='.length) }));
    for (const { w, sure, left } of installs(input.command, cwd)) {
      if (approves(w)('primary-install')) continue;
      const first = (dirs) => dirs.map(sharedCheckout).find(Boolean);
      const at = first(sure),
        after = at ? '' : first(left);
      if (at || after)
        found.push(
          refusal(
            'primary-install',
            `\`${w.join(' ')}\` would run in ${at || after}, the primary checkout, and replace packages or build output that other sessions may be using${
              after
                ? ', if a cd or the command before it fails. Join the steps with && (git clone … && cd … && npm ci), so that a failure stops them'
                : '. Run it in your own worktree: cd <your worktree> && npm ci'
            }`,
          ),
        );
    }
    for (const w of words(input.command)) {
      const ok = approves(w);
      const gh = ghRule(w);
      if (gh && !ok(gh)) found.push(refusal(gh, `\`${w.join(' ')}\``));
      const at = w.findIndex((x, i) => x === 'push' && w.slice(0, i).some((g) => /(^|\/)git$/.test(g)));
      if (at < 0) continue;
      const args = w.slice(at + 1),
        flags = args.filter((a) => a.startsWith('-'));
      // the first word is the remote unless --repo names it; no refspec or HEAD pushes the current branch
      const positional = args.filter((a) => !a.startsWith('-')),
        named = flags.some((f) => f.startsWith('--repo'));
      let refs = named ? positional : positional.slice(1);
      const current = () => gitIn(cwd)('rev-parse', '--abbrev-ref', 'HEAD')?.trim();
      if (!refs.length && !flags.some((f) => /^--(all|tags|mirror|delete)$|^-d$/.test(f))) refs = [current() ?? ''];
      refs = refs.map((r) =>
        r.replace(/^\+/, '').split(':')[0] === 'HEAD' && !r.includes(':') ? r.replace('HEAD', current() ?? 'HEAD') : r,
      );
      const forced =
        flags.some(
          (f) => /^--(force|force-with-lease|force-if-includes|mirror)(=|$)/.test(f) || /^-[a-zA-Z]*f/.test(f),
        ) || refs.some((r) => r.startsWith('+'));
      if (forced && !ok('force-push')) found.push(refusal('force-push', `\`${w.join(' ')}\``));
      const target = refs.map((r) =>
        r
          .replace(/^\+/, '')
          .split(':')
          .at(-1)
          .replace(/^refs\/heads\//, ''),
      );
      if (target.includes(branch) && !ok('default-branch')) found.push(refusal('default-branch', `\`${w.join(' ')}\``));
    }
  }
  const path = typeof input.file_path === 'string' ? inside(root, resolve(call.cwd ?? root, input.file_path)) : '';
  if (isArchive(path) && !allowed('archive', env)) {
    const current = existsSync(resolve(root, path)) ? readFileSync(resolve(root, path), 'utf8') : '';
    let lost = [];
    if (call.tool_name === 'Write') lost = lostLines(historyLines(current), historyLines(input.content ?? ''));
    const edits = call.tool_name === 'Edit' ? [input] : call.tool_name === 'MultiEdit' ? (input.edits ?? []) : [];
    // an edit inside the generated archive-recap block is not history (archive-recap.mjs owns it)
    const recap = current.match(/<!-- archive-recap:start -->[\s\S]*?<!-- archive-recap:end -->/)?.[0] ?? '';
    for (const e of edits)
      if (!(e.old_string && recap.includes(e.old_string)))
        lost.push(...lostLines(historyLines(e.old_string ?? ''), historyLines(e.new_string ?? '')));
    if (lost.length)
      found.push(
        refusal(
          'archive',
          `this edit of ${path} removes or changes ${lost.length} line(s), first "${lost[0].slice(0, 80)}"`,
        ),
      );
  }
  return found;
}

// ------------------------------------------------------------------------------------------------------- the hook

function hookPath(root) {
  const path = gitIn(root)('rev-parse', '--git-path', 'hooks/pre-push')?.trim();
  return path ? (isAbsolute(path) ? path : resolve(root, path)) : null;
}
export function status(root) {
  const path = hookPath(root);
  return { path, installed: Boolean(path && existsSync(path) && isGuardHook(readFileSync(path, 'utf8'))) };
}
export function install(root) {
  const { path, installed } = status(root);
  if (!path) throw Error('Not a git repository: nothing to install');
  if (installed) return `${relative(root, path)} already runs the guard.`;
  if (existsSync(path))
    throw Error(
      `${relative(root, path)} exists and is not the guard: add "node tools/guard.mjs pre-push \\"$@\\"" to it by hand`,
    );
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `#!/bin/sh\n# ${MARK}\nexec node "$(git rev-parse --show-toplevel)/tools/guard.mjs" pre-push "$@"\n`,
  );
  chmodSync(path, 0o755);
  return `${relative(root, path)} installed: pushes to the default branch, force-pushes and archive rewrites are refused.`;
}

// run as a script (also through a symlinked folder, /var and /private/var on macOS), not imported
const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const command = process.argv[2];
  const stdin = () => {
    try {
      return readFileSync(0, 'utf8');
    } catch {
      return '';
    }
  };
  try {
    if (command === 'install') console.log(install(root));
    else if (command === 'status') {
      const s = status(root);
      console.log(
        s.installed ? 'Guard installed as the pre-push hook.' : 'Guard not installed: node tools/guard.mjs install',
      );
    } else if (command === 'pre-push') {
      const found = checkPush(root, stdin().split('\n'), process.env, process.argv[3]);
      for (const f of found) console.error(f.message);
      process.exitCode = found.length ? 1 : 0;
    } else if (command === 'claude') {
      let call = {};
      try {
        call = JSON.parse(stdin() || '{}');
      } catch {
        /* not a tool call: allow */
      }
      let checkBrief = null;
      if (isAgentCall(call))
        checkBrief = await import('./new.mjs').then(
          (m) => m.checkBrief,
          () => null,
        );
      const found = checkToolCall(root, call, process.env, checkBrief);
      for (const f of found) console.error(f.message);
      process.exitCode = found.length ? 2 : 0; // 2: Claude Code blocks the call and shows the reason to the agent
    } else throw Error('Use install, status, pre-push or claude');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
